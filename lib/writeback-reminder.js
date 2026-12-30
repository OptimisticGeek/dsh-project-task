/**
 * Writeback-staleness advisory (best-effort, non-blocking).
 *
 * Long sessions tend to record progress only at round end, so between decision
 * points (user answers, releases, entering a wait) the ledger drifts from
 * reality and an interrupted or taken-over run reads a stale board. This module
 * powers the CLI's gentle nudge: when the INVOKING session itself holds doing
 * task(s) that have not been written to for the threshold, the next command
 * output carries one advisory line on stderr. It never changes command results
 * and never blocks anything.
 *
 * Staleness signal: task.updatedAt (every task write — note, decision, status
 * change — refreshes it), falling back to statusChangedAt. A heartbeat alone
 * does not count: it keeps presence alive but records nothing about the work.
 */

const DEFAULT_THRESHOLD_MINUTES = 30
const MAX_LISTED = 3

/**
 * Pure selection: doing tasks held by `session` whose last write is older than
 * `thresholdMinutes`. Tasks without any parsable timestamp are skipped rather
 * than guessed. Returns newest-stale-first entries {id, title, minutes}.
 */
export function staleDoingTasks(tasks, { session, thresholdMinutes = DEFAULT_THRESHOLD_MINUTES, nowMs = Date.now() } = {}) {
  if (!session) return []
  const thresholdMs = thresholdMinutes * 60_000
  const stale = []
  for (const task of tasks || []) {
    if (!task || task.status !== 'doing') continue
    if (task.holderSession !== session) continue
    const stamps = [task.updatedAt, task.statusChangedAt]
      .map((value) => Date.parse(String(value || '')))
      .filter(Number.isFinite)
    if (!stamps.length) continue
    const elapsedMs = nowMs - Math.max(...stamps)
    if (elapsedMs > thresholdMs) stale.push({ id: task.id, title: String(task.title || ''), minutes: Math.floor(elapsedMs / 60_000) })
  }
  return stale.sort((left, right) => right.minutes - left.minutes)
}

/** Pure rendering: one advisory line, or null when nothing is stale. */
export function buildWritebackAdvisory(stale, { thresholdMinutes = DEFAULT_THRESHOLD_MINUTES } = {}) {
  if (!stale || !stale.length) return null
  const listed = stale.slice(0, MAX_LISTED).map((item) => `${item.id}（已 ${item.minutes} 分钟）`)
  const more = stale.length > MAX_LISTED ? `…等 ${stale.length} 条` : ''
  return (
    `写回提醒：${listed.join('、')}${more}无任务写回（阈值 ${thresholdMinutes} 分钟，均为当前会话持有）。若仍在推进请用 task note <id> --kind progress 写回；若进入等待请用 task block <id> --reason 说明。（提醒不阻断本次操作）`
  )
}

/**
 * CLI wrapper: load state best-effort and render the advisory.
 * Returns null on any failure — this is a nudge, never a gate.
 * `nowMs` is injectable for tests.
 */
export async function writebackReminder({ root, config, session, cwd, nowMs = Date.now() } = {}) {
  if (!session || !root) return null
  if (config && config.reminder && config.reminder.enabled === false) return null
  const thresholdMinutes = Number(config?.reminder?.writebackAfterMinutes) || DEFAULT_THRESHOLD_MINUTES
  try {
    const { getState } = await import('./service.js')
    const state = await getState(root, config, { cwd: cwd || root })
    const tasks = (state && state.board && state.board.tasks) || []
    const stale = staleDoingTasks(tasks, { session, thresholdMinutes, nowMs })
    return buildWritebackAdvisory(stale, { thresholdMinutes })
  } catch {
    return null
  }
}
