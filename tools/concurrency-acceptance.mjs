#!/usr/bin/env node
/**
 * T-0604 — concurrency & lock acceptance suite (quantitative report).
 *
 * Scenarios:
 *   bench  : N writer processes each run start -> note -> complete on its own task;
 *            verifies zero lost updates and reports latency percentiles (p50/p95/max).
 *   crash  : a writer is SIGKILLed while holding the ledger write lock; the next
 *            writer must reclaim the stale lock and succeed; recovery time reported.
 *   storm  : N concurrent CLI invocations against one daemon runtime dir; peak
 *            worker count must stay <= 2 and load must return to baseline after idle.
 *   read   : while a live writer holds the ledger write lock for --read-seconds,
 *            read commands must keep succeeding with zero CONFLICT.
 *   idle   : daemon worker exits automatically after the idle window (part of storm).
 *
 * Usage:
 *   node tools/concurrency-acceptance.mjs
 *   node tools/concurrency-acceptance.mjs --writers 50 --read-seconds 60 --storm 30
 *   node tools/concurrency-acceptance.mjs --scenarios bench,read --out report.json
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { acquireLock } from '../lib/lock.js'
import { touchHeartbeat } from '../lib/presence.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function parseArgs(argv) {
  const options = { writers: 20, readSeconds: 60, storm: 30, idleMs: 800, scenarios: ['bench', 'crash', 'storm', 'read'], out: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--writers') options.writers = Number(argv[++i]) || options.writers
    else if (arg === '--read-seconds') options.readSeconds = Number(argv[++i]) || options.readSeconds
    else if (arg === '--storm') options.storm = Number(argv[++i]) || options.storm
    else if (arg === '--idle-ms') options.idleMs = Number(argv[++i]) || options.idleMs
    else if (arg === '--out') options.out = argv[++i]
    else if (arg === '--scenarios') options.scenarios = String(argv[++i] || '').split(',').map((entry) => entry.trim()).filter(Boolean)
  }
  return options
}

function baseEnv(fx, extra = {}) {
  return {
    ...process.env, HOME: fx.home, USERPROFILE: fx.home, PTASK_PRESENCE_DIR: fx.presence,
    PTASK_DAEMON: '0', PTASK_DETAIL_AUTOSTART: '0', PTASK_SESSION: 'session-acceptance', ...extra,
  }
}

function runCliSync(fx, args, { timeout = 60_000, env = {}, bin = BIN } = {}) {
  return spawnSync(process.execPath, [bin, ...args, '--project', fx.root], {
    cwd: fx.root, encoding: 'utf8', windowsHide: true, timeout, env: baseEnv(fx, env),
  })
}

function runCli(fx, args, { env = {} } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(process.execPath, [BIN, ...args, '--project', fx.root, '--json'], {
      cwd: fx.root, env: baseEnv(fx, env), stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => resolve({ code: 1, stdout, stderr: `${stderr}${error.message}`, elapsedMs: Date.now() - started }))
    child.on('exit', (code) => resolve({ code, stdout, stderr, elapsedMs: Date.now() - started }))
  })
}

function must(result, label) {
  if (result.status !== 0) throw new Error(`${label} failed: ${(result.stderr || result.stdout || '').slice(0, 600)}`)
  return result.stdout ? JSON.parse(result.stdout) : null
}

async function createProject(writers) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ptask-acceptance-'))
  const fx = { base, root: path.join(base, 'project'), home: path.join(base, 'home'), presence: path.join(base, 'presence') }
  mkdirSync(fx.root, { recursive: true })
  mkdirSync(fx.home, { recursive: true })
  mkdirSync(fx.presence, { recursive: true })
  const init = runCliSync(fx, ['init'], { bin: MIGRATE_BIN })
  if (init.status !== 0) throw new Error(`init failed: ${(init.stderr || init.stdout || '').slice(0, 400)}`)
  must(runCliSync(fx, ['version', 'create', 'v1.0.0', '--name', '并发验收', '--description', '目标/范围/验收口径', '--activate', '--json']), 'version create')
  const milestone = must(runCliSync(fx, ['milestone', 'create', '--name', '并发基准', '--description', '目标', '--deliverable', '交付物', '--version', 'v1.0.0', '--json']), 'milestone create').milestone
  const taskIds = []
  for (let i = 0; i < writers; i += 1) {
    const created = must(runCliSync(fx, ['task', 'create', '--title', `基准任务-${i}`, '--milestone', milestone.code, '--json']), `create task ${i}`)
    taskIds.push(created.task.id)
  }
  const extra = must(runCliSync(fx, ['task', 'create', '--title', '崩溃恢复探针任务', '--milestone', milestone.code, '--json']), 'create crash probe').task
  // Switch to the file ledger (docs/ptask Markdown) so the file locks are exercised.
  const migrated = must(runCliSync(fx, ['migrate', 'files', '--json'], { bin: MIGRATE_BIN }), 'migrate files')
  if (migrated.dryRun !== false) throw new Error('migrate files did not run')
  return { fx, milestone, taskIds, crashProbeId: extra.id }
}

function percentile(values, p) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

async function scenarioBench(ctx, options) {
  const latencies = []
  const failures = []
  const started = Date.now()
  const perWriter = ctx.taskIds.map((taskId, index) => (async () => {
    const steps = [
      ['task', 'start', taskId],
      ['task', 'note', taskId, '--kind', 'progress', '--text', `bench-writer-${index}`],
      ['task', 'complete', taskId, '--evidence', `并发基准 writer-${index} 完成并验证`, '--version', 'v1.0.0'],
    ]
    for (const args of steps) {
      const result = await runCli(ctx.fx, [...args, '--json'], { env: { PTASK_SESSION: `session-bench-${index}` } })
      latencies.push(result.elapsedMs)
      if (result.code !== 0) failures.push({ writer: index, args: args.slice(0, 3), stderr: (result.stderr || '').slice(0, 300) })
    }
  })())
  await Promise.all(perWriter)
  const list = must(runCliSync(ctx.fx, ['task', 'list', '--all', '--json']), 'task list after bench')
  const done = list.tasks.filter((task) => ctx.taskIds.includes(task.id) && task.status === 'done')
  const lostUpdates = ctx.taskIds.length - done.length
  const elapsedMs = Date.now() - started
  return {
    writers: options.writers,
    commands: latencies.length,
    failures: failures.length,
    failureSamples: failures.slice(0, 3),
    doneTasks: done.length,
    lostUpdates,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: Math.max(0, ...latencies),
    elapsedMs,
    pass: failures.length === 0 && lostUpdates === 0,
  }
}

async function scenarioCrash(ctx) {
  const lockPath = path.join(ctx.fx.root, 'docs', 'ptask', '.ptask-write.lock')
  const script = path.join(ctx.fx.base, 'hold-lock.mjs')
  writeFileSync(script, `
import { acquireLock } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'lock.js')).href)}
const release = await acquireLock(${JSON.stringify(lockPath)}, { timeoutMs: 1000, holder: 'doomed-writer' })
process.stdout.write('locked\\n')
setTimeout(() => {}, 60000)
`, 'utf8')
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'ignore'] })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('crash holder did not acquire lock')), 8_000)
    child.stdout.on('data', (chunk) => { if (String(chunk).includes('locked')) { clearTimeout(timer); resolve() } })
    child.on('exit', () => { clearTimeout(timer); reject(new Error('crash holder exited early')) })
  })
  child.kill('SIGKILL')
  await new Promise((resolve) => child.once('exit', resolve))
  const stalePresent = existsSync(lockPath)
  const started = Date.now()
  const result = await runCli(ctx.fx, ['task', 'note', ctx.crashProbeId, '--kind', 'progress', '--text', 'crash-recovery-ok'], { env: { PTASK_SESSION: 'session-crash-recovery' } })
  const recoveryMs = Date.now() - started
  return { staleLockLeftBehind: stalePresent, recovered: result.code === 0, recoveryMs, pass: stalePresent && result.code === 0 }
}

function liveWorkers(runtimeDir) {
  try {
    return readdirSync(path.join(runtimeDir, 'workers')).filter((name) => name.endsWith('.json')).map((name) => Number(name.replace(/\.json$/, ''))).filter((pid) => {
      try { process.kill(pid, 0); return true } catch { return false }
    })
  } catch { return [] }
}

async function scenarioStorm(ctx, options) {
  const runtimeDir = path.join(ctx.fx.base, 'daemon-runtime')
  mkdirSync(runtimeDir, { recursive: true })
  let peakWorkers = 0
  let polling = true
  const poller = (async () => {
    while (polling) {
      peakWorkers = Math.max(peakWorkers, liveWorkers(runtimeDir).length)
      await sleep(25)
    }
  })()
  const started = Date.now()
  const results = await Promise.all(Array.from({ length: options.storm }, (_, index) => runCli(ctx.fx, ['status'], {
    env: { PTASK_DAEMON: '1', PTASK_DAEMON_DIR: runtimeDir, PTASK_DAEMON_IDLE_MS: String(options.idleMs), PTASK_SESSION: `session-storm-${index}` },
  })))
  const stormElapsedMs = Date.now() - started
  const failures = results.filter((result) => result.code !== 0)
  // Load ended: wait for the idle worker to exit (acceptance window 60s).
  const idleStarted = Date.now()
  let workers = liveWorkers(runtimeDir)
  while (workers.length > 0 && Date.now() - idleStarted < 60_000) {
    await sleep(50)
    workers = liveWorkers(runtimeDir)
  }
  polling = false
  await poller
  const returnToBaselineMs = Date.now() - idleStarted
  let events = []
  try { events = JSON.parse(readFileSync(path.join(runtimeDir, 'events.json'), 'utf8')) } catch { events = [] }
  const idleExit = events.some((event) => event.type === 'exit' && event.reason === 'idle')
  return {
    concurrency: options.storm,
    requestsOk: results.length - failures.length,
    failures: failures.length,
    peakWorkers,
    stormElapsedMs,
    returnedToBaseline: workers.length === 0,
    returnToBaselineMs,
    idleExitRecorded: idleExit,
    idleMs: options.idleMs,
    pass: failures.length === 0 && peakWorkers <= 2 && workers.length === 0 && idleExit && returnToBaselineMs <= 60_000,
  }
}

async function scenarioRead(ctx, options) {
  const env = baseEnv(ctx.fx)
  const session = 'session-read-lock-holder'
  touchHeartbeat(session, { command: 'hold-read-lock' }, env)
  const held = await acquireLock(path.join(ctx.fx.root, 'docs', 'ptask', '.ptask-write.lock'), {
    timeoutMs: 2_000, session, heartbeatMs: 5_000, holder: 'acceptance-writer', env,
  })
  const cmds = [['status'], ['task', 'list', '--all'], ['version', 'list'], ['task', 'show', ctx.taskIds[0] || ctx.crashProbeId]]
  let reads = 0
  let conflicts = 0
  let otherFailures = 0
  const latencies = []
  const started = Date.now()
  try {
    while (Date.now() - started < options.readSeconds * 1000) {
      const args = cmds[reads % cmds.length]
      const result = await runCli(ctx.fx, args, { env: { PTASK_SESSION: 'session-reader' } })
      reads += 1
      latencies.push(result.elapsedMs)
      if (/CONFLICT/.test(result.stderr || '') || result.code === 4) conflicts += 1
      else if (result.code !== 0) otherFailures += 1
    }
  } finally {
    await held()
  }
  const lockHeldMs = Date.now() - started
  return {
    lockHeldMs,
    reads,
    conflicts,
    otherFailures,
    maxMs: Math.max(0, ...latencies),
    p95Ms: percentile(latencies, 95),
    pass: reads > 0 && conflicts === 0 && otherFailures === 0,
  }
}

async function cleanup(base) {
  for (let i = 0; i < 15; i += 1) {
    try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }); return } catch { await sleep(150) }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const needsProject = options.scenarios.some((name) => ['bench', 'crash', 'read'].includes(name))
  let ctx = null
  const report = { generatedAt: new Date().toISOString(), project: null, options, scenarios: {}, pass: true }
  try {
    if (needsProject) {
      ctx = await createProject(Math.max(1, options.writers))
      report.project = { root: ctx.fx.root, milestone: ctx.milestone.code, writers: ctx.taskIds.length, fileLedger: existsSync(path.join(ctx.fx.root, 'docs', 'ptask', 'v1.0.0')) }
    }
    if (options.scenarios.includes('bench')) report.scenarios.bench = await scenarioBench(ctx, options)
    if (options.scenarios.includes('crash')) report.scenarios.crash = await scenarioCrash(ctx)
    if (options.scenarios.includes('storm')) report.scenarios.storm = await scenarioStorm(ctx, options)
    if (options.scenarios.includes('read')) report.scenarios.readAvailability = await scenarioRead(ctx, options)
    report.pass = Object.values(report.scenarios).every((entry) => entry && entry.pass === true)
    report.summary = Object.entries(report.scenarios).map(([name, entry]) => `${name}: ${entry.pass ? 'PASS' : 'FAIL'}`).join(' · ')
    const text = JSON.stringify(report, null, 2)
    if (options.out) writeFileSync(options.out, `${text}\n`, 'utf8')
    process.stdout.write(`${text}\n`)
    process.exitCode = report.pass ? 0 : 1
  } finally {
    if (ctx) await cleanup(ctx.fx.base)
  }
}

main().catch((error) => {
  process.stderr.write(`[concurrency-acceptance] ${error?.stack || error}\n`)
  process.exitCode = 1
})
