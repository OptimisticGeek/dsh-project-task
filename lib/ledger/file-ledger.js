/**
 * File-backed ledger facade (docs/ptask Markdown = source of truth, SQLite = index).
 *
 * The existing service/OrgStore/TagStore APIs keep their shape: read methods
 * rebuild the in-memory board/archive/org/tags from the index after making it
 * fresh; mutate methods run the existing in-memory business callbacks and
 * write only the changed entities back to Markdown, then apply the matching
 * single-file index transactions.
 *
 * Keep this module free of imports from database.js / org.js / tags.js: those
 * modules import this one to branch into file mode.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  ARCHIVE_VERSION, MILESTONE_VERSION, STORE_VERSION, TAG_VERSION, TodoError, nowIso, normalizeArchive, normalizeBoard, deriveParents, validateArchive, validateBoard,
} from '../model.js'
import { decodeDocument, encodeMilestoneDoc, encodeTaskDoc, encodeVersionDoc } from '../docs/codec.js'
import { DOCS_DIR, milestoneLocation, taskLocation, versionLocation } from '../docs/layout.js'
import { DocIndex } from '../index/sync.js'
import { enumerateDocFiles } from '../index/build.js'

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))
function sleepSync(ms) { Atomics.wait(sleepBuffer, 0, 0, ms) }

/** True when docs/ptask already carries entity documents (version info.md or _pool/default/info.md). */
export function isFileLedger(root) {
  const base = path.join(root, ...DOCS_DIR.split('/'))
  try {
    if (existsSync(path.join(base, '_pool', 'default', 'info.md'))) return true
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name.startsWith('.')) continue
      if (existsSync(path.join(base, entry.name, 'info.md'))) return true
    }
  } catch { /* not a file-ledger project */ }
  return false
}

function atomicWrite(abs, text) {
  mkdirSync(path.dirname(abs), { recursive: true })
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.tmp-${process.pid}-${Date.now()}`)
  writeFileSync(tmp, text, 'utf8')
  try { renameSync(tmp, abs) } catch (error) { try { rmSync(tmp, { force: true }) } catch { /* ignore */ } throw error }
}

function absOf(root, repoPath) {
  return path.join(root, ...repoPath.split('/'))
}

async function withWriteLock(root, fn) {
  mkdirSync(path.join(root, ...DOCS_DIR.split('/')), { recursive: true })
  const lock = path.join(root, ...DOCS_DIR.split('/'), '.ptask-write.lock')
  const deadline = Date.now() + 8000
  for (;;) {
    try {
      const fd = openSync(lock, 'wx')
      try { writeFileSync(fd, `${process.pid} ${new Date().toISOString()}`) } finally { closeSync(fd) }
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) { unlinkSync(lock); continue } } catch { /* disappeared */ }
      if (Date.now() > deadline) throw new TodoError('CONFLICT', '台账写锁被其他进程占用，请稍后重试')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  try { return await fn() } finally { try { unlinkSync(lock) } catch { /* ignore */ } }
}

/* ------------------------------------------------------------- index + state */

/** Open the index, make it fresh (cold init when empty, else git diff + drain + stat reconcile), and hand it to fn. */
function withFreshIndex(root, config, fn) {
  const idx = new DocIndex({ root, config })
  try {
    if (!idx.isInitialized()) idx.init()
    else {
      idx.syncGit()
      idx.drain()
      idx.reconcile()
    }
    return fn(idx)
  } finally {
    idx.close()
  }
}

function maxNumeric(ids, prefix) {
  let max = 0
  for (const id of ids) {
    const match = new RegExp(`^${prefix}(\\d+)$`).exec(String(id || ''))
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max
}

function tagsFromTasks(tasks, registry) {
  const known = new Map((registry?.tags || []).map((tag) => [tag.code, tag]))
  const codes = new Set(known.keys())
  for (const task of tasks) for (const tag of Array.isArray(task.tags) ? task.tags : []) codes.add(String(tag))
  const tags = []
  for (const code of [...codes].sort()) {
    tags.push(known.get(code) || { code, name: code, description: '', aliases: [], status: 'draft', deprecatedBy: null, createdAt: null, updatedAt: null })
  }
  return { version: TAG_VERSION, revision: registry?.revision || 0, updatedAt: registry?.updatedAt || null, tags }
}

/**
 * Rebuild {board, archive, org, tagsFile} from the Markdown source files.
 * v0.4.1: the hot SQLite no longer stores JSON/long text, so full business
 * state is parsed directly from docs/ptask; summaries/statistics in the hot
 * DB serve batch/progress loading only.
 */
export function stateFromIndex(db, root, config) {
  void db
  const { files } = enumerateDocFiles(root, config)
  const versions = []
  const milestones = []
  const allTasks = []
  for (const location of files) {
    let doc
    try {
      doc = decodeDocument(location.kind, readFileSync(location.abs, 'utf8'), location)
    } catch { continue }
    if (location.kind === 'version') versions.push(doc)
    else if (location.kind === 'milestone') milestones.push(doc)
    else if (location.kind === 'task') allTasks.push(doc)
  }
  versions.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.code).localeCompare(String(b.code)))
  milestones.sort((a, b) => String(a.code).localeCompare(String(b.code)))
  const active = []
  const archived = []
  let maxRevision = 0
  let latest = null
  for (const task of allTasks) {
    if (task.archived) archived.push(task)
    else active.push(task)
    if (Number.isFinite(task.revision)) maxRevision = Math.max(maxRevision, task.revision)
    if (task.updatedAt && (!latest || task.updatedAt > latest)) latest = task.updatedAt
  }
  const taskIds = [...active, ...archived].map((task) => task.id)
  const board = {
    version: STORE_VERSION, project: path.basename(root), nextId: maxNumeric(taskIds, 'T-') + 1,
    revision: maxRevision, updatedAt: latest || nowIso(), tasks: active,
  }
  const archive = { version: ARCHIVE_VERSION, project: path.basename(root), revision: maxRevision, updatedAt: latest || nowIso(), tasks: archived }
  const org = {
    version: MILESTONE_VERSION, revision: Math.max(0, ...versions.map((v) => Number(v.revision) || 0), ...milestones.map((m) => Number(m.revision) || 0)),
    updatedAt: latest || nowIso(), nextMilestoneId: maxNumeric(milestones.map((m) => m.code), 'M-') + 1, versions, milestones,
  }
  let registry = null
  try {
    const file = path.join(root, ...DOCS_DIR.split('/'), '_meta', 'tags.json')
    if (existsSync(file)) registry = JSON.parse(readFileSync(file, 'utf8'))
  } catch { registry = null }
  return { board, archive, org, tagsFile: tagsFromTasks(allTasks, registry) }
}

/* ------------------------------------------------------------------ reads */

export function fileReadStateSync(root, config) {
  return withFreshIndex(root, config, (idx) => stateFromIndex(idx.db, root, config))
}
export function fileReadBoardSync(root, config) { return normalizeBoard(fileReadStateSync(root, config).board) }
export function fileReadArchiveSync(root, config) { return normalizeArchive(fileReadStateSync(root, config).archive) }
export function fileReadOrgSync(root, config) { return fileReadStateSync(root, config).org }
export function fileReadTagsSync(root, config) { return fileReadStateSync(root, config).tagsFile }

export async function fileReadBoard(root, config) { return fileReadBoardSync(root, config) }
export async function fileReadArchive(root, config) { return fileReadArchiveSync(root, config) }
export async function fileReadOrg(root, config) { return fileReadOrgSync(root, config) }
export async function fileReadTags(root, config) { return fileReadTagsSync(root, config) }

/* ------------------------------------------------------------- write helpers */

function milestoneVersionId(db, milestoneCode, root) {
  if (milestoneCode === 'default') return null
  const row = db.prepare('SELECT version_id FROM milestones WHERE id = ?').get(milestoneCode)
  if (row) return row.version_id ?? null
  // Cold versions have no summary row; locate the owning version directory by path.
  try {
    const base = path.join(root, ...DOCS_DIR.split('/'))
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(path.join(base, entry.name, milestoneCode, 'info.md'))) return entry.name
    }
  } catch { /* fall through */ }
  throw new TodoError('NOT_FOUND', `里程碑不存在：${milestoneCode}`)
}

/** Write one task document at its canonical path, remove a stale file if the task moved, and apply the index. */
function writeTaskDoc(idx, root, config, task) {
  const versionId = milestoneVersionId(idx.db, task.milestoneCode, root)
  const loc = taskLocation({ id: task.id, versionId, milestoneId: task.milestoneCode })
  atomicWrite(absOf(root, loc.path), encodeTaskDoc(task))
  const old = idx.db.prepare("SELECT path FROM files WHERE kind = 'task' AND entity_id = ? AND path <> ?").all(task.id, loc.path)
  const touched = [loc.path]
  for (const row of old) {
    try { rmSync(absOf(root, row.path), { force: true }) } catch { /* ignore */ }
    touched.push(row.path)
  }
  idx.syncPaths(touched, { reason: 'file-mutate' })
}

function deleteTaskDoc(idx, root, taskId) {
  const rows = idx.db.prepare("SELECT path FROM files WHERE kind = 'task' AND entity_id = ?").all(taskId)
  for (const row of rows) {
    try { rmSync(absOf(root, row.path), { force: true }) } catch { /* ignore */ }
    idx.syncPaths([row.path], { reason: 'file-delete' })
  }
}

/* -------------------------------------------------------------- board writes */

export async function fileMutateBoard(root, config, action, by, mutator, meta = {}) {
  return withWriteLock(root, async () => {
    const idx = new DocIndex({ root, config })
    try {
      if (!idx.isInitialized()) idx.init()
      else { idx.syncGit(); idx.drain(); idx.reconcile() }
      const state = stateFromIndex(idx.db, root, config)
      const board = normalizeBoard(state.board)
      deriveParents(board)
      validateBoard(board)
      const before = new Map(board.tasks.map((task) => [task.id, structuredClone(task)]))
      const result = (await mutator(board)) || {}
      board.revision += 1
      board.updatedAt = nowIso()
      deriveParents(board)
      validateBoard(board)
      const changed = new Set(result.changedTasks || [])
      for (const task of board.tasks) {
        if (!before.has(task.id)) changed.add(task.id)
        else if (JSON.stringify(before.get(task.id)) !== JSON.stringify(task)) changed.add(task.id)
      }
      for (const id of changed) {
        const task = board.tasks.find((candidate) => candidate.id === id)
        if (task) task.revision = Math.max(1, (task.revision || 0) + 1)
      }
      for (const id of changed) {
        const task = board.tasks.find((candidate) => candidate.id === id)
        if (task) writeTaskDoc(idx, root, config, task)
      }
      for (const id of before.keys()) {
        if (board.tasks.some((task) => task.id === id)) continue
        const row = idx.db.prepare('SELECT 1 AS x FROM tasks WHERE id = ?').get(id)
        if (!row) deleteTaskDoc(idx, root, id)
      }
      return { board, result }
    } finally { idx.close() }
  })
}

export async function fileMutateArchive(root, config, action, by, mutator) {
  return withWriteLock(root, async () => {
    const idx = new DocIndex({ root, config })
    try {
      if (!idx.isInitialized()) idx.init()
      else { idx.syncGit(); idx.drain(); idx.reconcile() }
      const state = stateFromIndex(idx.db, root, config)
      const archive = normalizeArchive({ ...state.archive })
      validateArchive(archive)
      const before = new Map(archive.tasks.map((task) => [task.id, JSON.stringify(task)]))
      const result = (await mutator(archive)) || {}
      archive.revision += 1
      archive.updatedAt = nowIso()
      validateArchive(archive)
      for (const task of archive.tasks) {
        if (before.get(task.id) === JSON.stringify(task)) continue
        task.archived = true
        if (task.archivedAt === undefined || task.archivedAt === null) task.archivedAt = nowIso()
        task.revision = Math.max(1, (task.revision || 0) + 1)
        writeTaskDoc(idx, root, config, task)
      }
      for (const id of before.keys()) {
        if (archive.tasks.some((task) => task.id === id)) continue
        if (!idx.db.prepare('SELECT 1 AS x FROM tasks WHERE id = ?').get(id)) deleteTaskDoc(idx, root, id)
      }
      return { archive, result }
    } finally { idx.close() }
  })
}

export async function fileArchiveTasks(root, config, ids, by) {
  return withWriteLock(root, async () => {
    const idx = new DocIndex({ root, config })
    try {
      if (!idx.isInitialized()) idx.init()
      else { idx.syncGit(); idx.drain(); idx.reconcile() }
      const state = stateFromIndex(idx.db, root, config)
      const board = normalizeBoard(state.board)
      const archive = normalizeArchive(state.archive)
      const moved = []
      const skipped = []
      const stamp = nowIso()
      for (const id of ids) {
        if (moved.includes(id) || skipped.some((entry) => entry.id === id)) continue
        const task = board.tasks.find((candidate) => candidate.id === id)
        if (!task) {
          const archived = archive.tasks.some((candidate) => candidate.id === id)
          skipped.push({ id, reason: archived ? `${id} 已归档` : `没有任务 ${id}`, reasonCode: archived ? 'ARCHIVED' : 'NOT_FOUND' })
          continue
        }
        if (task.status !== 'done') { skipped.push({ id, reason: `${id} 不是已完成任务，不能归档`, reasonCode: 'NOT_DONE' }); continue }
        if (board.tasks.some((candidate) => candidate.parentId === id)) { skipped.push({ id, reason: `${id} 还有子任务，先处理子任务再归档`, reasonCode: 'HAS_CHILDREN' }); continue }
        task.archived = true
        task.archivedAt = stamp
        task.archivedBy = by || 'system'
        task.updatedAt = stamp
        task.revision = Math.max(1, (task.revision || 0) + 1)
        board.tasks = board.tasks.filter((candidate) => candidate.id !== id)
        archive.tasks.push(task)
        moved.push(id)
        writeTaskDoc(idx, root, config, task)
      }
      board.revision += 1
      board.updatedAt = stamp
      archive.revision += 1
      archive.updatedAt = stamp
      return { board, archive, moved, skipped }
    } finally { idx.close() }
  })
}

export async function fileUnarchiveTask(root, config, id, by) {
  return withWriteLock(root, async () => {
    const idx = new DocIndex({ root, config })
    try {
      if (!idx.isInitialized()) idx.init()
      else { idx.syncGit(); idx.drain(); idx.reconcile() }
      const state = stateFromIndex(idx.db, root, config)
      const board = normalizeBoard(state.board)
      const archive = normalizeArchive(state.archive)
      const task = archive.tasks.find((candidate) => candidate.id === id)
      if (!task) throw new TodoError('NOT_FOUND', `归档中没有任务 ${id}`)
      task.archived = false
      task.archivedAt = null
      task.archivedBy = null
      task.archiveExempt = true
      task.updatedAt = nowIso()
      task.revision = Math.max(1, (task.revision || 0) + 1)
      archive.tasks = archive.tasks.filter((candidate) => candidate.id !== id)
      board.tasks.push(task)
      archive.revision += 1
      board.revision += 1
      board.updatedAt = nowIso()
      writeTaskDoc(idx, root, config, task)
      return { board, archive, warning: '' }
    } finally { idx.close() }
  })
}

export async function filePurgeArchived(root, config, id) {
  return withWriteLock(root, async () => {
    const idx = new DocIndex({ root, config })
    try {
      if (!idx.isInitialized()) idx.init()
      else { idx.syncGit(); idx.drain(); idx.reconcile() }
      const state = stateFromIndex(idx.db, root, config)
      const archive = normalizeArchive(state.archive)
      if (!archive.tasks.some((candidate) => candidate.id === id)) throw new TodoError('NOT_FOUND', `归档中没有任务 ${id}`)
      archive.tasks = archive.tasks.filter((candidate) => candidate.id !== id)
      archive.revision += 1
      archive.updatedAt = nowIso()
      deleteTaskDoc(idx, root, id)
      return { archive, warning: '' }
    } finally { idx.close() }
  })
}

/* ------------------------------------------------------------------ org writes */

export async function fileWriteOrgDiff(root, config, before, after) {
  return withWriteLock(root, async () => {
    const idx = new DocIndex({ root, config })
    try {
      if (!idx.isInitialized()) idx.init()
      else { idx.syncGit(); idx.drain(); idx.reconcile() }
      const touched = []
      const writeEntity = (kind, entity, loc) => {
        atomicWrite(absOf(root, loc.path), kind === 'version' ? encodeVersionDoc(entity) : encodeMilestoneDoc(entity))
        touched.push(loc.path)
      }
      const beforeVersions = new Map(before.versions.map((entry) => [entry.code, JSON.stringify(entry)]))
      for (const version of after.versions) {
        if (beforeVersions.get(version.code) === JSON.stringify(version)) continue
        writeEntity('version', version, versionLocation(version.code))
      }
      for (const version of before.versions) {
        if (after.versions.some((entry) => entry.code === version.code)) continue
        try { rmSync(absOf(root, versionLocation(version.code).path), { force: true }) } catch { /* ignore */ }
        touched.push(versionLocation(version.code).path)
      }
      const beforeMilestones = new Map(before.milestones.map((entry) => [entry.code, JSON.stringify(entry)]))
      for (const milestone of after.milestones) {
        if (beforeMilestones.get(milestone.code) === JSON.stringify(milestone)) continue
        const loc = milestone.code === 'default' ? milestoneLocation({ id: 'default', versionId: null }) : milestoneLocation({ id: milestone.code, versionId: milestone.versionCode })
        writeEntity('milestone', milestone, loc)
      }
      for (const milestone of before.milestones) {
        if (after.milestones.some((entry) => entry.code === milestone.code)) continue
        const loc = milestone.code === 'default' ? milestoneLocation({ id: 'default', versionId: null }) : milestoneLocation({ id: milestone.code, versionId: milestone.versionCode })
        if (milestone.code !== 'default') {
          try { rmSync(absOf(root, loc.path), { force: true }) } catch { /* ignore */ }
          touched.push(loc.path)
        }
      }
      if (touched.length) idx.syncPaths(touched, { reason: 'org-mutate' })
      return { changed: touched }
    } finally { idx.close() }
  })
}

/* ----------------------------------------------------------------- tags writes */

export async function fileWriteTagsRegistry(root, config, file) {
  const abs = path.join(root, ...DOCS_DIR.split('/'), '_meta', 'tags.json')
  mkdirSync(path.dirname(abs), { recursive: true })
  atomicWrite(abs, `${JSON.stringify(file, null, 2)}\n`)
  return file
}
