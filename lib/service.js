/**
 * Shared application layer: the Web API and the CLI call these same functions,
 * so both surfaces agree on state and errors.
 */
import path from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import * as model from './model.js'
import { storeFor } from './store.js'
import { orgStoreFor, normalizeOrg, validateOrg } from './org.js'
import { tagStoreFor, normalizeTagsFile, validateTagsFile } from './tags.js'
import { isFileLedger, fileReadStateSync } from './ledger/file-ledger.js'
import { formatBoardText, formatTaskText } from './format.js'
import { exportData, importFromFile, resolveProjectPath } from './transfer.js'
import { isReleaseTaskTitle, looksLikeGitHash, looksLikeReleaseTag, resolveDoneVersion, versionMissingMessage } from './version.js'
import { decorateState, decorateTask, buildContext, evaluatePreconditions } from './derive.js'
import { addDependency, removeDependency, updateDependency, unlockedBy } from './deps.js'
import { appendDecision, setProgress, addOpenLoop, closeOpenLoop, interruptedProgress } from './context-ops.js'
import { addPrecondition, removePrecondition, confirmPrecondition } from './preconditions.js'
import { addResource, approveResource, supersedeResource, listResources } from './resources.js'
import { addCause, removeCause, listCauses, causeChain } from './causes.js'
import { buildStartBrief, buildHandoff } from './brief.js'
import { autoEvidence, commitExists, listGitAuthors } from './git.js'
import { canonicalPersonName, isSystemPerson, normalizeTaskPeople, normalizeTasksPeople, personKey, preferredPersonNames, samePerson } from './person.js'
import { resolveActor, stripToolPrefix, gitUserName, globalGitUserName, resolveSession, shortSession } from './actor.js'
import { configuredUsernames } from './database.js'
import { deriveDecisionOptions } from './decision-options.js'
import { deliberateUpdatesFor, lastDeliberateActivityAt } from './deliberate-activity.js'
import { findLegacyStoreFiles } from './fs-store.js'
import { evaluatePresence, formatEvidence, freshTakeoverMs, sessionEvidence } from './presence.js'
import { archiveMilestoneDocs, compileVersionNotes, isDraftVersionNotes, milestoneDocFreshness, versionDocCoverage, versionNotesDraftWarning } from './version-notes.js'

function storeOf(root, config) {
  return storeFor(root, config)
}

/**
 * T-0546: task-not-found message with a migration hint when the project still
 * carries legacy file-store remnants. Pre-migration habits send agents grepping
 * for docs/ptask/tasks.json; the hint points them at the global SQLite ledger
 * instead. Best-effort: any filesystem hiccup just drops the suffix.
 */
export function taskNotFoundMessage(root, id) {
  let suffix = ''
  try {
    if (findLegacyStoreFiles(root).length) suffix = '；当前台账在全局 SQLite（ptask doctor 查看路径），项目内旧任务文件与当前台账无关'
  } catch {
    suffix = ''
  }
  return `没有任务 ${id}${suffix}`
}

/**
 * T-0542: merge a re-block's metadata over the existing blockMeta. Explicit
 * new values win; unspecified (null) fields keep their previous values so a
 * reason-only re-block never wipes waiting-on/owner/review-on.
 */
function mergeBlockMeta(previous, next) {
  const merged = { ...previous }
  for (const key of ['waitingOn', 'owner', 'reviewOn', 'scheduledFor']) {
    if (next[key] !== null && next[key] !== undefined) merged[key] = next[key]
  }
  merged.since = model.nowIso()
  return merged
}

/** Soft length guidance: evidence is the sole proof record; keep it inline-sized or in a file. */
const EVIDENCE_ADVISORY_CHARS = 8_000
/** Soft length guidance for the final-result progress summary. */
const PROGRESS_ADVISORY_CHARS = 600

function evidenceLengthWarning(evidence) {
  const text = String(evidence || '').trim()
  if (text.length <= EVIDENCE_ADVISORY_CHARS) return ''
  return `交付证据 ${text.length} 字，超过建议上限 ${EVIDENCE_ADVISORY_CHARS} 字：请精简为「人话摘要 + 可复核明细」；完整长记录请用 --evidence-file 或文件引用（仍会记录，仅作软提醒）`
}

function progressLengthWarning(progress) {
  const text = String(progress || '').trim()
  if (text.length <= PROGRESS_ADVISORY_CHARS) return ''
  return `进度 ${text.length} 字，超过建议上限 ${PROGRESS_ADVISORY_CHARS} 字：progress 只写最终结果摘要（建议 200–300 字），完整验证记录请写到 doneEvidence（--evidence-file 支持长证据）`
}

/**
 * One canonical spelling per identity for reads and new writes. The configured
 * username (plugin settings) wins so every surface shows the same name the
 * actor surface reports; otherwise the most frequent task spelling, then the
 * git author spelling. Keeping a single rule here stops the board from
 * projecting one casing while `whoami` reports another for the same person.
 */
function preferredPersonMap(root, tasks, authors) {
  let configured = ''
  try { configured = configuredUsernames(root).effectiveUsername } catch { /* optional until DB is readable */ }
  return preferredPersonNames({ tasks, candidates: authors, prefer: configured ? [configured] : [] })
}

/**
 * The human behind one action: explicit `person` > the actor without one
 * `<tool>:` prefix. An explicit `holder` assigns a task to someone; it never
 * turns the caller into that person (no holder fallback — a direct service
 * caller assigning work to Bob must not be attributed to Bob). CLI/HTTP
 * callers always pass the resolved person explicitly.
 */
function personOf(payload, by) {
  const explicit = String(payload.person == null ? '' : payload.person).trim()
  if (explicit) return explicit
  return stripToolPrefix(by) || String(by || '')
}

/** Holder used by claim/start: an explicit holder wins, otherwise the person. */
function holderOf(payload, person, canonicalize = (value) => value) {
  const explicit = String(payload.holder == null ? '' : payload.holder).trim()
  return canonicalize(explicit || person)
}

/** Person fields that must always name a real git author. */
const PERSON_FIELDS = ['holder', 'createdBy', 'doneBy', 'claimedBy', 'releasedBy', 'archivedBy']

/** Git authors are the only valid owners; non-git projects degrade to no check. */
async function gitAuthorsFor(root, config) {
  const dir = config.version?.gitDir ? path.resolve(root, config.version.gitDir) : root
  return listGitAuthors(dir).catch(() => [])
}

/**
 * Automatic lease recovery for abandoned `doing` tasks. Shared by the CLI
 * (lazy sweep before project commands), the live progress projection and the
 * DSH progress watcher. Never completes or archives work.
 */
export async function reclaimStaleTasks(root, config, options = {}) {
  const payload = { action: 'reclaim_stale' }
  for (const key of ['afterMs', 'nowMs', 'enabled', 'dryRun']) if (options[key] !== undefined) payload[key] = options[key]
  return act(root, config, payload, 'auto', { cwd: options.cwd || root })
}

/**
 * Reject an owner that is not a git author. Projects without any git history
 * keep working (there is no authoritative list to validate against).
 */
async function assertPersonAllowed(root, config, name, cwd) {
  const value = String(name == null ? '' : name).trim()
  if (!value) return value
  const authors = await gitAuthorsFor(root, config, cwd)
  if (!authors.length) return value
  // Explicit usernames from plugin settings are valid collaborators even when
  // they are not git commit authors. Project username overrides global.
  let configured = ''
  try { configured = configuredUsernames(root).effectiveUsername } catch { /* git authors remain authoritative */ }
  // The current git identity of the target repository/global config is a
  // legitimate collaborator even before their first commit appears in history.
  // This makes assignment work for a new contributor without allowing random
  // names to be invented.
  const identities = []
  try { const targetName = gitUserName(root); if (targetName) identities.push(targetName) } catch { /* optional */ }
  try { const globalName = globalGitUserName(); if (globalName) identities.push(globalName) } catch { /* optional */ }
  const allowed = [...authors, ...(configured ? [configured] : []), ...identities]
  // Git writes names with whichever casing was configured at commit time.
  // Accept every casing of an allowed name; storage canonicalization handles display.
  if (!allowed.some((author) => samePerson(author, value))) {
    const distinct = [...new Map(allowed.map((author) => [personKey(author), author])).values()]
    model.fail('INVALID', `负责人必须是 git 记录中的人员或插件设置的用户名：${value}（可选：${distinct.join('、')}）`)
  }
  return value
}

/**
 * Completion of the milestone that owns `task` (org v2: a task hangs on a
 * milestone directly, `task.milestoneCode`): active leaf tasks only
 * (cancelled excluded, archived done tasks count as done).
 * @returns {{code: string, name: string, done: number, total: number, complete: boolean}|null}
 */
function milestoneProgress(org, board, archiveTasks, task) {
  const milestone = org.milestones.find((entry) => entry.code === task.milestoneCode)
  if (!milestone) return null
  const all = [...(board.tasks || []), ...(archiveTasks || [])]
  const parentIds = new Set(all.filter((entry) => entry.parentId).map((entry) => entry.parentId))
  const leaves = all.filter(
    (entry) => !parentIds.has(entry.id) && entry.milestoneCode === milestone.code && entry.status !== 'cancelled',
  )
  const done = leaves.filter((entry) => entry.status === 'done').length
  const total = leaves.length
  return {
    code: milestone.code,
    name: milestone.name || milestone.code,
    done,
    total,
    complete: total > 0 && done === total,
    // T-0387: the done-hint needs the acceptance mode and criteria count to
    // spell out the next acceptance step instead of just the archive command.
    acceptMode: milestone.acceptMode || 'self',
    acceptanceCriteriaCount: (milestone.acceptanceCriteria || []).length,
    // 需求池（default）不参与归档：complete 只说明全做完了，不代表该归档。
    archivable: milestone.code !== 'default',
  }
}

function tagsOfTasks(tasks) {
  const tags = new Set()
  for (const task of tasks) for (const tag of task.tags || []) tags.add(tag)
  return [...tags].sort((left, right) => left.localeCompare(right, 'zh-CN'))
}

/**
 * org v2: tasks attach to a milestone directly. Resolve the caller's
 * milestone reference (empty/`default` = the inbox) and fail with guidance
 * when it does not exist.
 */
function requireMilestone(org, code) {
  const value = String(code == null ? '' : code).trim() || model.DEFAULT_MILESTONE
  if (!org.milestones.some((entry) => entry.code === value)) {
    model.fail('NOT_FOUND', `没有里程碑 ${value}（ptask milestone list 查看；里程碑必须归属一个版本）`)
  }
  return value
}

/**
 * The stage layer is retired (boss decision 2026-12-28, org v2). Payloads
 * that still carry stage/stageCode get a guided refusal pointing at the
 * milestone replacement instead of being silently ignored.
 */
function rejectStagePayload(payload, hint) {
  if (payload.stageCode === undefined && payload.stage === undefined) return
  model.fail('INVALID', `阶段层已随 org v2 退役（2026-12-28 决策，层级=版本→里程碑→任务）：${hint}`)
}

async function resolveTags(tagStore, values, by, config) {
  if (values === undefined) return { codes: undefined, warnings: [] }
  if (!Array.isArray(values)) model.fail('INVALID', 'tags 必须是数组')
  const result = await tagStore.ensure(values, by, { strict: config.tag?.strict === true })
  return { codes: result.codes, warnings: result.warnings }
}

/** A cached commit-exists predicate for precondition evaluation. */
async function makeCommitChecker(root, config, board, options = {}) {
  const commits = new Set()
  for (const task of board.tasks || []) {
    for (const pre of task.preconditions || []) {
      if (pre.type === 'commit_exists' && pre.params?.commit) commits.add(String(pre.params.commit))
    }
  }
  if (!commits.size) return () => false
  const dir = config.version?.gitDir ? path.resolve(root, config.version.gitDir) : options.cwd || root
  const cache = new Map()
  for (const commit of commits) cache.set(commit, await commitExists(dir, commit))
  return (commit) => cache.get(String(commit)) || false
}

/**
 * Read board/archive/org/tags together. In file-ledger mode all four come from
 * the same Markdown scan, so parse once instead of four full ledger scans
 * (getState/getTask run on every CLI command, including the lazy stale sweep
 * and the write-back reminder).
 */
async function readStateParts(root, config) {
  if (isFileLedger(root)) {
    const state = fileReadStateSync(root, config)
    const board = model.normalizeBoard(state.board)
    model.deriveParents(board)
    model.validateBoard(board)
    const archive = model.normalizeArchive(state.archive)
    model.validateArchive(archive)
    const org = validateOrg(normalizeOrg(state.org || undefined))
    const tags = validateTagsFile(normalizeTagsFile(state.tagsFile))
    return { board, archive, org, tags }
  }
  const store = storeOf(root, config)
  const [board, archive, org, tags] = await Promise.all([
    store.read(),
    store.readArchive(),
    orgStoreFor(root, config).read(),
    tagStoreFor(root, config).read(),
  ])
  return { board, archive, org, tags }
}

/** Snapshot used by both HTTP and the CLI after a load. */
export async function getState(root, config, options = {}) {
  const store = storeOf(root, config)
  const { board, archive, org, tags } = await readStateParts(root, config)
  // Project one preferred casing per person for display, filtering and statistics.
  const authors = await gitAuthorsFor(root, config, options.cwd || root)
  const preferred = preferredPersonMap(root, [...board.tasks, ...archive.tasks], authors)
  normalizeTasksPeople(board.tasks, preferred)
  normalizeTasksPeople(archive.tasks, preferred)
  const commit = await makeCommitChecker(root, config, board, options)
  const decorated = decorateState({ board, archive, org, tags, commitExists: commit })
  return {
    ok: true,
    root,
    storePath: store.file,
    archivePath: store.archiveFile,
    board: decorated.board,
    archived: decorated.archived,
    versions: decorated.versions,
    milestones: decorated.milestones,
    currentVersion: decorated.currentVersion,
    tags: decorated.tags,
    counts: decorated.counts,
  }
}

/** One task from either store, with its archive flag, context and history. */
export async function getTask(root, config, id, options = {}) {
  const store = storeOf(root, config)
  const { board, archive, org, tags } = await readStateParts(root, config)
  const authors = await gitAuthorsFor(root, config, options.cwd || root)
  const preferred = preferredPersonMap(root, [...board.tasks, ...archive.tasks], authors)
  normalizeTasksPeople(board.tasks, preferred)
  normalizeTasksPeople(archive.tasks, preferred)
  let source = board
  let archived = false
  let task = board.tasks.find((candidate) => candidate.id === id)
  if (!task) {
    source = archive
    task = archive.tasks.find((candidate) => candidate.id === id)
    archived = true
  }
  if (!task) model.fail('NOT_FOUND', taskNotFoundMessage(root, id))
  const commit = await makeCommitChecker(root, config, board, options)
  const ctx = buildContext({ board, archive, org, commitExists: commit })
  const decorated = decorateTask(task, ctx)
  const parent = task.parentId ? source.tasks.find((candidate) => candidate.id === task.parentId) || null : null
  const children = model.sortTasks(source.tasks.filter((candidate) => candidate.parentId === id))
  const history = await store.readHistory(20, id)
  for (const entry of history) {
    for (const snapshot of [entry.before, entry.after].flat()) normalizeTaskPeople(snapshot, preferred)
  }
  // org v2: the milestone is looked up directly; its version comes with it.
  const milestone = ctx.milestones.get(task.milestoneCode) || null
  const version = milestone && milestone.versionCode ? ctx.versions.get(milestone.versionCode) || null : null
  return {
    ok: true,
    board: source,
    task: decorated,
    parent,
    children,
    history,
    archived,
    milestone,
    version,
    preconditions: evaluatePreconditions(task, { ...ctx, task }),
    blocking: decorated.blocking,
    staleResources: decorated.staleResources,
  }
}

function snapshotOf(entry, id) {
  const after = (entry.after || []).find((task) => task.id === id)
  const before = (entry.before || []).find((task) => task.id === id)
  return { before: before || null, after: after || null }
}

function taskTagsOf(entry, id, byId) {
  const task = byId.get(id)
  if (task) return task.tags || []
  const snapshot = snapshotOf(entry, id)
  const candidate = snapshot.after || snapshot.before
  return (candidate && candidate.tags) || []
}

function changesOf(entry, id) {
  const { before, after } = snapshotOf(entry, id)
  if (!before || !after) return []
  const changes = []
  for (const field of ['title', 'status', 'priority', 'urgency', 'holder', 'notes', 'doneVersion', 'doneEvidence']) {
    if (before[field] !== after[field]) changes.push({ field, from: before[field] ?? null, to: after[field] ?? null })
  }
  const beforeTags = (before.tags || []).join('、')
  const afterTags = (after.tags || []).join('、')
  if (beforeTags !== afterTags) changes.push({ field: 'tags', from: beforeTags || null, to: afterTags || null })
  return changes
}

const TIMELINE_TYPES = {
  task: ['create', 'update', 'claim', 'release', 'start', 'takeover', 'done', 'block', 'unblock', 'reopen', 'delete', 'purge', 'claim_batch', 'release_batch', 'archive', 'unarchive', 'auto_archive', 'reclaim_stale'],
  dependency: ['dep_add', 'dep_remove', 'dep_update', 'dependency_resolved'],
  org: ['milestone_create', 'milestone_update', 'milestone_delete', 'milestone_dep_add', 'milestone_dep_remove', 'version_create', 'version_update', 'version_activate', 'version_release', 'version_archive', 'version_delete'],
  tag: ['tag_add', 'tag_update', 'tag_deprecate', 'tag_ensure'],
  context: ['context_decision', 'context_progress', 'context_loop', 'context_loop_close'],
  resource: ['res_add', 'res_approve', 'res_supersede'],
  precondition: ['pre_add', 'pre_remove', 'pre_confirm'],
  cause: ['cause_add', 'cause_remove'],
  import: ['import'],
  admin: ['holder_fix', 'sync_parents', 'repair_people', 'timeline_clear', 'import', 'import_json', 'archive_batch', 'check', 'people', 'backfill'],
}

/** Maintenance events that are hidden from the default timeline. */
const HOLDER_FIX_ACTIONS = new Set(['holder_fix'])

/**
 * T-0550: dep payloads accept an array or a comma/、/;/；-separated string
 * (parity with the CLI list() split); order preserved, duplicates removed.
 */
function normalizeDependsOn(value) {
  const items = (Array.isArray(value) ? value : String(value ?? '').split(/[,，、;；]/))
    .map((item) => String(item).trim())
    .filter(Boolean)
  return [...new Set(items)]
}

function timelineCategory(action) {
  for (const [type, actions] of Object.entries(TIMELINE_TYPES)) {
    if (actions.includes(action)) return type
  }
  return 'other'
}

/**
 * Timeline with three granularities:
 * - project: all recorded actions
 * - tag: entries touching at least one task carrying that tag
 * - task: one task, including field-level changes
 *
 * `q` is a case-insensitive fuzzy match over task codes, titles, tags, notes,
 * action and actor. The list is always newest-first and capped at `limit`
 * (default 20), while `matched`/`total` describe the whole log.
 */
export async function getTimeline(root, config, options = {}) {
  const store = storeOf(root, config)
  const board = await store.read()
  const archive = await store.readArchive()
  const byId = new Map([...board.tasks, ...archive.tasks].map((task) => [task.id, task]))
  const limit = Math.min(200, Math.max(1, Number(options.limit) || 20))
  const scope = ['project', 'tag', 'task'].includes(options.scope) ? options.scope : 'project'
  const q = String(options.q || '').trim().toLowerCase()
  const taskId = options.taskId ? String(options.taskId) : ''
  const tag = options.tag ? String(options.tag) : ''
  const type = options.type && TIMELINE_TYPES[options.type] ? options.type : ''
  // `holder_fix` is emitted when a stale holder is cleared on an open task.
  // It is a maintenance correction, not a business transition, so it stays
  // out of the default feed; `--type admin` / `--all` brings it back.
  const includeAdmin = options.includeAdmin === true || type === 'admin'
  const matches = (entry) => {
    const ids = entry.taskIds || []
    if (!includeAdmin && HOLDER_FIX_ACTIONS.has(entry.action)) return false
    if (type && !TIMELINE_TYPES[type].includes(entry.action)) return false
    if (scope === 'task' && !ids.includes(taskId)) return false
    if (scope === 'tag' && tag && !ids.some((id) => taskTagsOf(entry, id, byId).includes(tag))) return false
    if (q && !searchHaystack(entry, byId).includes(q)) return false
    return true
  }
  const { entries, total, matched } = await store.findHistory(matches, limit)
  return {
    ok: true,
    scope,
    q,
    limit,
    total,
    matched,
    entries: entries.map((entry) => ({
      at: entry.at,
      revision: entry.revision,
      action: entry.action,
      category: timelineCategory(entry.action),
      by: entry.by,
      entity: entry.entity || 'task',
      taskIds: entry.taskIds || [],
      transitions: (entry.transitions || []).map((transition) => {
        const snapshot = snapshotOf(entry, transition.id)
        return {
          ...transition,
          title: byId.get(transition.id)?.title || snapshot.after?.title || snapshot.before?.title || '',
          tags: taskTagsOf(entry, transition.id, byId),
          version: transition.to === 'done' ? snapshot.after?.doneVersion || byId.get(transition.id)?.doneVersion || null : null,
        }
      }),
      changes:
        scope === 'task'
          ? (entry.taskIds || []).flatMap((id) => changesOf(entry, id).map((change) => ({ id, ...change })))
          : [],
    })),
  }
}

function searchHaystack(entry, byId) {
  const parts = [entry.action, entry.by]
  for (const id of entry.taskIds || []) {
    parts.push(id)
    const current = byId.get(id)
    if (current) parts.push(current.title, ...(current.tags || []))
  }
  for (const transition of entry.transitions || []) parts.push(transition.id, transition.title || '', transition.from || '', transition.to || '')
  for (const task of [...(entry.before || []), ...(entry.after || [])]) {
    parts.push(task.id, task.title, task.notes, task.doneVersion, ...(task.tags || []))
  }
  return parts.filter(Boolean).join('\n').toLowerCase()
}

/** Write an export file under `<root>/.dsh/exports/`. */
export async function exportProject(root, config, options = {}) {
  const state = await getState(root, config)
  const scope = ['active', 'archive', 'all'].includes(options.scope) ? options.scope : 'active'
  const format = ['xlsx', 'json', 'html'].includes(options.format) ? options.format : 'md'
  const out = await exportData(state, scope, format, config, {
    template: options.template,
    title: options.title,
    root,
  })
  const dir = path.join(root, '.dsh', 'exports')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, out.filename)
  await writeFile(file, out.data)
  return { ok: true, path: file, filename: out.filename, contentType: out.contentType, scope, format }
}

/** Import rows from a project-relative file path. */
export async function importProjectFile(root, config, options = {}) {
  const store = storeOf(root, config)
  const file = resolveProjectPath(root, String(options.file || options.path || ''))
  const lower = String(file).toLowerCase()
  const format = ['xlsx', 'json', 'md'].includes(options.format)
    ? options.format
    : lower.endsWith('.xlsx')
      ? 'xlsx'
      : lower.endsWith('.json')
        ? 'json'
        : 'md'
  return importFromFile(store, config, file, {
    format,
    dryRun: options.dryRun === true,
    createOnly: options.createOnly === true,
    by: options.by,
  })
}

/** Resolved completion version for the UI completion dialog. */
export async function getVersionInfo(root, config, context = {}) {
  const resolved = await resolveDoneVersion(root, config, { cwd: context.cwd })
  return {
    ok: true,
    version: resolved.version || null,
    source: resolved.source,
    dir: resolved.dir || null,
    required: config.version.require === true,
    message: resolved.version ? `将记录版本 ${resolved.version}` : '未检测到 git 仓库，请手动填写版本号',
  }
}

/**
 * People the assignment picker can offer: distinct git commit authors, plus
 * the current person when they are a git author. Task-only names (tool ids,
 * session ids from older data) are deliberately excluded: an owner must be a
 * real person in git history. Non-git projects keep the old permissive
 * behaviour because there is no authoritative list.
 */
export async function getPeople(root, config, options = {}) {
  const store = storeOf(root, config)
  const [board, archive] = await Promise.all([store.read(), store.readArchive()])
  const info = options.person ? null : resolveActor({ root, cwd: options.cwd || root, env: process.env })
  let configured = ''
  try { configured = configuredUsernames(root).effectiveUsername } catch { /* optional until DB is readable */ }
  const person = String(options.person || configured || (info && info.person) || '').trim()
  const gitAuthors = await gitAuthorsFor(root, config, options.cwd || root)
  const allowedPeople = [...new Set([...gitAuthors, ...(configured ? [configured] : [])].map((name) => name.trim()).filter(Boolean))]
  const hasGit = allowedPeople.length > 0
  const keyOf = (value) => String(value == null ? '' : value).trim().toLowerCase()

  // Person identity is case-insensitive: git history and task rows can carry
  // `OptimisticGeek` and `optimisticGeek` for the same human. Collect every
  // casing, then pick one display name (current person first, then the most
  // common task casing, then the git author casing).
  const taskRows = []
  const casingCounts = new Map()
  for (const task of [...(board.tasks || []), ...(archive.tasks || [])]) {
    const names = new Set()
    const keys = new Set()
    for (const value of [task.holder, task.createdBy, task.doneBy]) {
      const name = String(value == null ? '' : value).trim()
      if (!name) continue
      const key = keyOf(name)
      if (keys.has(key)) continue
      keys.add(key)
      names.add(name)
      const variants = casingCounts.get(key) || new Map()
      variants.set(name, (variants.get(name) || 0) + 1)
      casingCounts.set(key, variants)
    }
    taskRows.push({ task, names })
  }

  const preferred = new Map()
  for (const [key, variants] of casingCounts) {
    let best = null
    for (const [name, count] of variants) {
      if (!best || count > best.count) best = { name, count }
    }
    preferred.set(key, best.name)
  }
  if (person) preferred.set(keyOf(person), person)
  for (const name of allowedPeople) {
    const key = keyOf(name)
    if (!preferred.has(key)) preferred.set(key, name)
  }

  const gitKeys = new Set(allowedPeople.map(keyOf))
  const byKey = new Map()
  const ensure = (value) => {
    const name = String(value == null ? '' : value).trim()
    if (!name) return null
    const key = keyOf(name)
    if (hasGit && !gitKeys.has(key)) return null
    let entry = byKey.get(key)
    if (!entry) {
      entry = { name: preferred.get(key) || name, sources: new Set(), active: 0, done: 0 }
      byKey.set(key, entry)
    }
    return entry
  }
  for (const name of allowedPeople) {
    const entry = ensure(name)
    if (entry) entry.sources.add(gitAuthors.includes(name) ? 'git' : 'setting')
  }
  for (const { task, names } of taskRows) {
    for (const name of names) {
      const entry = ensure(name)
      if (!entry) continue
      entry.sources.add('task')
      if (task.status === 'done') entry.done += 1
      else if (task.status !== 'cancelled') entry.active += 1
    }
  }
  if (person) {
    const entry = ensure(person)
    if (entry) entry.sources.add('me')
  }
  const sourceOf = (sources) => (sources.has('me') ? 'me' : sources.has('git') ? 'git' : sources.has('setting') ? 'setting' : 'task')
  const people = [...byKey.values()]
    .map((entry) => ({
      name: entry.name,
      source: sourceOf(entry.sources),
      active: entry.active,
      done: entry.done,
      related: entry.active + entry.done,
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  return { person, people }
}

/**
 * Repair legacy/invalid person fields in one lock. Only non-empty values that
 * are not git authors are rewritten; null stays null (unassigned), so the
 * "ready" pool is not silently turned into assigned work.
 */
export async function repairPeople(root, config, options = {}) {
  const store = storeOf(root, config)
  const authors = await gitAuthorsFor(root, config, options.cwd || root)
  if (!authors.length) model.fail('INVALID', '当前项目没有 git 作者记录，无法确定有效负责人')
  const requested = String(options.person == null ? '' : options.person).trim()
  if (!requested) model.fail('INVALID', 'repair-people 需要 --person')
  if (!authors.some((author) => samePerson(author, requested))) {
    model.fail('INVALID', `负责人必须是 git 记录中的人员：${requested}（可选：${authors.join('、')}）`)
  }
  const valid = new Set(authors.map(personKey))
  const snapshot = await store.read()
  const archive = await store.readArchive()
  // The explicitly supplied spelling is the target casing for that identity;
  // other identities use their most frequent existing spelling.
  const preferred = preferredPersonNames({ tasks: [...snapshot.tasks, ...archive.tasks], candidates: authors, prefer: [requested] })
  const person = canonicalPersonName(requested, preferred)
  const planTasks = (tasks) => {
    const changes = []
    for (const task of tasks) {
      for (const field of PERSON_FIELDS) {
        const value = String(task[field] == null ? '' : task[field]).trim()
        if (!value) continue
        // `auto`/`system` are historical facts about who released/archived a
        // task, never a human: never rewrite them into a person spelling.
        if (isSystemPerson(value)) continue
        const target = valid.has(personKey(value)) ? canonicalPersonName(value, preferred) : person
        if (task[field] === target) continue
        changes.push({ id: task.id, field, from: value, to: target })
        task[field] = target
        task.updatedAt = model.nowIso()
      }
    }
    return changes
  }
  // Archived tasks are repaired with the same rule: they are read surfaces
  // too (list --archived, detail, progress), so a stale spelling there would
  // keep showing the same person under a second name.
  const preview = [...planTasks(structuredClone(snapshot).tasks), ...planTasks(structuredClone(archive).tasks)]
  const changedTasks = [...new Set(preview.map((change) => change.id))]
  if (options.dryRun) {
    return { ok: true, action: 'repair_people', dryRun: true, person, validPeople: [...new Set(authors.map((author) => canonicalPersonName(author, preferred)))], changes: preview, changedTasks }
  }
  if (!preview.length) {
    return { ok: true, action: 'repair_people', dryRun: false, person, validPeople: [...new Set(authors.map((author) => canonicalPersonName(author, preferred)))], changes: [], changedTasks: [] }
  }
  let changes = []
  let archiveChanges = []
  const mutated = await store.mutate('repair_people', options.by || person, (board) => {
    changes = planTasks(board.tasks)
    return { changedTasks: [...new Set(changes.map((change) => change.id))] }
  })
  if (typeof store.mutateArchive === 'function') {
    await store.mutateArchive('repair_people', options.by || person, (archiveDoc) => {
      archiveChanges = planTasks(archiveDoc.tasks)
      return { changedTasks: [...new Set(archiveChanges.map((change) => change.id))] }
    })
  }
  changes = [...changes, ...archiveChanges]
  return {
    ok: true,
    action: 'repair_people',
    dryRun: false,
    person,
    validPeople: [...new Set(authors.map((author) => canonicalPersonName(author, preferred)))],
    changes,
    changedTasks,
    board: mutated.board,
    warning: mutated.warning,
  }
}

function formatMilestoneDocHint(freshness, milestone) {
  if (!freshness || freshness.status === 'fresh') return ''
  const title = (milestone && milestone.name) || freshness.milestoneCode
  const docPath = `docs/versions/${freshness.version}_${freshness.milestoneCode}.md`
  const command = `ptask version note ${freshness.version} --milestone ${freshness.milestoneCode} --title "${title}" --file <草稿路径>`
  const rule = '有新的最终验收结果才整篇重写该文档，不要追加；没有新的最终验收结果就不更新'
  if (freshness.status === 'missing') {
    return `⚠ 里程碑 ${freshness.milestoneCode}《${title}》还没有里程碑版本文档 ${docPath}；验收完成后按最终态整篇写入（先写草稿，再 ${command} 整篇覆盖；不会自动生成）。${rule}。`
  }
  return `⚠ 里程碑 ${freshness.milestoneCode}《${title}》的里程碑版本文档更新于 ${freshness.docUpdatedAt}，之后任务 ${freshness.latestTaskId || ''} 在 ${freshness.latestTaskAt} 有变更；请复核验收结果：${rule}；确需更新时先写草稿再用 ${command} 整篇覆盖（不会自动覆盖现有文档）。`
}

/**
 * T-0608: force closeout audit + blocked-task parking.
 * Moving blocked leaf tasks out of a closing version to the 需求池 (default
 * milestone) keeps the release train moving without fabricating their
 * completion; every forced closeout is recorded with its reason and evidence.
 */
async function writeForceCloseoutAudit(root, entry) {
  const { mkdirSync, writeFileSync, readFileSync, existsSync } = await import('node:fs')
  const pathMod = await import('node:path')
  const file = pathMod.join(root, 'docs', 'ptask', '_meta', 'force-closeouts.json')
  let list = []
  try { if (existsSync(file)) list = JSON.parse(readFileSync(file, 'utf8')) } catch { list = [] }
  if (!Array.isArray(list)) list = []
  list.push(entry)
  mkdirSync(pathMod.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`, 'utf8')
  return file
}

async function parkBlockedTasks(root, config, versionCode, closure, by) {
  const blocked = closure.unfinished.filter((task) => task.status === 'blocked')
  if (!blocked.length) return []
  const blockedIds = new Set(blocked.map((task) => task.id))
  const store = storeOf(root, config)
  const stamp = model.nowIso()
  await store.mutate('version_force_park', by, (board) => {
    const changed = []
    for (const task of board.tasks) {
      if (!blockedIds.has(task.id)) continue
      task.milestoneCode = 'default'
      task.updatedAt = stamp
      changed.push(task.id)
    }
    board.revision += 1
    board.updatedAt = stamp
    return { changedTasks: changed }
  })
  return blocked.map((task) => ({ id: task.id, from: task.milestoneCode, to: 'default' }))
}

function versionGateError(current, closure) {
  const pending = closure.unfinished.slice(0, 5).map((entry) => entry.id).join('、')
  const ms = closure.unaccepted.slice(0, 5).map((entry) => entry.code).join('、')
  const releaseCmd = `ptask version release ${current.code} --force --reason "说明为何必须现在收口与后续处置"`
  const archiveCmd = `ptask version archive ${current.code} --force --reason "说明为何必须现在收口与后续处置"`
  const message =
    `版本 ${current.code} 尚未收口（` +
    `${closure.unfinished.length ? `未完成任务 ${closure.unfinished.length} 个：${pending}` : '无未完成任务'}；` +
    `${closure.unaccepted.length ? `未验收里程碑：${ms}` : '里程碑均已验收'}）。` +
    `请先完成/验收；或经授权强制收口（blocked 任务 park 到需求池并记录证据）：${releaseCmd} 或 ${archiveCmd}`
  return new model.TodoError('CONFLICT', message, {
    retryable: false,
    terminal: true,
    gate: 'version-closure',
    version: current.code,
    unfinished: closure.unfinished.map((entry) => entry.id),
    unaccepted: closure.unaccepted.map((entry) => entry.code),
    commands: [
      `ptask task list --milestone <M-xxxx> --status open`,
      releaseCmd,
      archiveCmd,
    ],
    hint: '该门槛不会自行消失：不要重复重试；先完成/验收，或经授权使用 --force 逃生门（审计记录写入 docs/ptask/_meta/force-closeouts.json）',
  })
}

/** The one action dispatcher used by HTTP and the CLI. */
/**
 * Shared release flow: finalise version notes, archive same-version milestone
 * documents with recoverable copies, then flip the version to released.
 * T-0608: refuses unclosed versions with a terminal error unless --force
 * (with reason) explicitly parks blocked tasks and records the audit.
 */
async function finalizeVersionRelease(root, config, orgStore, code, notesContent, by, options = {}) {
  const orgBefore = await orgStore.read()
  const versionBefore = orgBefore.versions.find(
    (entry) => entry.code === code || entry.code.toLowerCase() === code.toLowerCase(),
  )
  if (!versionBefore) model.fail('NOT_FOUND', `没有版本 ${code}`)
  if (versionBefore.status !== 'active' && versionBefore.status !== 'released') {
    model.fail(
      'INVALID',
      `版本 ${versionBefore.code} 不能从 ${versionBefore.status} 流转到 released（允许：planning→active→released，active/released 可归档；archived 为终态）`,
    )
  }
  const force = options.force === true
  const reason = String(options.reason || '').trim()
  const closingStore = storeOf(root, config)
  const [closingBoard, closingArchive] = await Promise.all([closingStore.read(), closingStore.readArchive()])
  const closure = versionClosure(orgBefore, closingBoard, closingArchive, versionBefore.code)
  let forcedCloseout = null
  if (force) {
    if (!reason) model.fail('INVALID', '--force 强制收口必须同时提供 --reason "为何必须现在收口与后续处置"（审计证据必填）')
    const parked = await parkBlockedTasks(root, config, versionBefore.code, closure, by)
    const auditPath = await writeForceCloseoutAudit(root, {
      version: versionBefore.code, action: 'release', by, reason, at: model.nowIso(),
      parkedTasks: parked, unacceptedMilestones: closure.unaccepted.map((entry) => entry.code),
      unfinishedTasks: closure.unfinished.map((entry) => entry.id),
    })
    forcedCloseout = { forced: true, reason, parkedTasks: parked, auditPath }
  }
  const fallbackText = [
    `# ${versionBefore.code} 版本说明`,
    '',
    versionBefore.description || `${versionBefore.name || versionBefore.code}：暂无版本说明。`,
  ].join('\n')
  const compiled = compileVersionNotes(root, config, versionBefore.code, {
    notesContent,
    force: false,
    fallbackText,
  })
  if (compiled.source === 'empty') {
    model.fail('INVALID', `无法生成版本说明文档 docs/versions/${versionBefore.code}.md：请先写版本说明或传 --notes-file`)
  }
  const draftNotes = isDraftVersionNotes(compiled)
  const archived = archiveMilestoneDocs(root, config, versionBefore.code)
  const { result } = await orgStore.releaseVersion(versionBefore.code, by)
  const archivedCount = Array.isArray(archived.moved) ? archived.moved.length : 0
  const sourceLabel =
    draftNotes && compiled.source === 'existing'
      ? 'existing（已有自动草稿）'
      : ({
          compiled: 'compiled（自动汇总里程碑文档）',
          manual: 'manual（人工定稿）',
          existing: 'existing（保留现有人工定稿）',
          fallback: 'fallback（根据版本描述生成）',
        })[compiled.source] || compiled.source
  const boardStore = storeOf(root, config)
  const [board, archive] = await Promise.all([boardStore.read(), boardStore.readArchive()])
  const usedMilestones = new Set(
    [...board.tasks, ...archive.tasks]
      .filter((task) => task.status !== 'cancelled')
      .map((task) => task.milestoneCode || 'default'),
  )
  const expectedMilestones = orgBefore.milestones
    .filter((entry) => entry.versionCode === versionBefore.code && entry.code !== 'default' && usedMilestones.has(entry.code))
    .map((entry) => ({ code: entry.code, name: entry.name || entry.code }))
  const coverage = versionDocCoverage(root, config, versionBefore.code, expectedMilestones)
  const warnings = []
  if (draftNotes) {
    // T-0526 (B4): releasing an auto-generated note (compiled/fallback, or an
    // existing auto draft) must say so loudly and never call it a human final.
    const draftWarning = versionNotesDraftWarning(compiled)
    if (draftWarning) warnings.push(draftWarning)
    for (const warning of Array.isArray(compiled.warnings) ? compiled.warnings : []) warnings.push(warning)
  }
  if (!coverage.complete) {
    const missingText = coverage.missing.map((entry) => `${entry.code} ${entry.name}`).join('、')
    warnings.push(
      `里程碑文档覆盖不完整：${coverage.missing.length}/${coverage.required.length} 个有任务的里程碑缺少里程碑版本文档（${missingText}）；当前版本说明来源为 ${compiled.source}，自动汇总只覆盖已有里程碑文档，请补写文档或确认人工定稿已覆盖全部里程碑。`,
    )
  }
  const notesNote = `${
    draftNotes
      ? compiled.written
        ? `版本说明 ${compiled.fileName} 已生成（机械草稿，禁止直接发布）`
        : `版本说明 ${compiled.fileName} 已存在（自动草稿，禁止直接发布）`
      : compiled.written
        ? `版本说明 ${compiled.fileName} 已定稿`
        : `版本说明 ${compiled.fileName} 已存在${compiled.source === 'existing' ? '（人工定稿）' : ''}`
  }（来源：${sourceLabel}）`
  const archiveNote = archivedCount > 0
    ? `；已归档 ${archivedCount} 份里程碑版本文档到 ${archived.archiveDir}（保留可恢复副本）`
    : '；没有需要归档的开发中里程碑文档'
  return {
    ok: true,
    version: result.version,
    notes: compiled,
    archive: archived,
    coverage,
    warnings,
    ...(forcedCloseout ? { forcedCloseout } : {}),
    message:
      `版本 ${result.version.code} 已发版（版本号即发版号；releasedAt 已记录）；${notesNote}${archiveNote}` +
      (forcedCloseout
        ? `\n⚠ 强制收口（--force）：${forcedCloseout.reason}；park blocked 任务 ${forcedCloseout.parkedTasks.length} 个到需求池；审计记录 ${forcedCloseout.auditPath}`
        : '') +
      (warnings.length ? `\n⚠ ${warnings.join('\n⚠ ')}` : ''),
  }
}

/** T-0608: force archive path — same parking + audit semantics as force release. */
async function forceArchiveVersion(root, config, orgStore, code, by, reasonText) {
  const reason = String(reasonText || '').trim()
  const orgBefore = await orgStore.read()
  const version = orgBefore.versions.find((entry) => entry.code === code || entry.code.toLowerCase() === code.toLowerCase())
  if (!version) model.fail('NOT_FOUND', `没有版本 ${code}`)
  if (!reason) model.fail('INVALID', '--force 强制收口必须同时提供 --reason "为何必须现在收口与后续处置"（审计证据必填）')
  if (version.status === 'archived') {
    return { ok: true, version, message: `版本 ${version.code} 已是 archived（幂等，无需重复强制归档）` }
  }
  const closingStore = storeOf(root, config)
  const [closingBoard, closingArchive] = await Promise.all([closingStore.read(), closingStore.readArchive()])
  const closure = versionClosure(orgBefore, closingBoard, closingArchive, version.code)
  const parked = await parkBlockedTasks(root, config, version.code, closure, by)
  const { result } = await orgStore.archiveVersion(version.code, by)
  const auditPath = await writeForceCloseoutAudit(root, {
    version: version.code, action: 'archive', by, reason, at: model.nowIso(),
    parkedTasks: parked, unacceptedMilestones: closure.unaccepted.map((entry) => entry.code),
    unfinishedTasks: closure.unfinished.map((entry) => entry.id),
  })
  const forcedCloseout = { forced: true, reason, parkedTasks: parked, auditPath }
  return {
    ok: true,
    version: result.version,
    forcedCloseout,
    message:
      `版本 ${result.version.code} 已强制归档（--force）；park blocked 任务 ${parked.length} 个到需求池；审计记录 ${auditPath}`,
  }
}

/** Is version `code` ready to leave the active release train? All milestones accepted and no unfinished leaf task. */
function versionClosure(org, board, archive, code) {
  const milestones = org.milestones.filter((entry) => entry.versionCode === code)
  const codes = new Set(milestones.map((entry) => entry.code))
  const tasks = [...board.tasks, ...archive.tasks].filter((entry) => codes.has(entry.milestoneCode))
  const leaves = tasks.filter((entry) => !tasks.some((candidate) => candidate.parentId === entry.id))
  const unfinished = leaves.filter((entry) => entry.status !== 'done' && entry.status !== 'cancelled')
  const unaccepted = milestones.filter((entry) => entry.status !== 'done')
  return { cleared: unfinished.length === 0 && unaccepted.length === 0, unfinished, unaccepted }
}

/**
 * When work starts on a task of an existing PLANNING version, align the single
 * active release train with it (boss decision 2026-12-29):
 *   - target already active, or no active version -> nothing / activate target;
 *   - another version A is active and fully closed (all milestones accepted,
 *     all leaf tasks done/cancelled) -> A becomes released, target becomes active;
 *   - A is not closed -> fail with the unfinished items listed (start is not written).
 * Never creates a version or changes a version number.
 */
async function autoActivateVersionForTask(store, orgStore, taskId, by) {
  const board = await store.read()
  const task = board.tasks.find((candidate) => candidate.id === taskId)
  if (!task) return null
  const snapshotOrg = await orgStore.read()
  const milestone = snapshotOrg.milestones.find((entry) => entry.code === task.milestoneCode)
  const targetCode = milestone && milestone.versionCode ? milestone.versionCode : null
  if (!targetCode) return null
  const targetNow = snapshotOrg.versions.find((entry) => entry.code === targetCode)
  if (!targetNow || targetNow.status !== 'planning') return null
  const archive = await store.readArchive()
  let notice = null
  await orgStore.mutate('version_auto_activate', by || 'system', (org) => {
    const target = org.versions.find((entry) => entry.code === targetCode)
    if (!target || target.status !== 'planning') return { changed: [] }
    const current = org.versions.find((entry) => entry.status === 'active' && entry.code !== target.code)
    const stamp = model.nowIso()
    if (!current) {
      target.status = 'active'
      if (!target.activatedAt) target.activatedAt = stamp
      target.updatedAt = stamp
      notice = { activated: target.code, released: null, text: `已自动激活版本 ${target.code}（开工 ${taskId}）` }
      return { changed: [target.code] }
    }
    const closure = versionClosure(org, board, archive, current.code)
    if (!closure.cleared) {
      // T-0600/T-0608: terminal gate error with executable escape commands.
      throw versionGateError(current, closure)
    }
    current.status = 'released'
    current.releasedAt = current.releasedAt || stamp
    current.updatedAt = stamp
    target.status = 'active'
    if (!target.activatedAt) target.activatedAt = stamp
    target.updatedAt = stamp
    notice = { activated: target.code, released: current.code, text: `已自动激活版本 ${target.code}；原激活版本 ${current.code} 已收口，自动转为 released` }
    return { changed: [current.code, target.code] }
  })
  return notice
}

export async function act(root, config, payload, defaultBy, context = {}) {
  const store = storeOf(root, config)
  const orgStore = orgStoreFor(root, config)
  const tagStore = tagStoreFor(root, config)
  const action = String(payload.action || '')
  // The stage layer is retired (boss decision 2026-12-28, org v2): old stage_*
  // actions get a guided refusal instead of a bare "unknown action".
  if (action.startsWith('stage_')) {
    model.fail(
      'INVALID',
      `${action} 已随阶段层退役（org v2，2026-12-28 决策）：层级改为 版本(version) → 里程碑(milestone) → 任务；` +
        `请使用 version_*/milestone_* 动作，历史阶段数据迁移运行 ptask migrate org-v2`,
    )
  }
  const by = String(payload.by || defaultBy || 'session')
  // Session identity for this write: an explicit payload value (tests, direct
  // service calls) wins; otherwise the caller environment — inside the daemon
  // that is the per-request env of the session that issued the command.
  const session = String(payload.session || '').trim() || resolveSession(process.env)
  // Every mutation from act() stamps its history entry with the session, so
  // cross-session ledger activity stays auditable after the fact.
  const doMutate = (mutateAction, mutateBy, mutator, meta = {}) => store.mutate(mutateAction, mutateBy, mutator, { session, ...meta })
  /** Presence evidence about the session currently holding `task`, when any. */
  const holderEvidence = (task) =>
    task && task.holderSession ? sessionEvidence({ sessionId: task.holderSession, task, env: process.env }) : null
  const [peopleTasks, peopleArchive, authors] = await Promise.all([store.read(), store.readArchive(), gitAuthorsFor(root, config, context.cwd || root)])
  const preferred = preferredPersonMap(root, [...peopleTasks.tasks, ...peopleArchive.tasks], authors)
  const canonicalize = (value) => canonicalPersonName(value, preferred)
  const person = canonicalize(personOf(payload, by))
  // The person behind the command itself. `person` above falls back to the
 // holder for claim semantics; create --holder <other> must not be mistaken
 // for a self-claim, so compare the holder against the caller, not that
 // fallback.
  const callerPerson = String(payload.person || '').trim() ? person : canonicalize(stripToolPrefix(by) || String(by || ''))
  const tag = payload.tag ? String(payload.tag) : payload.group ? String(payload.group) : null
  /** Explicit version wins; otherwise auto-resolve a git short hash. */
  const resolveVersion = async (explicit) => {
    const manual = String(explicit == null ? '' : explicit).trim()
    if (manual) return { version: manual.slice(0, 64), source: 'manual', commit: null }
    if (config.version.auto === false) {
      if (config.version.require === true) model.fail('INVALID', versionMissingMessage())
      return { version: null, source: 'none', commit: null }
    }
    const resolved = await resolveDoneVersion(root, config, { cwd: context.cwd })
    if (resolved.version) return { version: resolved.version, source: resolved.source, commit: resolved.commit || null }
    if (config.version.require === true) model.fail('INVALID', versionMissingMessage())
    return { version: null, source: 'none', commit: null }
  }
  const finish = (result) => ({ ...result, action })
  switch (action) {
    case 'create': {
      await assertPersonAllowed(root, config, person, context.cwd)
      if (payload.holder) await assertPersonAllowed(root, config, payload.holder, context.cwd)
      rejectStagePayload(payload, 'create 不再接受 stageCode；请改用 milestoneCode（CLI：--milestone <里程碑编码>）')
      const org = await orgStore.read()
      const milestoneCode = requireMilestone(org, payload.milestoneCode)
      const tags = await resolveTags(tagStore, payload.tags, by, config)
      let id
      // deriveParents() will silently reopen a completed parent when a new child
      // appears. The caller must see that, otherwise "已完成" drops by one
      // without explanation.
      let reopenedParent = null
      if (payload.parentId) {
        const before = await store.read()
        const parent = before.tasks.find((candidate) => candidate.id === payload.parentId)
        if (parent && parent.status === 'done') reopenedParent = parent.id
      }
      const mutated = await doMutate('create', by, (board) => {
        // T-0319: dependencies are created atomically with the task — a missing
        // dependency refuses the whole create instead of leaving an orphan
        // behind (the old CLI created first, then added deps one by one).
        for (const dep of Array.isArray(payload.dependsOn) ? payload.dependsOn : []) {
          const depId = String((dep && dep.id) || '')
          if (!board.tasks.find((task) => task.id === depId)) model.fail('NOT_FOUND', `依赖任务不存在：${depId}`)
        }
        const task = model.createTask(
          board,
          {
            title: payload.title,
            parentId: payload.parentId,
            priority: payload.priority,
            urgency: payload.urgency,
            tags: tags.codes,
            notes: payload.notes,
            milestoneCode,
            role: payload.role,
            dependsOn: payload.dependsOn,
            // New tasks default to the current user/session as their owner.
            // This is only a default assignee: while status stays open any
            // other person or session may claim it and take over ownership.
            holder: payload.holder ? canonicalize(payload.holder) : person,
            // Session provenance: the registering session is always recorded;
            // the holder session only when creation pre-assigns to the caller
            // themselves (--claim or --holder <self>).
            createdSession: session,
            holderSession: samePerson(payload.holder || person, callerPerson) ? session : null,
            // create --goal was silently ignored (the read side was fully wired
            // while the write side did not exist): accept it into context.goal.
            context: payload.goal === undefined ? undefined : { goal: payload.goal },
          },
          person,
        )
        id = task.id
        return { changedTasks: [task.id] }
      })
      const task = mutated.board.tasks.find((candidate) => candidate.id === id)
      const warnings = [
        ...tags.warnings,
        ...(reopenedParent ? [`父任务 ${reopenedParent} 已由 done 回退为 open（新增子任务未闭环）`] : []),
      ]
      // T-0320: create pre-assigns the creator by default (and --claim is the
      // same thing). The old message said only 「已新建」 while the task stayed
      // open + holder — agents read that as "started". Say what the state is.
      const holderIsSelf = Boolean(task.holder) && samePerson(task.holder, person)
      return finish({
        ok: true,
        board: mutated.board,
        task,
        warnings,
        message:
          `已新建 ${task.id} ${task.title}${warnings.length ? `\n⚠ ${warnings.join('\n⚠ ')}` : ''}` +
          (holderIsSelf ? `；已归属你（open，未开始）——开始工作运行 ptask task start ${task.id}` : ''),
        warning: mutated.warning,
      })
    }
    case 'create_batch': {
      // T-0324: plan-import batch creation. The whole list is validated first
      // (keys unique, milestones resolvable, parent/blocked-by refs exist, no
      // in-batch cycle), then everything is created in ONE transaction — any
      // failure refuses the entire batch, nothing partial is ever written.
      await assertPersonAllowed(root, config, person, context.cwd)
      const entries = Array.isArray(payload.tasks) ? payload.tasks : []
      if (!entries.length) model.fail('INVALID', 'create_batch 需要至少一条任务（tasks 数组非空）')
      if (entries.length > 500) model.fail('INVALID', `create_batch 单批最多 500 条（当前 ${entries.length}）`)
      const org = await orgStore.read()
      const preBoard = await store.read()
      // org v2: batch entries resolve their milestone directly (code, or a
      // unique milestone name); the retired `stage` field is refused.
      const resolveMilestone = (raw, position) => {
        const text = String(raw == null ? '' : raw).trim()
        if (!text) return model.DEFAULT_MILESTONE
        if (model.MILESTONE_CODE_RE.test(text)) {
          if (!org.milestones.some((entry) => entry.code === text)) model.fail('NOT_FOUND', `第 ${position} 条里程碑不存在：${text}`)
          return text
        }
        const matches = org.milestones.filter((milestone) => milestone.name === text)
        if (matches.length === 1) return matches[0].code
        if (matches.length > 1) model.fail('INVALID', `第 ${position} 条里程碑名不唯一：${text}（请改用里程碑编码）`)
        model.fail('INVALID', `第 ${position} 条里程碑不存在：${text}`)
      }
      // Keys first so forward references (a dep/parent pointing at a later
      // entry) resolve during normalization.
      const keys = entries.map((entry, index) => {
        const position = index + 1
        if (!entry || typeof entry !== 'object') model.fail('INVALID', `第 ${position} 条不是对象`)
        const key = entry.key === undefined || entry.key === null || String(entry.key).trim() === '' ? `k${position}` : String(entry.key).trim()
        return { position, key }
      })
      const keyIndex = new Map()
      for (const { position, key } of keys) {
        if (keyIndex.has(key)) model.fail('INVALID', `重复的临时 key：${key}（第 ${position} 条）`)
        keyIndex.set(key, position)
      }
      const items = entries.map((entry, index) => {
        const { position, key } = keys[index]
        if (entry.stage !== undefined) {
          model.fail('INVALID', `第 ${position} 条含 stage 字段：阶段层已随 org v2 退役（2026-12-28 决策），请改用 milestone 字段（里程碑编码或唯一名称）`)
        }
        const title = String(entry.title || '').trim()
        if (!title) model.fail('INVALID', `第 ${position} 条缺少 title`)
        const priority = entry.priority === undefined || entry.priority === null || String(entry.priority).trim() === '' ? undefined : String(entry.priority).trim()
        if (priority !== undefined && !model.PRIORITIES.includes(priority)) {
          model.fail('INVALID', `第 ${position} 条优先级非法：${entry.priority}（支持 ${model.PRIORITIES.join('/')}）`)
        }
        const depType = entry.depType === undefined || String(entry.depType).trim() === '' ? 'hard' : String(entry.depType).trim()
        if (!model.DEPENDENCY_TYPES.includes(depType)) model.fail('INVALID', `第 ${position} 条依赖类型非法：${entry.depType}（支持 ${model.DEPENDENCY_TYPES.join('/')}）`)
        const refOf = (raw, what) => {
          const ref = String(raw == null ? '' : raw).trim()
          if (!ref) model.fail('INVALID', `第 ${position} 条${what}为空引用`)
          if (keyIndex.has(ref)) return { raw: ref, key: ref, id: null }
          if (/^T-\d{4,}$/.test(ref)) {
            if (!preBoard.tasks.some((candidate) => candidate.id === ref)) model.fail('NOT_FOUND', `第 ${position} 条${what}引用不存在：${ref}`)
            return { raw: ref, key: null, id: ref }
          }
          model.fail('NOT_FOUND', `第 ${position} 条${what}引用不存在：${ref}（既不是批内 key，也不是 T-xxxx 任务 ID）`)
        }
        return {
          key,
          title,
          priority,
          notes: typeof entry.notes === 'string' ? entry.notes : undefined,
          milestoneCode: resolveMilestone(entry.milestone, position),
          depType,
          blockedBy: (Array.isArray(entry.blockedBy) ? entry.blockedBy : []).map((raw) => refOf(raw, 'blocked-by')),
          parent: entry.parent === undefined || entry.parent === null || String(entry.parent).trim() === '' ? null : refOf(entry.parent, '父任务'),
          role: entry.role === 'container' ? 'container' : undefined,
        }
      })
      // In-batch cycle check (key → key edges). Existing-task refs can never
      // cycle: they cannot depend on batch tasks that do not exist yet.
      const edges = new Map(items.map((item) => [item.key, []]))
      for (const item of items) {
        for (const dep of item.blockedBy) if (dep.key) edges.get(item.key).push(dep.key)
      }
      const visitState = new Map(items.map((item) => [item.key, 0]))
      const visit = (key, trail) => {
        const mark = visitState.get(key)
        if (mark === 1) model.fail('DEPENDENCY_CYCLE', `批内依赖成环：${[...trail, key].join(' → ')}`)
        if (mark === 2) return
        visitState.set(key, 1)
        for (const next of edges.get(key) || []) visit(next, [...trail, key])
        visitState.set(key, 2)
      }
      for (const item of items) visit(item.key, [])
      if (payload.dryRun === true) {
        const plan = items.map((item) => ({
          key: item.key,
          title: item.title,
          priority: item.priority || 'P2',
          milestoneCode: item.milestoneCode,
          milestoneName: org.milestones.find((milestone) => milestone.code === item.milestoneCode)?.name || '',
          parent: item.parent ? item.parent.raw : null,
          dependsOn: item.blockedBy.map((dep) => dep.raw),
          role: item.role || null,
        }))
        return finish({
          ok: true,
          dryRun: true,
          plan,
          message: `dry-run：${items.length} 条任务全部通过校验（key 唯一、里程碑/父任务/依赖可解析、批内无环），未写库`,
        })
      }
      const mutated = await doMutate('create_batch', by, (board) => {
        const made = []
        const keyToTask = new Map()
        for (const item of items) {
          const task = model.createTask(
            board,
            {
              title: item.title,
              priority: item.priority,
              notes: item.notes,
              milestoneCode: item.milestoneCode,
              role: item.role,
              // Batch tasks are pre-assigned to the caller, open + ready —
              // exactly like single create (start remains the claim step).
              holder: person,
              createdSession: session,
              holderSession: session,
            },
            person,
          )
          keyToTask.set(item.key, task)
          made.push({ key: item.key, id: task.id })
        }
        // Second pass links parents and deps once every key has an id.
        for (const item of items) {
          const task = keyToTask.get(item.key)
          if (item.parent) {
            const parent = (item.parent.key && keyToTask.get(item.parent.key)) || board.tasks.find((candidate) => candidate.id === item.parent.id)
            if (!parent) model.fail('NOT_FOUND', `父任务不存在：${item.parent.raw}`)
            task.parentId = parent.id
          }
          for (const dep of item.blockedBy) {
            const depTask = (dep.key && keyToTask.get(dep.key)) || board.tasks.find((candidate) => candidate.id === dep.id)
            if (!depTask) model.fail('NOT_FOUND', `依赖任务不存在：${dep.raw}`)
            task.dependsOn.push({ id: depTask.id, type: item.depType, note: '' })
          }
        }
        return { changedTasks: made.map((entry) => entry.id), made }
      })
      const created = mutated.result.made.map(({ key, id }) => {
        const task = mutated.board.tasks.find((candidate) => candidate.id === id)
        return {
          key,
          id,
          title: task.title,
          priority: task.priority,
          milestoneCode: task.milestoneCode,
          parentId: task.parentId,
          dependsOn: (task.dependsOn || []).map((dep) => dep.id),
        }
      })
      const keyMap = Object.fromEntries(mutated.result.made.map(({ key, id }) => [key, id]))
      return finish({
        ok: true,
        board: mutated.board,
        created,
        keyMap,
        message: `已批量创建 ${created.length} 条任务（单事务）；key→ID 映射见 keyMap`,
        warning: mutated.warning,
      })
    }
    case 'sync_parents': {
      // deriveParents() already closes parents whose children are still on the
      // board. The gap is legacy boards and parents whose children were
      // archived: they stay open and carry no version/evidence. This action
      // reconciles both, with a read-only dry run.
      const dryRun = payload.dryRun === true
      const [board, archive] = await Promise.all([store.read(), store.readArchive()])
      const children = new Map()
      for (const task of [...board.tasks, ...archive.tasks]) {
        if (!task.parentId) continue
        if (!children.has(task.parentId)) children.set(task.parentId, [])
        children.get(task.parentId).push(task)
      }
      const changes = []
      for (const [parentId, kids] of children) {
        const parent = board.tasks.find((candidate) => candidate.id === parentId)
        if (!parent || parent.status === 'done' || parent.status === 'cancelled') continue
        const active = kids.filter((kid) => kid.status !== 'cancelled')
        if (!active.length || !active.every((kid) => kid.status === 'done')) continue
        const versions = [...new Set(active.map((kid) => kid.doneVersion).filter(Boolean))]
        const evidences = active.map((kid) => kid.doneEvidence).filter(Boolean)
        changes.push({
          id: parentId,
          title: parent.title,
          from: parent.status,
          to: 'done',
          children: active.length,
          archivedChildren: kids.filter((kid) => Boolean(kid.archivedAt)).length,
          version: versions.join(','),
          evidence: evidences.length
            ? `由 ${active.length} 个子任务汇总：${evidences.join('；')}`
            : `由 ${active.length} 个子任务汇总`,
        })
      }
      const summary = {
        ok: true,
        board,
        changes,
        count: changes.length,
        dryRun,
      }
      if (dryRun || !changes.length) {
        return finish({
          ...summary,
          message: `${dryRun ? '预览' : '检查'}完成：${changes.length} 个父任务需要收口${dryRun ? '（未写盘）' : ''}`,
        })
      }
      const mutated = await doMutate('sync_parents', by, (current) => {
        for (const change of changes) {
          const parent = current.tasks.find((candidate) => candidate.id === change.id)
          if (!parent) continue
          const at = model.nowIso()
          parent.status = 'done'
          parent.statusChangedAt = at
          parent.updatedAt = at
          parent.doneAt = at
          parent.doneBy = person
          parent.doneVersion = change.version || null
          parent.doneEvidence = change.evidence
          parent.holder = null
          parent.claimedAt = null
          model.finalizeCompletedTask(parent, {
            by: person,
            evidence: change.evidence,
            fallback: `全部子任务已完成（共 ${change.children} 项）；交付结果与验收记录见各子任务 doneEvidence。`,
          })
        }
        return { changedTasks: changes.map((change) => change.id) }
      })
      return finish({
        ...summary,
        board: mutated.board,
        message: `已收口 ${changes.length} 个父任务：${changes.map((change) => change.id).join('、')}`,
        warning: mutated.warning,
      })
    }
    case 'update': {
      const id = String(payload.id || '')
      rejectStagePayload(payload, 'update 不再接受 stageCode；请改用 milestoneCode（CLI：--milestone <里程碑编码>）')
      const org = await orgStore.read()
      if (payload.milestoneCode !== undefined) requireMilestone(org, payload.milestoneCode)
      const tags = await resolveTags(tagStore, payload.tags, by, config)
      let changed = false
      let statusChanged = false
      let versionInfo = { version: null, source: null, commit: null }
      // T-0320: --milestone feedback names the transition (old → new), not just
      // 「已更新」.
      let milestoneTransition = null
      let evidenceCleanupWarnings = []
      // T-0319: status transitions that carry their own contract go through the
      // dedicated commands — `update --status` must not bypass the readiness
      // check (doing → start), the block reason (blocked → block --reason) or
      // the delivery gates (done → done --evidence/...). open/cancelled carry
      // no extra contract and stay available here.
      const requestedStatus = String(payload.status || '')
      if (['doing', 'done', 'blocked'].includes(requestedStatus)) {
        const guide = {
          doing: 'ptask task start <id>（含就绪/依赖/前置检查）',
          done: 'ptask task complete <id> --evidence "..."（含证据/版本/合并门禁）',
          blocked: 'ptask task block <id> --reason "..."（原因必填）',
        }[requestedStatus]
        model.fail('INVALID', `update --status ${requestedStatus} 会绕过专用状态动作的校验；请改用 ${guide}`)
      }
      const mutated = await doMutate('update', by, async (board) => {
        const target = board.tasks.find((candidate) => candidate.id === id)
        if (payload.milestoneCode !== undefined && target) {
          const nextMilestone = String(payload.milestoneCode || '').trim() || model.DEFAULT_MILESTONE
          if (target.milestoneCode !== nextMilestone) milestoneTransition = { from: target.milestoneCode, to: nextMilestone }
        }
        changed = model.updateTask(board, id, { ...payload, tags: tags.codes })
        const current = board.tasks.find((candidate) => candidate.id === id)
        const wasDone = !!(current && current.status === 'done')
        if (payload.status !== undefined && payload.status !== null && payload.status !== '') {
          const target = String(payload.status)
          if (target === 'done' && current && !wasDone) {
            versionInfo = await resolveVersion(payload.version)
          }
          statusChanged = model.setStatusTask(board, id, target, person, payload.force === true, {
            version: versionInfo.version,
            versionSource: versionInfo.source,
            evidence: payload.evidence,
            session,
          })
        }
        // T-0326: --version/--evidence on an already-done task refresh the
        // delivery snapshot without requiring a (no-op) --status done. Before,
        // this only ran inside the status branch, so `update --evidence` alone
        // was silently ignored.
        if (!statusChanged && wasDone && current) {
          if (payload.version !== undefined) {
            const version = String(payload.version).trim()
            if (version !== (current.doneVersion || '')) {
              current.doneVersion = version || null
              current.updatedAt = model.nowIso()
              changed = true
            }
          }
          if (payload.evidence !== undefined) {
            const evidence = String(payload.evidence).trim()
            const oldEvidence = current.doneEvidence || ''
            if (evidence !== oldEvidence) {
              current.doneEvidence = evidence || null
              current.updatedAt = model.nowIso()
              changed = true
              // T-0523: refreshing evidence must not leave an old automatic
              // "完成于 …" echo or a duplicate of the evidence in progress.
              const progress = String(current.context?.progress || '').trim()
              if (
                progress &&
                (model.progressEchoesEvidence(progress, oldEvidence) ||
                  model.progressEchoesEvidence(progress, evidence) ||
                  model.progressIsStaleOnCompletion(progress))
              ) {
                current.context.progress = null
                current.updatedAt = model.nowIso()
                evidenceCleanupWarnings = [`已清除 progress 中过期的自动回声/旧进度，避免与 doneEvidence 重复；最终摘要请用 ptask task note ${id} --kind progress "..." 写入`]
              }
            }
          }
        }
        // update --goal: context.goal is part of the task's editable surface
        // (empty string clears it), alongside note goal <id>.
        if (payload.goal !== undefined) {
          const task = board.tasks.find((candidate) => candidate.id === id)
          if (task) {
            const goal = String(payload.goal).trim() || null
            if (goal !== (task.context.goal || null)) {
              task.context.goal = goal
              task.updatedAt = model.nowIso()
              changed = true
            }
          }
        }
        return { changedTasks: changed || statusChanged ? [id] : [] }
      })
      const task = mutated.board.tasks.find((candidate) => candidate.id === id)
      const evidenceWarnings = payload.evidence !== undefined ? [evidenceLengthWarning(payload.evidence)].filter(Boolean) : []
      const advisoryWarnings = [...evidenceCleanupWarnings, ...evidenceWarnings]
      const updateWarning = [mutated.warning, ...advisoryWarnings].filter(Boolean).join('；')
      return finish({
        ok: true,
        board: mutated.board,
        task,
        version: versionInfo.version,
        warnings: [...tags.warnings, ...advisoryWarnings],
        message:
          (changed || statusChanged ? `已更新 ${id}` : `${id} 没有变化`) +
          (versionInfo.version ? `（版本 ${versionInfo.version}）` : '') +
          (milestoneTransition
            ? `（里程碑 ${milestoneTransition.from} ${org.milestones.find((entry) => entry.code === milestoneTransition.from)?.name || ''} → ${milestoneTransition.to} ${org.milestones.find((entry) => entry.code === milestoneTransition.to)?.name || ''}）`
            : '') +
          (tags.warnings.length ? `\n⚠ ${tags.warnings.join('\n⚠ ')}` : ''),
        warning: updateWarning || undefined,
      })
    }
    case 'claim': {
      const id = String(payload.id || '')
      const holder = holderOf(payload, person, canonicalize)
      await assertPersonAllowed(root, config, holder, context.cwd)
      const activation = await autoActivateVersionForTask(store, orgStore, id, by)
      let changed = false
      const mutated = await doMutate('claim', by, (board) => {
        changed = model.claimTask(board, id, holder, payload.force === true, session)
        return { changedTasks: changed ? [id] : [] }
      })
      return finish({
        ok: true,
        board: mutated.board,
        message: (changed ? `已认领 ${id}（${holder}）` : `${id} 已在你名下`) + (activation ? `；${activation.text}` : ''),
        ...(activation ? { versionActivation: activation } : {}),
        warning: mutated.warning,
      })
    }
    case 'claim_batch': {
      const limit = Number(payload.limit) || config.batch.claimLimit
      const holder = holderOf(payload, person, canonicalize)
      await assertPersonAllowed(root, config, holder, context.cwd)
      let outcome
      const mutated = await doMutate('claim_batch', by, (board) => {
        outcome = model.claimBatch(board, holder, tag, limit, payload.force === true, session)
        return { changedTasks: outcome.claimed }
      })
      const skipped = outcome.skipped.length ? `；跳过 ${outcome.skipped.map((item) => item.id).join('、')}` : ''
      return finish({
        ok: true,
        board: mutated.board,
        claimed: outcome.claimed,
        skipped: outcome.skipped,
        available: outcome.available,
        message: outcome.claimed.length ? `已认领 ${outcome.claimed.join('、')}${skipped}` : `没有可认领的任务${skipped}`,
        warning: mutated.warning,
      })
    }
    case 'release': {
      const id = String(payload.id || '')
      const note = payload.note !== undefined ? String(payload.note) : ''
      let handoff = null
      const beforeRelease = await store.read()
      const prior = beforeRelease.tasks.find((candidate) => candidate.id === id)
      const holderFix = prior?.status === 'open' && Boolean(prior.holder)
      // T-0320: releasing something that is not held is a no-op, not a second
      // release. The old path still wrote 「中断于…」 progress (nesting the
      // previous 中断于…), a duplicate open loop and a duplicate history row —
      // even though model.releaseTask refused to change the claim. Keep the
      // write path equally quiet. (The pre-read race window is tiny, and a
      // concurrent claim would make this release invalid anyway.)
      if (prior && prior.status === 'open' && !prior.holder) {
        return finish({
          ok: true,
          board: beforeRelease,
          noop: true,
          handoff: { id, title: prior.title, progress: prior.context?.progress || '', openLoops: prior.context?.openLoops || [], note: null, nextStep: `task start ${id}` },
          message: `${id} 当前未被占用（open 且无持有者），无需释放；未写库。需要开工直接 ptask task start ${id}`,
        })
      }
      const mutated = await doMutate(holderFix ? 'holder_fix' : 'release', by, (board) => {
        const task = model.findTask(board, id)
        if (payload.force !== true && task.holderSession && session && task.holderSession !== session && samePerson(task.holder, person)) {
          const heldEvidence = holderEvidence(task)
          model.fail(
            'SESSION_HELD',
            `${id} 由另一会话（${task.holder} · ${shortSession(task.holderSession)}）持有。对方活动：${formatEvidence(heldEvidence)}。如对方已结束：ptask task start ${id} --takeover 接管；仅放回待办池：release --force。`,
            { heldBy: task.holder, heldBySession: task.holderSession, evidence: heldEvidence, next: `ptask task start ${id} --takeover` },
          )
        }
        model.releaseTask(board, id, person, payload.force === true, session)
        // T-0380: release returns the task to the pool; the boss-decision card
        // belongs to the blocked state and is cleared with it.
        if (task.context) task.context.decisionRequest = null
        if (!holderFix) {
          task.context.progress = interruptedProgress(task)
          if (note) addOpenLoop(task, note, by, config.context?.maxOpenLoops || 20)
          handoff = buildHandoff(task, note)
        } else {
          handoff = { id, title: task.title, progress: '', openLoops: [], note, nextStep: 'task start' }
        }
        return { changedTasks: [id] }
      })
      return finish({
        ok: true,
        board: mutated.board,
        handoff,
        holderFix,
        message: `${holderFix ? '已清除占用' : '已释放'} ${id}${handoff.progress ? `（${handoff.progress}）` : ''}`,
        warning: mutated.warning,
      })
    }
    case 'handoff': {
      // T-0325: one-shot hand-off — release with the same guards as release,
      // then persist a structured handoff (done/next/waiting-on) that the
      // next holder's start brief shows verbatim. Real boards stitched
      // release→start→note by hand and the note often went missing.
      const id = String(payload.id || '')
      const note = String(payload.note || '').trim()
      if (!note) model.fail('INVALID', 'handoff 需要 --note "交接内容"（已做什么/关键事实）')
      const next = payload.next === undefined || payload.next === null || String(payload.next).trim() === '' ? null : String(payload.next).trim()
      const waitingOn = payload.waitingOn === undefined || payload.waitingOn === null || String(payload.waitingOn).trim() === '' ? null : String(payload.waitingOn).trim()
      await assertPersonAllowed(root, config, person, context.cwd)
      const mutated = await doMutate('handoff', by, (board) => {
        const task = model.findTask(board, id)
        if (task.status === 'done' || task.status === 'cancelled') model.fail('CONFLICT', `${id} 已结束，不能交接`)
        if (payload.force !== true && task.holderSession && session && task.holderSession !== session && samePerson(task.holder, person)) {
          const heldEvidence = holderEvidence(task)
          model.fail(
            'SESSION_HELD',
            `${id} 由另一会话（${task.holder} · ${shortSession(task.holderSession)}）持有。对方活动：${formatEvidence(heldEvidence)}。如对方已结束：ptask task start ${id} --takeover 接管；确需在此交接：handoff --force。`,
            { heldBy: task.holder, heldBySession: task.holderSession, evidence: heldEvidence, next: `ptask status --sessions` },
          )
        }
        // releaseTask is a no-op when nothing is held; the handoff record is
        // still written (useful even for an unheld open task).
        const wasHeld = Boolean(task.holder)
        model.releaseTask(board, id, person, payload.force === true, session)
        const stamp = new Date().toLocaleString('zh-CN', { hour12: false })
        const previous = task.context.progress ? `；原进度：${task.context.progress}` : ''
        task.context.handoff = { note, next, waitingOn, by: person, at: model.nowIso() }
        task.context.progress = `中断于 ${stamp}：${note}${previous}`
        return { changedTasks: [id], wasHeld }
      })
      const task = mutated.board.tasks.find((candidate) => candidate.id === id)
      return finish({
        ok: true,
        board: mutated.board,
        handoff: {
          id,
          title: task.title,
          note,
          next,
          waitingOn,
          openLoops: task.context.openLoops || [],
          by: person,
          at: task.context.handoff.at,
          nextStep: next || `从「${note}」继续`,
        },
        message: `已交接 ${id}${mutated.result.wasHeld ? '' : '（本就未占用，仅记录交接）'}`,
        warning: mutated.warning,
      })
    }
    case 'release_batch': {
      let released
      const mutated = await doMutate('release_batch', by, (board) => {
        released = model.releaseBatch(board, person, tag, session)
        return { changedTasks: released }
      })
      return finish({
        ok: true,
        board: mutated.board,
        released,
        message: released.length ? `已释放 ${released.join('、')}` : '没有由你持有的任务',
        warning: mutated.warning,
      })
    }
    case 'start': {
      const id = String(payload.id || '')
      const holder = holderOf(payload, person, canonicalize)
      await assertPersonAllowed(root, config, holder, context.cwd)
      const before = await getState(root, config, { cwd: context.cwd })
      const beforeTask = before.board.tasks.find((candidate) => candidate.id === id)
      if (!beforeTask) model.fail('NOT_FOUND', taskNotFoundMessage(root, id))
      // Same person, different live session: the recorded holder session is
      // working on it. Refuse the silent takeover by default; --force is the
      // explicit hand-off. Legacy tasks (holderSession null) keep person-level
      // semantics until a real claim transition starts tracking the session.
      const crossSession = Boolean(
        beforeTask.status !== 'open' &&
          beforeTask.holderSession && session && beforeTask.holderSession !== session && samePerson(beforeTask.holder, holder),
      )
      if (beforeTask.status === 'doing' && samePerson(beforeTask.holder, holder) && !crossSession) {
        const activation = await autoActivateVersionForTask(store, orgStore, id, by)
        const state = { board: before.board, archive: { tasks: before.archived }, org: { versions: before.versions, milestones: before.milestones }, tags: { tags: before.tags } }
        return finish({
          ok: true,
          board: before.board,
          task: beforeTask,
          brief: buildStartBrief(state, beforeTask),
          message: `已在执行 ${id}${activation ? `；${activation.text}` : ''}`,
          ...(activation ? { versionActivation: activation } : {}),
        })
      }
      // Guided refusal, not a dead end: name the holding session, show its
      // presence evidence, and point at the verify-then-takeover path. The
      // claim itself never happens here — `takeover` is the explicit step.
      if (crossSession) {
        const evidence = holderEvidence(beforeTask)
        model.fail(
          'SESSION_HELD',
          `${id} 正由另一会话（${beforeTask.holder} · ${shortSession(beforeTask.holderSession)}）持有。对方活动：${formatEvidence(evidence)}。` +
            `如对方仍在运行（含长时间后台任务），请不要接管，等其释放或完成；` +
            `用 ptask status --sessions 查看对方活动，确认已结束后执行 ptask task start ${id} --takeover 接管（无需 --force）。`,
          {
            heldBy: beforeTask.holder,
            heldBySession: beforeTask.holderSession,
            heldBySessionShort: shortSession(beforeTask.holderSession),
            evidence,
            next: `ptask status --sessions`,
          },
        )
      }
      // A task can be pre-assigned to its creator (CLI create passes holder),
      // and `isReady` means "unassigned open leaf". Starting a task that is
      // already yours is allowed as long as nothing else blocks it.
      // org v2: readiness follows the milestone the task hangs on directly.
      const milestoneOfTask = before.milestones.find((entry) => entry.code === beforeTask.milestoneCode) || null
      const assignedOnly =
        (!beforeTask.holder || samePerson(beforeTask.holder, holder)) &&
        beforeTask.status === 'open' &&
        !before.board.tasks.some((candidate) => candidate.parentId === id) &&
        beforeTask.effectiveStatus === 'open' &&
        milestoneOfTask?.status !== 'archived'
      if (!beforeTask.isReady && !assignedOnly && !crossSession) {
        const reasons = [
          ...(beforeTask.blockers || []).map((entry) => `依赖 ${entry.id} 未完成`),
          ...beforeTask.preconditions.filter((pre) => pre.required !== false && !pre.satisfied).map((pre) => `前置 ${pre.id} 未满足`),
        ]
        const hardBlockers = (beforeTask.blockers || []).map((entry) => entry.id)
        const remedy = hardBlockers.length
          ? `；如确需契约先行，由负责人确认后：ptask task dependency update ${id} --blocked-by ${hardBlockers[0]} --dep-type soft`
          : ''
        model.fail('NOT_READY', `${id} 尚未就绪${reasons.length ? `：${reasons.join('；')}` : ''}${remedy}`)
      }
      const activation = await autoActivateVersionForTask(store, orgStore, id, by)
      const mutated = await doMutate('start', by, (board) => {
        model.claimTask(board, id, holder, false, session)
        return { changedTasks: [id] }
      })
      const after = await getState(root, config, { cwd: context.cwd })
      const task = after.board.tasks.find((candidate) => candidate.id === id)
      const state = { board: after.board, archive: { tasks: after.archived }, org: { versions: after.versions, milestones: after.milestones }, tags: { tags: after.tags } }
      return finish({
        ok: true,
        board: mutated.board,
        task,
        brief: buildStartBrief(state, task),
        message: `已开始 ${id}${activation ? `；${activation.text}` : ''}`,
        ...(activation ? { versionActivation: activation } : {}),
        warning: mutated.warning,
      })
    }
    case 'takeover': {
      // Explicit cross-session hand-off: the agent has verified (via
      // `ptask status --sessions` and its own context) that the holding session
      // is gone, and claims the task for this session without a force flag.
      const id = String(payload.id || '')
      const holder = holderOf(payload, person, canonicalize)
      await assertPersonAllowed(root, config, holder, context.cwd)
      const before = await getState(root, config, { cwd: context.cwd })
      const beforeTask = before.board.tasks.find((candidate) => candidate.id === id)
      if (!beforeTask) model.fail('NOT_FOUND', taskNotFoundMessage(root, id))
      if (beforeTask.status === 'done' || beforeTask.status === 'cancelled') model.fail('CONFLICT', `${id} 已结束，不能接管`)
      // Person-level ownership stays a hard boundary: takeover is a session
      // hand-off within one person, never a transfer between people.
      if (beforeTask.holder && !samePerson(beforeTask.holder, holder)) {
        model.fail('CONFLICT', `${id} 由 ${beforeTask.holder}（不同负责人）持有，不能接管；请对方释放或直接处理`)
      }
      // An open task has not been started yet: ownership from creation is only
      // a default assignment and its creator-session must not be treated as a
      // live occupant (otherwise every new session needs --force just to start
      // an open task created by another session).
      const occupantSession = beforeTask.status === 'open' ? null : beforeTask.holderSession
      const crossSession = Boolean(occupantSession && session && occupantSession !== session)
      let occupantEvidence = null
      if (crossSession) {
        const freshMs = freshTakeoverMs(process.env)
        const presence = evaluatePresence({ sessionId: occupantSession, task: beforeTask, windowMs: freshMs, env: process.env })
        occupantEvidence = presence.evidence
        // Anti-clash guard: a session seen active moments ago is almost
        // certainly still running — refuse so two live sessions cannot grab
        // the same task in a ping-pong. --force stays the deliberate override.
        if (payload.force !== true) {
          if (presence.active) {
            model.fail(
              'SESSION_HELD',
              `占用方会话 ${shortSession(occupantSession)}（${beforeTask.holder}）活动新鲜：${formatEvidence(occupantEvidence)}（阈值 ${Math.round(freshMs / 60000)} 分钟），几乎可以肯定仍在运行；不要接管，以免两个会话抢同一任务。如确要接管加 --force（会记入历史）。`,
              {
                heldBy: beforeTask.holder,
                heldBySession: occupantSession,
                evidence: occupantEvidence,
                freshMs,
                next: `ptask status --sessions`,
              },
            )
          }
        }
      }
      // Readiness mirrors `start`: a doing task held by the same person is
      // taken over directly; everything else must satisfy the normal ready
      // rules — takeover never bypasses dependencies or preconditions.
      const doingHeld = beforeTask.status === 'doing' && samePerson(beforeTask.holder, holder)
      if (!doingHeld) {
        // org v2: readiness follows the milestone the task hangs on directly.
        const milestoneOfTask = before.milestones.find((entry) => entry.code === beforeTask.milestoneCode) || null
        const assignedOnly =
          (!beforeTask.holder || samePerson(beforeTask.holder, holder)) &&
          beforeTask.status === 'open' &&
          !before.board.tasks.some((candidate) => candidate.parentId === id) &&
          beforeTask.effectiveStatus === 'open' &&
          milestoneOfTask?.status !== 'archived'
        if (!beforeTask.isReady && !assignedOnly) {
          const reasons = [
            ...(beforeTask.blockers || []).map((entry) => `依赖 ${entry.id} 未完成`),
            ...beforeTask.preconditions.filter((pre) => pre.required !== false && !pre.satisfied).map((pre) => `前置 ${pre.id} 未满足`),
          ]
          const hardBlockers = (beforeTask.blockers || []).map((entry) => entry.id)
          const remedy = hardBlockers.length
            ? `；如确需契约先行，由负责人确认后：ptask task dependency update ${id} --blocked-by ${hardBlockers[0]} --dep-type soft`
            : ''
          model.fail('NOT_READY', `${id} 尚未就绪${reasons.length ? `：${reasons.join('；')}` : ''}${remedy}`)
        }
      }
      const takeoverNote = crossSession
        ? `[接管] 会话 ${shortSession(session)} 从会话 ${shortSession(occupantSession)} 接管（对方最后活动：${formatEvidence(occupantEvidence)}）。继续前请确认对方确已结束。`
        : null
      const activation = await autoActivateVersionForTask(store, orgStore, id, by)
      const mutated = await doMutate(
        'takeover',
        by,
        (board) => {
          const task = board.tasks.find((entry) => entry.id === id)
          const changed = model.claimTask(board, id, holder, true, session)
          // Legacy doing task without a recorded session: claimTask is
          // idempotent there — just start tracking this session.
          if (!changed && task) task.holderSession = session
          if (takeoverNote && task) setProgress(task, takeoverNote, true)
          return { changedTasks: [id] }
        },
        crossSession ? { takeover: { from: occupantSession, evidence: occupantEvidence } } : {},
      )
      const after = await getState(root, config, { cwd: context.cwd })
      const task = after.board.tasks.find((entry) => entry.id === id)
      const state = { board: after.board, archive: { tasks: after.archived }, org: { versions: after.versions, milestones: after.milestones }, tags: { tags: after.tags } }
      return finish({
        ok: true,
        board: mutated.board,
        task,
        brief: buildStartBrief(state, task),
        message: (crossSession
          ? `已接管 ${id}（原会话 ${shortSession(occupantSession)} · 最后活动 ${formatEvidence(occupantEvidence)}；接管证据已记入历史）`
          : `已认领 ${id}`) + (activation ? `；${activation.text}` : ''),
        ...(activation ? { versionActivation: activation } : {}),
        warning: mutated.warning,
      })
    }
    case 'done': {
      const id = String(payload.id || '')
      await assertPersonAllowed(root, config, person, context.cwd)
      let versionInfo = { version: null, source: null, commit: null }
      let unlocked = []
      let evidence = payload.evidence ? String(payload.evidence) : ''
      let completionInfo = null
      const archive = await store.readArchive()
      const org = await orgStore.read()
      const backfill = payload.backfill === true
      if (backfill && !String(payload.version || '').trim()) {
        model.fail('INVALID', 'done --backfill 需要显式 --version <版本>（补登记不猜 git hash）')
      }
      const mutated = await doMutate(backfill ? 'backfill' : 'done', by, async (board) => {
        const current = board.tasks.find((candidate) => candidate.id === id)
        if (!current) model.fail('NOT_FOUND', taskNotFoundMessage(root, id))
        // Demand-pool boundary: once the project uses versions, an unfinished
        // demand must be claimed into a version milestone before completion;
        // the demand pool never keeps completed tasks.
        if (current.milestoneCode === model.DEFAULT_MILESTONE && org.versions.length > 0) {
          model.fail(
            'INVALID',
            `${id} 在需求池（default）：需求池只收存未完成或搁置需求，不能直接完成；请先 ptask task update ${id} --milestone <版本里程碑 M-xxxx> 认领到版本后再完成`,
          )
        }
        // Guided refusal before the transition: another live session holds it.
        if (!backfill && payload.force !== true && current.holderSession && session && current.holderSession !== session && samePerson(current.holder, person)) {
          const heldEvidence = holderEvidence(current)
          model.fail(
            'SESSION_HELD',
            `${id} 由另一会话（${current.holder} · ${shortSession(current.holderSession)}）持有。对方活动：${formatEvidence(heldEvidence)}。先 ptask task start ${id} --takeover 接管后再完成（或 --force）。`,
            { heldBy: current.holder, heldBySession: current.holderSession, evidence: heldEvidence, next: `ptask task start ${id} --takeover` },
          )
        }
        // Release/deploy deliveries must name an explicit release tag: an auto
        // (or hash-shaped manual) git hash cannot identify what shipped, and a
        // stale worktree hash once got recorded as the delivery version. The
        // title heuristic refusal message explains the rule so a
        // misclassified task can still proceed with an explicit non-hash version.
        const explicitVersion = String(payload.version || '').trim()
        if (isReleaseTaskTitle(current.title)) {
          if (!explicitVersion) {
            model.fail('INVALID', `${id} 是发布/部署任务（标题含「发布/部署/release/deploy」）：必须显式 --version <release tag>（如 v1.2.3），不接受自动 git hash`)
          } else if (looksLikeGitHash(explicitVersion) && !looksLikeReleaseTag(explicitVersion)) {
            model.fail('INVALID', `${id} 是发布/部署任务：--version "${explicitVersion}" 形如 git hash，请改用显式 release tag（如 v1.2.3）`)
          }
        }
        if (current.status === 'doing' || backfill) versionInfo = await resolveVersion(payload.version)
        if (!evidence) {
          evidence = await autoEvidence(context.cwd || root, id).catch(() => '')
        }
        // Completion without any evidence is a refused default, not a silent
        // null — doneEvidence=null once hid undelivered work. Explicit
        // --evidence wins; --allow-empty-evidence is the deliberate override.
        if (!evidence && payload.allowEmptyEvidence !== true) {
          model.fail(
            'INVALID',
            `${id} 无交付证据：请显式 --evidence "..."（测试命令与结果、验证结论）；确无证据可写时加 --allow-empty-evidence 显式放行`,
          )
        }
        // T-0523/T-0524: completion no longer copies evidence into progress.
        // progress stays a caller-written final summary (doneEvidence is the
        // sole proof source); model.completeTask clears legacy echoes/stale
        // progress, closes open loops into the final body and rewrites notes.
        completionInfo = model.completeTask(board, id, person, {
          version: versionInfo.version,
          versionSource: versionInfo.source,
          evidence: evidence || undefined,
          force: payload.force === true,
          backfill,
          session,
        })
        model.deriveParents(board)
        unlocked = unlockedBy(board, id, archive.tasks)
        return { changedTasks: [id] }
      })
      const doneTask = mutated.board.tasks.find((candidate) => candidate.id === id)
      const milestone = doneTask ? milestoneProgress(org, mutated.board, archive.tasks, doneTask) : null
      // T-0519: task completion never nudges milestone documents. docHint is
      // reserved for milestone acceptance (milestone update --status done) and
      // version release coverage; a done task only reports its own delivery.
      const advisoryWarnings = []
      if (completionInfo?.progressWasEcho) {
        advisoryWarnings.push(`已清除 progress 中与 doneEvidence 重复的旧自动回显（doneEvidence 是唯一证据源）；如需最终摘要请用 ptask task note ${id} --kind progress "..." 写入`)
      } else if (completionInfo?.progressWasStale) {
        advisoryWarnings.push(`已清除 progress 中上一轮的旧进度（中断于/接管记录）；完成后的最终结果已写入任务正文`)
      }
      const evidenceWarning = evidenceLengthWarning(evidence)
      if (evidenceWarning) advisoryWarnings.push(evidenceWarning)
      const doneWarning = [mutated.warning, ...advisoryWarnings].filter(Boolean).join('；')
      if (unlocked.length && config.history?.enabled !== false) {
        await store.appendHistory({
          at: model.nowIso(),
          revision: mutated.board.revision,
          action: 'dependency_resolved',
          by,
          session,
          taskIds: unlocked,
          transitions: [],
          resolved: unlocked.map((taskId) => ({ taskId, dependsOn: id })),
        }).catch(() => {})
      }
      return finish({
        ok: true,
        board: mutated.board,
        version: versionInfo.version,
        versionSource: versionInfo.source,
        versionWarning: versionInfo.source === 'git'
          ? `版本 ${versionInfo.version} 来自自动 git hash，非显式指定；若这是发布/交付节点，请改用显式 release 版本（如 v1.2.3）`
          : null,
        evidence: evidence || null,
        unlocked,
        milestone,
        ...(advisoryWarnings.length ? { warnings: advisoryWarnings } : {}),
        message: `已完成 ${id}${versionInfo.version ? `（版本 ${versionInfo.version}）` : ''}${unlocked.length ? `；解锁 ${unlocked.join('、')}` : ''}`,
        warning: doneWarning || undefined,
      })
    }
    case 'block': {
      const id = String(payload.id || '')
      const reason = payload.reason !== undefined ? String(payload.reason) : ''
      // T-0327: optional structured block metadata (waiting-on/owner/review-on).
      // reason stays the free-text authority; the structure only helps
      // grouping and review at closeout. Legacy blocked tasks stay valid.
      const waitingOn = payload.waitingOn === undefined || payload.waitingOn === null || String(payload.waitingOn).trim() === '' ? null : String(payload.waitingOn).trim()
      if (waitingOn && !model.BLOCK_WAITING_ONS.includes(waitingOn)) {
        model.fail('INVALID', `--waiting-on 非法：${waitingOn}（支持 ${model.BLOCK_WAITING_ONS.join('/')}）`)
      }
      const owner = payload.owner === undefined || payload.owner === null || String(payload.owner).trim() === '' ? null : String(payload.owner).trim()
      const reviewOn = payload.reviewOn === undefined || payload.reviewOn === null || String(payload.reviewOn).trim() === '' ? null : String(payload.reviewOn).trim()
      if (reviewOn && !/^\d{4}-\d{2}-\d{2}$/.test(reviewOn)) model.fail('INVALID', `--review-on 需要 YYYY-MM-DD 日期（当前：${reviewOn}）`)
      // T-0542: scheduled-wait subtype — a date-driven block (the task fires on a
      // date, not on a decision). closeout groups these separately and does not
      // demand the ask-through obligation that decision blocks carry.
      const scheduledFor = payload.scheduledFor === undefined || payload.scheduledFor === null || String(payload.scheduledFor).trim() === '' ? null : String(payload.scheduledFor).trim()
      if (scheduledFor && !/^\d{4}-\d{2}-\d{2}$/.test(scheduledFor)) model.fail('INVALID', `--scheduled-for 需要 YYYY-MM-DD 日期（当前：${scheduledFor}）`)
      // T-0380 (R19): optional structured decision request (--decision JSON).
      // The progress page renders task-dedicated reply options from it. Strict
      // validation, same-transaction semantics: a malformed decision rejects
      // the whole block, so no half-written card ever reaches the boss view.
      let decisionRequest = null
      if (payload.decision !== undefined && payload.decision !== null && String(payload.decision).trim() !== '') {
        const validated = model.validateDecisionRequest(payload.decision)
        if (!validated.ok) model.fail('INVALID', validated.message)
        decisionRequest = validated.request
      }
      // T-0542: a scheduled wait carries its date, not a waiting-on target.
      const blockMeta = waitingOn || owner || reviewOn || scheduledFor
        ? { waitingOn: waitingOn || (scheduledFor ? null : 'other'), owner, reviewOn, scheduledFor, since: model.nowIso() }
        : null
      let reblocked = false
      const mutated = await doMutate('block', by, (board) => {
        const task = model.findTask(board, id)
        if (task.status === 'blocked') {
          // T-0542: idempotent re-block — update reason/metadata in place instead
          // of forcing an unblock→block dance (which briefly returned the task to
          // open and could be observed mid-window by other sessions/audits).
          // Compare against `person`, not `by`: holders are recorded as the human
          // identity, while `by` can be a session-scoped actor id (DSH sessions),
          // and blockTask's own guard uses person too.
          if (task.holder && !samePerson(task.holder, person)) model.fail('CONFLICT', `${task.id} 由 ${task.holder} 持有`)
          reblocked = true
        } else {
          model.blockTask(board, id, person)
        }
        if (blockMeta) {
          task.blockMeta = reblocked && task.blockMeta ? mergeBlockMeta(task.blockMeta, blockMeta) : blockMeta
        }
        if (decisionRequest) task.context.decisionRequest = decisionRequest
        if (reason) addOpenLoop(task, reason, by, config.context?.maxOpenLoops || 20)
        return { changedTasks: [id] }
      })
      const blocked = mutated.board.tasks.find((candidate) => candidate.id === id)
      // T-0391: boss-waiting blocks should carry structured options; advise
      // (never reject) when the 待你拍板 panel would otherwise fall back to
      // generic chips. Purely additive: JSON carries `warning`, CLI adds ⚠ line.
      const bossWaiting = waitingOn === 'boss' || /待老板拍板|待拍板/.test(reason)
      const hasStructuredCard = Boolean(decisionRequest) || /【决策点：/.test(reason)
      // T-0392: the decision card belongs at block time — hand the blocking side
      // ready-made problem-specific options so it can write the card in one
      // retry instead of leaving prose for a later page fallback.
      const suggestedDecision = (() => {
        if (!bossWaiting || hasStructuredCard) return null
        const options = deriveDecisionOptions(reason)
        if (!options.length) return null
        const firstLine = reason.split(/[;；\n]/)[0].trim()
        return { question: firstLine.slice(0, 60) || `如何处置 ${id}？`, options }
      })()
      return finish({
        ok: true,
        board: mutated.board,
        blockMeta: blocked?.blockMeta || null,
        decisionRequest: blocked?.context?.decisionRequest || null,
        message:
          `${reblocked ? '已更新阻塞' : '已标记阻塞'} ${id}${reason ? `：${reason}` : ''}` +
          (blocked?.blockMeta ? `（${[blocked.blockMeta.scheduledFor ? `定时 ${blocked.blockMeta.scheduledFor}` : null, blocked.blockMeta.waitingOn ? `等待：${blocked.blockMeta.waitingOn}` : null, blocked.blockMeta.owner || null, blocked.blockMeta.reviewOn ? `复核 ${blocked.blockMeta.reviewOn}` : null].filter(Boolean).join(' · ')}）` : '') +
          (blocked?.context?.decisionRequest ? '（决策卡已写入，进度页将渲染专属回复选项）' : ''),
        // T-0391 advisory — single `warning` key on purpose: a duplicate key in
        // this literal would silently shadow the advisory.
        warning:
          mutated.warning ||
          (bossWaiting && !hasStructuredCard
            ? '等待老板拍板但未写结构化决策卡：进度页只能渲染兜底选项；建议 --decision 传 {"question":…,"options":[…]}，或理由末尾附【决策点：…】【候选：…】【推荐：…】'
            : undefined),
        suggestedDecision,
      })
    }
    case 'unblock': {
      const id = String(payload.id || '')
      const mutated = await doMutate('unblock', by, (board) => {
        const task = model.findTask(board, id)
        model.unblockTask(board, id)
        // T-0380: the task is no longer awaiting a decision; a stale card on
        // a live task would mislead the boss view.
        if (task.context) task.context.decisionRequest = null
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: `已解除阻塞 ${id}`, warning: mutated.warning })
    }
    case 'reopen': {
      const id = String(payload.id || '')
      const mutated = await doMutate('reopen', by, (board) => {
        model.reopenTask(board, id)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: `已恢复 ${id}`, warning: mutated.warning })
    }
    case 'reclaim_stale': {
      // Lease-like recovery, not completion: a doing task that has gone quiet
      // longer than the configured window returns to open with no holder.
      let enabled = config.reclaim?.enabled !== false
      if (['0', 'false', 'off', 'no'].includes(String(process.env.PTASK_RECLAIM || '').trim().toLowerCase())) enabled = false
      if (payload.enabled !== undefined) enabled = payload.enabled === true
      if (!enabled) {
        return finish({ ok: true, reclaimed: [], candidates: [], checked: 0, disabled: true, message: '自动回收已关闭（reclaim.enabled=false）；未改动任何任务' })
      }
      let afterMs = (config.reclaim?.afterMinutes ?? 360) * 60_000
      const envAfter = Number(process.env.PTASK_RECLAIM_AFTER_MS)
      if (process.env.PTASK_RECLAIM_AFTER_MS !== undefined && process.env.PTASK_RECLAIM_AFTER_MS !== '' && Number.isFinite(envAfter) && envAfter >= 0) afterMs = envAfter
      if (payload.afterMs !== undefined) {
        const explicitAfter = Number(payload.afterMs)
        if (!Number.isFinite(explicitAfter) || explicitAfter < 0) model.fail('INVALID', '自动回收 afterMs 必须是非负毫秒数')
        afterMs = explicitAfter
      }
      const nowMs = Number.isFinite(Number(payload.nowMs)) ? Number(payload.nowMs) : Date.now()
      const state = await getState(root, config, { cwd: context.cwd || root })
      const log = await store.readHistoryLog().catch(() => [])
      const historyNewest = [...log].reverse()
      const doing = state.board.tasks.filter((task) => task.status === 'doing')
      const candidates = []
      const activeHolds = []
      for (const task of doing) {
        const updates = deliberateUpdatesFor(task, historyNewest)
        const deliberateAt = lastDeliberateActivityAt(task, updates)
        const updatedMs = Date.parse(task.updatedAt || task.statusChangedAt || '')
        const lastMs = Math.max(Number.isFinite(Date.parse(deliberateAt || '')) ? Date.parse(deliberateAt) : NaN, Number.isFinite(updatedMs) ? updatedMs : NaN)
        if (!Number.isFinite(lastMs)) continue
        const idleMs = nowMs - lastMs
        if (idleMs < afterMs) continue
        // Presence-aware lease: a silent doing task whose holding session is
        // still active (recent heartbeat or DSH session-log write) is not
        // abandoned. Skip reclaiming it; the lease is effectively renewed.
        // Legacy holds without a recorded session keep the time-only lease.
        if (task.holderSession) {
          const presence = evaluatePresence({ sessionId: task.holderSession, task, windowMs: afterMs, env: process.env, nowMs })
          const evidence = presence.evidence
          if (presence.active) {
            activeHolds.push({
              id: task.id,
              holder: task.holder || null,
              session: task.holderSession,
              freshestAgeMs: evidence.freshestAgeMs,
              source: evidence.freshest ? evidence.freshest.source : null,
            })
            continue
          }
        }
        candidates.push({
          id: task.id,
          title: task.title,
          holder: task.holder || null,
          lastActivityAt: new Date(lastMs).toISOString(),
          idleMs,
          afterMs,
          updatedAt: task.updatedAt || null,
          statusChangedAt: task.statusChangedAt || null,
        })
      }
      if (!candidates.length) {
        return finish({ ok: true, reclaimed: [], candidates: [], activeHolds, checked: doing.length, afterMs, message: `没有需要自动回收的任务（检查 ${doing.length} 个进行中，租期 ${Math.round(afterMs / 60000)} 分钟${activeHolds.length ? `；${activeHolds.length} 个持有会话仍活跃，予以保留` : ''}）` })
      }
      if (payload.dryRun === true) {
        return finish({
          ok: true,
          dryRun: true,
          reclaimed: [],
          candidates,
          activeHolds,
          checked: doing.length,
          afterMs,
          message: `自动回收预览：${candidates.length} 个任务将释放回未开始：${candidates.map((item) => `${item.id}（${item.holder || '未指派'}，静默 ${Math.round(item.idleMs / 60000)} 分钟）`).join('、')}${activeHolds.length ? `；${activeHolds.length} 个持有会话仍活跃，不回收` : ''}（未写入）`,
        })
      }
      const stamp = new Date(nowMs).toISOString()
      const snapshots = new Map(candidates.map((item) => [item.id, { holder: item.holder, updatedAt: item.updatedAt, statusChangedAt: item.statusChangedAt }]))
      const reclaimed = []
      const mutated = await doMutate('reclaim_stale', 'auto', (board) => {
        for (const candidate of candidates) {
          const task = board.tasks.find((entry) => entry.id === candidate.id)
          if (!task || task.status !== 'doing') continue
          const snapshot = snapshots.get(candidate.id)
          // If anything committed since the read, that is fresh activity: skip
          // this candidate instead of reclaiming a task someone just touched.
          if ((task.holder || null) !== snapshot.holder || (task.updatedAt || null) !== snapshot.updatedAt || (task.statusChangedAt || null) !== snapshot.statusChangedAt) continue
          const holder = task.holder || '未指派'
          model.releaseTask(board, candidate.id, 'auto', true)
          const idleMinutes = Math.max(1, Math.round(candidate.idleMs / 60_000))
          const note = `[自动回收] 原负责人 ${holder} 已超过 ${idleMinutes} 分钟没有写回实际进展，任务自动释放回待办；已有进展已保留，请核实后重新认领。`
          addOpenLoop(task, note, 'auto', config.context?.maxOpenLoops || 20)
          const loop = task.context.openLoops[task.context.openLoops.length - 1]
          if (loop) loop.at = stamp
          task.updatedAt = stamp
          task.statusChangedAt = stamp
          reclaimed.push({ id: candidate.id, title: candidate.title, previousHolder: candidate.holder, lastActivityAt: candidate.lastActivityAt, idleMs: candidate.idleMs })
        }
        return { changedTasks: reclaimed.map((item) => item.id) }
      })
      return finish({
        ok: true,
        reclaimed,
        candidates: [],
        activeHolds,
        checked: doing.length,
        afterMs,
        board: mutated.board,
        warning: mutated.warning,
        message: reclaimed.length
          ? `已自动回收 ${reclaimed.length} 个长期无写回的进行中任务并释放回待办：${reclaimed.map((item) => `${item.id}（原负责人 ${item.previousHolder || '未指派'}）`).join('、')}；未完成或归档任何任务`
          : '自动回收检查期间任务已有新写回，本次未回收任何任务',
      })
    }
    case 'archive': {
      const id = String(payload.id || '')
      const result = await store.archiveTask(id, person)
      return finish({
        ok: true,
        board: result.board,
        archived: result.archive.tasks,
        message: `已归档 ${id}`,
        warning: result.warning,
      })
    }
    case 'unarchive': {
      const id = String(payload.id || '')
      const result = await store.unarchiveTask(id, person)
      return finish({
        ok: true,
        board: result.board,
        archived: result.archive.tasks,
        message: `已取消归档 ${id}`,
        warning: result.warning,
      })
    }
    /**
     * Archive many done leaves in one transaction.
     * `ids` wins; otherwise milestoneCode selects inside that milestone and
     * versionCode expands to every milestone of the version (org v2 — the
     * stage selector is retired).
     * `doneOnly` defaults to true, so an org-scoped call only picks done leaves.
     */
    case 'archive_batch': {
      const explicitIds = Array.isArray(payload.ids) ? payload.ids.map((value) => String(value)) : []
      const milestoneCode = String(payload.milestoneCode || payload.milestone || '').trim()
      const versionCode = String(payload.versionCode || payload.version || '').trim()
      rejectStagePayload(payload, 'archive_batch 不再接受 stageCode/stage；请改用 milestoneCode 或 versionCode（CLI：--milestone / --version）')
      const doneOnly = payload.doneOnly !== false
      const board = await store.read()
      const archive = await store.readArchive()
      const org = await orgStore.read()
      let milestoneCodes = null
      if (versionCode) {
        if (!org.versions.some((entry) => entry.code === versionCode)) {
          model.fail('NOT_FOUND', `没有版本 ${versionCode}（ptask version list 查看）`)
        }
        milestoneCodes = new Set(org.milestones.filter((entry) => entry.versionCode === versionCode).map((entry) => entry.code))
      } else if (milestoneCode) {
        requireMilestone(org, milestoneCode)
        milestoneCodes = new Set([milestoneCode])
      }
      let ids = explicitIds
      if (!ids.length) {
        const parentIds = new Set(board.tasks.filter((task) => task.parentId).map((task) => task.parentId))
        ids = board.tasks
          .filter((task) => {
            if (parentIds.has(task.id)) return false
            if (doneOnly && task.status !== 'done') return false
            if (milestoneCodes && !milestoneCodes.has(task.milestoneCode)) return false
            return true
          })
          .map((task) => task.id)
      }
      if (!ids.length) {
        return finish({
          ok: true,
          board,
          archived: archive.tasks,
          moved: [],
          skipped: [],
          message: '没有可归档的任务',
        })
      }
      const result = await store.archiveTasks(ids, person)
      const skippedText = result.skipped.length
        ? `；跳过 ${result.skipped.length} 条：${result.skipped.map((entry) => `${entry.id}（${entry.reasonCode}）`).join('、')}`
        : ''
      return finish({
        ok: true,
        board: result.board,
        archived: result.archive.tasks,
        moved: result.moved,
        skipped: result.skipped,
        message: result.moved.length
          ? `已归档 ${result.moved.length} 条：${result.moved.join('、')}${skippedText}`
          : `没有归档任何任务${skippedText}`,
        warning: result.warning,
      })
    }
    case 'delete': {
      const id = String(payload.id || '')
      const current = await store.read()
      if (!current.tasks.some((task) => task.id === id)) {
        const result = await store.purgeArchived(id)
        return finish({ ok: true, archived: result.archive.tasks, message: `已从归档删除 ${id}`, warning: result.warning })
      }
      let affected = []
      const mutated = await doMutate(payload.purge === true ? 'purge' : 'delete', by, (board) => {
        model.findTask(board, id)
        const descendants = model.descendantsOf(board.tasks, id)
        model.deleteTask(board, id, { cascade: payload.cascade === true, purge: payload.purge === true })
        affected = [id, ...descendants.map((candidate) => candidate.id)]
        return { changedTasks: affected }
      })
      return finish({
        ok: true,
        board: mutated.board,
        message: payload.purge === true ? `已彻底删除 ${id}` : `已取消 ${id}`,
        warning: mutated.warning,
      })
    }
    case 'timeline_clear': {
      if (payload.confirm !== true) model.fail('INVALID', '清空日志是破坏性操作，需要 confirm=true')
      const cleared = await store.clearHistory()
      return finish({
        ok: true,
        cleared: cleared.cleared,
        message: `已清空 ${cleared.cleared} 条日志（待办与归档不受影响）`,
      })
    }
    case 'check': {
      const board = await store.read()
      const archive = await store.readArchive()
      const summary = model.counts(board)
      return finish({
        ok: true,
        board,
        archived: archive.tasks,
        message: [
          `校验通过：共 ${summary.total} 个任务（叶子 ${summary.leaves}），已归档 ${archive.tasks.length} 个`,
          `进行中 ${summary.doing} · 未开始 ${summary.open} · 阻塞 ${summary.blocked} · 已完成 ${summary.done} · 已取消 ${summary.cancelled}`,
          `归档：手动（ptask task update <id> --archived）`,
          `存储：${store.file}`,
          `归档：${store.archiveFile}`,
          `日志：${store.historyFile}`,
        ].join('\n'),
      })
    }
    case 'list':
      return finish({ ok: true, board: await store.read(), message: formatBoardText(await store.read()) })

    /* ---------------------------------------------------------- deps */

    case 'dep_add': {
      const id = String(payload.id || '')
      // T-0550: comma/repeated --blocked-by adds several edges in ONE transaction
      // (parity with create --blocked-by); an unknown id rolls the whole add back.
      const dependsOn = normalizeDependsOn(payload.dependsOn || payload.dependency)
      if (!dependsOn.length) model.fail('INVALID', 'dep add 需要 --blocked-by <任务ID[,任务ID...]>')
      const board = await store.read()
      const archive = await store.readArchive()
      const known = new Set([...board.tasks.map((task) => task.id), ...archive.tasks.map((task) => task.id)])
      for (const depId of dependsOn) {
        if (!known.has(depId)) model.fail('NOT_FOUND', `依赖的任务不存在：${depId}`)
      }
      const mutated = await doMutate('dep_add', by, (draft) => {
        for (const depId of dependsOn) addDependency(draft, id, depId, payload.type || 'hard', payload.note || '', known)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: `已添加依赖 ${id} → ${dependsOn.join('、')}`, warning: mutated.warning })
    }
    case 'dep_remove': {
      const id = String(payload.id || '')
      const dependsOn = normalizeDependsOn(payload.dependsOn || payload.dependency)
      if (!dependsOn.length) model.fail('INVALID', 'dep remove 需要 --blocked-by <任务ID[,任务ID...]>')
      const mutated = await doMutate('dep_remove', by, (board) => {
        for (const depId of dependsOn) removeDependency(board, id, depId)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: `已移除依赖 ${id} → ${dependsOn.join('、')}`, warning: mutated.warning })
    }
    case 'dep_update': {
      // T-0550: change an existing edge's type/note. add stays a loud CONFLICT
      // (pointing here) rather than a silent update, so callers choose explicitly.
      const id = String(payload.id || '')
      const dependsOn = String(payload.dependsOn || payload.dependency || '').trim()
      if (!dependsOn) model.fail('INVALID', 'dep update 需要 --blocked-by <任务ID>')
      const type = payload.type !== undefined && payload.type !== null && String(payload.type) !== '' ? String(payload.type) : undefined
      const note = payload.note !== undefined && payload.note !== null ? String(payload.note) : undefined
      if (type === undefined && note === undefined) model.fail('INVALID', 'dep update 需要 --type/--dep-type 或 --note 至少一项')
      let updatedDep = null
      const mutated = await doMutate('dep_update', by, (draft) => {
        updatedDep = (updateDependency(draft, id, dependsOn, { type, note }).dependsOn || []).find((candidate) => candidate.id === dependsOn)
        return { changedTasks: [id] }
      })
      return finish({
        ok: true,
        board: mutated.board,
        message: `已更新依赖 ${id} → ${dependsOn}（${updatedDep?.type || ''}${updatedDep?.note ? `，${updatedDep.note}` : ''}）`,
        warning: mutated.warning,
      })
    }

    /* ---------------------------------------------------------- context */

    case 'context_decision': {
      const id = String(payload.id || '')
      const mutated = await doMutate('context_decision', by, (board) => {
        const task = model.findTask(board, id)
        appendDecision(task, payload.text, by, config.context?.maxDecisions || 50)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: `已记录决策 ${id}`, warning: mutated.warning })
    }
    case 'context_progress': {
      const id = String(payload.id || '')
      let savedProgress = null
      const mutated = await doMutate('context_progress', by, (board) => {
        const outcome = setProgress(model.findTask(board, id), payload.text, payload.append === true)
        savedProgress = outcome.progress || null
        return { changedTasks: [id] }
      })
      // T-0523: progress is the final-result summary; over-long notes are
      // advisory only and never blocked. Full proof belongs in doneEvidence.
      const advisory = progressLengthWarning(savedProgress)
      return finish({
        ok: true,
        board: mutated.board,
        progress: savedProgress,
        message: `${payload.append ? '已追加进度' : '已更新进度'} ${id}${advisory ? `\n⚠ ${advisory}` : ''}`,
        warning: [mutated.warning, advisory].filter(Boolean).join('；') || undefined,
      })
    }
    case 'context_goal': {
      const id = String(payload.id || '')
      const mutated = await doMutate('context_goal', by, (board) => {
        const task = model.findTask(board, id)
        task.context.goal = payload.clear === true ? null : String(payload.text || '').trim() || null
        task.updatedAt = model.nowIso()
        return { changedTasks: [id] }
      })
      const goal = mutated.board.tasks.find((candidate) => candidate.id === id)?.context?.goal || null
      return finish({
        ok: true,
        board: mutated.board,
        goal,
        message: payload.clear === true ? `已清除目标 ${id}` : `已记录目标 ${id}`,
        warning: mutated.warning,
      })
    }
    case 'context_loop': {
      const id = String(payload.id || '')
      const mutated = await doMutate(payload.close ? 'context_loop_close' : 'context_loop', by, (board) => {
        const task = model.findTask(board, id)
        if (payload.close) closeOpenLoop(task, payload.close)
        else addOpenLoop(task, payload.text, by, config.context?.maxOpenLoops || 20)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: payload.close ? `已关闭未关闭事项 ${id}` : `已记录未关闭事项 ${id}`, warning: mutated.warning })
    }

    /* ---------------------------------------------------------- resources */

    case 'res_add': {
      const id = String(payload.id || '')
      let resource
      const mutated = await doMutate('res_add', by, (board) => {
        resource = addResource(model.findTask(board, id), payload, by)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, resource, message: `已添加资料 ${resource.id}`, warning: mutated.warning })
    }
    case 'res_approve': {
      const id = String(payload.id || '')
      const resourceId = String(payload.resourceId || '')
      let resource
      const mutated = await doMutate('res_approve', by, (board) => {
        resource = approveResource(model.findTask(board, id), resourceId, by, payload.note)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, resource, message: `已批准资料 ${resourceId}`, warning: mutated.warning })
    }
    case 'res_supersede': {
      const id = String(payload.id || '')
      const resourceId = String(payload.resourceId || '')
      const replacementId = String(payload.byResource || payload.replacement || '')
      let resource
      const mutated = await doMutate('res_supersede', by, (board) => {
        const task = model.findTask(board, id)
        resource = supersedeResource(task, resourceId, replacementId)
        addOpenLoop(task, `资料 ${resourceId} 已被 ${replacementId} 替换，请复核`, by, config.context?.maxOpenLoops || 20)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, resource, message: `已替换资料 ${resourceId} → ${replacementId}`, warning: mutated.warning })
    }
    case 'res_list': {
      const task = model.findTask(await store.read(), String(payload.id || ''))
      return finish({ ok: true, resources: listResources(task, payload.status) })
    }

    /* ---------------------------------------------------------- preconditions */

    case 'pre_add': {
      const id = String(payload.id || '')
      let pre
      const mutated = await doMutate('pre_add', by, (board) => {
        pre = addPrecondition(model.findTask(board, id), payload, by)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, precondition: pre, message: `已添加前置条件 ${pre.id}`, warning: mutated.warning })
    }
    case 'pre_remove': {
      const id = String(payload.id || '')
      const preId = String(payload.preId || '')
      const mutated = await doMutate('pre_remove', by, (board) => {
        removePrecondition(model.findTask(board, id), preId)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: `已移除前置条件 ${preId}`, warning: mutated.warning })
    }
    case 'pre_confirm': {
      const id = String(payload.id || '')
      const preId = String(payload.preId || '')
      let pre
      const mutated = await doMutate('pre_confirm', by, (board) => {
        pre = confirmPrecondition(model.findTask(board, id), preId, by, payload.note)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, precondition: pre, message: `已确认前置条件 ${preId}`, warning: mutated.warning })
    }

    /* ---------------------------------------------------------- causes */

    case 'cause_add': {
      const id = String(payload.id || '')
      let edge
      const mutated = await doMutate('cause_add', by, (board) => {
        edge = addCause(board, id, payload, by)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, edge, message: `已记录因果 ${id}`, warning: mutated.warning })
    }
    case 'cause_remove': {
      const id = String(payload.id || '')
      const mutated = await doMutate('cause_remove', by, (board) => {
        removeCause(board, id, payload)
        return { changedTasks: [id] }
      })
      return finish({ ok: true, board: mutated.board, message: `已移除因果 ${id}`, warning: mutated.warning })
    }
    case 'cause_list':
      return finish({ ok: true, ...listCauses(model.findTask(await store.read(), String(payload.id || ''))) })
    case 'cause_chain':
      return finish({ ok: true, ...causeChain(await store.read(), String(payload.id || ''), Number(payload.depth) || 3) })

    /* ---------------------------------------------------------- org */

    case 'milestone_create': {
      // Hard gates (明确目标 --description / 交付物 --deliverable) are enforced
      // inside org.js and surface as INVALID; a missing --criteria stays a
      // soft warning (T-0386 advisory — creation is never blocked).
      const { result } = await orgStore.createMilestone(payload, by)
      const warning = result.warning || ''
      const milestone = result.milestone
      const label = milestone.versionCode && milestone.versionSeq ? `${milestone.versionCode}-M${milestone.versionSeq}` : null
      return finish({
        ok: true,
        milestone,
        warning,
        message: `已创建里程碑 ${milestone.code}${label ? `（${label}，归属版本 ${milestone.versionCode}）` : ''}${warning ? `；⚠ ${warning}` : ''}`,
      })
    }
    case 'milestone_update': {
      const code = String(payload.code || '')
      const before = (await orgStore.read()).milestones.find((entry) => entry.code === code)
      const { result } = await orgStore.updateMilestone(code, payload, by)
      const moved =
        Boolean(before) && payload.versionCode !== undefined && before.versionCode !== result.milestone.versionCode
      // T-0519: only a NEW acceptance result warrants a milestone-doc review
      // hint; repeating the same `--status done --evidence` call is deduped.
      const acceptanceChanged =
        !before ||
        before.status !== 'done' ||
        (payload.evidence !== undefined && String(payload.evidence || '').trim() !== String(before.doneEvidence || '').trim()) ||
        (payload.signOff !== undefined && String(payload.signOff || '').trim() !== String(before.signOff || '').trim())
      let docHint = ''
      if (
        payload.status === 'done' &&
        acceptanceChanged &&
        result.milestone.status === 'done' &&
        result.milestone.versionCode &&
        result.milestone.code !== 'default'
      ) {
        const [board, archive] = await Promise.all([store.read(), store.readArchive()])
        const tasks = [...board.tasks, ...archive.tasks]
        if (tasks.some((task) => task && task.milestoneCode === result.milestone.code && task.status !== 'cancelled')) {
          const freshness = milestoneDocFreshness(root, config, result.milestone.versionCode, result.milestone.code, tasks)
          docHint = formatMilestoneDocHint(freshness, result.milestone)
        }
      }
      return finish({
        ok: true,
        milestone: result.milestone,
        docHint: docHint || undefined,
        message:
          `已更新里程碑 ${code}${moved ? `（归属版本 ${before.versionCode || '需求池'} → ${result.milestone.versionCode || '需求池'}）` : ''}` +
          (docHint ? `\n${docHint}` : ''),
      })
    }
    case 'milestone_delete': {
      const code = String(payload.code || '')
      if (code === model.DEFAULT_MILESTONE) model.fail('INVALID', '需求池里程碑（default）不能删除')
      const org = await orgStore.read()
      const milestone = org.milestones.find((entry) => entry.code === code)
      if (!milestone) model.fail('NOT_FOUND', `没有里程碑 ${code}`)
      // org v2: org storage owns org entities only — tasks pointing at this
      // milestone are moved to the default inbox by the service layer first,
      // then the org entity is deleted. --force is the explicit consent for
      // the move (same refusal-by-default style as the retired stage_delete).
      const board = await store.read()
      const inMilestone = board.tasks.filter((task) => task.milestoneCode === code)
      if (inMilestone.length && payload.force !== true) {
        model.fail(
          'CONFLICT',
          `里程碑 ${code} 还有 ${inMilestone.length} 个任务（${inMilestone.map((task) => task.id).join('、')}）；` +
            `加 --force 将任务移入需求池（default）后删除，或先用 update --milestone 移动任务`,
        )
      }
      const moved = inMilestone.map((task) => task.id)
      if (moved.length) {
        await doMutate('milestone_move_tasks', by, (draft) => {
          for (const task of draft.tasks) if (task.milestoneCode === code) task.milestoneCode = model.DEFAULT_MILESTONE
          return { changedTasks: moved }
        })
      }
      await orgStore.deleteMilestone(code, { force: payload.force === true }, by)
      return finish({
        ok: true,
        moved,
        message: `已删除里程碑 ${code}${moved.length ? `，${moved.length} 个任务已移入需求池（default）：${moved.join('、')}` : ''}`,
      })
    }
    case 'milestone_dep_add': {
      const { result } = await orgStore.addMilestoneDep(String(payload.code || ''), String(payload.on || ''), payload.note, by)
      return finish({ ok: true, message: `已添加里程碑依赖 ${payload.code} → ${payload.on}`, result })
    }
    case 'milestone_dep_remove': {
      await orgStore.removeMilestoneDep(String(payload.code || ''), String(payload.on || ''), by)
      return finish({ ok: true, message: `已移除里程碑依赖 ${payload.code} → ${payload.on}` })
    }
    /* ---------------------------------------------------------- versions */

    case 'version_create': {
      // Version numbers are user-confirmed: org.js refuses an omitted code (never auto-numbers); versions start
      // without an implicit default milestone. --activate opts into becoming
      // the single active release train right away; a refusal
      // there (another active version) leaves the version in planning and is
      // reported as a warning instead of losing the created entity.
      const { result } = await orgStore.createVersion(payload, by)
      const warning = result.warning || ''
      let activated = false
      let activateWarning = ''
      if (payload.activate === true || String(payload.activate) === 'true') {
        try {
          // Hand back the post-activation snapshot: callers must not see a
          // stale `planning` status next to activated=true.
          const activatedResult = await orgStore.activateVersion(result.version.code, by)
          result.version = activatedResult.result.version
          activated = true
        } catch (error) {
          activateWarning = error && error.message ? error.message : String(error)
        }
      }
      return finish({
        ok: true,
        version: result.version,
        activated,
        warning: [warning, activateWarning ? `版本已创建（planning）但未激活：${activateWarning}` : ''].filter(Boolean).join('；') || undefined,
        message:
          `已创建版本 ${result.version.code}「${result.version.name}」` +
          `${activated ? '，已激活为当前版本' : ''}` +
          (warning ? `；⚠ ${warning}` : '') +
          (activateWarning ? `；⚠ 版本已创建（planning）但未激活：${activateWarning}` : ''),
      })
    }
    case 'version_update': {
      const code = String(payload.code || '').trim()
      if (payload.status === 'released') {
        const orgBefore = await orgStore.read()
        const check = orgBefore.versions.find(
          (entry) => entry.code === code || entry.code.toLowerCase() === code.toLowerCase(),
        )
        if (!check) model.fail('NOT_FOUND', `没有版本 ${code}`)
        if (check.status !== 'active' && check.status !== 'released') {
          model.fail(
            'INVALID',
            `版本 ${check.code} 不能从 ${check.status} 流转到 released（允许：planning→active→released，active/released 可归档；archived 为终态）`,
          )
        }
        const patch = { ...payload }
        delete patch.status
        delete patch.code
        delete patch.action
        delete patch.by
        delete patch.notesContent
        if (['name', 'description', 'order'].some((key) => patch[key] !== undefined)) {
          await orgStore.updateVersion(code, patch, by)
        }
        return finish(await finalizeVersionRelease(root, config, orgStore, code, payload.notesContent, by, { force: payload.force === true, reason: payload.reason }))
      }
      const { result } = await orgStore.updateVersion(code, payload, by)
      return finish({ ok: true, version: result.version, message: `已更新版本 ${result.version.code}` })
    }
    case 'version_activate': {
      const { result } = await orgStore.activateVersion(String(payload.code || ''), by)
      return finish({
        ok: true,
        version: result.version,
        message: `已激活版本 ${result.version.code}（当前发布火车：同一时刻仅一个 active）`,
      })
    }
    case 'version_release': {
      const code = String(payload.code || '').trim()
      return finish(await finalizeVersionRelease(root, config, orgStore, code, payload.notesContent, by, { force: payload.force === true, reason: payload.reason }))
    }
    case 'version_archive': {
      const code = String(payload.code || '').trim()
      if (payload.force === true) return finish(await forceArchiveVersion(root, config, orgStore, code, by, payload.reason))
      const { result } = await orgStore.archiveVersion(code, by)
      return finish({ ok: true, version: result.version, message: `已归档版本 ${result.version.code}（archived 为终态，不可再流转）` })
    }
    case 'version_delete': {
      const code = String(payload.code || '').trim().toLowerCase()
      await orgStore.deleteVersion(code, by)
      return finish({ ok: true, message: `已删除版本 ${code}（其下必须已无里程碑）` })
    }
    case 'version_list': {
      const state = await getState(root, config, { cwd: context.cwd })
      const current = state.currentVersion
      return finish({
        ok: true,
        versions: state.versions,
        currentVersion: current,
        message:
          `共 ${state.versions.length} 个版本` +
          (current ? `；当前版本 ${current.code}${current.name ? `「${current.name}」` : ''}` : '；当前没有进行中（active）版本'),
      })
    }

    /* ---------------------------------------------------------- tags */

    case 'tag_add': {
      const { result } = await tagStore.add(payload, by)
      return finish({ ok: true, tag: result.tag, message: `已添加标签 ${result.tag.code}` })
    }
    case 'tag_update': {
      const { result } = await tagStore.update(String(payload.code || ''), payload, by)
      return finish({ ok: true, tag: result.tag, message: `已更新标签 ${payload.code}` })
    }
    case 'tag_deprecate': {
      const { result } = await tagStore.deprecate(String(payload.code || ''), payload.replacement || payload.deprecatedBy, by)
      return finish({ ok: true, tag: result.tag, message: `已废弃标签 ${payload.code}` })
    }

    default:
      model.fail('INVALID', `未知操作：${action || '(空)'}`)
  }
}

export { formatBoardText, formatTaskText }
