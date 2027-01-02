import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'
import { acquireLock, LockError } from '../lib/lock.js'
import { runWithResilience, withOpTimeout, isRetryableError } from '../lib/cli/resilience.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('T-0601: runWithResilience retries retryable CONFLICT at most twice and never retries terminal errors', async () => {
  let calls = 0
  const waits = []
  const sleep = async (ms) => { waits.push(ms) }
  const retryable = new LockError('CONFLICT', '锁被占用', { retryable: true, retryAfterMs: 40 })
  await assert.rejects(() => runWithResilience(async () => { calls += 1; throw retryable }, { retries: 2, timeoutMs: 0, sleep }), (error) => error.code === 'CONFLICT')
  assert.equal(calls, 3, 'initial attempt + 2 retries')
  assert.deepEqual(waits, [40, 40])

  calls = 0
  const outcome = await runWithResilience(async () => {
    calls += 1
    if (calls < 3) throw retryable
    return 'ok'
  }, { retries: 2, timeoutMs: 0, sleep })
  assert.equal(outcome, 'ok')
  assert.equal(calls, 3)

  calls = 0
  const terminal = new LockError('CONFLICT', '版本门槛', { retryable: false, terminal: true, commands: ['ptask version release v1 --force --reason x'] })
  assert.equal(isRetryableError(terminal), false)
  await assert.rejects(() => runWithResilience(async () => { calls += 1; throw terminal }, { retries: 2, timeoutMs: 0, sleep }), (error) => error === terminal)
  assert.equal(calls, 1, 'terminal gate errors are never retried')
})

test('T-0601: withOpTimeout releases held locks on hard timeout and reports releasedLocks', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ptask-op-timeout-'))
  const lockPath = path.join(dir, 'op.lock')
  try {
    let held = null
    const started = Date.now()
    await assert.rejects(() => withOpTimeout(async () => {
      held = await acquireLock(lockPath, { timeoutMs: 500 })
      await new Promise((resolve) => setTimeout(resolve, 5_000))
    }, { timeoutMs: 90 }), (error) => {
      assert.equal(error.code, 'TIMEOUT')
      assert.equal(error.data.retryable, false)
      assert.equal(error.data.terminal, true)
      assert.equal(error.data.timeoutMs, 90)
      assert.equal(error.data.releasedLocks, 1)
      assert.match(error.data.hint, /PTASK_OP_TIMEOUT_MS/)
      return true
    })
    assert.ok(Date.now() - started < 2_000, 'timeout fired promptly')
    assert.equal(held?.released?.(), true, 'held lock released on timeout')
    assert.equal(existsSync(lockPath), false, 'lock file removed on timeout')
    const again = await acquireLock(lockPath, { timeoutMs: 100 })
    await again()
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('T-0602: doctor --lock-status / --lock-reset reclaim stale locks only and are idempotent', async () => {
  const world = await makeWorld()
  let liveRelease = null
  try {
    const root = await initProject(world, 'doctor-locks')
    const run = (args) => runCli(world, root, [...args, '--json'])
    const indexPath = path.join(root, 'docs', 'ptask', '_index', 'hot.sqlite.lock')
    mkdirSync(path.dirname(indexPath), { recursive: true })
    writeFileSync(indexPath, JSON.stringify({ pid: 999999, token: 'dead', acquiredAt: new Date().toISOString() }), 'utf8')
    const ledgerLock = path.join(root, 'docs', 'ptask', '.ptask-write.lock')
    liveRelease = await acquireLock(ledgerLock, { timeoutMs: 200, session: '' })

    const status = JSON.parse(run(['doctor', '--lock-status']).stdout)
    assert.equal(status.action, 'doctor_lock_status')
    const index = status.locks.find((entry) => entry.name === 'index')
    assert.equal(index.exists, true)
    assert.equal(index.stale, true)
    assert.equal(index.reason, 'pid-dead')
    const ledger = status.locks.find((entry) => entry.name === 'ledger-write')
    assert.equal(ledger.exists, true)
    assert.equal(ledger.stale, false)
    assert.equal(ledger.reason, 'held')

    const reset = JSON.parse(run(['doctor', '--lock-reset']).stdout)
    assert.equal(reset.removed, 1)
    assert.equal(reset.locks.find((entry) => entry.name === 'index').removed, true)
    assert.equal(existsSync(indexPath), false)
    assert.equal(existsSync(ledgerLock), true, 'live lock is never removed')
    const resetAgain = JSON.parse(run(['doctor', '--lock-reset']).stdout)
    assert.equal(resetAgain.removed, 0, 'idempotent reset')
    assert.equal(resetAgain.locks.find((entry) => entry.name === 'ledger-write').reason, 'held')
  } finally {
    if (liveRelease) await liveRelease()
    await cleanupWorld(world)
  }
})

test('T-0602: doctor lists orphan workers / aged CLI processes and --repair cleans them idempotently', async () => {
  const world = await makeWorld()
  let orphan = null
  let agedCli = null
  try {
    const root = await initProject(world, 'doctor-orphans')
    const runtimeDir = path.join(world.home, '.config', 'ptask', 'daemon')
    const workersDir = path.join(runtimeDir, 'workers')
    const clientsDir = path.join(runtimeDir, 'clients')
    mkdirSync(workersDir, { recursive: true })
    mkdirSync(clientsDir, { recursive: true })
    orphan = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
    agedCli = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })
    await Promise.all([orphan, agedCli].map((child) => new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })))
    // Give the children a moment to exist, then register one as an orphan worker and one as an aged CLI.
    await new Promise((resolve) => setTimeout(resolve, 150))
    const oldStart = new Date(Date.now() - 2 * 3600_000).toISOString()
    writeFileSync(path.join(workersDir, `${orphan.pid}.json`), JSON.stringify({ pid: orphan.pid, startedAt: new Date().toISOString(), version: '0.5.0' }), 'utf8')
    writeFileSync(path.join(clientsDir, `${agedCli.pid}.json`), JSON.stringify({ pid: agedCli.pid, startedAt: oldStart, command: 'task start' }), 'utf8')
    writeFileSync(path.join(workersDir, '999998.json'), JSON.stringify({ pid: 999998, startedAt: oldStart }), 'utf8')

    const run = (args) => runCli(world, root, [...args, '--json'])
    const before = JSON.parse(run(['doctor']).stdout)
    const checks = new Map(before.checks.map((entry) => [entry.name, entry]))
    assert.equal(checks.get('processes').status, 'warn')
    assert.match(checks.get('processes').detail, /孤儿 worker 1 个/)
    assert.match(checks.get('processes').detail, /超龄 CLI 1 个/)

    const repaired = JSON.parse(run(['doctor', '--repair']).stdout)
    const repairedChecks = new Map(repaired.checks.map((entry) => [entry.name, entry]))
    assert.match(repairedChecks.get('processes').detail, /已清理孤儿 worker 1 个、超龄 CLI 1 个、失效登记 1 条/)
    await new Promise((resolve) => setTimeout(resolve, 200))
    for (const child of [orphan, agedCli]) {
      let alive = true
      try { process.kill(child.pid, 0) } catch { alive = false }
      assert.equal(alive, false, 'orphan/aged process was terminated')
    }

    const again = JSON.parse(run(['doctor', '--repair']).stdout)
    const againChecks = new Map(again.checks.map((entry) => [entry.name, entry]))
    assert.equal(againChecks.get('processes').status, 'ok', 'idempotent repair leaves nothing to clean')
    assert.doesNotMatch(againChecks.get('processes').detail, /已清理/)
  } finally {
    for (const child of [orphan, agedCli]) { try { if (child?.pid) process.kill(child.pid, 'SIGKILL') } catch { /* gone */ } }
    await cleanupWorld(world)
  }
})

test('T-0597 bypass fix: daemon management works even when PTASK_DAEMON=0', () => {
  const runtimeDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-bypass-'))
  try {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'ptask.mjs'), 'daemon', 'status', '--json'], {
      cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 20_000,
      env: { ...process.env, PTASK_DAEMON: '0', PTASK_DAEMON_DIR: runtimeDir },
    })
    assert.equal(result.status, 0, result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.equal(payload.ok, true)
    assert.equal(payload.running, false)
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('doctor reports file-ledger storage truthfully (no stale "global SQLite main store" label)', () => {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'ptask.mjs'), 'doctor', '--project', ROOT], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    env: { ...process.env, PTASK_DAEMON: '0', PTASK_SESSION: 'session-doctor-label' },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /docs\/ptask（文件账本 Markdown 事实源/)
  assert.match(result.stdout, /文件账本（V \d+ \/ M \d+）/)
  assert.doesNotMatch(result.stdout, /全局 SQLite 主库/)
})

test('an open task created by another session can be started by a new session without --force', async () => {
  const world = await makeWorld()
  try {
    const root = await initProject(world, 'open-session-claim')
    const envFor = (session) => ({
      ...process.env, HOME: world.home, USERPROFILE: world.home, PTASK_DAEMON: '0', PTASK_DETAIL_AUTOSTART: '0', PTASK_SESSION: session,
    })
    const runAs = (session, args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'ptask.mjs'), ...args, '--project', root, '--json'], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30_000, env: envFor(session),
    })
    const created = runAs('session-creator', ['version', 'create', 'v1.0.0', '--name', '版本', '--description', '目标/范围/验收', '--activate'])
    assert.equal(created.status, 0, created.stderr)
    const milestone = runAs('session-creator', ['milestone', 'create', '--name', '里程碑', '--description', '目标', '--deliverable', '交付物', '--version', 'v1.0.0'])
    assert.equal(milestone.status, 0, milestone.stderr)
    const milestoneCode = JSON.parse(milestone.stdout).milestone.code
    const task = runAs('session-creator', ['task', 'create', '--title', '跨会话开工任务', '--milestone', milestoneCode])
    assert.equal(task.status, 0, task.stderr)
    const taskId = JSON.parse(task.stdout).task.id
    // A different session starts the still-open task directly (no SESSION_HELD, no --force).
    const started = runAs('session-newcomer', ['task', 'start', taskId])
    assert.equal(started.status, 0, started.stderr || started.stdout)
    assert.equal(JSON.parse(started.stdout).task.status, 'doing')
  } finally {
    await cleanupWorld(world)
  }
})
