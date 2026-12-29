/**
 * One-time migration of the legacy SQLite source of truth into docs/ptask
 * Markdown files. The legacy database is left untouched (read-only backup +
 * timestamped file copy); nothing here deletes or rewrites legacy rows.
 *
 *   ptask migrate files --dry-run   plan + roundtrip parity, writes nothing
 *   ptask migrate files             atomic per-file writes + verification,
 *                                   then cold-builds the new index
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { normalizeTask } from '../model.js'
import { normalizeOrg, validateOrg } from '../org.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../org.js'
import { globalDatabasePath, readBoardFromDb, readArchiveFromDb, readDocumentSync } from '../database.js'
import { TodoError } from '../model.js'
import { decodeDocument, encodeDocument } from '../docs/codec.js'
import { DOCS_DIR, milestoneLocation, taskLocation, versionLocation } from '../docs/layout.js'
import { DocIndex } from './sync.js'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function atomicWrite(abs, text) {
  mkdirSync(path.dirname(abs), { recursive: true })
  const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.tmp-${process.pid}-${Date.now()}`)
  writeFileSync(temp, text, 'utf8')
  try {
    renameSync(temp, abs)
  } catch (error) {
    try { rmSync(temp, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

function backupLegacy(label) {
  const file = globalDatabasePath()
  if (!existsSync(file)) return null
  try {
    const checkpoint = new DatabaseSync(file)
    try { checkpoint.exec('PRAGMA busy_timeout=8000; PRAGMA wal_checkpoint(TRUNCATE)') } finally { checkpoint.close() }
  } catch { /* best effort checkpoint; copy still useful */ }
  const backup = `${file}.pre-${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
  try {
    copyFileSync(file, backup)
    return backup
  } catch {
    return null
  }
}

/** Read the legacy SQLite source of truth (organization + board + archive). */
export async function collectLegacyLedger(root, config) {
  // Always read the legacy SQLite rows directly — once docs/ptask exists the
  // normal stores switch to file mode, but migration must stay a read-only
  // export of the old source (idempotent re-runs, conflict checks, --force).
  let org
  try {
    org = validateOrg(normalizeOrg(readDocumentSync(root, config, 'org') || undefined))
  } catch (error) {
    throw new TodoError('NOT_FOUND', `读取旧 SQLite 组织数据失败（没有可迁移台账？）：${error.message}`)
  }
  const board = readBoardFromDb(root, config)
  const archive = readArchiveFromDb(root, config)
  return { org, board, archive }
}

/** Build the in-memory export plan (one Markdown file per version/milestone/task). */
export function planExport({ root, config, org, board, archive }) {
  validateOrg(org)
  const versions = Array.isArray(org.versions) ? org.versions : []
  const milestones = Array.isArray(org.milestones) ? org.milestones : []
  // Archive membership is stored in the archive list, not as a flag on legacy
  // task objects. Materialize `archived` explicitly so archived tasks do not
  // come back as active after migration (and active ones stay archived:false).
  const tasks = [
    ...(board?.tasks || []).map((task) => ({ ...task, archived: false })),
    ...(archive?.tasks || []).map((task) => ({ ...task, archived: true })),
  ]
  const milestoneByCode = new Map(milestones.map((entry) => [entry.code, entry]))
  const items = []
  const errors = []
  const add = (kind, entity, location) => {
    try {
      const text = encodeDocument(kind, entity)
      items.push({
        location,
        kind,
        id: location.id,
        text,
        abs: path.join(root, ...location.path.split('/')),
        expected: kind === 'version' ? normalizeVersionEntry(clone(entity)) : kind === 'milestone' ? normalizeMilestoneEntry(clone(entity)) : normalizeTask(clone(entity)),
      })
    } catch (error) {
      errors.push({ kind, id: location.id, message: error.message })
    }
  }
  for (const version of versions) add('version', version, versionLocation(version.code))
  for (const milestone of milestones) {
    if (milestone.code === 'default') {
      add('milestone', milestone, milestoneLocation({ id: 'default', versionId: null }))
      continue
    }
    if (!milestone.versionCode || !versions.some((entry) => entry.code === milestone.versionCode)) {
      errors.push({ kind: 'milestone', id: milestone.code, message: `里程碑 ${milestone.code} 的归属版本不存在：${milestone.versionCode}` })
      continue
    }
    add('milestone', milestone, milestoneLocation({ id: milestone.code, versionId: milestone.versionCode }))
  }
  for (const task of tasks) {
    const milestone = milestoneByCode.get(task.milestoneCode)
    if (!milestone) {
      errors.push({ kind: 'task', id: task.id, message: `任务 ${task.id} 所属里程碑不存在：${task.milestoneCode}` })
      continue
    }
    const versionId = milestone.code === 'default' ? null : milestone.versionCode
    if (milestone.code !== 'default' && !versionId) {
      errors.push({ kind: 'task', id: task.id, message: `任务 ${task.id} 的里程碑 ${milestone.code} 没有归属版本` })
      continue
    }
    add('task', task, taskLocation({ id: task.id, versionId, milestoneId: milestone.code }))
  }
  // Duplicate ids in the source would produce conflicting files; report them instead of writing two files.
  const seen = new Map()
  for (const item of items) {
    const key = `${item.kind}:${item.id}`
    if (seen.has(key)) {
      errors.push({ kind: item.kind, id: item.id, message: `源数据中 id 重复：${seen.get(key)} 与 ${item.location.path}` })
    } else {
      seen.set(key, item.location.path)
    }
  }
  return { items, errors, counts: { versions: versions.length, milestones: milestones.length, tasks: tasks.length } }
}

function roundTripParity(item) {
  try {
    const back = decodeDocument(item.kind, item.text, item.location)
    return isDeepStrictEqual(back, item.expected)
  } catch {
    return false
  }
}

export async function runFilesMigration(ctx, flags) {
  const root = ctx.root
  const config = ctx.config
  const dryRun = Boolean(flags['dry-run'] === true || flags['dry-run'] === 'true')
  const force = Boolean(flags.force === true || flags.force === 'true')
  const json = Boolean(flags.json === true || flags.json === 'true')
  const { write, writeJson } = await import('../cli/output.mjs')

  const { org, board, archive } = await collectLegacyLedger(root, config)
  const legacyTaskCount = (board?.tasks?.length || 0) + (archive?.tasks?.length || 0)
  const hasLegacy = (org.versions || []).length > 0 || legacyTaskCount > 0 || (org.milestones || []).some((entry) => entry.code !== 'default')
  if (!hasLegacy) {
    throw new TodoError('NOT_FOUND', `没有可导出的旧 SQLite 台账（根目录 ${root}）；若已是迁移后的项目，请直接用 ptask index 命令`)
  }

  const plan = planExport({ root, config, org, board, archive })
  const filesDir = path.join(root, DOCS_DIR)
  const parity = plan.items.map((item) => ({ item, ok: roundTripParity(item) }))
  const parityFailed = parity.filter((entry) => !entry.ok)
  const statuses = plan.items.map((item) => {
    let state = 'write'
    if (existsSync(item.abs)) {
      let current = null
      try { current = readFileSync(item.abs, 'utf8') } catch { current = null }
      state = current === item.text ? 'identical' : 'conflict'
    }
    return { item, state }
  })
  const conflicts = statuses.filter((entry) => entry.state === 'conflict')
  const wouldWrite = statuses.filter((entry) => entry.state === 'write')
  const identical = statuses.filter((entry) => entry.state === 'identical')

  const base = {
    ok: true,
    action: 'migrate_files',
    dryRun,
    docsDir: DOCS_DIR,
    counts: { ...plan.counts, tasks: legacyTaskCount },
    planned: plan.items.length,
    wouldWrite: wouldWrite.length,
    identical: identical.length,
    conflicts: conflicts.map((entry) => entry.item.location.path),
    errors: plan.errors,
    roundtrip: { checked: parity.length, failed: parityFailed.map((entry) => ({ kind: entry.item.kind, id: entry.item.id })) },
    history: 'not-exported (D3: no event stream)',
    legacyDatabase: 'left untouched (read-only backup)',
  }

  if (plan.errors.length) {
    const details = plan.errors.slice(0, 10).map((entry) => `${entry.kind} ${entry.id}: ${entry.message}`).join('；')
    throw new TodoError('INVALID', `源数据存在无法导出的条目（${plan.errors.length}）：${details}`)
  }
  if (parityFailed.length) {
    throw new TodoError('IO_ERROR', `往返对账失败：${parityFailed.length} 个文档编码后再解析与源实体不一致（${parityFailed.slice(0, 5).map((entry) => `${entry.item.kind}:${entry.item.id}`).join('、')}）`)
  }
  if (dryRun) {
    if (json) writeJson(base)
    else {
      write([
        `迁移预览（--dry-run，不写盘）：`,
        `  版本 ${base.counts.versions} · 里程碑 ${base.counts.milestones} · 任务 ${base.counts.tasks}（活跃+归档）`,
        `  计划写出 ${base.planned} 个 Markdown 到 ${DOCS_DIR}/：将写 ${base.wouldWrite}、已一致 ${base.identical}、冲突 ${conflicts.length}`,
        `  往返对账：${parity.length}/${parity.length} 通过`,
        `  历史流水：不导出（D3）；旧 SQLite 数据保留只读不动`,
      ].join('\n'))
    }
    return
  }
  if (conflicts.length && !force) {
    throw new TodoError('CONFLICT', `目标目录已有内容不同的文档（${conflicts.length} 个）：${conflicts.slice(0, 5).map((entry) => entry.item.location.path).join('、')}；确认覆盖请加 --force`)
  }

  const backup = backupLegacy('files')
  const written = []
  for (const entry of statuses) {
    if (entry.state === 'identical') continue
    atomicWrite(entry.item.abs, entry.item.text)
    written.push(entry.item.location.path)
  }
  // Verify from disk: every planned file must parse back to exactly the source entity.
  const verifyFailed = []
  for (const item of plan.items) {
    try {
      const diskText = readFileSync(item.abs, 'utf8')
      const back = decodeDocument(item.kind, diskText, item.location)
      if (!isDeepStrictEqual(back, item.expected)) verifyFailed.push(item.location.path)
    } catch (error) {
      verifyFailed.push(`${item.location.path}: ${error.message}`)
    }
  }
  if (verifyFailed.length) {
    throw new TodoError('IO_ERROR', `导出后校验失败（${verifyFailed.length} 个文件与源实体不一致）：${verifyFailed.slice(0, 5).join('；')}`)
  }

  // Cold-build the new index from the files just written.
  let index = null
  const idx = new DocIndex({ root, config })
  try {
    const built = idx.rebuild()
    index = { dbPath: idx.dbPath, parsed: built.parsed, invalid: built.invalid, duplicates: built.duplicates, files: built.files }
  } finally {
    idx.close()
  }

  const result = { ...base, dryRun: false, written: written.length, verified: plan.items.length, backup, index }
  if (json) writeJson(result)
  else {
    write([
      `迁移完成：${written.length} 个 Markdown 已写入 ${DOCS_DIR}/（${index.parsed} 个文档已入索引）`,
      `  对账：${result.verified}/${plan.items.length} 个文档从磁盘读回后与源实体逐字段一致`,
      `  旧 SQLite 未改动；备份：${backup || '（未找到全局库文件，无备份）'}`,
      `  历史流水未导出（D3）`,
    ].join('\n'))
  }
}
