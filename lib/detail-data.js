/** Read-only projection used by the local detail service and link command. */
import { configFor } from './config.js'
import { getState, getTask } from './service.js'
import { STATUS_LABELS } from './model.js'
import { validateProjectEntry } from './global-config.js'
import { buildConclusion } from './detail-conclusion.js'
import { deriveNodeState, VERSION_STATUS_LABELS, VERSION_STATUS_TEXT_EN } from './detail-structure.js'
import { meaningfulVersion, splitEvidencePoints } from './delivery-format.js'
import { HISTORY_TEXT_EN, ORG_STATUS_TEXT_EN, STATUS_TEXT_EN, isEn } from './projection-i18n.js'
import { shortSession } from './actor.js'
import { readGitRepoState, readGitTaskState } from './database.js'

const HISTORY_LABELS = {
  create: '创建任务',
  start: '开始处理',
  update: '更新任务信息',
  done: '完成任务',
  block: '标记阻塞',
  unblock: '解除阻塞',
  release: '释放任务',
  claim: '认领任务',
  reopen: '重新打开',
  archive: '归档任务',
  unarchive: '取消归档',
  delete: '删除任务',
  context_progress: '更新进展',
  context_decision: '记录决策',
  context_loop: '登记待决定事项',
  context_loop_close: '关闭待决定事项',
  dep_add: '增加依赖',
  dep_remove: '移除依赖',
  res_add: '登记资料',
  res_approve: '确认资料',
  res_supersede: '资料被取代',
  pre_add: '登记前置条件',
  pre_remove: '移除前置条件',
  pre_confirm: '确认前置条件',
  cause_add: '登记因果',
  cause_remove: '移除因果',
  sync_parents: '汇总子任务',
  backfill: '补记完成',
  archive_batch: '批量归档',
  reclaim_stale: '自动回收过期占用',
  takeover: '跨会话接管',
}

const ORG_STATUS_LABELS = {
  active: '进行中',
  pending: '待开始',
  done: '已完成',
  archived: '已归档',
  skipped: '已跳过',
  blocked_by_upstream: '上游未完成',
}

const PRECONDITION_LABELS = {
  task_done: '前置任务尚未完成',
  tag_done: '相关标签的任务尚未全部完成',
  resource_approved: '所需资料尚未确认',
  commit_exists: '所需提交尚不可用',
  manual_confirm: '待人工确认前置条件',
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function clipped(value, max = 180) {
  const text = textOf(value).replace(/\s+/g, ' ')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** First sentence of a decision, for the collapsed line; never invented. */
function firstSentence(value, max = 72) {
  const clean = textOf(value).replace(/\s+/g, ' ')
  if (!clean) return ''
  const match = clean.match(/^[^。；;！!？?\n]{1,}[。；;！!？?]/)
  const head = match ? match[0] : clean
  return head.length > max ? `${head.slice(0, max - 1)}…` : head
}

function logEntry(entry) {
  return {
    text: textOf(entry && entry.text),
    by: textOf(entry && entry.by) || null,
    at: textOf(entry && entry.at) || null,
  }
}

function blockersOf(task) {
  return (task.blockers || []).map((blocker) => {
    if (blocker.kind === 'dependency') {
      const note = textOf(blocker.note)
      return { kind: 'dependency', ref: blocker.id || null, text: `等待依赖 ${blocker.id || '任务'} 完成${note ? `：${note}` : ''}` }
    }
    return {
      kind: 'precondition',
      ref: blocker.id || null,
      text: PRECONDITION_LABELS[blocker.type] || '待满足前置条件',
    }
  })
}

function evidencePointsOf(evidence) {
  return splitEvidencePoints(evidence)
}

function progressIsEvidenceEcho(progress, evidence) {
  if (!progress || !evidence) return false
  const stripped = progress.replace(/^完成于\s*[^：:]{1,80}[：:]\s*/, '').trim()
  return stripped === evidence.trim() || (stripped.length > 12 && stripped.includes(evidence.trim()))
}

/**
 * Compact lead for the visual conclusion card. The H1 already shows the task
 * title, so repeating it inside the card wastes the most valuable lines. The
 * full answer (including the title) stays available as task.conclusion for
 * API compatibility and exports.
 */
function displayLeadOf(answer, title, status, archived, brief, lang) {
  let out = textOf(answer)
  const en = lang === 'en'
  if (status === 'done' && Array.isArray(brief.points) && brief.points.length) {
    return archived
      ? (en ? 'Completed and archived.' : '已完成并归档。')
      : (en ? 'Delivery complete.' : '已完成交付。')
  }
  if (status === 'doing') {
    out = out.replace(/^正在推进「[^」]+」[：:]\s*/, '')
      .replace(/^正在做「[^」]+」[。.]\s*/, '')
      .replace(/^正在做「[^」]+」，/, '')
      .replace(/^Working on “[^”]+”:\s*/, '')
      .replace(/^Working on “[^”]+”\.\s*/, '')
      .replace(/^Working on “[^”]+”;\s*/, '')
  }
  if (status === 'open' && brief.basis === 'intent') {
    out = out.replace(/准备做的是「[^」]+」[：:]\s*/, '原定要求：')
      .replace(/^Not started yet; no actual progress\. Planned work: “[^”]+”:\s*/, 'Not started yet. Planned: ')
  }
  // Remaining cases address the task by name at the start of the sentence.
  out = out.replace(/^[「“][^」”]+[」”][，,。.]?\s*/, en ? 'This task ' : '该任务')
  out = out.trim()
  if (en && /^[a-z]/.test(out)) out = out[0].toUpperCase() + out.slice(1)
  return out
}

/** Pick the most human-facing source available without inventing a summary. */
function summaryOf({ status, goal, notes, progress, evidence, progressEcho, pending, blockers }) {
  const waiting = [...blockers.map((item) => item.text), ...pending.map((item) => item.text)].filter(Boolean)
  const noteText = notes && notes !== evidence ? notes : ''
  const progressText = progress && !progressEcho ? progress : ''
  if (status === 'blocked') return waiting[0] || goal || noteText || progressText || ''
  if (status === 'doing') return progressText || goal || noteText || waiting[0] || ''
  if (status === 'open') return goal || noteText || waiting[0] || progressText || ''
  if (status === 'cancelled') return goal || noteText || progressText || ''
  return goal || noteText || progressText || ''
}

function taskRefOf(entry, archived = false, lang = 'zh') {
  if (!entry) return null
  const status = textOf(entry.effectiveStatus) || textOf(entry.status) || null
  return {
    id: textOf(entry.id) || null,
    title: textOf(entry.title) || textOf(entry.id) || (isEn(lang) ? 'Untitled task' : '未命名任务'),
    status,
    statusLabel: archived
      ? (isEn(lang) ? 'Archived' : '已归档')
      : (isEn(lang) ? (STATUS_TEXT_EN[status] || status || 'Unknown') : (STATUS_LABELS[status] || status || '未知')),
    priority: textOf(entry.priority) || null,
    archived: archived === true,
  }
}

/** Derived display state for the parent milestone shown in a task graph. */
function parentDisplayState(tasks, code, lang) {
  const segments = { done: 0, doing: 0, blocked: 0, open: 0, cancelled: 0 }
  for (const task of tasks) {
    const key = textOf(task.milestoneCode) || 'default'
    if (key !== code) continue
    const status = textOf(task.status) || 'open'
    if (status === 'done') segments.done += 1
    else if (status === 'cancelled') segments.cancelled += 1
    else if (status === 'doing') segments.doing += 1
    else if ((textOf(task.effectiveStatus) || status) === 'blocked') segments.blocked += 1
    else segments.open += 1
  }
  const state = deriveNodeState({ segments })
  return { state, label: isEn(lang) ? (STATUS_TEXT_EN[state] || state) : ({ doing: '进行中', open: '待开始', blocked: '阻塞', done: '已完成' }[state] || STATUS_LABELS[state] || state) }
}

function relationsOf(detail, state, task, lang = 'zh') {
  const active = new Map(((state && state.board && state.board.tasks) || []).map((entry) => [entry.id, entry]))
  const archivedMap = new Map(((state && state.archived) || []).map((entry) => [entry.id, entry]))
  const allTasks = [...new Map([...active.entries(), ...archivedMap.entries()]).values()]
  const lookup = (id) => active.get(id) || archivedMap.get(id) || null
  const isArchived = (id) => archivedMap.has(id) && !active.has(id)
  const ref = (id, fallback) => {
    const found = lookup(id)
    if (found) return taskRefOf(found, isArchived(id), lang)
    if (fallback) return taskRefOf(fallback, false, lang)
    return { id, title: id || (isEn(lang) ? 'Missing task' : '缺失任务'), status: null, statusLabel: isEn(lang) ? 'Not found' : '未找到', priority: null, archived: false, missing: true }
  }
  const dependencies = (task.dependsOn || []).map((dep) => ({
    ...ref(dep.id, null),
    type: textOf(dep.type) || 'hard',
    note: textOf(dep.note) || null,
  }))
  const blocking = (detail.blocking || task.blocking || []).map((entry) => ({
    ...ref(entry.id, null),
    type: textOf(entry.type) || 'hard',
    note: textOf(entry.note) || null,
  }))
  const parent = detail.parent ? ref(detail.parent.id, detail.parent) : null
  const children = (detail.children || []).map((entry) => ref(entry.id, entry))
  const preconditions = (detail.preconditions || []).map((entry) => ({
    id: textOf(entry.id) || null,
    type: textOf(entry.type) || 'manual_confirm',
    text: PRECONDITION_LABELS[entry.type] || '前置条件',
    satisfied: entry.satisfied === true,
    required: entry.required !== false,
  }))
  const milestoneOrg = detail.milestone ? textOf(detail.milestone.status) || 'active' : ''
  const milestoneDerived = detail.milestone ? parentDisplayState(allTasks, detail.milestone.code, lang) : null
  // org v2: the task's version comes from its milestone; the stage layer is
  // retired (boss decision 2026-12-28).
  const versionOrg = detail.version ? textOf(detail.version.status) || '' : ''
  return {
    milestone: detail.milestone
      ? { code: detail.milestone.code, name: textOf(detail.milestone.name) || detail.milestone.code, status: milestoneDerived.state, statusLabel: milestoneDerived.label, orgStatus: milestoneOrg, orgStatusLabel: (isEn(lang) ? (ORG_STATUS_TEXT_EN[milestoneOrg] || milestoneOrg) : (ORG_STATUS_LABELS[milestoneOrg] || milestoneOrg || '进行中')) }
      : null,
    version: detail.version
      ? { code: detail.version.code, name: textOf(detail.version.name) || detail.version.code, status: versionOrg, statusLabel: versionStatusLabel(versionOrg, lang) }
      : null,
    parent,
    dependencies,
    preconditions,
    blocking,
    children,
  }
}

function versionStatusLabel(status, lang = 'zh') {
  if (!status) return ''
  if (isEn(lang)) return VERSION_STATUS_TEXT_EN[status] || status
  return VERSION_STATUS_LABELS[status] || status
}

/**
 * Read one task fresh from the registered board. The project root and board
 * location come exclusively from the validated registry entry.
 */
export async function loadDetailView(entry, taskId, options = {}) {
  const pathState = options.validated || (await validateProjectEntry(entry))
  const lang = options.lang === 'en' ? 'en' : 'zh'
  if (!pathState.valid) {
    const error = new Error(pathState.reason)
    error.code = 'PROJECT_PATH_INVALID'
    throw error
  }
  const config = configFor(pathState.root, {})
  // The saved board is the indexed task location; other project files keep
  // their normal project-local configuration.
  config.store = { ...config.store, path: entry.board }
  const [detail, state] = await Promise.all([
    getTask(pathState.root, config, taskId, { cwd: pathState.root }),
    getState(pathState.root, config, { cwd: pathState.root }),
  ])
  const task = detail.task
  const context = task.context || {}
  const effectiveStatus = task.effectiveStatus || task.status
  const archived = detail.archived === true
  const decisions = (context.decisions || []).map((item) => ({ ...logEntry(item), summary: firstSentence(item && item.text) })).filter((item) => item.text)
  const allPending = (context.openLoops || []).map(logEntry).filter((item) => item.text)
  // Once work is finished (done, cancelled or archived), open loops from the
  // earlier workflow are process history, never active "needs a decision"
  // prompts. The final decision recorded by the user carries the conclusion.
  const terminal = effectiveStatus === 'done' || effectiveStatus === 'cancelled' || archived
  const pending = terminal ? [] : allPending
  const resolvedPending = terminal ? allPending : []
  const blockers = blockersOf(task)
  const goal = textOf(context.goal) || null
  const progress = textOf(context.progress) || null
  const evidence = textOf(task.doneEvidence) || null
  const doneVersion = textOf(task.doneVersion) || null
  const doneVersionLabel = meaningfulVersion(doneVersion)
  const notes = textOf(task.notes)
  const progressEcho = progressIsEvidenceEcho(progress, evidence)
  const summary = clipped(summaryOf({ status: effectiveStatus, goal, notes, progress, evidence, progressEcho, pending, blockers }), 240)
  const evidencePoints = evidencePointsOf(evidence)
  const relations = relationsOf(detail, state, task, lang)
  const brief = buildConclusion({
    title: task.title,
    status: effectiveStatus,
    archived,
    goal,
    notes,
    progress,
    evidence,
    progressEcho,
    pending,
    blockers,
    decisions,
    doneVersion,
    evidencePoints,
  }, lang)
  const displayLead = displayLeadOf(brief.answer || brief.lead || '', task.title, effectiveStatus, archived, brief, lang)
  const milestone = detail.milestone
    ? { code: detail.milestone.code, name: textOf(detail.milestone.name) || detail.milestone.code }
    : task.milestoneCode
      ? { code: task.milestoneCode, name: textOf(task.milestoneName) || task.milestoneCode }
      : null
  // org v2: version via the milestone (decorateTask already carries the
  // milestoneLabel like `v0.1.0-M1` / 需求池 on every decorated task).
  const version = detail.version
    ? { code: detail.version.code, name: textOf(detail.version.name) || detail.version.code }
    : task.versionCode
      ? { code: task.versionCode, name: textOf(task.versionName) || task.versionCode }
      : null
  const history = (detail.history || []).map((item) => ({
    action: textOf(item.action) || 'update',
    label: (isEn(lang) ? (HISTORY_TEXT_EN[item.action] || textOf(item.action)) : (HISTORY_LABELS[item.action] || textOf(item.action))) || (isEn(lang) ? 'changed' : '变更'),
    by: textOf(item.by) || null,
    at: textOf(item.at) || null,
  }))
  // Read-only delivery projection: SELECTs from the background snapshot only.
  // This function never launches git; missing/stale data stays explicitly
  // unknown until the sync worker refreshes it.
  const repoSnapshot = readGitRepoState(pathState.root)
  const stateSnapshot = readGitTaskState(pathState.root, taskId)
  const nowMs = Number(options.nowMs) || Date.now()
  const snapshotAtMs = Date.parse(repoSnapshot?.scannedAt || stateSnapshot?.checkedAt || '')
  const snapshotStaleMs = Number(options.gitStaleMs) || 15 * 60 * 1000
  const deliveredCommit = textOf(task.deliveredCommit) || textOf(stateSnapshot?.deliveredCommit) || null
  const git = {
    versionLabel: meaningfulVersion(textOf(task.doneVersion) || null),
    versionSource: textOf(task.doneVersionSource) || null,
    deliveredCommit,
    doneBranch: textOf(task.doneBranch) || null,
    deliveryCapturedAt: textOf(task.deliveryCapturedAt) || null,
    snapshot: stateSnapshot,
    repo: repoSnapshot ? {
      scanOk: repoSnapshot.scanOk,
      scannedAt: repoSnapshot.scannedAt,
      error: repoSnapshot.error,
      defaultBranch: repoSnapshot.defaultBranch,
      remoteName: repoSnapshot.remoteName,
      stale: !Number.isFinite(snapshotAtMs) || nowMs - snapshotAtMs > snapshotStaleMs,
    } : null,
  }
  return {
    ok: true,
    project: { id: entry.id || null, name: entry.name },
    task: {
      id: task.id,
      title: task.title,
      status: effectiveStatus,
      workflowStatus: task.status,
      statusLabel: archived
        ? (isEn(lang) ? 'Archived' : '已归档')
        : (isEn(lang) ? (STATUS_TEXT_EN[effectiveStatus] || effectiveStatus) : (STATUS_LABELS[effectiveStatus] || effectiveStatus)),
      holder: textOf(task.holder) || null,
      holderSession: textOf(task.holderSession) || null,
      holderSessionShort: shortSession(task.holderSession) || null,
      createdSession: textOf(task.createdSession) || null,
      createdSessionShort: shortSession(task.createdSession) || null,
      holderLabel: task.holder ? `${textOf(task.holder)}${task.holderSession ? `@${shortSession(task.holderSession)}` : ''}` : null,
      priority: task.priority,
      milestone,
      milestoneLabel: textOf(task.milestoneLabel) || null,
      version,
      goal,
      summary,
      progress,
      progressIsEvidenceEcho: progressEcho,
      evidencePoints,
      pending,
      resolvedPending,
      blockers,
      evidence,
      doneVersion,
      doneVersionLabel,
      doneVersionSource: textOf(task.doneVersionSource) || null,
      deliveredCommit,
      deliveryCapturedAt: textOf(task.deliveryCapturedAt) || null,
      doneBranch: textOf(task.doneBranch) || null,
      worktreeBase: textOf(task.worktreeBase) || null,
      mergedInto: textOf(task.mergedInto) || null,
      mergedAt: textOf(task.mergedAt) || null,
      mergeCommit: textOf(task.mergeCommit) || null,
      worktreePath: textOf(task.worktreePath) || null,
      git,
      doneAt: textOf(task.doneAt) || null,
      updatedAt: textOf(task.updatedAt) || textOf(task.statusChangedAt) || textOf(task.createdAt) || null,
      createdAt: textOf(task.createdAt) || null,
      statusChangedAt: textOf(task.statusChangedAt) || null,
      archived,
      archivedAt: textOf(task.archivedAt) || null,
      archivedBy: textOf(task.archivedBy) || null,
      notes,
      decisions,
      finalDecision: decisions.length ? decisions[decisions.length - 1] : null,
      createdBy: textOf(task.createdBy) || null,
      claimedBy: textOf(task.claimedBy) || null,
      doneBy: textOf(task.doneBy) || null,
      resources: (task.resources || []).map((item) => ({
        id: item.id,
        title: textOf(item.title) || item.id,
        type: textOf(item.type) || 'doc',
        status: textOf(item.status) || 'draft',
        note: textOf(item.note),
      })),
      history,
      relations,
      conclusion: brief.answer,
      brief: { question: brief.question, basis: brief.basis, lead: displayLead || brief.lead || null, points: brief.points || [] },
    },
  }
}

/** Readable plain-language title for links and management output. */
export function markdownLabel(detail) {
  const title = String(detail.task.title || '').replace(/[\r\n]+/g, ' ').replace(/[\\\[\]]/g, '\\$&')
  return `${detail.task.id} · ${title}`
}
