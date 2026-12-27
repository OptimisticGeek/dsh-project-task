/**
 * Small, content-free activity fingerprint for the Task-mode progress watcher.
 *
 * The browser only needs to know "did committed project activity change?" and
 * "is there anything to watch yet?". It never receives task notes, progress
 * text, evidence or project paths from this projection.
 */
import { createHash } from 'node:crypto'

function clean(value) {
  return typeof value === 'string' ? value : ''
}

function taskShape(task) {
  const context = task && task.context && typeof task.context === 'object' ? task.context : {}
  return {
    id: clean(task.id),
    status: clean(task.status),
    effectiveStatus: clean(task.effectiveStatus || task.status),
    updatedAt: clean(task.updatedAt),
    statusChangedAt: clean(task.statusChangedAt),
    doneAt: clean(task.doneAt),
    doneVersion: clean(task.doneVersion),
    doneEvidence: clean(task.doneEvidence),
    holder: clean(task.holder),
    priority: clean(task.priority),
    parentId: clean(task.parentId),
    progress: clean(context.progress),
    decisions: Array.isArray(context.decisions) ? context.decisions.length : 0,
    openLoops: Array.isArray(context.openLoops) ? context.openLoops.length : 0,
  }
}

/**
 * Project committed state into a revision fingerprint plus aggregate counts.
 * Any task write, archive movement or version/milestone status change alters the
 * signature; ordinary reads and progress polling do not.
 */
export function progressActivity(state) {
  const active = Array.isArray(state?.board?.tasks) ? state.board.tasks : []
  const archived = Array.isArray(state?.archived) ? state.archived : []
  const milestones = Array.isArray(state?.milestones) ? state.milestones : []
  // org v2: the fingerprint tracks version + milestone state (the stage layer
  // is retired; boss decision 2026-12-28).
  const versions = Array.isArray(state?.versions) ? state.versions : []
  const counts = { active: active.length, archived: archived.length, open: 0, doing: 0, blocked: 0, done: 0, cancelled: 0 }
  for (const task of active) {
    const status = clean(task.status) || 'open'
    if (status === 'open' && task.effectiveStatus === 'blocked') counts.blocked += 1
    else if (status in counts) counts[status] += 1
  }
  for (const task of archived) {
    const status = clean(task.status)
    if (status === 'done' || status === 'cancelled') counts[status] += 1
  }
  counts.total = counts.open + counts.doing + counts.blocked + counts.done + counts.cancelled
  const doing = active.filter((task) => task.status === 'doing').map((task) => clean(task.id))
  const shape = {
    revision: Number.isInteger(state?.board?.revision) ? state.board.revision : 0,
    tasks: active.map(taskShape).sort((left, right) => left.id.localeCompare(right.id)),
    archived: archived.map(taskShape).sort((left, right) => left.id.localeCompare(right.id)),
    milestones: milestones.map((item) => ({
      code: clean(item.code),
      versionCode: clean(item.versionCode),
      status: clean(item.status),
      effectiveStatus: clean(item.effectiveStatus),
      progress: item.progress || null,
    })).sort((left, right) => left.code.localeCompare(right.code)),
    versions: versions.map((item) => ({
      code: clean(item.code),
      status: clean(item.status),
      progress: item.progress || null,
    })).sort((left, right) => left.code.localeCompare(right.code)),
  }
  return {
    signature: createHash('sha256').update(JSON.stringify(shape)).digest('hex'),
    revision: shape.revision,
    counts,
    hasTasks: counts.total > 0,
    doing,
  }
}
