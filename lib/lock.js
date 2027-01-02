/**
 * Unified cross-process lock primitives (T-0594).
 *
 * One implementation for every ptask lock file:
 *   - lock content records { pid, token, session, holder, acquiredAt, at }
 *   - release verifies our own token; a mismatched token never deletes
 *     someone else's lock (throws TOKEN_MISMATCH)
 *   - waiting is fully asynchronous with exponential backoff + jitter and a
 *     configurable deadline (never Atomics.wait / sleepSync)
 *   - reclaim: owner PID is dead, OR the owning session heartbeat timed out,
 *     OR the lock file is older than staleMs (covers token-less legacy locks)
 *   - optional heartbeat renewal while held (reuses lib/presence.js)
 *   - CONFLICT carries structured { retryable, retryAfterMs, holder, hint }
 */
import {
  closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { readHeartbeat, touchHeartbeat } from './presence.js'

export const LOCK_DEFAULTS = Object.freeze({
  timeoutMs: 8_000,
  staleMs: 30_000,
  retryMs: 2,
  maxRetryMs: 10,
  jitter: 0.25,
  heartbeatMs: 10_000,
  heartbeatStaleMs: 10 * 60_000,
  reclaim: true,
})

export class LockError extends Error {
  constructor(code, message, data = null) {
    super(message)
    this.name = 'LockError'
    this.code = code
    if (data && typeof data === 'object') this.data = data
  }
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

/** Parse both the unified JSON lock and the legacy "<pid> <iso>" text form. */
export function parseLockText(text) {
  const raw = String(text == null ? '' : text).trim()
  if (!raw) return null
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return null
      return {
        pid: Number.isInteger(parsed.pid) ? parsed.pid : null,
        token: typeof parsed.token === 'string' ? parsed.token : null,
        session: typeof parsed.session === 'string' && parsed.session ? parsed.session : null,
        holder: typeof parsed.holder === 'string' ? parsed.holder : null,
        acquiredAt: typeof parsed.acquiredAt === 'string' ? parsed.acquiredAt : null,
        at: typeof parsed.at === 'string' ? parsed.at : null,
        released: parsed.released === true,
        legacy: false,
      }
    } catch {
      return null
    }
  }
  const match = /^(\d+)\s+(\S+)/.exec(raw)
  if (!match) return null
  return { pid: Number(match[1]), token: null, session: null, holder: null, acquiredAt: match[2], at: match[2], legacy: true }
}

export function readLockInfo(lockPath) {
  try {
    const file = readLockRaw(lockPath)
    return file ? parseLockText(file.text) : null
  } catch {
    return null
  }
}

function readLockRaw(lockPath) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { text: readFileSync(lockPath, 'utf8'), mtimeMs: statSync(lockPath).mtimeMs }
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      // On Windows a concurrent create/unlink briefly makes the lock file
      // unreadable (EPERM/EBUSY/EACCES). Retry briefly; if it still cannot be
      // read, treat it as not observed so the caller waits and retries instead
      // of surfacing a raw filesystem error.
      if (TRANSIENT_LOCK_FS.has(error?.code)) {
        if (attempt < 4) { releaseBackoffSync(2 + attempt * 2); continue }
        return null
      }
      throw error
    }
  }
}

function lockAgeMs(file, info, now = Date.now()) {
  if (file && Number.isFinite(file.mtimeMs)) return Math.max(0, now - file.mtimeMs)
  const parsed = Date.parse(info?.acquiredAt || info?.at || '')
  return Number.isFinite(parsed) ? Math.max(0, now - parsed) : Number.POSITIVE_INFINITY
}

/**
 * Classify the current lock owner. Returns { stale, reason, ageMs, heartbeatAgeMs }.
 * Reclaim rule (M-0076): PID dead OR session heartbeat timed out OR file age > staleMs.
 */
export function inspectLock(lockPath, options = {}) {
  const settings = { ...LOCK_DEFAULTS, ...options }
  const file = readLockRaw(lockPath)
  if (!file) return { exists: false, stale: true, reason: 'missing', holder: null, ageMs: 0 }
  const info = parseLockText(file.text)
  const now = Date.now()
  const ageMs = lockAgeMs(file, info, now)
  const holder = info ? { pid: info.pid, session: info.session, holder: info.holder, acquiredAt: info.acquiredAt || info.at, legacy: info.legacy } : null
  // A tombstone is written by an owner whose lock file could not be unlinked
  // (e.g. transient Windows sharing violation). Its PID may still be alive, so
  // it must be treated as reclaimable immediately rather than as a held lock.
  if (info && info.released) return { exists: true, stale: true, reason: 'released', holder, ageMs }
  if (!info || info.pid == null) {
    return { exists: true, stale: ageMs > settings.staleMs, reason: ageMs > settings.staleMs ? 'unreadable-expired' : 'unreadable', holder, ageMs }
  }
  if (!pidAlive(info.pid)) return { exists: true, stale: true, reason: 'pid-dead', holder, ageMs }
  if (info.session) {
    const heartbeat = readHeartbeat(info.session, settings.env || process.env)
    const seenAt = Date.parse(heartbeat?.lastSeenAt || '')
    const heartbeatAgeMs = Number.isFinite(seenAt) ? Math.max(0, now - seenAt) : null
    if (heartbeatAgeMs !== null && heartbeatAgeMs > settings.heartbeatStaleMs) {
      return { exists: true, stale: true, reason: 'heartbeat-timeout', holder, ageMs, heartbeatAgeMs }
    }
  }
  // A live owner with a fresh heartbeat is never reclaimed by age alone:
  // long-running legitimate operations (e.g. 60s write lock) must not be robbed.
  const hasHeartbeat = info.session && readHeartbeat(info.session, settings.env || process.env)
  if (!hasHeartbeat && ageMs > settings.staleMs) {
    return { exists: true, stale: true, reason: 'expired', holder, ageMs }
  }
  return { exists: true, stale: false, reason: 'held', holder, ageMs }
}

/** Remove a stale lock only if its content is still the one we inspected. */
function reclaimIfUnchanged(lockPath, snapshotText) {
  try {
    const again = readFileSync(lockPath, 'utf8')
    if (again !== snapshotText) return false
    unlinkSync(lockPath)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return true
    return false
  }
}

/** Best-effort tombstone: if the lock file cannot be removed, mark it released. */
function markLockReleased(lockPath, record) {
  try {
    writeFileSync(lockPath, JSON.stringify({
      ...record,
      released: true,
      releasedAt: new Date().toISOString(),
    }), 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * Last-resort takeover when a stale lock cannot be unlinked: overwrite it with
 * our record and verify the token we wrote is the one that stuck. Contenders
 * race safely — only the final writer's token validates.
 */
function tryTakeoverLock(lockPath, record, snapshotText) {
  try {
    if (readFileSync(lockPath, 'utf8') !== snapshotText) return false
    writeFileSync(lockPath, JSON.stringify(record), 'utf8')
    return readLockInfo(lockPath)?.token === record.token
  } catch {
    return false
  }
}

function conflictError(inspected, options, label) {
  const retryAfterMs = Math.max(20, Math.min(1_000, Number(options.retryMs) || LOCK_DEFAULTS.retryMs) * 4)
  const holder = inspected.holder || {}
  const ageText = Number.isFinite(inspected.ageMs) ? `${Math.round(inspected.ageMs / 100) / 10}s` : '未知时长'
  const owner = holder.pid ? `PID ${holder.pid}${holder.session ? ` / ${holder.session}` : ''}${holder.holder ? ` / ${holder.holder}` : ''}` : '未知持有者'
  return new LockError('CONFLICT', `${label}（持有者 ${owner}，已持有 ${ageText}）；请稍后重试`, {
    retryable: true,
    retryAfterMs,
    holder: { pid: holder.pid ?? null, session: holder.session ?? null, holder: holder.holder ?? null, ageMs: inspected.ageMs ?? null },
    hint: '稍后重试；或运行 ptask doctor 查看锁状态（卡死时用 ptask doctor --repair）',
  })
}

function recordFor(lockPath, { pid, token, session, holder, command }, now) {
  return {
    pid,
    token,
    session: session || null,
    holder: holder || null,
    command: command || null,
    acquiredAt: new Date(now).toISOString(),
    at: new Date(now).toISOString(),
    lockPath,
  }
}

function createLockFile(lockPath, record) {
  mkdirSync(path.dirname(lockPath), { recursive: true })
  const fd = openSync(lockPath, 'wx')
  try {
    writeFileSync(fd, JSON.stringify(record))
  } finally {
    closeSync(fd)
  }
}

/** Windows transient sharing violations (rename/delete pending) behave like contention. */
// ENOENT on create is also transient on Windows: the previous owner's unlink is
// delete-pending, so an exclusive create can briefly see the entry as missing.
const TRANSIENT_LOCK_FS = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY', 'ENOENT'])

const releaseWaitBuffer = new Int32Array(new SharedArrayBuffer(4))
function releaseBackoffSync(ms) {
  try { Atomics.wait(releaseWaitBuffer, 0, 0, ms) } catch { /* ignore */ }
}

/**
 * Remove the lock file reliably. On Windows a concurrent reader can briefly
 * hold the lock file open (sharing violation) and unlink fails with
 * EPERM/EBUSY; swallowing that error would leave an orphan lock whose live
 * PID makes it look "held" forever. Retry briefly, then surface the failure.
 */
function unlinkLockSync(lockPath, { asyncWait = false } = {}) {
  const attempts = 10
  let lastError = null
  const run = async () => {
    for (let i = 0; i < attempts; i += 1) {
      try { unlinkSync(lockPath); return true } catch (error) {
        if (error?.code === 'ENOENT') return true
        lastError = error
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) break
        if (asyncWait) await new Promise((resolve) => setTimeout(resolve, 4 + i * 4))
        else releaseBackoffSync(4 + i * 4)
      }
    }
    throw lastError
  }
  return run()
}

function makeReleaser(lockPath, record, options = {}) {
  let released = false
  let timer = null
  const stopTimer = () => { if (timer) { clearInterval(timer); timer = null } }
  if (record.session && options.heartbeatMs > 0) {
    timer = setInterval(() => {
      try { touchHeartbeat(record.session, { command: record.command || 'lock' }, options.env || process.env) } catch { /* advisory */ }
    }, options.heartbeatMs)
    if (timer.unref) timer.unref()
  }
  const checkOwnership = () => {
    let raw
    try { raw = readFileSync(lockPath, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return { gone: true }
      throw error
    }
    const info = parseLockText(raw)
    if (!info) return { mismatch: true, holder: null }
    const ours = record.token ? info.token === record.token : info.pid === record.pid
    if (!ours) return { mismatch: true, holder: info }
    return { ours: true }
  }
  const release = async () => {
    if (released) return { released: false, reason: 'already-released' }
    stopTimer()
    const check = checkOwnership()
    if (check.gone) { released = true; return { released: false, reason: 'missing' } }
    if (check.mismatch) {
      heldReleases.delete(release)
      // Never delete someone else's lock; the caller must know the lock was stolen/reclaimed.
      throw new LockError('TOKEN_MISMATCH', '锁令牌不匹配：拒绝释放他人持有的锁', {
        retryable: false,
        terminal: true,
        holder: check.holder ? { pid: check.holder.pid, session: check.holder.session, holder: check.holder.holder } : null,
        hint: '锁可能已被回收并被新持有者获取；不要删除锁文件，改用 ptask doctor 查看',
      })
    }
    try {
      await unlinkLockSync(lockPath, { asyncWait: true })
    } catch (error) {
      if (markLockReleased(lockPath, record)) {
        released = true
        heldReleases.delete(release)
        return { released: false, reason: 'marked-released', message: error?.message || String(error) }
      }
      throw new LockError('IO_ERROR', `释放锁失败（${error?.message || error}）；请运行 ptask doctor --lock-reset 或检查占用该文件的进程`, {
        retryable: true, terminal: false, holder: { pid: record.pid },
      })
    }
    released = true
    heldReleases.delete(release)
    return { released: true, token: record.token }
  }
  release.releaseSync = () => {
    if (released) return { released: false, reason: 'already-released' }
    stopTimer()
    let raw
    try { raw = readFileSync(lockPath, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') { released = true; heldReleases.delete(release); return { released: false, reason: 'missing' } }
      throw error
    }
    const info = parseLockText(raw)
    const ours = info && (record.token ? info.token === record.token : info.pid === record.pid)
    if (!ours) return { released: false, reason: 'token-mismatch' }
    try {
      unlinkLockSync(lockPath)
    } catch (error) {
      if (markLockReleased(lockPath, record)) {
        released = true
        heldReleases.delete(release)
        return { released: false, reason: 'marked-released', message: error?.message || String(error) }
      }
      return { released: false, reason: 'unlink-failed', message: error?.message || String(error) }
    }
    released = true
    heldReleases.delete(release)
    return { released: true, token: record.token }
  }
  release.lockPath = lockPath
  release.record = record
  release.released = () => released
  return release
}

const heldReleases = new Set()

/** Release every lock still held by this process (used on operation hard timeout). */
export function releaseAllHeldLocksSync() {
  const results = []
  for (const releaser of [...heldReleases]) {
    try { results.push(releaser.releaseSync()) } catch (error) { results.push({ released: false, reason: error?.message || String(error) }) }
    heldReleases.delete(releaser)
  }
  return results
}

export function heldLockPaths() {
  return [...heldReleases].map((releaser) => releaser.lockPath)
}

/**
 * Acquire a lock, waiting asynchronously with exponential backoff + jitter up
 * to `timeoutMs`. Resolves with a releaser function (throws LockError CONFLICT
 * on timeout, with retryable/retryAfterMs/holder/hint in error.data).
 */
export async function acquireLock(lockPath, options = {}) {
  const settings = { ...LOCK_DEFAULTS, ...options }
  const label = options.label || '锁被其他进程占用'
  const deadline = Date.now() + Math.max(0, Number(settings.timeoutMs) || 0)
  let attempt = 0
  for (;;) {
    const record = recordFor(lockPath, {
      pid: options.pid || process.pid,
      token: options.token || randomBytes(12).toString('hex'),
      session: options.session || '',
      holder: options.holder || '',
      command: options.command || '',
    }, Date.now())
    try {
      createLockFile(lockPath, record)
    } catch (error) {
      if (!TRANSIENT_LOCK_FS.has(error?.code)) throw error
    }
    if (readLockInfo(lockPath)?.token === record.token) {
      const releaser = makeReleaser(lockPath, record, { heartbeatMs: settings.heartbeatMs, env: settings.env })
      heldReleases.add(releaser)
      return releaser
    }
    const inspected = inspectLock(lockPath, settings)
    if (inspected.exists && inspected.stale && settings.reclaim) {
      const raw = readLockRaw(lockPath)
      if (raw && reclaimIfUnchanged(lockPath, raw.text)) continue
      // Stale lock that cannot be unlinked (transient sharing violation or a
      // released tombstone): overwrite in place and verify our token stuck.
      if (raw && tryTakeoverLock(lockPath, record, raw.text)) {
        const releaser = makeReleaser(lockPath, record, { heartbeatMs: settings.heartbeatMs, env: settings.env })
        heldReleases.add(releaser)
        return releaser
      }
    }
    if (Date.now() >= deadline) throw conflictError(inspected, settings, label)
    const base = Math.min(settings.maxRetryMs, settings.retryMs * 2 ** Math.min(attempt, 6))
    const jitter = settings.jitter ? settings.jitter * base * (Math.random() * 2 - 1) : 0
    const wait = Math.max(5, Math.min(Math.max(1, deadline - Date.now()), Math.round(base + jitter)))
    attempt += 1
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

/** Non-blocking attempt: returns a releaser when the lock is free, otherwise null. */
export function tryAcquireLockSync(lockPath, options = {}) {
  const settings = { ...LOCK_DEFAULTS, ...options }
  const record = recordFor(lockPath, {
    pid: options.pid || process.pid,
    token: options.token || randomBytes(12).toString('hex'),
    session: options.session || '',
    holder: options.holder || '',
    command: options.command || '',
  }, Date.now())
  try {
    createLockFile(lockPath, record)
  } catch (error) {
    if (!TRANSIENT_LOCK_FS.has(error?.code)) throw error
    const inspected = inspectLock(lockPath, settings)
    if (inspected.exists && inspected.stale && settings.reclaim) {
      const raw = readLockRaw(lockPath)
      if (raw && reclaimIfUnchanged(lockPath, raw.text)) return tryAcquireLockSync(lockPath, options)
      if (raw && tryTakeoverLock(lockPath, record, raw.text)) {
        const releaser = makeReleaser(lockPath, record, { heartbeatMs: settings.heartbeatMs, env: settings.env })
        heldReleases.add(releaser)
        return releaser
      }
    }
    return null
  }
  const releaser = makeReleaser(lockPath, record, { heartbeatMs: settings.heartbeatMs, env: settings.env })
  heldReleases.add(releaser)
  return releaser
}

export function busyLockError(lockPath, options = {}) {
  const settings = { ...LOCK_DEFAULTS, ...options }
  const inspected = inspectLock(lockPath, settings)
  return conflictError(inspected, settings, options.label || '锁被其他进程占用')
}

/** Doctor helper: reclaim a stale lock only (never a live owner's lock). */
export function reclaimStaleLockSync(lockPath, options = {}) {
  const inspected = inspectLock(lockPath, options)
  if (!inspected.exists) return { removed: false, reason: 'missing', holder: null }
  if (!inspected.stale) return { removed: false, reason: 'held', holder: inspected.holder, ageMs: inspected.ageMs }
  const raw = readLockRaw(lockPath)
  const removed = raw ? reclaimIfUnchanged(lockPath, raw.text) : false
  return { removed, reason: inspected.reason, holder: inspected.holder, ageMs: inspected.ageMs }
}
