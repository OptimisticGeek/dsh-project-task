/** Read-only progress projection for the live right-sidebar page. */
import { configFor } from './config.js'
import { getState, reclaimStaleTasks } from './service.js'
import { storeFor } from './store.js'
import { gitBranchContext } from './git.js'
import { validateProjectEntry } from './global-config.js'
import { deliberateUpdatesFor, lastDeliberateActivityAt } from './deliberate-activity.js'
import { shortSession } from './actor.js'
import { meaningfulVersion } from './delivery-format.js'
import { readGitRepoState, readGitTaskStates } from './database.js'

// Lazy lease maintenance is a write-side sweep; throttle it per root so read-only
// polling does not pay for it on every request (30s cadence).
const reclaimAt = new Map()
const RECLAIM_INTERVAL_MS = 30000

const text = (value, max = 600) => {
  const clean = typeof value === 'string' ? value.trim() : ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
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

const TIMELINE_STATE_RANK = { orphaned: 0, tracked: 1, local_main_only: 2, unknown: 3, mainline: 4 }

function timelineBranchOf(task, snapshot, repoSnapshot) {
  const mainName = (repoSnapshot && repoSnapshot.defaultBranch) || String((snapshot && snapshot.mainRef) || '').replace(/^refs\/(heads|remotes\/[^/]+)\//, '') || 'main'
  if (snapshot && (snapshot.localMainContains === true || snapshot.remoteMainContains === true)) return mainName
  const recorded = String((snapshot && snapshot.sourceBranch) || task.doneBranch || '').trim()
  if (recorded) return recorded
  const active = snapshot && Array.isArray(snapshot.activeBranches) ? snapshot.activeBranches.filter(Boolean) : []
  return active[0] || null
}

/**
 * Read-only merge-status timeline for completed deliveries. Data comes from
 * the background SQLite snapshots plus the task's own receipt; progress polls
 * never launch git. Items are ordered by action severity first (orphaned,
 * tracked, local main only, unknown, then merged) and newest completion first.
 */
function branchTimelineOf(tasks, repoSnapshot, gitStates, nowMs, staleMs) {
  const counts = { mainline: 0, local_main_only: 0, tracked: 0, orphaned: 0, unknown: 0 }
  const items = []
  for (const task of tasks) {
    if (task.group !== 'done' || task.role === 'container') continue
    const snapshot = gitStates.get(task.id) || null
    if (!snapshot && !task.doneBranch) continue
    let state = snapshot && snapshot.state ? String(snapshot.state) : 'unknown'
    if (!Object.prototype.hasOwnProperty.call(counts, state)) state = 'unknown'
    counts[state] += 1
    const commit = snapshot && snapshot.deliveredCommit ? String(snapshot.deliveredCommit) : null
    items.push({
      id: task.id,
      title: task.title,
      state,
      branch: timelineBranchOf(task, snapshot, repoSnapshot),
      commit,
      version: task.doneVersionLabel || meaningfulVersion(task.doneVersion || null),
      doneAt: task.doneAt || null,
      checkedAt: snapshot && snapshot.checkedAt ? snapshot.checkedAt : null,
      riskSince: snapshot && snapshot.riskSince ? snapshot.riskSince : null,
      alertTaskId: snapshot && snapshot.alertTaskId ? snapshot.alertTaskId : null,
      milestoneCode: task.milestoneCode || 'default',
      milestoneName: task.milestoneName || null,
      stageCode: task.stageCode || 'default',
      stageName: task.stageName || null,
      holder: task.holder || null,
      holderLabel: task.holderLabel || null,
      holderSession: task.holderSession || null,
      doneBy: task.doneBy || null,
      claimedBy: task.claimedBy || null,
      archived: task.archived === true,
      historicalDone: task.historicalDone === true,
    })
  }
  items.sort((left, right) => {
    const rank = TIMELINE_STATE_RANK[left.state] - TIMELINE_STATE_RANK[right.state]
    if (rank) return rank
    const at = timeMs(right.doneAt) || 0
    const bt = timeMs(left.doneAt) || 0
    if (at !== bt) return at - bt
    return String(left.id).localeCompare(String(right.id))
  })
  const scannedAt = repoSnapshot && repoSnapshot.scannedAt ? repoSnapshot.scannedAt : null
  const scannedMs = timeMs(scannedAt)
  const repo = repoSnapshot ? {
    defaultBranch: repoSnapshot.defaultBranch || null,
    remoteName: repoSnapshot.remoteName || null,
    scannedAt,
    stale: scannedMs === null || nowMs - scannedMs > staleMs,
    scanOk: repoSnapshot.scanOk === true,
  } : null
  return { repo, counts: { total: items.length, ...counts }, items }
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
  const state = await getState(root, config, { cwd: root })
  const branchContext = gitBranchContext(root)
  // Read the full project history so an actively updated task never loses its
  // earlier deliberate updates merely because other tasks produced 200 events.
  const log = options.history || await storeFor(root, config).readHistoryLog().catch(() => [])
  const history = options.history ? log : [...log].reverse()
  const startTimes = state.board.tasks.map((task) => timeMs(task.claimedAt)).filter((value) => value !== null)
  const workStartedAtMs = startTimes.length ? Math.max(...startTimes) : null
  const workStartedAt = workStartedAtMs === null ? null : new Date(workStartedAtMs).toISOString()
  const milestones = state.milestones.map((milestone) => ({
    code: milestone.code,
    name: milestone.name || milestone.code,
    description: text(milestone.description, 320),
    status: milestone.status || 'active',
    effectiveStatus: milestone.effectiveStatus || milestone.status || 'active',
    progress: milestone.progress || { done: 0, total: 0 },
    active: state.board.tasks.some((task) => task.status === 'doing' && task.milestoneCode === milestone.code),
    order: milestone.order || 0,
    createdAt: milestone.createdAt || '',
    updatedAt: milestone.updatedAt || '',
  }))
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
        milestoneName: task.milestoneName || '默认',
        stageCode: task.stageCode || 'default',
        stageName: task.stageName || '未分类',
        branch: task.branch || null,
        branchSource: task.branchSource || 'unbound',
        doneBranch: task.doneBranch || null,
        doneAt: task.doneAt || null,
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
        reason: group === 'blocked' ? text((((task.context || {}).openLoops) || []).slice(-1)[0]?.text, 200) || null : null,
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
          milestoneName: text(task.milestoneName, 80) || '默认',
        }))
    })
    .sort((left, right) => String(right.at || '').localeCompare(String(left.at || '')))
    .slice(0, 20)
  const repoSnapshot = readGitRepoState(root)
  const gitStates = new Map(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
  const branchTimeline = branchTimelineOf(tasks, repoSnapshot, gitStates, Number(options.nowMs) || Date.now(), Number(options.gitStaleMs) || 15 * 60 * 1000)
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
      recentDone: tasks.filter((task) => task.group === 'done' && !task.historicalDone).length,
      historicalDone: tasks.filter((task) => task.historicalDone).length,
    },
    milestones,
    tasks,
    decisions,
    branchTimeline,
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
