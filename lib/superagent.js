/**
 * SuperAgent coordinator ledger: one orchestration record per dispatched task.
 *
 * A dispatch is the durable contract between the coordinator main Session and
 * one independent lead Session (a separate visible DSH main Session), never a
 * child subagent. Each dispatch owns a task branch/worktree; reports and merge
 * outcomes are persisted so another session can resume after interruption.
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fail } from './model.js'
import { writeAtomic } from './fs-store.js'
import { getState } from './service.js'
import { projectPolicy } from './leader-policy.js'
import { planTaskWorktree } from './worktrees.js'

const ACTIVE = ['queued', 'running', 'ready', 'merge_conflict', 'awaiting_merge']

export function superagentPath(env = process.env) {
  return env.PTASK_SUPERAGENT_STATE || path.join(os.homedir(), '.config', 'ptask', 'superagent.json')
}

function readState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && parsed.version === 1 && Array.isArray(parsed.dispatches)) return parsed
  } catch (error) {
    if (error.code !== 'ENOENT') fail('PARSE_ERROR', `SuperAgent 派工台账无法读取：${error.message}`)
  }
  return { version: 1, nextId: 1, dispatches: [] }
}

async function writeState(file, state) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`)
}

function findDispatch(state, id) {
  const item = state.dispatches.find((entry) => entry.id === String(id).toUpperCase())
  if (!item) fail('NOT_FOUND', `没有派工 ${id}`)
  return item
}

export function assignmentText(record) {
  return [
    `你是 SuperAgent 派发的主代理，只负责交付任务 ${record.taskId}《${record.taskTitle}》。`,
    `计划独立工作目录：${record.worktreePath}`,
    `计划任务分支：${record.branch}；集成分支：${record.baseBranch}（由 SuperAgent 先用自己的 git 工具创建并登记；未经授权不要直接修改主工作树或其他任务目录）`,
    `交付目标与验收：${record.taskBrief || '按 ptask 任务记录完成并验证'}`,
    `SuperAgent 先执行 git worktree add -b <任务分支> <工作目录> <集成分支>，成功后运行 ptask worktree record ${record.taskId} --branch <任务分支> --path <工作目录> --base <集成分支>。主代理在任务工作目录运行 ptask superagent start ${record.id} --session <当前会话ID>；按 ptask 规则实际执行并写回进度/证据。`,
    `达到验收标准后先用带真实证据的 ptask done 完成任务，再运行 ptask superagent report ${record.id} --status ready --summary "<交付摘要>"。不要自行合并集成分支、切换其他任务分支或联系用户。`,
  ].join('\n')
}

/** Create one durable assignment and its isolated branch/worktree. */
export async function dispatchTask(root, config, id, options = {}) {
  const file = options.stateFile || superagentPath()
  const policyFile = options.policyFile
  const policy = projectPolicy(root, { file: policyFile })
  if (!policy.superAgent?.enabled) fail('FORBIDDEN', 'SuperAgent 尚未启用：请先在「插件 → 任务」的 SuperAgent 配置中启用')
  if (options.bypassPolicy !== true) {
    const ready = await getState(root, config, { cwd: root })
    const task = ready.board.tasks.find((entry) => entry.id === String(id))
    if (!task) fail('NOT_FOUND', `没有任务 ${id}`)
    if (!task.isReady) fail('NOT_READY', `${id} 尚不可派发：只派发无持有者且硬依赖/前置已满足的叶子任务`)
  }
  const state = readState(file)
  const running = state.dispatches.filter((entry) => ACTIVE.includes(entry.status))
  const limit = policy.limits.maxParallel
  if (running.length >= limit) fail('CAPACITY', `SuperAgent 并发主会话上限 ${limit} 已满；先收集/完成已有派工`)
  const board = await getState(root, config, { cwd: root })
  const task = board.board.tasks.find((entry) => entry.id === String(id))
  if (!task) fail('NOT_FOUND', `没有任务 ${id}`)
  if (state.dispatches.some((entry) => entry.taskId === task.id && ACTIVE.includes(entry.status))) fail('CONFLICT', `${task.id} 已有活动派工`)
  // Plan only. The DSH Agent executes git itself from the task-mode prompt;
  // ptask records the worktree once the Agent has created it.
  const tree = planTaskWorktree(root, task, { dir: options.dir, base: options.base })
  const at = new Date().toISOString()
  const record = {
    id: `SA-${String(state.nextId).padStart(4, '0')}`,
    root, projectName: task.milestoneName || board.board.project || path.basename(root),
    taskId: task.id, taskTitle: task.title, taskBrief: task.notes || task.context?.goal || '',
    milestoneCode: task.milestoneCode || null, milestoneName: task.milestoneName || null,
    branch: tree.branch, baseBranch: tree.baseBranch, worktreePath: tree.worktreePath,
    status: 'queued', worktreeRegistered: false, createdAt: at, updatedAt: at, attempts: 0, ownerSession: null,
    report: null, mergeCommit: null, error: null,
  }
  state.dispatches.push(record); state.nextId += 1
  await writeState(file, state)
  return {
    ok: true, action: 'superagent_dispatch', dispatch: record, assignment: assignmentText(record), capacity: { used: running.length + 1, max: limit },
    gitAction: { kind: 'create-worktree', branch: record.branch, path: record.worktreePath, base: record.baseBranch, by: 'SuperAgent Agent 使用自己的 shell/git 工具执行，不由 ptask 直接运行 git' },
  }
}

/** Mark a dispatch creation failure according to the explicitly chosen fallback policy. */
export async function fallbackDispatch(id, options = {}) {
  const file = options.stateFile || superagentPath(); const state = readState(file); const item = findDispatch(state, id)
  if (item.status !== 'queued') fail('CONFLICT', `${item.id} 当前状态 ${item.status}，只有尚未开工的 queued 派工可回退当前会话`)
  const policy = projectPolicy(item.root, { file: options.policyFile })
  if (policy.superAgent.onFailure !== 'fallback-current') fail('FORBIDDEN', `本项目 onFailure=${policy.superAgent.onFailure}；只有用户选择 fallback-current（回退到当前会话继续）时才可回退当前会话`)
  const reason = String(options.reason || '').trim()
  if (!reason) fail('INVALID', 'fallback 需要具体失败原因 --reason')
  item.status = 'fallback_current'; item.error = reason.slice(0, 1000); item.updatedAt = new Date().toISOString()
  await writeState(file, state)
  return {
    ok: true, action: 'superagent_fallback', dispatch: item,
    instruction: `按用户配置 onFailure=fallback-current，由当前协调主会话直接接手 ${item.taskId}《${item.taskTitle}》，不另开主会话或子代理，也不占用独立任务工作树。请先检查主工作树干净、位于集成分支 ${item.baseBranch}；然后运行 ptask start ${item.taskId}，在当前会话实际完成、验证、写回进度和 done。`,
  }
}

export async function startDispatch(id, options = {}) {
  const file = options.stateFile || superagentPath(); const state = readState(file); const item = findDispatch(state, id)
  if (item.status === 'running') return { ok: true, dispatch: item }
  if (item.status !== 'queued' && item.status !== 'failed' && item.status !== 'blocked') fail('CONFLICT', `${item.id} 当前状态 ${item.status}，不能开工`)
  if (!existsSync(path.join(item.worktreePath || '', '.git'))) fail('CONFLICT', `${item.id} 的工作树尚未创建或未登记；请由 Agent 执行 git worktree add 后用 ptask worktree record 登记，再 start`)
  item.status = 'running'; item.ownerSession = options.sessionId ? String(options.sessionId) : item.ownerSession || 'main-session'; item.worktreeRegistered = true
  item.updatedAt = new Date().toISOString(); item.error = null
  await writeState(file, state)
  return { ok: true, action: 'superagent_start', dispatch: item }
}

export async function reportDispatch(id, options = {}) {
  const allowed = ['ready', 'blocked', 'failed']
  if (!allowed.includes(options.status)) fail('INVALID', `report --status 只能是 ${allowed.join('/')}`)
  const summary = String(options.summary || '').trim()
  if (!summary) fail('INVALID', 'report 需要交付摘要 --summary')
  const file = options.stateFile || superagentPath(); const state = readState(file); const item = findDispatch(state, id)
  if (item.status !== 'running') fail('CONFLICT', `${item.id} 当前状态 ${item.status}，只有 running 可报告结果`)
  item.status = options.status; item.report = { status: options.status, summary: summary.slice(0, 1000), at: new Date().toISOString() }
  item.updatedAt = item.report.at; await writeState(file, state)
  return { ok: true, action: 'superagent_report', dispatch: item }
}

/** Record a real git merge conflict after the Agent has aborted and preserved the worktree. */
export async function markDispatchConflict(id, options = {}) {
  const reason = String(options.reason || '').trim()
  if (!reason) fail('INVALID', 'conflict 需要冲突路径或原因 --reason')
  const file = options.stateFile || superagentPath(); const state = readState(file); const item = findDispatch(state, id)
  if (!['ready', 'awaiting_merge', 'merge_conflict'].includes(item.status)) fail('CONFLICT', `${item.id} 当前状态 ${item.status}，不能记录合并冲突`)
  item.status = 'merge_conflict'; item.error = reason.slice(0, 1000); item.holdReason = null; item.updatedAt = new Date().toISOString()
  await writeState(file, state)
  return { ok: true, action: 'superagent_conflict', dispatch: item }
}

/** Collect a ready lead's result; optionally merge its branch into the integration branch. */
export async function collectDispatch(root, config, id, options = {}) {
  const file = options.stateFile || superagentPath(); const state = readState(file); const item = findDispatch(state, id)
  if (item.root !== root) fail('CONFLICT', `${item.id} 属于另一个项目，不能在此收集`)
  if (item.status === 'merged') return { ok: true, dispatch: item }
  if (!['ready', 'merge_conflict', 'awaiting_merge'].includes(item.status)) fail('CONFLICT', `${item.id} 当前状态 ${item.status}，只有 ready、awaiting_merge 或已解决冲突的 merge_conflict 可收集`)
  const policy = projectPolicy(root, { file: options.policyFile })
  let result = null
  const wantMerge = options.commit !== undefined || options.merge === true || (policy.superAgent.autoMerge && options.merge !== false)
  const board = await getState(root, config, { cwd: root })
  const taskDone = board.board.tasks.find((entry) => entry.id === item.taskId)?.status === 'done'
  // Merging is mechanical integration of an accepted, completed task. `ready`
  // alone is not completion when acceptance still requires the user.
  if (wantMerge && taskDone && options.commit) {
    const commit = String(options.commit)
    if (!/^[0-9a-f]{7,64}$/i.test(commit)) fail('INVALID', 'collect --commit 需要 Agent 执行合并后得到的提交哈希')
    item.status = 'merged'; item.mergeCommit = commit; item.mergedInto = String(options.into || item.baseBranch); item.updatedAt = new Date().toISOString(); item.error = null; item.holdReason = null
  } else {
    item.status = 'awaiting_merge'
    item.holdReason = !taskDone ? 'task-not-done' : options.commit ? 'invalid-commit' : (policy.superAgent.autoMerge && options.merge !== false ? 'agent-must-merge' : 'merge-not-requested')
    item.updatedAt = new Date().toISOString()
  }
  await writeState(file, state)
  const needsAgentMerge = item.status === 'awaiting_merge' && ['agent-must-merge'].includes(item.holdReason)
  return {
    ok: true, action: 'superagent_collect', dispatch: item, merge: null,
    ...(needsAgentMerge ? { gitAction: {
      kind: 'merge-and-cleanup', branch: item.branch, into: item.baseBranch, worktreePath: item.worktreePath, cleanup: policy.superAgent.cleanupWorktrees,
      instruction: `任务已完成并报告 ready。请由 Agent 在主工作树集成分支 ${item.baseBranch} 上按顺序用 git merge --no-ff 合并 ${item.branch} 并验证；若冲突则 git merge --abort，保留任务工作树并停止后续自动合并。成功后记录 git rev-parse HEAD，按配置在干净时 git worktree remove 和 git branch -d，再运行 ptask worktree mark-merged ${item.taskId} --into ${item.baseBranch} --commit <哈希>${policy.superAgent.cleanupWorktrees ? ' --cleaned' : ''} 和 ptask superagent collect ${item.id} --commit <哈希> 登记结果。ptask 不直接执行这些 git 命令。`,
    } } : {}),
  }
}

export async function superagentStatus(options = {}) {
  const file = options.stateFile || superagentPath(); const state = readState(file)
  const rows = state.dispatches.filter((entry) => !options.root || entry.root === options.root)
  return { ok: true, path: file, counts: Object.fromEntries([...new Set(rows.map((row) => row.status))].map((status) => [status, rows.filter((row) => row.status === status).length])), dispatches: rows }
}

/**
 * Read-only lookup for the done merge gate (T-0316): does this task have an
 * active dispatch whose lifecycle owns the branch merge? A SuperAgent task is
 * done BEFORE the coordinator merges (collect --commit → merged + mark-merged),
 * so the dispatch record — not an awaiting-merge registration — is the merge
 * obligation for dispatched tasks. Never throws on an unreadable state file;
 * the gate then applies normally.
 */
export function activeDispatchFor(root, taskId, options = {}) {
  try {
    const file = options.stateFile || superagentPath(options.env || process.env)
    const state = readState(file)
    return state.dispatches.find((entry) => entry.root === root && entry.taskId === String(taskId) && ACTIVE.includes(entry.status)) || null
  } catch {
    return null
  }
}
