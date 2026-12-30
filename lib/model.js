/**
 * Canonical project-task-board model: validation, parent/child derivation, sorting
 * and the state machine. Pure functions only — persistence lives in store.js.
 *
 * v4 (org v2): the hierarchy is 版本(version) → 里程碑(milestone) → 任务(task)
 * → 子任务(optional). Tasks attach directly to a milestone (milestoneCode);
 * the stage layer is retired completely (boss decision 2026-12-28: stage data
 * is discarded, not migrated). Versions are the top-level planning unit and
 * the release-train number source (default v{x.y.z}; releasing a version cuts
 * the release under that number). Naming rules and per-project format
 * configuration live in lib/versioning.js.
 * v3 had added the three-layer organisation (stageCode), task dependencies,
 * per-task context, preconditions, resources, causes and actor fields.
 * Derived fields (effectiveStatus/isReady/blocking/progress) are computed in
 * derive.js and are never persisted.
 */
import { samePerson } from './person.js'
import { shortSession } from './actor.js'
import { BASELINE_VERSION, DEFAULT_FORMAT, VERSION_PRESETS } from './versioning.js'

export const STORE_VERSION = 4
export const ARCHIVE_VERSION = 3
/** org document schema: v2 = versions + milestones, no stages. */
export const MILESTONE_VERSION = 2
export const TAG_VERSION = 1
export const PRIORITIES = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5']
/** Structured block categories (T-0327): who/what a blocked task waits on. */
export const BLOCK_WAITING_ONS = ['client', 'boss', 'tech', 'other']
export const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4, P5: 5 }
export const STATUSES = ['open', 'doing', 'blocked', 'done', 'cancelled']
export const STATUS_LABELS = {
  open: '未开始',
  doing: '进行中',
  blocked: '阻塞',
  done: '已完成',
  cancelled: '已取消',
}
/** Chinese display names for the five urgency levels; 5 is the most urgent. */
export const URGENCY_LABELS = {
  5: '非常紧急',
  4: '紧急',
  3: '普通',
  2: '不紧急',
  1: '可延后',
}
export const MAX_DEPTH = 5
export const MAX_TITLE = 200
export const MILESTONE_CODE_RE = /^(default|M-\d{4,})$/
export const DEPENDENCY_TYPES = ['hard', 'soft']
export const MILESTONE_STATUSES = ['active', 'done', 'archived']
/** T-0386: how a milestone gets accepted — self-check, user sign-off, or customer sign-off. */
export const MILESTONE_ACCEPT_MODES = ['self', 'user', 'customer']
export const PRECONDITION_TYPES = ['task_done', 'tag_done', 'resource_approved', 'commit_exists', 'manual_confirm']
export const RESOURCE_STATUSES = ['draft', 'approved', 'superseded']
export const CAUSE_TYPES = ['task', 'feedback', 'decision', 'resource', 'external']
export const DEFAULT_MILESTONE = 'default'
/**
 * Version codes: default `v{x.y.z}` (e.g. v0.1.0, v0.2.0). The version code
 * is the release-train number — releasing a version cuts the release under
 * that number. v0.1.0 is the baseline version; older projects may configure a
 * different format in docs/ptask/config.json (`versioning`). The regex below
 * remains the default-built-in shape for tests/callers that import it.
 */
export const VERSION_CODE_RE = new RegExp(VERSION_PRESETS[DEFAULT_FORMAT].pattern)
export const VERSION_STATUSES = ['planning', 'active', 'released', 'archived']
export const DEFAULT_VERSION = BASELINE_VERSION
const ID_RE = /^T-\d{4,}$/
const PRE_ID_RE = /^pc-\d{4,}$/
const RES_ID_RE = /^res-\d{4,}$/

export class TodoError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message, data = null) {
    super(message)
    this.name = 'TodoError'
    this.code = code
    // Optional structured detail (e.g. holder session + presence evidence) the
    // CLI merges into `--json` error payloads; never serialized to text mode.
    if (data && typeof data === 'object') this.data = data
  }
}

export function fail(code, message, data = null) {
  throw new TodoError(code, message, data)
}

export function nowIso() {
  return new Date().toISOString()
}

/** Fresh empty board; nothing is written until the first mutation. */
export function emptyBoard(project) {
  return {
    version: STORE_VERSION,
    project: project || 'project',
    nextId: 1,
    revision: 0,
    updatedAt: nowIso(),
    tasks: [],
  }
}

/** Fresh empty archive file. */
export function emptyArchive(project) {
  return {
    version: ARCHIVE_VERSION,
    project: project || 'project',
    revision: 0,
    updatedAt: nowIso(),
    tasks: [],
  }
}

/* ------------------------------------------------------------- context */

function normalizeLogEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const text = String(entry.text == null ? '' : entry.text).trim()
  if (!text) return null
  const normalized = {
    text,
    by: entry.by ? String(entry.by) : null,
    at: typeof entry.at === 'string' ? entry.at : nowIso(),
  }
  if (entry.folded === true) {
    normalized.folded = true
    normalized.foldedCount = Number.isInteger(entry.foldedCount) ? entry.foldedCount : 1
  }
  return normalized
}

/**
 * T-0380 (R19): strict validation for `ptask task block --decision '<json>'`.
 * Same-transaction semantics: a malformed decision rejects the whole block,
 * so the boss never sees a half-written decision card. Pure — returns
 * { ok: true, request } or { ok: false, message }; the caller turns failures
 * into INVALID. sendText is the instruction BODY only: the progress page
 * auto-concatenates the task id prefix (R16/R17 variable convention).
 */
export function validateDecisionRequest(raw) {
  let source
  try {
    source = JSON.parse(String(raw == null ? '' : raw))
  } catch {
    return { ok: false, message: '--decision 需要合法 JSON，如 {"question":"…","options":[{"label":"…","sendText":"…"}]}' }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return { ok: false, message: '--decision 必须是 JSON 对象：{"question":"…","options":[…]}' }
  }
  const question = typeof source.question === 'string' ? source.question.trim() : ''
  if (!question) return { ok: false, message: '--decision 需要非空 question（一句话决策问题，≤300 字）' }
  if (question.length > 300) return { ok: false, message: '--decision question 超过 300 字' }
  const rawOptions = Array.isArray(source.options) ? source.options : []
  if (rawOptions.length < 2 || rawOptions.length > 4) {
    return { ok: false, message: `--decision options 需要 2–4 项（当前 ${rawOptions.length} 项）` }
  }
  const options = []
  let recommendedSeen = false
  for (const rawOption of rawOptions) {
    if (!rawOption || typeof rawOption !== 'object') {
      return { ok: false, message: '--decision 每个选项须为对象：{label?, sendText, recommended?, why?}' }
    }
    const sendText = typeof rawOption.sendText === 'string' ? rawOption.sendText.trim() : ''
    if (!sendText) return { ok: false, message: '--decision 每个选项需要非空 sendText（指令正文；页面自动拼接任务编号）' }
    if (sendText.length > 500) return { ok: false, message: '--decision 选项 sendText 超过 500 字' }
    const label = typeof rawOption.label === 'string' && rawOption.label.trim() ? rawOption.label.trim().slice(0, 120) : null
    const why = typeof rawOption.why === 'string' && rawOption.why.trim() ? rawOption.why.trim().slice(0, 300) : null
    const recommended = rawOption.recommended === true
    if (recommended) {
      if (recommendedSeen) return { ok: false, message: '--decision 至多标记一个推荐选项' }
      recommendedSeen = true
    }
    options.push({ label, sendText, recommended, why })
  }
  return { ok: true, request: { question, askedAt: nowIso(), options } }
}

/**
 * Lenient read-side normalization for a stored decisionRequest (legacy or
 * imported rows): malformed shapes degrade to null instead of throwing —
 * the composer simply falls back to reason markers / static presets.
 */
export function normalizeDecisionRequest(source) {
  if (!source || typeof source !== 'object') return null
  const question = typeof source.question === 'string' ? source.question.trim() : ''
  if (!question) return null
  const options = (Array.isArray(source.options) ? source.options : [])
    .filter((option) => option && typeof option === 'object' && typeof option.sendText === 'string' && option.sendText.trim())
    .slice(0, 4)
    .map((option) => ({
      label: typeof option.label === 'string' && option.label.trim() ? option.label.trim().slice(0, 120) : null,
      sendText: option.sendText.trim(),
      recommended: option.recommended === true,
      why: typeof option.why === 'string' && option.why.trim() ? option.why.trim().slice(0, 300) : null,
    }))
  if (options.length < 2) return null
  let seen = false
  for (const option of options) {
    if (option.recommended) {
      if (seen) option.recommended = false
      else seen = true
    }
  }
  return {
    question: question.slice(0, 300),
    askedAt: typeof source.askedAt === 'string' && source.askedAt.trim() ? source.askedAt.trim() : nowIso(),
    options,
  }
}

/** Normalize the per-task context; unknown shapes degrade to empty lists. */
export function normalizeContext(context) {
  const source = context && typeof context === 'object' ? context : {}
  return {
    goal: typeof source.goal === 'string' && source.goal.trim() ? source.goal.trim() : null,
    progress: typeof source.progress === 'string' && source.progress.trim() ? source.progress.trim() : null,
    decisions: Array.isArray(source.decisions) ? source.decisions.map(normalizeLogEntry).filter(Boolean) : [],
    openLoops: Array.isArray(source.openLoops) ? source.openLoops.map(normalizeLogEntry).filter(Boolean) : [],
    // Structured handoff written by `ptask task handoff` (T-0325): the next
    // holder's start brief shows it verbatim. Cleared by reopen.
    handoff:
      source.handoff && typeof source.handoff === 'object'
        ? {
            note: typeof source.handoff.note === 'string' && source.handoff.note.trim() ? source.handoff.note.trim() : '',
            next: typeof source.handoff.next === 'string' && source.handoff.next.trim() ? source.handoff.next.trim() : null,
            waitingOn: typeof source.handoff.waitingOn === 'string' && source.handoff.waitingOn.trim() ? source.handoff.waitingOn.trim() : null,
            by: typeof source.handoff.by === 'string' && source.handoff.by.trim() ? source.handoff.by.trim() : null,
            at: typeof source.handoff.at === 'string' && source.handoff.at.trim() ? source.handoff.at.trim() : null,
          }
        : null,
    // T-0380 (R19): structured decision request written by `ptask task block
    // --decision`; the progress page renders task-dedicated reply options
    // from it. Cleared by unblock/release (blocked-state attribute).
    decisionRequest: normalizeDecisionRequest(source.decisionRequest),
  }
}

/* ------------------------------------------------------------- pieces */

function normalizeDependency(entry) {
  if (!entry || typeof entry !== 'object') return null
  const id = String(entry.id || '')
  if (!ID_RE.test(id)) return null
  return {
    id,
    type: DEPENDENCY_TYPES.includes(entry.type) ? entry.type : 'hard',
    note: typeof entry.note === 'string' ? entry.note : '',
  }
}

function normalizePrecondition(entry) {
  if (!entry || typeof entry !== 'object') return null
  const id = String(entry.id || '')
  if (!PRE_ID_RE.test(id)) return null
  const type = PRECONDITION_TYPES.includes(entry.type) ? entry.type : 'manual_confirm'
  return {
    id,
    type,
    params: entry.params && typeof entry.params === 'object' ? entry.params : {},
    required: entry.required !== false,
    satisfied: entry.satisfied === true,
    satisfiedBy: entry.satisfiedBy ? String(entry.satisfiedBy) : null,
    confirmedAt: typeof entry.confirmedAt === 'string' ? entry.confirmedAt : null,
  }
}

function normalizeCause(entry) {
  if (!entry || typeof entry !== 'object') return null
  const type = CAUSE_TYPES.includes(entry.type) ? entry.type : 'external'
  const ref = String(entry.ref == null ? '' : entry.ref).trim()
  if (!ref) return null
  return {
    type,
    ref,
    note: typeof entry.note === 'string' ? entry.note : '',
    by: entry.by ? String(entry.by) : null,
    at: typeof entry.at === 'string' ? entry.at : nowIso(),
  }
}

function normalizeResource(entry) {
  if (!entry || typeof entry !== 'object') return null
  const id = String(entry.id || '')
  if (!RES_ID_RE.test(id)) return null
  return {
    id,
    type: typeof entry.type === 'string' && entry.type ? entry.type : 'doc',
    title: String(entry.title == null ? '' : entry.title).trim(),
    url: typeof entry.url === 'string' ? entry.url : '',
    note: typeof entry.note === 'string' ? entry.note : '',
    status: RESOURCE_STATUSES.includes(entry.status) ? entry.status : 'draft',
    supersededBy: entry.supersededBy ? String(entry.supersededBy) : null,
    approvedBy: entry.approvedBy ? String(entry.approvedBy) : null,
    approvedAt: typeof entry.approvedAt === 'string' ? entry.approvedAt : null,
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : nowIso(),
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : nowIso(),
  }
}

function uniqueById(list) {
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

/** Merge the legacy `group` column into `tags` and normalize both. */
export function normalizeTags(task) {
  const tags = Array.isArray(task.tags) ? task.tags.map(String) : []
  if (typeof task.group === 'string' && task.group.trim()) tags.push(task.group.trim())
  delete task.group
  task.tags = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))]
  if (task.size === undefined) task.size = null
  if (task.archivedAt === undefined) task.archivedAt = null
  if (task.archivedBy === undefined) task.archivedBy = null
  if (typeof task.archiveExempt !== 'boolean') task.archiveExempt = false
  return task
}

/** Fill every v3 field on one task with a valid default. */
export function normalizeTask(task) {
  if (!task || typeof task !== 'object') return task
  normalizeTags(task)
  // Git management data is retired (0.5.0). Legacy documents may still carry
  // these keys; strip them on every read/write so no API, page or storage
  // surface keeps exposing branch/worktree/merge/delivery bookkeeping.
  for (const key of [
    'branch',
    'branchSource',
    'doneBranch',
    'deliveredCommit',
    'deliveryCapturedAt',
    'worktreePath',
    'worktreeBase',
    'mergedInto',
    'mergedAt',
    'mergeCommit',
    'awaitingMerge',
  ]) {
    delete task[key]
  }
  // doneVersion/doneVersionSource remain: automatic Git probing may still
  // provide the version/evidence label; only Git management features retired.
  task.doneVersionSource = ['git', 'manual', 'none'].includes(task.doneVersionSource) ? task.doneVersionSource : null
  // Structured block metadata (T-0327): who/what the block waits on, optional
  // owner and review date. Optional by design — legacy blocked tasks stay
  // valid and group as "unclassified"; nothing forces a backfill.
  // T-0542: a scheduled wait (scheduledFor date) is a valid blockMeta on its
  // own — waiting-on may be absent for date-driven blocks.
  const metaWaitingOn =
    task.blockMeta && typeof task.blockMeta === 'object' && typeof task.blockMeta.waitingOn === 'string' && BLOCK_WAITING_ONS.includes(task.blockMeta.waitingOn)
      ? task.blockMeta.waitingOn
      : null
  const metaScheduledFor =
    task.blockMeta && typeof task.blockMeta === 'object' && typeof task.blockMeta.scheduledFor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(task.blockMeta.scheduledFor)
      ? task.blockMeta.scheduledFor
      : null
  task.blockMeta =
    metaWaitingOn || metaScheduledFor
      ? {
          waitingOn: metaWaitingOn,
          owner: typeof task.blockMeta.owner === 'string' && task.blockMeta.owner.trim() ? task.blockMeta.owner.trim() : null,
          reviewOn: typeof task.blockMeta.reviewOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(task.blockMeta.reviewOn) ? task.blockMeta.reviewOn : null,
          scheduledFor: metaScheduledFor,
          since: typeof task.blockMeta.since === 'string' && task.blockMeta.since ? task.blockMeta.since : null,
        }
      : null
  // Session tracking: which DSH session created / currently holds the task.
  // Legacy tasks and web-UI writes keep null; the claim guards only fire when
  // a recorded holder session meets a different known session.
  task.holderSession = typeof task.holderSession === 'string' && task.holderSession.trim() ? task.holderSession.trim() : null
  task.createdSession = typeof task.createdSession === 'string' && task.createdSession.trim() ? task.createdSession.trim() : null
  // org v2: tasks attach directly to a milestone. Legacy stageCode fields are
  // dropped on read; the one-time migration rewrites stored tasks with the
  // real stage→milestone mapping before they ever reach this normalizer.
  if (typeof task.milestoneCode !== 'string' || !task.milestoneCode.trim()) task.milestoneCode = DEFAULT_MILESTONE
  if (task.stageCode !== undefined) delete task.stageCode
  task.context = normalizeContext(task.context)
  task.dependsOn = Array.isArray(task.dependsOn) ? uniqueById(task.dependsOn.map(normalizeDependency).filter(Boolean)) : []
  task.preconditions = Array.isArray(task.preconditions)
    ? uniqueById(task.preconditions.map(normalizePrecondition).filter(Boolean))
    : []
  task.resources = Array.isArray(task.resources) ? uniqueById(task.resources.map(normalizeResource).filter(Boolean)) : []
  task.causedBy = Array.isArray(task.causedBy) ? task.causedBy.map(normalizeCause).filter(Boolean) : []
  task.causes = Array.isArray(task.causes) ? task.causes.map(normalizeCause).filter(Boolean) : []
  for (const field of ['createdBy', 'claimedBy', 'doneBy', 'releasedBy']) {
    if (typeof task[field] !== 'string' || !task[field]) task[field] = null
  }
  if (!Number.isInteger(task.revision) || task.revision < 0) task.revision = 0
  // `role: 'container'` is an explicit pre-declaration. Ordinary tasks keep no
  // `role` field; the effective role is derived at read time in decorateTask.
  if (task.role !== 'container') delete task.role
  return task
}

/** Migrate a stored board to the current version in memory. */
export function normalizeBoard(board) {
  if (!board || typeof board !== 'object') return board
  board.version = STORE_VERSION
  for (const task of Array.isArray(board.tasks) ? board.tasks : []) normalizeTask(task)
  return board
}

/** Migrate an archived store to the current version in memory. */
export function normalizeArchive(archive) {
  if (!archive || typeof archive !== 'object') return archive
  archive.version = ARCHIVE_VERSION
  for (const task of Array.isArray(archive.tasks) ? archive.tasks : []) normalizeTask(task)
  return archive
}

/* ------------------------------------------------------------- tree */

/** Whether a task owns any child task. */
export function isContainer(task, tasks) {
  return task.role === 'container' || tasks.some((candidate) => candidate.parentId === task.id)
}

/** Direct children, in canonical sort order. */
export function childrenOf(tasks, id) {
  return sortTasks(tasks.filter((task) => task.parentId === id))
}

/** Canonical ranking: P0 first, then urgency 5→1, then oldest first. */
export function sortTasks(tasks) {
  return [...tasks].sort((left, right) => {
    const byPriority = (PRIORITY_RANK[left.priority] ?? 9) - (PRIORITY_RANK[right.priority] ?? 9)
    if (byPriority !== 0) return byPriority
    if (left.urgency !== right.urgency) return right.urgency - left.urgency
    const byCreated = String(left.createdAt).localeCompare(String(right.createdAt))
    if (byCreated !== 0) return byCreated
    return left.id.localeCompare(right.id)
  })
}

/** Panel order: claimed tasks by claim time, then unclaimed by creation time. */
export function sortForPanel(tasks) {
  return [...tasks].sort((left, right) => {
    const leftClaimed = left.claimedAt ? 0 : 1
    const rightClaimed = right.claimedAt ? 0 : 1
    if (leftClaimed !== rightClaimed) return leftClaimed - rightClaimed
    const leftKey = left.claimedAt || left.createdAt || ''
    const rightKey = right.claimedAt || right.createdAt || ''
    const byKey = String(leftKey).localeCompare(String(rightKey))
    if (byKey !== 0) return byKey
    return left.id.localeCompare(right.id)
  })
}

/** Root tasks (no parent), canonical sort order. */
export function rootTasks(tasks) {
  return sortTasks(tasks.filter((task) => !task.parentId))
}

/** Ancestor chain, nearest parent first. */
export function ancestorsOf(tasks, task) {
  const byId = new Map(tasks.map((candidate) => [candidate.id, candidate]))
  const chain = []
  let current = task.parentId ? byId.get(task.parentId) : undefined
  while (current) {
    chain.push(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return chain
}

/** Chain length of one task (root = 1). */
export function depthOf(tasks, task) {
  return ancestorsOf(tasks, task).length + 1
}

/** Counter over leaf tasks, plus raw totals. */
export function counts(board) {
  const tasks = board.tasks || []
  const parentIds = new Set(tasks.filter((task) => task.parentId).map((task) => task.parentId))
  const leaves = tasks.filter((task) => !parentIds.has(task.id))
  const result = { open: 0, doing: 0, blocked: 0, done: 0, cancelled: 0 }
  for (const task of leaves) result[task.status] = (result[task.status] || 0) + 1
  return {
    ...result,
    leaves: leaves.length,
    total: tasks.length,
    archived: tasks.filter((task) => task.status === 'done' || task.status === 'cancelled').length,
  }
}

/** Whether the task is a leaf (never claimable when it has children). */
export function assertLeaf(task, tasks) {
  if (isContainer(task, tasks)) fail('INVALID', `父任务 ${task.id} 由子任务汇总，不能直接改状态`)
}

/** Find one task or throw NOT_FOUND. */
export function findTask(board, id) {
  const task = board.tasks.find((candidate) => candidate.id === id)
  if (!task) fail('NOT_FOUND', `没有任务 ${id}`)
  return task
}

/* ------------------------------------------------------------- validation */

/**
 * Validate a whole board. Runs after parent derivation; throws TodoError.
 * `options.milestoneCodes` (Set/array) also validates the milestone reference; the
 * pure-model tests may omit it, in which case only the code shape is checked.
 * @param {object} board
 * @param {{milestoneCodes?: Set<string>|string[]}} [options]
 */
export function validateBoard(board, options = {}) {
  if (!board || typeof board !== 'object') fail('PARSE_ERROR', '待办文件不是对象')
  normalizeBoard(board)
  if (board.version !== STORE_VERSION) {
    fail('PARSE_ERROR', `不支持的待办文件版本 ${String(board.version)}（期望 ${STORE_VERSION}）`)
  }
  if (typeof board.project !== 'string') board.project = 'project'
  if (!Number.isInteger(board.nextId) || board.nextId < 1) fail('PARSE_ERROR', 'nextId 必须是正整数')
  if (!Number.isInteger(board.revision) || board.revision < 0) fail('PARSE_ERROR', 'revision 必须是非负整数')
  if (typeof board.updatedAt !== 'string') board.updatedAt = nowIso()
  if (!Array.isArray(board.tasks)) fail('PARSE_ERROR', 'tasks 必须是数组')

  const ids = new Set()
  const byId = new Map()
  for (const task of board.tasks) {
    if (!task || typeof task !== 'object') fail('PARSE_ERROR', '任务必须是对象')
    if (typeof task.id !== 'string' || !ID_RE.test(task.id)) fail('INVALID', `非法任务 ID：${String(task.id)}`)
    if (ids.has(task.id)) fail('INVALID', `任务 ID 重复：${task.id}`)
    ids.add(task.id)
    byId.set(task.id, task)
    validateTask(task)
  }
  let maxId = 0
  for (const id of ids) maxId = Math.max(maxId, Number(id.slice(2)))
  if (board.nextId <= maxId) board.nextId = maxId + 1

  const milestoneCodes = options.milestoneCodes
    ? new Set(Array.isArray(options.milestoneCodes) ? options.milestoneCodes : [...options.milestoneCodes])
    : null
  for (const task of board.tasks) {
    if (milestoneCodes && !milestoneCodes.has(task.milestoneCode)) {
      fail('INVALID', `${task.id} 的里程碑不存在：${task.milestoneCode}`)
    }
    for (const dep of task.dependsOn) {
      if (dep.id === task.id) fail('INVALID', `${task.id} 不能依赖自己`)
    }
  }

  const parentIds = new Set(board.tasks.filter((task) => task.parentId).map((task) => task.parentId))
  for (const task of board.tasks) {
    if (task.status === 'doing' && !task.holder && !parentIds.has(task.id)) {
      fail('INVALID', `${task.id} 进行中但没有持有者`)
    }
  }
  for (const task of board.tasks) {
    if (!task.parentId) continue
    if (!byId.has(task.parentId)) fail('INVALID', `${task.id} 的 parentId 不存在：${task.parentId}`)
    if (task.parentId === task.id) fail('INVALID', `${task.id} 不能以自己为父任务`)
    const depth = depthOf(board.tasks, task)
    if (depth > MAX_DEPTH) fail('INVALID', `${task.id} 层级过深（${depth} > ${MAX_DEPTH}）`)
    const seen = new Set([task.id])
    let parentId = task.parentId
    while (parentId) {
      if (seen.has(parentId)) fail('INVALID', `父子关系成环：${task.id}`)
      seen.add(parentId)
      parentId = byId.get(parentId) ? byId.get(parentId).parentId : undefined
    }
  }
  return board
}

function validateTask(task) {
  if (typeof task.title !== 'string') fail('INVALID', `${task.id} 缺少标题`)
  const title = task.title.trim()
  if (!title) fail('INVALID', `${task.id} 标题为空`)
  if (title.length > MAX_TITLE) fail('INVALID', `${task.id} 标题超过 ${MAX_TITLE} 字`)
  task.title = title
  if (!PRIORITIES.includes(task.priority)) fail('INVALID', `${task.id} 优先级非法：${String(task.priority)}`)
  if (!Number.isInteger(task.urgency) || task.urgency < 1 || task.urgency > 5) {
    fail('INVALID', `${task.id} 紧急度必须是 1..5`)
  }
  if (!STATUSES.includes(task.status)) fail('INVALID', `${task.id} 状态非法：${String(task.status)}`)
  if (task.parentId !== null && task.parentId !== undefined && typeof task.parentId !== 'string') {
    fail('INVALID', `${task.id} parentId 非法`)
  }
  if (task.parentId === undefined) task.parentId = null
  if (task.status === 'done' && !task.doneAt) task.doneAt = nowIso()
  for (const field of ['createdAt', 'updatedAt']) {
    if (typeof task[field] !== 'string') task[field] = nowIso()
  }
  if (!Array.isArray(task.tags)) task.tags = []
  normalizeTask(task)
  if (!MILESTONE_CODE_RE.test(task.milestoneCode)) fail('INVALID', `${task.id} 里程碑编码非法：${String(task.milestoneCode)}`)
  if (typeof task.notes !== 'string') task.notes = ''
  if (typeof task.size !== 'string' && task.size !== null && task.size !== undefined) task.size = null
  if (typeof task.statusChangedAt !== 'string') task.statusChangedAt = task.updatedAt || task.createdAt || nowIso()
  if (task.archivedAt !== null && task.archivedAt !== undefined && typeof task.archivedAt !== 'string') task.archivedAt = null
  if (task.archivedAt === undefined) task.archivedAt = null
  if (typeof task.archiveExempt !== 'boolean') task.archiveExempt = false
  const seenDeps = new Set()
  for (const dep of task.dependsOn) {
    if (seenDeps.has(dep.id)) fail('INVALID', `${task.id} 重复依赖：${dep.id}`)
    seenDeps.add(dep.id)
  }
}

/** Validate the separate archive store. */
export function validateArchive(archive) {
  if (!archive || typeof archive !== 'object') fail('PARSE_ERROR', '归档文件不是对象')
  normalizeArchive(archive)
  if (archive.version !== ARCHIVE_VERSION) {
    fail('PARSE_ERROR', `不支持的归档文件版本 ${String(archive.version)}（期望 ${ARCHIVE_VERSION}）`)
  }
  if (typeof archive.project !== 'string') archive.project = 'project'
  if (!Number.isInteger(archive.revision) || archive.revision < 0) fail('PARSE_ERROR', '归档 revision 非法')
  if (typeof archive.updatedAt !== 'string') archive.updatedAt = nowIso()
  if (!Array.isArray(archive.tasks)) fail('PARSE_ERROR', '归档 tasks 必须是数组')
  const ids = new Set()
  for (const task of archive.tasks) {
    if (!task || typeof task !== 'object') fail('PARSE_ERROR', '归档任务必须是对象')
    if (typeof task.id !== 'string' || !ID_RE.test(task.id)) fail('INVALID', `非法归档任务 ID：${String(task.id)}`)
    if (ids.has(task.id)) fail('INVALID', `归档任务 ID 重复：${task.id}`)
    ids.add(task.id)
    validateTask(task)
    task.status = 'done'
    if (!task.doneAt) task.doneAt = nowIso()
    if (typeof task.archivedAt !== 'string') task.archivedAt = nowIso()
    if (typeof task.archivedBy !== 'string') task.archivedBy = 'system'
  }
  return archive
}

/* ------------------------------------------------------------- derivation */

/**
 * Recompute container status from children (bottom-up). Mutates and returns the board.
 * Containers are not claimable; their holder is always null.
 */
export function deriveParents(board) {
  const tasks = board.tasks
  const parentIds = new Set(tasks.filter((task) => task.parentId).map((task) => task.parentId))
  const ordered = [...tasks].sort((left, right) => depthOf(tasks, right) - depthOf(tasks, left))
  for (const task of ordered) {
    if (!parentIds.has(task.id)) continue
    const previousStatus = task.status
    const children = tasks.filter((candidate) => candidate.parentId === task.id)
    const active = children.filter((child) => child.status !== 'cancelled')
    let status
    let doneAt = null
    if (active.length === 0) {
      status = 'cancelled'
    } else if (active.every((child) => child.status === 'done')) {
      status = 'done'
      doneAt = active
        .map((child) => child.doneAt)
        .filter(Boolean)
        .sort()
        .at(-1) || nowIso()
    } else if (active.some((child) => child.status === 'doing')) {
      status = 'doing'
    } else {
      status = 'open'
    }
    if (task.status !== status) task.updatedAt = nowIso()
    applyStatus(task, status)
    task.holder = null
    task.claimedAt = null
    task.holderSession = null
    task.doneAt = status === 'done' ? doneAt : null
    if (status !== 'done') {
      task.doneVersion = null
      task.doneEvidence = null
      task.doneVersionSource = null
      task.archivedAt = null
      task.archiveExempt = false
    }
    if (status === 'done' && previousStatus !== 'done') {
      finalizeCompletedTask(task, {
        fallback: `全部子任务已完成（共 ${active.length} 项）；交付结果与验收记录见各子任务 doneEvidence。`,
      })
    } else if (status !== 'done' && previousStatus === 'done') {
      archivePreviousRound(task, null)
    }
  }
  return board
}

/* ------------------------------------------------------------- mutations */

/**
 * Create a task; returns it. The task code (`T-0001`, …) is allocated here from
 * the board counter and is never accepted from the caller: imports keep their
 * external code in `legacyId` instead.
 */
export function createTask(board, input, by) {
  const title = String(input.title || '').trim()
  if (!title) fail('INVALID', '标题不能为空')
  if (title.length > MAX_TITLE) fail('INVALID', `标题不能超过 ${MAX_TITLE} 字`)
  // T-0319: an explicit but invalid priority is a caller error — reject it the
  // same way update does, instead of silently coercing to P2 (create --priority
  // P9 used to become a P2 task without a word).
  const requestedPriority = input.priority === undefined || input.priority === null ? '' : String(input.priority).trim()
  if (requestedPriority && !PRIORITIES.includes(requestedPriority)) {
    fail('INVALID', `优先级非法：${input.priority}（支持 ${PRIORITIES.join('/')}）`)
  }
  const parentId = input.parentId ? String(input.parentId) : null
  if (parentId) {
    const parent = board.tasks.find((task) => task.id === parentId)
    if (!parent) fail('NOT_FOUND', `父任务不存在：${parentId}`)
  }
  const milestoneCode = String(input.milestoneCode || DEFAULT_MILESTONE)
  if (!MILESTONE_CODE_RE.test(milestoneCode)) fail('INVALID', `里程碑编码非法：${milestoneCode}`)
  const task = {
    id: `T-${String(board.nextId).padStart(4, '0')}`,
    legacyId: input.legacyId ? String(input.legacyId) : null,
    parentId,
    title,
    status: 'open',
    priority: requestedPriority || 'P2',
    urgency: normalizeUrgency(input.urgency === undefined || input.urgency === null ? 3 : input.urgency),
    holder: input.holder ? String(input.holder).trim() || null : null,
    size: input.size ? String(input.size) : null,
    notes: input.notes ? String(input.notes) : '',
    tags: Array.isArray(input.tags) ? [...new Set(input.tags.map((tag) => String(tag).trim()).filter(Boolean))] : [],
    milestoneCode,
    context: normalizeContext(input.context),
    dependsOn: Array.isArray(input.dependsOn) ? uniqueById(input.dependsOn.map(normalizeDependency).filter(Boolean)) : [],
    preconditions: Array.isArray(input.preconditions)
      ? uniqueById(input.preconditions.map(normalizePrecondition).filter(Boolean))
      : [],
    resources: Array.isArray(input.resources) ? uniqueById(input.resources.map(normalizeResource).filter(Boolean)) : [],
    causedBy: Array.isArray(input.causedBy) ? input.causedBy.map(normalizeCause).filter(Boolean) : [],
    causes: Array.isArray(input.causes) ? input.causes.map(normalizeCause).filter(Boolean) : [],
    ...(input.role === 'container' ? { role: 'container' } : {}),
    createdBy: input.createdBy ? String(input.createdBy) : by ? String(by) : 'system',
    doneVersionSource: null,
    blockMeta: null,
    claimedBy: null,
    doneBy: null,
    releasedBy: null,
    // Provenance: the session that registered the task, and the session that
    // pre-assigned it when creation doubles as a claim (--claim / own --holder).
    createdSession: input.createdSession ? String(input.createdSession).trim() || null : null,
    holderSession: input.holderSession ? String(input.holderSession).trim() || null : null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    claimedAt: null,
    statusChangedAt: nowIso(),
    archivedAt: null,
    archiveExempt: false,
    doneAt: null,
    doneVersion: null,
    doneEvidence: null,
    revision: 0,
  }
  board.nextId += 1
  board.tasks.push(task)
  return task
}

/** Update descriptive fields; status only through dedicated actions. */
export function updateTask(board, id, patch) {
  const task = findTask(board, id)
  let changed = false
  if (patch.title !== undefined) {
    const title = String(patch.title).trim()
    if (!title) fail('INVALID', '标题不能为空')
    if (title.length > MAX_TITLE) fail('INVALID', `标题不能超过 ${MAX_TITLE} 字`)
    if (title !== task.title) {
      task.title = title
      changed = true
    }
  }
  if (patch.priority !== undefined) {
    if (!PRIORITIES.includes(patch.priority)) fail('INVALID', `优先级非法：${patch.priority}`)
    if (task.priority !== patch.priority) {
      task.priority = patch.priority
      changed = true
    }
  }
  if (patch.urgency !== undefined) {
    const urgency = normalizeUrgency(patch.urgency)
    if (task.urgency !== urgency) {
      task.urgency = urgency
      changed = true
    }
  }
  if (patch.tags !== undefined) {
    if (!Array.isArray(patch.tags)) fail('INVALID', 'tags 必须是数组')
    const tags = [...new Set(patch.tags.map((tag) => String(tag).trim()).filter(Boolean))]
    if (JSON.stringify(tags) !== JSON.stringify(task.tags)) {
      task.tags = tags
      changed = true
    }
  }
  if (patch.group !== undefined) {
    // Compatibility: callers that still send `group` add it as a tag.
    const group = patch.group === null || patch.group === '' ? '' : String(patch.group).trim()
    if (group && !task.tags.includes(group)) {
      task.tags = [...task.tags, group]
      changed = true
    }
  }
  if (patch.notes !== undefined) {
    const notes = String(patch.notes)
    if (task.notes !== notes) {
      task.notes = notes
      changed = true
    }
  }
  if (patch.role !== undefined) {
    const role = patch.role === 'container' ? 'container' : null
    if (role !== (task.role || null)) {
      if (role) task.role = role
      else delete task.role
      changed = true
    }
  }
  if (patch.milestoneCode !== undefined) {
    const milestoneCode = String(patch.milestoneCode || DEFAULT_MILESTONE)
    if (!MILESTONE_CODE_RE.test(milestoneCode)) fail('INVALID', `里程碑编码非法：${milestoneCode}`)
    if (task.milestoneCode !== milestoneCode) {
      task.milestoneCode = milestoneCode
      changed = true
    }
  }
  if (patch.parentId !== undefined) {
    const parentId = patch.parentId === null || patch.parentId === '' ? null : String(patch.parentId)
    if (parentId === id) fail('INVALID', '不能以自己为父任务')
    if (parentId) {
      let cursor = board.tasks.find((candidate) => candidate.id === parentId)
      if (!cursor) fail('NOT_FOUND', `父任务不存在：${parentId}`)
      let guard = 0
      while (cursor) {
        if (cursor.id === id) fail('INVALID', '不能挂到自己的子任务下')
        cursor = cursor.parentId ? board.tasks.find((candidate) => candidate.id === cursor.parentId) : undefined
        if ((guard += 1) > MAX_DEPTH + 1) fail('INVALID', '父子层级异常')
      }
    }
    if (task.parentId !== parentId) {
      task.parentId = parentId
      changed = true
    }
  }
  if (changed) task.updatedAt = nowIso()
  return changed
}

function normalizeUrgency(value) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1 || number > 5) fail('INVALID', '紧急度必须是 1..5 的整数')
  return number
}

/** Change status and stamp `statusChangedAt` exactly when it changes. */
function applyStatus(task, status) {
  if (task.status === status) return false
  task.status = status
  task.statusChangedAt = nowIso()
  task.updatedAt = task.statusChangedAt
  return true
}

/** Claim one leaf task. */
export function claimTask(board, id, by, force = false, session = null) {
  const task = findTask(board, id)
  assertLeaf(task, board.tasks)
  if (!by) fail('INVALID', '缺少持有者（by）')
  if (task.status === 'done' || task.status === 'cancelled') fail('CONFLICT', `${task.id} 已结束，不能认领`)
  const sameHolder = task.holder && samePerson(task.holder, by)
  const unstarted = task.status === 'open'
  // Ownership from creation is only a default assignment. While the task has
  // not started, anyone may claim it directly: no release, takeover or
  // --force is required, and ownership transfers to the claimant. Once work
  // has started (doing/blocked), the existing person/session guards apply.
  if (!unstarted) {
    if (task.holder && !sameHolder && !force) {
      fail('CONFLICT', `${task.id} 已被 ${task.holder} 持有`)
    }
    const crossSession = Boolean(sameHolder && task.holderSession && session && task.holderSession !== session)
    if (crossSession && !force) {
      fail(
        'SESSION_HELD',
        `${task.id} 正由另一会话（${task.holder} · ${shortSession(task.holderSession)}）持有。先用 ptask status --sessions 查看对方是否仍在运行；确认已结束后用 ptask task start ${task.id} --takeover 接管（无需 --force）`,
        { heldBy: task.holder, heldBySession: task.holderSession, heldBySessionShort: shortSession(task.holderSession) },
      )
    }
    if (task.status === 'doing' && sameHolder && !crossSession) return false
  }
  // Reuse the stored spelling when the same person acts with different casing.
  const owner = sameHolder ? String(task.holder).trim() : String(by || '').trim()
  if (!owner) fail('INVALID', '缺少持有者（by）')
  task.holder = owner
  task.claimedBy = owner
  // Track the holding session; an unknown caller (web UI / host) clears stale
  // tracking instead of inventing an identity.
  task.holderSession = session ? String(session).trim() || null : null
  task.claimedAt = nowIso()
  applyStatus(task, 'doing')
  return true
}

/** Claim the top N open leaves carrying one tag (or everywhere), regardless of branch. */
export function claimBatch(board, by, tag, limit, force = false, session = null) {
  if (!by) fail('INVALID', '缺少持有者（by）')
  const available = board.tasks.filter((task) => {
    if (isContainer(task, board.tasks)) return false
    if (task.status !== 'open') return false
    if (tag && !(task.tags || []).includes(tag)) return false
    return true
  })
  const candidates = sortTasks(available).slice(0, Math.max(1, Math.min(20, Number(limit) || 3)))
  const claimed = []
  const skipped = []
  for (const task of candidates) {
    try {
      if (claimTask(board, task.id, by, force, session)) claimed.push(task.id)
    } catch (error) {
      skipped.push({ id: task.id, reason: error.message })
    }
  }
  return { claimed, skipped, available: available.length }
}

/** Release a task held by `by`. */
export function releaseTask(board, id, by, force = false, session = null) {
  const task = findTask(board, id)
  assertLeaf(task, board.tasks)
  if (task.status === 'done' || task.status === 'cancelled') {
    fail('CONFLICT', `${task.id} 已结束，无法释放`)
  }
  // Nothing to release and nothing would change: keep the timeline clean.
  if (task.status === 'open' && !task.holder) return
  if (task.holder && !samePerson(task.holder, by) && !force) fail('CONFLICT', `${task.id} 由 ${task.holder} 持有`)
  if (task.holderSession && session && task.holderSession !== session && !force) {
    fail(
      'SESSION_HELD',
      `${task.id} 由另一会话（${task.holder} · ${shortSession(task.holderSession)}）持有。如对方已结束：ptask task start ${task.id} --takeover 接管；仅放回待办池：release --force`,
      { heldBy: task.holder, heldBySession: task.holderSession, heldBySessionShort: shortSession(task.holderSession) },
    )
  }
  const releaser = task.holder && samePerson(task.holder, by) ? String(task.holder).trim() : by || null
  task.holder = null
  task.claimedAt = null
  task.holderSession = null
  task.releasedBy = releaser
  applyStatus(task, 'open')
}

/** Release every task carrying one tag currently held by `by`, regardless of branch. */
export function releaseBatch(board, by, tag, session = null) {
  const targets = board.tasks.filter((task) => {
    if (isContainer(task, board.tasks)) return false
    if (task.status !== 'doing' && task.status !== 'blocked') return false
    if (!samePerson(task.holder, by)) return false
    // Never sweep another session's holds, even for the same person.
    if (task.holderSession && session && task.holderSession !== session) return false
    if (tag && !(task.tags || []).includes(tag)) return false
    return true
  })
  for (const task of targets) {
    // Keep the holder's stored spelling even when released with different casing.
    const releaser = task.holder ? String(task.holder).trim() : by || null
    task.holder = null
    task.claimedAt = null
    task.holderSession = null
    task.releasedBy = releaser
    applyStatus(task, 'open')
  }
  return targets.map((task) => task.id)
}

/* ------------------------------------------------ completion / reopen state */

const FINAL_RESULT_HEADING = '## 最终结果'
const LEFTOVER_HEADING = '## 遗留事项'
const DEFAULT_FINAL_RESULT = '已完成交付；最终结果与验收记录见 doneEvidence。'
const COMPLETION_ECHO_PREFIX = /^完成于\s/
const STALE_PROGRESS_PREFIX = /^(?:完成于|中断于)\s/

function completionText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
}

/** True when progress is the legacy completion echo or repeats the evidence verbatim. */
export function progressEchoesEvidence(progress, evidence) {
  const text = completionText(progress)
  if (!text) return false
  if (COMPLETION_ECHO_PREFIX.test(text)) return true
  const proof = completionText(evidence)
  if (!proof) return false
  const stripped = text.replace(/^完成于\s*[^：:\n]{1,80}[：:]\s*/, '').trim()
  if (stripped === proof || text === proof) return true
  return proof.length > 12 && (stripped.includes(proof) || text.includes(proof))
}

/** Progress from a previous active cycle (interrupted/takeover wrapper) is not a final summary. */
export function progressIsStaleOnCompletion(progress) {
  const text = completionText(progress)
  if (!text) return false
  return STALE_PROGRESS_PREFIX.test(text) || /(?:^|\n)\[接管\]/.test(text)
}

function finalResultFromNotes(notes) {
  const text = completionText(notes)
  if (!text.startsWith(FINAL_RESULT_HEADING)) return ''
  const rest = text.slice(FINAL_RESULT_HEADING.length).trim()
  const cut = rest.indexOf(LEFTOVER_HEADING)
  return (cut >= 0 ? rest.slice(0, cut) : rest).trim()
}

function finalLeftoverLine(entry) {
  const text = completionText(entry && entry.text).replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const meta = [entry.by, entry.at].filter(Boolean).join(' · ')
  return meta ? `- ${text}（原登记：${meta}）` : `- ${text}`
}

/** Build the final-state task body: final result first, closed leftovers kept as an explicit record. */
export function buildFinalTaskNotes({ result = '', leftovers = [], fallback = DEFAULT_FINAL_RESULT } = {}) {
  const summary = completionText(result) || completionText(fallback) || DEFAULT_FINAL_RESULT
  const sections = [`${FINAL_RESULT_HEADING}\n\n${summary}`]
  const lines = (Array.isArray(leftovers) ? leftovers : []).map(finalLeftoverLine).filter(Boolean)
  if (lines.length) {
    sections.push(`${LEFTOVER_HEADING}（完成时未关闭，已关闭并保留为遗留记录）\n\n${lines.join('\n')}`)
  }
  return sections.join('\n\n')
}

/**
 * Move a completed task to its final state: keep a caller-written final summary
 * in progress, drop legacy evidence echoes / stale previous-cycle progress, close
 * open loops into an explicit leftover record, and rewrite the body (notes) as
 * the final result instead of stale planning/next-step prose.
 */
export function finalizeCompletedTask(task, { by = null, evidence = '', fallback = '' } = {}) {
  if (!task) return null
  if (!task.context) task.context = normalizeContext(null)
  const progress = completionText(task.context.progress)
  const echo = progress ? progressEchoesEvidence(progress, evidence) : false
  const stale = progress ? progressIsStaleOnCompletion(progress) : false
  let result = progress && !echo && !stale ? progress : ''
  if (!result) result = finalResultFromNotes(task.notes)
  const loops = Array.isArray(task.context.openLoops) ? task.context.openLoops : []
  const leftovers = loops
    .map((entry) => ({
      text: completionText(entry && entry.text),
      by: entry && entry.by ? String(entry.by) : null,
      at: entry && entry.at ? String(entry.at) : null,
    }))
    .filter((entry) => entry.text)
  if (echo || stale) task.context.progress = null
  task.context.openLoops = []
  task.context.handoff = null
  task.context.decisionRequest = null
  const resolvedFallback = completionText(fallback) || (completionText(evidence) ? DEFAULT_FINAL_RESULT : '已完成；未记录可读的交付结果或验收证据。')
  task.notes = buildFinalTaskNotes({ result, leftovers, fallback: resolvedFallback })
  return {
    clearedProgress: echo || stale,
    progressWasEcho: echo,
    progressWasStale: stale,
    leftovers: leftovers.map((entry) => entry.text),
    finalResult: completionText(result) || resolvedFallback,
  }
}

function foldDecisionsInline(decisions, max = 50) {
  if (!Array.isArray(decisions) || decisions.length <= max) return decisions
  const drop = decisions.length - (max - 1)
  const removed = decisions.slice(0, drop)
  const foldedCount = removed.reduce((total, entry) => total + (entry && entry.folded ? Number(entry.foldedCount) || 1 : 1), 0)
  return [
    { text: `[已折叠 ${foldedCount} 条更早决策，见时间轴]`, by: 'system', at: nowIso(), folded: true, foldedCount },
    ...decisions.slice(drop),
  ]
}

/** Archive the previous round's final state before a done/cancelled task is reopened. */
function archivePreviousRound(task, by = null) {
  if (!task.context) task.context = normalizeContext(null)
  const progress = completionText(task.context.progress)
  const notes = completionText(task.notes)
  const parts = []
  if (notes.startsWith(FINAL_RESULT_HEADING)) parts.push(`上一轮最终记录：${notes}`)
  if (progress && !parts.some((part) => part.includes(progress))) parts.push(`上一轮进度：${progress}`)
  if (parts.length) {
    task.context.decisions.push({ text: `[重新打开] 归档${parts.join('\n')}`, by: by || null, at: nowIso() })
    task.context.decisions = foldDecisionsInline(task.context.decisions, 50)
  }
  task.context.progress = null
  task.context.handoff = null
  task.context.decisionRequest = null
  if (notes.startsWith(FINAL_RESULT_HEADING)) {
    task.notes = '（重新打开：开始新一轮推进；上一轮最终结果与进度已归档到决策历史。）'
  }
}

/** Complete a leaf task. */
export function completeTask(board, id, by, options = {}) {
  const task = findTask(board, id)
  assertLeaf(task, board.tasks)
  if (task.status !== 'doing' && !options.backfill) fail('CONFLICT', `${task.id} 不在进行中，不能完成——请先 ptask task start ${task.id} 开工；工作已完成则 start 后立即 complete`) // T-0552: name the remedy, not just the refusal
  const sameHolder = task.holder && samePerson(task.holder, by)
  if (task.holder && !sameHolder && !options.force && !options.backfill) {
    fail('CONFLICT', `${task.id} 由 ${task.holder} 持有，不能由 ${by} 完成`)
  }
  if (task.holderSession && options.session && task.holderSession !== options.session && !options.force && !options.backfill) {
    fail(
      'SESSION_HELD',
      `${task.id} 由另一会话（${task.holder} · ${shortSession(task.holderSession)}）持有。先 ptask task start ${task.id} --takeover 接管后再完成（或 --force）`,
      { heldBy: task.holder, heldBySession: task.holderSession, heldBySessionShort: shortSession(task.holderSession) },
    )
  }
  // Keep the existing spelling when the holder completes under different casing.
  const completer = sameHolder ? String(task.holder).trim() : by || null
  if (options.backfill) {
    // Registering a historical completion must not leave a stale claim behind.
    task.holder = null
    task.claimedAt = null
    task.claimedBy = null
    task.holderSession = null
  }
  const evidenceText = options.evidence ? String(options.evidence) : ''
  task.doneAt = nowIso()
  task.doneBy = completer
  task.doneVersion = options.version ? String(options.version) : null
  task.doneEvidence = evidenceText || null
  task.doneVersionSource = options.version ? (options.versionSource || 'manual') : 'none'
  const completion = finalizeCompletedTask(task, { by: completer, evidence: evidenceText, fallback: options.finalFallback || '' })
  applyStatus(task, 'done')
  return completion
}

/**
 * T-0544: an explicit next-step section inside a progress note wins over the
 * raw progress text. Returns the rendered 下一步 line, or null when the
 * progress carries no explicit marker (callers then fall back — the tail of
 * the progress carries the latest state, since narratives end with it).
 */
export function progressNextStep(progressText, clipMax = 80) {
  const text = String(progressText || '')
  const explicit = /下一步[:：]\s*([^\n]+)/.exec(text)
  if (!explicit) return null
  const value = explicit[1].trim()
  if (!value) return null
  return `下一步：${value.length > clipMax ? `${value.slice(0, clipMax - 1)}…` : value}`
}

/** Block a leaf task. */
export function blockTask(board, id, by) {
  const task = findTask(board, id)
  assertLeaf(task, board.tasks)
  if (task.status !== 'open' && task.status !== 'doing') fail('CONFLICT', `${task.id} 不能标记阻塞`)
  if (task.status === 'doing' && task.holder && !samePerson(task.holder, by)) {
    fail('CONFLICT', `${task.id} 由 ${task.holder} 持有`)
  }
  applyStatus(task, 'blocked')
}

/** Unblock: back to doing when it still has a holder, otherwise open. */
export function unblockTask(board, id) {
  const task = findTask(board, id)
  assertLeaf(task, board.tasks)
  if (task.status !== 'blocked') fail('CONFLICT', `${task.id} 不在阻塞中`)
  // The structured block metadata belongs to the blocked state only.
  task.blockMeta = null
  applyStatus(task, task.holder ? 'doing' : 'open')
}

/** Reopen a done/cancelled task. */
export function reopenTask(board, id, by = null) {
  const task = findTask(board, id)
  assertLeaf(task, board.tasks)
  if (task.status !== 'done' && task.status !== 'cancelled') fail('CONFLICT', `${task.id} 不是已结束任务`)
  task.holder = null
  task.claimedAt = null
  task.claimedBy = null
  task.doneBy = null
  task.releasedBy = null
  task.holderSession = null
  task.doneAt = null
  task.doneVersion = null
  task.doneEvidence = null
  task.doneVersionSource = null
  task.archivedAt = null
  task.archiveExempt = false
  // A reopened task starts a fresh cycle: archive the previous round's final
  // progress/body and clear active-state handoff/decision context.
  archivePreviousRound(task, by)
  applyStatus(task, 'open')
}

/**
 * Set one leaf task's status through the canonical transition functions.
 * Used by `update --status` for the transitions without their own contract
 * (open/cancelled); doing/done/blocked go through start/block/done instead
 * (T-0319), and the read-only web UI never calls this.
 */
export function setStatusTask(board, id, status, by, force = false, extra = {}) {
  const task = findTask(board, id)
  if (!STATUSES.includes(status)) fail('INVALID', `状态非法：${String(status)}`)
  if (task.status === status) return false
  assertLeaf(task, board.tasks)
  if (status === 'open') {
    if (task.status === 'done' || task.status === 'cancelled') {
      reopenTask(board, id, by)
      return true
    }
    releaseTask(board, id, by, force, extra.session)
    return true
  }
  if (status === 'doing') {
    claimTask(board, id, by, force, extra.session)
    return true
  }
  if (status === 'done') {
    if (task.status !== 'doing') claimTask(board, id, by, force, extra.session)
    completeTask(board, id, by, { ...extra, force })
    return true
  }
  if (status === 'blocked') {
    blockTask(board, id, by)
    return true
  }
  if (status === 'cancelled') {
    if (task.status === 'done') fail('CONFLICT', '已完成任务请用归档处理，不能改为已取消')
    deleteTask(board, id, { cascade: false })
    return true
  }
  fail('INVALID', `不支持的状态：${String(status)}`)
}

/** Soft-delete (cancelled) or purge a task, optionally with descendants. */
export function deleteTask(board, id, options = {}) {
  const task = findTask(board, id)
  const descendants = descendantsOf(board.tasks, id)
  const hasChildren = descendants.length > 0
  const active = descendants.filter((child) => child.status !== 'cancelled')
  if (hasChildren && !options.cascade) {
    fail('CONFLICT', `${task.id} 还有 ${active.length || descendants.length} 个子任务，需要 cascade=true`)
  }
  if (options.purge) {
    const drop = new Set([task.id, ...descendants.map((child) => child.id)])
    board.tasks = board.tasks.filter((candidate) => !drop.has(candidate.id))
    return
  }
  for (const target of [task, ...descendants]) {
    if (target.status === 'done') continue
    target.holder = null
    target.claimedAt = null
    target.claimedBy = null
    target.holderSession = null
    applyStatus(target, 'cancelled')
  }
}

/** All descendants (any depth) of one task. */
export function descendantsOf(tasks, id) {
  const result = []
  const queue = tasks.filter((task) => task.parentId === id)
  while (queue.length) {
    const next = queue.shift()
    result.push(next)
    queue.push(...tasks.filter((task) => task.parentId === next.id))
  }
  return result
}

/** Recomputed container progress; only meaningful for containers. */
export function progressOf(board, task) {
  const children = board.tasks.filter((candidate) => candidate.parentId === task.id && candidate.status !== 'cancelled')
  const done = children.filter((child) => child.status === 'done').length
  return { done, total: children.length }
}
