/**
 * `ptask inbox` — the boss instruction channel (4.9 delegation, task 4).
 * list (default) / ack / done over docs/ptask/BOSS-INBOX.md.
 */
import { TodoError } from '../model.js'
import { write, writeJson } from './output.mjs'
import { bool, one } from './args.mjs'
import { bossInboxPath, listInbox, updateInbox } from '../boss-inbox.js'

export async function inboxCommand(ctx, flags) {
  const fileFlag = one(flags.file)
  const file = fileFlag && fileFlag !== true ? String(fileFlag) : undefined
  // CORE routing: ctx.positional is the arg list after `inbox` (no prepended
  // action, unlike the task-domain short verbs).
  const sub = (ctx.positional && ctx.positional[0]) || 'list'

  if (sub === 'list' || sub === 'ls') {
    const listed = listInbox(ctx.root, { file })
    if (bool(flags.json)) {
      writeJson(listed)
      return
    }
    if (!listed.exists) {
      write(
        [
          `未找到老板指令文件：${listed.file}`,
          '老板可直接编辑该文件追加指令（每行一条，支持 - / * / 1. 列表，# 标题与空行忽略）。',
          'agent 在每轮开始/恢复与重要检查点运行 ptask inbox，未读指令最高优先级响应。',
        ].join('\n'),
      )
      return
    }
    write(`老板指令（${listed.file}）：共 ${listed.items.length} 条 · 未读 ${listed.unread} · 已读 ${listed.acked} · 已完成 ${listed.done}`)
    for (const item of listed.items) {
      const mark = item.status === 'unread' ? '⚠ 未读' : item.status === 'acked' ? '已读' : '✓ 完成'
      write(`  ${item.n}. [${mark}] ${item.text}${item.task ? ` → ${item.task}` : ''}`)
    }
    if (listed.unread) {
      write('⚠ 存在未读老板指令：最高优先级响应——能立即执行的执行并建任务跟踪，需决策的按请示规则处理；处理后 ptask inbox ack <编号|--all> / inbox done <编号>。')
    }
    return
  }

  if (sub === 'ack' || sub === 'done') {
    const positionalSelector = ctx.positional && ctx.positional[1]
    const selector = positionalSelector && positionalSelector !== true ? String(positionalSelector) : bool(flags.all) ? 'all' : null
    if (!selector) throw new TodoError('INVALID', `inbox ${sub} 需要编号、--all 或文本子串，例如 ptask inbox ${sub} 3 / ptask inbox ${sub} --all`)
    // R3: --task records which task handled the instruction (boss loop closure).
    const result = await updateInbox(ctx.root, selector, sub, { file, task: one(flags.task) })
    if (bool(flags.json)) writeJson(result)
    else write(
      `已${sub === 'ack' ? '标记已读' : '标记完成'}：${result.updated.map((n) => `#${n}`).join('、')}（共 ${result.count} 条）` +
        (result.task ? ` · 承接任务 ${result.task}` : ''),
    )
    return
  }

  throw new TodoError('INVALID', `未知 inbox 子命令：${sub}（list/ack/done）。默认路径 ${bossInboxPath(ctx.root)}，可用 --file 覆盖`)
}
