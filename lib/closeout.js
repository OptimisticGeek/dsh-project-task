/**
 * Closeout gate for an autonomous run.
 *
 * The run may end — finish the round, mark the DSH goal complete, or hand off —
 * only when the ledger is *clear*: no leaf task is still `open` or `doing`.
 * Grouping nodes (containers and parents) are excluded because they aggregate
 * their children rather than represent work to finish. Anything intentionally
 * left behind must already be `blocked` — which carries a reason (an open loop)
 * marking it as an explicit "awaiting decision / needs the boss" item — or be
 * `done` / `cancelled`.
 *
 * Why this exists: a previous autonomous run reconciled only `doing` before
 * stopping and so closed out while `open` tasks remained. Folding the check into
 * one command makes "look at open *and* doing" the default instead of something
 * the agent has to remember, and gives the rule a unit-testable seam.
 *
 * This is a read-only decision aid: it never mutates the board.
 */
import { isContainer, sortTasks } from './model.js'

function leafTasks(board) {
  const tasks = (board && board.tasks) || []
  return tasks.filter((task) => !isContainer(task, tasks))
}

function pick(task) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    effectiveStatus: task.effectiveStatus || task.status,
    priority: task.priority,
    holder: task.holder || null,
  }
}

/** The manual block reason lives in the newest open loop; null when absent. */
function lastReason(task) {
  const loops = task.context && Array.isArray(task.context.openLoops) ? task.context.openLoops : []
  return loops.length ? loops[loops.length - 1].text : null
}

/**
 * Decide whether the ledger is clear enough to close out an autonomous run.
 *
 * @param {object} board a ptask board (`{ tasks: [...] }`); raw or derived.
 * @returns {{
 *   clear: boolean,
 *   open: object[], doing: object[], blocked: object[], blockedWithoutReason: object[],
 *   summary: {open:number, doing:number, blocked:number, done:number, cancelled:number, leaves:number},
 *   verdict: string,
 * }}
 */
export function evaluateCloseout(board) {
  const leaves = leafTasks(board)
  const byStatus = (status) => sortTasks(leaves.filter((task) => task.status === status))
  const open = byStatus('open')
  const doing = byStatus('doing')
  const blocked = byStatus('blocked')
  const clear = open.length === 0 && doing.length === 0
  const summary = {
    open: open.length,
    doing: doing.length,
    blocked: blocked.length,
    done: leaves.filter((task) => task.status === 'done').length,
    cancelled: leaves.filter((task) => task.status === 'cancelled').length,
    leaves: leaves.length,
  }
  const blockedWithoutReason = blocked.filter((task) => !lastReason(task))
  // T-0327: group blocked tasks by who/what they wait on and flag review dates
  // that have passed. Legacy blocked tasks (no blockMeta) group as unclassified;
  // nothing forces a backfill.
  const today = new Date().toISOString().slice(0, 10)
  // T-0542: date-driven scheduled waits form their own group and are exempt from
  // the ask-through obligation that decision-waiting blocks carry.
  const blockedByWaiting = { client: [], boss: [], tech: [], other: [], scheduled: [], unclassified: [] }
  for (const task of blocked) blockedByWaiting[task.blockMeta?.scheduledFor ? 'scheduled' : (task.blockMeta?.waitingOn || 'unclassified')].push(task.id)
  const decisionBlocked = blocked.filter((task) => !task.blockMeta?.scheduledFor)
  const scheduledBlocked = blocked.filter((task) => Boolean(task.blockMeta?.scheduledFor))
  const decisionWithoutReason = decisionBlocked.filter((task) => !lastReason(task))
  const scheduledNote = scheduledBlocked.length ? `另有 ${scheduledBlocked.length} 条定时等待项（到期开工，不待拍板）` : ''
  let verdict = clear
    ? blocked.length === 0
      ? '台账已收口：无 open/doing/blocked 遗留，可以结束本轮或标记目标完成。'
      : decisionBlocked.length === 0
        ? `台账已收口：无 open/doing 任务；${scheduledBlocked.length} 条 blocked 均为定时等待项（到期开工，不待拍板），可以结束本轮或标记目标完成。`
        : decisionWithoutReason.length === 0
          ? `台账已收口：无 open/doing 任务；${decisionBlocked.length} 条 blocked 均为已写明原因的待拍板项${scheduledNote ? `；${scheduledNote}` : ''}，可以结束本轮或标记目标完成。`
          : `台账已收口：无 open/doing 任务；${decisionBlocked.length} 条待拍板 blocked 中 ${decisionWithoutReason.length} 条未写明原因（${decisionWithoutReason.map((task) => task.id).join('、')}）——open/doing 已清零可收口，但这些待拍板项缺少原因，建议补 block reason 或 note loop 后再交接，使其合格。${scheduledNote ? ` ${scheduledNote}。` : ''}`
    : `台账未收口：仍有 open ${open.length} 条、doing ${doing.length} 条。逐条做完（done 附证据），或显式 block 写明「待老板拍板/请示」的原因（或 release 交接），使 open/doing 清零后才得收口；不得只完成一份固定清单就停止。`
  if (decisionBlocked.length) {
    verdict += ' 对 blocked 项必须主动请示：逐条向用户展示阻塞原因与等待对象，给出推荐推进方案及理由，询问用户选择推荐、其他可行方案或自行输入；有提问工具就用提问工具，未获真实答复前保持阻塞，不得只报完成或称与本次无关，也不得把推荐当批准。'
  }
  return {
    clear,
    open: open.map(pick),
    doing: doing.map(pick),
    blocked: blocked.map((task) => ({
      ...pick(task),
      reason: lastReason(task),
      blockMeta: task.blockMeta || null,
      reviewOn: task.blockMeta?.reviewOn || null,
      overdue: Boolean(task.blockMeta?.reviewOn) && task.blockMeta.reviewOn < today,
    })),
    blockedByWaiting,
    blockedWithoutReason: blockedWithoutReason.map((task) => ({ id: task.id, title: task.title })),
    summary,
    verdict,
  }
}

/** Plain-text rendering for `ptask status --closeout` without --json. */
export function formatCloseout(result) {
  const lines = [result.verdict, '']
  const section = (label, items, withReason) => {
    if (!items.length) return
    lines.push(`${label}（${items.length}）：`)
    for (const item of items) {
      const reason = withReason ? (item.reason ? ` — ${item.reason}` : ' — ⚠ 未写明原因') : ''
      lines.push(`  ${item.id} [${item.priority}] ${item.title}${item.holder ? ` · ${item.holder}` : ''}${reason}`)
    }
    lines.push('')
  }
  section('未开始 open', result.open, false)
  section('进行中 doing', result.doing, false)
  // T-0327: blocked items grouped by waiting target, with review-due/overdue.
  if (result.blocked.length) {
    const labels = { client: '客户', boss: '老板/决策', tech: '技术/依赖', other: '其他', scheduled: '定时等待', unclassified: '未分类' }
    lines.push(`已阻塞 blocked（${result.blocked.length}，待拍板项需各自带原因；按等待对象分组）：`)
    const groups = result.blockedByWaiting || {}
    for (const key of ['client', 'boss', 'tech', 'other', 'scheduled', 'unclassified']) {
      for (const id of groups[key] || []) {
        const item = result.blocked.find((entry) => entry.id === id)
        if (!item) continue
        const owner = item.blockMeta?.owner ? ` · ${item.blockMeta.owner}` : ''
        const sched = item.blockMeta?.scheduledFor ? `（定时 ${item.blockMeta.scheduledFor}）` : ''
        const due = item.overdue ? ` ⚠ 已逾期（复核 ${item.reviewOn}）` : item.reviewOn ? `（复核 ${item.reviewOn}）` : ''
        lines.push(`  [${labels[key] || key}] ${item.id} [${item.priority}] ${item.title}${owner}${sched}${due}${item.reason ? ` — ${item.reason}` : ''}`)
      }
    }
    lines.push('')
  }
  const s = result.summary
  lines.push(`计数：open ${s.open} · doing ${s.doing} · blocked ${s.blocked} · done ${s.done} · cancelled ${s.cancelled}（叶子 ${s.leaves}）`)
  return lines.join('\n').trimEnd()
}
