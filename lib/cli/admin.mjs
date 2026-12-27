/**
 * Page/script-only actions for archive, bulk maintenance, exports and imports.
 * Daily task transitions live in taskCommand; timeline lives in its own command.
 */
import { act, exportProject, getPeople, importProjectFile, repairPeople } from '../service.js'
import { TodoError } from '../model.js'
import { one, bool, list } from './args.mjs'
import { EXIT, write, writeJson, resultPayload } from './output.mjs'
import { listTemplates } from '../html-report.js'
import { rejectRemovedFlags } from './removed.mjs'
import { exportSnapshot, importSnapshotFile } from '../snapshot.js'
import { storeFor } from '../store.js'

/** Text report for `import-file`; JSON imports carry a per-row result list. */
function formatImportReport(result) {
  const lines = []
  const prefix = result.dryRun ? '预览导入' : '导入完成'
  if (result.created === undefined) {
    lines.push(`${prefix}：导入 ${result.imported} 条，跳过 ${result.skipped} 条`)
  } else {
    lines.push(
      `${prefix}：新建 ${result.created} · 更新 ${result.updated} · 未变 ${result.unchanged} · 失败 ${result.failed}（共 ${result.total} 条）`,
    )
    const idsOf = (kind) => result.rows.filter((row) => row.result === kind).map((row) => row.id || row.title)
    for (const [label, kind] of [
      ['新建', 'created'],
      ['更新', 'updated'],
    ]) {
      const ids = idsOf(kind)
      if (!ids.length) continue
      lines.push(`  ${label}：${ids.slice(0, 8).join('、')}${ids.length > 8 ? ` 等 ${ids.length} 条` : ''}`)
    }
    const failed = result.rows.filter((row) => row.result === 'failed')
    if (failed.length) {
      lines.push('  失败明细：')
      for (const row of failed.slice(0, 10)) lines.push(`    ${row.id || row.title || '(无标识)'} — ${row.reason}`)
    }
    const missing = result.rows.filter((row) => row.missingDeps && row.missingDeps.length)
    if (missing.length) {
      lines.push('  依赖未找到（这些依赖已跳过，任务本身照常导入）：')
      for (const row of missing.slice(0, 10)) lines.push(`    ${row.id || row.title} → ${row.missingDeps.join('、')}`)
    }
  }
  if (result.warning) lines.push(`⚠ ${result.warning}`)
  if (result.dryRun) lines.push('未写盘；去掉 --dry-run 执行。')
  return lines.join('\n')
}

function idOf(ctx, flags, action) {
  const id = one(flags.id) || (ctx.positional && ctx.positional[1])
  if (!id || id === true) throw new TodoError('INVALID', `${action} 需要任务 ID`)
  return String(id)
}

async function call(ctx, payload) {
  return act(ctx.root, ctx.config, { ...payload, by: ctx.actor, person: ctx.person }, ctx.actor, { cwd: ctx.cwd })
}

function emit(ctx, flags, action, result) {
  if (bool(flags.json)) writeJson(resultPayload(action, result))
  else write(result.message + (result.warning ? `\n⚠ ${result.warning}` : ''))
}

export async function adminCommand(ctx, flags) {
  const action = ctx.positional && ctx.positional[0]
  if (!action) throw new TodoError('INVALID', 'admin 需要子命令，例如 ptask admin archive T-0001')
  switch (action) {
    case 'archive':
      return emit(ctx, flags, 'archive', await call(ctx, { action: 'archive', id: idOf(ctx, flags, action) }))
    case 'unarchive':
      return emit(ctx, flags, 'unarchive', await call(ctx, { action: 'unarchive', id: idOf(ctx, flags, action) }))
    case 'archive-batch': {
      const ids = list(flags.ids)
      if (flags.stage !== undefined) {
        throw new TodoError(
          'INVALID',
          'archive-batch 的 --stage 已随阶段层退役（org v2，2026-12-28 决策）：请改用 --milestone <里程碑> 或 --version <版本号>',
        )
      }
      const milestone = one(flags.milestone)
      const version = one(flags.version)
      const milestoneCode = milestone && milestone !== true ? String(milestone) : undefined
      const versionCode = version && version !== true ? String(version) : undefined
      if (!ids.length && !milestoneCode && !versionCode) {
        throw new TodoError('INVALID', 'archive-batch 需要 --ids、--milestone 或 --version')
      }
      const payload = {
        action: 'archive_batch',
        ids: ids.length ? ids : undefined,
        milestoneCode,
        versionCode,
        doneOnly: flags['include-open'] === undefined ? true : !bool(flags['include-open']),
      }
      const result = await call(ctx, payload)
      if (bool(flags.json)) writeJson(resultPayload('archive_batch', result))
      else write(result.message + (result.warning ? `\n⚠ ${result.warning}` : ''))
      return
    }
    case 'delete':
      return emit(
        ctx,
        flags,
        'delete',
        await call(ctx, {
          action: 'delete',
          id: idOf(ctx, flags, 'delete'),
          cascade: bool(flags.cascade),
          purge: bool(flags.purge),
        }),
      )
    case 'claim-batch': {
      rejectRemovedFlags(flags, ['tag', 'tags'], 'admin claim-batch')
      return emit(
        ctx,
        flags,
        'claim_batch',
        await call(ctx, {
          action: 'claim_batch',
          limit: Number(one(flags.limit)) || undefined,
          force: bool(flags.force),
        }),
      )
    }
    case 'release-batch': {
      rejectRemovedFlags(flags, ['tag', 'tags'], 'admin release-batch')
      return emit(ctx, flags, 'release_batch', await call(ctx, { action: 'release_batch' }))
    }
    case 'reclaim-stale': {
      // Explicit inspection/forced sweep. Normal CLI commands already sweep
      // lazily; --dry-run previews without writing.
      return emit(ctx, flags, 'reclaim_stale', await call(ctx, { action: 'reclaim_stale', dryRun: bool(flags['dry-run']) }))
    }
    case 'check':
      return emit(ctx, flags, 'check', await call(ctx, { action: 'check' }))
    case 'people': {
      const data = await getPeople(ctx.root, ctx.config, { person: ctx.person, cwd: ctx.cwd })
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'people', ...data })
        return
      }
      const lines = [`当前人员：${data.person || '（未知）'}（共 ${data.people.length} 人）`]
      for (const entry of data.people) {
        lines.push(`  ${entry.name} [${entry.source}] 进行中 ${entry.active} · 已完成 ${entry.done}`)
      }
      write(lines.join('\n'))
      return
    }
    case 'repair-people': {
      const person = one(flags.person) || ctx.person
      const result = await repairPeople(ctx.root, ctx.config, {
        person,
        by: ctx.actor,
        cwd: ctx.cwd,
        dryRun: bool(flags['dry-run']),
      })
      if (bool(flags.json)) {
        writeJson(result)
        return
      }
      if (!result.changes.length) {
        write(`没有需要修复的人员字段（有效人员：${result.validPeople.join('、')}）`)
        return
      }
      const lines = [
        `${result.dryRun ? '预览' : '已修复'} ${result.changes.length} 处无效人员字段 → ${result.person}`,
        `有效人员：${result.validPeople.join('、')}`,
      ]
      for (const change of result.changes) lines.push(`  ${change.id}.${change.field}: ${change.from} → ${change.to}`)
      if (result.dryRun) lines.push('未写盘；去掉 --dry-run 执行。')
      write(lines.join('\n'))
      return
    }
    case 'timeline-clear':
      return emit(ctx, flags, 'timeline_clear', await call(ctx, { action: 'timeline_clear', confirm: bool(flags.confirm) }))
    case 'history-prune': {
      const store = storeFor(ctx.root, ctx.config)
      const daysRaw = one(flags['older-than-days'])
      const beforeRaw = one(flags.before)
      let beforeIso = ''
      let cutoffDescription = ''
      if (beforeRaw && beforeRaw !== true) {
        const parsed = new Date(String(beforeRaw))
        if (!Number.isFinite(parsed.getTime())) throw new TodoError('INVALID', '--before 需要合法的日期时间（ISO）')
        beforeIso = parsed.toISOString()
        cutoffDescription = `早于 ${beforeIso}`
      } else {
        const days = daysRaw !== undefined && daysRaw !== true ? Number(daysRaw) : Number(ctx.config.history?.retentionDays || 0)
        if (!Number.isFinite(days) || days <= 0) throw new TodoError('INVALID', 'admin history-prune 需要 --older-than-days N（N>0）或 --before <ISO>；也可在项目配置 history.retentionDays 设定默认保留天数')
        beforeIso = new Date(Date.now() - days * 86400000).toISOString()
        cutoffDescription = `早于 ${days} 天前（${beforeIso}）`
      }
      const dryRun = bool(flags['dry-run']) || !bool(flags.confirm)
      const result = await store.pruneHistory(beforeIso, { dryRun })
      const kb = (n) => `${Math.round((n / 1024) * 10) / 10} KB`
      const message = dryRun
        ? `历史清理预览：${cutoffDescription} 共 ${result.matched} 条（约 ${kb(result.matchedBytes)}）；当前 ${result.before.count} 条 / ${kb(result.before.bytes)}。未删除；加 --confirm 执行（建议先 admin backup-export）`
        : `已清理 ${result.deleted} 条历史（释放约 ${kb(result.matchedBytes)}）；现存 ${result.after.count} 条 / ${kb(result.after.bytes)}`
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'history_prune', dryRun, cutoff: beforeIso, matched: result.matched, matchedBytes: result.matchedBytes, deleted: result.deleted, before: result.before, after: result.after, message })
      } else {
        write(message)
      }
      return
    }
    case 'import-file': {
      const file = one(flags.file) || (ctx.positional && ctx.positional[1])
      if (!file || file === true) throw new TodoError('INVALID', 'import-file 需要文件路径')
      const format = one(flags.format)
      const result = await importProjectFile(ctx.root, ctx.config, {
        file: String(file),
        format: format && format !== true ? String(format) : undefined,
        dryRun: bool(flags['dry-run']),
        createOnly: bool(flags['create-only']),
        by: ctx.actor,
      })
      const failed = result.failed || 0
      if (bool(flags.json)) {
        writeJson({ ok: failed === 0, action: 'import_file', ...result })
      } else {
        write(formatImportReport(result))
      }
      // A batch with failures must be visible to scripts, not just to humans.
      if (failed > 0) process.exitCode = EXIT.ERROR
      return
    }
    case 'templates': {
      const templates = listTemplates()
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'templates', templates })
        return
      }
      write(['内置 HTML 模板（复制出去即可改成自己的）：', ...templates.map((item) => `  ${item.name.padEnd(10)} ${item.path}`)].join('\n'))
      return
    }
    case 'export': {
      const rawFormat = one(flags.format)
      const format = rawFormat && rawFormat !== true ? String(rawFormat) : 'md'
      if (!['md', 'xlsx', 'json', 'html'].includes(format)) {
        throw new TodoError('INVALID', `export 不支持 --format ${format}（可用 md|xlsx|json|html）`)
      }
      const rawTemplate = one(flags.template)
      const rawTitle = one(flags.title)
      const result = await exportProject(ctx.root, ctx.config, {
        format,
        scope: one(flags.scope) || 'active',
        template: rawTemplate && rawTemplate !== true ? String(rawTemplate) : undefined,
        title: rawTitle && rawTitle !== true ? String(rawTitle) : undefined,
      })
      if (bool(flags.json)) return writeJson({ ok: true, action: 'export', ...result })
      write(`已导出 ${result.filename}\n${result.path}`)
      return
    }
    case 'backup-export': {
      const out = await exportSnapshot(ctx.root, ctx.config)
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'backup_export', filename: out.filename, snapshot: out.snapshot, data: out.text })
      } else {
        write(`备份内容（${out.filename}）已输出到 stdout；未写入项目快照文件`)
        process.stdout.write(out.text)
      }
      return
    }
    case 'backup-import': {
      const file = one(flags.file) || (ctx.positional && ctx.positional[1])
      if (!file || file === true) throw new TodoError('INVALID', 'backup-import 需要备份 JSON 文件路径')
      const result = await importSnapshotFile(ctx.root, ctx.config, String(file))
      if (bool(flags.json)) writeJson({ ok: true, action: 'backup_import', ...result })
      else write(`已从备份导入：${result.tasks} 条活跃任务、${result.archived} 条归档；输入备份文件保持原样`)
      return
    }
    default:
      throw new TodoError('INVALID', `未知 admin 子命令：${action}`)
  }
}
