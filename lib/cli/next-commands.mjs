/**
 * 0.5.0 command handlers. They adapt the new 10-command / 35-action surface to
 * the existing core services and helpers; retired commands are never routed.
 */
import { act, getState } from '../service.js'
import { isContainer, sortTasks, TodoError } from '../model.js'
import { renderSummary } from '../view.js'
import { formatAgentSummary } from '../format.js'
import { evaluateCloseout } from '../closeout.js'
import { milestoneHealthWarnings } from '../milestone-health.js'
import { listInbox } from '../boss-inbox.js'
import { bool, list, one } from './args.mjs'
import { write, writeJson } from './output.mjs'
import { taskCommand } from './task.mjs'
import { contextCommand } from './context-cmd.mjs'
import { pingCommand, closeoutCommand } from './commands.mjs'
import { sessionCommand } from './session-cmd.mjs'
import { progressCommand } from './progress.mjs'
import { detailCommand } from './detail.mjs'
import { milestoneCommand, versionCommand } from './org.mjs'
import { inboxCommand } from './inbox.mjs'
import { isFileLedger } from '../ledger/file-ledger.js'

function pick(task) {
  return { id: task.id, title: task.title, status: task.status, priority: task.priority, holder: task.holder, parentId: task.parentId }
}

function leaves(board, status) {
  return sortTasks(board.tasks.filter((task) => task.status === status && !isContainer(task, board.tasks)))
}

async function statusNext(ctx, flags) {
  if (bool(flags.closeout)) return closeoutCommand(ctx, flags)
  if (bool(flags.sessions)) return sessionCommand(ctx, flags, 'list')
  if (bool(flags.links)) return progressCommand({ ...ctx, positional: ['link'] }, flags)

  const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
  const doing = leaves(state.board, 'doing')
  const ready = sortTasks(state.board.tasks.filter((task) => task.isReady === true))
  const next = ready.slice(0, 3)
  const summary = formatAgentSummary(state.board, 2, { ready })
  const milestoneWarnings = milestoneHealthWarnings(state.milestones, state.board.tasks, state.archived)
  let inboxUnread = 0
  try { inboxUnread = listInbox(ctx.root).unread || 0 } catch { /* advisory */ }
  const closeout = evaluateCloseout(state.board)
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'status',
      root: ctx.root,
      actor: ctx.actor,
      actorInfo: ctx.actorInfo,
      session: ctx.session || null,
      revision: state.board.revision,
      counts: state.counts,
      currentVersion: state.currentVersion,
      doing: doing.map(pick),
      ready: ready.map(pick),
      next: next.map(pick),
      summary,
      closeout,
      bossInboxUnread: inboxUnread,
      milestoneWarnings,
    })
    return
  }
  const lines = [summary]
  if (state.currentVersion) {
    const current = state.currentVersion
    lines.push(`当前版本：${current.code}${current.name ? ` ${current.name}` : ''} [${current.status}] 任务 ${current.progress.done}/${current.progress.total}（ptask version list 查看全部版本）`)
  }
  lines.push(`身份：${ctx.actorInfo?.person || ctx.person || '—'}${ctx.actorInfo?.source && ctx.actorInfo.source !== 'fallback' ? `（${ctx.actorInfo.source}）` : ''}${ctx.session ? ` · 会话 ${ctx.session}` : ''}`)
  // `closeout.open/doing/blocked` are task arrays (see evaluateCloseout); the
  // numeric tallies live on `closeout.summary`. Render counts, never the arrays.
  const closeoutCounts = closeout.summary || {
    open: Array.isArray(closeout.open) ? closeout.open.length : Number(closeout.open) || 0,
    doing: Array.isArray(closeout.doing) ? closeout.doing.length : Number(closeout.doing) || 0,
    blocked: Array.isArray(closeout.blocked) ? closeout.blocked.length : Number(closeout.blocked) || 0,
  }
  if (closeout.clear) {
    // T-0544: a clear board with blocked items still owes the user a pointer —
    // "已清零" alone reads as "nothing pending" (confusion observed in real sessions).
    lines.push(closeoutCounts.blocked > 0 ? `收口：台账已清零；${closeoutCounts.blocked} 条 blocked 待拍板（status --closeout 查看）` : '收口：台账已清零')
  } else {
    lines.push(`收口：未清零（待办 ${closeoutCounts.open} · 进行中 ${closeoutCounts.doing} · 阻塞 ${closeoutCounts.blocked}）`)
  }
  // T-0544: review dates past due surface right under the close line.
  const overdueBlocked = (closeout.blocked || []).filter((entry) => entry.overdue)
  if (overdueBlocked.length) {
    lines.push(`⚠ ${overdueBlocked.length} 条 blocked 复核已逾期（${overdueBlocked.map((entry) => entry.id).join('、')}）`)
  }
  if (inboxUnread) lines.push(`⚠ 老板指令 ${inboxUnread} 条未读（ptask inbox 查看）`)
  if (milestoneWarnings.length) lines.push(`里程碑提示：${milestoneWarnings.length} 条（ptask milestone list 查看）`)
  write(lines.join('\n'))
}

async function taskNext(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'list'
  const rest = (ctx.positional || []).slice(1)
  if (action === 'note') {
    const id = one(flags.id) || rest[0]
    if (!id || id === true) throw new TodoError('INVALID', 'task note 需要任务 ID')
    const kind = one(flags.kind) || 'progress'
    if (!['goal', 'decision', 'progress', 'loop'].includes(kind)) {
      throw new TodoError('INVALID', `未知 note 类型：${kind}（可用 goal/decision/progress/loop）`)
    }
    const text = one(flags.text) || rest[1] || ''
    return contextCommand({ ...ctx, positional: [kind, String(id), text] }, flags)
  }
  if (action === 'heartbeat') return pingCommand(ctx, flags)
  if (action === 'dependency') return taskCommand({ ...ctx, positional: ['dep', ...rest] }, flags)
  if (action === 'show' && bool(flags.link)) {
    const id = one(flags.id) || rest[0]
    if (!id || id === true) throw new TodoError('INVALID', 'task show --link 需要任务 ID')
    return detailCommand({ args: ['link', String(id)] }, flags)
  }
  if (action === 'update' && Object.prototype.hasOwnProperty.call(flags, 'archived')) {
    const id = one(flags.id) || rest[0]
    if (!id || id === true) throw new TodoError('INVALID', 'task update --archived 需要任务 ID')
    const archived = bool(flags.archived)
    const result = await act(ctx.root, ctx.config, { action: archived ? 'archive' : 'unarchive', id: String(id), by: ctx.actor, person: ctx.person }, ctx.actor, { cwd: ctx.cwd })
    if (bool(flags.json)) writeJson({ ok: true, action: 'update', archived, message: result.message, warning: result.warning })
    else write(result.message || (archived ? `已归档 ${id}` : `已取消归档 ${id}`))
    return
  }
  if (action === 'start' && bool(flags.takeover)) {
    return taskCommand({ ...ctx, positional: ['takeover', ...rest] }, flags)
  }
  const mapped = action === 'complete' ? 'done' : action
  return taskCommand({ ...ctx, positional: [mapped, ...rest] }, flags)
}

async function versionNext(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'list'
  return versionCommand({ ...ctx, positional: [action, ...(ctx.positional || []).slice(1)] }, flags)
}

async function milestoneNext(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'list'
  const rest = (ctx.positional || []).slice(1)
  // T-0552: `ptask milestone link <code>` — the detail page renders #M-xxxx anchors,
  // but no command produced milestone links before (task show --link rejects M- ids).
  if (action === 'link') {
    const code = one(flags.id) || rest[0]
    if (!code || code === true) throw new TodoError('INVALID', 'milestone link 需要里程碑编号，例如 ptask milestone link M-0008')
    return detailCommand({ args: ['link', String(code)] }, flags)
  }
  if (action === 'update' && Object.prototype.hasOwnProperty.call(flags, 'blocked-by')) {
    // `--blocked-by` is a dependency edge, not a milestone field. Only the
    // dependency operation is supported in this form; other update fields can
    // be sent in a separate call.
    const code = one(flags.code) || rest[0]
    const blocked = list(flags['blocked-by'])
    if (!code || code === true || !blocked.length) throw new TodoError('INVALID', 'milestone update --blocked-by 需要里程碑编码与前置里程碑编码')
    return milestoneCommand({ ...ctx, positional: ['dep', 'add', String(code), String(blocked[0])] }, { ...flags, on: blocked[0] })
  }
  return milestoneCommand({ ...ctx, positional: [action, ...rest] }, flags)
}

async function backupNext(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'export'
  const rest = (ctx.positional || []).slice(1)
  if (action === 'export') {
    const { exportSnapshot } = await import('../snapshot.js')
    const out = await exportSnapshot(ctx.root, ctx.config)
    const target = one(flags.out) || one(flags.file)
    if (target && target !== true) {
      const path = await import('node:path')
      const { writeFileSync } = await import('node:fs')
      const file = path.resolve(ctx.cwd, String(target))
      writeFileSync(file, out.text, 'utf8')
      if (bool(flags.json)) writeJson({ ok: true, action: 'backup_export', file, filename: out.filename, snapshot: out.snapshot })
      else write(`已导出备份：${file}`)
      return
    }
    // The portable backup payload is itself a JSON document; -o/--out lets
    // callers write it to a file, while stdout remains directly importable.
    process.stdout.write(out.text.endsWith('\n') ? out.text : `${out.text}\n`)
    return
  }
  if (action === 'import') {
    const file = one(flags.file) || rest[0]
    if (!file || file === true) throw new TodoError('INVALID', 'backup import 需要备份 JSON 文件路径')
    const { importSnapshotFile } = await import('../snapshot.js')
    const result = await importSnapshotFile(ctx.root, ctx.config, String(file))
    if (bool(flags.json)) writeJson({ ok: true, action: 'backup_import', ...result })
    else write(`已从备份导入：${result.tasks} 条活跃任务、${result.archived} 条归档；输入备份文件保持原样`)
    return
  }
  if (action === 'import-file') {
    // T-0547: task-file backlog import (md/xlsx/json), restored into the backup
    // family — the retired admin surface used to be the only entry point.
    const { importProjectFile } = await import('../service.js')
    const { formatImportReport } = await import('./import-report.mjs')
    const file = one(flags.file) || rest[0]
    if (!file || file === true) throw new TodoError('INVALID', 'backup import-file 需要文件路径（md/xlsx/json 任务清单）')
    const format = one(flags.format)
    const result = await importProjectFile(ctx.root, ctx.config, {
      file: String(file),
      format: format && format !== true ? String(format) : undefined,
      dryRun: bool(flags['dry-run']),
      createOnly: bool(flags['create-only']),
      by: ctx.actor,
    })
    const failed = result.failed || 0
    if (bool(flags.json)) writeJson({ ok: failed === 0, action: 'import_file', ...result })
    else write(formatImportReport(result))
    if (failed > 0) process.exitCode = 1
    return
  }
  throw new TodoError('INVALID', `未知 backup 子命令：${action}（export/import/import-file）`)
}

async function migrateNext(ctx, flags) {
  const sub = String((ctx.positional && ctx.positional[0]) || '')
  if (sub === 'org-v2' || sub === 'version-v0.1.0' || sub === 'default-done') {
    const { migrateCommand } = await import('./migrate.mjs')
    return migrateCommand(ctx, flags)
  }
  if (!sub) {
    // Plain `ptask migrate` must not silently rewrite the ledger of a real
    // project: file-ledger projects are done, legacy global-SQLite projects
    // get the explicit dry-run-then-migrate guidance instead.
    if (isFileLedger(ctx.root)) {
      const message = '已是文件账本（docs/ptask Markdown 为事实源），无需迁移；索引重建运行 ptask index rebuild'
      if (bool(flags.json)) writeJson({ ok: true, action: 'migrate', migrated: false, mode: 'file-ledger', message })
      else write(message)
      return
    }
    const { projectRecordByKey, projectKey } = await import('../database.js')
    const row = projectRecordByKey(projectKey(ctx.root))
    if (row) {
      const message = `项目仍在全局 SQLite（旧主库模式）：${row.name}。当前 CLI 支持文件账本（docs/ptask Markdown 为事实源）；迁移：先 ptask migrate files --dry-run 对账，确认后 ptask migrate files 执行（旧库只读保留并自动备份）`
      if (bool(flags.json)) writeJson({ ok: true, action: 'migrate', migrated: false, mode: 'legacy-global-sqlite', message })
      else write(message)
      return
    }
  }
  const { runFilesMigration } = await import('../index/migrate.js')
  return runFilesMigration(ctx, flags)
}

export const NEXT_HANDLERS = {
  status: statusNext,
  task: taskNext,
  version: versionNext,
  milestone: milestoneNext,
  inbox: (ctx, flags) => inboxCommand(ctx, flags),
  backup: backupNext,
  migrate: migrateNext,
  init: async (ctx, flags) => {
    const { initCommand } = await import('./commands.mjs')
    return initCommand(ctx, flags)
  },
  doctor: async (ctx, flags) => {
    const { doctorCommand } = await import('./doctor.mjs')
    return doctorCommand(ctx, flags)
  },
}
