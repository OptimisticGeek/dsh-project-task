/**
 * Portable JSON backups for the SQLite primary store.
 *
 * There are no project-side snapshot files anymore. A backup is produced only
 * on explicit export and embeds the legacy-shaped task/archive/org/tags data
 * under `files`, plus the timeline. Import is the only snapshot-shaped input.
 *
 * Schema 2 = org v2 bundles (versions + milestones, milestoneCode tasks).
 * Schema 1 bundles (stage era) are still importable: they are upgraded through
 * `upgradeV1ToV2` before validation, exactly like the one-time DB migration.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { normalizeArchive, normalizeBoard, fail, nowIso, validateArchive, validateBoard } from './model.js'
import { normalizeOrg, upgradeV1ToV2, validateOrg } from './org.js'
import { normalizeTagsFile, validateTagsFile } from './tags.js'
import { exportProjectRecords, readArchiveFromDb, replaceProjectData } from './database.js'

export const SNAPSHOT_KIND = 'ptask.snapshot'
export const SNAPSHOT_SCHEMA = 2
/** Older, still-importable bundle schemas (upgraded on import). */
const ACCEPTED_SNAPSHOT_SCHEMAS = [2, 1]

function safeName(value) {
  return String(value || 'project').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'project'
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
}

/** Build a complete backup without touching project files. */
export function buildSnapshot(root, config) {
  const records = exportProjectRecords(root, config)
  const board = records.board
  const archive = normalizeArchive(records.archive)
  const org = validateOrg(normalizeOrg(records.state?.org || undefined))
  const tags = validateTagsFile(normalizeTagsFile(records.state?.tags || undefined))
  return {
    kind: SNAPSHOT_KIND,
    schema: SNAPSHOT_SCHEMA,
    exportedAt: nowIso(),
    project: records.project,
    revision: board.revision,
    files: {
      'tasks.json': board,
      'archive.json': archive,
      'milestones.json': org,
      'tags.json': tags,
    },
    history: records.history || [],
  }
}

export function snapshotFileName(bundle, suffix = '') {
  return `ptask-backup-${safeName(bundle.project)}-${stamp()}${suffix}.json`
}

/** Export from SQLite to a portable backup payload; writes no project files. */
export async function exportSnapshot(root, config) {
  const bundle = buildSnapshot(root, config)
  return {
    ok: true,
    filename: snapshotFileName(bundle),
    contentType: 'application/json; charset=utf-8',
    text: `${JSON.stringify(bundle, null, 2)}\n`,
    snapshot: { project: bundle.project, revision: bundle.revision, tasks: bundle.files['tasks.json'].tasks.length, archived: bundle.files['archive.json'].tasks.length, history: bundle.history.length },
  }
}

/** Parse current backup bundle or a bare legacy boards snapshot (tasks.json). */
export function parseSnapshotText(text) {
  let parsed
  try {
    parsed = JSON.parse(String(text || '').replace(/^\uFEFF/, ''))
  } catch (error) {
    fail('PARSE_ERROR', `备份不是合法 JSON：${error.message}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('PARSE_ERROR', '备份必须是 JSON 对象')
  if (parsed.kind === SNAPSHOT_KIND) {
    if (!ACCEPTED_SNAPSHOT_SCHEMAS.includes(Number(parsed.schema))) {
      fail('PARSE_ERROR', `不支持的备份版本 ${String(parsed.schema)}（期望 ${SNAPSHOT_SCHEMA}）`)
    }
    const files = parsed.files
    if (!files || typeof files !== 'object') fail('PARSE_ERROR', '备份缺少 files')
    const board = files['tasks.json']
    if (!board || typeof board !== 'object') fail('PARSE_ERROR', '备份缺少 tasks.json')
    return { kind: SNAPSHOT_KIND, board, archive: files['archive.json'], org: files['milestones.json'], tags: files['tags.json'], history: Array.isArray(parsed.history) ? parsed.history : null }
  }
  if (Array.isArray(parsed.tasks)) {
    // Bare original tasks.json (v3, or a v2 snapshot accepted by normalizeBoard).
    return { kind: 'tasks', board: parsed, archive: undefined, org: undefined, tags: undefined, history: undefined }
  }
  fail('PARSE_ERROR', '无法识别的备份格式：需要 ptask 备份或 tasks.json 任务快照')
}

function validateSnapshot(snapshot) {
  const board = structuredClone(snapshot.board)
  const archiveIn = snapshot.archive !== undefined ? structuredClone(snapshot.archive) : undefined
  const orgIn = snapshot.org !== undefined ? structuredClone(snapshot.org) : undefined
  // Stage-era bundles (schema 1) are upgraded before normalization, which
  // would otherwise drop stageCode without the milestone mapping.
  const upgraded = upgradeV1ToV2({ board, archive: archiveIn, org: orgIn })
  const cleanBoard = upgraded.board && Array.isArray(upgraded.board.tasks) ? upgraded.board : board
  normalizeBoard(cleanBoard)
  validateBoard(cleanBoard)
  let archive
  if (upgraded.archive !== undefined) {
    archive = upgraded.archive
    normalizeArchive(archive)
    validateArchive(archive)
  }
  let org
  if (upgraded.org !== undefined) org = validateOrg(normalizeOrg(upgraded.org))
  let tags
  if (snapshot.tags !== undefined) tags = validateTagsFile(normalizeTagsFile(structuredClone(snapshot.tags)))
  return { board: cleanBoard, archive, org, tags }
}

/** Import a backup payload into the global SQLite store transactionally. */
export async function importSnapshotText(root, config, text, options = {}) {
  const parsed = parseSnapshotText(text)
  const clean = validateSnapshot(parsed)
  let archive = clean.archive
  let org = clean.org
  let tags = clean.tags
  let history = parsed.history
  if (parsed.kind === 'tasks') {
    // Bare legacy tasks.json imports replace active tasks only and keep other project data.
    const existingArchive = readArchiveFromDb(root, config)
    archive = existingArchive
  }
  if (archive === undefined) archive = readArchiveFromDb(root, config)
  const payload = { board: clean.board, archive }
  if (org !== undefined) payload.org = org
  if (tags !== undefined) payload.tags = tags
  if (history !== undefined) payload.history = history
  const result = await replaceProjectData(root, config, payload, {
    replaceHistory: history !== undefined,
    name: parsed.kind === 'tasks' ? undefined : parsed.project,
  })
  return { ...result, kind: parsed.kind, backupTasks: clean.board.tasks.length, backupArchived: archive.tasks.length }
}

export async function importSnapshotFile(root, config, file) {
  const text = await readFile(path.resolve(String(file || '')), 'utf8')
  return importSnapshotText(root, config, text)
}
