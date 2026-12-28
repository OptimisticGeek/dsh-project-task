/**
 * Explicit compatibility import of legacy project files into SQLite.
 *
 * Normal first use already performs the same one-time import automatically and
 * removes originals only after a committed transaction. `migrate` adds
 * dry-run, old `.dsh` layout handling and optional retention of old files.
 * Nothing in this command writes project snapshot files after migration.
 *
 * `ptask migrate org-v2 [--dry-run]` is the separate one-time org-v2 schema
 * migration (stage layer retired): full database backup first, then every
 * project's stages are discarded, milestones fold into the archived baseline
 * version v0.1.0, and the tasks table moves stage_code → milestone_code.
 * `ptask migrate version-v0.1.0 [--dry-run]` folds the legacy baseline alias
 * and legacy two-part versions (e.g. v4.10) into the unique v0.1.0 baseline.
 */
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { storeFor } from '../store.js'
import { TodoError } from '../model.js'
import { initOrg } from '../org.js'
import { ensureProject, legacySnapshotFiles, projectKey, projectRecordByKey, readLegacyProjectData, replaceProjectData, runOrgV2Migration, runVersionV010Migration } from '../database.js'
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
  const sub = String(ctx.positional?.[0] || '')
  if (sub === 'version-v0.1.0') {
    const dryRun = bool(flags['dry-run'])
    const result = await runVersionV010Migration({ dryRun })
    if (bool(flags.json)) {
      writeJson({
        ok: true,
        action: 'migrate-version-v0.1.0',
        dryRun,
        migrated: result.migrated,
        backup: result.backup || null,
        summary: result.summary,
        projects: result.projects,
        message: result.message || null,
      })
      return
    }
    if (!result.exists) {
      write('数据库不存在，无需迁移。')
      return
    }
    if (dryRun) {
      const lines = [
        'version-v0.1.0 迁移预览（不写盘）：',
        `  扫描项目 ${result.summary.projects} 个 · 需改写 ${result.summary.changedProjects} 个`,
        `  旧基线版本统一为 v0.1.0：${result.summary.renamedBaseline} 个项目 · 并入旧版 ${result.summary.mergedVersions} 个 · 里程碑版本归属改写 ${result.summary.remappedMilestones} 个 · 版本序号重排 ${result.summary.versionSeqReassigned} 个`,
        '  执行时将先全量备份数据库作回退点，再单事务改写 org 文档；任务行与历史不动。',
      ]
      for (const project of result.projects) {
        if (!project.changed) continue
        const before = project.beforeVersions.map((entry) => `${entry.code}[${entry.status}]`).join('、')
        const after = project.afterVersions.map((entry) => `${entry.code}[${entry.status}]`).join('、')
        lines.push(`  · ${project.name || project.root}：${before} → ${after}（并入 ${project.stats.mergedVersions.join('、') || '无'}；里程碑归属改写 ${project.stats.remappedMilestones}；版本序号重排 ${project.stats.versionSeqReassigned}）`)
      }
      write(lines.join('\n'))
      return
    }
    if (!result.migrated) {
      write(result.message || '版本号已是 v0.1.0 规范，无需迁移。')
      return
    }
    const lines = [
      `version-v0.1.0 迁移完成：改写 ${result.projects.length} 个项目 · 旧基线统一为 v0.1.0 ${result.summary.renamedBaseline} 个 · 并入旧版 ${result.summary.mergedVersions} 个 · 里程碑版本归属改写 ${result.summary.remappedMilestones} 个 · 版本序号重排 ${result.summary.versionSeqReassigned} 个`,
      `回退备份：${result.backup}`,
    ]
    for (const project of result.projects) {
      const before = project.beforeVersions.map((entry) => `${entry.code}[${entry.status}]`).join('、')
      const after = project.afterVersions.map((entry) => `${entry.code}[${entry.status}]`).join('、')
      lines.push(`  · ${project.name || project.root}：${before} → ${after}`)
    }
    write(lines.join('\n'))
    return
  }
  if (sub === 'org-v2') {
    const dryRun = bool(flags['dry-run'])
    const result = await runOrgV2Migration({ dryRun })
    if (bool(flags.json)) {
      writeJson({ ok: true, action: 'migrate-org-v2', dryRun, migrated: result.migrated, backup: result.backup || null, summary: result.summary, projects: result.projects, message: result.message || null })
      return
    }
    if (!result.exists) {
      write('数据库不存在，无需迁移。')
      return
    }
    if (dryRun) {
      const lines = [
        'org-v2 迁移预览（不写盘）：',
        `  项目 ${result.summary.projects} 个 · 任务 ${result.summary.tasks} 条（含阶段归属 ${result.summary.stageTasks} 条）`,
        `  阶段实体 ${result.summary.stagesToDrop} 个（整体丢弃，不转标签）· 需升级 org ${result.summary.orgUpgradesNeeded} 个 · 需创建基线版本 v0.1.0 ${result.summary.baselineVersionsToCreate} 个`,
        `  tasks 表列改名 stage_code → milestone_code：${result.needsColumnRename ? '是' : '否'}`,
        '  执行时将先全量备份数据库作回退点，再单事务改写全部项目。',
      ]
      for (const project of result.projects) {
        if (!project.orgNeedsUpgrade && project.stageTasks === 0) continue
        lines.push(`  · ${project.name || project.root}：任务 ${project.tasks}（阶段归属 ${project.stageTasks}）· 里程碑 ${project.milestones} · 阶段 ${project.stages}${project.baselineVersionNeeded ? ' · 归入 v0.1.0' : ''}`)
      }
      write(lines.join('\n'))
      return
    }
    if (!result.migrated) {
      write(result.message || '已是 org v2 结构，无需迁移。')
      return
    }
    const lines = [
      `org-v2 迁移完成：${result.summary.tasks} 条任务改写 · ${result.summary.stagesToDrop} 个阶段实体丢弃 · ${result.summary.baselineVersionsToCreate} 个项目创建基线版本 v0.1.0`,
      `回退备份：${result.backup}`,
    ]
    for (const project of result.projects) {
      const stats = project.stats || {}
      lines.push(`  · ${project.name || project.root}：任务 ${project.tasks}${project.orgUpgraded ? ` · 里程碑 ${stats.milestonesAssigned ?? 0} 归入版本` : ''}${stats.stagesDropped ? ` · 阶段 ${stats.stagesDropped} 丢弃` : ''}`)
    }
    write(lines.join('\n'))
    return
  }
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
