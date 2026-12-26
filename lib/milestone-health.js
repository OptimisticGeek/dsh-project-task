/**
 * Milestone health advisories (T-0385).
 *
 * Read-only inspection of the org layer for the failure modes that appear when
 * milestones are used as per-round work batches instead of acceptance
 * checkpoints:
 *  - `single-task`: a milestone holding exactly one task is a renamed task,
 *    not a delivery checkpoint;
 *  - `awaiting-acceptance`: every task is done but the milestone is still
 *    active — nobody performed the acceptance event;
 *  - `stale`: an active milestone with no task or org activity for N days.
 *
 * Advisory only: never mutates the board and never gates closeout (same
 * posture as branchWarnings). Pure function over already-loaded state, so it
 * is unit-testable without a project.
 */

export const MILESTONE_STALE_DAYS = 14

const DAY_MS = 24 * 60 * 60 * 1000

function leafTasks(boardTasks, archivedTasks) {
  const all = [...(boardTasks || []), ...(archivedTasks || [])]
  const parentIds = new Set(all.filter((task) => task.parentId).map((task) => task.id))
  return all.filter((task) => !parentIds.has(task.id) && task.status !== 'cancelled')
}

function parseMs(value) {
  const parsed = Date.parse(value || '')
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * @param {object[]} milestones org milestones (raw or decorated; `effectiveStatus` optional)
 * @param {object[]} stages org stages (`{ code, milestoneCode }`)
 * @param {object[]} boardTasks active board tasks
 * @param {object[]} archivedTasks archived tasks
 * @param {{ staleDays?: number, now?: string }} [options] test seams
 * @returns {Array<{code:string,name:string,kind:string,total:number,done:number,detail:string,lastActivity?:string|null,days?:number}>}
 */
export function milestoneHealthWarnings(milestones, stages, boardTasks, archivedTasks, options = {}) {
  const staleDays = Number.isFinite(options.staleDays) ? options.staleDays : MILESTONE_STALE_DAYS
  const nowMs = parseMs(options.now) || Date.now()
  const leaves = leafTasks(boardTasks, archivedTasks)
  const stageToMilestone = new Map((stages || []).map((stage) => [stage.code, stage.milestoneCode]))
  const warnings = []
  for (const milestone of milestones || []) {
    if (!milestone || milestone.code === 'default') continue
    const effective = milestone.effectiveStatus || milestone.status || 'active'
    if (effective !== 'active') continue
    const mine = leaves.filter((task) => stageToMilestone.get(task.stageCode) === milestone.code)
    const total = mine.length
    const done = mine.filter((task) => task.status === 'done').length
    const activityMs = Math.max(
      parseMs(milestone.updatedAt),
      parseMs(milestone.createdAt),
      ...mine.map((task) => parseMs(task.updatedAt)),
    )
    const code = milestone.code
    const name = milestone.name || code
    const idleMs = nowMs - activityMs
    if (total === 1) {
      warnings.push({
        code,
        name,
        kind: 'single-task',
        total,
        done,
        detail: '仅 1 个任务：更像任务而非可验收的交付检查点，建议并入阶段/任务或补充为可验收交付',
      })
    }
    if (total > 0 && done === total) {
      warnings.push({
        code,
        name,
        kind: 'awaiting-acceptance',
        total,
        done,
        detail: '任务已全部完成但仍 active：对照交付物与验收标准逐项核验，验收通过后标 done 并附证据，或写明保留原因',
      })
    }
    if (idleMs > staleDays * DAY_MS) {
      warnings.push({
        code,
        name,
        kind: 'stale',
        total,
        done,
        lastActivity: activityMs ? new Date(activityMs).toISOString() : null,
        days: Math.floor(idleMs / DAY_MS),
        detail: `已 ${Math.floor(idleMs / DAY_MS)} 天无任务或组织更新：确认里程碑是否仍有效，验收关闭、降级为阶段或写明保留原因`,
      })
    }
  }
  return warnings
}

/** One-line advisory shared by `closeout` and `status` text output. */
export function formatMilestoneWarnings(warnings) {
  if (!warnings || !warnings.length) return ''
  const count = (kind) => warnings.filter((warning) => warning.kind === kind).length
  return (
    `⚠ 里程碑健康警告 ${warnings.length} 条（待验收 ${count('awaiting-acceptance')} / ` +
    `单任务 ${count('single-task')} / 长期停滞 ${count('stale')}）：` +
    '不阻塞流程，但请逐条验收关闭、合并降级或写明保留原因。'
  )
}