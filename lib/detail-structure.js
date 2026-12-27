/**
 * Read-only project structure projection for the standalone detail pages.
 *
 * A task page answers "where is this task?". The structure pages answer the
 * inverse questions: what is in this project, what is inside this milestone,
 * and which tasks belong to this stage. Everything is derived from committed
 * ptask data on every read; no view state is persisted.
 */
import { configFor } from './config.js'
import { getState } from './service.js'
import { STATUS_LABELS } from './model.js'
import { validateProjectEntry } from './global-config.js'
import { gitBranchContext } from './git.js'
import { ORG_STATUS_TEXT_EN, STATUS_TEXT_EN, isEn } from './projection-i18n.js'
import { shortSession } from './actor.js'
import { meaningfulVersion } from './delivery-format.js'

/** Strict URL/API target grammar. `M-default` / `S-default` open the inbox. */
export const STRUCTURE_TARGET_RE = /^(?:overview|M-(?:[0-9]{4,}|default)|S-(?:[0-9]{4,}|default))$/

const ORG_STATUS_LABELS = {
  active: '进行中',
  pending: '待开始',
  done: '已完成',
  archived: '已归档',
  skipped: '已跳过',
  blocked_by_upstream: '上游未完成',
}

const SEGMENT_KEYS = ['done', 'doing', 'blocked', 'open', 'cancelled']

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function compareNodes(lastCode) {
  return (left, right) => {
    const leftLast = lastCode && left.code === lastCode
    const rightLast = lastCode && right.code === lastCode
    if (leftLast !== rightLast) return leftLast ? 1 : -1
    const leftOrder = Number.isFinite(Number(left.order)) ? Number(left.order) : 0
    const rightOrder = Number.isFinite(Number(right.order)) ? Number(right.order) : 0
    if (leftOrder !== rightOrder) return leftOrder - rightOrder
    return String(left.code || '').localeCompare(String(right.code || ''))
  }
}

function orgStatusLabel(node, lang = 'zh') {
  if (isEn(lang)) return ORG_STATUS_TEXT_EN[node.effectiveStatus] || ORG_STATUS_TEXT_EN[node.status] || text(node.status) || 'Unknown'
  return ORG_STATUS_LABELS[node.effectiveStatus] || ORG_STATUS_LABELS[node.status] || text(node.status) || '未知'
}

function emptySegments() {
  return { done: 0, doing: 0, blocked: 0, open: 0, cancelled: 0 }
}

// P2 overview risk rows (§6.2/§6.8): the review-date caliber follows
// progress-data.js exactly (blocked tasks only, YYYY-MM-DD, overdue when the
// date is before today) so the detail overview and the decision tab never
// disagree. Stale = no deliberate write-back for over 24h on non-terminal
// work; the terminal segments never read stale.
const STALE_AFTER_MS = 24 * 3600 * 1000

function reviewDateOf(task) {
  const meta = task && task.blockMeta
  if (!meta || typeof meta.reviewOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(meta.reviewOn)) return null
  return meta.reviewOn
}

function lastOpenLoopText(task) {
  const loops = task && task.context && Array.isArray(task.context.openLoops) ? task.context.openLoops : []
  const last = loops.length ? loops[loops.length - 1] : null
  const value = last && typeof last.text === 'string' ? last.text.replace(/\s+/g, ' ').trim() : ''
  return value ? value.slice(0, 400) : null
}

function summarize(items) {
  const segments = emptySegments()
  const leaves = items.filter((item) => item.role !== 'container')
  for (const leaf of leaves) {
    const key = SEGMENT_KEYS.includes(leaf.segment) ? leaf.segment : 'open'
    segments[key] += 1
  }
  // Cancelled tasks stay out of the completion denominator (the single caliber
  // of DETAIL.md and lib/derive.js, matching the stage/milestone projections);
  // the cancelled count is kept in segments for legend display only.
  const total = segments.done + segments.doing + segments.blocked + segments.open
  const done = segments.done
  return { done, total, percent: total ? Math.round((done * 100) / total) : 0, segments }
}

/**
 * User-facing state of an organizational node, derived from the real work it
 * contains. The stored org status (active/pending/...) is workflow bookkeeping
 * and may lag behind the tasks; it must never make a 100% complete milestone
 * look "in progress" or a finished stage look "not started".
 * Conversely a node without any doing task never reads "in progress": partially
 * complete work reads as "partial" until work resumes (T-0367/T-0368), with the
 * ratio carried by the progress figures.
 */
export function deriveNodeState(progress) {
  const segments = (progress && progress.segments) || {}
  const done = Number(segments.done) || 0
  const doing = Number(segments.doing) || 0
  const blocked = Number(segments.blocked) || 0
  const open = Number(segments.open) || 0
  const actionable = done + doing + blocked + open
  if (actionable > 0 && done === actionable) return 'done'
  if (blocked > 0) return 'blocked'
  if (doing > 0) return 'doing'
  if (done > 0) return 'partial'
  return 'open'
}

function derivedStatusLabel(state, lang = 'zh') {
  if (isEn(lang)) return STATUS_TEXT_EN[state] || state
  return { doing: '进行中', open: '待开始', blocked: '阻塞', done: '已完成', partial: '部分完成' }[state] || STATUS_LABELS[state] || state
}

function targetOf(code) {
  if (code === 'default') return 'M-default'
  return code
}

function stageTargetOf(code) {
  if (code === 'default') return 'S-default'
  return code
}

function canonicalCode(target) {
  if (target === 'M-default') return 'default'
  if (target === 'S-default') return 'default'
  return target
}

function taskSegment(task, parentIds) {
  if (task.status === 'done') return 'done'
  if (task.status === 'cancelled') return 'cancelled'
  if (parentIds.has(task.id)) return 'open'
  if ((task.effectiveStatus || task.status) === 'blocked') return 'blocked'
  if (task.status === 'doing') return 'doing'
  return 'open'
}

function taskStatusLabel(task, parentIds, lang = 'zh') {
  const en = isEn(lang)
  if (parentIds.has(task.id) && task.status !== 'done' && task.status !== 'cancelled') return en ? 'Summary task' : '汇总任务'
  if (task.archived) return task.status === 'cancelled' ? (en ? 'Cancelled' : '已取消') : (en ? 'Archived' : '已归档')
  const effective = task.effectiveStatus || task.status
  if (en) return STATUS_TEXT_EN[effective] || STATUS_TEXT_EN[task.status] || text(effective) || 'Unknown'
  return STATUS_LABELS[effective] || STATUS_LABELS[task.status] || text(effective) || '未知'
}

function dependencyList(entries, kind, lookup, lang = 'zh') {
  return (entries || []).map((entry) => {
    const dependency = lookup(entry && entry.code) || null
    if (!dependency) return null
    return {
      kind,
      code: dependency.code,
      name: dependency.name || dependency.code,
      status: dependency.effectiveStatus || dependency.status,
      statusLabel: orgStatusLabel(dependency, lang),
      done: dependency.status === 'done',
      note: text(entry.note),
    }
  }).filter(Boolean)
}

/**
 * Project the registered project into milestones → stages → tasks with
 * progress that includes archived done work. Throws errors carrying `code`
 * for missing targets so the HTTP layer can keep its strict error mapping.
 */
export async function loadStructureView(entry, target, options = {}) {
  const lang = options.lang === 'en' ? 'en' : 'zh'
  if (!STRUCTURE_TARGET_RE.test(String(target || ''))) {
    const error = new Error('页面目标格式不正确')
    error.code = 'INVALID_TARGET'
    throw error
  }
  const pathState = options.validated || (await validateProjectEntry(entry))
  if (!pathState.valid) {
    const error = new Error(pathState.reason)
    error.code = 'PROJECT_PATH_INVALID'
    throw error
  }
  const root = pathState.root
  const config = configFor(root, {})
  config.store = { ...config.store, path: entry.board }
  const state = await getState(root, config, { cwd: root })
  const activeRaw = state.board?.tasks || []
  const activeIds = new Set(activeRaw.map((task) => task.id))
  const archivedRaw = (state.archived || []).filter((task) => task && task.id && !activeIds.has(task.id))
  const combined = [
    ...activeRaw.map((task) => ({ raw: task, archived: false })),
    ...archivedRaw.map((task) => ({ raw: task, archived: true })),
  ]
  const parentIds = new Set(combined.filter(({ raw }) => raw.parentId).map(({ raw }) => raw.parentId))

  // Work on copies: the projection adds synthetic inbox nodes for legacy rows
  // whose stage/milestone reference is no longer present in the org document.
  const milestones = (state.milestones || []).map((item) => ({ ...item }))
  const stages = (state.stages || []).map((item) => ({ ...item }))
  const milestoneByCode = new Map(milestones.map((item) => [item.code, item]))
  const stageByCode = new Map(stages.map((item) => [item.code, item]))
  for (const { raw: task } of combined) {
    const stageCode = task.stageCode || 'default'
    if (stageByCode.has(stageCode)) continue
    let milestoneCode = text(task.milestoneCode) || 'default'
    if (!milestoneByCode.has(milestoneCode)) {
      const syntheticMilestone = {
        code: milestoneCode,
        name: text(task.milestoneName) || milestoneCode,
        description: '',
        status: 'active',
        effectiveStatus: 'active',
        order: 999,
        dependsOnMilestone: [],
        synthetic: true,
      }
      milestones.push(syntheticMilestone)
      milestoneByCode.set(milestoneCode, syntheticMilestone)
    }
    const syntheticStage = {
      code: stageCode,
      name: text(task.stageName) || stageCode,
      description: '',
      milestoneCode,
      status: 'active',
      effectiveStatus: 'active',
      order: 999,
      dependsOnStage: [],
      dependsOnMilestone: [],
      synthetic: true,
    }
    stages.push(syntheticStage)
    stageByCode.set(stageCode, syntheticStage)
  }

  const todayIso = new Date().toISOString().slice(0, 10)
  const nowMs = Date.now()
  const tasks = combined.map(({ raw: task, archived }) => {
    const stage = stageByCode.get(task.stageCode || 'default') || { code: 'default', name: '未分类', milestoneCode: 'default' }
    const milestone = milestoneByCode.get(stage.milestoneCode) || { code: 'default', name: '默认' }
    const segment = taskSegment(task, parentIds)
    const item = {
      id: task.id,
      title: text(task.title) || task.id,
      status: task.status || 'open',
      effectiveStatus: archived ? (task.status || 'open') : (task.effectiveStatus || task.status || 'open'),
      statusLabel: '',
      priority: text(task.priority) || null,
      holder: text(task.holder) || null,
      holderSession: text(task.holderSession) || null,
      holderSessionShort: shortSession(task.holderSession) || null,
      createdSession: text(task.createdSession) || null,
      createdSessionShort: shortSession(task.createdSession) || null,
      holderLabel: task.holder ? `${text(task.holder)}${task.holderSession ? `@${shortSession(task.holderSession)}` : ''}` : null,
      archived: archived === true,
      parentId: text(task.parentId) || null,
      role: parentIds.has(task.id) ? 'container' : 'task',
      segment,
      milestoneCode: milestone.code,
      milestoneName: milestone.name || milestone.code,
      stageCode: stage.code,
      stageName: stage.name || stage.code,
      doneVersion: archived ? (text(task.doneVersion) || null) : (text(task.doneVersion) || null),
      // P2 milestone deliverable summary (§5.5): the same display label the
      // task page and progress page use (low-information placeholders like
      // HEAD project to null), so version chips never disagree across pages.
      doneVersionLabel: meaningfulVersion(text(task.doneVersion) || null),
      doneAt: text(task.doneAt) || null,
      updatedAt: text(task.updatedAt) || text(task.statusChangedAt) || text(task.createdAt) || null,
      createdAt: text(task.createdAt) || null,
    }
    // P2 risk-row fields (overview §6.2): blocked reason, structured review
    // date and 24h write-back staleness. Every value stays null/false unless
    // the ledger actually carries it (§2.9②: render only real data points).
    const blockedLeaf = !archived && segment === 'blocked'
    const reviewOn = blockedLeaf ? reviewDateOf(task) : null
    item.reviewOn = reviewOn
    item.reviewOverdue = Boolean(reviewOn) && reviewOn < todayIso
    item.blockReason = blockedLeaf ? lastOpenLoopText(task) : null
    const updatedMs = Number.isFinite(Date.parse(String(item.updatedAt || ''))) ? Date.parse(item.updatedAt) : null
    const terminalSegment = segment === 'done' || segment === 'cancelled'
    item.stale = !archived && !terminalSegment && updatedMs !== null && nowMs - updatedMs > STALE_AFTER_MS
    item.statusLabel = taskStatusLabel({ ...item, archived }, parentIds, lang)
    return item
  })

  const sortedMilestones = [...milestones].sort(compareNodes('default'))
  const projectProgress = summarize(tasks)
  const projected = sortedMilestones.map((milestone) => {
    const rawStages = stages.filter((stage) => stage.milestoneCode === milestone.code).sort(compareNodes(null))
    const milestoneTasks = tasks.filter((task) => task.milestoneCode === milestone.code)
    const projectedStages = rawStages.map((stage) => {
      const stageTasks = milestoneTasks.filter((task) => task.stageCode === stage.code)
      const stageProgress = summarize(stageTasks)
      const stageDisplayStatus = deriveNodeState(stageProgress)
      return {
        code: stage.code,
        target: stageTargetOf(stage.code),
        name: stage.name || stage.code,
        description: text(stage.description),
        status: stage.status || 'active',
        effectiveStatus: stage.effectiveStatus || stage.status || 'active',
        statusLabel: orgStatusLabel(stage, lang),
        displayStatus: stageDisplayStatus,
        displayStatusLabel: derivedStatusLabel(stageDisplayStatus, lang),
        orgStatusLabel: orgStatusLabel(stage, lang),
        active: stageTasks.some((task) => !task.archived && task.status === 'doing'),
        order: Number.isFinite(Number(stage.order)) ? Number(stage.order) : 0,
        dependsOn: [
          ...dependencyList(stage.dependsOnStage, 'stage', (code) => stageByCode.get(code), lang),
          ...dependencyList(stage.dependsOnMilestone, 'milestone', (code) => milestoneByCode.get(code), lang),
        ],
        progress: stageProgress,
        tasks: stageTasks,
        synthetic: stage.synthetic === true,
      }
    })
    const milestoneProgress = summarize(milestoneTasks)
    const milestoneDisplayStatus = deriveNodeState(milestoneProgress)
    return {
      code: milestone.code,
      target: targetOf(milestone.code),
      name: milestone.name || milestone.code,
      description: text(milestone.description),
      status: milestone.status || 'active',
      effectiveStatus: milestone.effectiveStatus || milestone.status || 'active',
      // T-0387: surface the derived acceptance gap in the structure projection.
      awaitingAcceptance: milestone.awaitingAcceptance === true,
      statusLabel: orgStatusLabel(milestone, lang),
      displayStatus: milestoneDisplayStatus,
      displayStatusLabel: derivedStatusLabel(milestoneDisplayStatus, lang),
      orgStatusLabel: orgStatusLabel(milestone, lang),
      active: milestoneTasks.some((task) => !task.archived && task.status === 'doing'),
      order: Number.isFinite(Number(milestone.order)) ? Number(milestone.order) : 0,
      dependsOn: dependencyList(milestone.dependsOnMilestone, 'milestone', (code) => milestoneByCode.get(code), lang),
      progress: milestoneProgress,
      synthetic: milestone.synthetic === true,
      stages: projectedStages,
      // P2 milestone timeline (§5.2/§5.3): the org document records real
      // creation/update instants; synthetic milestones carry neither and the
      // page then renders no node row (§2.9②).
      createdAt: text(milestone.createdAt) || null,
      updatedAt: text(milestone.updatedAt) || null,
    }
  })

  let info
  if (target === 'overview') {
    info = { kind: 'overview', code: null, target: 'overview' }
  } else if (target.startsWith('M-')) {
    const code = canonicalCode(target)
    const milestone = projected.find((item) => item.code === code)
    if (!milestone) {
      const error = new Error(`没有找到里程碑 ${code}`)
      error.code = 'MILESTONE_NOT_FOUND'
      throw error
    }
    info = { kind: 'milestone', code, target }
  } else {
    const code = canonicalCode(target)
    const milestone = projected.find((item) => item.stages.some((stage) => stage.code === code))
    if (!milestone) {
      const error = new Error(`没有找到阶段 ${code}`)
      error.code = 'STAGE_NOT_FOUND'
      throw error
    }
    info = { kind: 'stage', code, target, milestoneCode: milestone.code, milestoneTarget: milestone.target }
  }

  const namedStages = stages.filter((stage) => stage.code !== 'default')
  const branchContext = gitBranchContext(root)
  return {
    ok: true,
    project: { id: entry.id || null, name: entry.name || state.board?.project || '已登记项目' },
    branch: branchContext.branch,
    repositories: branchContext.repositories,
    target: info,
    generatedAt: new Date().toISOString(),
    progress: projectProgress,
    summary: {
      tasks: tasks.length,
      active: tasks.filter((task) => !task.archived).length,
      unarchived: tasks.filter((task) => !task.archived).length,
      archived: tasks.filter((task) => task.archived).length,
      leaves: projectProgress.total,
      done: projectProgress.done,
      milestones: projected.filter((item) => item.code !== 'default').length,
      stages: namedStages.length,
    },
    milestones: projected,
    tasks,
  }
}
