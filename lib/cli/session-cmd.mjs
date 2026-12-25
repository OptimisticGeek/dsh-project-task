/**
 * `ptask session <id|短码>` / `ptask sessions` — cross-session presence queries.
 *
 * Before taking over a task held by another session, an agent uses these to
 * check whether the occupying session is still around: the ptask heartbeat,
 * DSH session-log recency (best effort), and what that session holds in this
 * project. These are signals, not verdicts — a session running a long
 * background job is silent in all of them — so the output never says "dead",
 * it lays out the evidence for the caller to weigh.
 */
import { getState } from '../service.js'
import { formatAge, listHeartbeats, sessionEvidence } from '../presence.js'
import { shortSession } from '../actor.js'
import { one } from './args.mjs'
import { write, writeJson } from './output.mjs'
import { TodoError } from '../model.js'

/**
 * Resolve a query (full id or short code) against known session ids: the
 * heartbeat registry first, then ids recorded on this project's tasks — a
 * hold from an older ptask version or a pruned heartbeat must not make the
 * occupant unresolvable. Unmatched queries pass through as-is.
 */
function resolveSessionId(query, heartbeats, knownIds = []) {
  const text = String(query == null ? '' : query).trim()
  if (!text) return null
  const pool = [...heartbeats.map((entry) => entry.id), ...knownIds]
  const exact = pool.find((id) => id === text)
  if (exact) return exact
  const lowered = text.toLowerCase()
  const byShort = pool.find((id) => shortSession(id).toLowerCase() === lowered)
  if (byShort) return byShort
  // Unknown identifier: accept it as-is (a session that never called ptask can
  // still hold a task); the evidence lookup simply finds no signals for it.
  return text
}

function heldTasksOf(state, sessionId) {
  return state.board.tasks
    .filter((task) => task.holderSession === sessionId && task.status !== 'done' && task.status !== 'cancelled')
    .map((task) => ({ id: task.id, title: task.title, status: task.status }))
}

function evidenceLines(evidence) {
  const lines = []
  if (evidence.host && evidence.host.authoritative) {
    lines.push(`宿主存活登记：${evidence.host.alive ? '活跃' : '不在运行'}（权威；DSH 宿主 PID ${evidence.host.hostPid}）`)
  }
  if (evidence.heartbeat) {
    lines.push(`ptask 心跳：${formatAge(evidence.heartbeat.ageMs)}${evidence.heartbeat.lastCommand ? `（最后命令：${evidence.heartbeat.lastCommand}）` : ''}`)
  }
  if (evidence.dshLog) lines.push(`DSH 会话日志：${formatAge(evidence.dshLog.ageMs)}`)
  if (evidence.taskActivity) lines.push(`任务写回：${formatAge(evidence.taskActivity.ageMs)}`)
  if (!lines.length) lines.push('未找到活动记录（可能未调用过 ptask、日志已清理或子代理会话）——无信号不等于已死，请结合项目上下文判断')
  return lines
}

export async function sessionCommand(ctx, flags, mode) {
  const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
  const heartbeats = listHeartbeats()
  const json = flags.json === true

  if (mode === 'list') {
    // Union: known heartbeats plus every session holding a task in this project
    // (a pruned/expired heartbeat must not hide a live hold).
    const ids = [...new Set([...heartbeats.map((entry) => entry.id), ...state.board.tasks.map((task) => task.holderSession).filter(Boolean)])]
    const entries = ids
      .map((id) => {
        const heartbeat = heartbeats.find((entry) => entry.id === id) || null
        const evidence = sessionEvidence({ sessionId: id, env: process.env })
        return {
          session: id,
          short: shortSession(id),
          lastSeenAt: heartbeat?.lastSeenAt || null,
          heartbeatAgeMs: evidence.heartbeat ? evidence.heartbeat.ageMs : null,
          lastCommand: heartbeat?.lastCommand || null,
          held: heldTasksOf(state, id),
        }
      })
      .sort((left, right) => {
        const leftMs = left.heartbeatAgeMs === null ? Number.POSITIVE_INFINITY : left.heartbeatAgeMs
        const rightMs = right.heartbeatAgeMs === null ? Number.POSITIVE_INFINITY : right.heartbeatAgeMs
        return leftMs - rightMs
      })
    if (json) {
      writeJson({ ok: true, action: 'sessions', sessions: entries, total: entries.length })
      return
    }
    if (!entries.length) {
      write('没有已知会话（本机尚无任何 ptask 心跳，也没有任务记录会话标识）。')
      return
    }
    const lines = [`最近活动过的会话（${entries.length} 个，按心跳新旧排序）：`]
    for (const entry of entries) {
      const seen = entry.heartbeatAgeMs === null ? '无心跳' : `心跳 ${formatAge(entry.heartbeatAgeMs)}`
      const command = entry.lastCommand ? `（${entry.lastCommand}）` : ''
      const held = entry.held.length ? ` 持有：${entry.held.map((task) => `${task.id}[${task.status}]`).join('、')}` : ' 无占用'
      lines.push(`  ${entry.short}  ${seen}${command}${held}`)
    }
    lines.push('提示：长任务静默期所有信号都会变旧——“心跳旧”不能单独作为接管依据。')
    write(lines.join('\n'))
    return
  }

  const query = one(flags.id) || (ctx.positional && ctx.positional[0])
  if (!query || query === true) {
    throw new TodoError('INVALID', 'session 需要会话 ID 或短码，例如 ptask session c3374c31（列出全部会话用 ptask sessions）')
  }
  const knownIds = [
    ...new Set(
      [...state.board.tasks, ...(state.archived || [])]
        .flatMap((task) => [task.holderSession, task.createdSession])
        .filter(Boolean),
    ),
  ]
  const sessionId = resolveSessionId(String(query), heartbeats, knownIds)
  const held = heldTasksOf(state, sessionId)
  const doingTask = held.length ? state.board.tasks.find((task) => task.id === held.find((entry) => entry.status === 'doing')?.id) || null : null
  const evidence = sessionEvidence({ sessionId, task: doingTask, env: process.env })
  if (json) {
    writeJson({ ok: true, action: 'session', session: { id: sessionId, short: evidence.short, held, evidence } })
    return
  }
  const lines = [`会话 ${evidence.short}（${sessionId}）`]
  lines.push(held.length ? `本项目持有：${held.map((task) => `${task.id}[${task.status}] ${task.title}`).join('；')}` : '本项目无占用任务')
  lines.push(...evidenceLines(evidence))
  lines.push('提示：这些是活动信号而非存活结论；确认对方已结束再 ptask takeover。')
  write(lines.join('\n'))
}
