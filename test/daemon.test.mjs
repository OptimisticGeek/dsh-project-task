import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { rawRequest } from '../lib/daemon/client.mjs'
import { pidAlive, readDaemonState } from '../lib/daemon/protocol.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function sandbox() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-daemon-test-'))
  const home = path.join(base, 'home')
  const projects = path.join(base, 'projects')
  const daemonDir = path.join(base, 'daemon-state')
  await mkdir(home, { recursive: true })
  await mkdir(projects, { recursive: true })
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: home,
    DSH_SESSION_ID: '',
    PTASK_DETAIL_AUTOSTART: '0',
    PTASK_DAEMON_DIR: daemonDir,
    PTASK_DAEMON_STARTUP_TIMEOUT_MS: '10000',
  }
  delete env.PTASK_DAEMON
  delete env.PTASK_DAEMON_IDLE_MS
  delete env.PTASK_DAEMON_ACTIVE
  delete env.PTASK_ROOT
  delete env.ptask_ROOT
  delete env.PTASK_DB_PATH
  delete env.PTASK_PORT
  delete env.ELECTRON_RUN_AS_NODE
  return { base, home, projects, daemonDir, env }
}

function run(sb, args, { cwd = sb.projects, env = {}, timeout = 20_000, input } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: { ...sb.env, ...env },
    input,
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  })
}

function runAsync(sb, args, { cwd = sb.projects, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...sb.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

function parse(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

async function cleanup(sb) {
  // Stop the resident worker first: on Windows its process CWD can keep a
  // project directory locked for a moment after the stop request, and a
  // one-shot 60ms+1.7s window raced EBUSY under full-suite load. Poll until
  // the worker reports stopped, then retry the removal with periodic re-stop.
  try { run(sb, ['daemon', 'stop', '--json'], { timeout: 6000 }) } catch { /* best effort */ }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const status = parse(run(sb, ['daemon', 'status', '--json'], { timeout: 6000 }), 'cleanup status')
      if (!status.running) break
    } catch {
      break
    }
    await sleep(250)
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await rm(sb.base, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 39) throw error
      if (attempt % 8 === 7) {
        try { run(sb, ['daemon', 'stop', '--json'], { timeout: 6000 }) } catch { /* best effort */ }
      }
      await sleep(250)
    }
  }
}

test('first call starts a detached resident daemon; later CLI calls reuse one PID with faithful output, cwd and env isolation', async () => {
  const sb = await sandbox()
  try {
    const rootA = path.join(sb.projects, 'alpha')
    const rootB = path.join(sb.projects, 'beta')
    await mkdir(rootA); await mkdir(rootB)
    assert.deepEqual(parse(run(sb, ['daemon', 'status', '--json']), 'status before'), { ok: true, running: false, runtimeDir: sb.daemonDir })

    const initialized = run(sb, ['--root', rootA, 'init', '--json'], { cwd: rootA })
    assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout)
    assert.match(initialized.stdout, /已初始化任务/)
    let status = parse(run(sb, ['daemon', 'status', '--json']), 'status running')
    assert.equal(status.running, true)
    assert.equal(status.version, VERSION)
    assert.equal(status.protocol, 1)
    const residentPid = status.pid
    assert.ok(residentPid > 1 && residentPid !== process.pid)
    assert.ok(status.requests >= 1)

    const created = run(sb, ['create', '--title', '常驻守护创建', '--json'], { cwd: rootA })
    assert.equal(created.status, 0, created.stderr)
    assert.equal(created.stderr, '', 'successful JSON stdout has no diagnostic leak from daemon bootstrap')
    const task = JSON.parse(created.stdout).task
    assert.equal(task.status, 'open')

    const whoDefault = parse(run(sb, ['whoami', '--json'], { cwd: rootA }), 'whoami default env')
    assert.equal(typeof whoDefault.actor, 'string')
    assert.ok(whoDefault.actor.length > 0)
    assert.equal(whoDefault.tool, 'dsh')
    const whoCodex = parse(run(sb, ['whoami', '--json'], { cwd: rootA, env: { DSH_HOME: '', DSH_SESSION_ID: '', CODEX_HOME: path.join(sb.base, 'codex-home') } }), 'whoami codex env')
    assert.equal(whoCodex.tool, 'codex', 'each request gets its own environment')
    const whoAgain = parse(run(sb, ['whoami', '--json'], { cwd: rootA }), 'whoami default env again')
    assert.equal(whoAgain.tool, 'dsh', 'previous request environment did not leak in the resident worker')

    assert.equal(run(sb, ['--root', rootB, 'init', '--json'], { cwd: rootB }).status, 0)
    parse(run(sb, ['create', '--title', '第二项目任务', '--json'], { cwd: rootB }), 'create B')
    const listA = parse(run(sb, ['task', 'list', '--all', '--json'], { cwd: rootA }), 'list A')
    const listB = parse(run(sb, ['task', 'list', '--all', '--json'], { cwd: rootB }), 'list B')
    assert.deepEqual(listA.tasks.map((item) => item.title), ['常驻守护创建'])
    assert.deepEqual(listB.tasks.map((item) => item.title), ['第二项目任务'])

    const missingJson = run(sb, ['show', 'T-9999', '--json'], { cwd: rootA })
    assert.equal(missingJson.status, 3)
    assert.equal(missingJson.stdout, '')
    const errorPayload = JSON.parse(missingJson.stderr)
    assert.equal(errorPayload.ok, false)
    assert.equal(errorPayload.code, 'NOT_FOUND')
    assert.match(errorPayload.message, /没有任务 T-9999/)
    const missingText = run(sb, ['show', 'T-9999'], { cwd: rootA })
    assert.equal(missingText.status, 3)
    assert.equal(missingText.stdout, '')
    assert.match(missingText.stderr, /^\[NOT_FOUND\] 没有任务 T-9999/)

    status = parse(run(sb, ['daemon', 'status', '--json']), 'status after requests')
    assert.equal(status.pid, residentPid, 'every work request reused the original resident PID')
    assert.equal(status.requests, 11)
    assert.equal(status.completed, 11)
    assert.equal(status.failed, 2, 'command failures are counted but never kill the worker')
    assert.equal(status.active, 0)
    assert.equal(status.queued, 0)
    const state = readDaemonState(sb.daemonDir)
    assert.equal(state.pid, residentPid)
    assert.equal(state.host, '127.0.0.1')
    assert.match(state.token, /^[a-f0-9]{64}$/)
    assert.equal(JSON.stringify(status).includes(state.token), false, 'status never exposes the authentication token')
    assert.equal(created.stdout.includes(state.token), false)
  } finally {
    await cleanup(sb)
  }
})

test('daemon stop/restart, stale state recovery, version replacement, idle exit and opt-out fallback work', async () => {
  const sb = await sandbox()
  try {
    const root = path.join(sb.projects, 'control')
    await mkdir(root)
    assert.equal(run(sb, ['init', '--json'], { cwd: root }).status, 0)
    const firstStart = parse(run(sb, ['daemon', 'start', '--json']), 'start existing daemon')
    assert.equal(firstStart.started, false)
    const pid1 = firstStart.pid
    const restarted = parse(run(sb, ['daemon', 'restart', '--json']), 'restart')
    assert.equal(restarted.started, true)
    assert.equal(restarted.previousStopped, true)
    const pid2 = restarted.pid
    assert.notEqual(pid2, pid1)
    assert.equal(pidAlive(pid1), false)
    assert.equal(pidAlive(pid2), true)

    // Simulate an upgraded CLI meeting an older resident daemon.
    const statePath = path.join(sb.daemonDir, 'state.json')
    const oldState = JSON.parse(await readFile(statePath, 'utf8'))
    await writeFile(statePath, `${JSON.stringify({ ...oldState, version: '0.0.0-old' })}\n`, 'utf8')
    const upgraded = parse(run(sb, ['whoami', '--json'], { cwd: root }), 'after upgrade')
    assert.equal(upgraded.ok, true)
    const statusNew = parse(run(sb, ['daemon', 'status', '--json']), 'status new')
    const pid3 = statusNew.pid
    assert.notEqual(pid3, pid2)
    assert.equal(statusNew.version, VERSION)
    assert.equal(pidAlive(pid2), false, 'old-version worker was stopped, not reused with stale modules')
    assert.equal(pidAlive(pid3), true)

    const stopped = parse(run(sb, ['daemon', 'stop', '--json']), 'stop')
    assert.equal(stopped.ok, true); assert.equal(stopped.stopped, true); assert.equal(stopped.running, false)
    assert.equal(pidAlive(pid3), false)
    assert.equal(readDaemonState(sb.daemonDir), null)
    const stopAgain = parse(run(sb, ['daemon', 'stop', '--json']), 'stop idempotent')
    assert.equal(stopAgain.stopped, false)

    // Dead PID in a valid-looking state file must not block the next caller.
    await mkdir(sb.daemonDir, { recursive: true })
    await writeFile(statePath, `${JSON.stringify({ pid: 999999, host: '127.0.0.1', port: 9, token: 'a'.repeat(64), protocol: 1, version: VERSION, startedAt: new Date().toISOString() })}\n`, 'utf8')
    const staleStatus = parse(run(sb, ['daemon', 'status', '--json']), 'stale status')
    assert.equal(staleStatus.running, false); assert.equal(staleStatus.stale, true)
    const recovered = parse(run(sb, ['whoami', '--json'], { cwd: root }), 'recover stale state')
    assert.equal(recovered.ok, true)
    const recoveredStatus = parse(run(sb, ['daemon', 'status', '--json']), 'recovered status')
    const pid4 = recoveredStatus.pid
    assert.equal(recoveredStatus.running, true)
    assert.notEqual(pid4, 999999)
    const beforeOptOut = recoveredStatus.requests
    const direct = parse(run(sb, ['whoami', '--json'], { cwd: root, env: { PTASK_DAEMON: '0' } }), 'opt-out direct run')
    assert.equal(direct.actor, recovered.actor)
    assert.equal(direct.tool, recovered.tool)
    const afterOptOut = parse(run(sb, ['daemon', 'status', '--json']), 'status after opt-out')
    assert.equal(afterOptOut.pid, pid4)
    assert.equal(afterOptOut.requests, beforeOptOut, 'PTASK_DAEMON=0 runs in the caller process, not the resident worker')
    parse(run(sb, ['daemon', 'stop', '--json']), 'stop before idle test')

    // Optional idle auto-exit; default is unlimited residency (tested elsewhere).
    const idle = parse(run(sb, ['daemon', 'start', '--json'], { env: { PTASK_DAEMON_IDLE_MS: '320' } }), 'idle start')
    assert.equal(idle.idleMs, 320)
    const idlePid = idle.pid
    let exited = false
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(50)
      if (!pidAlive(idlePid)) { exited = true; break }
    }
    assert.equal(exited, true, 'positive idle TTL lets the resident process retire itself')
    assert.equal(pidAlive(idlePid), false)
    assert.equal(readDaemonState(sb.daemonDir), null)
  } finally {
    await cleanup(sb)
  }
})

test('concurrent independent CLI calls queue through one resident PID without losing or mixing writes', async () => {
  const sb = await sandbox()
  try {
    const root = path.join(sb.projects, 'parallel')
    await mkdir(root)
    assert.equal(run(sb, ['init', '--json'], { cwd: root }).status, 0)
    const { pid } = parse(run(sb, ['daemon', 'status', '--json']), 'status')
    const titles = Array.from({ length: 12 }, (_, index) => `并发写入 ${String(index + 1).padStart(2, '0')}`)
    const results = await Promise.all(titles.map((title) => runAsync(sb, ['create', '--title', title, '--json'], { cwd: root })))
    for (const result of results) {
      assert.equal(result.status, 0, result.stderr || result.stdout)
      assert.equal(result.stderr, '')
    }
    const createdIds = results.map((result) => JSON.parse(result.stdout).task.id)
    assert.equal(new Set(createdIds).size, titles.length, 'each queued create got its own task id')
    const listed = parse(run(sb, ['task', 'list', '--all', '--json'], { cwd: root }), 'list after parallel')
    assert.deepEqual(new Set(listed.tasks.map((task) => task.title)), new Set(titles))
    assert.equal(listed.tasks.length, titles.length)
    const status = parse(run(sb, ['daemon', 'status', '--json']), 'status after parallel')
    assert.equal(status.pid, pid, 'parallel callers still shared the first resident worker')
    assert.equal(status.requests, 14, 'one init + twelve creates + one list all executed in the worker')
    assert.equal(status.completed, 14)
    assert.equal(status.failed, 0)
    assert.equal(status.active, 0)
    assert.equal(status.queued, 0)
  } finally {
    await cleanup(sb)
  }
})

test('simultaneous cold starts elect one resident worker and every first caller reaches it', async () => {
  const sb = await sandbox()
  try {
    const roots = Array.from({ length: 8 }, (_, index) => path.join(sb.projects, `cold-${index}`))
    for (const root of roots) await mkdir(root)
    const results = await Promise.all(roots.map((root) => runAsync(sb, ['init', '--json'], { cwd: root })))
    for (const result of results) assert.equal(result.status, 0, result.stderr || result.stdout)
    const status = parse(run(sb, ['daemon', 'status', '--json']), 'status after cold race')
    assert.equal(status.running, true)
    assert.equal(status.requests, roots.length, 'all first callers reused the single elected worker')
    assert.equal(status.completed, roots.length)
    assert.equal(status.failed, 0)
    assert.equal(status.active, 0)
    assert.equal(status.queued, 0)
    for (const root of roots) {
      const listed = parse(run(sb, ['task', 'list', '--all', '--json'], { cwd: root }), `list ${root}`)
      assert.equal(listed.ok, true)
    }
    assert.equal(parse(run(sb, ['daemon', 'status', '--json']), 'status final cold').pid, status.pid)
  } finally {
    await cleanup(sb)
  }
})

test('daemon run sends many commands over one long-lived client connection and preserves per-line cwd/env/exit results', async () => {
  const sb = await sandbox()
  try {
    const rootA = path.join(sb.projects, 'batch-a')
    const rootB = path.join(sb.projects, 'batch-b')
    await mkdir(rootA); await mkdir(rootB)
    const codexHome = path.join(sb.base, 'batch-codex')
    const specs = [
      ['init', '--json'],
      ['create', '--title', '批量甲', '--json'],
      { argv: ['whoami', '--json'], env: { DSH_HOME: null, DSH_SESSION_ID: null, CODEX_HOME: codexHome }, id: 'codex-env' },
      { argv: ['whoami', '--json'], id: 'dsh-env-restored' },
      { argv: ['init', '--json'], cwd: rootB, id: 'init-b' },
      { argv: ['create', '--title', '批量乙', '--json'], cwd: rootB, id: 'create-b' },
      ['show', 'T-9999', '--json'],
      ['task', 'list', '--all', '--json'],
    ]
    const input = `${specs.map((spec) => JSON.stringify(spec)).join('\n')}\n`
    const started = performance.now()
    const batch = run(sb, ['daemon', 'run'], { cwd: rootA, input, timeout: 30_000 })
    const elapsedMs = performance.now() - started
    assert.equal(batch.status, 0, batch.stderr || batch.stdout)
    assert.equal(batch.stderr, '')
    const replies = batch.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line))
    assert.equal(replies.length, specs.length)
    assert.ok(replies.every((reply) => reply.ok === true && reply.pid === replies[0].pid), 'all results came from the same resident PID')
    assert.equal(replies[0].exitCode, 0)
    assert.equal(replies[1].exitCode, 0)
    assert.equal(JSON.parse(replies[1].stdout).task.title, '批量甲')
    assert.equal(replies[2].id, 'codex-env')
    assert.equal(JSON.parse(replies[2].stdout).tool, 'codex', 'per-line env override reaches the worker')
    assert.equal(replies[3].id, 'dsh-env-restored')
    assert.equal(JSON.parse(replies[3].stdout).tool, 'dsh', 'override applies only to its line')
    assert.equal(replies[3].exitCode, 0)
    assert.equal(replies[4].id, 'init-b'); assert.equal(replies[4].exitCode, 0)
    assert.equal(replies[5].id, 'create-b'); assert.equal(JSON.parse(replies[5].stdout).task.title, '批量乙')
    assert.equal(replies[6].exitCode, 3, 'a failing command keeps its exit code in the batch result')
    assert.equal(replies[6].stdout, '')
    assert.equal(JSON.parse(replies[6].stderr).code, 'NOT_FOUND')
    assert.deepEqual(JSON.parse(replies[7].stdout).tasks.map((task) => task.title), ['批量甲'], 'cwd changes are per line and do not leak')
    let status = parse(run(sb, ['daemon', 'status', '--json']), 'status after batch')
    assert.equal(status.requests, specs.length)
    assert.equal(status.failed, 1)
    assert.equal(status.pid, replies[0].pid)
    assert.ok(elapsedMs < 30_000)

    // Invalid client frames are reported as data without reaching the worker.
    const invalid = run(sb, ['daemon', 'run'], { cwd: rootA, input: 'not-json\n{"argv":[]}\n', timeout: 15_000 })
    assert.equal(invalid.status, 2)
    const bad = invalid.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line))
    assert.equal(bad.length, 2)
    assert.equal(bad[0].code, 'INVALID_JSON')
    assert.equal(bad[1].code, 'INVALID_REQUEST')
    assert.ok(bad.every((reply) => reply.ok === false && reply.exitCode === 2))
    status = parse(run(sb, ['daemon', 'status', '--json']), 'status after invalid batch')
    assert.equal(status.requests, specs.length, 'invalid frames never became worker requests')

    // A larger in-process loop: 30 realistic DB reads over the same connection.
    const count = 30
    const many = `${Array.from({ length: count }, () => JSON.stringify(['whoami', '--json'])).join('\n')}\n`
    const loopStart = performance.now()
    const bulk = run(sb, ['daemon', 'run'], { cwd: rootA, input: many, timeout: 30_000 })
    const loopMs = performance.now() - loopStart
    assert.equal(bulk.status, 0, bulk.stderr || bulk.stdout)
    const bulkReplies = bulk.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line))
    assert.equal(bulkReplies.length, count)
    assert.ok(bulkReplies.every((reply) => reply.exitCode === 0 && reply.ok === true && reply.pid === bulkReplies[0].pid && JSON.parse(reply.stdout).ok === true))
    const finalStatus = parse(run(sb, ['daemon', 'status', '--json']), 'status after bulk')
    assert.equal(finalStatus.requests, specs.length + count)
    assert.equal(finalStatus.pid, bulkReplies[0].pid)
    assert.ok(loopMs < 25_000, `30 hot commands should finish quickly, took ${loopMs.toFixed(0)}ms`)
  } finally {
    await cleanup(sb)
  }
})

test('daemon rejects a wrong per-instance token and keeps serving authenticated callers', async () => {
  const sb = await sandbox()
  try {
    const started = parse(run(sb, ['daemon', 'start', '--json']), 'start security fixture')
    const state = readDaemonState(sb.daemonDir)
    assert.equal(state.pid, started.pid)
    assert.equal(state.host, '127.0.0.1')
    assert.equal(state.token.length, 64)
    await assert.rejects(
      rawRequest({ ...state, token: '0'.repeat(64) }, { type: 'info' }, { timeoutMs: 2000 }),
      (error) => error.code === 'UNAUTHORIZED',
    )
    const status = parse(run(sb, ['daemon', 'status', '--json']), 'status after unauthorized')
    assert.equal(status.running, true)
    assert.equal(status.pid, started.pid)
    assert.equal(status.requests, 0, 'unauthorized info did not execute work')
    assert.equal(JSON.stringify(status).includes(state.token), false)
    const authorized = parse(run(sb, ['whoami', '--json'], { cwd: sb.projects }), 'authorized call still works')
    assert.equal(authorized.ok, true)
    assert.equal(parse(run(sb, ['daemon', 'status', '--json']), 'status final').requests, 1)
  } finally {
    await cleanup(sb)
  }
})

test('a resident worker started before lib changes is reported stale by CLI and doctor', async () => {
  const sb = await sandbox()
  const target = fileURLToPath(new URL('../lib/quiet-sqlite-warning.js', import.meta.url))
  const original = await stat(target)
  try {
    const root = path.join(sb.projects, 'freshness')
    await mkdir(root, { recursive: true })
    assert.equal(run(sb, ['--root', root, 'init', '--json'], { cwd: root }).status, 0)
    const fresh = parse(run(sb, ['daemon', 'status', '--json']), 'status fresh')
    assert.equal(fresh.codeStale, false)
    assert.equal(fresh.codeStamp, fresh.codeStampCurrent)

    // Simulate a source edit without bumping package.json: only the mtime changes.
    const bumped = new Date(original.mtimeMs + 5000)
    await utimes(target, bumped, bumped)
    try {
      const stale = parse(run(sb, ['daemon', 'status', '--json']), 'status stale')
      assert.equal(stale.running, true)
      assert.equal(stale.codeStale, true)
      assert.notEqual(stale.codeStamp, stale.codeStampCurrent)

      const warned = run(sb, ['whoami', '--json'], { cwd: root })
      assert.equal(warned.status, 0, warned.stderr)
      assert.match(warned.stderr, /代码已更新.*仍运行旧代码.*ptask daemon restart/)
      assert.equal(JSON.parse(warned.stdout).ok, true, 'warning never corrupts JSON stdout')

      const doctor = run(sb, ['--root', root, 'doctor', '--json'], { cwd: root })
      assert.equal(doctor.status, 0, doctor.stderr)
      const daemonCheck = JSON.parse(doctor.stdout).checks.find((check) => check.name === 'daemon')
      assert.equal(daemonCheck.status, 'warn')
      assert.match(daemonCheck.detail, /代码指纹.*daemon restart/)
    } finally {
      await utimes(target, original.atime, original.mtime)
    }
  } finally {
    await cleanup(sb)
  }
})
