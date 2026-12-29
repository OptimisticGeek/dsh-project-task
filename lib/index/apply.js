/**
 * Thin hot-index row operations (v0.4.1). One Markdown file maps to:
 *   - one `files` row (path/stat/fingerprint, invalid flag), and
 *   - one small summary row (version / milestone / task) with progress fields only.
 * No JSON, no long text, no relations, no FTS.
 */
import { nowIso } from '../model.js'

const TABLE = { version: 'versions', milestone: 'milestones', task: 'tasks' }
const bool = (value) => (value ? 1 : 0)

export function readFileRow(db, repoPath) {
  return db.prepare('SELECT * FROM files WHERE path = ?').get(repoPath) || null
}

export function deleteDoc(db, kind, id) {
  if (!id || !TABLE[kind]) return 0
  const info = db.prepare(`DELETE FROM ${TABLE[kind]} WHERE id = ?`).run(id)
  return Number(info.changes || 0)
}

function upsertFileRow(db, location, stat, sha256, racy, indexedAt, entityId, invalid = 0) {
  db.prepare(`
    INSERT INTO files(path, kind, entity_id, mtime_ns, size, ino, sha256, racy, invalid, indexed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      kind = excluded.kind, entity_id = excluded.entity_id, mtime_ns = excluded.mtime_ns, size = excluded.size,
      ino = excluded.ino, sha256 = excluded.sha256, racy = excluded.racy, invalid = excluded.invalid, indexed_at = excluded.indexed_at
  `).run(location.path, location.kind, entityId, String(stat.mtimeNs), Number(stat.size), String(stat.ino), sha256, racy ? 1 : 0, invalid, indexedAt)
}

export function recordFileRow(db, location, stat, sha256, racy, indexedAt, entityId) {
  upsertFileRow(db, location, stat, sha256, racy, indexedAt, entityId, 0)
}

function writeSummary(db, kind, doc, location) {
  if (kind === 'version') {
    db.prepare(`
      INSERT INTO versions(id, name, status, order_no, activated_at, created_at, released_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status, order_no=excluded.order_no,
        activated_at=excluded.activated_at, created_at=excluded.created_at, released_at=excluded.released_at
    `).run(doc.code, doc.name || doc.code, doc.status || 'planning', Number(doc.order) || 0, doc.activatedAt || null, doc.createdAt || nowIso(), doc.releasedAt || null)
  } else if (kind === 'milestone') {
    db.prepare(`
      INSERT INTO milestones(id, version_id, name, status, order_no) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET version_id=excluded.version_id, name=excluded.name, status=excluded.status, order_no=excluded.order_no
    `).run(doc.code, location.versionId ?? null, doc.name || doc.code, doc.status || 'active', Number(doc.order) || 0)
  } else if (kind === 'task') {
    db.prepare(`
      INSERT INTO tasks(id, milestone_id, title, status, priority, holder, archived, parent_id, created_at, updated_at, claimed_at, done_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET milestone_id=excluded.milestone_id, title=excluded.title, status=excluded.status,
        priority=excluded.priority, holder=excluded.holder, archived=excluded.archived, parent_id=excluded.parent_id,
        created_at=excluded.created_at, updated_at=excluded.updated_at, claimed_at=excluded.claimed_at, done_at=excluded.done_at
    `).run(doc.id, location.milestoneId, doc.title || doc.id, doc.status || 'open', doc.priority || null, doc.holder || null,
      bool(doc.archived), doc.parentId || null, doc.createdAt || null, doc.updatedAt || null, doc.claimedAt || null, doc.doneAt || null)
  } else {
    throw new Error(`未知文档类型：${kind}`)
  }
}

/** Upsert one valid file + its summary row. */
export function applyEntity(db, { location, doc, stat, sha256, racy = false, indexedAt = nowIso() }) {
  deleteDoc(db, location.kind, location.id)
  writeSummary(db, location.kind, doc, location)
  upsertFileRow(db, location, stat, sha256, racy, indexedAt, location.id, 0)
  db.prepare('DELETE FROM sync_errors WHERE path = ?').run(location.path)
}

export function recordStatOnly(db, { location, stat, racy = false, indexedAt = nowIso() }) {
  const info = db.prepare('UPDATE files SET mtime_ns = ?, size = ?, ino = ?, racy = ?, indexed_at = ? WHERE path = ?')
    .run(String(stat.mtimeNs), Number(stat.size), String(stat.ino), racy ? 1 : 0, indexedAt, location.path)
  if (!Number(info.changes || 0)) upsertFileRow(db, location, stat, '', racy, indexedAt, null, 0)
}

export function upsertSyncError(db, { path, code, message, detail = null, at = nowIso() }) {
  void detail
  db.prepare(`
    INSERT INTO sync_errors(path, code, message, at) VALUES (?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET code=excluded.code, message=excluded.message, at=excluded.at
  `).run(path, code || 'ERROR', String(message || ''), at)
}

/** Invalid/conflicting document: drop its summary row, flag file row, record error. */
export function markDocumentInvalid(db, { location, stat, sha256, racy = false, error, indexedAt = nowIso() }) {
  const previous = readFileRow(db, location.path)
  const oldId = previous && previous.entity_id ? previous.entity_id : null
  if (oldId) deleteDoc(db, location.kind, oldId)
  upsertFileRow(db, location, stat, sha256, racy, indexedAt, oldId, 1)
  upsertSyncError(db, {
    path: location.path,
    code: error && error.code ? error.code : 'INVALID',
    message: error && error.message ? error.message : String(error),
    at: indexedAt,
  })
}

export function removeFileByPath(db, repoPath) {
  const row = readFileRow(db, repoPath)
  if (row && row.entity_id) deleteDoc(db, row.kind, row.entity_id)
  if (row) db.prepare('DELETE FROM files WHERE path = ?').run(repoPath)
  db.prepare('DELETE FROM sync_errors WHERE path = ?').run(repoPath)
  return row ? 1 : 0
}

function likePrefix(prefix) {
  return prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

export function removeTreeByPrefix(db, repoPrefix) {
  const prefix = String(repoPrefix).replace(/\/+$/, '')
  const rows = db.prepare("SELECT path FROM files WHERE path = ? OR path LIKE ? ESCAPE '\\'").all(prefix, `${likePrefix(prefix)}/%`)
  let removed = 0
  for (const row of rows) removed += removeFileByPath(db, row.path)
  for (const row of db.prepare("SELECT path FROM sync_errors WHERE path = ? OR path LIKE ? ESCAPE '\\'").all(prefix, `${likePrefix(prefix)}/%`)) {
    db.prepare('DELETE FROM sync_errors WHERE path = ?').run(row.path)
  }
  return removed
}
