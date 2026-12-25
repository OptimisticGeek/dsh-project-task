/**
 * Session presence: heartbeat files plus best-effort liveness evidence.
 *
 * Cross-session takeover guidance needs one question answered: "is the session
 * holding this task still running?" There is no authoritative answer available
 * to the CLI (that knowledge lives in the DSH host), so this module assembles
 * *evidence* from three cheap signals and leaves the verdict to the caller:
 *
 *   1. ptask heartbeat — every CLI invocation that resolves a session writes
 *      `~/.config/ptask/sessions/<id>.json`; a session that keeps using ptask
 *      keeps its heartbeat fresh.
 *   2. DSH session log recency — when DSH_HOME is set, the newest file mtime
 *      under `DSH_HOME/sessions/<workspace>/<sessionId>/` is the last time the
 *      session recorded an event. Best effort: missing means "no signal",
 *      never "dead".
 *   3. Task write recency — the held task's own `updatedAt`.
 *
 * None of these proves liveness on its own: a live session running a long
 * background job is silent in all three for a while. That is why the guards
 * only ever *suggest*; an explicit `takeover` (or `--force`) stays the human/
 * agent decision.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { shortSession } from './actor.js'

/** Heartbeat files older than this are pruned when the directory grows. */
const HEARTBEAT_TTL_MS = 30 * 24 * 3600 * 1000
/** Default window inside which a holding session counts as "active" for takeover refusal. */
export const FRESH_TAKEOVER_MS = 5 * 60 * 1000

export function presenceDir(env = process.env) {
  const explicit = String(env?.PTASK_PRESENCE_DIR || '').trim()
  if (explicit) return path.resolve(explicit)
  return path.join(os.homedir(), '.config', 'ptask', 'sessions')
}

function safeFileName(sessionId) {
  const text = String(sessionId == null ? '' : sessionId).trim()
  if (!text) return ''
  return text.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120)
}

function pruneHeartbeats(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  if (entries.length <= 50) return
  const cutoff = Date.now() - HEARTBEAT_TTL_MS
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const file = path.join(dir, entry.name)
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const at = Date.parse(parsed?.lastSeenAt || '')
      if (!Number.isFinite(at) || at < cutoff) rmSync(file, { force: true })
    } catch {
      try { rmSync(file, { force: true }) } catch { /* best effort */ }
    }
  }
}

/**
 * Record that `sessionId` invoked ptask now. Best effort by contract: presence
 * is advisory and must never fail (or even slow down) the command being run.
 */
export function touchHeartbeat(sessionId, info = {}, env = process.env) {
  const id = String(sessionId == null ? '' : sessionId).trim()
  const name = safeFileName(id)
  if (!id || !name) return null
  const dir = presenceDir(env)
  const record = {
    id,
    lastSeenAt: new Date().toISOString(),
    ...(info.command ? { lastCommand: String(info.command).slice(0, 80) } : {}),
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(record)}\n`, 'utf8')
    pruneHeartbeats(dir)
    return record
  } catch {
    return null
  }
}

export function readHeartbeat(sessionId, env = process.env) {
  const name = safeFileName(sessionId)
  if (!name) return null
  try {
    const parsed = JSON.parse(readFileSync(path.join(presenceDir(env), `${name}.json`), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** All known session heartbeats, newest first. */
export function listHeartbeats(env = process.env) {
  const dir = presenceDir(env)
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    try {
      const parsed = JSON.parse(readFileSync(path.join(dir, entry.name), 'utf8'))
      if (parsed && typeof parsed.id === 'string' && parsed.id.trim()) out.push(parsed)
    } catch {
      /* skip corrupt heartbeat files */
    }
  }
  return out.sort((left, right) => String(right.lastSeenAt || '').localeCompare(String(left.lastSeenAt || '')))
}

/**
 * Newest file mtime under `DSH_HOME/sessions/<workspace>/<sessionId>/` — the
 * last time that session recorded anything. Null outside DSH, when the session
 * has no directory, or on any read error: callers must treat null as "no
 * signal", never as "dead".
 */
export function dshSessionLogInfo(sessionId, env = process.env) {
  const id = String(sessionId == null ? '' : sessionId).trim()
  const dshHome = String(env?.DSH_HOME || '').trim()
  if (!id || !dshHome || !existsSync(dshHome)) return null
  try {
    const root = path.join(dshHome, 'sessions')
    if (!existsSync(root)) return null
    for (const workspace of readdirSync(root, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue
      const sessionDir = path.join(root, workspace.name, id)
      let exists = false
      try {
        exists = statSync(sessionDir).isDirectory()
      } catch {
        continue
      }
      if (!exists) continue
      let newest = 0
      for (const file of readdirSync(sessionDir, { withFileTypes: true })) {
        if (!file.isFile()) continue
        try {
          const mtime = statSync(path.join(sessionDir, file.name)).mtimeMs
          if (mtime > newest) newest = mtime
        } catch {
          /* skip unreadable entries */
        }
      }
      if (newest > 0) return { path: sessionDir, lastWriteAt: new Date(newest).toISOString() }
    }
  } catch {
    /* best effort */
  }
  return null
}

export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '未知'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒前`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error && error.code === 'EPERM'
  }
}

/**
 * Authoritative host liveness snapshot (O1): the DSH plugin host publishes
 * the set of agents currently alive to a small local file. When that file is
 * present and its host PID is still running, membership is the truth —
 * sessions listed there are alive even if all heuristic signals went quiet,
 * and sessions absent from it are gone even if a stale timestamp lingers.
 * Returns null outside DSH / when the host snapshot is unavailable, so every
 * caller falls back to the heuristic evidence.
 */
export function hostLiveness(env = process.env) {
  const explicit = String(env?.PTASK_HOST_AGENTS_FILE || '').trim()
  const file = explicit || path.join(os.homedir(), '.config', 'ptask', 'host-agents.json')
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || !Number.isInteger(parsed.hostPid) || !Array.isArray(parsed.agents)) return null
    if (!pidAlive(parsed.hostPid)) return null
    return {
      authoritative: true,
      hostPid: parsed.hostPid,
      agents: new Set(parsed.agents.filter((value) => typeof value === 'string' && value.trim())),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    }
  } catch {
    return null
  }
}

/**
 * Assemble liveness evidence for one session. `task` (optional) contributes
 * the held task's own write recency. `freshestAgeMs` is the minimum age across
 * available signals, or null when nothing is known — evidence for a human/agent
 * to weigh, never an automatic verdict.
 */
export function sessionEvidence({ sessionId, task = null, env = process.env, nowMs = Date.now() } = {}) {
  const id = String(sessionId == null ? '' : sessionId).trim()
  const evidence = {
    session: id || null,
    short: shortSession(id),
    heartbeat: null,
    dshLog: null,
    taskActivity: null,
    freshest: null,
    freshestAgeMs: null,
    host: null,
  }
  if (!id) return evidence
  const host = hostLiveness(env)
  if (host) evidence.host = { authoritative: true, alive: host.agents.has(id), hostPid: host.hostPid, updatedAt: host.updatedAt }
  const heartbeat = readHeartbeat(id, env)
  if (heartbeat) {
    const at = Date.parse(heartbeat.lastSeenAt || '')
    if (Number.isFinite(at)) {
      evidence.heartbeat = {
        lastSeenAt: heartbeat.lastSeenAt,
        ageMs: Math.max(0, nowMs - at),
        ...(heartbeat.lastCommand ? { lastCommand: heartbeat.lastCommand } : {}),
      }
    }
  }
  const log = dshSessionLogInfo(id, env)
  if (log) {
    const at = Date.parse(log.lastWriteAt || '')
    if (Number.isFinite(at)) {
      evidence.dshLog = { lastWriteAt: log.lastWriteAt, ageMs: Math.max(0, nowMs - at), path: log.path }
    }
  }
  if (task) {
    const at = Date.parse(task.updatedAt || task.statusChangedAt || '')
    if (Number.isFinite(at)) {
      evidence.taskActivity = { at: task.updatedAt || task.statusChangedAt, ageMs: Math.max(0, nowMs - at) }
    }
  }
  const candidates = [
    evidence.heartbeat ? { source: 'ptask 心跳', ageMs: evidence.heartbeat.ageMs } : null,
    evidence.dshLog ? { source: 'DSH 会话日志', ageMs: evidence.dshLog.ageMs } : null,
    evidence.taskActivity ? { source: '任务写回', ageMs: evidence.taskActivity.ageMs } : null,
  ].filter(Boolean)
  if (candidates.length) {
    const freshest = candidates.reduce((best, item) => (item.ageMs < best.ageMs ? item : best))
    evidence.freshest = freshest
    evidence.freshestAgeMs = freshest.ageMs
  }
  return evidence
}

/** Compact one-line summary of the available signals, for CLI messages. */
export function formatEvidence(evidence) {
  if (!evidence) return '无活动记录'
  const parts = []
  if (evidence.host && evidence.host.authoritative) parts.push(`宿主存活登记：${evidence.host.alive ? '活跃' : '不在运行'}`)
  if (evidence.heartbeat) parts.push(`ptask 心跳 ${formatAge(evidence.heartbeat.ageMs)}`)
  if (evidence.dshLog) parts.push(`DSH 会话日志 ${formatAge(evidence.dshLog.ageMs)}`)
  if (evidence.taskActivity) parts.push(`任务写回 ${formatAge(evidence.taskActivity.ageMs)}`)
  return parts.length ? parts.join(' · ') : '无活动记录（无信号不等于已死）'
}

/**
 * Unified presence policy shared by cross-session takeover and lease reclaim:
 * a session counts as active when its freshest available signal is younger
 * than `windowMs`. Takeover uses the short freshness window; reclaim uses the
 * lease window. `no signal` (null) is never treated as active here — callers
 * keep their own explicit rules for unknown sessions.
 */
export function evaluatePresence({ sessionId, task = null, windowMs, env = process.env, nowMs = Date.now() } = {}) {
  const evidence = sessionEvidence({ sessionId, task, env, nowMs })
  // Host-authoritative override: the DSH plugin knows exactly which agents
  // are alive. Use it whenever available; heuristics remain the fallback.
  if (evidence.host && evidence.host.authoritative) {
    return { active: evidence.host.alive, evidence, windowMs, authoritative: true }
  }
  const active = evidence.freshestAgeMs !== null && Number.isFinite(windowMs) && evidence.freshestAgeMs < windowMs
  return { active, evidence, windowMs, authoritative: false }
}

/** Takeover refusal window: a holding session seen this recently is treated as live. */
export function freshTakeoverMs(env = process.env) {
  const explicit = Number(env?.PTASK_TAKEOVER_FRESH_MS)
  return Number.isFinite(explicit) && explicit >= 0 ? explicit : FRESH_TAKEOVER_MS
}
