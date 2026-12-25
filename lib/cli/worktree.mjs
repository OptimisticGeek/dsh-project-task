/** Record branch/worktree/merge facts after the DSH Agent performs git itself. */
import { TodoError } from '../model.js'
import { write, writeJson } from './output.mjs'
import { bool, one } from './args.mjs'
import { recordTaskWorktree, recordTaskMerged, recordWorktreeCleaned, worktreeStatus } from '../worktrees.js'
import { auditBranches, formatBranchAudit, readBranchAuditCache, writeBranchAuditCache } from '../branch-audit.js'

function out(flags, value, human) {
  if (bool(flags.json)) writeJson(value)
  else write(human || JSON.stringify(value, null, 2))
}

export async function worktreeCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'status'
  const id = ctx.positional && ctx.positional[1]
  if (action === 'status' || action === 'list') {
    const state = await worktreeStatus(ctx.root, ctx.config)
    // T-0321: ride along the cached branch audit (never runs git inline here).
    const cached = ctx.config.branchAudit?.enabled === false ? null : await readBranchAuditCache(ctx.root, ctx.config)
    const audit = cached?.fresh ? cached.data : null
    const humanLines = [`集成分支 ${state.integrationBranch || '（detached）'} · 工作树根 ${state.root}`, ...state.tasks.map((task) => `${task.id} ${task.status} · ${task.branch || '—'} → ${task.mergedInto || task.base || '—'} · ${task.path || (task.mergedAt ? `已合并 ${String(task.mergeCommit).slice(0, 8)}` : '—')}${task.awaitingMerge ? ` · ⚠ 等待合并（${task.awaitingMerge.owner}，截止 ${task.awaitingMerge.due}）` : ''}`)]
    humanLines.push(
      audit
        ? `分支审计（缓存 ${audit.generatedAt}）：红 ${audit.summary.bySeverity.red} / 橙 ${audit.summary.bySeverity.orange} / 黄 ${audit.summary.bySeverity.yellow}；明细 ptask worktree audit`
        : '分支审计缓存不可用或已过期：运行 ptask worktree audit（或 ptask doctor）刷新',
    )
    out(flags, { ...state, branchWarnings: audit ? audit.warnings : null, branchAuditGeneratedAt: audit?.generatedAt || null }, humanLines.join('\n'))
    return
  }
  if (action === 'audit') {
    // T-0321: the explicit refresh point. Read-only git scan; caches the result
    // for status/closeout/doctor. --no-cache forces a fresh scan.
    const force = bool(flags['no-cache'])
    const cached = await readBranchAuditCache(ctx.root, ctx.config)
    const fromCache = cached.fresh && !force
    const audit = fromCache ? cached.data : await auditBranches(ctx.root, ctx.config)
    if (!fromCache && audit?.ok) await writeBranchAuditCache(ctx.root, audit)
    if (bool(flags.json)) writeJson({ ok: audit?.ok !== false, action: 'worktree_audit', cached: fromCache, cacheFile: cached.file, ...audit })
    else write(formatBranchAudit(audit))
    return
  }
  if (action === 'record') {
    if (!id) throw new TodoError('INVALID', 'worktree record 需要任务编号。请由 Agent 先用 git worktree add 创建，再登记结果')
    const result = await recordTaskWorktree(ctx.root, ctx.config, id, {
      branch: one(flags.branch) || undefined, base: one(flags.base) || one(flags.from) || undefined,
      path: one(flags.path) || undefined, by: ctx.actor,
    })
    out(flags, result, `已登记 ${result.taskId} 的工作树 ${result.path}（分支 ${result.branch}，基于 ${result.base}）；git 操作由 Agent 执行`)
    return
  }
  if (action === 'mark-merged') {
    if (!id) throw new TodoError('INVALID', 'worktree mark-merged 需要任务编号')
    const result = await recordTaskMerged(ctx.root, ctx.config, id, {
      into: one(flags.into) || undefined, commit: one(flags.commit) || undefined,
      worktreeRemoved: bool(flags['worktree-removed']) || bool(flags.cleaned),
      branchDeleted: bool(flags['branch-deleted']) || bool(flags.cleaned), by: ctx.actor,
    })
    out(flags, result, result.alreadyRecorded ? `${id} 已记录合并到 ${result.mergedInto}（${String(result.mergeCommit).slice(0, 8)}）` : `已登记 ${id} 合入 ${result.mergedInto}，合并提交 ${String(result.mergeCommit).slice(0, 8)}；工作树清理=${result.worktreeRemoved}，分支清理=${result.branchDeleted}`)
    return
  }
  if (action === 'cleanup-record') {
    if (!id) throw new TodoError('INVALID', 'worktree cleanup-record 需要任务编号')
    const result = await recordWorktreeCleaned(ctx.root, ctx.config, id, { worktreeRemoved: !bool(flags['worktree-kept']), branchDeleted: !bool(flags['branch-kept']), by: ctx.actor })
    out(flags, result, `已登记 ${id} 的工作树/分支清理结果（git 清理由 Agent 执行）`)
    return
  }
  if (['create', 'merge', 'cleanup', 'dispatch'].includes(action)) throw new TodoError('INVALID', `worktree ${action} 已移除：ptask 不再直接执行 git。请由 Agent 用 git 完成操作，再用 worktree record / mark-merged / cleanup-record 登记`)
  throw new TodoError('INVALID', `未知 worktree 子命令：${action}。可用：status/audit/record/mark-merged/cleanup-record`)
}
