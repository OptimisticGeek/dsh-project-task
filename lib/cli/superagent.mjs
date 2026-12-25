/** CLI for the SuperAgent multi-main-session dispatch ledger. */
import { TodoError } from '../model.js'
import { one, bool } from './args.mjs'
import { write, writeJson } from './output.mjs'
import { dispatchTask, startDispatch, reportDispatch, collectDispatch, fallbackDispatch, markDispatchConflict, superagentStatus } from '../superagent.js'

function emit(flags, value, human) { if (bool(flags.json)) writeJson(value); else write(human || JSON.stringify(value, null, 2)) }

export async function superagentCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'status'
  const arg = ctx.positional && ctx.positional[1]
  if (action === 'status') {
    const state = await superagentStatus({ root: ctx.root })
    const lines = [`SuperAgent 派工：${state.dispatches.length} 条`, ...state.dispatches.slice(-20).map((d) => `${d.id} ${d.status} · ${d.taskId} ${d.taskTitle} · ${d.branch} · ${d.worktreePath}`)]
    emit(flags, state, lines.join('\n')); return
  }
  if (action === 'dispatch') {
    if (!arg) throw new TodoError('INVALID', 'superagent dispatch 需要任务编号')
    const result = await dispatchTask(ctx.root, ctx.config, arg, { dir: one(flags.dir) || undefined, base: one(flags.base) || undefined, by: ctx.actor })
    emit(flags, result, `已派工 ${result.dispatch.id} → ${result.dispatch.taskId}《${result.dispatch.taskTitle}》\n分支 ${result.dispatch.branch} · 工作树 ${result.dispatch.worktreePath}\n并发 ${result.capacity.used}/${result.capacity.max}\n\n${result.assignment}`); return
  }
  if (action === 'start') {
    if (!arg) throw new TodoError('INVALID', 'superagent start 需要派工编号')
    const result = await startDispatch(arg, { sessionId: one(flags.session) || process.env.DSH_SESSION_ID || undefined })
    emit(flags, result, `主会话已接手 ${result.dispatch.id}（${result.dispatch.taskId}），工作目录 ${result.dispatch.worktreePath}`); return
  }
  if (action === 'report') {
    if (!arg) throw new TodoError('INVALID', 'superagent report 需要派工编号')
    const result = await reportDispatch(arg, { status: String(one(flags.status) || ''), summary: String(one(flags.summary) || '') })
    emit(flags, result, `派工 ${result.dispatch.id} 报告：${result.dispatch.status} — ${result.dispatch.report.summary}`); return
  }
  if (action === 'collect') {
    if (!arg) throw new TodoError('INVALID', 'superagent collect 需要派工编号')
    const result = await collectDispatch(ctx.root, ctx.config, arg, { commit: one(flags.commit) || undefined, into: one(flags.into) || undefined, merge: bool(flags.merge) || undefined })
    const pending = result.dispatch.holdReason === 'task-not-done' ? '等待任务验收/完成后再合并' : result.dispatch.holdReason === 'agent-must-merge' ? '等待 Agent 执行合并并登记提交' : '等待显式合并'
    emit(flags, result, result.ok ? `已收集 ${result.dispatch.id}：${result.dispatch.status}${result.dispatch.mergeCommit ? `，合并提交 ${String(result.dispatch.mergeCommit).slice(0, 8)}` : `（${pending}）`}${result.gitAction ? `\n${result.gitAction.instruction}` : ''}` : `收集 ${result.dispatch.id} 失败：${result.error.message}`)
    if (!result.ok) process.exitCode = 1
    return
  }
  if (action === 'fallback') {
    if (!arg) throw new TodoError('INVALID', 'superagent fallback 需要派工编号')
    const result = await fallbackDispatch(arg, { reason: String(one(flags.reason) || '') })
    emit(flags, result, result.instruction); return
  }
  if (action === 'conflict') {
    if (!arg) throw new TodoError('INVALID', 'superagent conflict 需要派工编号')
    const result = await markDispatchConflict(arg, { reason: String(one(flags.reason) || '') })
    emit(flags, result, `已记录 ${result.dispatch.id} 的合并冲突；保留任务工作树并暂停自动合并：${result.dispatch.error}`); return
  }
  throw new TodoError('INVALID', `未知 superagent 子命令：${action}。可用：status/dispatch/start/report/collect/fallback/conflict`)
}
