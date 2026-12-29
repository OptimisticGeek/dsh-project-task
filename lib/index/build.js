/**
 * Cold build of the single hot SQLite index. Only files inside the hot scope
 * (active version + N most recently active other versions + demand pool) are
 * parsed and summarized; cold versions stay as plain Markdown without DB rows.
 */
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { nowIso } from '../model.js'
import { DOCS_DIR, classifyPath } from '../docs/layout.js'
import { decodeDocument } from '../docs/codec.js'
import { ensureSchema, metaSet, withTransaction, INDEX_ENGINE_VERSION } from './db.js'
import { applyEntity, deleteDoc, markDocumentInvalid, recordFileRow, upsertSyncError } from './apply.js'
import { readSnapshot } from './fsutil.js'
import { computeHotSet, inHotScope } from './hot-set.js'

/** Walk docs/ptask and return whitelisted candidate files (all versions, for sync discovery). */
export function enumerateDocFiles(root, config, docsDir = DOCS_DIR) {
  const base = path.resolve(root, docsDir)
  const files = []
  const unknown = []
  if (!existsSync(base)) return { files, unknown }
  const walk = (absDir, relDir) => {
    let entries
    try { entries = readdirSync(absDir, { withFileTypes: true }) } catch { return }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.') || entry.name === '_index') continue
        walk(path.join(absDir, entry.name), rel)
        continue
      }
      if (!entry.isFile()) continue
      const location = classifyPath(`${DOCS_DIR}/${rel}`, config)
      if (location) files.push({ ...location, abs: path.join(absDir, entry.name) })
      else if (entry.name.endsWith('.md') && relDir && !entry.name.startsWith('.')) unknown.push({ relPath: rel, path: `${DOCS_DIR}/${rel}`, abs: path.join(absDir, entry.name) })
    }
  }
  walk(base, '')
  return { files, unknown }
}

/** Rebuild the hot index from Markdown for the current hot scope. */
export function coldBuild(db, { root, config, gitTree = null, now = nowIso(), home, env, n } = {}) {
  ensureSchema(db)
  const hot = computeHotSet(root, config, { home, env, n })
  const { files } = enumerateDocFiles(root, config)
  const stats = { files: 0, parsed: 0, invalid: 0, duplicates: 0, skippedCold: 0, errors: [], hotVersions: hot.hotVersions, active: hot.active, n: hot.n }
  withTransaction(db, () => {
    for (const table of ['files', 'versions', 'milestones', 'tasks', 'sync_errors']) db.exec(`DELETE FROM ${table}`)
    const seen = new Map()
    for (const location of files) {
      if (!inHotScope(location, hot.hotSet)) { stats.skippedCold += 1; continue }
      stats.files += 1
      let snap
      try { snap = readSnapshot(location.abs) } catch (error) {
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
        db.prepare('UPDATE files SET invalid = 1 WHERE path = ?').run(location.path)
        db.prepare('UPDATE files SET invalid = 1 WHERE path = ?').run(seen.get(key))
        deleteDoc(db, location.kind, location.id)
        const message = `id ${location.id} 同时出现在 ${seen.get(key)} 与 ${location.path}；两边都不进入摘要，解决其一后自动恢复`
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
        markDocumentInvalid(db, { location, stat: snap.stat, sha256: snap.sha256, racy: snap.racy, error: { code, message }, indexedAt: now })
        stats.errors.push({ path: location.path, code, message })
      }
    }
    metaSet(db, 'initialized', '1')
    metaSet(db, 'git_tree', gitTree ?? '')
    metaSet(db, 'engine_version', INDEX_ENGINE_VERSION)
    metaSet(db, 'last_cold_at', now)
    metaSet(db, 'last_sync_at', now)
    metaSet(db, 'hot_versions', hot.hotVersions.join(','))
    metaSet(db, 'hot_n', String(hot.n))
    metaSet(db, 'hot_active', hot.active || '')
  })
  return stats
}
