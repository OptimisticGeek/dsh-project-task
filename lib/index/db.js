/**
 * SQLite index for the Markdown source of truth.
 *
 * The index is a disposable, machine-local cache: one database per working
 * tree, stored under the repository's git dir so it is never committed. It can
 * always be deleted and rebuilt from docs/ptask/** (cold build). Every table
 * row is derived from exactly one Markdown file; parent display names and
 * progress numbers are never denormalized into child rows.
 */
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const INDEX_SCHEMA_VERSION = 1
export const INDEX_ENGINE_VERSION = '1'

const TABLES = [
  'task_tags', 'task_deps', 'tasks_fts', 'tasks', 'milestones', 'versions', 'files', 'dirty_paths', 'sync_errors', 'meta',
]

export const INDEX_SCHEMA_SQL = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE files (
  path TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  doc_id TEXT,
  mtime_ns TEXT NOT NULL,
  size INTEGER NOT NULL,
  ino TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  racy INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT NOT NULL
);
CREATE INDEX files_doc ON files(kind, doc_id);

CREATE TABLE versions (
  id TEXT PRIMARY KEY,
  name TEXT,
  status TEXT,
  order_no INTEGER,
  activated_at TEXT,
  released_at TEXT,
  created_at TEXT,
  updated_at TEXT,
  revision INTEGER,
  path TEXT NOT NULL,
  data_json TEXT NOT NULL,
  invalid INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE milestones (
  id TEXT PRIMARY KEY,
  version_id TEXT,
  name TEXT,
  status TEXT,
  order_no INTEGER,
  accept_mode TEXT,
  deliverable TEXT,
  accepted_at TEXT,
  accepted_by TEXT,
  created_at TEXT,
  updated_at TEXT,
  revision INTEGER,
  path TEXT NOT NULL,
  data_json TEXT NOT NULL,
  invalid INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  milestone_id TEXT NOT NULL,
  version_id TEXT,
  title TEXT,
  status TEXT,
  priority TEXT,
  urgency INTEGER,
  size TEXT,
  holder TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  archive_exempt INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT,
  created_at TEXT,
  updated_at TEXT,
  claimed_at TEXT,
  status_changed_at TEXT,
  done_at TEXT,
  done_version TEXT,
  delivered_commit TEXT,
  path TEXT NOT NULL,
  data_json TEXT NOT NULL,
  invalid INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX tasks_board ON tasks(archived, status, priority);
CREATE INDEX tasks_holder ON tasks(archived, holder);
CREATE INDEX tasks_org ON tasks(version_id, milestone_id, archived);
CREATE INDEX tasks_parent ON tasks(parent_id);

CREATE TABLE task_tags (
  task_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (task_id, tag)
);
CREATE INDEX task_tags_tag ON task_tags(tag);

CREATE TABLE task_deps (
  task_id TEXT NOT NULL,
  dep_id TEXT NOT NULL,
  type TEXT,
  note TEXT,
  PRIMARY KEY (task_id, dep_id)
);
CREATE INDEX task_deps_target ON task_deps(dep_id);

CREATE TABLE dirty_paths (
  path TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  reason TEXT,
  at TEXT
);

CREATE TABLE sync_errors (
  path TEXT PRIMARY KEY,
  code TEXT,
  message TEXT,
  detail TEXT,
  at TEXT
);
`

const FTS_SQL = `CREATE VIRTUAL TABLE tasks_fts USING fts5(title, notes, evidence, tokenize='unicode61');`

/** Absolute git dir for a working tree, or null when `root` is not inside a git repository. */
export function gitDirFor(root) {
  try {
    const out = execFileSync('git', ['-C', root, 'rev-parse', '--absolute-git-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim()
    return out || null
  } catch {
    return null
  }
}

/**
 * Where this working tree's index lives:
 *   explicit option > PTASK_INDEX_PATH > <git-dir>/ptask/index.sqlite
 *   > user cache dir keyed by the real path (non-git workspaces).
 */
export function defaultIndexDbPath(root, explicit) {
  if (explicit) return path.resolve(String(explicit))
  if (process.env.PTASK_INDEX_PATH) return path.resolve(process.env.PTASK_INDEX_PATH)
  const gitDir = gitDirFor(root)
  if (gitDir) return path.join(gitDir, 'ptask', 'index.sqlite')
  let real = path.resolve(root)
  try { real = realpathSync.native(real) } catch { /* keep resolved path */ }
  const key = createHash('sha256').update(real.replace(/\\/g, '/').toLowerCase()).digest('hex').slice(0, 16)
  const base = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'ptask', 'index')
    : path.join(os.homedir(), '.cache', 'ptask', 'index')
  return path.join(base, `${key}.sqlite`)
}

export function openIndexDatabase(dbPath) {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;')
  return db
}

export function indexExists(dbPath) {
  return Boolean(dbPath) && existsSync(dbPath)
}

export function metaGet(db, key, fallback = null) {
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return row ? row.value : fallback
  } catch {
    return fallback
  }
}

export function metaSet(db, key, value) {
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
}

function dropAll(db) {
  for (const table of ['tasks_fts', ...TABLES]) {
    try { db.exec(`DROP TABLE IF EXISTS ${table}`) } catch { /* e.g. FTS module missing */ }
  }
}

/**
 * Create the schema (or rebuild it when the schema version differs, since the
 * index is disposable). Returns {rebuilt, fts}.
 */
export function ensureSchema(db) {
  const current = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0)
  if (current === INDEX_SCHEMA_VERSION) {
    return { rebuilt: false, fts: metaGet(db, 'fts', '1') !== '0' }
  }
  db.exec('BEGIN IMMEDIATE')
  let fts = true
  try {
    dropAll(db)
    db.exec(INDEX_SCHEMA_SQL)
    try {
      db.exec(FTS_SQL)
    } catch {
      fts = false
    }
    metaSet(db, 'schema_version', String(INDEX_SCHEMA_VERSION))
    metaSet(db, 'engine_version', INDEX_ENGINE_VERSION)
    metaSet(db, 'fts', fts ? '1' : '0')
    metaSet(db, 'initialized', '0')
    db.exec(`PRAGMA user_version = ${INDEX_SCHEMA_VERSION}`)
    db.exec('COMMIT')
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  }
  return { rebuilt: true, fts }
}

export function ftsAvailable(db) {
  return metaGet(db, 'fts', '1') !== '0'
}

export function isInitialized(db) {
  return metaGet(db, 'initialized', '0') === '1'
}

/** Run fn inside BEGIN IMMEDIATE; rolls back on throw. Nested calls are not supported. */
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
