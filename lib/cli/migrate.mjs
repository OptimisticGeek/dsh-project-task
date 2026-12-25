/**
 * Explicit compatibility import of legacy project files into SQLite.
 *
 * Normal first use already performs the same one-time import automatically and
 * removes originals only after a committed transaction. `migrate` adds
 * dry-run, old `.dsh` layout handling and optional retention of old files.
 * Nothing in this command writes project snapshot files after migration.
 */
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { storeFor } from '../store.js'
import { TodoError } from '../model.js'
import { initOrg } from '../org.js'
import { ensureProject, legacySnapshotFiles, projectKey, projectRecordByKey, readLegacyProjectData, replaceProjectData } from '../database.js'
import { pathsOf } from '../config.js'
import { bool } from './args.mjs'
import { write, writeJson } from './output.mjs'

function legacyConfig(config) {
  return { ...config, store: { path: '.dsh/todos.json' }, archive: { ...config.archive, path: '.dsh/archive.json' }, history: { ...config.history, path: '.dsh/todos.history.jsonl' } }
}

function sameBoard(left, right) {
  return JSON.stringify(left.tasks) === JSON.stringify(right.tasks) && left.revision === right.revision && left.nextId === right.nextId
}

async function backupFiles(files, paths, label = 'legacy') {
  const dir = path.join(paths.dataDir, '.backup', `${label}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  await mkdir(dir, { recursive: true })
  for (const file of files) if (existsSync(file)) await copyFile(file, path.join(dir, path.basename(file))).catch(() => {})
  return dir
}

export async function migrateCommand(ctx, flags) {
  const config = ctx.config
  const paths = pathsOf(ctx.root, config)
  const target = storeFor(ctx.root, config)
  const dryRun = bool(flags['dry-run'])
  const keepLegacy = bool(flags['keep-legacy'])
  const force = bool(flags.force)
  const row = projectRecordByKey(projectKey(ctx.root))
  const oldLayout = legacySnapshotFiles(ctx.root, legacyConfig(config)).filter((file) => file.startsWith(path.join(ctx.root, '.dsh')))

  if (!oldLayout.length) {
    if (row) {
      const message = `已是全局 SQLite 项目，无需迁移：${row.name}（${row.root}）`
      if (bool(flags.json)) writeJson({ ok: true, action: 'migrate', migrated: false, message })
      else write(message)
      return
    }
    const files = legacySnapshotFiles(ctx.root, config)
    if (!files.length) throw new TodoError('NOT_FOUND', `全局 SQLite 没有该项目，且未发现可导入的旧快照：${ctx.root}`)
    const data = readLegacyProjectData(ctx.root, config)
    const summary = {
      ok: true, action: 'migrate', dryRun, migrated: !dryRun, mode: 'legacy-snapshots',
      fromVersion: data.rawVersion, toVersion: 3, tasks: data.board.tasks.length, archiveTasks: data.archive.tasks.length,
      historyEntries: data.history.length, database: 'global SQLite', legacy: keepLegacy ? 'retained' : 'deleted-after-import',
    }
    if (dryRun) {
      if (bool(flags.json)) writeJson(summary)
      else write(['迁移预览（不写盘）：', `  旧快照 ${files.length} 个，任务 ${data.board.tasks.length} 条，归档 ${data.archive.tasks.length} 条，历史 ${data.history.length} 条`, '  目标   全局 SQLite（事务导入）', `  旧文件 ${keepLegacy ? '保留' : '仅在导入成功后删除'}`].join('\n'))
      return
    }
    // Safety copy lives under .backup/ for schema migration; source files are
    // removed by ensureProject only after the SQLite transaction commits.
    let backup = null
    if ((data.rawVersion || 0) < 3 || keepLegacy) backup = await backupFiles(files, paths, data.rawVersion ? `v${data.rawVersion}` : 'legacy')
    let imported
    try {
      imported = ensureProject(ctx.root, config)
    } catch (error) {
      // ensureProject leaves every original in place and appends the retained paths to the error.
      throw error
    }
    if (!data.state.org) await initOrg(ctx.root, config)
    const verified = await target.read()
    if (!sameBoard(verified, data.board)) throw new TodoError('IO_ERROR', '迁移校验失败：SQLite 目标看板与源不一致')
    if (keepLegacy) {
      // ensureProject already removed originals after success; restore the
      // retained copies from the safety backup when explicitly requested.
      const dest = paths.dataDir
      for (const file of files) {
        const saved = backup ? path.join(backup, path.basename(file)) : null
        if (saved && existsSync(saved)) await copyFile(saved, file).catch(() => {})
      }
      void dest
    }
    if (bool(flags.json)) writeJson({ ...summary, projectId: imported.id, backup })
    else write([`导入完成：${data.board.tasks.length} 条活跃任务、${data.archive.tasks.length} 条归档、${data.history.length} 条历史 → 全局 SQLite`, `旧快照${keepLegacy ? `按要求保留（另存安全备份：${backup}）` : '已在导入成功后删除'}${backup && !keepLegacy ? `；回退备份：${backup}` : ''}`].join('\n'))
    return
  }

  // Very old `.dsh/**` layout.
  const data = readLegacyProjectData(ctx.root, legacyConfig(config))
  if (row) {
    const current = await target.read()
    if (sameBoard(current, data.board)) {
      const message = `目标已是最新，无需迁移：${row.name}`
      if (bool(flags.json)) writeJson({ ok: true, action: 'migrate', migrated: false, message })
      else write(message)
      return
    }
    if (!force && !dryRun) throw new TodoError('CONFLICT', '全局 SQLite 已有同名项目且内容不同；使用 --force 先备份再覆盖')
  }
  const summary = {
    ok: true, action: 'migrate', dryRun, migrated: !dryRun, mode: 'legacy-dsh-layout',
    fromVersion: data.rawVersion, tasks: data.board.tasks.length, archiveTasks: data.archive.tasks.length,
    legacyHistoryEntriesDiscarded: data.history.length, database: 'global SQLite', legacy: keepLegacy ? 'retained' : 'deleted',
  }
  if (dryRun) {
    if (bool(flags.json)) writeJson(summary)
    else write(['迁移预览（不写盘）：', `  旧 .dsh 看板 ${data.board.tasks.length} 条，归档 ${data.archive.tasks.length} 条`, '  目标 全局 SQLite；旧 .dsh history 按约定丢弃', `  旧文件 ${keepLegacy ? '保留' : '迁移成功后删除'}`].join('\n'))
    return
  }
  const backup = row ? await backupFiles(oldLayout, paths, 'pre-force') : null
  await replaceProjectData(ctx.root, config, { board: data.board, archive: data.archive, org: data.state.org, tags: data.state.tags, history: [] }, { replaceHistory: true })
  if (!data.state.org) await initOrg(ctx.root, config)
  const verified = await target.read()
  if (!sameBoard(verified, data.board)) throw new TodoError('IO_ERROR', '迁移校验失败：SQLite 目标看板与源不一致')
  if (!keepLegacy) for (const file of oldLayout) await rm(file, { force: true })
  if (bool(flags.json)) writeJson({ ...summary, backup })
  else write([`迁移完成：${data.board.tasks.length} 条任务 → 全局 SQLite`, `旧 history ${data.history.length} 条已丢弃；旧 .dsh 文件${keepLegacy ? '保留' : '已删除'}`].join('\n'))
}
