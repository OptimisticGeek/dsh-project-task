/**
 * Derived, read-time-only projections.
 *
 * Nothing here is persisted: effectiveStatus, isReady, blocking, progress,
 * staleResources and the org effective statuses are recomputed from the board,
 * archive and org files on every read.
 *
 * org v2 hierarchy: 版本(version) → 里程碑(milestone) → 任务(task) → 子任务.
 * A task's org position is `task.milestoneCode` directly; its version comes
 * from the milestone. The stage layer is retired (boss decision 2026-12-28).
 */
import { counts, isContainer, progressOf } from './model.js'
import { milestoneVersionLabel } from './org.js'

export function taskMap(board, archive) {
  const map = new Map()
  for (const task of board?.tasks || []) map.set(task.id, task)
  for (const task of archive?.tasks || []) if (!map.has(task.id)) map.set(task.id, task)
  return map
}

export function versionMap(org) {
  return new Map((org?.versions || []).map((version) => [version.code, version]))
}

export function milestoneMap(org) {
  return new Map((org?.milestones || []).map((milestone) => [milestone.code, milestone]))
}

function depDone(id, ctx) {
  const task = ctx.tasks.get(id)
  return Boolean(task && task.status === 'done')
}

/** Evaluate one precondition; `required=false` is always satisfied. */
export function preconditionSatisfied(pre, ctx) {
  if (!pre || pre.required === false) return true
  switch (pre.type) {
    case 'manual_confirm':
      return pre.satisfied === true
    case 'task_done':
      return depDone(String(pre.params?.taskId || ''), ctx)
    case 'tag_done': {
      const tag = String(pre.params?.tag || '')
      if (!tag) return false
      const tagged = [...ctx.tasks.values()].filter(
        (task) => (task.tags || []).includes(tag) && task.status !== 'cancelled',
      )
      return tagged.length > 0 && tagged.every((task) => task.status === 'done')
    }
    case 'resource_approved': {
      const id = String(pre.params?.resourceId || '')
      const resource = (ctx.task?.resources || []).find((entry) => entry.id === id)
      return Boolean(resource && resource.status === 'approved')
    }
    case 'commit_exists':
      return Boolean(ctx.commitExists && pre.params?.commit && ctx.commitExists(pre.params.commit))
    default:
      return false
  }
}

export function requiredPreconditions(task) {
  return (task.preconditions || []).filter((pre) => pre.required !== false)
}

export function evaluatePreconditions(task, ctx) {
  return (task.preconditions || []).map((pre) => ({ ...pre, satisfied: preconditionSatisfied(pre, ctx) }))
}

/** Unsatisfied hard dependencies and required preconditions. */
export function blockersOf(task, ctx) {
  const blockers = []
  for (const dep of task.dependsOn || []) {
    if (dep.type !== 'hard') continue
    if (!depDone(dep.id, ctx)) blockers.push({ kind: 'dependency', id: dep.id, note: dep.note })
  }
  const withTask = { ...ctx, task }
  for (const pre of requiredPreconditions(task)) {
    if (!preconditionSatisfied(pre, withTask)) blockers.push({ kind: 'precondition', id: pre.id, type: pre.type })
  }
  return blockers
}

export function effectiveStatus(task, ctx) {
  if (task.status === 'done' || task.status === 'cancelled') return task.status
  return blockersOf(task, ctx).length ? 'blocked' : task.status
}

/** The milestone a task hangs on, and the version that milestone belongs to. */
export function orgOfTask(task, ctx) {
  const milestone = ctx.milestones.get(task.milestoneCode) || null
  const version = milestone && milestone.versionCode ? ctx.versions.get(milestone.versionCode) || null : null
  return { milestone, version }
}

export function isReady(task, ctx) {
  if (isContainer(task, ctx.board.tasks)) return false
  if (task.status !== 'open') return false
  // A freshly created task is pre-assigned to its creator, but assignment is
  // only a default owner, not an execution lock. Any open leaf remains ready
  // until someone actually starts it.
  const { milestone } = orgOfTask(task, ctx)
  if (milestone && milestone.status === 'archived') return false
  return effectiveStatus(task, ctx) === 'open'
}

export function blockingOf(id, tasks) {
  const result = []
  for (const task of tasks) {
    for (const dep of task.dependsOn || []) {
      if (dep.id === id) result.push({ id: task.id, type: dep.type, note: dep.note })
    }
  }
  return result
}

export function staleResources(task) {
  return (task.resources || []).filter((resource) => resource.status === 'superseded')
}

export function milestoneEffectiveStatus(milestone, ctx) {
  for (const dep of milestone.dependsOnMilestone || []) {
    const target = ctx.milestones.get(dep.code)
    if (!target || target.status !== 'done') return 'blocked_by_upstream'
  }
  return milestone.status
}

/**
 * Leaf tasks only: parent tasks are containers whose state is derived from
 * their children, so counting both would double-count one piece of work.
 * Archived tasks are passed in as well: finishing a task and later archiving
 * it must not make a milestone or version look less complete again.
 */
function progressLeaves(tasks) {
  const parentIds = new Set((tasks || []).filter((task) => task.parentId).map((task) => task.parentId))
  return (tasks || []).filter((task) => !parentIds.has(task.id))
}

export function milestoneProgress(milestone, tasks) {
  const inMilestone = progressLeaves(tasks).filter((task) => task.milestoneCode === milestone.code && task.status !== 'cancelled')
  return { done: inMilestone.filter((task) => task.status === 'done').length, total: inMilestone.length }
}

export function versionProgress(version, milestoneCodes, tasks) {
  const inVersion = progressLeaves(tasks).filter(
    (task) => milestoneCodes.has(task.milestoneCode) && task.status !== 'cancelled',
  )
  return { done: inVersion.filter((task) => task.status === 'done').length, total: inVersion.length }
}

/** The version the project is currently releasing: the single `active` one. */
export function currentVersion(org) {
  return (org?.versions || []).find((entry) => entry.status === 'active') || null
}

/** Add derived fields to one task without mutating the source object. */
export function decorateTask(task, ctx) {
  const { milestone, version } = orgOfTask(task, ctx)
  const parent = task.parentId ? ctx.tasks.get(task.parentId) : null
  return {
    ...task,
    effectiveStatus: effectiveStatus(task, ctx),
    isReady: isReady(task, ctx),
    blocking: blockingOf(task.id, ctx.board.tasks),
    blockers: blockersOf(task, ctx),
    // Machine-readable convenience: `dependsOn` stays an array of objects
    // {id,type,note}; scripts that only need the ids use this flat array.
    dependsOnIds: (task.dependsOn || []).map((dep) => dep.id),
    // Effective role: parents are containers even when they were never
    // explicitly marked; `role` is stable in exports and UI payloads.
    role: isContainer(task, ctx.board.tasks) ? 'container' : 'task',
    preconditions: evaluatePreconditions(task, { ...ctx, task }),
    staleResources: staleResources(task),
    milestoneCode: milestone ? milestone.code : task.milestoneCode || null,
    milestoneName: milestone ? milestone.name : null,
    milestoneLabel: milestoneVersionLabel(milestone, version),
    versionCode: milestone && milestone.versionCode ? milestone.versionCode : null,
    versionName: version ? version.name : null,
    parentProgress: parent ? progressOf(ctx.board, parent) : null,
  }
}

export function buildContext({ board, archive, org, commitExists }) {
  const versions = versionMap(org)
  const milestones = milestoneMap(org)
  const tasks = taskMap(board, archive)
  return {
    board,
    archive,
    org,
    versions,
    milestones,
    tasks,
    commitExists: commitExists || (() => false),
  }
}

/**
 * Decorate the whole state for HTTP/CLI display.
 * @returns {{board: object, archived: object[], versions: object[], milestones: object[], tags: object[], counts: object, currentVersion: object|null}}
 */
export function decorateState(state) {
  const { board, archive, org, tags } = state
  const ctx = buildContext(state)
  const tasks = (board?.tasks || []).map((task) => decorateTask(task, ctx))
  // Progress describes delivered work, not just rows still sitting on the
  // active board. Archived done tasks keep counting; cancelled ones stay out.
  const progressTasks = [...(board?.tasks || []), ...(archive?.tasks || [])]
  const milestonesByCode = ctx.milestones
  const milestones = [...ctx.milestones.values()].map((milestone) => {
    const progress = milestoneProgress(milestone, progressTasks)
    const version = milestone.versionCode ? ctx.versions.get(milestone.versionCode) || null : null
    return {
      ...milestone,
      versionName: version ? version.name : null,
      milestoneLabel: milestoneVersionLabel(milestone, version),
      effectiveStatus: milestoneEffectiveStatus(milestone, ctx),
      progress,
      // T-0387: every leaf task is done but the milestone was never closed —
      // the acceptance event is missing. Derived, never stored: closing stays
      // a real action with evidence (milestone update --status done --evidence).
      awaitingAcceptance: milestone.status === 'active' && progress.total > 0 && progress.done === progress.total,
    }
  })
  const versions = [...ctx.versions.values()]
    .sort((left, right) => left.order - right.order || left.code.localeCompare(right.code))
    .map((version) => {
      const codes = new Set(
        [...milestonesByCode.values()].filter((milestone) => milestone.versionCode === version.code).map((milestone) => milestone.code),
      )
      const progress = versionProgress(version, codes, progressTasks)
      const inVersion = milestones.filter((milestone) => milestone.versionCode === version.code)
      return {
        ...version,
        progress,
        milestoneCount: inVersion.length,
        doneMilestoneCount: inVersion.filter((milestone) => milestone.status === 'done').length,
        awaitingAcceptanceCount: inVersion.filter((milestone) => milestone.awaitingAcceptance).length,
      }
    })
  const usage = new Map()
  for (const task of [...(board?.tasks || []), ...(archive?.tasks || [])]) {
    for (const code of task.tags || []) usage.set(code, (usage.get(code) || 0) + 1)
  }
  const registry = (tags?.tags || []).map((tag) => ({ ...tag, usageCount: usage.get(tag.code) || 0 }))
  // A board may contain tag codes that were never registered; surface them
  // as drafts so the tag filter is complete before `ptask migrate` runs.
  for (const [code, count] of usage) {
    if (registry.some((tag) => tag.code === code)) continue
    registry.push({
      code,
      name: code,
      description: '',
      aliases: [],
      status: 'draft',
      deprecatedBy: null,
      usageCount: count,
    })
  }
  const base = counts(board || { tasks: [] })
  const ready = tasks.filter((task) => task.isReady).length
  const blockedDerived = tasks.filter((task) => task.effectiveStatus === 'blocked').length
  const active = versions.find((entry) => entry.status === 'active') || null
  return {
    board: { ...board, tasks },
    archived: archive?.tasks || [],
    versions,
    milestones,
    tags: registry,
    counts: {
      ...base,
      archived: (archive?.tasks || []).length,
      ready,
      blockedEffective: blockedDerived,
    },
    currentVersion: active
      ? { code: active.code, name: active.name, status: active.status, progress: active.progress }
      : null,
  }
}