/**
 * Layered progress-page loader (v0.4.1).
 *
 * Batch skeleton (names, statuses, priorities, owners, timestamps, parent /
 * milestone links, counts, burndown points) comes from the single hot SQLite
 * summary tables. Rich text that the page shows on cards — progress notes,
 * blockers / decision requests, completion evidence, context decisions — is
 * read from the Markdown files only for the entries that can surface on those
 * cards (active work, recent completions, and tasks referenced by recent
 * progress/decision history). Historical done/cancelled rows stay skeleton-only.
 *
 * Cold versions (outside active + N recent + pool) have no SQLite rows and are
 * read directly from their Markdown files, exactly as the approved design says.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { decodeDocument } from '../docs/codec.js'
import { DOCS_DIR, classifyPath } from '../docs/layout.js'
import { ARCHIVE_VERSION, MILESTONE_VERSION, STORE_VERSION, TAG_VERSION, normalizeArchive, normalizeBoard, nowIso } from '../model.js'
import { decorateState } from '../derive.js'
import { normalizeOrg } from '../org.js'
import { DocIndex } from '../index/sync.js'
import { enumerateDocFiles } from '../index/build.js'
import { isFileLedger } from './file-ledger.js'

const RICH_HISTORY_ACTIONS = new Set(['context_progress', 'context_decision', 'context_loop', 'context_loop_close'])
const RICH_HISTORY_TASK_LIMIT = 80

function maxNumeric(values, prefix) {
  let max = 0
  for (const value of values || []) {
    if (!String(value || '').startsWith(prefix)) continue
    const n = Number(String(value).slice(prefix.length))
    if (Number.isInteger(n) && n > max) max = n
  }
  return max
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

function decodeAt(root, config, repoPath) {
  const abs = path.join(root, ...repoPath.split('/'))
  const text = readFileSync(abs, 'utf8')
  const location = classifyPath(repoPath, config)
  return location ? decodeDocument(location.kind, text, location) : null
}

/** Task ids worth hydrating from files for rich cards/feed, based on recent history. */
export function richTaskIdsFromHistory(historyNewestFirst) {
  const ids = new Set()
  for (const entry of historyNewestFirst || []) {
    if (!entry || !RICH_HISTORY_ACTIONS.has(entry.action)) continue
    for (const id of entry.taskIds || []) {
      if (typeof id === 'string' && id) ids.add(id)
      if (ids.size >= RICH_HISTORY_TASK_LIMIT) return ids
    }
    if (ids.size >= RICH_HISTORY_TASK_LIMIT) break
  }
  return ids
}

function timeMs(value) {
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Build the decorated state the progress view consumes. Returns null when the
 * project is not a file-ledger project or the hot index cannot be opened, so
 * the caller can fall back to the full Markdown state.
 *
 * @returns {null | { board: object, archived: object[], versions: object[], milestones: object[], currentVersion: object|null, counts: object, hot: object }}
 */
export function hotProgressState(root, config, { history } = {}) {
  if (!isFileLedger(root)) return null
  let idx
  try {
    idx = new DocIndex({ root, config })
    try {
      if (!idx.isInitialized()) idx.init()
      else idx.reconcile()
    } catch {
      // A broken index must never take the progress page down: rebuild once from Markdown.
      idx.close()
      idx = new DocIndex({ root, config })
      idx.rebuild()
    }
    const db = idx.db
    const hotSet = idx.hot && idx.hot.hotSet ? idx.hot.hotSet : new Set()

    const pathOf = new Map()
    for (const row of db.prepare('SELECT path, kind, entity_id FROM files WHERE invalid = 0').all()) {
      if (row.entity_id) pathOf.set(`${row.kind}:${row.entity_id}`, row.path)
    }

    const versions = []
    const milestones = []
    const hotTasks = []
    const coldTasks = []

    // Hot versions and milestones are few; read their complete documents for descriptions/acceptance criteria.
    for (const row of db.prepare('SELECT id FROM versions ORDER BY order_no, id').all()) {
      const repoPath = pathOf.get(`version:${row.id}`)
      if (!repoPath) continue
      try { const doc = decodeAt(root, config, repoPath); if (doc) versions.push(doc) } catch { /* skip unreadable */ }
    }
    for (const row of db.prepare('SELECT id FROM milestones ORDER BY id').all()) {
      const repoPath = pathOf.get(`milestone:${row.id}`)
      if (!repoPath) continue
      try { const doc = decodeAt(root, config, repoPath); if (doc) milestones.push(doc) } catch { /* skip unreadable */ }
    }

    // Hot task skeleton straight from SQLite summary columns (no file reads yet).
    const summaryTasks = db.prepare('SELECT * FROM tasks ORDER BY id').all()
    const claimed = summaryTasks.filter((row) => !Number(row.archived) && row.claimed_at).map((row) => timeMs(row.claimed_at)).filter((value) => value !== null)
    const workStartedAtMs = claimed.length ? Math.max(...claimed) : null
    const historyIds = richTaskIdsFromHistory(history)
    const rows = []
    for (const row of summaryTasks) {
      rows.push({
        row,
        task: {
          id: row.id,
          title: row.title,
          status: row.status,
          priority: row.priority || undefined,
          holder: row.holder || undefined,
          archived: Boolean(row.archived),
          parentId: row.parent_id || null,
          milestoneCode: row.milestone_id,
          createdAt: row.created_at || null,
          updatedAt: row.updated_at || null,
          claimedAt: row.claimed_at || null,
          doneAt: row.done_at || null,
        },
      })
    }
    // Rich groups: anything still on the board except long-done history, recent completions,
    // and tasks the latest progress/decision history points at.
    const needsRich = (row) => {
      if (row.status !== 'done' && row.status !== 'cancelled') return true
      if (row.status === 'done' && workStartedAtMs !== null) {
        const doneAt = timeMs(row.done_at)
        if (doneAt !== null && doneAt >= workStartedAtMs) return true
      }
      return historyIds.has(row.id)
    }
    for (const { row, task } of rows) {
      if (needsRich(row)) {
        const repoPath = pathOf.get(`task:${row.id}`)
        if (repoPath) {
          try {
            const doc = decodeAt(root, config, repoPath)
            if (doc) { hotTasks.push(doc); continue }
          } catch { /* fall back to skeleton */ }
        }
      }
      hotTasks.push(task)
    }

    // Cold versions: no SQLite rows by design; read their Markdown directly on demand.
    const { files } = enumerateDocFiles(root, config)
    for (const location of files) {
      if (location.versionId && hotSet.has(location.versionId)) continue
      let doc
      try { doc = decodeDocument(location.kind, readFileSync(location.abs, 'utf8'), location) } catch { continue }
      if (location.kind === 'version') versions.push(doc)
      else if (location.kind === 'milestone') milestones.push(doc)
      else if (location.kind === 'task') coldTasks.push(doc)
    }

    versions.sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0) || String(left.code).localeCompare(String(right.code)))
    milestones.sort((left, right) => String(left.code).localeCompare(String(right.code)))

    const allTasks = [...hotTasks, ...coldTasks]
    const active = []
    const archived = []
    let maxRevision = 0
    let latest = null
    for (const task of allTasks) {
      if (task.archived) archived.push(task)
      else active.push(task)
      // Same default validateTask() applies in the full read path.
      if (typeof task.statusChangedAt !== 'string') task.statusChangedAt = task.updatedAt || task.createdAt || nowIso()
      if (Number.isFinite(task.revision)) maxRevision = Math.max(maxRevision, task.revision)
      if (task.updatedAt && (!latest || task.updatedAt > latest)) latest = task.updatedAt
    }
    for (const doc of [...versions, ...milestones]) {
      if (Number.isFinite(doc.revision)) maxRevision = Math.max(maxRevision, doc.revision)
      if (doc.updatedAt && (!latest || doc.updatedAt > latest)) latest = doc.updatedAt
    }
    const taskIds = allTasks.map((task) => task.id)
    const board = normalizeBoard({
      version: STORE_VERSION, project: path.basename(root), nextId: maxNumeric(taskIds, 'T-') + 1,
      revision: maxRevision, updatedAt: latest || nowIso(), tasks: active,
    })
    const archive = normalizeArchive({ version: ARCHIVE_VERSION, project: path.basename(root), revision: maxRevision, updatedAt: latest || nowIso(), tasks: archived })
    const org = normalizeOrg({
      version: MILESTONE_VERSION,
      revision: Math.max(0, ...versions.map((v) => Number(v.revision) || 0), ...milestones.map((m) => Number(m.revision) || 0)),
      updatedAt: latest || nowIso(),
      nextMilestoneId: maxNumeric(milestones.map((m) => m.code), 'M-') + 1,
      versions,
      milestones,
    })
    // Only the registry shell is needed here; the progress projection does not expose tags.
    const registry = readJson(path.join(root, ...DOCS_DIR.split('/'), '_meta', 'tags.json'))
    const tags = { version: TAG_VERSION, revision: registry?.revision || 0, updatedAt: registry?.updatedAt || null, tags: [] }
    const decorated = decorateState({ board, archive, org, tags })
    return {
      ...decorated,
      hot: {
        versions: idx.hot ? idx.hot.hotVersions : [],
        n: idx.hot ? idx.hot.n : null,
        hotTasks: hotTasks.length,
        coldTasks: coldTasks.length,
        hydratedTasks: rows.filter(({ row }) => needsRich(row)).length,
      },
    }
  } catch {
    return null
  } finally {
    try { idx?.close() } catch { /* ignore */ }
  }
}
