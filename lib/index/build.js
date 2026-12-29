/**
 * Cold build: the only full scan of the repository. Enumerates the whitelist,
 * parses every candidate once, and writes the whole index inside one
 * transaction (or rolls back, leaving the index uninitialized for a retry).
 */
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { nowIso } from '../model.js'
import { DOCS_DIR, classifyPath } from '../docs/layout.js'
import { decodeDocument } from '../docs/codec.js'
import { ensureSchema, metaSet, withTransaction, ftsAvailable, INDEX_ENGINE_VERSION } from './db.js'
import { applyEntity, invalidateDoc, recordFileRow, upsertSyncError } from './apply.js'
import { readSnapshot } from './fsutil.js'

/** Walk docs/ptask and return whitelisted candidate files plus unrecognized Markdown docs. */
export function enumerateDocFiles(root, config, docsDir = DOCS_DIR) {
  const base = path.resolve(root, docsDir)
  const files = []
  const unknown = []
  if (!existsSync(base)) return { files, unknown }
  const walk = (absDir, relDir) => {
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
        walk(path.join(absDir, entry.name), rel)
        continue
      }
      if (!entry.isFile()) continue
      const location = classifyPath(`${DOCS_DIR}/${rel}`, config)
      if (location) {
        files.push({ ...location, abs: path.join(absDir, entry.name) })
      } else if (entry.name.endsWith('.md') && relDir && !entry.name.startsWith('.')) {
        unknown.push({ relPath: rel, path: `${DOCS_DIR}/${rel}`, abs: path.join(absDir, entry.name) })
      }
    }
  }
  walk(base, '')
  return { files, unknown }
}

/**
 * Rebuild the entire index from Markdown. Assumes the caller (or this
 * function) created the schema; clears entity/file/error tables but keeps
 * dirty_paths so events recorded while building are drained afterwards.
 */
export function coldBuild(db, { root, config, gitTree = null, now = nowIso() } = {}) {
  ensureSchema(db)
  const { files, unknown } = enumerateDocFiles(root, config)
  const stats = { files: files.length, parsed: 0, invalid: 0, duplicates: 0, unknown: unknown.length, errors: [] }
  withTransaction(db, () => {
    if (ftsAvailable(db)) {
      try { db.exec('DELETE FROM tasks_fts') } catch { /* ignore */ }
    }
    for (const table of ['task_tags', 'task_deps', 'tasks', 'milestones', 'versions', 'files', 'sync_errors']) {
      db.exec(`DELETE FROM ${table}`)
    }
    const seen = new Map()
    for (const location of files) {
      let snap
      try {
        snap = readSnapshot(location.abs)
      } catch (error) {
        stats.errors.push({ path: location.path, code: 'IO_ERROR', message: error.message })
        upsertSyncError(db, { path: location.path, code: 'IO_ERROR', message: error.message, at: now })
        continue
      }
      if (!snap) continue
      if (snap.unstable) {
        stats.errors.push({ path: location.path, code: 'UNSTABLE', message: '读取期间文件持续变化，下次同步重试' })
        upsertSyncError(db, { path: location.path, code: 'UNSTABLE', message: '读取期间文件持续变化，下次同步重试', at: now })
        continue
      }
      const key = `${location.kind}:${location.id}`
      if (seen.has(key)) {
        stats.duplicates += 1
        recordFileRow(db, location, snap.stat, snap.sha256, snap.racy, now, location.id)
        invalidateDoc(db, location.kind, location.id)
        const message = `id ${location.id} 同时出现在 ${seen.get(key)} 与 ${location.path}；两个文件都不进入正常查询，解决其一后自动恢复`
        upsertSyncError(db, { path: location.path, code: 'DUPLICATE_ID', message, at: now })
        upsertSyncError(db, { path: seen.get(key), code: 'DUPLICATE_ID', message, at: now })
        continue
      }
      seen.set(key, location.path)
      try {
        const doc = decodeDocument(location.kind, snap.content.toString('utf8'), location)
        applyEntity(db, { location, doc, stat: snap.stat, sha256: snap.sha256, racy: snap.racy, indexedAt: now })
        stats.parsed += 1
      } catch (error) {
        stats.invalid += 1
        const code = error && error.code ? error.code : 'INVALID'
        const message = error && error.message ? error.message : String(error)
        recordFileRow(db, location, snap.stat, snap.sha256, snap.racy, now, null)
        upsertSyncError(db, { path: location.path, code, message, at: now })
        stats.errors.push({ path: location.path, code, message })
      }
    }
    for (const entry of unknown) {
      upsertSyncError(db, {
        path: entry.path,
        code: 'UNKNOWN_DOC',
        message: '未识别的 Markdown 文档（不索引；里程碑目录内只识别 info.md 与 T-xxxx.md）',
        at: now,
      })
    }
    metaSet(db, 'initialized', '1')
    metaSet(db, 'git_tree', gitTree ?? '')
    metaSet(db, 'engine_version', INDEX_ENGINE_VERSION)
    metaSet(db, 'last_cold_at', now)
    metaSet(db, 'last_sync_at', now)
  })
  return stats
}
