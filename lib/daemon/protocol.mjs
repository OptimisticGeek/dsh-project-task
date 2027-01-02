/**
 * Shared, dependency-free helpers for the ptask local daemon.
 *
 * This module is imported by the thin CLI launcher, so it must stay limited
 * to Node built-ins and must never import the CLI application or task store.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DAEMON_PROTOCOL = 1
export const DAEMON_HOST = '127.0.0.1'
export const MAX_FRAME_BYTES = 64 * 1024 * 1024
/** T-0598: resident workers exit after this idle window unless overridden. */
export const DEFAULT_DAEMON_IDLE_MS = 30_000
/** T-0598: hard cap on a worker's lifetime (recycled even if continuously busy). */
export const DEFAULT_DAEMON_MAX_LIFETIME_MS = 30 * 60_000
const MAX_DAEMON_EVENTS = 30

export function daemonEventsPath(runtimeDir) {
  return path.join(runtimeDir, 'events.json')
}

/** T-0598: bounded exit-event log surfaced by `ptask daemon status`. */
export function readDaemonEvents(runtimeDir) {
  try {
    const parsed = JSON.parse(readFileSync(daemonEventsPath(runtimeDir), 'utf8'))
    return Array.isArray(parsed) ? parsed.slice(-MAX_DAEMON_EVENTS) : []
  } catch {
    return []
  }
}

export function appendDaemonEvent(runtimeDir, event) {
  try {
    ensureRuntimeDir(runtimeDir)
    const events = readDaemonEvents(runtimeDir)
    events.push({ at: new Date().toISOString(), ...event })
    writeFileSync(daemonEventsPath(runtimeDir), `${JSON.stringify(events.slice(-MAX_DAEMON_EVENTS))}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* diagnostics must never break the worker */
  }
}

/* ------------------------------------------------------ process registry (T-0602) */
// Lightweight, cross-platform liveness registry: workers and CLI invocations
// drop a JSON file under runtimeDir/<kind>s/<pid>.json. Doctor uses it to list
// orphan workers and aged CLI processes (and repair removes them) without
// shelling out to platform-specific process tools.

function registryDir(runtimeDir, kind) {
  return path.join(runtimeDir, kind === 'worker' ? 'workers' : 'clients')
}

export function registerProcess(runtimeDir, kind, pid = process.pid, extra = {}) {
  const dir = registryDir(runtimeDir, kind)
  const file = path.join(dir, `${pid}.json`)
  const record = { pid, startedAt: new Date().toISOString(), ...extra }
  try {
    ensureRuntimeDir(runtimeDir)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 })
    // Opportunistic prune of dead entries keeps the registry bounded.
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const otherPid = Number(entry.name.replace(/\.json$/, ''))
        if (!Number.isInteger(otherPid) || otherPid === pid) continue
        if (!pidAlive(otherPid)) { try { rmSync(path.join(dir, entry.name), { force: true }) } catch { /* ignore */ } }
      }
    } catch { /* best effort */ }
  } catch { /* registry is advisory */ }
  const cleanup = () => { try { rmSync(file, { force: true }) } catch { /* ignore */ } }
  try { process.once('exit', cleanup) } catch { /* ignore */ }
  return cleanup
}

export function unregisterProcess(runtimeDir, kind, pid = process.pid) {
  try { rmSync(path.join(registryDir(runtimeDir, kind), `${pid}.json`), { force: true }) } catch { /* ignore */ }
}

export function listRegisteredProcesses(runtimeDir, kind, { nowMs = Date.now() } = {}) {
  const dir = registryDir(runtimeDir, kind)
  const out = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      let record = null
      try { record = JSON.parse(readFileSync(path.join(dir, entry.name), 'utf8')) } catch { record = null }
      const pid = Number.isInteger(record?.pid) ? record.pid : Number(entry.name.replace(/\.json$/, ''))
      if (!Number.isInteger(pid) || pid <= 0) continue
      const startedMs = Date.parse(record?.startedAt || '')
      out.push({
        ...(record || {}),
        pid,
        alive: pidAlive(pid),
        ageMs: Number.isFinite(startedMs) ? Math.max(0, nowMs - startedMs) : null,
        file: path.join(dir, entry.name),
      })
    }
  } catch { /* no registry yet */ }
  return out
}

/** Runtime directory. Explicit override is useful for isolated tests and CI. */
export function daemonRuntimeDir(env = process.env) {
  const explicit = typeof env?.PTASK_DAEMON_DIR === 'string' ? env.PTASK_DAEMON_DIR.trim() : ''
  return explicit ? path.resolve(explicit) : path.join(os.homedir(), '.config', 'ptask', 'daemon')
}

export function daemonStatePath(runtimeDir) {
  return path.join(runtimeDir, 'state.json')
}

export function daemonLockPath(runtimeDir) {
  return path.join(runtimeDir, 'start.lock')
}

export function daemonErrorPath(runtimeDir) {
  return path.join(runtimeDir, 'daemon-error.log')
}

export function ensureRuntimeDir(runtimeDir) {
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 })
  try { chmodSync(runtimeDir, 0o700) } catch { /* best-effort on Windows */ }
  return runtimeDir
}

function validState(value) {
  return Boolean(value && typeof value === 'object' &&
    Number.isInteger(value.pid) && value.pid > 0 &&
    Number.isInteger(value.port) && value.port > 0 && value.port <= 65535 &&
    typeof value.token === 'string' && value.token.length >= 32 &&
    typeof value.protocol === 'number' &&
    typeof value.version === 'string' && value.version.length > 0 &&
    typeof value.startedAt === 'string')
}

export function readDaemonState(runtimeDir) {
  try {
    const parsed = JSON.parse(readFileSync(daemonStatePath(runtimeDir), 'utf8'))
    return validState(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** State is private to the current OS user (0600 where POSIX modes apply). */
export function writeDaemonState(runtimeDir, state) {
  ensureRuntimeDir(runtimeDir)
  const target = daemonStatePath(runtimeDir)
  const temp = path.join(runtimeDir, `.state-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`)
  writeFileSync(temp, `${JSON.stringify(state)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  try { chmodSync(temp, 0o600) } catch { /* best-effort on Windows */ }
  try {
    renameSync(temp, target)
  } catch (error) {
    try { rmSync(temp, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

export function removeDaemonState(runtimeDir, expectedPid) {
  try {
    if (expectedPid !== undefined) {
      const state = readDaemonState(runtimeDir)
      if (state && state.pid !== expectedPid) return false
    }
    rmSync(daemonStatePath(runtimeDir), { force: true })
    return true
  } catch {
    return false
  }
}

export function daemonLockAgeMs(runtimeDir) {
  try { return Date.now() - statSync(daemonLockPath(runtimeDir)).mtimeMs } catch { return null }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

export function appendDaemonError(runtimeDir, message) {
  try {
    ensureRuntimeDir(runtimeDir)
    const text = `[${new Date().toISOString()}] ${String(message || '').slice(0, 4000)}\n`
    // Bounded diagnostic: never let repeated failures grow without limit.
    let existing = ''
    try { existing = readFileSync(daemonErrorPath(runtimeDir), 'utf8') } catch { /* none */ }
    if (existing.length > 32 * 1024) existing = existing.slice(-16 * 1024)
    writeFileSync(daemonErrorPath(runtimeDir), existing + text, { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* error diagnostics must never mask the original failure */
  }
}

export function encodeFrame(message) {
  return `${JSON.stringify(message)}\n`
}

/**
 * Incremental newline-delimited JSON reader. Returns lines through callback;
 * oversized or malformed frames are reported by the caller, never executed.
 */
export function createLineReader(onMessage, options = {}) {
  const max = options.maxBytes || MAX_FRAME_BYTES
  let buffer = ''
  let broken = false
  return function push(chunk) {
    if (broken) return
    buffer += chunk
    if (Buffer.byteLength(buffer, 'utf8') > max) {
      broken = true
      buffer = ''
      onMessage(null, new Error('frame too large'))
      return
    }
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) {
        try { onMessage(JSON.parse(line), null) } catch (error) { onMessage(null, error) }
      }
      index = buffer.indexOf('\n')
    }
  }
}

export function hasCliFlag(argv, name) {
  return Array.isArray(argv) && argv.includes(name)
}

export function daemonDisabled(env = process.env) {
  const value = String(env?.PTASK_DAEMON ?? '').trim().toLowerCase()
  return ['0', 'false', 'off', 'no', 'disabled'].includes(value)
}

/** Commands that are themselves long-lived, interactive, or pure local help. */
export function bypassReason(argv, env = process.env) {
  const [command] = Array.isArray(argv) ? argv : []
  // Local daemon management (status/stop/restart/run) must work even when the
  // transparent proxy is disabled (PTASK_DAEMON=0), including inside workers.
  if (command === 'daemon') return 'management'
  if (!command) return 'help'
  if (command === '--help' || command === '-h' || command === 'help' || command === '--version' || command === '-v') return 'help'
  if (daemonDisabled(env)) return 'disabled'
  if (env?.PTASK_DAEMON_ACTIVE === '1') return 'worker'
  // T-0547: the retired schema/detail bypass classes were removed with their
  // commands — those invocations are rejected by the catalog layer now.
  return null
}

export function packageVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Fingerprint of the CLI implementation files in `lib/` (paths, sizes and
 * mtimes). The resident worker loads modules once; when this fingerprint
 * differs from the one captured at worker start, the checkout changed without
 * a version bump and the worker is serving stale behaviour. The launcher can
 * compare without trusting package.json alone.
 */
export function codeStamp() {
  try {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const entries = []
    const walk = (dir, rel) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        const relPath = rel ? `${rel}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          walk(full, relPath)
        } else if (/\.(js|mjs)$/.test(entry.name)) {
          const stat = statSync(full)
          entries.push(`${relPath}:${stat.size}:${Math.round(stat.mtimeMs)}`)
        }
      }
    }
    walk(root, '')
    entries.sort()
    return createHash('sha1').update(entries.join('\n')).digest('hex').slice(0, 16)
  } catch {
    return 'unknown'
  }
}

export function stateFileExists(runtimeDir) {
  return existsSync(daemonStatePath(runtimeDir))
}
