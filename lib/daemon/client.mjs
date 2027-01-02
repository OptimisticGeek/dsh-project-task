/**
 * Thin daemon client / supervisor.
 *
 * Imported by bin/ptask.mjs before any task/CLI modules. Keep it built-in-only
 * so a normal invocation is a small launcher while the resident worker reuses
 * the already-loaded application.
 */
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tryAcquireLockSync } from '../lock.js'
import {
  DAEMON_HOST, DAEMON_PROTOCOL, appendDaemonError, bypassReason, createLineReader,
  daemonErrorPath, daemonLockPath, daemonRuntimeDir, readDaemonEvents,
  encodeFrame, ensureRuntimeDir, packageVersion, pidAlive, readDaemonState, codeStamp,
  removeDaemonState,
} from './protocol.mjs'

const WORKER_ENTRY = fileURLToPath(new URL('./worker.mjs', import.meta.url))
const VERSION = packageVersion()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function daemonError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/** One authenticated request on a fresh connection. */
function rawRequest(state, message, { timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const socket = net.createConnection({ host: DAEMON_HOST, port: state.port })
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    const read = createLineReader((value, error) => {
      if (error) finish(daemonError('DAEMON_PROTOCOL', `守护进程返回了无法解析的数据：${error.message}`))
      else if (value?.type === 'error') finish(daemonError(value.code || 'DAEMON_ERROR', value.message || '守护进程拒绝请求'))
      else finish(null, value)
    })
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      if (timeoutMs > 0) timer = setTimeout(() => finish(daemonError('DAEMON_TIMEOUT', `守护进程在 ${timeoutMs}ms 内未响应`)), timeoutMs)
      try {
        socket.write(encodeFrame({ ...message, token: state.token, protocol: DAEMON_PROTOCOL }))
      } catch (error) {
        finish(error)
      }
    })
    socket.on('data', (chunk) => read(chunk))
    socket.on('error', (error) => finish(error))
    socket.on('close', () => {
      if (!settled) finish(daemonError('DAEMON_CLOSED', '守护进程连接已关闭'))
    })
  })
}

async function probe(state, timeoutMs = 1200) {
  try {
    const response = await rawRequest(state, { type: 'info' }, { timeoutMs })
    if (response?.type !== 'info' || !response.info) return { ok: false, reason: 'bad-info' }
    return { ok: true, info: response.info }
  } catch (error) {
    return { ok: false, reason: error?.code || 'error', message: error?.message || String(error) }
  }
}

function compatible(info) {
  return Boolean(info && info.protocol === DAEMON_PROTOCOL && info.version === VERSION)
}

/** True when a resident worker was started from a different lib/ fingerprint. */
function codeStale(info) {
  return Boolean(info && typeof info.codeStamp === 'string' && info.codeStamp !== 'unknown' && info.codeStamp !== codeStamp())
}

function warnStaleCode(info) {
  if (!codeStale(info)) return false
  process.stderr.write(`⚠ ptask 代码已更新，但常驻 worker（PID ${info.pid}，版本 ${info.version}）仍运行旧代码（代码指纹 ${info.codeStamp}，当前 ${codeStamp()}）；执行 ptask daemon restart（或升级版本）后新代码才会生效。\n`)
  return true
}

function tryAcquireLock(runtimeDir) {
  // Unified lock lib (T-0595): non-blocking single-flight start lock with
  // dead-PID/age reclaim; returns a releaser or null.
  try {
    return tryAcquireLockSync(daemonLockPath(runtimeDir), {
      timeoutMs: 0,
      staleMs: 15_000,
      heartbeatMs: 0,
      holder: 'daemon-start',
      command: 'daemon-start',
    })
  } catch (error) {
    throw daemonError('DAEMON_START_FAILED', `无法创建守护进程启动锁：${error.message}`)
  }
}

function spawnWorker(runtimeDir, env) {
  const childEnv = { ...env, PTASK_DAEMON_ACTIVE: '1' }
  if (process.versions.electron) childEnv.ELECTRON_RUN_AS_NODE = '1'
  const args = [WORKER_ENTRY, '--runtime-dir', runtimeDir, '--version', VERSION]
  if (env?.PTASK_DAEMON_IDLE_MS) args.push('--idle-ms', String(env.PTASK_DAEMON_IDLE_MS))
  let child
  try {
    child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv })
  } catch (error) {
    throw daemonError('DAEMON_START_FAILED', `无法启动守护进程：${error.message}`)
  }
  child.on('error', () => {})
  child.unref()
  return child
}

export async function stopDaemon(state, runtimeDir, { timeoutMs = 2500, force = true } = {}) {
  if (!state) return { stopped: false, running: false }
  let authorizedReply = false
  try {
    const response = await rawRequest(state, { type: 'shutdown' }, { timeoutMs: 600 })
    authorizedReply = response?.type === 'shutdown' && response.ok === true && response.pid === state.pid
  } catch {
    authorizedReply = false
  }
  const waitDead = async (budgetMs) => {
    const deadline = Date.now() + budgetMs
    while (Date.now() < deadline) {
      if (!pidAlive(state.pid)) return true
      await sleep(25)
    }
    return !pidAlive(state.pid)
  }
  if (await waitDead(timeoutMs)) {
    removeDaemonState(runtimeDir, state.pid)
    return { stopped: true, running: false, pid: state.pid }
  }
  // T-0597: an unresponsive/looping worker must not block the next start.
  // The state file (0600) names this PID as our daemon, so escalating to a
  // signal is safe; the caller only spawns after the old PID is really gone.
  if (force || authorizedReply) {
    try { process.kill(state.pid, 'SIGTERM') } catch { /* already gone */ }
    if (await waitDead(1200)) {
      removeDaemonState(runtimeDir, state.pid)
      return { stopped: true, running: false, pid: state.pid }
    }
    try { process.kill(state.pid, 'SIGKILL') } catch { /* already gone */ }
    if (await waitDead(600)) {
      removeDaemonState(runtimeDir, state.pid)
      return { stopped: true, running: false, pid: state.pid }
    }
  }
  return { stopped: false, running: true, pid: state.pid }
}

/**
 * Return the compatible resident process, waiting for a concurrent starter or
 * spawning exactly one detached worker. Version/protocol mismatches replace
 * the old daemon so an upgraded CLI never executes stale cached modules.
 */
export async function ensureDaemon(options = {}) {
  const env = options.env || process.env
  const runtimeDir = path.resolve(options.runtimeDir || daemonRuntimeDir(env))
  ensureRuntimeDir(runtimeDir)
  const timeout = Number(options.timeoutMs) || Number(env.PTASK_DAEMON_STARTUP_TIMEOUT_MS) || 15_000
  const deadline = Date.now() + timeout

  const inspectExisting = async () => {
    const state = readDaemonState(runtimeDir)
    // No readable state: either no daemon yet or a concurrent starter is about
    // to atomically publish it. Never delete a state file here; a winner may
    // have written it between our read and any cleanup.
    if (!state) return null
    const stopAndConfirm = async () => {
      const stopped = await stopDaemon(state, runtimeDir)
      if (!stopped.stopped) return { wait: true }
      removeDaemonState(runtimeDir, state.pid)
      return null
    }
    if (state.protocol !== DAEMON_PROTOCOL || state.version !== VERSION) return stopAndConfirm()
    // A busy worker may be slow to answer `info` (e.g. synchronous parsing of a
    // large ledger under CPU contention): retry before calling it dead so a
    // single slow probe never kills a healthy worker mid-request.
    let result = { ok: false }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      result = await probe(state, 1500)
      if (result.ok || !pidAlive(state.pid)) break
      await sleep(150)
    }
    if (result.ok && compatible(result.info) && result.info.pid === state.pid) {
      // Startup/upgrade freshness: a live worker whose loaded code no longer
      // matches the installed code is replaced automatically, so the next
      // command runs new code.
      if (codeStale(result.info)) return stopAndConfirm()
      return { state, info: result.info, started: false, runtimeDir }
    }
    if (!pidAlive(state.pid)) {
      removeDaemonState(runtimeDir, state.pid)
      return null
    }
    // The state file records the worker's code fingerprint too: a stale-code
    // worker is replaced even when unresponsive, while a fresh same-code worker
    // gets a grace window (wait, never spawn a second one next to it).
    const stateCodeStale = typeof state.codeStamp === 'string' && state.codeStamp !== 'unknown' && state.codeStamp !== codeStamp()
    const ageMs = Date.now() - Date.parse(state.startedAt || 0)
    if (!stateCodeStale && Number.isFinite(ageMs) && ageMs < 15_000) return { wait: true }
    // Live but unresponsive or incompatible: stop it and wait for exit; never
    // spawn a second worker while the old PID is still alive.
    return stopAndConfirm()
  }

  while (Date.now() < deadline) {
    const existing = await inspectExisting()
    if (existing?.wait) {
      await sleep(40)
      continue
    }
    if (existing) return existing
    let startLock = null
    try {
      startLock = tryAcquireLock(runtimeDir)
    } catch (error) {
      throw error?.code === 'DAEMON_START_FAILED' ? error : daemonError('DAEMON_START_FAILED', `无法创建守护进程启动锁：${error.message}`)
    }
    if (!startLock) {
      await sleep(30)
      continue
    }
    try {
      // Another starter may have become ready between our probe and lock.
      const raced = await inspectExisting()
      if (raced) return raced
      spawnWorker(runtimeDir, env)
      while (Date.now() < deadline) {
        const state = readDaemonState(runtimeDir)
        if (state && state.protocol === DAEMON_PROTOCOL && state.version === VERSION) {
          const result = await probe(state, 1500)
          if (result.ok && compatible(result.info) && result.info.pid === state.pid) {
            return { state, info: result.info, started: true, runtimeDir }
          }
        }
        await sleep(35)
      }
      let log = ''
      try { log = readFileSync(daemonErrorPath(runtimeDir), 'utf8').slice(-600) } catch { /* none */ }
      throw daemonError('DAEMON_START_TIMEOUT', `ptask 守护进程未在 ${timeout}ms 内就绪${log ? `：${log.trim()}` : ''}`)
    } catch (error) {
      if (error?.code === 'DAEMON_START_TIMEOUT') throw error
      appendDaemonError(runtimeDir, `launcher: ${error?.stack || error}`)
      await sleep(40)
    } finally {
      if (startLock) {
        try { startLock.releaseSync() } catch { /* ignore */ }
        startLock = null
      }
    }
  }
  throw daemonError('DAEMON_START_TIMEOUT', `ptask 守护进程未在 ${timeout}ms 内就绪`)
}

export async function daemonStatus(options = {}) {
  const env = options.env || process.env
  const runtimeDir = path.resolve(options.runtimeDir || daemonRuntimeDir(env))
  const state = readDaemonState(runtimeDir)
  if (!state) return { ok: true, running: false, runtimeDir, events: readDaemonEvents(runtimeDir) }
  const result = await probe(state, Number(options.timeoutMs) || 1200)
  if (!result.ok) {
    return {
      ok: true, running: false, stale: true, pid: state.pid, version: state.version,
      startedAt: state.startedAt, runtimeDir, reason: result.reason, compatible: state.version === VERSION && state.protocol === DAEMON_PROTOCOL,
      events: readDaemonEvents(runtimeDir),
    }
  }
  return { ok: true, running: true, ...result.info, runtimeDir, compatible: compatible(result.info), codeStale: codeStale(result.info), codeStampCurrent: codeStamp(), events: readDaemonEvents(runtimeDir) }
}

/** Persistent connection for batch/session callers: one client process, one socket, N commands. */
class DaemonSession {
  constructor(state) {
    this.state = state
    this.socket = null
    this.pending = new Map()
    this.closed = false
    this.nextId = 1
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: DAEMON_HOST, port: this.state.port })
      this.socket = socket
      socket.setEncoding('utf8')
      let connected = false
      const read = createLineReader((message, error) => {
        if (error || !message) {
          this.failAll(daemonError('DAEMON_PROTOCOL', `守护进程返回无效响应：${error?.message || 'empty'}`))
          return
        }
        const waiter = this.pending.get(message.id ?? null)
        if (!waiter) return
        this.pending.delete(message.id ?? null)
        if (waiter.timer) clearTimeout(waiter.timer)
        if (message.type === 'error') waiter.reject(daemonError(message.code || 'DAEMON_ERROR', message.message || '守护进程拒绝请求'))
        else waiter.resolve(message)
      })
      socket.on('data', (chunk) => read(chunk))
      socket.on('connect', () => { connected = true; resolve() })
      socket.on('error', (error) => {
        if (!connected) reject(error)
        else this.failAll(daemonError('DAEMON_CLOSED', `ptask 守护进程连接中断：${error.message}`))
      })
      socket.on('close', () => {
        this.closed = true
        if (!connected) reject(daemonError('DAEMON_CLOSED', '无法连接 ptask 守护进程'))
        else this.failAll(daemonError('DAEMON_CLOSED', 'ptask 守护进程连接已关闭'))
      })
    })
    return this
  }

  failAll(error) {
    this.closed = true
    for (const waiter of this.pending.values()) {
      if (waiter.timer) clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this.pending.clear()
  }

  request(message, { timeoutMs = 0 } = {}) {
    if (this.closed || !this.socket || this.socket.destroyed) return Promise.reject(daemonError('DAEMON_CLOSED', 'ptask 守护进程连接不可用'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null }
      if (timeoutMs > 0) waiter.timer = setTimeout(() => {
        this.pending.delete(id)
        reject(daemonError('DAEMON_TIMEOUT', `守护进程在 ${timeoutMs}ms 内未响应请求 ${id}`))
      }, timeoutMs)
      this.pending.set(id, waiter)
      try {
        this.socket.write(encodeFrame({ ...message, id, token: this.state.token, protocol: DAEMON_PROTOCOL }))
      } catch (error) {
        this.pending.delete(id)
        if (waiter.timer) clearTimeout(waiter.timer)
        reject(error)
      }
    })
  }

  close() {
    this.closed = true
    try { this.socket?.end() } catch { /* ignore */ }
    this.failAll(daemonError('DAEMON_CLOSED', '批量会话已关闭'))
  }
}

function jsonOut(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

function textOut(lines) {
  process.stdout.write(`${lines.join('\n')}\n`)
}

const DAEMON_HELP = [
  'ptask daemon — 本机常驻守护进程',
  '',
  '  ptask daemon status [--json]       查看常驻进程 PID、端口、版本、请求数、队列与平均耗时',
  '  ptask daemon start [--json]        没有常驻进程时启动；已有兼容进程则复用',
  '  ptask daemon restart [--json]      停止当前进程并启动新的常驻进程',
  '  ptask daemon stop [--json]         优雅停止并清理状态文件',
  '  ptask daemon run                   单个常驻连接从 stdin 读取 JSONL 命令并逐条输出 NDJSON 结果',
  '',
  '环境变量：',
  '  PTASK_DAEMON=0                     禁用透明守护代理，本次直接在本地进程执行',
  '  PTASK_DAEMON_DIR=<dir>             隔离的运行目录（状态/令牌/日志；测试或高级用法）',
  '  PTASK_DAEMON_IDLE_MS=<ms>          空闲自动退出窗口，默认 30000（0=一直常驻）',
  '  PTASK_DAEMON_MAX_LIFETIME_MS=<ms>  最大存活期，默认 1800000（0=不限）',
  '',
  'ptask daemon run 每条输入：["task","list","--json"] 或 {"argv":[...],"cwd":"相对/绝对路径","env":{"KEY":"值","UNSET":null}}',
]

async function runBatch(linesInput, env, baseCwd) {
  const ensured = await ensureDaemon({ env })
  warnStaleCode(ensured.info)
  const session = await new DaemonSession(ensured.state).connect()
  const baseEnv = { ...env }
  let ordinal = 0
  let completed = 0
  let inputDone = false
  let overall = 0
  const pending = []
  const maybeFinish = () => {
    if (!inputDone || completed < ordinal) return
    session.close()
    process.exitCode = overall
  }
  const output = (value) => new Promise((resolve) => {
    try {
      if (process.stdout.write(`${JSON.stringify(value)}\n`)) resolve()
      else process.stdout.once('drain', resolve)
    } catch { resolve() }
  })
  const send = (spec) => {
    ordinal += 1
    const externalId = spec && !Array.isArray(spec) && spec.id !== undefined ? spec.id : ordinal
    let argv
    let cwd = baseCwd
    let requestEnv = baseEnv
    let valid = true
    if (Array.isArray(spec)) {
      argv = spec
    } else if (spec && typeof spec === 'object') {
      argv = spec.argv
      if (typeof spec.cwd === 'string' && spec.cwd.trim()) cwd = path.resolve(baseCwd, spec.cwd)
      if (spec.env && typeof spec.env === 'object') {
        requestEnv = { ...baseEnv }
        for (const [key, value] of Object.entries(spec.env)) {
          if (value === null) delete requestEnv[key]
          else if (typeof value === 'string') requestEnv[key] = value
          else valid = false
        }
      }
    } else valid = false
    if (!Array.isArray(argv) || !argv.length || !argv.every((arg) => typeof arg === 'string')) valid = false
    if (!valid) {
      overall = overall || 2
      const result = { id: externalId, ok: false, exitCode: 2, stdout: '', stderr: '', code: 'INVALID_REQUEST', message: '每行需要非空字符串 argv 数组或 {argv,cwd?,env?} 对象' }
      pending.push(output(result).then(() => { completed += 1; maybeFinish() }))
      return
    }
    const timeoutMs = Number(env.PTASK_DAEMON_REQUEST_TIMEOUT_MS) || 0
    const request = session.request({ type: 'exec', argv, cwd, env: requestEnv }, { timeoutMs })
    pending.push(request.then((response) => output({
      id: externalId, ok: true, exitCode: response.exitCode, stdout: response.stdout, stderr: response.stderr,
      elapsedMs: response.elapsedMs, pid: response.pid, ...(response.daemonError ? { daemonError: true } : {}),
    })).then(() => { completed += 1; maybeFinish() }).catch(async (error) => {
      completed += 1
      overall = 1
      await output({ id: externalId, ok: false, exitCode: 1, stdout: '', stderr: '', code: error?.code || 'DAEMON_ERROR', message: error?.message || String(error) })
      maybeFinish()
    }))
  }
  return new Promise((resolve) => {
    const read = createLineReader((message, error) => {
      if (error || message === null) {
        ordinal += 1
        overall = overall || 2
        pending.push(output({ id: ordinal, ok: false, exitCode: 2, stdout: '', stderr: '', code: 'INVALID_JSON', message: error?.message || 'invalid JSON' }).then(() => { completed += 1; maybeFinish() }))
      } else send(message)
    })
    linesInput.setEncoding?.('utf8')
    linesInput.on('data', (chunk) => read(String(chunk)))
    linesInput.on('error', (error) => {
      overall = overall || 1
      ordinal += 1
      pending.push(output({ id: ordinal, ok: false, exitCode: 1, stdout: '', stderr: '', code: 'INPUT_ERROR', message: error?.message || String(error) }).then(() => { completed += 1; maybeFinish() }))
      inputDone = true
      Promise.allSettled(pending).then(() => { session.close(); maybeFinish(); resolve() })
    })
    linesInput.on('end', () => {
      inputDone = true
      Promise.allSettled(pending).then(() => {
        if (completed >= ordinal) session.close()
        maybeFinish()
        resolve()
      })
    })
    linesInput.resume?.()
  })
}

/** Local CLI management (`ptask daemon ...`); never proxied back to the worker. */
export async function daemonCommand(args, options = {}) {
  const env = options.env || process.env
  const json = args.includes('--json')
  const words = args.filter((arg) => !arg.startsWith('--'))
  const action = words[0] || 'help'
  if (action === 'help' || args.includes('--help') || args.includes('-h')) {
    textOut(DAEMON_HELP)
    return true
  }
  try {
    if (action === 'status') {
      const status = await daemonStatus({ env })
      if (json) jsonOut(status)
      else {
        const lines = status.running
          ? [`ptask 守护进程运行中 · PID ${status.pid} · ${status.version} · 127.0.0.1:${status.port}`, `已处理 ${status.requests} 条请求（失败 ${status.failed}）· 队列 ${status.queued} · 平均 ${status.avgMs}ms · 最近 ${status.lastMs}ms`, `空闲退出 ${status.idleMs ?? 0}ms · 最大存活 ${status.maxLifetimeMs ?? 0}ms`, `运行目录 ${status.runtimeDir}${status.compatible ? '' : ' · 版本/协议不兼容，下次调用将自动替换'}`]
          : [status.stale ? `ptask 守护进程未运行（发现过期状态，PID ${status.pid}）` : 'ptask 守护进程未运行', `直接调用 ptask 时会自动启动；运行目录 ${status.runtimeDir}`]
        const events = Array.isArray(status.events) ? status.events.slice(-5) : []
        if (events.length) {
          lines.push(`最近退出事件：${events.map((event) => `${event.pid}@${event.at} ${event.reason}`).join('；')}`)
        }
        textOut(lines)
      }
      return true
    }
    if (action === 'start' || action === 'restart') {
      let stopped = null
      if (action === 'restart') {
        const previous = readDaemonState(path.resolve(daemonRuntimeDir(env)))
        if (previous) stopped = await stopDaemon(previous, path.resolve(daemonRuntimeDir(env)))
      }
      const ensured = await ensureDaemon({ env })
      const status = { ok: true, running: true, started: ensured.started, ...ensured.info, runtimeDir: ensured.runtimeDir, ...(stopped ? { previousStopped: stopped.stopped } : {}) }
      if (json) jsonOut(status)
      else textOut([`ptask 守护进程已${ensured.started ? '启动' : '在运行'} · PID ${status.pid} · ${status.version} · 127.0.0.1:${status.port}${stopped ? `（旧进程已停止：${stopped.stopped}）` : ''}`])
      return true
    }
    if (action === 'stop') {
      const runtimeDir = path.resolve(daemonRuntimeDir(env))
      const state = readDaemonState(runtimeDir)
      if (!state) {
        const result = { ok: true, running: false, stopped: false, runtimeDir }
        if (json) jsonOut(result); else textOut(['ptask 守护进程未运行'])
        return true
      }
      const result = await stopDaemon(state, runtimeDir)
      const payload = { ok: result.stopped, running: result.running, stopped: result.stopped, pid: state.pid, runtimeDir }
      if (json) jsonOut(payload)
      else textOut([result.stopped ? `ptask 守护进程已停止 · PID ${state.pid}` : `无法在超时内停止 PID ${state.pid}；状态保留，请稍后重试`])
      if (!result.stopped) process.exitCode = 1
      return true
    }
    if (action === 'run') {
      await runBatch(process.stdin, env, process.cwd())
      return true
    }
    process.stderr.write(`[INVALID] 未知 daemon 子命令：${action}。运行 ptask daemon --help\n`)
    process.exitCode = 2
    return true
  } catch (error) {
    if (json) process.stderr.write(`${JSON.stringify({ ok: false, code: error?.code || 'DAEMON_ERROR', message: error?.message || String(error) })}\n`)
    else process.stderr.write(`[${error?.code || 'DAEMON_ERROR'}] ${error?.message || String(error)}\n`)
    process.exitCode = 1
    return true
  }
}

/**
 * Entry used by bin/ptask.mjs. Returns true when this process handled the
 * invocation (resident execution, management, or a clean printed error);
 * false asks the bin to run main() directly in this process as fallback.
 */
export async function dispatch(argv, options = {}) {
  const env = options.env || process.env
  const cwd = options.cwd || process.cwd()
  const reason = bypassReason(argv, env)
  if (reason === 'management') return daemonCommand(argv.slice(1), { env })
  if (reason) return false
  let ensured
  try {
    ensured = await ensureDaemon({ env })
  } catch (error) {
    if (env.PTASK_DAEMON_DEBUG === '1') process.stderr.write(`[daemon] 启动失败，回退本地执行：${error?.message || error}\n`)
    return false
  }
  warnStaleCode(ensured.info)
  try {
    const timeoutMs = Number(env.PTASK_DAEMON_REQUEST_TIMEOUT_MS) || 0
    const response = await rawRequest(ensured.state, { type: 'exec', argv, cwd, env }, { timeoutMs })
    if (!response || response.type !== 'result') throw daemonError('DAEMON_PROTOCOL', '守护进程未返回命令结果')
    if (response.stdout) process.stdout.write(response.stdout)
    if (response.stderr) process.stderr.write(response.stderr)
    process.exitCode = Number.isInteger(response.exitCode) ? response.exitCode : 0
    return true
  } catch (error) {
    if (env.PTASK_DAEMON_DEBUG === '1') process.stderr.write(`[daemon] 请求失败：${error?.message || error}\n`)
    // Never retry a dispatched request: it may already have mutated the ledger.
    const code = error?.code || 'DAEMON_ERROR'
    const message = error?.message || String(error)
    process.stderr.write(argv.includes('--json') ? `${JSON.stringify({ ok: false, code, message })}\n` : `[${code}] ${message}\n`)
    process.exitCode = 1
    return true
  }
}

export { rawRequest, DaemonSession }
