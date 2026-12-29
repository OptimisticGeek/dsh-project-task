/**
 * Incremental sync engine for the Markdown source of truth.
 *
 * Change discovery uses three independent signals; mtime is only a filter
 * once a candidate path is known:
 *   S1 file events (startWatcher)        -> persistent dirty queue
 *   S2 git tree diff (syncGit)           -> only paths changed between two trees
 *   S3 stat reconcile (reconcile)        -> startup / overflow / fallback
 *
 * Every candidate goes through the same per-file pipeline, and a single-file
 * change writes only that entity's rows (plus its own relations/FTS/file row).
 */
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, rmSync, statSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import path from 'node:path'
import { nowIso } from '../model.js'
import { DOCS_DIR, absPathFor, classifyPath, docsDirAbs, toDocsRelative } from '../docs/layout.js'
import { decodeDocument } from '../docs/codec.js'
import {
  defaultIndexDbPath, ensureSchema, ftsAvailable, indexExists, isInitialized, metaGet, metaSet, openIndexDatabase, withTransaction, INDEX_ENGINE_VERSION,
} from './db.js'
import {
  applyEntity, deleteDoc, derivedColumnsFor, invalidateDoc, markDocumentInvalid, readFileRow, recordFileRow, recordStatOnly, removeFileByPath, removeTreeByPrefix, upsertSyncError,
} from './apply.js'
import { coldBuild, enumerateDocFiles } from './build.js'
import { fileTuple, readSnapshot, sha256Hex, sameStatTuple } from './fsutil.js'
import { gitDiffNameStatus, gitHeadTree, resolveTree } from './git.js'
import { DocError } from '../docs/codec.js'

const TABLE = { version: 'versions', milestone: 'milestones', task: 'tasks' }

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(sab), 0, 0, ms)
}

const ZERO_STATS = () => ({
  processed: 0, parsed: 0, statOnly: 0, noop: 0, inserted: 0, updated: 0, deleted: 0, invalid: 0, conflicts: 0, ignored: 0, retries: 0, errors: [],
})

function normalizeRepoPath(root, input) {
  let text = String(input == null ? '' : input).replace(/\\/g, '/').trim()
  if (!text) return ''
  if (path.isAbsolute(String(input))) {
    const rel = path.relative(path.resolve(root), path.resolve(String(input))).replace(/\\/g, '/')
    text = rel
  }
  text = text.replace(/^\.\//, '').replace(/^\/+/, '')
  if (!text.startsWith(`${DOCS_DIR}/`) && !text.startsWith('docs/')) {
    // docs-relative input (e.g. v0.4.0/M-0047/T-0472.md)
    if (toDocsRelative(text, root) !== '' || text.startsWith('_pool/')) text = `${DOCS_DIR}/${toDocsRelative(text, root) || text}`
  }
  return text
}

export class DocIndex {
  constructor({ root, config = {}, dbPath = null, docsDir = DOCS_DIR } = {}) {
    if (!root) throw new Error('DocIndex 需要 root')
    this.root = path.resolve(root)
    this.config = config || {}
    this.docsDir = docsDir || DOCS_DIR
    this.dbPath = defaultIndexDbPath(this.root, dbPath)
    this.db = openIndexDatabase(this.dbPath)
    this._schema = ensureSchema(this.db)
  }

  close() {
    try { this.db.close() } catch { /* ignore */ }
  }

  _withLock(fn) {
    const lockPath = `${this.dbPath}.lock`
    const deadline = Date.now() + 6000
    for (;;) {
      try {
        const fd = openSync(lockPath, 'wx')
        try { writeFileSync(fd, `${process.pid} ${new Date().toISOString()}`) } finally { closeSync(fd) }
        break
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        try {
          const st = statSync(lockPath)
          if (Date.now() - st.mtimeMs > 30_000) { unlinkSync(lockPath); continue }
        } catch { /* lock disappeared */ }
        if (Date.now() > deadline) throw new DocError('CONFLICT', '索引同步锁被其他进程占用，请稍后重试')
        sleepSync(25)
      }
    }
    try {
      return fn()
    } finally {
      try { unlinkSync(lockPath) } catch { /* ignore */ }
    }
  }

  isInitialized() {
    return isInitialized(this.db)
  }

  /* ------------------------------------------------------------- init */

  _coldInit(gitTree = gitHeadTree(this.root)) {
    const stats = coldBuild(this.db, { root: this.root, config: this.config, gitTree })
    metaSet(this.db, 'last_reconcile_at', nowIso())
    const drained = this._drainDirty()
    return { ...stats, drained }
  }

  init({ force = false } = {}) {
    return this._withLock(() => {
      if (!force && this.isInitialized()) return { initialized: true, alreadyInitialized: true }
      return this._coldInit()
    })
  }

  /** Cold rebuild: close the DB, delete its files, reopen and build from Markdown. */
  rebuild() {
    return this._withLock(() => {
      try { this.db.close() } catch { /* ignore */ }
      for (const suffix of ['', '-wal', '-shm']) {
        try { rmSync(this.dbPath + suffix, { force: true }) } catch { /* ignore */ }
      }
      this.db = openIndexDatabase(this.dbPath)
      this._schema = ensureSchema(this.db)
      return this._coldInit()
    })
  }

  /* ---------------------------------------------------------- dirty queue */

  enqueue(inputPath, reason = 'event') {
    let repoPath = inputPath === '*' ? '*' : normalizeRepoPath(this.root, inputPath)
    if (repoPath !== '*' && !repoPath.startsWith(`${DOCS_DIR}/`)) return 0
    const at = nowIso()
    const info = this.db.prepare(`
      INSERT INTO dirty_paths(path, seq, reason, at)
      VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM dirty_paths), ?, ?)
      ON CONFLICT(path) DO UPDATE SET seq = excluded.seq, reason = excluded.reason, at = excluded.at
    `).run(repoPath, reason, at)
    return Number(info.changes || 0)
  }

  pendingCount() {
    return Number(this.db.prepare('SELECT count(*) AS n FROM dirty_paths').get().n)
  }

  _hasError(repoPath) {
    return Boolean(this.db.prepare('SELECT 1 AS x FROM sync_errors WHERE path = ?').get(repoPath))
  }

  _errorCode(repoPath) {
    return this.db.prepare('SELECT code FROM sync_errors WHERE path = ?').get(repoPath)?.code || null
  }

  _deleteAt(location) {
    return withTransaction(this.db, () => removeFileByPath(this.db, location.path))
  }

  /**
   * Process one repo-relative path. Handles add / modify / delete / move,
   * hash-equal touches, invalid docs and duplicate ids. Returns an action.
   */
  _processPath(repoPath, stats, { retried = false } = {}) {
    const location = classifyPath(repoPath, this.config)
    if (!location) { stats.ignored += 1; return { action: 'ignored' } }
    const abs = absPathFor(this.root, location.path)
    let snap
    try {
      snap = readSnapshot(abs)
    } catch (error) {
      stats.errors.push({ path: location.path, code: 'IO_ERROR', message: error.message })
      withTransaction(this.db, () => upsertSyncError(this.db, { path: location.path, code: 'IO_ERROR', message: error.message }))
      return { action: 'retry', error }
    }
    if (!snap) {
      const removed = this._deleteAt(location)
      if (removed) {
        stats.deleted += 1
        // Resolving a duplicate by deleting one of the files heals the survivor.
        for (const peer of this.db.prepare("SELECT path FROM sync_errors WHERE code = 'DUPLICATE_ID' AND path <> ?").all(location.path)) {
          this.enqueue(peer.path, 'duplicate-heal')
        }
      }
      stats.processed += 1
      return { action: 'delete', removed }
    }
    if (snap.unstable) {
      stats.retries += 1
      if (!retried) this.enqueue(location.path, 'unstable-retry')
      return { action: 'retry' }
    }
    stats.parsed += 1
    const previous = readFileRow(this.db, location.path)
    const errorCode = this._errorCode(location.path)
    const contentSame = Boolean(previous && previous.sha256 === snap.sha256)
    if (contentSame && !errorCode) {
      const tupleSame = sameStatTuple(previous, { mtime_ns: snap.stat.mtimeNs, size: snap.stat.size, ino: snap.stat.ino })
      const racySame = Boolean(previous.racy) === Boolean(snap.racy)
      if (!tupleSame || !racySame) {
        withTransaction(this.db, () => recordStatOnly(this.db, { location, stat: snap.stat, racy: snap.racy }))
        stats.statOnly += 1
        stats.processed += 1
        return { action: 'stat-only' }
      }
      stats.noop += 1
      stats.processed += 1
      return { action: 'noop' }
    }

    let doc
    try {
      doc = decodeDocument(location.kind, snap.content.toString('utf8'), location)
    } catch (error) {
      const code = error && error.code ? error.code : 'INVALID'
      const message = error && error.message ? error.message : String(error)
      withTransaction(this.db, () => markDocumentInvalid(this.db, { location, stat: snap.stat, sha256: snap.sha256, racy: snap.racy, error: { code, message } }))
      stats.invalid += 1
      stats.processed += 1
      stats.errors.push({ path: location.path, code, message })
      return { action: 'invalid', code, message }
    }

    // Duplicate-id detection: the same entity id may only live in one file.
    const others = this.db.prepare('SELECT path FROM files WHERE kind = ? AND doc_id = ? AND path <> ?').all(location.kind, location.id, location.path)
    const liveOthers = []
    for (const other of others) {
      const otherAbs = absPathFor(this.root, other.path)
      let otherStat = null
      try { otherStat = statSync(otherAbs, { bigint: true, throwIfNoEntry: false }) } catch { otherStat = null }
      if (otherStat && otherStat.isFile()) liveOthers.push(other.path)
      else {
        // Stale file row from a path that no longer exists: treat as a move/rename.
        // Drop only the old file row/errors; the entity row is replaced in place below.
        withTransaction(this.db, () => {
          this.db.prepare('DELETE FROM files WHERE path = ?').run(other.path)
          this.db.prepare('DELETE FROM sync_errors WHERE path = ?').run(other.path)
        })
      }
    }
    if (liveOthers.length) {
      const message = `id ${location.id} 同时出现在 ${[location.path, ...liveOthers].join(' 与 ')}；两个文件都不进入正常查询，解决其一后自动恢复`
      withTransaction(this.db, () => {
        invalidateDoc(this.db, location.kind, location.id)
        recordFileRow(this.db, location, snap.stat, snap.sha256, snap.racy, nowIso(), location.id)
        upsertSyncError(this.db, { path: location.path, code: 'DUPLICATE_ID', message })
        for (const other of liveOthers) upsertSyncError(this.db, { path: other, code: 'DUPLICATE_ID', message })
      })
      stats.conflicts += 1
      stats.processed += 1
      return { action: 'conflict', message }
    }

    const table = TABLE[location.kind]
    const existed = Boolean(this.db.prepare(`SELECT 1 AS x FROM ${table} WHERE id = ?`).get(location.id))
    withTransaction(this.db, () => applyEntity(this.db, { location, doc, stat: snap.stat, sha256: snap.sha256, racy: snap.racy }))
    if (existed) stats.updated += 1
    else stats.inserted += 1
    stats.processed += 1
    return { action: existed ? 'update' : 'insert' }
  }

  _drainDirty(stats = ZERO_STATS(), { max = 100000 } = {}) {
    for (let i = 0; i < max; i++) {
      const row = this.db.prepare('SELECT path, seq FROM dirty_paths ORDER BY seq LIMIT 1').get()
      if (!row) break
      if (row.path === '*') {
        try {
          this._reconcile(stats)
          this.db.prepare('DELETE FROM dirty_paths WHERE path = ? AND seq = ?').run('*', row.seq)
        } catch (error) {
          stats.errors.push({ path: '*', code: 'RECONCILE_FAILED', message: error.message })
          break
        }
        continue
      }
      let result
      try {
        result = this._processPath(row.path, stats)
      } catch (error) {
        stats.errors.push({ path: row.path, code: 'PROCESS_FAILED', message: error.message })
        break
      }
      if (result.action !== 'retry') {
        // Only remove the queue row if no newer event bumped its seq while we processed it.
        this.db.prepare('DELETE FROM dirty_paths WHERE path = ? AND seq = ?').run(row.path, row.seq)
      }
    }
    return stats
  }

  /* ------------------------------------------------------------- public sync */

  /** Enqueue explicit paths and drain the queue. */
  syncPaths(inputs, { reason = 'manual' } = {}) {
    return this._withLock(() => {
      if (!this.isInitialized()) this._coldInit()
      for (const input of inputs || []) this.enqueue(input, reason)
      return this._drainDirty()
    })
  }

  /** Drain everything currently queued (used by CLI `index sync` and tests). */
  drain() {
    return this._withLock(() => {
      if (!this.isInitialized()) return { ...ZERO_STATS(), initialized: false }
      return this._drainDirty()
    })
  }

  /* ------------------------------------------------------------- git signal */

  _syncGit(statsOut) {
    const stats = statsOut || ZERO_STATS()
    const info = { changed: false, gitTree: null, changes: 0, fallback: null }
    const headTree = gitHeadTree(this.root)
    info.gitTree = headTree
    if (!this.isInitialized()) {
      const built = this._coldInit(headTree)
      return { ...info, initialized: true, cold: built, stats }
    }
    const stored = metaGet(this.db, 'git_tree', '') || null
    if (!headTree) {
      if (stored) { this._reconcile(stats); metaSet(this.db, 'git_tree', ''); info.fallback = 'unborn-head' ; info.changed = true }
      return { ...info, stats }
    }
    if (stored === headTree) return { ...info, stats }
    if (!stored) {
      this._reconcile(stats)
      metaSet(this.db, 'git_tree', headTree)
      metaSet(this.db, 'last_reconcile_at', nowIso())
      info.changed = true
      info.fallback = 'no-recorded-tree'
      return { ...info, stats }
    }
    const oldTree = resolveTree(this.root, stored)
    if (!oldTree) {
      this._reconcile(stats)
      metaSet(this.db, 'git_tree', headTree)
      info.changed = true
      info.fallback = 'old-tree-missing'
      return { ...info, stats }
    }
    const changes = gitDiffNameStatus(this.root, oldTree, headTree, this.docsDir)
    if (changes == null) {
      this._reconcile(stats)
      metaSet(this.db, 'git_tree', headTree)
      info.changed = true
      info.fallback = 'diff-failed'
      return { ...info, stats }
    }
    info.changes = changes.length
    info.changed = true
    // Order: deletions/old sides first, then additions/modifications.
    for (const change of changes) {
      if (change.status === 'D') this.enqueue(change.path, 'git:D')
      else if (change.status === 'R' || change.status === 'C') {
        if (change.status === 'R' && change.oldPath) this.enqueue(change.oldPath, 'git:R-old')
        this.enqueue(change.path, `git:${change.status}`)
      } else this.enqueue(change.path, `git:${change.status}`)
    }
    const result = this._drainDirty(stats)
    const stillTree = gitHeadTree(this.root)
    const remaining = this.pendingCount()
    if (stillTree === headTree && remaining === 0 && result.errors.length === 0) {
      metaSet(this.db, 'git_tree', headTree)
      metaSet(this.db, 'last_sync_at', nowIso())
    }
    return { ...info, stats: result, advanced: metaGet(this.db, 'git_tree', '') === headTree }
  }

  /** Follow a git pull / checkout / merge / rebase by scanning only changed paths. */
  syncGit() {
    return this._withLock(() => this._syncGit())
  }

  /* ------------------------------------------------------------ reconcile */

  _reconcile(stats = ZERO_STATS()) {
    const { files, unknown } = enumerateDocFiles(this.root, this.config)
    const candidatePaths = new Set(files.map((entry) => entry.path))
    const now = nowIso()
    let scanned = 0
    let removed = 0
    for (const entry of files) {
      scanned += 1
      const tuple = fileTuple(entry.abs)
      if (!tuple) continue
      const row = readFileRow(this.db, entry.path)
      const errorCode = this._errorCode(entry.path)
      const tupleSame = Boolean(row) && sameStatTuple(row, tuple)
      let process = false
      if (!row) process = true
      else if (!tupleSame) process = true
      else if (row.racy) process = true
      else if (row.doc_id === null && !errorCode) process = true
      else if (errorCode === 'DUPLICATE_ID' || errorCode === 'UNSTABLE') process = true
      if (process) {
        // A racy file whose content is unchanged is re-checked once; _processPath
        // records the freshly computed racy flag (it clears once the 2s window passes).
        this._processPath(entry.path, stats)
      }
    }
    // Orphans: index rows whose path no longer exists or is no longer whitelisted.
    const rows = this.db.prepare('SELECT path FROM files').all()
    for (const row of rows) {
      if (candidatePaths.has(row.path)) continue
      const loc = classifyPath(row.path, this.config)
      if (loc && existsSync(absPathFor(this.root, row.path))) continue
      withTransaction(this.db, () => removeFileByPath(this.db, row.path))
      removed += 1
    }
    // Unknown Markdown docs are reported (visibility for renamed task files).
    const unknownPaths = new Set(unknown.map((entry) => entry.path))
    for (const entry of unknown) {
      if (this._errorCode(entry.path) !== 'UNKNOWN_DOC') {
        withTransaction(this.db, () => upsertSyncError(this.db, { path: entry.path, code: 'UNKNOWN_DOC', message: '未识别的 Markdown 文档（不索引；里程碑目录内只识别 info.md 与 T-xxxx.md）', at: now }))
      }
    }
    const staleUnknown = this.db.prepare("SELECT path FROM sync_errors WHERE code = 'UNKNOWN_DOC'").all()
    for (const row of staleUnknown) if (!unknownPaths.has(row.path)) this.db.prepare('DELETE FROM sync_errors WHERE path = ?').run(row.path)
    // Clear stale invalid/parse errors for files whose content changed and is now valid: handled by _processPath via applyEntity.
    metaSet(this.db, 'last_reconcile_at', now)
    if (removed) stats.deleted += removed
    return { ...stats, scanned, removed, candidates: files.length }
  }

  /** Stat-based full reconcile: O(N) stats, only mismatched files are parsed. */
  reconcile() {
    return this._withLock(() => {
      if (!this.isInitialized()) return { ...this._coldInit() }
      return this._reconcile()
    })
  }

  /* ----------------------------------------------------------- deep verify */

  /**
   * Deep verification: read + hash every file, re-parse it and compare with
   * the stored row/FTS; repair by reapplying the file. This is the only check
   * that can catch edits which preserve mtime/size and bypass events + git.
   */
  verifyDeep() {
    return this._withLock(() => {
      if (!this.isInitialized()) {
        const built = this._coldInit()
        return { ...built, checked: built.files || 0, repaired: 0, removed: 0 }
      }
      const { files, unknown } = enumerateDocFiles(this.root, this.config)
      const candidatePaths = new Set(files.map((entry) => entry.path))
      const stats = { checked: 0, repaired: 0, removed: 0, invalid: 0, errors: [] }
      let scanned = 0
      for (const entry of files) {
        scanned += 1
        stats.checked += 1
        let snap
        try { snap = readSnapshot(entry.abs) } catch (error) { stats.errors.push({ path: entry.path, code: 'IO_ERROR', message: error.message }); continue }
        if (!snap || snap.unstable) continue
        const loc = classifyPath(entry.path, this.config)
        let doc
        try {
          doc = decodeDocument(loc.kind, snap.content.toString('utf8'), loc)
        } catch (error) {
          stats.invalid += 1
          const previous = readFileRow(this.db, entry.path)
          const table = TABLE[loc.kind]
          const row = previous && previous.doc_id ? this.db.prepare(`SELECT data_json, invalid FROM ${table} WHERE id = ?`).get(previous.doc_id) : null
          const unchangedError = this._errorCode(entry.path) === (error.code || 'INVALID') && previous && sameStatTuple(previous, { mtime_ns: snap.stat.mtimeNs, size: snap.stat.size, ino: snap.stat.ino })
          if (!unchangedError) {
            withTransaction(this.db, () => markDocumentInvalid(this.db, { location: loc, stat: snap.stat, sha256: snap.sha256, racy: snap.racy, error: { code: error.code || 'INVALID', message: error.message } }))
            stats.repaired += 1
          }
          void row
          continue
        }
        const table = TABLE[loc.kind]
        const previous = readFileRow(this.db, entry.path)
        const row = this.db.prepare(`SELECT rowid, * FROM ${table} WHERE id = ?`).get(loc.id)
        let upToDate = Boolean(previous && row)
          && previous.doc_id === loc.id && previous.kind === loc.kind && previous.sha256 === snap.sha256
          && sameStatTuple(previous, { mtime_ns: snap.stat.mtimeNs, size: snap.stat.size, ino: snap.stat.ino })
          && Number(row.invalid) === 0 && row.path === loc.path
        if (upToDate) {
          try { upToDate = isDeepStrictEqual(JSON.parse(row.data_json), doc) } catch { upToDate = false }
          if (upToDate) {
            for (const [column, expected] of Object.entries(derivedColumnsFor(loc.kind, doc, loc))) {
              const actual = row[column]
              const same = expected === null || expected === undefined
                ? actual === null || actual === undefined
                : typeof expected === 'number' ? Number(actual) === expected : String(actual) === String(expected)
              if (!same) { upToDate = false; break }
            }
          }
          if (upToDate && loc.kind === 'task' && ftsAvailable(this.db)) {
            // Ensure the FTS row is present for this task (cheap existence probe via rowid).
            try {
              const probe = this.db.prepare('SELECT rowid FROM tasks_fts WHERE rowid = ?').get(row.rowid)
              if (!probe) upToDate = false
            } catch { /* FTS unavailable: ignore */ }
          }
        }
        if (!upToDate) {
          withTransaction(this.db, () => applyEntity(this.db, { location: loc, doc, stat: snap.stat, sha256: snap.sha256, racy: snap.racy }))
          stats.repaired += 1
        }
      }
      // Orphans and stale error rows.
      const rows = this.db.prepare('SELECT path FROM files').all()
      for (const row of rows) {
        if (candidatePaths.has(row.path)) continue
        if (classifyPath(row.path, this.config) && existsSync(absPathFor(this.root, row.path))) continue
        withTransaction(this.db, () => removeFileByPath(this.db, row.path))
        stats.removed += 1
      }
      const unknownPaths = new Set(unknown.map((entry) => entry.path))
      for (const entry of unknown) {
        if (this._errorCode(entry.path) !== 'UNKNOWN_DOC') {
          withTransaction(this.db, () => upsertSyncError(this.db, { path: entry.path, code: 'UNKNOWN_DOC', message: '未识别的 Markdown 文档（不索引；里程碑目录内只识别 info.md 与 T-xxxx.md）' }))
        }
      }
      for (const row of this.db.prepare("SELECT path FROM sync_errors WHERE code = 'UNKNOWN_DOC'").all()) {
        if (!unknownPaths.has(row.path)) this.db.prepare('DELETE FROM sync_errors WHERE path = ?').run(row.path)
      }
      // Errors for valid files that were already up to date but had stale error rows are cleared by applyEntity; clean any leftover for valid DB files.
      metaSet(this.db, 'last_verify_at', nowIso())
      metaSet(this.db, 'git_tree', gitHeadTree(this.root) || '')
      return { ...stats, scanned }
    })
  }

  /* --------------------------------------------------------------- watcher */

  /**
   * Watch docs/ptask recursively (S1). Events only enqueue; a debounced drain
   * applies them. Watch errors/overflow enqueue `*` (reconcile sentinel).
   * Also polls the git HEAD tree when gitPollMs > 0.
   */
  startWatcher({ debounceMs = 250, gitPollMs = 0 } = {}) {
    const base = docsDirAbs(this.root, this.docsDir)
    let timer = null
    let stopped = false
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (stopped) return
        try {
          this._withLock(() => {
            if (!this.isInitialized()) return
            if (this.pendingCount()) this._drainDirty()
          })
        } catch { /* next event or reconcile will retry */ }
      }, debounceMs)
      if (timer.unref) timer.unref()
    }
    let fsWatcher = null
    try {
      fsWatcher = watch(base, { recursive: true }, (eventType, filename) => {
        try {
          if (!filename) { this.enqueue('*', 'watch:overflow'); schedule(); return }
          const rel = String(filename).replace(/\\/g, '/')
          const repoPath = `${this.docsDir}/${rel}`
          // Only tracked paths (or ignored ones, which drain cheaply) are enqueued.
          this.enqueue(repoPath, `watch:${eventType}`)
          schedule()
        } catch { /* ignore */ }
      })
      fsWatcher.on('error', () => {
        try { this.enqueue('*', 'watch:error') } catch { /* ignore */ }
        schedule()
      })
    } catch {
      this.enqueue('*', 'watch:unsupported')
      schedule()
    }
    let gitTimer = null
    if (gitPollMs > 0) {
      gitTimer = setInterval(() => {
        if (stopped) return
        try {
          this.syncGit()
          if (this.pendingCount()) this.drain()
        } catch { /* retry next tick */ }
      }, gitPollMs)
      if (gitTimer.unref) gitTimer.unref()
    }
    return {
      stop: () => {
        stopped = true
        if (timer) clearTimeout(timer)
        if (gitTimer) clearInterval(gitTimer)
        try { fsWatcher?.close() } catch { /* ignore */ }
      },
    }
  }

  /* ---------------------------------------------------------------- status */

  status() {
    const db = this.db
    const count = (table) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n)
    const errors = db.prepare('SELECT path, code, message, at FROM sync_errors ORDER BY path LIMIT 100').all().map((row) => ({ ...row }))
    return {
      ok: true,
      root: this.root,
      dbPath: this.dbPath,
      dbExistsBeforeOpen: indexExists(this.dbPath),
      initialized: this.isInitialized(),
      schemaVersion: Number(db.prepare('PRAGMA user_version').get().user_version),
      engineVersion: metaGet(db, 'engine_version', null),
      expectedEngineVersion: INDEX_ENGINE_VERSION,
      fts: ftsAvailable(db),
      git: { recordedTree: metaGet(db, 'git_tree', '') || null, currentTree: gitHeadTree(this.root) },
      lastColdAt: metaGet(db, 'last_cold_at', null),
      lastReconcileAt: metaGet(db, 'last_reconcile_at', null),
      lastSyncAt: metaGet(db, 'last_sync_at', null),
      lastVerifyAt: metaGet(db, 'last_verify_at', null),
      counts: {
        files: count('files'), versions: count('versions'), milestones: count('milestones'), tasks: count('tasks'),
        taskTags: count('task_tags'), taskDeps: count('task_deps'), dirty: count('dirty_paths'), errors: count('sync_errors'),
      },
      dirty: db.prepare('SELECT path, reason, at FROM dirty_paths ORDER BY seq LIMIT 100').all().map((row) => ({ ...row })),
      errors,
    }
  }
}

export { sha256Hex }
