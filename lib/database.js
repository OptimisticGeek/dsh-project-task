/**
 * Global SQLite primary store.
 *
 * One embedded database lives under the user's global ptask directory and
 * holds every registered project. There are no project-side snapshot files:
 * legacy JSON is read once only for compatibility, imported transactionally,
 * and removed after a successful commit.
 *
 * org v2 (DATABASE_VERSION 2): the tasks table carries `milestone_code`
 * (tasks attach directly to milestones); the stage layer is retired. Databases
 * still on the v1 schema (stage_code column) are rejected by a guard until the
 * explicit one-time migration `ptask migrate org-v2` rewrites them (with a
 * full backup first). See `runOrgV2Migration` below.
 */
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { globalGitUserName } from './actor.js'
import {
  ARCHIVE_VERSION,
  STORE_VERSION,
  deriveParents,
  emptyArchive,
  emptyBoard,
  fail,
  nowIso,
  normalizeArchive,
  normalizeBoard,
  validateArchive,
  validateBoard,
} from './model.js'
// NOTE: org.js imports this module too (readDocumentSync/writeDocument). The
// cycle is safe: every cross-module call happens inside functions at runtime,
// never during module evaluation.
import { upgradeV1ToV2 } from './org.js'
import {
  isFileLedger, fileReadBoardSync, fileReadArchiveSync, fileMutateBoard, fileMutateArchive,
  fileArchiveTasks, fileUnarchiveTask, filePurgeArchived,
} from './ledger/file-ledger.js'

export const DATABASE_VERSION = 2
export const DEFAULT_DB_NAME = 'ptask.sqlite'

/** Override is useful for explicit backups/tests; normal use is home-global. */
export function globalDatabasePath(home = os.homedir()) {
  if (process.env.PTASK_DB_PATH) return path.resolve(process.env.PTASK_DB_PATH)
  return path.join(home, '.config', 'ptask', DEFAULT_DB_NAME)
}

export function projectKey(root) {
  let resolved = path.resolve(String(root || ''))
  try {
    resolved = realpathSync.native(resolved)
  } catch {
    /* an explicit path may not exist yet during diagnostics */
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * Nearest ancestor that already owns a project row in SQLite. Discovery reads
 * the global database first; no project snapshot file is consulted here.
 */
export function findProjectRootInDatabase(startDir, maxDepth = 9) {
  if (!startDir) return ''
  const file = globalDatabasePath()
  if (!existsSync(file)) return ''
  const candidates = []
  let current = path.resolve(startDir)
  for (let depth = 0; depth < maxDepth; depth += 1) {
    candidates.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return withDatabase((db) => {
    const find = db.prepare('SELECT root FROM projects WHERE project_key = ?')
    for (const candidate of candidates) {
      const row = find.get(projectKey(candidate))
      if (row) return row.root
    }
    return ''
  })
}

function translate(error) {
  if (error && (error.errcode === 5 || error.errcode === 6 || /database is locked|database is busy/i.test(error.message || ''))) {
    fail('CONFLICT', '全局任务数据库正被其他进程写入，请稍后重试')
  }
  throw error
}

function openDatabase(file = globalDatabasePath()) {
  mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;')
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_key TEXT NOT NULL UNIQUE,
        root TEXT NOT NULL,
        name TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        state_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tasks (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        parent_id TEXT,
        status TEXT NOT NULL,
        priority TEXT NOT NULL,
        holder TEXT,
        milestone_code TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL,
        updated_at TEXT,
        task_json TEXT NOT NULL,
        PRIMARY KEY (project_id, task_id)
      );
      CREATE INDEX IF NOT EXISTS projects_tasks_status ON tasks(project_id, archived, status);
      CREATE INDEX IF NOT EXISTS projects_tasks_holder ON tasks(project_id, archived, holder);
      CREATE INDEX IF NOT EXISTS projects_tasks_updated ON tasks(project_id, archived, updated_at);
      CREATE TABLE IF NOT EXISTS history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        revision INTEGER,
        action TEXT,
        actor TEXT,
        entry_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS project_history ON history(project_id, seq);
      /* Background git delivery snapshots. Detail pages only SELECT here. */
      CREATE TABLE IF NOT EXISTS git_repo_sync (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        repo_root TEXT,
        default_branch TEXT,
        remote_name TEXT,
        scan_ok INTEGER NOT NULL DEFAULT 0,
        scanned_at TEXT,
        error TEXT,
        fingerprint TEXT,
        branches_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS git_task_state (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        delivered_commit TEXT,
        state TEXT NOT NULL,
        local_main_contains INTEGER,
        remote_main_contains INTEGER,
        main_ref TEXT,
        remote_ref TEXT,
        source_branch TEXT,
        source_tip_sha TEXT,
        source_tip_at TEXT,
        active_branches_json TEXT NOT NULL DEFAULT '[]',
        evidence_json TEXT NOT NULL DEFAULT '{}',
        reason TEXT,
        fingerprint TEXT,
        checked_at TEXT,
        risk_since TEXT,
        alert_task_id TEXT,
        PRIMARY KEY (project_id, task_id)
      );
    `)
    const current = db.prepare('PRAGMA user_version').get()?.user_version || 0
    if (!current) db.exec(`PRAGMA user_version = ${DATABASE_VERSION}`)
    else if (current > DATABASE_VERSION) fail('PARSE_ERROR', `全局任务数据库版本 ${current} 高于当前支持的 ${DATABASE_VERSION}，请升级 ptask`)
    // org v2 schema guard: the one-time migration rewrites the tasks table
    // (stage_code → milestone_code). Normal entry points refuse to run against
    // a v1 database; `ptask migrate org-v2` opens the raw connection and is
    // the only writer allowed to cross the boundary. PTASK_MIGRATING=1 is set
    // (and restored) by the migration functions themselves so CLI startup code
    // (username/presence resolution) can read the untouched settings/projects
    // tables while the migration command is running; it never escapes the
    // process and never covers task-table writes.
    const stageColumn = db.prepare("SELECT 1 AS hit FROM pragma_table_info('tasks') WHERE name = 'stage_code'").get()
    if (stageColumn && process.env.PTASK_MIGRATING !== '1') {
      fail('SCHEMA_OUTDATED', '任务数据库仍为 v1 结构（含阶段层 stage_code 列）。请运行 ptask migrate org-v2 完成一次性迁移（自动全量备份后执行；阶段层弃用决策见 2026-12-28 老板拍板）')
    }
    // First initialization (new or upgraded pre-seed database): default the
    // global username to the user's global git user.name. An explicit empty
    // row is retained when the user clears the field later, so defaulting is
    // one-time and never overrides a deliberate clear.
    const existingUsername = db.prepare("SELECT 1 AS present FROM settings WHERE key = 'global_username'").get()
    if (!existingUsername) {
      let defaultName = ''
      try { defaultName = cleanUsername(globalGitUserName(), '默认全局用户名') } catch { defaultName = '' }
      db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('global_username', ?)").run(defaultName)
    }
    return db
  } catch (error) {
    try { db.close() } catch { /* already closed */ }
    if (error instanceof Error && error.code && error.code !== 'ERR_SQLITE_ERROR' && !/version/i.test(error.message || '')) throw error
    return translate(error)
  }
}

/* ------------------------------------------------- version v0.1.0 migration */

const V010_TARGET = 'v0.1.0'
const V010_DEFAULT_PATTERN = /^v\d+\.\d+\.\d+$/
const V010_LEGACY_TWO_PART = /^v\d+\.\d+$/
const V010_BASELINE_DESCRIPTION = 'v2 层级迁移前的全部里程碑归档于此；阶段层已按 2026-12-28 决策整体移除（不保留、不转标签）。版本号默认采用 v{x.y.z}，版本号即发版号。'

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

function combineBaselineDescription(base, merged) {
  const parts = []
  const seen = new Set()
  for (const text of [base, ...merged].map((value) => String(value || '').trim()).filter(Boolean)) {
    if (seen.has(text)) continue
    seen.add(text)
    parts.push(text)
  }
  return parts.join('\n\n') || V010_BASELINE_DESCRIPTION
}

/**
 * Pure rewrite of one project's org document to the v0.1.0 version baseline:
 * - legacy baseline v0.0 is renamed to v0.1.0;
 * - legacy two-part versions (e.g. v4.10) are folded into v0.1.0: their
 *   milestones move over and get contiguous v0.1.0-M<n> sequence numbers
 *   (old version order first, then old versionSeq/code);
 * - an active legacy version activates the merged v0.1.0; baseline-only
 *   projects keep their archived baseline;
 * - milestone codes (M-xxxx), task rows and history are untouched.
 */
export function rewriteOrgForV010(orgInput) {
  if (!orgInput || typeof orgInput !== 'object') {
    return { changed: false, org: orgInput, stats: { renamedBaseline: false, mergedVersions: [], remappedMilestones: 0, versionSeqReassigned: 0 } }
  }
  const org = cloneJson(orgInput)
  const versions = Array.isArray(org.versions) ? org.versions : []
  const milestones = Array.isArray(org.milestones) ? org.milestones : []
  const stats = { renamedBaseline: false, mergedVersions: [], remappedMilestones: 0, versionSeqReassigned: 0 }
  const beforeVersions = versions.map((entry) => ({ code: entry.code, status: entry.status, name: entry.name, order: Number(entry.order) || 0 }))
  const legacyBaseline = versions.find((entry) => entry.code === 'v0.0')
  const existingTarget = versions.find((entry) => entry.code === V010_TARGET)
  const mergeCandidates = versions.filter((entry) => entry.code !== 'v0.0' && entry.code !== V010_TARGET && V010_LEGACY_TWO_PART.test(String(entry.code || '')))
  if (!legacyBaseline && mergeCandidates.length === 0) {
    return { changed: false, org: orgInput, stats, beforeVersions, afterVersions: beforeVersions }
  }
  if (legacyBaseline) stats.renamedBaseline = true
  stats.mergedVersions = mergeCandidates.map((entry) => entry.code)
  const now = nowIso()
  const versionOrder = new Map(versions.map((entry) => [entry.code, Number(entry.order) || 0]))
  const originalVersion = new Map()
  for (const milestone of milestones) {
    originalVersion.set(milestone, milestone.versionCode === 'v0.0' ? V010_TARGET : milestone.versionCode)
  }
  const descParts = []
  const seenDesc = new Set()
  const pushDesc = (value) => {
    const clean = String(value || '').trim()
    if (!clean || seenDesc.has(clean)) return
    seenDesc.add(clean)
    descParts.push(clean)
  }
  if (existingTarget && existingTarget.description) pushDesc(existingTarget.description)
  else if (legacyBaseline && legacyBaseline.description) pushDesc(legacyBaseline.description)
  for (const entry of mergeCandidates) {
    if (entry.name) pushDesc(`原版本 ${entry.code}「${entry.name}」`)
    if (entry.description) pushDesc(entry.description)
  }
  const baseVersion = existingTarget || legacyBaseline || mergeCandidates[0] || {}
  let targetStatus = baseVersion.status || 'archived'
  let targetReleasedAt = existingTarget ? existingTarget.releasedAt || null : null
  if (mergeCandidates.some((entry) => entry.status === 'active')) {
    targetStatus = 'active'
    targetReleasedAt = null
  } else if (mergeCandidates.length > 0 && !existingTarget && !legacyBaseline) {
    const legacy = mergeCandidates[0]
    targetStatus = legacy.status === 'planning' ? 'planning' : legacy.status === 'released' ? 'released' : 'archived'
    targetReleasedAt = legacy.releasedAt || null
  }
  const involvedOrders = versions
    .filter((entry) => entry === existingTarget || entry === legacyBaseline || mergeCandidates.includes(entry))
    .map((entry) => Number(entry.order) || 0)
  const target = {
    ...baseVersion,
    code: V010_TARGET,
    name: mergeCandidates.length > 0 ? '基线版本（v0.1.0）' : baseVersion.name || '历史基线（默认版本）',
    description: descParts.length ? descParts.join('\n\n') : baseVersion.description || V010_BASELINE_DESCRIPTION,
    status: targetStatus,
    releasedAt: targetReleasedAt,
    order: involvedOrders.length ? Math.min(...involvedOrders) : 0,
    createdAt: baseVersion.createdAt || now,
    updatedAt: now,
    revision: (Number(baseVersion.revision) || 0) + 1,
  }
  const removed = new Set([legacyBaseline, existingTarget, ...mergeCandidates].filter(Boolean))
  const nextVersions = versions.filter((entry) => !removed.has(entry))
  nextVersions.push(target)
  nextVersions.sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0) || String(left.code).localeCompare(String(right.code)))
  org.versions = nextVersions

  const mergedCodes = new Set(mergeCandidates.map((entry) => entry.code))
  for (const milestone of milestones) {
    const old = originalVersion.get(milestone)
    if (mergedCodes.has(old)) {
      if (milestone.versionCode !== V010_TARGET) {
        milestone.versionCode = V010_TARGET
        stats.remappedMilestones += 1
      }
    } else if (old === V010_TARGET && milestone.versionCode === 'v0.0') {
      milestone.versionCode = V010_TARGET
    }
  }
  const targetMilestones = milestones
    .filter((entry) => entry.code !== 'default' && entry.versionCode === V010_TARGET)
    .sort((left, right) => {
      const leftOld = versionOrder.get(originalVersion.get(left)) ?? 0
      const rightOld = versionOrder.get(originalVersion.get(right)) ?? 0
      const leftSeq = Number.isInteger(left.versionSeq) && left.versionSeq > 0 ? left.versionSeq : Number.MAX_SAFE_INTEGER
      const rightSeq = Number.isInteger(right.versionSeq) && right.versionSeq > 0 ? right.versionSeq : Number.MAX_SAFE_INTEGER
      return leftOld - rightOld
        || leftSeq - rightSeq
        || (Number(left.order) || 0) - (Number(right.order) || 0)
        || String(left.code).localeCompare(String(right.code))
    })
  targetMilestones.forEach((milestone, index) => {
    const next = index + 1
    if (milestone.versionSeq !== next) {
      milestone.versionSeq = next
      stats.versionSeqReassigned += 1
    }
  })
  org.milestones = milestones
  org.version = 2
  org.revision = (Number(org.revision) || 0) + 1
  org.updatedAt = now
  const afterVersions = org.versions.map((entry) => ({ code: entry.code, status: entry.status, name: entry.name, order: Number(entry.order) || 0 }))
  return { changed: true, org, stats, beforeVersions, afterVersions }
}

function withDatabase(operation, file) {
  let db
  try {
    db = openDatabase(file)
    return operation(db)
  } catch (error) {
    return translate(error)
  } finally {
    if (db) {
      try { db.close() } catch { /* closed on failed open */ }
    }
  }
}

async function withDatabaseAsync(operation, file) {
  let db
  try {
    db = openDatabase(file)
    return await operation(db)
  } catch (error) {
    return translate(error)
  } finally {
    if (db) {
      try { db.close() } catch { /* already closed */ }
    }
  }
}

let writeTail = Promise.resolve()

/** Serialize async writers in one process; SQLite serializes other processes. */
export function withWriteLock(operation) {
  const run = writeTail.then(operation, operation)
  writeTail = run.then(() => undefined, () => undefined)
  return run
}

function parseMaybe(file, label) {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail('PARSE_ERROR', `${label} 不是合法 JSON：${error.message}`)
  }
}

function legacyFilesOf(root, config) {
  const configured = config || {}
  return {
    tasks: path.resolve(root, configured.store?.path || 'docs/ptask/tasks.json'),
    archive: path.resolve(root, configured.archive?.path || 'docs/ptask/archive.json'),
    org: path.resolve(root, configured.milestones?.path || 'docs/ptask/milestones.json'),
    tags: path.resolve(root, configured.tags?.path || 'docs/ptask/tags.json'),
    history: path.resolve(root, configured.history?.path || 'docs/ptask/history.jsonl'),
  }
}

/** Existing pre-SQLite files for one project; also used by explicit legacy migration. */
export function legacySnapshotFiles(root, config) {
  return Object.values(legacyFilesOf(root, config)).filter((file) => existsSync(file))
}

/** Retain originals when migration fails: make the recovery path explicit in the error. */
function migrationFailure(error, retained) {
  if (retained.length && error && typeof error === 'object' && typeof error.message === 'string' && !error.message.includes('旧快照已保留')) {
    error.message = `${error.message}；旧快照已保留在原位置：${retained.join('、')}。修复或恢复可读文件后重试，数据未丢失`
  }
  return error
}

export function readLegacyProjectData(root, config, name) {
  return legacyState(root, config, name)
}

function legacyState(root, config, name) {
  const configured = config || {}
  const { tasks: tasksFile, archive: archiveFile, org: orgFile, tags: tagsFile, history: historyFile } = legacyFilesOf(root, config)
  const rawBoard = parseMaybe(tasksFile, 'tasks.json')
  const sourceVersion = rawBoard && Number.isFinite(Number(rawBoard.version)) ? Number(rawBoard.version) : null
  const rawArchive = parseMaybe(archiveFile, 'archive.json')
  let org = null
  if (existsSync(orgFile)) {
    try { org = JSON.parse(readFileSync(orgFile, 'utf8')) } catch (error) { fail('PARSE_ERROR', `里程碑文件不是合法 JSON：${error.message}`) }
    if (!org || typeof org !== 'object' || Array.isArray(org) || !Array.isArray(org.milestones)) {
      fail('PARSE_ERROR', '里程碑旧快照结构无效：需要包含 milestones 数组（v1 可含 stages，导入时升级为 v2）')
    }
  }
  // org v2: stage-era legacy data is upgraded on import — tasks resolve their
  // milestone through the old stage→milestone relation BEFORE normalization
  // drops stageCode, and the org document becomes versions+milestones.
  if (rawBoard || rawArchive || org) {
    const upgraded = upgradeV1ToV2({
      board: rawBoard || undefined,
      archive: rawArchive || undefined,
      org: org || undefined,
    })
    if (rawBoard && upgraded.board) rawBoard.tasks = upgraded.board.tasks
    if (rawArchive && upgraded.archive) rawArchive.tasks = upgraded.archive.tasks
    if (upgraded.org) org = upgraded.org
  }
  let board
  if (rawBoard) {
    normalizeBoard(rawBoard)
    deriveParents(rawBoard)
    validateBoard(rawBoard)
    board = rawBoard
  } else {
    board = emptyBoard(name || path.basename(path.resolve(root)) || 'project')
  }
  let archive
  if (rawArchive) {
    normalizeArchive(rawArchive)
    validateArchive(rawArchive)
    archive = rawArchive
  } else {
    archive = emptyArchive(name || path.basename(path.resolve(root)) || 'project')
  }
  let tagFile = null
  if (existsSync(tagsFile)) {
    try { tagFile = JSON.parse(readFileSync(tagsFile, 'utf8')) } catch (error) { fail('PARSE_ERROR', `标签文件不是合法 JSON：${error.message}`) }
    if (!tagFile || typeof tagFile !== 'object' || Array.isArray(tagFile) || !Array.isArray(tagFile.tags)) {
      fail('PARSE_ERROR', '标签旧快照结构无效：需要包含 tags 数组')
    }
  }
  const history = []
  if (existsSync(historyFile)) {
    for (const line of readFileSync(historyFile, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line)
        if (entry && typeof entry === 'object') history.push(entry)
      } catch { /* torn tail is not fatal */ }
    }
  }
  return {
    name: board.project || name || path.basename(path.resolve(root)) || 'project',
    rawVersion: sourceVersion,
    state: {
      board: { version: STORE_VERSION, project: board.project, nextId: board.nextId, revision: board.revision, updatedAt: board.updatedAt },
      archive: { version: ARCHIVE_VERSION, revision: archive.revision, updatedAt: archive.updatedAt },
      org,
      tags: tagFile,
    },
    board,
    archive,
    history,
  }
}

function taskParams(projectId, task, archived, position) {
  return [
    projectId,
    task.id,
    task.parentId || null,
    task.status,
    task.priority,
    task.holder || null,
    task.milestoneCode || 'default',
    archived ? 1 : 0,
    position,
    task.updatedAt || null,
    JSON.stringify(task),
  ]
}

const TASK_UPSERT = `INSERT INTO tasks
  (project_id, task_id, parent_id, status, priority, holder, milestone_code, archived, position, updated_at, task_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(project_id, task_id) DO UPDATE SET
    parent_id=excluded.parent_id, status=excluded.status, priority=excluded.priority,
    holder=excluded.holder, milestone_code=excluded.milestone_code, archived=excluded.archived,
    position=excluded.position, updated_at=excluded.updated_at, task_json=excluded.task_json`

function saveAllTasks(db, projectId, board, archive) {
  db.prepare('DELETE FROM tasks WHERE project_id = ?').run(projectId)
  const upsert = db.prepare(TASK_UPSERT)
  board.tasks.forEach((task, index) => upsert.run(...taskParams(projectId, task, false, index)))
  archive.tasks.forEach((task, index) => upsert.run(...taskParams(projectId, task, true, index)))
}

function rowView(row) {
  if (!row) return null
  return { ...row, state: JSON.parse(row.state_json) }
}

/**
 * Read/create a project row. A missing row is the one-time legacy import:
 * existing JSON files are read once and copied into SQLite; later JSON edits
 * are ignored until explicitly imported as a snapshot.
 */
export function ensureProject(root, config, name) {
  const key = projectKey(root)
  return withDatabase((db) => {
    const found = db.prepare('SELECT * FROM projects WHERE project_key = ?').get(key)
    if (found) return rowView(found)
    const migratedFiles = legacySnapshotFiles(root, config)
    let loaded
    try {
      loaded = legacyState(root, config, name)
    } catch (error) {
      throw migrationFailure(error, migratedFiles)
    }
    const stamp = nowIso()
    db.exec('BEGIN IMMEDIATE')
    try {
      const inserted = db.prepare('INSERT INTO projects (project_key, root, name, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(key, path.resolve(root), loaded.name, JSON.stringify(loaded.state), stamp, stamp)
      const id = Number(inserted.lastInsertRowid)
      saveAllTasks(db, id, loaded.board, loaded.archive)
      const hist = db.prepare('INSERT INTO history (project_id, at, revision, action, actor, entry_json) VALUES (?, ?, ?, ?, ?, ?)')
      for (const entry of loaded.history) {
        hist.run(id, String(entry.at || stamp), Number.isInteger(entry.revision) ? entry.revision : null, entry.action ? String(entry.action) : null, entry.by ? String(entry.by) : null, JSON.stringify(entry))
      }
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* original error wins */ }
      throw migrationFailure(error, migratedFiles)
    }
    // One-time compatibility upgrade: only after the SQLite transaction has
    // committed do we remove originals. Old files are never generated again.
    const cleanupWarnings = []
    for (const file of migratedFiles) {
      try { rmSync(file, { force: true }) } catch (error) { cleanupWarnings.push(`${file}（${error.code || error.message}）`) }
    }
    if (cleanupWarnings.length) {
      const row = db.prepare('SELECT * FROM projects WHERE project_key = ?').get(key)
      return { ...rowView(row), migrationWarnings: cleanupWarnings }
    }
    return rowView(db.prepare('SELECT * FROM projects WHERE project_key = ?').get(key))
  })
}

function rowsToTasks(rows) {
  return rows.map((row) => JSON.parse(row.task_json))
}

export function readBoardFromDb(root, config) {
  const row = ensureProject(root, config)
  const state = row.state?.board || {}
  return withDatabase((db) => ({
    version: STORE_VERSION,
    project: state.project || row.name,
    nextId: state.nextId || 1,
    revision: state.revision || 0,
    updatedAt: state.updatedAt || row.updated_at,
    tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 0 ORDER BY position, task_id').all(row.id)),
  }))
}

export function readArchiveFromDb(root, config) {
  const row = ensureProject(root, config)
  const state = row.state?.archive || {}
  return withDatabase((db) => ({
    version: ARCHIVE_VERSION,
    project: row.state?.board?.project || row.name,
    revision: state.revision || 0,
    updatedAt: state.updatedAt || row.updated_at,
    tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 1 ORDER BY position, task_id').all(row.id)),
  }))
}

/** Replace only the project header portion of state_json and return a merged state. */
export function writeBoardDocument(db, projectId, state, board) {
  const next = {
    ...state,
    board: { version: STORE_VERSION, project: board.project, nextId: board.nextId, revision: board.revision, updatedAt: board.updatedAt },
  }
  db.prepare('UPDATE projects SET name = ?, state_json = ?, updated_at = ? WHERE id = ?').run(board.project || '', JSON.stringify(next), board.updatedAt || nowIso(), projectId)
  return next
}

export function writeArchiveDocument(db, projectId, state, archive) {
  const next = { ...state, archive: { version: ARCHIVE_VERSION, revision: archive.revision, updatedAt: archive.updatedAt } }
  db.prepare('UPDATE projects SET state_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), archive.updatedAt || nowIso(), projectId)
  return next
}

export function upsertTaskRow(db, projectId, task, archived, position) {
  db.prepare(TASK_UPSERT).run(...taskParams(projectId, task, archived, position))
}

export function deleteTaskRow(db, projectId, taskId) {
  db.prepare('DELETE FROM tasks WHERE project_id = ? AND task_id = ?').run(projectId, taskId)
}

export function readDocumentSync(root, config, kind) {
  const row = ensureProject(root, config)
  return row.state?.[kind] ?? null
}

/** Persist one document (org/tags) and its optional timeline entry atomically. */
export async function writeDocument(root, config, kind, value, historyEntry, name) {
  return withWriteLock(async () => {
    const row = ensureProject(root, config, name)
    return withDatabase((db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const fresh = rowView(db.prepare('SELECT * FROM projects WHERE id = ?').get(row.id))
        const state = { ...fresh.state, [kind]: value }
        const stamp = nowIso()
        db.prepare('UPDATE projects SET state_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(state), stamp, row.id)
        if (historyEntry) insertHistory(db, row.id, historyEntry)
        db.exec('COMMIT')
        return fresh
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* original wins */ }
        throw error
      }
    })
  })
}

export function insertHistory(db, projectId, entry) {
  db.prepare('INSERT INTO history (project_id, at, revision, action, actor, entry_json) VALUES (?, ?, ?, ?, ?, ?)').run(
    projectId,
    String(entry.at || nowIso()),
    Number.isInteger(entry.revision) ? entry.revision : null,
    entry.action ? String(entry.action) : null,
    entry.by ? String(entry.by) : null,
    JSON.stringify(entry),
  )
}

export function appendHistoryEntry(root, config, entry) {
  const row = ensureProject(root, config)
  withDatabase((db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      insertHistory(db, row.id, entry)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* original wins */ }
      throw error
    }
  })
}

export function readHistoryEntries(root, config) {
  const row = ensureProject(root, config)
  return withDatabase((db) => db.prepare('SELECT entry_json FROM history WHERE project_id = ? ORDER BY seq').all(row.id).map((r) => JSON.parse(r.entry_json)))
}

export function clearHistoryEntries(root, config) {
  const row = ensureProject(root, config)
  return withDatabase((db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const count = db.prepare('SELECT COUNT(*) AS count FROM history WHERE project_id = ?').get(row.id).count
      db.prepare('DELETE FROM history WHERE project_id = ?').run(row.id)
      db.exec('COMMIT')
      return Number(count)
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* original wins */ }
      throw error
    }
  })
}

/** Row count and stored byte size of one project's change history. */
export function historyStatsFor(root, config) {
  const record = projectRecordByKey(projectKey(root))
  if (!record) return { count: 0, bytes: 0, firstAt: null, lastAt: null }
  return withDatabase((db) => {
    const row = db
      .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(entry_json AS BLOB))), 0) AS bytes, MIN(at) AS firstAt, MAX(at) AS lastAt FROM history WHERE project_id = ?')
      .get(record.id)
    return { count: Number(row.count) || 0, bytes: Number(row.bytes) || 0, firstAt: row.firstAt || null, lastAt: row.lastAt || null }
  })
}

/**
 * Delete history entries older than `beforeIso` for one project. `dryRun`
 * counts matching rows/bytes without deleting. Only the change log is
 * affected — tasks, archive, org and tags stay untouched.
 */
export function pruneHistoryEntries(root, config, beforeIso, options = {}) {
  const record = projectRecordByKey(projectKey(root))
  const before = historyStatsFor(root, config)
  if (!record) return { dryRun: Boolean(options.dryRun), deleted: 0, matched: 0, matchedBytes: 0, cutoff: beforeIso, before, after: before }
  return withDatabase((db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const targets = db
        .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(entry_json AS BLOB))), 0) AS bytes FROM history WHERE project_id = ? AND at < ?')
        .get(record.id, beforeIso)
      const matched = Number(targets.count) || 0
      const matchedBytes = Number(targets.bytes) || 0
      let deleted = 0
      if (!options.dryRun && matched > 0) {
        const result = db.prepare('DELETE FROM history WHERE project_id = ? AND at < ?').run(record.id, beforeIso)
        deleted = Number(result.changes) || 0
      }
      const remaining = db
        .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(entry_json AS BLOB))), 0) AS bytes FROM history WHERE project_id = ?')
        .get(record.id)
      const after = { count: Number(remaining.count) || 0, bytes: Number(remaining.bytes) || 0 }
      db.exec('COMMIT')
      return { dryRun: Boolean(options.dryRun), deleted, matched, matchedBytes, cutoff: beforeIso, before, after }
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* original wins */ }
      throw error
    }
  })
}

/* --------------------------------------------------------- SQLite task store */

export class SqliteTodoStore {
  constructor(root, config) {
    this.root = path.resolve(root)
    this.config = config
    this.file = path.join(this.root, config.store?.path || 'docs/ptask/tasks.json')
    this.archiveFile = path.join(this.root, config.archive?.path || 'docs/ptask/archive.json')
    this.historyFile = path.join(this.root, config.history?.path || 'docs/ptask/history.jsonl')
    this.dbFile = globalDatabasePath()
    this.queue = Promise.resolve()
  }

  async read() {
    if (isFileLedger(this.root)) {
      const board = fileReadBoardSync(this.root, this.config)
      normalizeBoard(board); deriveParents(board); validateBoard(board)
      return board
    }
    const board = readBoardFromDb(this.root, this.config)
    normalizeBoard(board)
    deriveParents(board)
    validateBoard(board)
    return board
  }

  readSync() {
    try {
      if (isFileLedger(this.root)) {
        const board = fileReadBoardSync(this.root, this.config)
        normalizeBoard(board); deriveParents(board); validateBoard(board)
        return board
      }
      const board = readBoardFromDb(this.root, this.config)
      normalizeBoard(board)
      deriveParents(board)
      validateBoard(board)
      return board
    } catch {
      return null
    }
  }

  async readArchive() {
    if (isFileLedger(this.root)) {
      const archive = fileReadArchiveSync(this.root, this.config)
      normalizeArchive(archive); validateArchive(archive)
      return archive
    }
    const archive = readArchiveFromDb(this.root, this.config)
    normalizeArchive(archive)
    validateArchive(archive)
    return archive
  }

  readArchiveSync() {
    try { return isFileLedger(this.root) ? fileReadArchiveSync(this.root, this.config) : readArchiveFromDb(this.root, this.config) } catch { return null }
  }

  async readActiveRaw() { return isFileLedger(this.root) ? fileReadBoardSync(this.root, this.config) : readBoardFromDb(this.root, this.config) }
  async readArchiveRaw() { return isFileLedger(this.root) ? fileReadArchiveSync(this.root, this.config) : readArchiveFromDb(this.root, this.config) }
  // D3 (2026-12-29): no event stream is kept for file-ledger projects; history reads return empty.
  async readHistoryLog() { return isFileLedger(this.root) ? [] : readHistoryEntries(this.root, this.config) }
  async historyStats() { return isFileLedger(this.root) ? { count: 0, bytes: 0 } : historyStatsFor(this.root, this.config) }
  async pruneHistory(beforeIso, options = {}) { return isFileLedger(this.root) ? { removed: 0, remaining: 0, dryRun: Boolean(options.dryRun) } : pruneHistoryEntries(this.root, this.config, beforeIso, options) }

  async readHistory(limit = 20, taskId) {
    if (this.config.history?.enabled === false) return []
    const entries = await this.readHistoryLog()
    const filtered = taskId ? entries.filter((entry) => (entry.taskIds || []).includes(taskId)) : entries
    return filtered.slice(-limit).reverse()
  }

  async findHistory(predicate, limit = 20) {
    if (this.config.history?.enabled === false) return { entries: [], total: 0, matched: 0 }
    const all = await this.readHistoryLog()
    const matched = all.filter((entry) => !predicate || predicate(entry))
    return { entries: matched.slice(-limit).reverse(), total: all.length, matched: matched.length }
  }

  async clearHistory() {
    if (isFileLedger(this.root)) return { cleared: 0 }
    if (this.config.history?.enabled === false) return { cleared: 0 }
    return this.enqueue(async () => ({ cleared: clearHistoryEntries(this.root, this.config) }))
  }

  enqueue(operation) {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /** One SQLite transaction covers the board delta and its history event. */
  async mutate(action, by, mutator, meta = {}) {
    if (isFileLedger(this.root)) return fileMutateBoard(this.root, this.config, action, by, mutator, meta)
    return this.enqueue(() => withWriteLock(async () => {
      const row = ensureProject(this.root, this.config)
      return withDatabaseAsync(async (db) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const result = await this.#mutateInTransaction(db, row.id, action, by, mutator, meta)
          db.exec('COMMIT')
          return result
        } catch (error) {
          try { db.exec('ROLLBACK') } catch { /* original wins */ }
          throw error
        }
      })
    }))
  }

  async #mutateInTransaction(db, projectId, action, by, mutator, meta = {}) {
    const fresh = rowView(db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId))
    const state = fresh.state
    const header = state.board || {}
    const board = {
      version: STORE_VERSION,
      project: header.project || fresh.name,
      nextId: header.nextId || 1,
      revision: header.revision || 0,
      updatedAt: header.updatedAt || fresh.updated_at,
      tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 0 ORDER BY position, task_id').all(projectId)),
    }
    normalizeBoard(board)
    deriveParents(board)
    validateBoard(board)
    const before = new Map(board.tasks.map((task) => [task.id, structuredClone(task)]))
    const originalOrder = new Map(board.tasks.map((task, index) => [task.id, index]))
    const result = (await mutator(board)) || {}
    board.revision += 1
    board.updatedAt = nowIso()
    deriveParents(board)
    validateBoard(board)
    const changed = new Set(result.changedTasks || [])
    for (const transition of this.transitionsOf(before, board.tasks)) changed.add(transition.id)
    // Some actions (for example causes) update a second task without naming
    // it in changedTasks. SQLite persists a delta, so detect those too.
    for (const task of board.tasks) {
      const previous = before.get(task.id)
      if (previous && JSON.stringify(previous) !== JSON.stringify(task)) changed.add(task.id)
    }
    for (const id of changed) {
      const task = board.tasks.find((candidate) => candidate.id === id)
      if (task) task.revision = Math.max(1, (task.revision || 0) + 1)
    }
    for (const id of changed) {
      const task = board.tasks.find((candidate) => candidate.id === id)
      if (task) upsertTaskRow(db, projectId, task, false, originalOrder.has(id) ? originalOrder.get(id) : board.tasks.indexOf(task))
      else deleteTaskRow(db, projectId, id)
    }
    const nextState = writeBoardDocument(db, projectId, state, board)
    const transitions = this.transitionsOf(before, board.tasks)
    if (this.config.history?.enabled !== false) {
      insertHistory(db, projectId, {
        at: nowIso(), revision: board.revision, action, by: by || 'system', taskIds: [...changed], transitions,
        // Which session made this write (null for legacy/UI/host writes);
        // makes cross-session ledger activity auditable after the fact.
        session: meta.session || null,
        // Cross-session takeover: who was holding the task and the presence
        // evidence that justified taking it over (null for ordinary actions).
        ...(meta.takeover ? { takeover: meta.takeover } : {}),
        before: [...changed].map((id) => before.get(id)).filter(Boolean).map(compactSnapshot),
        after: [...changed].map((id) => board.tasks.find((task) => task.id === id)).filter(Boolean).map(compactSnapshot),
      })
    }
    void nextState
    return { board, result }
  }

  /**
   * One transaction over the archived rows. The archive is a separate document
   * from the board, so mutations that must cover archived tasks (for example
   * person-spelling repair) go through this mirror of mutate().
   */
  async mutateArchive(action, by, mutator) {
    if (isFileLedger(this.root)) return fileMutateArchive(this.root, this.config, action, by, mutator)
    return this.enqueue(() => withWriteLock(async () => {
      const row = ensureProject(this.root, this.config)
      return withDatabaseAsync(async (db) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const state = rowView(db.prepare('SELECT * FROM projects WHERE id = ?').get(row.id)).state
          const ah = state.archive || {}
          const archive = {
            version: ARCHIVE_VERSION,
            revision: ah.revision || 0,
            updatedAt: ah.updatedAt,
            tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 1 ORDER BY position, task_id').all(row.id)),
          }
          normalizeArchive(archive)
          const result = (await mutator(archive)) || {}
          archive.revision += 1
          archive.updatedAt = nowIso()
          validateArchive(archive)
          archive.tasks.forEach((task, index) => upsertTaskRow(db, row.id, task, true, index))
          writeArchiveDocument(db, row.id, state, archive)
          if (this.config.history?.enabled !== false) {
            insertHistory(db, row.id, {
              at: nowIso(),
              revision: archive.revision,
              action,
              by: by || 'system',
              taskIds: [...(result.changedTasks || [])],
              transitions: [],
              before: [],
              after: [],
            })
          }
          db.exec('COMMIT')
          return { archive, result }
        } catch (error) {
          try { db.exec('ROLLBACK') } catch { /* original wins */ }
          throw error
        }
      })
    }))
  }

  transitionsOf(before, afterTasks) {
    const afterById = new Map(afterTasks.map((task) => [task.id, task]))
    const transitions = []
    for (const [id, previous] of before) {
      const next = afterById.get(id)
      if (previous.status !== (next ? next.status : null)) transitions.push({ id, from: previous.status, to: next ? next.status : null })
    }
    for (const [id, next] of afterById) if (!before.has(id)) transitions.push({ id, from: null, to: next.status })
    return transitions
  }

  async appendHistory(entry) {
    if (isFileLedger(this.root)) return
    appendHistoryEntry(this.root, this.config, entry)
  }

  async archiveTasks(ids, by) {
    if (isFileLedger(this.root)) return fileArchiveTasks(this.root, this.config, ids, by)
    return this.enqueue(() => withWriteLock(async () => {
      const row = ensureProject(this.root, this.config)
      return withDatabase((db) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const fresh = rowView(db.prepare('SELECT * FROM projects WHERE id = ?').get(row.id))
          const state = fresh.state
          const bh = state.board || {}
          const ah = state.archive || {}
          const board = { version: STORE_VERSION, project: bh.project || fresh.name, nextId: bh.nextId || 1, revision: bh.revision || 0, updatedAt: bh.updatedAt, tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 0 ORDER BY position, task_id').all(row.id)) }
          const archive = { version: ARCHIVE_VERSION, revision: ah.revision || 0, updatedAt: ah.updatedAt, tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 1 ORDER BY position, task_id').all(row.id)) }
          normalizeBoard(board); deriveParents(board); validateBoard(board); normalizeArchive(archive); validateArchive(archive)
          const archivedIds = new Set(archive.tasks.map((task) => task.id))
          const seen = new Set(); const moved = []; const skipped = []; const before = []
          for (const raw of Array.isArray(ids) ? ids : []) {
            const id = String(raw == null ? '' : raw).trim()
            if (!id || seen.has(id)) continue
            seen.add(id)
            const task = board.tasks.find((candidate) => candidate.id === id)
            if (!task) { const archived = archivedIds.has(id); skipped.push({ id, reason: archived ? `${id} 已归档` : `没有任务 ${id}`, reasonCode: archived ? 'ARCHIVED' : 'NOT_FOUND' }); continue }
            if (task.status !== 'done') { skipped.push({ id, reason: `${id} 不是已完成任务，不能归档`, reasonCode: 'NOT_DONE' }); continue }
            if (board.tasks.some((candidate) => candidate.parentId === id)) { skipped.push({ id, reason: `${id} 还有子任务，先处理子任务再归档`, reasonCode: 'HAS_CHILDREN' }); continue }
            before.push(compactSnapshot(task))
            board.tasks = board.tasks.filter((candidate) => candidate.id !== id)
            archive.tasks.push({ ...task, archivedAt: nowIso(), archivedBy: by || 'manual' })
            moved.push(id)
          }
          if (moved.length) {
            board.revision += 1; board.updatedAt = nowIso(); archive.revision += 1; archive.updatedAt = nowIso()
            validateBoard(board); validateArchive(archive)
            const stamp = nowIso()
            for (const id of moved) {
              const task = board.tasks.find((candidate) => candidate.id === id)
              void task
            }
            // Remove active rows, then insert the archived copies.
            for (const id of moved) deleteTaskRow(db, row.id, id)
            archive.tasks.forEach((task, index) => { if (moved.includes(task.id)) upsertTaskRow(db, row.id, task, true, index) })
            let nextState = writeBoardDocument(db, row.id, state, board)
            nextState = writeArchiveDocument(db, row.id, nextState, archive)
            insertHistory(db, row.id, { at: stamp, revision: board.revision, action: 'archive', by: by || 'manual', taskIds: moved, transitions: [], before, after: moved.map((id) => archive.tasks.find((task) => task.id === id)).map(compactSnapshot) })
          }
          db.exec('COMMIT')
          return { board, archive, moved, skipped }
        } catch (error) {
          try { db.exec('ROLLBACK') } catch { /* original wins */ }
          throw error
        }
      })
    }))
  }

  async archiveTask(id, by) {
    const result = await this.archiveTasks([id], by)
    const miss = result.skipped.find((entry) => entry.id === id)
    if (miss) fail(miss.reasonCode === 'NOT_FOUND' || miss.reasonCode === 'ARCHIVED' ? 'NOT_FOUND' : 'CONFLICT', miss.reason)
    return { board: result.board, archive: result.archive, moved: result.moved, skipped: result.skipped }
  }

  async unarchiveTask(id, by) {
    if (isFileLedger(this.root)) return fileUnarchiveTask(this.root, this.config, id, by)
    return this.enqueue(() => withWriteLock(async () => {
      const row = ensureProject(this.root, this.config)
      return withDatabase((db) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const fresh = rowView(db.prepare('SELECT * FROM projects WHERE id = ?').get(row.id)); const state = fresh.state
          const bh = state.board || {}; const ah = state.archive || {}
          const board = { version: STORE_VERSION, project: bh.project || fresh.name, nextId: bh.nextId || 1, revision: bh.revision || 0, updatedAt: bh.updatedAt, tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 0 ORDER BY position, task_id').all(row.id)) }
          const archive = { version: ARCHIVE_VERSION, revision: ah.revision || 0, updatedAt: ah.updatedAt, tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 1 ORDER BY position, task_id').all(row.id)) }
          normalizeBoard(board); normalizeArchive(archive)
          const task = archive.tasks.find((candidate) => candidate.id === id)
          if (!task) fail('NOT_FOUND', `归档里没有任务 ${id}`)
          const archivePosition = archive.tasks.indexOf(task)
          archive.tasks = archive.tasks.filter((candidate) => candidate.id !== id)
          archive.revision += 1; archive.updatedAt = nowIso()
          const restored = { ...task, archivedAt: null, archivedBy: null, archiveExempt: true, updatedAt: nowIso() }
          board.tasks.push(restored); deriveParents(board); board.revision += 1; board.updatedAt = nowIso()
          validateBoard(board); validateArchive(archive)
          deleteTaskRow(db, row.id, id)
          upsertTaskRow(db, row.id, restored, false, board.tasks.length - 1)
          // Re-index remaining archived rows after removal.
          archive.tasks.forEach((entry, index) => upsertTaskRow(db, row.id, entry, true, index))
          void archivePosition
          let next = writeBoardDocument(db, row.id, state, board)
          next = writeArchiveDocument(db, row.id, next, archive)
          insertHistory(db, row.id, { at: nowIso(), revision: board.revision, action: 'unarchive', by: by || 'manual', taskIds: [id], transitions: [], before: [compactSnapshot(task)], after: [compactSnapshot(restored)] })
          db.exec('COMMIT')
          return { board, archive }
        } catch (error) {
          try { db.exec('ROLLBACK') } catch { /* original wins */ }
          throw error
        }
      })
    }))
  }

  async purgeArchived(id) {
    if (isFileLedger(this.root)) return filePurgeArchived(this.root, this.config, id)
    return this.enqueue(() => withWriteLock(async () => {
      const row = ensureProject(this.root, this.config)
      return withDatabase((db) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const fresh = rowView(db.prepare('SELECT * FROM projects WHERE id = ?').get(row.id)); const state = fresh.state; const ah = state.archive || {}
          const archive = { version: ARCHIVE_VERSION, revision: ah.revision || 0, updatedAt: ah.updatedAt, tasks: rowsToTasks(db.prepare('SELECT task_json FROM tasks WHERE project_id = ? AND archived = 1 ORDER BY position, task_id').all(row.id)) }
          normalizeArchive(archive); validateArchive(archive)
          const index = archive.tasks.findIndex((task) => task.id === id)
          if (index === -1) fail('NOT_FOUND', `归档里没有任务 ${id}`)
          archive.tasks.splice(index, 1); archive.revision += 1; archive.updatedAt = nowIso(); validateArchive(archive)
          deleteTaskRow(db, row.id, id)
          archive.tasks.forEach((entry, pos) => upsertTaskRow(db, row.id, entry, true, pos))
          writeArchiveDocument(db, row.id, state, archive)
          db.exec('COMMIT')
          return { archive }
        } catch (error) {
          try { db.exec('ROLLBACK') } catch { /* original wins */ }
          throw error
        }
      })
    }))
  }
}

function compactSnapshot(task) {
  return { id: task.id, title: task.title, status: task.status, priority: task.priority, urgency: task.urgency, holder: task.holder, doneVersion: task.doneVersion, doneEvidence: task.doneEvidence, archivedAt: task.archivedAt, archivedBy: task.archivedBy }
}

/* ----------------------------------------------------- whole-project operations */

/** Initialize an empty project in SQLite. Returns false when already initialized. */
export function initializeProject(root, config, board, org) {
  const key = projectKey(root)
  return withDatabase((db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const found = db.prepare('SELECT id FROM projects WHERE project_key = ?').get(key)
      if (found) { db.exec('COMMIT'); return false }
      const stamp = nowIso()
      const archive = emptyArchive(board.project)
      const state = {
        board: { version: STORE_VERSION, project: board.project, nextId: board.nextId, revision: board.revision, updatedAt: board.updatedAt || stamp },
        archive: { version: ARCHIVE_VERSION, revision: archive.revision, updatedAt: archive.updatedAt || stamp },
        org: org || null,
        tags: { version: 1, revision: 0, updatedAt: stamp, tags: [] },
      }
      const info = db.prepare('INSERT INTO projects (project_key, root, name, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(key, path.resolve(root), board.project, JSON.stringify(state), stamp, stamp)
      const id = Number(info.lastInsertRowid)
      saveAllTasks(db, id, board, archive)
      db.exec('COMMIT')
      return true
    } catch (error) { try { db.exec('ROLLBACK') } catch {} throw error }
  })
}

export function projectExists(root) {
  return withDatabase((db) => Boolean(db.prepare('SELECT 1 AS ok FROM projects WHERE project_key = ?').get(projectKey(root))))
}

export function databaseInfo(root) {
  const row = ensureProject(root, {})
  return { path: globalDatabasePath(), projectId: row.id, name: row.name, state: row.state }
}

/** Raw persisted records for explicit backup export; includes history in chronological order. */
export function exportProjectRecords(root, config) {
  const row = ensureProject(root, config)
  return withDatabase((db) => ({
    databasePath: globalDatabasePath(),
    state: row.state,
    project: row.name,
    board: readBoardFromDb(root, config),
    archive: readArchiveFromDb(root, config),
    history: db.prepare('SELECT entry_json FROM history WHERE project_id = ? ORDER BY seq').all(row.id).map((item) => JSON.parse(item.entry_json)),
  }))
}

function validateBundleState(board, archive, org, tags) {
  normalizeBoard(board); deriveParents(board); validateBoard(board)
  normalizeArchive(archive); validateArchive(archive)
  if (org !== null && org !== undefined) {
    if (typeof org !== 'object' || !Array.isArray(org.milestones) || !Array.isArray(org.versions)) {
      fail('PARSE_ERROR', '快照中的 org 结构无效：org v2 需要 versions 与 milestones 数组')
    }
    if (org.stages !== undefined) fail('PARSE_ERROR', '快照包含已弃用的 stages（阶段层已整体移除，2026-12-28 决策）')
  }
  if (tags !== null && tags !== undefined) {
    if (typeof tags !== 'object' || !Array.isArray(tags.tags)) fail('PARSE_ERROR', '快照中的 tags.json 结构无效')
  }
}

/** Transactional full restore/import of validated snapshot data for one project. */
export async function replaceProjectData(root, config, payload, options = {}) {
  return withWriteLock(async () => {
    const id = ensureProject(root, config, options.name).id
    return withDatabase((db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const fresh = rowView(db.prepare('SELECT * FROM projects WHERE id = ?').get(id))
        const previous = fresh.state || {}
        const board = structuredClone(payload.board)
        const archive = structuredClone(payload.archive || emptyArchive(board.project))
        const org = payload.org !== undefined ? structuredClone(payload.org) : (previous.org ?? null)
        const tags = payload.tags !== undefined ? structuredClone(payload.tags) : (previous.tags ?? null)
        // org v2: imported payloads may still carry stage-era data (old
        // snapshots); upgrade once here so stored data is always v2.
        const upgraded = upgradeV1ToV2({ board, archive, org: org ?? undefined })
        const finalBoard = upgraded.board || board
        const finalArchive = upgraded.archive || archive
        const finalOrg = upgraded.org ?? org
        validateBundleState(finalBoard, finalArchive, finalOrg, tags)
        const stamp = nowIso()
        const state = {
          board: { version: STORE_VERSION, project: finalBoard.project || options.name || fresh.name, nextId: finalBoard.nextId, revision: finalBoard.revision, updatedAt: finalBoard.updatedAt || stamp },
          archive: { version: ARCHIVE_VERSION, revision: finalArchive.revision || 0, updatedAt: finalArchive.updatedAt || stamp },
          org: finalOrg ? { ...finalOrg, updatedAt: finalOrg.updatedAt || stamp } : null,
          tags: tags ? { ...tags, updatedAt: tags.updatedAt || stamp } : null,
        }
        const title = finalBoard.project || options.name || fresh.name
        db.prepare('UPDATE projects SET name = ?, state_json = ?, updated_at = ? WHERE id = ?').run(title, JSON.stringify(state), stamp, id)
        saveAllTasks(db, id, finalBoard, finalArchive)
        if (options.replaceHistory) {
          db.prepare('DELETE FROM history WHERE project_id = ?').run(id)
          const hist = db.prepare('INSERT INTO history (project_id, at, revision, action, actor, entry_json) VALUES (?, ?, ?, ?, ?, ?)')
          for (const entry of Array.isArray(payload.history) ? payload.history : []) hist.run(id, String(entry.at || stamp), Number.isInteger(entry.revision) ? entry.revision : null, entry.action ? String(entry.action) : null, entry.by ? String(entry.by) : null, JSON.stringify(entry))
        }
        db.exec('COMMIT')
        return { ok: true, project: title, tasks: board.tasks.length, archived: archive.tasks.length }
      } catch (error) { try { db.exec('ROLLBACK') } catch {} throw error }
    })
  })
}

/** Explicitly reset a project's history (legacy migration semantics). */
export function replaceProjectHistory(root, config, entries) {
  const row = ensureProject(root, config)
  withDatabase((db) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('DELETE FROM history WHERE project_id = ?').run(row.id)
      for (const entry of entries || []) insertHistory(db, row.id, entry)
      db.exec('COMMIT')
    } catch (error) { try { db.exec('ROLLBACK') } catch {} throw error }
  })
}

/* ----------------------------------------------------------- user settings */

function cleanUsername(value, label = '用户名') {
  const name = String(value == null ? '' : value).trim()
  if (name.length > 80) fail('INVALID', `${label}最多 80 个字符`)
  if (/[\u0000-\u001f\u007f]/.test(name)) fail('INVALID', `${label}包含控制字符`)
  return name
}

export function getGlobalUsername() {
  return withDatabase((db) => db.prepare("SELECT value FROM settings WHERE key = 'global_username'").get()?.value || '')
}

export function setGlobalUsername(value) {
  const name = cleanUsername(value, '全局用户名')
  withDatabase((db) => {
    // Keep an explicit empty value so "cleared" stays distinguishable from
    // first-use defaulting (which only happens when the key is absent).
    db.prepare("INSERT INTO settings (key, value) VALUES ('global_username', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(name)
  })
  return name
}

/** Read-only lookup that must not create a project as a side effect. */
export function configuredUsernames(root) {
  const globalUsername = getGlobalUsername()
  const row = withDatabase((db) => db.prepare('SELECT username FROM projects WHERE project_key = ?').get(projectKey(root)))
  const projectUsername = row?.username || ''
  return { globalUsername, projectUsername, effectiveUsername: projectUsername || globalUsername, source: projectUsername ? 'project' : globalUsername ? 'global' : '' }
}

export function setProjectUsername(root, value, name) {
  const username = cleanUsername(value, '项目用户名')
  const row = ensureProject(root, {}, name)
  withDatabase((db) => db.prepare('UPDATE projects SET username = ?, updated_at = ? WHERE id = ?').run(username, nowIso(), row.id))
  return username
}

export function projectRecordByKey(key) {
  return withDatabase((db) => {
    const row = db.prepare('SELECT * FROM projects WHERE project_key = ?').get(key)
    return row ? { id: row.id, key: row.project_key, root: row.root, name: row.name, username: row.username, updatedAt: row.updated_at } : null
  })
}

export function listProjectRecords() {
  return withDatabase((db) => db.prepare(`SELECT p.id, p.project_key, p.root, p.name, p.username, p.updated_at,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.archived = 0) AS active_count,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.archived = 1) AS archive_count
      FROM projects p ORDER BY p.updated_at DESC`).all().map((row) => ({
    id: Number(row.id), key: row.project_key, root: row.root, name: row.name, username: row.username, updatedAt: row.updated_at,
    activeCount: Number(row.active_count), archiveCount: Number(row.archive_count),
  })))
}

export function projectRecordById(id) {
  const numeric = Number(id)
  if (!Number.isSafeInteger(numeric) || numeric <= 0) return null
  return withDatabase((db) => {
    const row = db.prepare('SELECT id, project_key, root, name, username, updated_at FROM projects WHERE id = ?').get(numeric)
    return row ? { id: Number(row.id), key: row.project_key, root: row.root, name: row.name, username: row.username, updatedAt: row.updated_at } : null
  })
}

export function setProjectUsernameById(id, value) {
  const record = projectRecordById(id)
  if (!record) fail('NOT_FOUND', '没有找到所选项目')
  const username = cleanUsername(value, '项目用户名')
  withDatabase((db) => db.prepare('UPDATE projects SET username = ?, updated_at = ? WHERE id = ?').run(username, nowIso(), record.id))
  return username
}

function gitProjectId(db, root) {
  const row = db.prepare('SELECT id FROM projects WHERE project_key = ?').get(projectKey(root))
  if (!row) fail('NOT_FOUND', `项目尚未登记：${root}`)
  return Number(row.id)
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value)
    return parsed === null || parsed === undefined ? fallback : parsed
  } catch {
    return fallback
  }
}

function boolColumn(value) {
  return value === true ? 1 : value === false ? 0 : null
}

function nullableBool(value) {
  return value === null || value === undefined ? null : Boolean(value)
}

/** Background sync writes only; detail requests never call this function. */
export function saveGitRepoState(root, record = {}) {
  return withDatabase((db) => {
    const projectId = gitProjectId(db, root)
    db.prepare(`INSERT INTO git_repo_sync
        (project_id, repo_root, default_branch, remote_name, scan_ok, scanned_at, error, fingerprint, branches_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          repo_root=excluded.repo_root, default_branch=excluded.default_branch, remote_name=excluded.remote_name,
          scan_ok=excluded.scan_ok, scanned_at=excluded.scanned_at, error=excluded.error,
          fingerprint=excluded.fingerprint, branches_json=excluded.branches_json`)
      .run(projectId, record.repoRoot || null, record.defaultBranch || null, record.remoteName || null,
        record.scanOk === true ? 1 : 0, record.scannedAt || null, record.error || null,
        record.fingerprint || null, JSON.stringify(record.branches || []))
    return { ok: true, projectId, ...record }
  })
}

export function readGitRepoState(root) {
  return withDatabase((db) => {
    const row = db.prepare(`SELECT g.* FROM git_repo_sync g JOIN projects p ON p.id = g.project_id
      WHERE p.project_key = ?`).get(projectKey(root))
    if (!row) return null
    return {
      projectId: Number(row.project_id), repoRoot: row.repo_root || null, defaultBranch: row.default_branch || null,
      remoteName: row.remote_name || null, scanOk: Boolean(row.scan_ok), scannedAt: row.scanned_at || null,
      error: row.error || null, fingerprint: row.fingerprint || null, branches: parseJson(row.branches_json, []),
    }
  })
}

export function saveGitTaskState(root, taskId, state = {}) {
  return withDatabase((db) => {
    const projectId = gitProjectId(db, root)
    db.prepare(`INSERT INTO git_task_state
        (project_id, task_id, delivered_commit, state, local_main_contains, remote_main_contains,
         main_ref, remote_ref, source_branch, source_tip_sha, source_tip_at, active_branches_json,
         evidence_json, reason, fingerprint, checked_at, risk_since, alert_task_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, task_id) DO UPDATE SET
          delivered_commit=excluded.delivered_commit, state=excluded.state,
          local_main_contains=excluded.local_main_contains, remote_main_contains=excluded.remote_main_contains,
          main_ref=excluded.main_ref, remote_ref=excluded.remote_ref, source_branch=excluded.source_branch,
          source_tip_sha=excluded.source_tip_sha, source_tip_at=excluded.source_tip_at,
          active_branches_json=excluded.active_branches_json, evidence_json=excluded.evidence_json,
          reason=excluded.reason, fingerprint=excluded.fingerprint, checked_at=excluded.checked_at,
          risk_since=excluded.risk_since, alert_task_id=excluded.alert_task_id`)
      .run(projectId, String(taskId), state.deliveredCommit || null, state.state || 'unknown',
        boolColumn(state.localMainContains), boolColumn(state.remoteMainContains),
        state.mainRef || null, state.remoteRef || null, state.sourceBranch || null,
        state.sourceTipSha || null, state.sourceTipAt || null, JSON.stringify(state.activeBranches || []),
        JSON.stringify(state.evidence || {}), state.reason || null, state.fingerprint || null,
        state.checkedAt || null, state.riskSince || null, state.alertTaskId || null)
    return { ok: true, projectId, taskId: String(taskId) }
  })
}

function gitTaskStateFromRow(row) {
  if (!row) return null
  return {
    taskId: row.task_id, deliveredCommit: row.delivered_commit || null, state: row.state,
    localMainContains: nullableBool(row.local_main_contains), remoteMainContains: nullableBool(row.remote_main_contains),
    mainRef: row.main_ref || null, remoteRef: row.remote_ref || null, sourceBranch: row.source_branch || null,
    sourceTipSha: row.source_tip_sha || null, sourceTipAt: row.source_tip_at || null,
    activeBranches: parseJson(row.active_branches_json, []), evidence: parseJson(row.evidence_json, {}),
    reason: row.reason || null, fingerprint: row.fingerprint || null, checkedAt: row.checked_at || null,
    riskSince: row.risk_since || null, alertTaskId: row.alert_task_id || null,
  }
}

export function readGitTaskState(root, taskId) {
  return withDatabase((db) => {
    const row = db.prepare(`SELECT g.* FROM git_task_state g JOIN projects p ON p.id = g.project_id
      WHERE p.project_key = ? AND g.task_id = ?`).get(projectKey(root), String(taskId))
    return gitTaskStateFromRow(row)
  })
}

export function readGitTaskStates(root) {
  return withDatabase((db) => db.prepare(`SELECT g.* FROM git_task_state g JOIN projects p ON p.id = g.project_id
    WHERE p.project_key = ? ORDER BY g.task_id`).all(projectKey(root)).map(gitTaskStateFromRow))
}

/* ------------------------------------------------------ org v2 migration */

/**
 * One-time org-v1 → org-v2 migration (boss decision 2026-12-28):
 * - full database backup first, as the rollback point;
 * - stage entities are discarded outright (no tag conversion, no log) — tasks
 *   keep only the milestone they resolved through their old stage;
 * - every project's milestones are folded into one archived baseline version
 *   (v0.1.0); the default inbox milestone stays version-less;
 * - the tasks table column stage_code becomes milestone_code and every stored
 *   task_json is rewritten; user_version moves 1 → 2.
 * Idempotent: a v2 database reports "nothing to do".
 */

/** Raw connection for the migration; bypasses the v1 schema guard on purpose. */
function openRawDatabase(file) {
  mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;')
  return db
}

function tasksColumnNames(db) {
  return db.prepare('PRAGMA table_info(tasks)').all().map((entry) => entry.name)
}

/** Read-only preview of what the migration would change for every project. */
export function orgV2MigrationPlan() {
  const previous = process.env.PTASK_MIGRATING
  process.env.PTASK_MIGRATING = '1'
  try {
    return orgV2MigrationPlanInner()
  } finally {
    if (previous === undefined) delete process.env.PTASK_MIGRATING
    else process.env.PTASK_MIGRATING = previous
  }
}

function orgV2MigrationPlanInner() {
  const file = globalDatabasePath()
  if (!existsSync(file)) {
    return {
      ok: true, exists: false, file, needsColumnRename: false, projects: [],
      summary: { projects: 0, tasks: 0, stageTasks: 0, stagesToDrop: 0, orgUpgradesNeeded: 0, baselineVersionsToCreate: 0 },
    }
  }
  const db = openRawDatabase(file)
  try {
    const needsColumnRename = tasksColumnNames(db).includes('stage_code')
    const rows = db.prepare('SELECT id, root, name, state_json FROM projects ORDER BY id').all()
    const projects = rows.map((row) => {
      const state = JSON.parse(row.state_json || '{}')
      const org = state.org
      const orgNeedsUpgrade = Boolean(org && (org.version !== 2 || Array.isArray(org.stages)))
      const taskRows = db.prepare('SELECT task_json FROM tasks WHERE project_id = ?').all(row.id)
      let stageTasks = 0
      for (const entry of taskRows) {
        const task = JSON.parse(entry.task_json)
        if (task && task.stageCode !== undefined) stageTasks += 1
      }
      return {
        root: row.root,
        name: row.name,
        orgVersion: org ? Number(org.version) || null : null,
        milestones: Array.isArray(org?.milestones) ? org.milestones.length : 0,
        stages: Array.isArray(org?.stages) ? org.stages.length : 0,
        tasks: taskRows.length,
        stageTasks,
        orgNeedsUpgrade,
        baselineVersionNeeded: orgNeedsUpgrade
          && Array.isArray(org.milestones)
          && org.milestones.some((entry) => entry && entry.code !== 'default'),
      }
    })
    return {
      ok: true, exists: true, file, needsColumnRename, projects,
      summary: {
        projects: projects.length,
        tasks: projects.reduce((sum, entry) => sum + entry.tasks, 0),
        stageTasks: projects.reduce((sum, entry) => sum + entry.stageTasks, 0),
        stagesToDrop: projects.reduce((sum, entry) => sum + entry.stages, 0),
        orgUpgradesNeeded: projects.filter((entry) => entry.orgNeedsUpgrade).length,
        baselineVersionsToCreate: projects.filter((entry) => entry.baselineVersionNeeded).length,
      },
    }
  } finally {
    db.close()
  }
}

/* ------------------------------------ one-time version-v0.1.0 migration */

export function versionV010MigrationPlan() {
  const previous = process.env.PTASK_MIGRATING
  process.env.PTASK_MIGRATING = '1'
  try {
    return versionV010MigrationPlanInner()
  } finally {
    if (previous === undefined) delete process.env.PTASK_MIGRATING
    else process.env.PTASK_MIGRATING = previous
  }
}

function versionV010MigrationPlanInner() {
  const file = globalDatabasePath()
  const emptySummary = {
    projects: 0,
    changedProjects: 0,
    renamedBaseline: 0,
    mergedVersions: 0,
    remappedMilestones: 0,
    versionSeqReassigned: 0,
  }
  if (!existsSync(file)) {
    return { ok: true, exists: false, file, projects: [], summary: emptySummary }
  }
  const db = openRawDatabase(file)
  try {
    const rows = db.prepare('SELECT id, root, name, state_json FROM projects ORDER BY id').all()
    const projects = rows.map((row) => {
      const state = JSON.parse(row.state_json || '{}')
      const result = rewriteOrgForV010(state.org)
      return {
        id: row.id,
        root: row.root,
        name: row.name,
        changed: result.changed,
        ...(result.changed
          ? { beforeVersions: result.beforeVersions, afterVersions: result.afterVersions, stats: result.stats }
          : {}),
      }
    })
    const changed = projects.filter((entry) => entry.changed)
    return {
      ok: true,
      exists: true,
      file,
      projects,
      summary: {
        projects: projects.length,
        changedProjects: changed.length,
        renamedBaseline: changed.filter((entry) => entry.stats.renamedBaseline).length,
        mergedVersions: changed.reduce((sum, entry) => sum + entry.stats.mergedVersions.length, 0),
        remappedMilestones: changed.reduce((sum, entry) => sum + entry.stats.remappedMilestones, 0),
        versionSeqReassigned: changed.reduce((sum, entry) => sum + entry.stats.versionSeqReassigned, 0),
      },
    }
  } finally {
    db.close()
  }
}

/**
 * One-time migration to the v0.1.0 version baseline and v{x.y.z} rules:
 * full database backup first, single transaction, idempotent. `--dry-run`
 * returns the plan without writing.
 */
export async function runVersionV010Migration({ dryRun = false } = {}) {
  const previous = process.env.PTASK_MIGRATING
  process.env.PTASK_MIGRATING = '1'
  try {
    return await runVersionV010MigrationInner({ dryRun })
  } finally {
    if (previous === undefined) delete process.env.PTASK_MIGRATING
    else process.env.PTASK_MIGRATING = previous
  }
}

async function runVersionV010MigrationInner({ dryRun = false } = {}) {
  const plan = versionV010MigrationPlan()
  if (!plan.exists) {
    return { ok: true, exists: false, migrated: false, dryRun, file: plan.file, message: '数据库不存在，无需迁移', backup: null, projects: [], summary: plan.summary }
  }
  if (dryRun) return { ok: true, exists: true, migrated: false, dryRun: true, file: plan.file, backup: null, ...plan }
  if (plan.summary.changedProjects === 0) {
    return { ok: true, exists: true, migrated: false, dryRun: false, file: plan.file, message: '版本号已是 v0.1.0 规范，无需迁移', backup: null, ...plan }
  }
  const db = openRawDatabase(plan.file)
  let backup = null
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    backup = `${plan.file}.pre-version-v0.1.0-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
    copyFileSync(plan.file, backup)
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(plan.file + suffix)) {
        try { copyFileSync(plan.file + suffix, backup + suffix) } catch { /* best effort; main file is authoritative after checkpoint */ }
      }
    }
    const changedIds = new Map(plan.projects.filter((entry) => entry.changed).map((entry) => [entry.id, entry]))
    db.exec('BEGIN IMMEDIATE')
    try {
      const rows = db.prepare('SELECT id, root, name, state_json FROM projects ORDER BY id').all()
      const applied = []
      for (const row of rows) {
        if (!changedIds.has(row.id)) continue
        const state = JSON.parse(row.state_json || '{}')
        const result = rewriteOrgForV010(state.org)
        if (!result.changed) continue
        state.org = result.org
        db.prepare('UPDATE projects SET state_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(state), nowIso(), row.id)
        applied.push({
          id: row.id,
          root: row.root,
          name: row.name,
          beforeVersions: result.beforeVersions,
          afterVersions: result.afterVersions,
          stats: result.stats,
        })
      }
      db.exec('COMMIT')
      return {
        ok: true,
        exists: true,
        migrated: true,
        dryRun: false,
        file: plan.file,
        backup,
        projects: applied,
        summary: plan.summary,
      }
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* original error wins */ }
      throw error
    }
  } finally {
    db.close()
  }
}

/**
 * Apply the org-v2 migration. Backs the whole database up next to itself
 * (`*.pre-org-v2-<timestamp>.bak`) before the first write, then rewrites every
 * project in one transaction. `--dry-run` stops at the plan.
 */
export async function runOrgV2Migration({ dryRun = false } = {}) {
  const previous = process.env.PTASK_MIGRATING
  process.env.PTASK_MIGRATING = '1'
  try {
    return await runOrgV2MigrationInner({ dryRun })
  } finally {
    if (previous === undefined) delete process.env.PTASK_MIGRATING
    else process.env.PTASK_MIGRATING = previous
  }
}

async function runOrgV2MigrationInner({ dryRun = false } = {}) {
  const plan = orgV2MigrationPlan()
  if (!plan.exists) {
    return { ok: true, exists: false, migrated: false, dryRun, file: plan.file, message: '数据库不存在，无需迁移', backup: null, projects: [], summary: plan.summary }
  }
  if (dryRun) return { ok: true, exists: true, migrated: false, dryRun: true, file: plan.file, backup: null, ...plan }
  const nothingToDo = !plan.needsColumnRename
    && plan.summary.orgUpgradesNeeded === 0
    && plan.summary.stageTasks === 0
  if (nothingToDo) {
    return { ok: true, exists: true, migrated: false, dryRun: false, file: plan.file, message: '已是 org v2 结构，无需迁移', backup: null, ...plan }
  }
  const db = openRawDatabase(plan.file)
  let backup = null
  try {
    // Rollback point first: checkpoint the WAL, then copy the whole database.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    backup = `${plan.file}.pre-org-v2-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
    copyFileSync(plan.file, backup)
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(plan.file + suffix)) {
        try { copyFileSync(plan.file + suffix, backup + suffix) } catch { /* best effort; main file is authoritative after checkpoint */ }
      }
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      if (tasksColumnNames(db).includes('stage_code')) {
        db.exec('ALTER TABLE tasks RENAME COLUMN stage_code TO milestone_code')
      }
      const rows = db.prepare('SELECT id, root, name, state_json FROM projects ORDER BY id').all()
      const applied = []
      for (const row of rows) {
        const state = JSON.parse(row.state_json || '{}')
        const orgInput = state.org || null
        const taskRows = db.prepare('SELECT task_id, archived, task_json FROM tasks WHERE project_id = ?').all(row.id)
        const parsed = taskRows.map((entry) => ({ ...entry, task: JSON.parse(entry.task_json) }))
        // upgradeV1ToV2 mutates the task objects in place; only a stage-era org
        // is handed over for the versions+milestones rewrite.
        const upgraded = upgradeV1ToV2({
          board: { tasks: parsed.filter((entry) => !entry.archived).map((entry) => entry.task) },
          archive: { tasks: parsed.filter((entry) => entry.archived).map((entry) => entry.task) },
          org: orgInput && (orgInput.version !== 2 || Array.isArray(orgInput.stages)) ? orgInput : undefined,
        })
        const update = db.prepare('UPDATE tasks SET milestone_code = ?, task_json = ? WHERE project_id = ? AND task_id = ?')
        for (const entry of parsed) {
          const task = entry.task && typeof entry.task === 'object' ? entry.task : {}
          update.run(task.milestoneCode || 'default', JSON.stringify(task), row.id, entry.task_id)
        }
        if (upgraded.org) state.org = upgraded.org
        db.prepare('UPDATE projects SET state_json = ? WHERE id = ?').run(JSON.stringify(state), row.id)
        applied.push({ root: row.root, name: row.name, tasks: parsed.length, orgUpgraded: Boolean(upgraded.org), stats: upgraded.stats })
      }
      db.exec(`PRAGMA user_version = ${DATABASE_VERSION}`)
      db.exec('COMMIT')
      return { ok: true, exists: true, migrated: true, dryRun: false, file: plan.file, backup, projects: applied, summary: plan.summary }
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* original error wins */ }
      throw error
    }
  } finally {
    db.close()
  }
}
