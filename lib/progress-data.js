/** Read-only progress projection for the live right-sidebar page. */
import { configFor } from './config.js'
import { getState, reclaimStaleTasks } from './service.js'
import { storeFor } from './store.js'
import { gitBranchContext } from './git.js'
import { validateProjectEntry } from './global-config.js'
import { deliberateUpdatesFor, lastDeliberateActivityAt } from './deliberate-activity.js'
import { shortSession } from './actor.js'
import { meaningfulVersion } from './delivery-format.js'
import { readGitRepoState } from './database.js'
import { listInbox } from './boss-inbox.js'
import { normalizeDecisionRequest } from './model.js'
import { deriveDecisionOptions, awaitingSourceText } from './decision-options.js'
import { buildReplyCorpus, commonReplies, similarCases, tokenize } from './reply-history.js'
import { readBossTemplates } from './boss-templates.js'
import { enrichVersion } from './progress-versions.js'
import { hotProgressState } from './ledger/hot-progress.js'

// Lazy lease maintenance is a write-side sweep; throttle it per root so read-only
// polling does not pay for it on every request (30s cadence).
const reclaimAt = new Map()
const RECLAIM_INTERVAL_MS = 30000

const text = (value, max = 600) => {
  const clean = typeof value === 'string' ? value.trim() : ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/** T-0380 (R19): page-ready shape of a stored decisionRequest (null when malformed). */
const compactDecisionRequest = (request) => {
  const normalized = normalizeDecisionRequest(request)
  if (!normalized) return null
  return {
    question: text(normalized.question, 300),
    askedAt: normalized.askedAt || null,
    options: normalized.options.map((option) => ({
      label: option.label ? text(option.label, 120) : null,
      sendText: text(option.sendText, 500),
      recommended: option.recommended === true,
      why: option.why ? text(option.why, 300) : null,
    })),
  }
}

/**
 * R1 (continuous loop): read-only projection of the boss instruction channel
 * (BOSS-INBOX.md + ack/done sidecar) so the boss sees, on their own page,
 * whether their instructions were read/answered by the agent. Missing/corrupt
 * inbox degrades to {exists:false} — the page simply renders no section.
 */
function readInboxProjection(root, boardTasks) {
  try {
    const listed = listInbox(root)
    if (!listed.exists) return { exists: false, total: 0, unread: 0, acked: 0, done: 0, items: [] }
    // R8: unread first — the protocol treats unread instructions as top
    // priority, so the boss's own page must not hide them. Newest read/
    // completed items fill the remaining slots; each group newest-first,
    // capped at 5. A plain "newest 5" cap could push an OLD unread past the
    // limit once newer read instructions arrived; this keeps it visible.
    const cap = 5
    const unread = listed.items.filter((item) => item.status === 'unread')
    const others = listed.items.filter((item) => item.status !== 'unread')
    const keepUnread = unread.slice(-cap)
    const keepOthers = others.slice(-(cap - keepUnread.length))
    const selected = [...keepUnread].reverse().concat([...keepOthers].reverse())
    return {
      exists: true,
      total: listed.items.length,
      unread: listed.unread,
      acked: listed.acked,
      done: listed.done,
      items: selected.map((item) => ({
        n: item.n,
        // T-0396: full text (the 120-char cut hid instruction content) plus
        // task title and timestamps so each row shows name, text and times.
        text: item.text,
        status: item.status,
        task: item.task || null,
        taskTitle: item.task ? ((boardTasks || []).find((task) => task.id === item.task) || {}).title || null : null,
        issuedAt: item.issuedAt || null,
        handledAt: item.doneAt || item.readAt || null,
      })),
    }
  } catch {
    return { exists: false, total: 0, unread: 0, acked: 0, done: 0, items: [] }
  }
}

function snapshots(entry, id) {
  return {
    before: (entry.before || []).find((task) => task.id === id) || null,
    after: (entry.after || []).find((task) => task.id === id) || null,
  }
}

/**
 * Only deliberate, human-useful updates. Raw tool calls, before/after blobs,
 * transcript text and hidden reasoning are never part of this projection.
 */
function importantUpdate(entry, id, task, cursors) {
  const { before, after } = snapshots(entry, id)
  const next = after || {}
  const context = task.context || {}
  let label = ''
  let message = ''
  switch (entry.action) {
    case 'start':
      label = '开工'
      message = `开始处理${next.holder ? ` · 负责人 ${next.holder}` : ''}${next.branch && next.branchSource === 'worktree' ? ` · 工作树 ${next.branch}` : ''}`
      break
    case 'claim':
      label = '认领'
      message = `由 ${next.holder || entry.by || '成员'} 认领`
      break
    case 'context_progress': {
      if (cursors.progressUsed) return null
      cursors.progressUsed = true
      const value = text(context.progress)
      if (!value) return null
      label = '进展'
      message = value
      break
    }
    case 'context_decision': {
      const list = Array.isArray(context.decisions) ? context.decisions : []
      const value = list[cursors.decision--]
      if (!value || !text(value.text)) return null
      label = '决策'
      message = text(value.text)
      break
    }
    case 'context_loop': {
      const list = Array.isArray(context.openLoops) ? context.openLoops : []
      const value = list[cursors.loop--]
      if (!value || !text(value.text)) return null
      label = '待决'
      message = text(value.text)
      break
    }
    case 'context_loop_close': {
      label = '已关闭事项'
      message = '已关闭一项待决事项'
      break
    }
    case 'block': {
      const loops = Array.isArray(context.openLoops) ? context.openLoops : []
      label = '阻塞'
      message = text(loops[loops.length - 1]?.text) || '任务被标记为阻塞，尚未记录原因'
      break
    }
    case 'unblock':
      label = '解除阻塞'
      message = '阻塞已解除，恢复推进'
      break
    case 'done':
      label = '完成'
      message = `${next.doneVersion ? `版本 ${next.doneVersion} · ` : ''}${text(next.doneEvidence) || '未记录完成证据'}`
      break
    case 'release':
      label = '交班'
      message = text(context.progress) || '已释放任务，等待接手'
      break
    case 'reopen':
      label = '重新打开'
      message = '任务重新进入待推进状态'
      break
    default:
      return null
  }
  return { at: text(entry.at, 40), kind: entry.action, label, text: message, by: text(entry.by, 80) || null }
}

function timeOf(task) {
  return String(task.statusChangedAt || task.updatedAt || task.createdAt || '')
}

/** Fixed presentation order for the live board. Cancelled closes the list. */
export const PROGRESS_GROUPS = ['doing', 'open', 'blocked', 'done', 'cancelled']
const GROUP_RANK = Object.fromEntries(PROGRESS_GROUPS.map((group, index) => [group, index]))
const GROUP_LABELS = { doing: '进行中', open: '待开始', blocked: '阻塞', done: '已完成', cancelled: '已取消' }
const GROUP_LABELS_EN = { doing: 'In progress', open: 'Not started', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' }

function timeMs(value) {
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Visual state of one task on the live board. Dependency-blocked tasks are
 * still `open` in the ledger but belong in the blocked section to the reader.
 */
export function progressGroupOf(task) {
  if (!task || typeof task !== 'object') return 'open'
  if (task.status === 'doing') return 'doing'
  if (task.status === 'blocked' || (task.status === 'open' && task.effectiveStatus === 'blocked')) return 'blocked'
  if (task.status === 'done') return 'done'
  if (task.status === 'cancelled') return 'cancelled'
  return 'open'
}

/**
 * A completion is history when it happened strictly before the latest task
 * start (the latest real claimedAt). Completions at/after that start stay in
 * view. With no start timestamp (or a missing doneAt), the completed item is
 * treated as history rather than guessing when it finished.
 */
export function isHistoricalDone(task, workStartedAtMs) {
  if (progressGroupOf(task) !== 'done') return false
  if (workStartedAtMs === null || workStartedAtMs === undefined) return true
  const doneAtMs = timeMs(task.doneAt)
  return doneAtMs === null || doneAtMs < workStartedAtMs
}

const BRANCH_STATE_RANK = { unmerged: 0, merged_elsewhere: 1, local_only: 2, unknown: 3, merged: 4 }
const BRANCH_STATES = new Set(['merged', 'merged_elsewhere', 'local_only', 'unmerged', 'unknown'])
const BRANCH_TARGET_KINDS = new Set(['default', 'remote', 'branch'])

function branchTargetsOf(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const targets = []
  for (const item of value) {
    const name = text(item && item.name, 240)
    if (!name || seen.has(name)) continue
    seen.add(name)
    const kind = text(item && item.kind, 20)
    targets.push({ name, kind: BRANCH_TARGET_KINDS.has(kind) ? kind : 'branch' })
  }
  return targets
}

/**
 * Local-vs-remote push fact, normalized from the scanner snapshot. `null`
 * means "no push fact" (no remote, remote-only branch, or unavailable
 * comparison); hasRemoteTwin=false means the local branch has no remote
 * tracking twin yet (not pushed). ahead/behind are non-negative integers or
 * null. Old snapshots without the field degrade to null.
 */
function pushOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const count = (raw) => {
    if (raw === null || raw === undefined || raw === '') return null
    const num = Number(raw)
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : null
  }
  return { hasRemoteTwin: value.hasRemoteTwin === true, ahead: count(value.ahead), behind: count(value.behind) }
}

const PENDING_REASONS = new Set(['already_in_main', 'not_in_branch', 'commit_not_found', 'no_commit_hash', 'ambiguous_repository', 'ambiguous_branch'])

/**
 * Task-to-branch attribution is optional: snapshots written before it existed
 * (or scans whose attribution step did not run) normalize to null so the UI
 * can say "not analyzed yet" instead of claiming there are no tasks.
 */
function attributionOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const linkedTasks = []
  const seenLinked = new Set()
  for (const item of Array.isArray(value.linkedTasks) ? value.linkedTasks : []) {
    const id = text(item && item.id, 80)
    if (!id || seenLinked.has(id)) continue
    seenLinked.add(id)
    const commit = typeof item.commit === 'string' && /^[0-9a-f]{40}$/i.test(item.commit) ? item.commit.toLowerCase() : null
    linkedTasks.push({ id, title: text(item.title, 160) || '', commit })
  }
  const pendingTasks = []
  const seenPending = new Set()
  for (const item of Array.isArray(value.pendingTasks) ? value.pendingTasks : []) {
    const id = text(item && item.id, 80)
    if (!id || seenPending.has(id)) continue
    seenPending.add(id)
    const commit = typeof item.commit === 'string' && /^[0-9a-f]{40}$/i.test(item.commit) ? item.commit.toLowerCase() : null
    const reason = PENDING_REASONS.has(item.reason) ? item.reason : 'not_in_branch'
    pendingTasks.push({ id, title: text(item.title, 160) || '', version: text(item.version, 80) || null, commit, reason })
  }
  const unattributedCommits = []
  for (const item of Array.isArray(value.unattributedCommits) ? value.unattributedCommits : []) {
    const sha = typeof (item && item.sha) === 'string' && /^[0-9a-f]{40}$/i.test(item.sha) ? item.sha.toLowerCase() : null
    if (!sha) continue
    const at = typeof item.at === 'string' && timeMs(item.at) !== null ? new Date(item.at).toISOString() : null
    unattributedCommits.push({ sha, subject: text(item.subject, 160) || '', ...(at ? { at } : {}) })
  }
  const total = Math.max(0, Number(value.unattributedCommitCount) || 0, unattributedCommits.length)
  return {
    linkedTasks,
    pendingTasks,
    unattributedCommits,
    unattributedCommitCount: total,
    uniqueCommitCount: Math.max(0, Number(value.uniqueCommitCount) || 0),
    truncated: value.truncated === true || total > unattributedCommits.length,
  }
}

/**
 * Unpushed-work detail for branches ahead of their remote twin, normalized
 * from the scanner snapshot. `null` when the branch is not ahead or the field
 * is absent (older snapshots). Mirrors attributionOf's hardening: valid task
 * ids, full 40-char commit shas, accurate totals, bounded commit list.
 */
function pushDetailOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const linkedTasks = []
  const seenLinked = new Set()
  for (const item of Array.isArray(value.linkedTasks) ? value.linkedTasks : []) {
    const id = text(item && item.id, 80)
    if (!id || seenLinked.has(id)) continue
    seenLinked.add(id)
    const commit = typeof item.commit === 'string' && /^[0-9a-f]{40}$/i.test(item.commit) ? item.commit.toLowerCase() : null
    linkedTasks.push({ id, title: text(item.title, 160) || '', commit })
  }
  const unpushedCommits = []
  for (const item of Array.isArray(value.unpushedCommits) ? value.unpushedCommits : []) {
    const sha = typeof (item && item.sha) === 'string' && /^[0-9a-f]{40}$/i.test(item.sha) ? item.sha.toLowerCase() : null
    if (!sha) continue
    const at = typeof item.at === 'string' && timeMs(item.at) !== null ? new Date(item.at).toISOString() : null
    unpushedCommits.push({ sha, subject: text(item.subject, 160) || '', ...(at ? { at } : {}) })
  }
  const total = Math.max(0, Number(value.unpushedCommitCount) || 0, unpushedCommits.length)
  return {
    linkedTasks,
    unpushedCommits,
    unpushedCommitCount: total,
    uniqueCommitCount: Math.max(0, Number(value.uniqueCommitCount) || 0),
    truncated: value.truncated === true || total > unpushedCommits.length,
  }
}

/**
 * Read-only branch-level merge projection. Subjects are repository branches
 * written by the background git scanner into git_repo_sync.branches_json —
 * never tasks. Progress polling only SELECTs SQLite and never launches git.
 * Counts and groups cover non-default branches; the default branch is exposed
 * as `trunk` (the merge target). Action comes first: unmerged, merged only
 * into another branch, local default only, unknown, then merged into default.
 * Older snapshots that stored only {name,tip,...} degrade to unknown rows.
 */
function emptyBranchCounts() {
  return { total: 0, merged: 0, merged_elsewhere: 0, local_only: 0, unmerged: 0, unknown: 0 }
}

function branchPanelOf(rawEntries, meta, nowMs, staleMs) {
  const counts = emptyBranchCounts()
  const scannedAt = meta.scannedAt || null
  const scannedMs = timeMs(scannedAt)
  const repo = {
    defaultBranch: meta.defaultBranch || null,
    remoteName: meta.remoteName || null,
    scannedAt,
    stale: scannedMs === null || nowMs - scannedMs > staleMs,
    scanOk: meta.scanOk === true,
  }
  const raw = Array.isArray(rawEntries) ? rawEntries : []
  let trunk = null
  let scanned = false
  const items = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const name = text(entry.name, 240)
    if (!name) continue
    const tip = typeof entry.tip === 'string' && /^[0-9a-f]{40}$/i.test(entry.tip) ? entry.tip.toLowerCase() : null
    const tipAt = timeMs(entry.tipAt) === null ? null : String(entry.tipAt)
    if (entry.isDefault === true || entry.state === 'default') {
      trunk = { name, tip, tipAt, active: entry.active === true, push: pushOf(entry.push), pushDetail: pushDetailOf(entry.pushDetail) }
      if (entry.state === 'default') scanned = true
      continue
    }
    const state = BRANCH_STATES.has(entry.state) ? entry.state : 'unknown'
    if (BRANCH_STATES.has(entry.state)) scanned = true
    counts[state] += 1
    counts.total += 1
    items.push({
      name,
      tip,
      tipAt,
      active: entry.active === true,
      local: entry.local === true,
      remoteTracked: entry.remoteTracked === true,
      scope: entry.local !== true && entry.remoteTracked === true ? 'remote' : 'local',
      checkedAt: typeof entry.checkedAt === 'string' && timeMs(entry.checkedAt) !== null ? entry.checkedAt : scannedAt,
      state,
      // Explicit from current scanners; snapshots written before the flag
      // existed degrade by the same terminal-sink rule (state unmerged).
      lonely: entry.lonely === true || (entry.lonely === undefined && state === 'unmerged'),
      // "Normal" is narrower than "not lonely": only a branch verified as
      // merged into the default branch. Local-only, merged-elsewhere and
      // unverified rows stay in the snapshot/API but are not shown as normal.
      normal: state === 'merged',
      patchEquivalent: entry.patchEquivalent === true,
      patchEquivalentIn: entry.patchEquivalent === true ? text(entry.patchEquivalentIn, 240) || null : null,
      dirty: entry.dirty && typeof entry.dirty === 'object'
        ? {
            tracked: Math.max(0, Number(entry.dirty.tracked) || 0),
            untracked: Math.max(0, Number(entry.dirty.untracked) || 0),
            total: Math.max(0, Number(entry.dirty.total) || 0),
          }
        : null,
      mergedInto: branchTargetsOf(entry.mergedInto),
      contains: Array.isArray(entry.contains) ? [...new Set(entry.contains.map((value) => text(value, 240)).filter(Boolean))] : [],
      attribution: attributionOf(entry.attribution),
      push: pushOf(entry.push),
      pushDetail: pushDetailOf(entry.pushDetail),
    })
  }
  items.sort((left, right) => {
    const rank = BRANCH_STATE_RANK[left.state] - BRANCH_STATE_RANK[right.state]
    if (rank) return rank
    const at = timeMs(right.tipAt) || 0
    const bt = timeMs(left.tipAt) || 0
    if (at !== bt) return at - bt
    return left.name.localeCompare(right.name)
  })
  return { repo, trunk, scanned, counts, items }
}

/**
 * Read-only branch-level merge projection for a whole project. A normal
 * repository stores a flat array and keeps the original top-level fields
 * (repo/trunk/scanned/counts/items); `repositories` is still emitted as a
 * one-element list so callers can treat both shapes uniformly. A non-Git
 * workspace stores a {kind:'workspace', repositories:[...]} wrapper and yields
 * one panel per nested primary repository in deterministic folder-name order.
 * Requests only SELECT SQLite and never launch git or expose host paths.
 */
function timeMsOf(value) {
  const ms = timeMs(value)
  return ms === null ? null : ms
}

/**
 * Attribute one commit to a version by its commit time: the commit must fall
 * inside exactly one started version's [activatedAt, releasedAt] window.
 * Active versions are open-ended (releasedAt absent); planning versions have
 * no window. Missing/unparseable commit time, no matching window, or multiple
 * overlapping windows are all "undetermined" and return null — never forced.
 */
export function versionCodeForCommitAt(at, versions) {
  const commitMs = timeMsOf(at)
  if (commitMs === null) return null
  const matches = []
  for (const version of Array.isArray(versions) ? versions : []) {
    if (!version || typeof version.code !== 'string' || !version.code) continue
    const status = version.status || 'planning'
    if (status === 'planning') continue
    const start = timeMsOf(version.activatedAt) ?? (status === 'active' || status === 'released' ? timeMsOf(version.createdAt) : null)
    if (start === null) continue
    const end = status === 'active' ? null : timeMsOf(version.releasedAt)
    if (status !== 'active' && end === null) continue
    if (commitMs < start) continue
    if (end !== null && commitMs > end) continue
    matches.push(version.code)
  }
  return matches.length === 1 ? matches[0] : null
}

function annotateCommitList(commits, versions) {
  return (Array.isArray(commits) ? commits : []).map((commit) => {
    if (!commit || typeof commit !== 'object' || commit.versionCode) return commit
    const versionCode = versionCodeForCommitAt(commit.at, versions)
    return versionCode ? { ...commit, versionCode } : commit
  })
}

function annotateBranchEntryVersions(entry, versions) {
  if (!entry || typeof entry !== 'object') return entry
  const next = { ...entry }
  if (entry.pushDetail && typeof entry.pushDetail === 'object') {
    next.pushDetail = { ...entry.pushDetail, unpushedCommits: annotateCommitList(entry.pushDetail.unpushedCommits, versions) }
  }
  if (entry.attribution && typeof entry.attribution === 'object') {
    next.attribution = { ...entry.attribution, unattributedCommits: annotateCommitList(entry.attribution.unattributedCommits, versions) }
  }
  return next
}

function annotatePanelVersions(panel, versions) {
  if (!panel || typeof panel !== 'object') return panel
  const next = { ...panel }
  if (Array.isArray(panel.items)) next.items = panel.items.map((item) => annotateBranchEntryVersions(item, versions))
  if (panel.trunk) next.trunk = annotateBranchEntryVersions(panel.trunk, versions)
  return next
}

function branchGraphOf(repoSnapshot, nowMs, staleMs, versions = []) {
  const empty = emptyBranchCounts()
  if (!repoSnapshot) return { repo: null, trunk: null, scanned: false, counts: empty, items: [], repositories: [] }
  const stored = repoSnapshot.branches
  if (stored && !Array.isArray(stored) && stored.kind === 'workspace' && Array.isArray(stored.repositories)) {
    const repositories = []
    for (const entry of stored.repositories) {
      if (!entry || typeof entry !== 'object') continue
      const name = text(entry.name, 120)
      if (!name) continue
      const panel = branchPanelOf(entry.branches, {
        defaultBranch: entry.defaultBranch,
        remoteName: entry.remoteName,
        scannedAt: entry.scannedAt || repoSnapshot.scannedAt || stored.scannedAt,
        scanOk: entry.scanOk === true,
      }, nowMs, staleMs)
      repositories.push({ name, ...annotatePanelVersions(panel, versions) })
    }
    const counts = emptyBranchCounts()
    for (const panel of repositories) {
      for (const key of Object.keys(counts)) counts[key] += Number(panel.counts[key]) || 0
    }
    return { repo: null, trunk: null, scanned: repositories.some((panel) => panel.scanned), counts, items: [], repositories, workspace: true }
  }
  const panel = branchPanelOf(stored, {
    defaultBranch: repoSnapshot.defaultBranch,
    remoteName: repoSnapshot.remoteName,
    scannedAt: repoSnapshot.scannedAt,
    scanOk: repoSnapshot.scanOk === true,
  }, nowMs, staleMs)
  const annotated = annotatePanelVersions(panel, versions)
  return { ...annotated, repositories: [{ name: null, ...annotated }] }
}

/**
 * T-0409: cross-task progress feed (overview 「最新进展」 module, design in
 * docs/LATEST-PROGRESS-DESIGN.md). History snapshots never carry task context
 * (compactSnapshot), so per-entry progress text is unrecoverable; the honest
 * maximum is ONE entry per task: the time of its latest `context_progress`
 * history entry paired with the task's current `context.progress`. When the
 * history log was pruned (no entry left), the entry falls back to the task's
 * update time and is flagged `current: true`. Cancelled tasks never appear;
 * text is whitespace-normalized and capped; newest first, capped at FEED_CAP.
 * `byMilestone` carries each milestone's newest entry (not bound by the cap)
 * for the progress tab's 「最新动线」 line on in-progress milestone cards.
 */
const FEED_CAP = 50
const FEED_TEXT_MAX = 300

function normalizeFeedText(value, max) {
  const clean = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function buildProgressFeed(state, historyNewestFirst) {
  const all = [...(state.board.tasks || []), ...(state.archived || [])]
  const latest = new Map()
  for (const entry of historyNewestFirst || []) {
    if (entry.action !== 'context_progress') continue
    const at = String(entry.at || '')
    if (!at) continue
    for (const id of entry.taskIds || []) {
      if (!latest.has(id)) latest.set(id, { at, by: text(entry.by, 80) || null })
    }
  }
  const items = []
  for (const task of all) {
    if (!task || task.status === 'cancelled') continue
    const value = normalizeFeedText((task.context || {}).progress, FEED_TEXT_MAX)
    if (!value) continue
    const hit = latest.get(task.id) || null
    const at = (hit && hit.at) || task.updatedAt || task.statusChangedAt || ''
    if (!at) continue
    items.push({
      at,
      taskId: task.id,
      taskTitle: text(task.title, 160),
      taskGroup: progressGroupOf(task),
      milestoneCode: task.milestoneCode || 'default',
      milestoneName: text(task.milestoneName, 80) || '需求池',
      milestoneLabel: task.milestoneLabel || null,
      text: value,
      by: hit ? hit.by : null,
      current: !hit,
    })
  }
  items.sort((left, right) => String(right.at).localeCompare(String(left.at)) || left.taskId.localeCompare(right.taskId))
  const byMilestone = {}
  for (const item of items) {
    if (byMilestone[item.milestoneCode]) continue
    byMilestone[item.milestoneCode] = {
      at: item.at,
      taskId: item.taskId,
      taskTitle: item.taskTitle,
      taskGroup: item.taskGroup,
      text: item.text,
      by: item.by,
    }
  }
  return { total: items.length, capped: FEED_CAP, items: items.slice(0, FEED_CAP), byMilestone }
}

/** Build a fresh projection from committed ptask data; no caching, never writes. */
export async function buildProgressView(root, config, options = {}) {
  // Lazy lease maintenance: polling the live progress projection also reclaims
  // abandoned doing claims, so a dashboard left open recovers without a CLI.
  // Throttled per root (read-only polling must not pay for a write sweep each call).
  const reclaimNow = Date.now()
  if (reclaimNow - (reclaimAt.get(root) || 0) > RECLAIM_INTERVAL_MS) {
    reclaimAt.set(root, reclaimNow)
    await reclaimStaleTasks(root, config, {
      cwd: root,
      ...(options.reclaim || {}),
    }).catch(() => null)
  }
  // Read the full project history so an actively updated task never loses its
  // earlier deliberate updates merely because other tasks produced 200 events.
  const log = options.history || await storeFor(root, config).readHistoryLog().catch(() => [])
  const history = options.history ? log : [...log].reverse()
  // v0.4.1 layered loading: in file-ledger mode the batch skeleton comes from the
  // single hot SQLite index and rich card text is hydrated per visible entry;
  // projects without the hot index (or with options.fullFiles) use the full file state.
  let state = null
  if (!options.fullFiles) {
    try { state = hotProgressState(root, config, { history }) } catch { state = null }
  }
  if (!state) state = await getState(root, config, { cwd: root })
  const branchContext = gitBranchContext(root)
  const startTimes = state.board.tasks.map((task) => timeMs(task.claimedAt)).filter((value) => value !== null)
  const workStartedAtMs = startTimes.length ? Math.max(...startTimes) : null
  const workStartedAt = workStartedAtMs === null ? null : new Date(workStartedAtMs).toISOString()
  const milestones = state.milestones.map((milestone) => ({
    code: milestone.code,
    name: milestone.name || milestone.code,
    description: text(milestone.description, 320),
    deliverable: text(milestone.deliverable, 240),
    acceptanceCriteria: Array.isArray(milestone.acceptanceCriteria)
      ? milestone.acceptanceCriteria.map((item) => text(item, 200)).filter(Boolean).slice(0, 20)
      : [],
    status: milestone.status || 'active',
    effectiveStatus: milestone.effectiveStatus || milestone.status || 'active',
    // org v2: a milestone hangs on a version; milestoneLabel is the
    // `v4.10-M1` display label ('需求池' for the default pool milestone).
    versionCode: milestone.versionCode || null,
    versionName: milestone.versionName || null,
    milestoneLabel: milestone.milestoneLabel || null,
    // T-0387: pass the derived acceptance gap through to the progress page.
    awaitingAcceptance: milestone.awaitingAcceptance === true,
    // T-0388: planned = a real acceptance checkpoint (criteria, deliverable or
    // upstream dependencies). Everything else is a work group: same timeline,
    // quieter look — the page should read as a project narrative, not a task list.
    planned:
      (milestone.acceptanceCriteria && milestone.acceptanceCriteria.length > 0) ||
      Boolean(milestone.deliverable) ||
      (milestone.dependsOnMilestone && milestone.dependsOnMilestone.length > 0),
    acceptanceCount: (milestone.acceptanceCriteria || []).length,
    progress: milestone.progress || { done: 0, total: 0 },
    active: state.board.tasks.some((task) => task.status === 'doing' && task.milestoneCode === milestone.code),
    order: milestone.order || 0,
    createdAt: milestone.createdAt || '',
    updatedAt: milestone.updatedAt || '',
  }))
  // T-0381 (R20, direction C): local reply-history corpus (boss instruction
  // lines + decision records) powering the composer's 「历史参考」 suggestions.
  // Read-only; the capped inbox projection below is too small for a corpus,
  // so list the FULL inbox here.
  const replyCorpus = buildReplyCorpus(state, listInbox(root))
  const replyCommon = commonReplies(replyCorpus)
  const tasks = state.board.tasks
    .map((task) => {
      const rawDoing = task.status === 'doing'
      let updates = []
      if (rawDoing) {
        updates = deliberateUpdatesFor(task, history).slice(0, 6)
      }
      // `doing` is a manual workflow state and can be left behind after a
      // session finished work but forgot to close the task. Only a recent
      // deliberate writeback is evidence of current activity. Old doing rows
      // stay visible but do not claim to be live and are not auto-closed.
      const lastActivityAt = rawDoing ? lastDeliberateActivityAt(task, updates) : null
      const staleAfterMs = options.staleAfterMs || Number(process.env.PTASK_DOING_STALE_MS) || 30 * 60 * 1000
      const stale = rawDoing && Boolean(lastActivityAt) && Date.now() - Date.parse(lastActivityAt) > staleAfterMs
      const expanded = rawDoing && !stale
      const group = progressGroupOf(task)
      const historicalDone = isHistoricalDone(task, workStartedAtMs)
      return {
        id: task.id,
        title: task.title,
        status: task.status,
        effectiveStatus: task.effectiveStatus || task.status,
        group,
        statusLabel: (options.lang === 'en' ? (GROUP_LABELS_EN[group] || task.effectiveStatus || task.status) : (GROUP_LABELS[group] || task.effectiveStatus || task.status)),
        historicalDone,
        priority: task.priority,
        createdBy: text(task.createdBy, 80) || null,
        doneBy: text(task.doneBy, 80) || null,
        claimedBy: text(task.claimedBy, 80) || null,
        holder: text(task.holder, 80) || null,
        holderSession: text(task.holderSession, 120) || null,
        holderSessionShort: shortSession(task.holderSession) || null,
        createdSession: text(task.createdSession, 120) || null,
        holderLabel: task.holder ? `${text(task.holder, 80)}${task.holderSession ? `@${shortSession(task.holderSession)}` : ''}` : null,
        progressText: text((task.context || {}).progress, 240) || null,
        latestUpdate: updates[0]
          ? { at: text(updates[0].at, 40) || null, label: text(updates[0].label, 20) || null, text: text(updates[0].text, 240) || null, by: text(updates[0].by, 80) || null }
          : null,
        role: task.role === 'container' || state.board.tasks.some((candidate) => candidate.parentId === task.id) ? 'container' : 'task',
        milestoneCode: task.milestoneCode || 'default',
        milestoneName: task.milestoneName || '需求池',
        // org v2: the task row shows its milestone label (`v4.10-M1` / 需求池);
        // the stage layer is retired (boss decision 2026-12-28).
        milestoneLabel: task.milestoneLabel || null,
        versionCode: task.versionCode || null,
        versionName: task.versionName || null,
        branch: task.branch || null,
        branchSource: task.branchSource || 'unbound',
        doneBranch: task.doneBranch || null,
        doneAt: task.doneAt || null,
        // Additive for the charts view (burn-up committed line): creation instant.
        createdAt: task.createdAt || null,
        doneVersion: task.doneVersion || null,
        doneVersionLabel: meaningfulVersion(task.doneVersion || null),
        doneEvidence: text(task.doneEvidence, 280) || null,
        updatedAt: timeOf(task),
        lastActivityAt,
        stale,
        expanded,
        updates,
        // Blocked rows answer "why stuck": the latest open loop carries the
        // reason the blocker was written down. Null for every other group.
        // T-0379 (R18): 400 (was 200) so the decision markers an agent writes at
        // the end of a block reason (【决策点】【候选】【推荐】) survive truncation;
        // the progress page composer renders task-dedicated reply options from them.
        reason: group === 'blocked' ? text((((task.context || {}).openLoops) || []).slice(-1)[0]?.text, 400) || null : null,
        // T-0380 (R19): structured decision request for the composer's
        // task-dedicated reply options (blocked group only; cleared by
        // unblock/release). Wins over the R18 reason markers on the page.
        decisionRequest: group === 'blocked' ? compactDecisionRequest((task.context || {}).decisionRequest) : null,
        // T-0381 (R20, direction C): similar past boss replies for the
        // composer's history-reference group (blocked group only; null keeps
        // the payload small for every other task).
        historySuggestions: group === 'blocked'
          ? (function () {
              const reasonText = text((((task.context || {}).openLoops) || []).slice(-1)[0]?.text, 400) || ''
              const cases = similarCases(tokenize(`${task.title || ''} ${reasonText}`), replyCorpus)
              return cases.length ? { cases } : null
            })()
          : null,
        // T-0327: structured waiting info (block --waiting-on/--owner/--review-on)
        // for the blocker list — the boss view sees who/what is waited on and
        // review due/overdue at a glance, not just free text. Legacy blocked
        // tasks (no blockMeta) simply carry no chip.
        waitingOn: group === 'blocked' && task.blockMeta ? text(task.blockMeta.waitingOn, 20) || null : null,
        blockOwner: group === 'blocked' && task.blockMeta ? text(task.blockMeta.owner, 80) || null : null,
        reviewOn: group === 'blocked' && task.blockMeta ? text(task.blockMeta.reviewOn, 20) || null : null,
        reviewOverdue: group === 'blocked' && task.blockMeta && task.blockMeta.reviewOn ? task.blockMeta.reviewOn < new Date().toISOString().slice(0, 10) : false,
      }
    })
    // Status order is the primary key and is never overridden by recency,
    // staleness or manual expansion. Within done: current completions first,
    // historical ones after them; each slice is newest first.
    .sort((left, right) =>
      GROUP_RANK[left.group] - GROUP_RANK[right.group] ||
      Number(left.historicalDone) - Number(right.historicalDone) ||
      Number(left.stale) - Number(right.stale) ||
      ((timeMs(right.group === 'done' ? right.doneAt || right.updatedAt : right.updatedAt) ?? 0) -
       (timeMs(left.group === 'done' ? left.doneAt || left.updatedAt : left.updatedAt) ?? 0)) ||
      left.id.localeCompare(right.id))
  const countOf = (group) => tasks.filter((task) => task.group === group).length
  // Project-level decisions are aggregated from the task decision records:
  // the ledger keeps decisions per task, so the project view reuses those
  // entries (newest first, capped) and names the task each came from. Nothing
  // is invented here; an empty list simply renders as an empty state.
  const firstSentence = (value, max = 72) => {
    const clean = String(value || '').replace(/\s+/g, ' ').trim()
    if (!clean) return ''
    const match = clean.match(/^[^。；;！!？?\n]{1,}[。；;！!？?]/)
    const head = match ? match[0] : clean
    return head.length > max ? `${head.slice(0, max - 1)}…` : head
  }
  const decisions = state.board.tasks
    .flatMap((task) => {
      const entries = task.context && Array.isArray(task.context.decisions) ? task.context.decisions : []
      return entries
        .filter((entry) => entry && text(entry.text))
        .map((entry) => ({
          at: text(entry.at, 40) || null,
          by: text(entry.by, 80) || null,
          text: text(entry.text, 400),
          summary: firstSentence(text(entry.text, 400)),
          taskId: task.id,
          taskTitle: text(task.title, 160),
          milestoneName: text(task.milestoneName, 80) || '需求池',
          milestoneLabel: task.milestoneLabel || null,
        }))
    })
    .sort((left, right) => String(right.at || '').localeCompare(String(left.at || '')))
    .slice(0, 20)
  // T-0409: cross-task progress feed for the overview 「最新进展」 module.
  const progressFeed = buildProgressFeed(state, history)
  // T-0380 (R19): "待你拍板"; T-0405: widened to ALL blocked items (boss's
  // word: every stuck row funnels into the decision flow), capped at 20.
  // T-0404: triage order — 等您拍板 (boss-waiting / decision card) → 逾期
  // (review date passed) → 其余; inside each rank the longest waiting first.
  const triageRank = (item) => (item.bossWaiting ? 0 : item.reviewOverdue ? 1 : 2)
  const awaitingDecision = tasks
    .filter((task) => task.group === 'blocked')
    .map((task) => ({
      bossWaiting: !!(task.decisionRequest || task.waitingOn === 'boss' || /^待老板拍板/.test(task.reason || '')),
      id: task.id,
      title: task.title,
      question: (task.decisionRequest && task.decisionRequest.question) || task.reason || task.title,
      askedAt: (task.decisionRequest && task.decisionRequest.askedAt) || task.updatedAt || null,
      options: task.decisionRequest ? task.decisionRequest.options : [],
      // T-0391: card-less boss-waiting items get best-effort parsed options so
      // the panel stays actionable; [] means the page falls back to generic chips.
      derivedOptions:
        task.decisionRequest && task.decisionRequest.options && task.decisionRequest.options.length
          ? []
          : deriveDecisionOptions(awaitingSourceText(task)),
      waitingOn: task.waitingOn,
      // T-0406: structured review date stays visible on the decision card.
      reviewOn: task.reviewOn || null,
      reviewOverdue: Boolean(task.reviewOverdue),
    }))
    .sort((left, right) => triageRank(left) - triageRank(right) || String(left.askedAt || '').localeCompare(String(right.askedAt || '')))
    .slice(0, 20)
  const repoSnapshot = readGitRepoState(root)
  const branchGraph = branchGraphOf(repoSnapshot, Number(options.nowMs) || Date.now(), Number(options.gitStaleMs) || 15 * 60 * 1000, state.versions || [])
  // org v2: versions are the top delivery grouping (版本 → 里程碑 → 任务).
  // Each version carries its own milestone list so the timeline renders two
  // levels; `currentVersion` is the single `active` release-train version.
  // T-0438/T-0443: each version also carries its version documents (notes,
  // milestone documents, archive) and the release readiness checklist. Docs are
  // milestone-level: projectVersionDocs matches each doc against the decorated
  // state.milestones. Reading version docs degrades to empty docs on any I/O
  // problem, so it never breaks the page.
  const versionContext = { root, config, milestones: state.milestones }
  const versions = (state.versions || []).map((version) =>
    enrichVersion({
      code: version.code,
      name: version.name || version.code,
      description: text(version.description, 320),
      status: version.status || 'planning',
      order: Number(version.order) || 0,
      activatedAt: version.activatedAt || null,
      createdAt: version.createdAt || null,
      releasedAt: version.releasedAt || null,
      progress: version.progress || { done: 0, total: 0 },
      milestoneCount: Number(version.milestoneCount) || 0,
      doneMilestoneCount: Number(version.doneMilestoneCount) || 0,
      awaitingAcceptanceCount: Number(version.awaitingAcceptanceCount) || 0,
      active: version.status === 'active',
      milestones: milestones.filter((milestone) => milestone.versionCode === version.code),
    }, versionContext),
  )
  // currentVersion mirrors the enriched active version (keeping code/name/
  // status/progress for existing consumers); if the state's active version is
  // missing from versions[] it is enriched on its own.
  const activeCode = state.currentVersion ? state.currentVersion.code : null
  const currentVersion = activeCode
    ? versions.find((version) => version.code === activeCode) || enrichVersion({
        code: activeCode,
        name: state.currentVersion.name || activeCode,
        description: text(state.currentVersion.description, 320),
        status: state.currentVersion.status || 'active',
        order: Number(state.currentVersion.order) || 0,
        activatedAt: state.currentVersion.activatedAt || null,
        createdAt: state.currentVersion.createdAt || null,
        releasedAt: state.currentVersion.releasedAt || null,
        progress: state.currentVersion.progress || { done: 0, total: 0 },
        milestoneCount: Number(state.currentVersion.milestoneCount) || 0,
        doneMilestoneCount: Number(state.currentVersion.doneMilestoneCount) || 0,
        awaitingAcceptanceCount: Number(state.currentVersion.awaitingAcceptanceCount) || 0,
        active: (state.currentVersion.status || 'active') === 'active',
        milestones: milestones.filter((milestone) => milestone.versionCode === activeCode),
      }, versionContext)
    : null
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    project: { id: options.projectId || null, name: state.board.project || text(root.split(/[\\/]/).pop(), 120) || 'project' },
    branch: branchContext.branch,
    repositories: branchContext.repositories,
    revision: state.board.revision,
    counts: state.counts,
    workStartedAt,
    summary: {
      doing: countOf('doing'),
      staleDoing: tasks.filter((task) => task.stale).length,
      tasks: tasks.length,
      milestones: milestones.filter((item) => item.code !== 'default').length,
      versions: versions.length,
      activeVersion: state.currentVersion ? state.currentVersion.code : null,
      recentDone: tasks.filter((task) => task.group === 'done' && !task.historicalDone).length,
      historicalDone: tasks.filter((task) => task.historicalDone).length,
    },
    versions,
    currentVersion,
    milestones,
    tasks,
    decisions,
    progressFeed,
    awaitingDecision,
    replyCommon,
    // T-0381 (R20): pinned templates — exists+lines only. The templates file
    // PATH must never enter the API payload (workspace-path leak boundary).
    bossTemplates: (function () {
      const templates = readBossTemplates(root)
      return { exists: templates.exists, lines: templates.lines }
    })(),
    branchGraph,
    bossInbox: readInboxProjection(root, state.board.tasks),
  }
}

/** Validate a registry entry then read the project fresh. */
export async function loadProgressView(entry, options = {}) {
  const pathState = options.validated || await validateProjectEntry(entry)
  if (!pathState.valid) {
    const error = new Error(pathState.reason)
    error.code = 'PROJECT_PATH_INVALID'
    throw error
  }
  const root = pathState.root
  const config = configFor(root, {})
  config.store = { ...config.store, path: entry.board }
  return buildProgressView(root, config, { projectId: entry.id, history: options.history, lang: options.lang })
}
