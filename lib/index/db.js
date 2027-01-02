/**
 * SQLite hot index for v0.4.1.
 *
 * One working-tree-local SQLite file stores ONLY the active version, the N most
 * recently active other versions and the demand pool (`1 + N + 1`). Tables hold
 * path mapping/sync fingerprints and small progress-summary fields only — no
 * JSON, no notes/descriptions/evidence, no FTS, no relation tables, no stats tables.
 * The index is disposable and rebuilt from docs/ptask/**.
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'

export const INDEX_SCHEMA_VERSION = 2
export const INDEX_ENGINE_VERSION = '2'

const TABLES = ['files', 'versions', 'milestones', 'tasks', 'dirty_paths', 'sync_errors', 'meta']

export const INDEX_SCHEMA_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE files (
  path TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  entity_id TEXT,
  mtime_ns TEXT NOT NULL,
  size INTEGER NOT NULL,
  ino TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  racy INTEGER NOT NULL DEFAULT 0,
  invalid INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT NOT NULL
);
CREATE INDEX files_doc ON files(kind, entity_id);

CREATE TABLE versions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  order_no INTEGER NOT NULL DEFAULT 0,
  activated_at TEXT,
  created_at TEXT NOT NULL,
  released_at TEXT
);

CREATE TABLE milestones (
  id TEXT PRIMARY KEY,
  version_id TEXT,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  order_no INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX milestones_version ON milestones(version_id, order_no);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  milestone_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT,
  holder TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT,
  created_at TEXT,
  updated_at TEXT,
  claimed_at TEXT,
  done_at TEXT
);
CREATE INDEX tasks_milestone ON tasks(milestone_id, archived);
CREATE INDEX tasks_board ON tasks(archived, status, priority);
CREATE INDEX tasks_parent ON tasks(parent_id);

CREATE TABLE dirty_paths (path TEXT PRIMARY KEY, seq INTEGER NOT NULL, reason TEXT, at TEXT);
CREATE TABLE sync_errors (path TEXT PRIMARY KEY, code TEXT, message TEXT, at TEXT);
`

/** Index lives in the project folder, git-ignored: docs/ptask/_index/hot.sqlite. */
export function defaultIndexDbPath(root, explicit) {
  if (explicit) return path.resolve(String(explicit))
  if (process.env.PTASK_INDEX_PATH) return path.resolve(process.env.PTASK_INDEX_PATH)
  return path.resolve(root, 'docs', 'ptask', '_index', 'hot.sqlite')
}

const dbSleepBuffer = new Int32Array(new SharedArrayBuffer(4))
function sleepSync(ms) {
  try { Atomics.wait(dbSleepBuffer, 0, 0, ms) } catch { /* ignore */ }
}
function transientIndexOpenError(error) {
  if (!error) return false
  if (error.errcode === 5 || error.errcode === 6 || error.errcode === 8) return true
  return /database is locked|database is busy|readonly|read-only/i.test(String(error.message || ''))
}

export function openIndexDatabase(dbPath) {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  for (let attempt = 0; ; attempt += 1) {
    const db = new DatabaseSync(dbPath)
    try {
      db.exec('PRAGMA busy_timeout=8000;')
      const journalMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase()
      if (journalMode !== 'wal') db.exec('PRAGMA journal_mode=WAL;')
      db.exec('PRAGMA synchronous=NORMAL;')
      return db
    } catch (error) {
      try { db.close() } catch { /* already closed */ }
      if (transientIndexOpenError(error) && attempt < 6) {
        sleepSync(15 + attempt * 25)
        continue
      }
      throw error
    }
  }
}

export function indexExists(dbPath) {
  return Boolean(dbPath) && existsSync(dbPath)
}

export function metaGet(db, key, fallback = null) {
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return row ? row.value : fallback
  } catch { return fallback }
}

export function metaSet(db, key, value) {
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
}

function dropAll(db) {
  for (const table of [...TABLES, 'task_tags', 'task_deps', 'tasks_fts']) {
    try { db.exec(`DROP TABLE IF EXISTS ${table}`) } catch { /* ignore */ }
  }
}

/** Create schema, or drop/rebuild when version differs (index is disposable). */
export function ensureSchema(db) {
  const current = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0)
  if (current === INDEX_SCHEMA_VERSION) return { rebuilt: false, fts: false }
  db.exec('BEGIN IMMEDIATE')
  try {
    dropAll(db)
    db.exec(INDEX_SCHEMA_SQL)
    metaSet(db, 'schema_version', String(INDEX_SCHEMA_VERSION))
    metaSet(db, 'engine_version', INDEX_ENGINE_VERSION)
    metaSet(db, 'initialized', '0')
    db.exec(`PRAGMA user_version = ${INDEX_SCHEMA_VERSION}`)
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  }
  return { rebuilt: true, fts: false }
}

export function isInitialized(db) {
  return metaGet(db, 'initialized', '0') === '1'
}

export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  }
}

export function integrityCheck(db) {
  try {
    const row = db.prepare('PRAGMA quick_check').get()
    return { ok: row && Object.values(row)[0] === 'ok', detail: row ? Object.values(row)[0] : 'unknown' }
  } catch (error) {
    return { ok: false, detail: error.message }
  }
}
