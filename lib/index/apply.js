/**
 * Row-level index operations for one Markdown document / one file path.
 * Every function here works inside the caller's transaction (see
 * withTransaction in ./db.js). Nothing in this module writes to Markdown.
 */
import { nowIso } from '../model.js'
import { ftsAvailable } from './db.js'

const TABLE = { version: 'versions', milestone: 'milestones', task: 'tasks' }

function toIntBool(value) {
  return value ? 1 : 0
}

/**
 * Scalar index columns derived from one document. Used when inserting rows and
 * by deep verification to detect drift between a row's columns and its file.
 */
export function derivedColumnsFor(kind, doc, location) {
  if (kind === 'version') {
    return {
      name: doc.name ?? null, status: doc.status ?? null,
      order_no: Number.isFinite(Number(doc.order)) ? Number(doc.order) : 0,
      activated_at: doc.activatedAt ?? null, released_at: doc.releasedAt ?? null,
      created_at: doc.createdAt ?? null, updated_at: doc.updatedAt ?? null,
      revision: Number.isInteger(doc.revision) ? doc.revision : 0, path: location.path,
    }
  }
  if (kind === 'milestone') {
    return {
      version_id: location.versionId ?? null, name: doc.name ?? null, status: doc.status ?? null,
      order_no: Number.isFinite(Number(doc.order)) ? Number(doc.order) : 0,
      accept_mode: doc.acceptMode ?? 'self', deliverable: doc.deliverable ?? '',
      accepted_at: doc.acceptedAt ?? null, accepted_by: doc.acceptedBy ?? '',
      created_at: doc.createdAt ?? null, updated_at: doc.updatedAt ?? null,
      revision: Number.isInteger(doc.revision) ? doc.revision : 0, path: location.path,
    }
  }
  return {
    milestone_id: location.milestoneId, version_id: location.versionId ?? null,
    title: doc.title ?? null, status: doc.status ?? null, priority: doc.priority ?? null,
    urgency: Number.isFinite(Number(doc.urgency)) ? Number(doc.urgency) : null, size: doc.size ?? null,
    holder: doc.holder ?? null, archived: toIntBool(doc.archived), archive_exempt: toIntBool(doc.archiveExempt),
    parent_id: doc.parentId ?? null, created_at: doc.createdAt ?? null, updated_at: doc.updatedAt ?? null,
    claimed_at: doc.claimedAt ?? null, status_changed_at: doc.statusChangedAt ?? null, done_at: doc.doneAt ?? null,
    done_version: doc.doneVersion ?? null, delivered_commit: doc.deliveredCommit ?? null, path: location.path,
  }
}

/** Remove one entity row plus everything derived from it (relations + FTS). */
export function deleteDoc(db, kind, id) {
  if (!id || !TABLE[kind]) return 0
  if (kind === 'task') {
    if (ftsAvailable(db)) {
      try {
        db.prepare('DELETE FROM tasks_fts WHERE rowid IN (SELECT rowid FROM tasks WHERE id = ?)').run(id)
      } catch { /* index-only cache: FTS drift is repaired by rebuild/verify */ }
    }
    db.prepare('DELETE FROM task_tags WHERE task_id = ?').run(id)
    db.prepare('DELETE FROM task_deps WHERE task_id = ?').run(id)
  }
  const info = db.prepare(`DELETE FROM ${TABLE[kind]} WHERE id = ?`).run(id)
  return Number(info.changes || 0)
}

export function readFileRow(db, repoPath) {
  return db.prepare('SELECT * FROM files WHERE path = ?').get(repoPath) || null
}

function upsertFileRow(db, location, stat, sha256, racy, indexedAt, docId) {
  db.prepare(`
    INSERT INTO files(path, kind, doc_id, mtime_ns, size, ino, sha256, racy, indexed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      kind = excluded.kind, doc_id = excluded.doc_id, mtime_ns = excluded.mtime_ns, size = excluded.size,
      ino = excluded.ino, sha256 = excluded.sha256, racy = excluded.racy, indexed_at = excluded.indexed_at
  `).run(location.path, location.kind, docId, String(stat.mtimeNs), Number(stat.size), String(stat.ino), sha256, racy ? 1 : 0, indexedAt)
}

/** Record a file row without touching entity rows (invalid docs, conflicts). */
export function recordFileRow(db, location, stat, sha256, racy, indexedAt, docId) {
  upsertFileRow(db, location, stat, sha256, racy, indexedAt, docId)
}

/** Exclude an existing entity row from queries/search without deleting it. */
export function invalidateDoc(db, kind, id) {
  if (!id || !TABLE[kind]) return
  if (kind === 'task') {
    if (ftsAvailable(db)) {
      try { db.prepare('DELETE FROM tasks_fts WHERE rowid IN (SELECT rowid FROM tasks WHERE id = ?)').run(id) } catch { /* ignore */ }
    }
    db.prepare('DELETE FROM task_tags WHERE task_id = ?').run(id)
    db.prepare('DELETE FROM task_deps WHERE task_id = ?').run(id)
  }
  try { db.prepare(`UPDATE ${TABLE[kind]} SET invalid = 1 WHERE id = ?`).run(id) } catch { /* ignore */ }
}

function insertVersion(db, doc, location) {
  db.prepare(`
    INSERT INTO versions(id, name, status, order_no, activated_at, released_at, created_at, updated_at, revision, path, data_json, invalid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `).run(
    doc.code, doc.name ?? null, doc.status ?? null, Number.isFinite(Number(doc.order)) ? Number(doc.order) : 0,
    doc.activatedAt ?? null, doc.releasedAt ?? null, doc.createdAt ?? null, doc.updatedAt ?? null,
    Number.isInteger(doc.revision) ? doc.revision : 0, location.path, JSON.stringify(doc),
  )
}

function insertMilestone(db, doc, location) {
  db.prepare(`
    INSERT INTO milestones(id, version_id, name, status, order_no, accept_mode, deliverable, accepted_at, accepted_by, created_at, updated_at, revision, path, data_json, invalid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `).run(
    doc.code, location.versionId ?? null, doc.name ?? null, doc.status ?? null,
    Number.isFinite(Number(doc.order)) ? Number(doc.order) : 0, doc.acceptMode ?? 'self', doc.deliverable ?? '',
    doc.acceptedAt ?? null, doc.acceptedBy ?? '', doc.createdAt ?? null, doc.updatedAt ?? null,
    Number.isInteger(doc.revision) ? doc.revision : 0, location.path, JSON.stringify(doc),
  )
}

function insertTask(db, doc, location) {
  db.prepare(`
    INSERT INTO tasks(id, milestone_id, version_id, title, status, priority, urgency, size, holder, archived, archive_exempt, parent_id,
      created_at, updated_at, claimed_at, status_changed_at, done_at, done_version, delivered_commit, path, data_json, invalid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `).run(
    doc.id, location.milestoneId, location.versionId ?? null, doc.title ?? null, doc.status ?? null, doc.priority ?? null,
    Number.isFinite(Number(doc.urgency)) ? Number(doc.urgency) : null, doc.size ?? null, doc.holder ?? null,
    toIntBool(doc.archived), toIntBool(doc.archiveExempt), doc.parentId ?? null,
    doc.createdAt ?? null, doc.updatedAt ?? null, doc.claimedAt ?? null, doc.statusChangedAt ?? null, doc.doneAt ?? null,
    doc.doneVersion ?? null, doc.deliveredCommit ?? null, location.path, JSON.stringify(doc),
  )
  const row = db.prepare('SELECT rowid FROM tasks WHERE id = ?').get(doc.id)
  for (const tag of Array.isArray(doc.tags) ? doc.tags : []) {
    db.prepare('INSERT OR IGNORE INTO task_tags(task_id, tag) VALUES (?, ?)').run(doc.id, String(tag))
  }
  for (const dep of Array.isArray(doc.dependsOn) ? doc.dependsOn : []) {
    if (!dep || !dep.id) continue
    db.prepare('INSERT OR REPLACE INTO task_deps(task_id, dep_id, type, note) VALUES (?, ?, ?, ?)').run(doc.id, String(dep.id), dep.type || 'hard', dep.note || '')
  }
  if (ftsAvailable(db)) {
    try {
      db.prepare('INSERT INTO tasks_fts(rowid, title, notes, evidence) VALUES (?, ?, ?, ?)').run(
        row.rowid, doc.title || '', doc.notes || '', doc.doneEvidence || '',
      )
    } catch { /* FTS is a best-effort search accelerator */ }
  }
}

/**
 * Insert or replace the index rows for one entity document and its file row.
 * A doc id that used to live at another path (rename/move) loses its old file
 * row here; the caller is responsible for duplicate-id conflict detection.
 */
export function applyEntity(db, { location, doc, stat, sha256, racy = false, indexedAt = nowIso() }) {
  const { kind, id } = location
  deleteDoc(db, kind, id)
  if (kind === 'version') insertVersion(db, doc, location)
  else if (kind === 'milestone') insertMilestone(db, doc, location)
  else if (kind === 'task') insertTask(db, doc, location)
  else throw new Error(`未知文档类型：${kind}`)
  db.prepare('DELETE FROM sync_errors WHERE path = ?').run(location.path)
  upsertFileRow(db, location, stat, sha256, racy, indexedAt, id)
}

/** The file was read and unchanged (hash equal): only refresh stat metadata, never touch entity rows/FTS. */
export function recordStatOnly(db, { location, stat, racy = false, indexedAt = nowIso() }) {
  const info = db.prepare('UPDATE files SET mtime_ns = ?, size = ?, ino = ?, racy = ?, indexed_at = ? WHERE path = ?')
    .run(String(stat.mtimeNs), Number(stat.size), String(stat.ino), racy ? 1 : 0, indexedAt, location.path)
  if (!Number(info.changes || 0)) upsertFileRow(db, location, stat, '', racy, indexedAt, null)
}

export function upsertSyncError(db, { path, code, message, detail = null, at = nowIso() }) {
  db.prepare(`
    INSERT INTO sync_errors(path, code, message, detail, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET code = excluded.code, message = excluded.message, detail = excluded.detail, at = excluded.at
  `).run(path, code || 'ERROR', String(message || ''), detail == null ? null : String(detail), at)
}

/**
 * The document at `location.path` is invalid. Keep the previous entity row
 * for visibility but flag it invalid and drop it from search/relations; new
 * invalid files get only an error row. The file row records the observed stat
 * so an unchanged invalid file is not re-parsed on every reconcile.
 */
export function markDocumentInvalid(db, { location, stat, sha256, racy = false, error, indexedAt = nowIso() }) {
  const previous = readFileRow(db, location.path)
  const oldId = previous && previous.doc_id ? previous.doc_id : null
  if (oldId && TABLE[location.kind]) {
    if (location.kind === 'task') {
      if (ftsAvailable(db)) {
        try { db.prepare('DELETE FROM tasks_fts WHERE rowid IN (SELECT rowid FROM tasks WHERE id = ?)').run(oldId) } catch { /* ignore */ }
      }
      db.prepare('DELETE FROM task_tags WHERE task_id = ?').run(oldId)
      db.prepare('DELETE FROM task_deps WHERE task_id = ?').run(oldId)
    }
    try { db.prepare(`UPDATE ${TABLE[location.kind]} SET invalid = 1, path = ? WHERE id = ?`).run(location.path, oldId) } catch { /* ignore */ }
  }
  upsertFileRow(db, location, stat, sha256, racy, indexedAt, oldId)
  upsertSyncError(db, {
    path: location.path,
    code: error && error.code ? error.code : 'INVALID',
    message: error && error.message ? error.message : String(error),
    at: indexedAt,
  })
}

/** Delete one file row and its entity (used when a single whitelisted file disappears). */
export function removeFileByPath(db, repoPath) {
  const row = readFileRow(db, repoPath)
  if (!row) {
    db.prepare('DELETE FROM sync_errors WHERE path = ?').run(repoPath)
    return 0
  }
  if (row.doc_id) deleteDoc(db, row.kind, row.doc_id)
  db.prepare('DELETE FROM files WHERE path = ?').run(repoPath)
  db.prepare('DELETE FROM sync_errors WHERE path = ?').run(repoPath)
  return 1
}

function likePrefix(prefix) {
  return prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

/** Delete every file row (and entity) under a vanished directory prefix, e.g. docs/ptask/v1.0.0/M-0001. */
export function removeTreeByPrefix(db, repoPrefix) {
  const prefix = String(repoPrefix).replace(/\/+$/, '')
  const rows = db.prepare("SELECT path FROM files WHERE path = ? OR path LIKE ? ESCAPE '\\'").all(prefix, `${likePrefix(prefix)}/%`)
  let removed = 0
  for (const row of rows) removed += removeFileByPath(db, row.path)
  const errs = db.prepare("SELECT path FROM sync_errors WHERE path = ? OR path LIKE ? ESCAPE '\\'").all(prefix, `${likePrefix(prefix)}/%`)
  for (const row of errs) db.prepare('DELETE FROM sync_errors WHERE path = ?').run(row.path)
  return removed
}
