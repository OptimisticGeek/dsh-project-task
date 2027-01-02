#!/usr/bin/env node
/**
 * Resident ptask worker.
 *
 * Started detached by the first CLI call. It owns the loaded CLI modules and
 * executes every subsequent request in this same PID. Requests are serialized
 * so process-wide cwd/env/stdout/exitCode fixtures stay isolated per caller.
 */
import net from 'node:net'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
// Must evaluate before the CLI modules import node:sqlite: the worker's
// per-request stderr capture must carry only command output, never the Node 22
// ExperimentalWarning banner.
import '../quiet-sqlite-warning.js'
import { main } from '../cli/main.mjs'
import { reportError } from '../cli/output.mjs'
import { configFor } from '../config.js'
import { DocIndex } from '../index/sync.js'
import { releaseAllHeldLocksSync } from '../lock.js'
import { isFileLedger } from '../ledger/file-ledger.js'
import {
  DAEMON_HOST, DAEMON_PROTOCOL, DEFAULT_DAEMON_IDLE_MS, DEFAULT_DAEMON_MAX_LIFETIME_MS,
  appendDaemonError, appendDaemonEvent, createLineReader, daemonRuntimeDir,
  encodeFrame, ensureRuntimeDir, packageVersion, pidAlive, readDaemonState, removeDaemonState,
  registerProcess, unregisterProcess, writeDaemonState, codeStamp,
} from './protocol.mjs'

function workerArg(name) {
  const args = process.argv.slice(2)
  const index = args.indexOf(name)
  return index >= 0 && typeof args[index + 1] === 'string' ? args[index + 1] : ''
}

const runtimeDir = path.resolve(workerArg('--runtime-dir') || daemonRuntimeDir(process.env))
const version = workerArg('--version') || packageVersion()

// File-ledger projects get a resident watcher (S1) + git tree poll (S2) once
// the daemon has served any command for them. External Markdown edits / pulls
// are then folded into the index in the background; read paths also reconcile
// on demand, so correctness never depends on the watcher being alive.
const fileWatchers = new Map()

function detectProjectRoot(argv) {
  let start = process.cwd()
  const index = argv.indexOf('--root')
  if (index >= 0 && typeof argv[index + 1] === 'string' && argv[index + 1]) start = path.resolve(argv[index + 1])
  let dir = start
  for (let i = 0; i < 12; i++) {
    if (existsSync(path.join(dir, 'docs', 'ptask'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function ensureFileWatcher(root) {
  if (!root) return
  const key = path.resolve(root)
  if (fileWatchers.has(key)) return
  try {
    if (!isFileLedger(key)) return
    const config = configFor(key)
    const index = new DocIndex({ root: key, config })
    if (!index.isInitialized()) index.init()
    const watcher = index.startWatcher({ debounceMs: 250, gitPollMs: 3000 })
    fileWatchers.set(key, { index, watcher })
  } catch { /* best effort: on-demand reconcile still keeps reads correct */ }
}

/** T-0599: exactly one watcher per project; every watcher is closed before the worker exits. */
function stopAllFileWatchers() {
  for (const entry of fileWatchers.values()) {
    try { entry.watcher?.stop?.() } catch { /* ignore */ }
    try { entry.index?.close?.() } catch { /* ignore */ }
  }
  fileWatchers.clear()
}

// Captured once at startup: if lib/ changes underneath, this stays the old
// fingerprint so the launcher/doctor can report that the worker is stale.
const codeStampAtStart = codeStamp()
const idleRaw = workerArg('--idle-ms') || process.env.PTASK_DAEMON_IDLE_MS || String(DEFAULT_DAEMON_IDLE_MS)
const idleOption = Number(idleRaw)
const idleMs = Number.isFinite(idleOption) && idleOption > 0 ? Math.floor(idleOption) : 0
const maxLifetimeRaw = workerArg('--max-lifetime-ms') || process.env.PTASK_DAEMON_MAX_LIFETIME_MS || String(DEFAULT_DAEMON_MAX_LIFETIME_MS)
const maxLifetimeOption = Number(maxLifetimeRaw)
const maxLifetimeMs = Number.isFinite(maxLifetimeOption) && maxLifetimeOption > 0 ? Math.floor(maxLifetimeOption) : 0
const startedAtMs = Date.now()
const startedAt = new Date(startedAtMs).toISOString()

let server = null
let state = null
let shuttingDown = false
let finalizing = false
let queueTail = Promise.resolve()
let idleTimer = null
let expiryReason = null
let activeSocket = null
let shutdownSocket = null
const sockets = new Set()
const stats = { requests: 0, completed: 0, failed: 0, active: 0, queued: 0, totalMs: 0, lastMs: 0 }

class EarlyExit extends Error {
  constructor(code) {
    super(`command requested exit ${code}`)
    this.code = code
  }
}

function infoSnapshot() {
  return {
    pid: process.pid,
    version,
    protocol: DAEMON_PROTOCOL,
    codeStamp: codeStampAtStart,
    startedAt,
    uptimeMs: Math.max(0, Date.now() - startedAtMs),
    port: state?.port || null,
    requests: stats.requests,
    completed: stats.completed,
    failed: stats.failed,
    active: stats.active,
    queued: stats.queued,
    avgMs: stats.completed ? Math.round((stats.totalMs / stats.completed) * 100) / 100 : 0,
    lastMs: stats.lastMs,
    idleMs,
    maxLifetimeMs,
    watchers: fileWatchers.size,
  }
}

function safeSend(socket, message) {
  try {
    if (socket && !socket.destroyed && socket.writable) socket.write(encodeFrame(message))
  } catch {
    /* a disconnected client never affects the resident worker */
  }
}

function authorized(message) {
  if (!state || typeof message?.token !== 'string') return false
  const given = Buffer.from(message.token, 'utf8')
  const expected = Buffer.from(state.token, 'utf8')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

function applyEnvironment(incoming) {
  const next = {}
  for (const [key, value] of Object.entries(incoming || {})) {
    if (typeof value === 'string') next[key] = value
  }
  for (const key of Object.keys(process.env)) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) delete process.env[key]
  }
  for (const [key, value] of Object.entries(next)) process.env[key] = value
}

function installCapture(captured) {
  const route = (name) => (chunk, encoding, callback) => {
    let enc = encoding
    let done = callback
    if (typeof encoding === 'function') {
      done = encoding
      enc = undefined
    }
    let text = ''
    if (Buffer.isBuffer(chunk)) text = chunk.toString(typeof enc === 'string' && enc !== 'buffer' ? enc : 'utf8')
    else if (chunk instanceof Uint8Array) text = Buffer.from(chunk).toString(typeof enc === 'string' && enc !== 'buffer' ? enc : 'utf8')
    else text = String(chunk)
    captured[name] += text
    if (typeof done === 'function') process.nextTick(done)
    return true
  }
  const original = {
    stdout: process.stdout.write,
    stderr: process.stderr.write,
    exit: process.exit,
  }
  process.stdout.write = route('stdout')
  process.stderr.write = route('stderr')
  process.exit = (code) => { throw new EarlyExit(typeof code === 'number' ? code : Number(code) || 0) }
  return () => {
    process.stdout.write = original.stdout
    process.stderr.write = original.stderr
    process.exit = original.exit
  }
}

async function executeRequest(message) {
  stats.requests += 1
  stats.active += 1
  const started = process.hrtime.bigint()
  const argv = Array.isArray(message.argv) ? message.argv.map(String) : []
  const captured = { stdout: '', stderr: '' }
  let restore = null
  let exitCode = 0
  let daemonError = false
  try {
    if (!Array.isArray(message.argv)) throw new Error('exec request requires argv array')
    if (typeof message.cwd !== 'string' || !message.cwd.trim()) throw new Error('exec request requires cwd')
    process.chdir(message.cwd)
    // Explicit per-call environment; omitted only for internal direct probes.
    if (message.env && typeof message.env === 'object') applyEnvironment(message.env)
    process.exitCode = undefined
    restore = installCapture(captured)
    try {
      await main(argv)
      exitCode = Number.isInteger(process.exitCode) ? process.exitCode : 0
      // T-0547: retired commands (detail/skill) no longer need watcher exclusions.
      if (exitCode === 0 && argv[0] !== 'daemon') ensureFileWatcher(detectProjectRoot(argv))
    } catch (error) {
      if (error instanceof EarlyExit) exitCode = error.code
      else reportError(error, argv.includes('--json'))
      exitCode = error instanceof EarlyExit ? error.code : (Number.isInteger(process.exitCode) ? process.exitCode : 1)
    }
  } catch (error) {
    daemonError = true
    exitCode = 1
    const messageText = error && error.message ? error.message : String(error)
    captured.stderr += `${argv.includes('--json') ? `${JSON.stringify({ ok: false, code: 'IO_ERROR', message: messageText })}\n` : `[IO_ERROR] ${messageText}\n`}`
  } finally {
    if (restore) restore()
    process.exitCode = undefined
    const elapsedMs = Math.round((Number(process.hrtime.bigint() - started) / 1e6) * 100) / 100
    stats.active = Math.max(0, stats.active - 1)
    stats.completed += 1
    stats.totalMs += elapsedMs
    stats.lastMs = elapsedMs
    if (exitCode !== 0 || daemonError) stats.failed += 1
    armIdle()
    if (expiryReason && stats.active <= 1 && stats.queued === 0) setTimeout(() => finalize(expiryReason), 30).unref()
    return {
      type: 'result',
      id: message.id ?? null,
      ok: true,
      exitCode,
      stdout: captured.stdout,
      stderr: captured.stderr,
      elapsedMs,
      pid: process.pid,
      daemonError: daemonError || undefined,
    }
  }
}

function armIdle() {
  if (!idleMs || shuttingDown) return
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (stats.active === 0 && stats.queued === 0) finalize('idle')
  }, idleMs)
  idleTimer.unref()
}

function armMaxLifetime() {
  if (!maxLifetimeMs || shuttingDown) return
  const timer = setTimeout(() => {
    if (stats.active === 0 && stats.queued === 0) finalize('max-lifetime')
    else expiryReason = expiryReason || 'max-lifetime'
  }, maxLifetimeMs)
  timer.unref()
}

function finalize(reason = 'shutdown') {
  if (finalizing) return
  finalizing = true
  if (idleTimer) clearTimeout(idleTimer)
  stopAllFileWatchers()
  // Never exit while still owning a lock file: an orphaned live-PID lock would
  // block the next write until its stale timeout (or longer with a fresh
  // session heartbeat). Best-effort synchronous release before process exit.
  try { releaseAllHeldLocksSync() } catch { /* ignore */ }
  unregisterProcess(runtimeDir, 'worker', process.pid)
  appendDaemonEvent(runtimeDir, {
    type: 'exit', pid: process.pid, reason, uptimeMs: Math.max(0, Date.now() - startedAtMs), requests: stats.requests,
  })
  removeDaemonState(runtimeDir, process.pid)
  try { server?.close() } catch { /* already closing */ }
  for (const socket of sockets) {
    if (reason === 'shutdown' && socket === shutdownSocket) continue
    try { socket.destroy() } catch { /* ignore */ }
  }
  sockets.clear()
  // Give the final response a chance to flush before this process exits.
  setTimeout(() => process.exit(0), 40).unref()
  setTimeout(() => process.exit(0), 160).unref()
}

function scheduleExec(socket, message) {
  stats.queued += 1
  const job = queueTail.then(async () => {
    stats.queued = Math.max(0, stats.queued - 1)
    activeSocket = socket
    try {
      return await executeRequest(message)
    } finally {
      activeSocket = null
    }
  }).catch((error) => ({
    type: 'result', id: message.id ?? null, ok: true, exitCode: 1, stdout: '', stderr: `[IO_ERROR] ${error?.message || String(error)}\n`, elapsedMs: 0, pid: process.pid, daemonError: true,
  }))
  queueTail = job.then((result) => {
    safeSend(socket, result)
    if (shuttingDown && stats.queued === 0 && stats.active === 0) setTimeout(() => finalize('shutdown'), 25).unref()
  })
  return job
}

function handleMessage(socket, message) {
  if (!message || typeof message !== 'object') {
    safeSend(socket, { type: 'error', ok: false, code: 'BAD_REQUEST', message: 'invalid message' })
    return
  }
  if (!authorized(message)) {
    safeSend(socket, { type: 'error', id: message.id ?? null, ok: false, code: 'UNAUTHORIZED', message: 'daemon token mismatch' })
    socket.end()
    return
  }
  if (message.type === 'info') {
    safeSend(socket, { type: 'info', id: message.id ?? null, ok: true, info: infoSnapshot() })
    return
  }
  if (message.type === 'shutdown') {
    safeSend(socket, { type: 'shutdown', id: message.id ?? null, ok: true, pid: process.pid })
    shuttingDown = true
    shutdownSocket = socket
    try { socket.end() } catch { /* ignore */ }
    try { server.close() } catch { /* ignore */ }
    if (stats.queued === 0 && stats.active === 0) setImmediate(() => finalize('shutdown'))
    return
  }
  if (message.type === 'exec') {
    if (shuttingDown) {
      safeSend(socket, { type: 'error', id: message.id ?? null, ok: false, code: 'STOPPING', message: 'daemon is stopping' })
      return
    }
    void scheduleExec(socket, message)
    return
  }
  safeSend(socket, { type: 'error', id: message.id ?? null, ok: false, code: 'BAD_REQUEST', message: `unknown message type: ${String(message.type)}` })
}

try {
  process.title = 'ptask-daemon'
  ensureRuntimeDir(runtimeDir)
  registerProcess(runtimeDir, 'worker', process.pid, { version, startedAt: new Date(startedAtMs).toISOString() })
  state = {
    pid: process.pid,
    host: DAEMON_HOST,
    port: 0,
    token: randomBytes(32).toString('hex'),
    protocol: DAEMON_PROTOCOL,
    version,
    codeStamp: codeStampAtStart,
    startedAt,
    runtimeDir,
    idleMs,
  }
  server = net.createServer((socket) => {
    sockets.add(socket)
    socket.setNoDelay(true)
    const read = createLineReader((message, error) => {
      if (error || message === null) {
        safeSend(socket, { type: 'error', ok: false, code: 'BAD_REQUEST', message: `invalid JSON frame: ${error?.message || 'empty'}` })
        return
      }
      handleMessage(socket, message)
    })
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => read(chunk))
    socket.on('error', () => { /* client disconnected */ })
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('error', (error) => {
    appendDaemonError(runtimeDir, `server error: ${error?.stack || error}`)
    finalize('server-error')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, DAEMON_HOST, resolve)
  })
  server.removeListener('error', () => {})
  const address = server.address()
  state.port = address.port

  // T-0597 self-check: never fight a newer live worker for state.json. If a
  // newer worker published state while we were starting, exit quietly; if an
  // older worker is still alive, publish our state and let it observe the
  // newer owner and self-terminate.
  const existing = readDaemonState(runtimeDir)
  if (existing && existing.pid !== process.pid && pidAlive(existing.pid) && Date.parse(existing.startedAt || 0) > startedAtMs) {
    appendDaemonEvent(runtimeDir, { type: 'exit', pid: process.pid, reason: 'superseded-at-start', uptimeMs: 0 })
    process.exit(0)
  }
  writeDaemonState(runtimeDir, state)

  // T-0597: when a newer worker takes over state.json, the old worker exits.
  const supervisor = setInterval(() => {
    const current = readDaemonState(runtimeDir)
    if (!current) return
    if (current.pid === process.pid) return
    if (Date.parse(current.startedAt || 0) > startedAtMs && pidAlive(current.pid)) finalize('superseded')
  }, 500)
  supervisor.unref()

  armIdle()
  armMaxLifetime()
  const stop = () => finalize('signal')
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  process.on('uncaughtException', (error) => {
    appendDaemonError(runtimeDir, `uncaught: ${error?.stack || error}`)
    finalize('uncaught')
  })
  process.on('unhandledRejection', (error) => {
    appendDaemonError(runtimeDir, `unhandled: ${error?.stack || error}`)
  })
} catch (error) {
  appendDaemonError(runtimeDir, `startup failed: ${error?.stack || error}`)
  process.exitCode = 1
}
