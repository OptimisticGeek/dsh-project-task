import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const WORKER = path.join(ROOT, 'lib', 'daemon', 'worker.mjs')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function mkRuntime(tag) {
  return mkdtempSync(path.join(os.tmpdir(), `ptask-daemon-${tag}-`))
}

function runCli(args, runtimeDir, env = {}) {
  return spawnSync(process.execPath, [BIN, ...args, '--project', ROOT], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 40_000,
    env: { ...process.env, PTASK_DAEMON_DIR: runtimeDir, ...env },
  })
}

function readState(runtimeDir) {
  try { return JSON.parse(readFileSync(path.join(runtimeDir, 'state.json'), 'utf8')) } catch { return null }
}

function readEvents(runtimeDir) {
  try { return JSON.parse(readFileSync(path.join(runtimeDir, 'events.json'), 'utf8')) } catch { return [] }
}

function daemonStatus(runtimeDir) {
  const res = runCli(['daemon', 'status', '--json'], runtimeDir)
  assert.equal(res.status, 0, res.stderr)
  return JSON.parse(res.stdout)
}

test('T-0597: 12 concurrent CLI calls share ONE worker (single-flight, no spawn storm)', async () => {
  const runtimeDir = mkRuntime('storm')
  try {
    const runs = await Promise.all(Array.from({ length: 12 }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, 'status', '--project', ROOT], {
        cwd: ROOT,
        env: { ...process.env, PTASK_DAEMON_DIR: runtimeDir, PTASK_DAEMON_IDLE_MS: '8000' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('exit', (code) => resolve({ code, stderr }))
    })))
    const failed = runs.filter((run) => run.code !== 0)
    assert.deepEqual(failed, [], `all CLI calls exit 0 (failures: ${JSON.stringify(failed)})`)
    const status = daemonStatus(runtimeDir)
    assert.equal(status.running, true)
    assert.equal(status.requests, 12, 'a single worker handled all 12 requests')
    assert.equal(status.events.filter((event) => event.type === 'exit').length, 0, 'no worker died/exited during the burst')
    const stopped = runCli(['daemon', 'stop'], runtimeDir)
    assert.equal(stopped.status, 0, stopped.stderr)
    await sleep(150)
    const exits = readEvents(runtimeDir).filter((event) => event.type === 'exit')
    assert.equal(exits.length, 1, 'exactly one worker ever existed')
    assert.equal(exits[0].pid, status.pid)
    assert.equal(exits[0].reason, 'shutdown')
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('T-0598: worker exits automatically after the idle window and records the exit event', async () => {
  const runtimeDir = mkRuntime('idle')
  try {
    const res = runCli(['status'], runtimeDir, { PTASK_DAEMON_IDLE_MS: '350' })
    assert.equal(res.status, 0, res.stderr)
    const started = daemonStatus(runtimeDir)
    assert.equal(started.running, true)
    assert.equal(started.idleMs, 350)
    const deadline = Date.now() + 6_000
    let state = readState(runtimeDir)
    while (state && Date.now() < deadline) {
      await sleep(80)
      state = readState(runtimeDir)
    }
    assert.equal(state, null, 'worker removed its state file on idle exit')
    const events = readEvents(runtimeDir)
    const idleExit = events.find((event) => event.pid === started.pid)
    assert.ok(idleExit, 'exit event recorded')
    assert.equal(idleExit.reason, 'idle')
    const after = daemonStatus(runtimeDir)
    assert.equal(after.running, false)
    assert.ok(after.events.some((event) => event.pid === started.pid && event.reason === 'idle'), 'daemon status surfaces the exit event')
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('T-0597: a newer worker takes over state and the superseded older worker exits itself', async () => {
  const runtimeDir = mkRuntime('supersede')
  const children = []
  try {
    const spawnWorker = (extra = []) => {
      const child = spawn(process.execPath, [WORKER, '--runtime-dir', runtimeDir, '--version', '0.5.0', ...extra], {
        cwd: ROOT, stdio: 'ignore', env: { ...process.env, PTASK_DAEMON_IDLE_MS: '9000' },
      })
      children.push(child)
      return child
    }
    const first = spawnWorker()
    const deadline = Date.now() + 5_000
    while (!readState(runtimeDir) && Date.now() < deadline) await sleep(25)
    const firstState = readState(runtimeDir)
    assert.equal(firstState.pid, first.pid)
    await sleep(30)
    const second = spawnWorker()
    const deadline2 = Date.now() + 5_000
    while (readState(runtimeDir)?.pid !== second.pid && Date.now() < deadline2) await sleep(25)
    assert.equal(readState(runtimeDir).pid, second.pid, 'newer worker owns state')
    const firstExit = await new Promise((resolve) => {
      if (first.exitCode !== null) resolve(first.exitCode)
      else first.once('exit', (code) => resolve(code))
      setTimeout(() => resolve('timeout'), 4_000)
    })
    assert.notEqual(firstExit, 'timeout', 'older worker exited')
    assert.equal(first.exitCode, 0)
    const events = readEvents(runtimeDir)
    assert.ok(events.some((event) => event.pid === first.pid && event.reason === 'superseded'), `superseded event recorded: ${JSON.stringify(events)}`)
    const stopped = runCli(['daemon', 'stop'], runtimeDir)
    assert.equal(stopped.status, 0, stopped.stderr)
  } finally {
    for (const child of children) { try { child.kill('SIGKILL') } catch { /* gone */ } }
    rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('T-0599: resident worker keeps exactly one file watcher per project', async () => {
  const runtimeDir = mkRuntime('watch')
  try {
    const first = runCli(['status'], runtimeDir, { PTASK_DAEMON_IDLE_MS: '8000' })
    assert.equal(first.status, 0, first.stderr)
    const second = runCli(['status'], runtimeDir, { PTASK_DAEMON_IDLE_MS: '8000' })
    assert.equal(second.status, 0, second.stderr)
    const status = daemonStatus(runtimeDir)
    assert.equal(status.running, true)
    assert.equal(status.requests, 2)
    assert.equal(status.watchers, 1, 'two commands for the same project share one watcher')
    runCli(['daemon', 'stop'], runtimeDir)
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('T-0598: max lifetime recycles a continuously idle-free worker', async () => {
  const runtimeDir = mkRuntime('lifetime')
  const children = []
  try {
    const child = spawn(process.execPath, [WORKER, '--runtime-dir', runtimeDir, '--version', '0.5.0', '--max-lifetime-ms', '450'], {
      cwd: ROOT, stdio: 'ignore', env: { ...process.env, PTASK_DAEMON_IDLE_MS: '9000' },
    })
    children.push(child)
    const code = await new Promise((resolve) => {
      if (child.exitCode !== null) resolve(child.exitCode)
      else child.once('exit', (exitCode) => resolve(exitCode))
      setTimeout(() => resolve('timeout'), 6_000)
    })
    assert.equal(code, 0, 'worker exited cleanly on max lifetime')
    const events = readEvents(runtimeDir)
    assert.ok(events.some((event) => event.pid === child.pid && event.reason === 'max-lifetime'), JSON.stringify(events))
    assert.equal(existsSync(path.join(runtimeDir, 'state.json')), false, 'state removed after max-lifetime exit')
  } finally {
    for (const c of children) { try { c.kill('SIGKILL') } catch { /* gone */ } }
    rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
