/**
 * Git branch/worktree bookkeeping only.
 *
 * This module deliberately never creates branches, worktrees or merge commits.
 * The DSH Agent performs git operations through its normal shell tools after
 * reading the task-mode prompt; ptask records the resulting branch, directory,
 * merge commit and cleanup flags so the shared ledger and progress page can
 * show the true state. Read-only branch detection uses files, not git commands.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { findRepoRoot } from './actor.js'
import { currentGitBranch } from './git.js'
import { TodoError, fail, nowIso } from './model.js'
import { storeFor } from './store.js'

function taskOf(board, id) {
  const task = board.tasks.find((candidate) => candidate.id === String(id))
  if (!task) fail('NOT_FOUND', `没有任务 ${id}`)
  return task
}

function slugOf(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
}

/** Deterministic planned task branch: ptask/<task-id>-<short-ascii-slug>. */
export function taskBranchName(task) {
  const slug = slugOf(task.title)
  return `ptask/${task.id.toLowerCase()}${slug ? `-${slug}` : ''}`
}

export function worktreesRootFor(repo, explicit) {
  if (explicit) return path.resolve(String(explicit))
  if (process.env.PTASK_WORKTREE_ROOT) return path.resolve(process.env.PTASK_WORKTREE_ROOT)
  return path.join(path.dirname(repo), `${path.basename(repo)}-worktrees`)
}

/** Plan the branch/path an Agent should create with its own git tools. */
export function planTaskWorktree(root, task, options = {}) {
  const repo = findRepoRoot(root) || root
  const baseBranch = String(options.base || currentGitBranch(repo) || '').trim()
  const branch = String(options.branch || taskBranchName(task)).trim()
  const worktreePath = path.join(worktreesRootFor(repo, options.dir), task.id)
  return { branch, baseBranch, worktreePath }
}

/**
 * Record a worktree the Agent has already created. No git command runs here;
 * existence of the checkout is checked as a guard against recording a plan.
 */
export async function recordTaskWorktree(root, config, id, options = {}) {
  const store = storeFor(root, config)
  const board = await store.read()
  const existing = taskOf(board, id)
  if (existing.status === 'done' || existing.status === 'cancelled') fail('CONFLICT', `${existing.id} 已结束，不能在当前状态登记新 worktree`)
  if (existing.parentId || board.tasks.some((task) => task.parentId === existing.id)) fail('CONFLICT', `${existing.id} 是父任务/容器，只能为可执行叶子任务登记 worktree`)
  const branch = String(options.branch || '').trim()
  const directory = options.path ? path.resolve(String(options.path)) : ''
  const base = String(options.base || '').trim()
  if (!branch || !directory || !base) fail('INVALID', 'worktree record 需要 --branch、--path 和 --base；git 操作由 Agent 自己执行')
  if (branch === base) fail('INVALID', '任务分支不能与集成分支相同')
  if (!existsSync(path.join(directory, '.git'))) fail('NOT_FOUND', `目标目录不是已创建的 git 工作树：${directory}。请由 Agent 先执行 git worktree add，再登记`)
  if (existing.worktreePath && path.resolve(existing.worktreePath) !== directory) fail('CONFLICT', `${existing.id} 已登记其他工作树：${existing.worktreePath}`)
  await store.mutate('worktree_record', String(options.by || 'ptask'), (draft) => {
    const task = taskOf(draft, id)
    // Only an actual isolated checkout is associated with a branch; ordinary
    // tasks are never bound merely because git happened to be checked out.
    task.branch = branch
    task.branchSource = 'worktree'
    task.worktreePath = directory
    task.worktreeBase = base
    task.mergedInto = null; task.mergedAt = null; task.mergeCommit = null
    task.awaitingMerge = null
    task.updatedAt = nowIso()
    return { changedTasks: [task.id] }
  })
  return { ok: true, action: 'worktree_record', taskId: existing.id, branch, path: directory, base }
}

/** Read-only status of recorded branches/worktrees; never invokes git. */
export async function worktreeStatus(root, config) {
  const board = await storeFor(root, config).read()
  const repo = findRepoRoot(root) || root
  const tasks = board.tasks.filter((task) => task.worktreePath || task.mergedInto).map((task) => ({
    id: task.id, title: task.title, status: task.status, branch: task.branch || null, base: task.worktreeBase || null,
    path: task.worktreePath || null, exists: task.worktreePath ? existsSync(path.join(task.worktreePath, '.git')) : false,
    mergedInto: task.mergedInto || null, mergedAt: task.mergedAt || null, mergeCommit: task.mergeCommit || null,
    awaitingMerge: task.awaitingMerge || null,
  }))
  return { ok: true, repo, integrationBranch: currentGitBranch(repo), root: worktreesRootFor(repo), tasks }
}

/**
 * Record a merge and optional cleanup that the Agent already performed with git.
 * `commit` is the merge commit reported by the Agent; `into` defaults to the
 * recorded integration branch. Missing commit is rejected so an unverified
 * merge cannot silently enter the ledger.
 */
export async function recordTaskMerged(root, config, id, options = {}) {
  const store = storeFor(root, config)
  const board = await store.read()
  const task = taskOf(board, id)
  if (!task.mergedInto && !task.worktreeBase) fail('INVALID', `${id} 没有登记过任务分支/集成分支`)
  if (task.mergedAt) return { ok: true, alreadyRecorded: true, taskId: id, branch: task.branch, mergedInto: task.mergedInto, mergeCommit: task.mergeCommit }
  const commit = String(options.commit || '').trim()
  if (!/^[0-9a-f]{7,64}$/i.test(commit)) fail('INVALID', '记录合并需要 Agent 提供 --commit <合并提交哈希>')
  const into = String(options.into || task.worktreeBase || '').trim()
  if (!into) fail('INVALID', '缺少集成分支')
  const cleanupWorktree = options.worktreeRemoved === true
  const cleanupBranch = options.branchDeleted === true
  await store.mutate('worktree_merged', String(options.by || 'ptask'), (draft) => {
    const target = taskOf(draft, id)
    target.mergedInto = into
    target.mergedAt = nowIso()
    target.mergeCommit = commit
    // The merge obligation is discharged: clear any awaiting-merge registration.
    target.awaitingMerge = null
    if (cleanupWorktree) target.worktreePath = null
    if (cleanupBranch) {
      target.branch = null
      target.branchSource = 'unbound'
    }
    target.updatedAt = nowIso()
    return { changedTasks: [id] }
  })
  const after = await store.read()
  const updated = taskOf(after, id)
  return {
    ok: true, action: 'worktree_mark_merged', taskId: id, branch: task.branch || null, mergedInto: into, mergeCommit: commit,
    worktreeRemoved: cleanupWorktree, branchDeleted: cleanupBranch,
    remainingWorktree: updated.worktreePath || null, remainingBranch: updated.branch || null,
  }
}

/** Record that the Agent removed a clean worktree and/or merged branch after checking. */
export async function recordWorktreeCleaned(root, config, id, options = {}) {
  const store = storeFor(root, config)
  const board = await store.read()
  const task = taskOf(board, id)
  if (!task.mergedAt) fail('CONFLICT', `${id} 尚未记录合并，不能记录为已清理`)
  await store.mutate('worktree_cleanup', String(options.by || 'ptask'), (draft) => {
    const target = taskOf(draft, id)
    if (options.worktreeRemoved !== false) target.worktreePath = null
    if (options.branchDeleted !== false) {
      target.branch = null
      target.branchSource = 'unbound'
    }
    target.updatedAt = nowIso()
    return { changedTasks: [id] }
  })
  return { ok: true, action: 'worktree_cleanup_record', taskId: id }
}

export function errorCodeOf(error) { return error instanceof TodoError ? error.code : 'IO_ERROR' }
