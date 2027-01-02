/**
 * Incremental sync for the single hot SQLite index (v0.4.1).
 *
 * Hot scope = active version + N most recently active other versions + demand
 * pool. Only hot paths are parsed/summarized; cold versions remain plain
 * Markdown. When the hot set/N/active changes, the hot DB is cheaply rebuilt
 * from Markdown. Signals: S1 file events, S2 git tree diff, S3 stat reconcile.
 */
import { readdirSync, rmSync, statSync, watch } from 'node:fs'
import path from 'node:path'
import { nowIso } from '../model.js'
import { DOCS_DIR, absPathFor, classifyPath, docsDirAbs, toDocsRelative } from '../docs/layout.js'
import { decodeDocument } from '../docs/codec.js'
import {
  defaultIndexDbPath, ensureSchema, isInitialized, metaGet, metaSet, openIndexDatabase, withTransaction,
} from './db.js'
import {
  applyEntity, deleteDoc, markDocumentInvalid, readFileRow, recordFileRow, removeFileByPath, removeTreeByPrefix,
} from './apply.js'
import { coldBuild, enumerateDocFiles } from './build.js'
import { fileTuple, readSnapshot, sha256Hex, sameStatTuple } from './fsutil.js'
import { gitDiffNameStatus, gitHeadTree, resolveTree } from './git.js'
import { DocError } from '../docs/codec.js'
import { computeHotSet, inHotScope } from './hot-set.js'
import { acquireLock, busyLockError, tryAcquireLockSync } from '../lock.js'
import { resolveSession } from '../actor.js'

const TABLE = { version: 'versions', milestone: 'milestones', task: 'tasks' }
const ZERO = () => ({ processed: 0, parsed: 0, statOnly: 0, noop: 0, inserted: 0, updated: 0, deleted: 0, invalid: 0, conflicts: 0, ignored: 0, retries: 0, errors: [] })

function normalizeRepoPath(root, input) {
  let text = String(input == null ? '' : input).replace(/\\/g, '/').trim()
  if (!text) return ''
  if (path.isAbsolute(String(input))) text = path.relative(path.resolve(root), path.resolve(String(input))).replace(/\\/g, '/')
  text = text.replace(/^\.\//, '').replace(/^\/+/, '')
  if (!text.startsWith(`${DOCS_DIR}/`) && !text.startsWith('docs/')) {
    const rel = toDocsRelative(text, root)
    if (rel) text = `${DOCS_DIR}/${rel}`
  }
  return text
}

export class DocIndex {
  constructor({ root, config = {}, dbPath = null, n } = {}) {
    this.root = path.resolve(root)
    this.config = config || {}
    this.n = n
    this.dbPath = defaultIndexDbPath(this.root, dbPath)
    this.db = openIndexDatabase(this.dbPath)
    this._schema = ensureSchema(this.db)
    this.hot = null
  }

  close() { try { this.db.close() } catch { /* ignore */ } }

  _lockPath() { return `${this.dbPath}.lock` }

  _lockOptions() {
    return {
      timeoutMs: 6_000,
      staleMs: 30_000,
      session: resolveSession(process.env),
      holder: 'index',
      command: 'index',
      label: '索引同步锁被其他进程占用，请稍后重试',
    }
  }

  /**
   * T-0596: synchronous callers never wait — a single non-blocking attempt.
   * A busy lock fails fast with a structured CONFLICT instead of freezing the
   * event loop (the spawn-storm root cause). Async callers use `_withLock`.
   */
  _withLockSync(fn) {
    const releaser = tryAcquireLockSync(this._lockPath(), this._lockOptions())
    if (!releaser) {
      throw busyLockError(this._lockPath(), this._lockOptions())
    }
    try { return fn() } finally { try { releaser.releaseSync() } catch { /* ignore */ } }
  }

  /** Async acquisition with exponential backoff + jitter (never blocks the event loop). */
  async _withLock(fn) {
    const release = await acquireLock(this._lockPath(), this._lockOptions())
    try { return await fn() } finally { try { await release() } catch { /* ignore */ } }
  }

  isInitialized() { return isInitialized(this.db) }

  _coldInit(gitTree = gitHeadTree(this.root)) {
    const stats = coldBuild(this.db, { root: this.root, config: this.config, gitTree, n: this.n })
    this.hot = computeHotSet(this.root, this.config, { n: this.n })
    metaSet(this.db, 'last_reconcile_at', nowIso())
    const drained = this._drainDirty()
    return { ...stats, drained }
  }

  _initBody(force = false) {
    if (!force && this.isInitialized()) { this._syncHotSet(); return { initialized: true, alreadyInitialized: true } }
    if (force) { try { this.db.exec('DELETE FROM files') } catch { /* ignore */ } }
    return this._coldInit()
  }

  init({ force = false } = {}) {
    return this._withLockSync(() => this._initBody(force))
  }

  async initAsync({ force = false } = {}) {
    return this._withLock(() => this._initBody(force))
  }

  _rebuildBody() {
    try { this.db.close() } catch { /* ignore */ }
    for (const suffix of ['', '-wal', '-shm']) { try { rmSync(this.dbPath + suffix, { force: true }) } catch { /* ignore */ } }
    this.db = openIndexDatabase(this.dbPath)
    this._schema = ensureSchema(this.db)
    return this._coldInit()
  }

  rebuild() {
    return this._withLockSync(() => this._rebuildBody())
  }

  async rebuildAsync() {
    return this._withLock(() => this._rebuildBody())
  }

  /**
   * Async full refresh used by mutating paths and background watchers: cold
   * init when empty, else git diff + drain + stat reconcile under one lock.
   */
  async refreshAsync() {
    return this._withLock(() => {
      if (!this.isInitialized()) return this._coldInit()
      this._syncGit()
      this._drainDirty()
      return this._reconcile()
    })
  }

  /** Recompute hot set; rebuild DB only when active/N/hot versions changed. */
  _syncHotSet() {
    const hot = computeHotSet(this.root, this.config, { n: this.n })
    const storedHot = metaGet(this.db, 'hot_versions', '')
    const storedN = metaGet(this.db, 'hot_n', '')
    const storedActive = metaGet(this.db, 'hot_active', '')
    const nextHot = hot.hotVersions.join(',')
    if (storedHot !== nextHot || storedN !== String(hot.n) || storedActive !== (hot.active || '')) {
      const built = coldBuild(this.db, { root: this.root, config: this.config, gitTree: metaGet(this.db, 'git_tree', '') || gitHeadTree(this.root), n: this.n })
      this.hot = computeHotSet(this.root, this.config, { n: this.n })
      return { rebuilt: true, built }
    }
    this.hot = hot
    return { rebuilt: false }
  }

  _prepare() {
    if (!this.isInitialized()) return { cold: this._coldInit() }
    return this._syncHotSet()
  }

  enqueue(inputPath, reason = 'event') {
    const repoPath = inputPath === '*' ? '*' : normalizeRepoPath(this.root, inputPath)
    if (repoPath !== '*' && !repoPath.startsWith(`${DOCS_DIR}/`)) return 0
    const info = this.db.prepare(`
      INSERT INTO dirty_paths(path, seq, reason, at) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM dirty_paths), ?, ?)
      ON CONFLICT(path) DO UPDATE SET seq = excluded.seq, reason = excluded.reason, at = excluded.at
    `).run(repoPath, reason, nowIso())
    return Number(info.changes || 0)
  }

  pendingCount() { return Number(this.db.prepare('SELECT count(*) AS n FROM dirty_paths').get().n) }
  _errorCode(p) { return this.db.prepare('SELECT code FROM sync_errors WHERE path = ?').get(p)?.code || null }

  _processPath(repoPath, stats) {
    const location = classifyPath(repoPath, this.config)
    if (!location) { stats.ignored += 1; return { action: 'ignored' } }
    if (this.hot && !inHotScope(location, this.hot.hotSet)) { stats.ignored += 1; return { action: 'cold-skipped' } }
    const abs = absPathFor(this.root, location.path)
    let snap
    try { snap = readSnapshot(abs) } catch (error) {
      stats.errors.push({ path: location.path, code: 'IO_ERROR', message: error.message })
      withTransaction(this.db, () => this.db.prepare('INSERT INTO sync_errors(path,code,message,at) VALUES (?,?,?,?) ON CONFLICT(path) DO UPDATE SET code=excluded.code,message=excluded.message,at=excluded.at').run(location.path, 'IO_ERROR', error.message, nowIso()))
      return { action: 'retry', error }
    }
    if (!snap) {
      const removed = withTransaction(this.db, () => removeFileByPath(this.db, location.path))
      if (removed) stats.deleted += 1
      stats.processed += 1
      return { action: 'delete', removed }
    }
    if (snap.unstable) { stats.retries += 1; this.enqueue(location.path, 'unstable-retry'); return { action: 'retry' } }
    stats.parsed += 1
    const previous = readFileRow(this.db, location.path)
    const errorCode = this._errorCode(location.path)
    if (previous && previous.sha256 === snap.sha256 && !errorCode) {
      const tuple = { mtime_ns: snap.stat.mtimeNs, size: snap.stat.size, ino: snap.stat.ino }
      if (!sameStatTuple(previous, tuple) || Boolean(previous.racy) !== Boolean(snap.racy)) {
        withTransaction(this.db, () => {
          this.db.prepare('UPDATE files SET mtime_ns=?, size=?, ino=?, racy=?, indexed_at=? WHERE path=?')
            .run(String(snap.stat.mtimeNs), Number(snap.stat.size), String(snap.stat.ino), snap.racy ? 1 : 0, nowIso(), location.path)
        })
        stats.statOnly += 1; stats.processed += 1
        return { action: 'stat-only' }
      }
      stats.noop += 1; stats.processed += 1
      return { action: 'noop' }
    }
    let doc
    try { doc = decodeDocument(location.kind, snap.content.toString('utf8'), location) } catch (error) {
      const code = error && error.code ? error.code : 'INVALID'
      const message = error && error.message ? error.message : String(error)
      withTransaction(this.db, () => markDocumentInvalid(this.db, { location, stat: snap.stat, sha256: snap.sha256, racy: snap.racy, error: { code, message } }))
      stats.invalid += 1; stats.processed += 1
      stats.errors.push({ path: location.path, code, message })
      return { action: 'invalid', code, message }
    }
    // Duplicate id in another live hot path -> both excluded, summary removed.
    const others = this.db.prepare('SELECT path FROM files WHERE kind = ? AND entity_id = ? AND path <> ?').all(location.kind, location.id, location.path)
    const liveOthers = []
    for (const other of others) {
      let st = null
      try { st = statSync(absPathFor(this.root, other.path), { bigint: true, throwIfNoEntry: false }) } catch { st = null }
      if (st && st.isFile()) liveOthers.push(other.path)
      else withTransaction(this.db, () => removeFileByPath(this.db, other.path))
    }
    if (liveOthers.length) {
      const message = `id ${location.id} 同时出现在 ${[location.path, ...liveOthers].join(' 与 ')}；两边都不进入摘要，解决其一后自动恢复`
      withTransaction(this.db, () => {
        deleteDoc(this.db, location.kind, location.id)
        recordFileRow(this.db, location, snap.stat, snap.sha256, snap.racy, nowIso(), location.id)
        this.db.prepare('UPDATE files SET invalid = 1 WHERE path = ?').run(location.path)
        for (const p of liveOthers) this.db.prepare('UPDATE files SET invalid = 1 WHERE path = ?').run(p)
        for (const p of [location.path, ...liveOthers]) this.db.prepare('INSERT INTO sync_errors(path,code,message,at) VALUES (?,?,?,?) ON CONFLICT(path) DO UPDATE SET code=excluded.code,message=excluded.message,at=excluded.at').run(p, 'DUPLICATE_ID', message, nowIso())
      })
      stats.conflicts += 1; stats.processed += 1
      return { action: 'conflict', message }
    }
    const existed = Boolean(this.db.prepare(`SELECT 1 AS x FROM ${TABLE[location.kind]} WHERE id = ?`).get(location.id))
    withTransaction(this.db, () => applyEntity(this.db, { location, doc, stat: snap.stat, sha256: snap.sha256, racy: snap.racy }))
    if (existed) stats.updated += 1; else stats.inserted += 1
    stats.processed += 1
    return { action: existed ? 'update' : 'insert' }
  }

  _drainDirty(stats = ZERO(), { max = 100000 } = {}) {
    for (let i = 0; i < max; i++) {
      const row = this.db.prepare('SELECT path, seq FROM dirty_paths ORDER BY seq LIMIT 1').get()
      if (!row) break
      if (row.path === '*') {
        try {
          this._reconcile(stats)
          this.db.prepare('DELETE FROM dirty_paths WHERE path = ? AND seq = ?').run('*', row.seq)
        } catch (error) { stats.errors.push({ path: '*', code: 'RECONCILE_FAILED', message: error.message }); break }
        continue
      }
      let result
      try { result = this._processPath(row.path, stats) } catch (error) { stats.errors.push({ path: row.path, code: 'PROCESS_FAILED', message: error.message }); break }
      if (result.action !== 'retry') this.db.prepare('DELETE FROM dirty_paths WHERE path = ? AND seq = ?').run(row.path, row.seq)
    }
    return stats
  }

  _syncPathsBody(inputs, { reason = 'manual' } = {}) {
    this._prepare()
    for (const input of inputs || []) this.enqueue(input, reason)
    return this._drainDirty()
  }

  syncPaths(inputs, options = {}) {
    return this._withLockSync(() => this._syncPathsBody(inputs, options))
  }

  async syncPathsAsync(inputs, options = {}) {
    return this._withLock(() => this._syncPathsBody(inputs, options))
  }

  _drainBody() {
    if (!this.isInitialized()) return { ...ZERO(), initialized: false }
    this._syncHotSet()
    return this._drainDirty()
  }

  drain() {
    return this._withLockSync(() => this._drainBody())
  }

  async drainAsync() {
    return this._withLock(() => this._drainBody())
  }

  _reconcile(stats = ZERO()) {
    const { files } = enumerateDocFiles(this.root, this.config)
    const candidatePaths = new Map(files.map((entry) => [entry.path, entry]))
    const now = nowIso()
    let scanned = 0
    for (const entry of files) {
      scanned += 1
      if (!inHotScope(entry, this.hot.hotSet)) continue
      const tuple = fileTuple(entry.abs)
      if (!tuple) continue
      const row = readFileRow(this.db, entry.path)
      const errorCode = this._errorCode(entry.path)
      let process = false
      if (!row) process = true
      else if (!sameStatTuple(row, { mtime_ns: tuple.mtime_ns, size: tuple.size, ino: tuple.ino })) process = true
      else if (row.racy) process = true
      else if (row.entity_id === null && !errorCode) process = true
      else if (errorCode === 'DUPLICATE_ID' || errorCode === 'UNSTABLE') process = true
      if (process) this._processPath(entry.path, stats)
      // clean stale error rows for valid files
      const previous = readFileRow(this.db, entry.path)
      if (previous && !previous.invalid) this.db.prepare('DELETE FROM sync_errors WHERE path = ?').run(entry.path)
    }
    let removed = 0
    for (const row of this.db.prepare('SELECT path FROM files').all()) {
      if (candidatePaths.has(row.path) && inHotScope(classifyPath(row.path, this.config), this.hot.hotSet)) continue
      withTransaction(this.db, () => removeFileByPath(this.db, row.path))
      removed += 1
    }
    metaSet(this.db, 'last_reconcile_at', now)
    if (removed) stats.deleted += removed
    return { ...stats, scanned, removed, candidates: files.length }
  }

  _reconcileBody() {
    if (!this.isInitialized()) return { ...this._coldInit() }
    this._syncHotSet()
    return this._reconcile()
  }

  reconcile() {
    return this._withLockSync(() => this._reconcileBody())
  }

  async reconcileAsync() {
    return this._withLock(() => this._reconcileBody())
  }

  _syncGit() {
    const stats = ZERO()
    const headTree = gitHeadTree(this.root)
    const info = { changed: false, gitTree: headTree, changes: 0, fallback: null }
    this._prepare()
    const stored = metaGet(this.db, 'git_tree', '') || null
    if (!headTree) return { ...info, stats }
    if (stored === headTree) return { ...info, stats }
    const oldTree = stored ? resolveTree(this.root, stored) : null
    const changes = oldTree ? gitDiffNameStatus(this.root, oldTree, headTree, 'docs/ptask') : null
    if (changes == null) {
      this._reconcile(stats)
      metaSet(this.db, 'git_tree', headTree)
      info.changed = true; info.fallback = 'old-tree-missing'
      return { ...info, advanced: true, stats }
    }
    info.changed = true; info.changes = changes.length
    for (const change of changes) {
      if (change.status === 'D') this.enqueue(change.path, 'git:D')
      else if (change.status === 'R' || change.status === 'C') {
        if (change.status === 'R' && change.oldPath) this.enqueue(change.oldPath, 'git:R-old')
        this.enqueue(change.path, `git:${change.status}`)
      } else this.enqueue(change.path, `git:${change.status}`)
    }
    const result = this._drainDirty(stats)
    if (gitHeadTree(this.root) === headTree && this.pendingCount() === 0 && result.errors.length === 0) {
      metaSet(this.db, 'git_tree', headTree); metaSet(this.db, 'last_sync_at', nowIso())
    }
    return { ...info, stats: result, advanced: metaGet(this.db, 'git_tree', '') === headTree }
  }

  _syncGitBody() {
    if (!this.isInitialized()) return { ...this._coldInit() }
    return this._syncGit()
  }

  syncGit() {
    return this._withLockSync(() => this._syncGitBody())
  }

  async syncGitAsync() {
    return this._withLock(() => this._syncGitBody())
  }

  _verifyDeepBody() {
    this._prepare()
    const { files } = enumerateDocFiles(this.root, this.config)
    const hotFiles = files.filter((entry) => inHotScope(entry, this.hot.hotSet))
    let issues = 0
    let checked = 0
    for (const entry of hotFiles) {
      checked += 1
      const snap = readSnapshot(entry.abs)
      const row = readFileRow(this.db, entry.path)
      if (!snap || !row || row.sha256 !== snap.sha256) { issues += 1; continue }
      try {
        const doc = decodeDocument(entry.kind, snap.content.toString('utf8'), entry)
        const table = TABLE[entry.kind]
        const summary = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(entry.id)
        if (!summary || summary.title !== (doc.title || doc.name || doc.code) && entry.kind === 'task') issues += 1
      } catch { issues += 1 }
    }
    const rowCount = Number(this.db.prepare('SELECT count(*) AS n FROM files').get().n)
    if (rowCount !== hotFiles.length) issues += 1
    let repaired = 0
    if (issues) { coldBuild(this.db, { root: this.root, config: this.config, gitTree: gitHeadTree(this.root) || '', n: this.n }); repaired = issues }
    metaSet(this.db, 'last_verify_at', nowIso())
    return { checked, repaired, removed: 0, invalid: 0, errors: [], hotFiles: hotFiles.length }
  }

  verifyDeep() {
    return this._withLockSync(() => this._verifyDeepBody())
  }

  async verifyDeepAsync() {
    return this._withLock(() => this._verifyDeepBody())
  }

  startWatcher({ debounceMs = 250, gitPollMs = 0 } = {}) {
    const base = docsDirAbs(this.root)
    let timer = null
    let stopped = false
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (stopped) return
        // Fire-and-forget async refresh: lock waits yield, never freeze the worker.
        void this._withLock(() => { if (this.isInitialized()) { this._syncHotSet(); if (this.pendingCount()) this._drainDirty() } })
          .catch(() => { /* retry later */ })
      }, debounceMs)
      if (timer.unref) timer.unref()
    }
    let fsWatcher = null
    try {
      fsWatcher = watch(base, { recursive: true }, (eventType, filename) => {
        try {
          if (!filename) { this.enqueue('*', 'watch:overflow'); schedule(); return }
          const rel = String(filename).replace(/\\/g, '/')
          if (rel.startsWith('_index/')) return
          this.enqueue(`${DOCS_DIR}/${rel}`, `watch:${eventType}`)
          schedule()
        } catch { /* ignore */ }
      })
      fsWatcher.on('error', () => { try { this.enqueue('*', 'watch:error') } catch { /* ignore */ } ; schedule() })
    } catch { this.enqueue('*', 'watch:unsupported'); schedule() }
    let gitTimer = null
    if (gitPollMs > 0) {
      gitTimer = setInterval(() => {
        if (stopped) return
        void this._withLock(() => {
          if (!this.isInitialized()) return
          this._syncGit()
          if (this.pendingCount()) this._drainDirty()
        }).catch(() => { /* ignore */ })
      }, gitPollMs)
      if (gitTimer.unref) gitTimer.unref()
    }
    return {
      stop: () => { stopped = true; if (timer) clearTimeout(timer); if (gitTimer) clearInterval(gitTimer); try { fsWatcher?.close() } catch { /* ignore */ } },
    }
  }

  status() {
    const db = this.db
    const count = (table) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n)
    const errors = db.prepare('SELECT path, code, message, at FROM sync_errors ORDER BY path LIMIT 100').all().map((row) => ({ ...row }))
    const hotVersions = (metaGet(db, 'hot_versions', '') || '').split(',').filter(Boolean)
    return {
      ok: true, root: this.root, dbPath: this.dbPath, initialized: this.isInitialized(),
      schemaVersion: Number(db.prepare('PRAGMA user_version').get().user_version),
      engineVersion: metaGet(db, 'engine_version', null), expectedEngineVersion: '2', fts: false,
      hot: { n: Number(metaGet(db, 'hot_n', '3')), active: metaGet(db, 'hot_active', '') || null, versions: hotVersions },
      git: { recordedTree: metaGet(db, 'git_tree', '') || null, currentTree: gitHeadTree(this.root) },
      lastColdAt: metaGet(db, 'last_cold_at', null), lastReconcileAt: metaGet(db, 'last_reconcile_at', null),
      lastSyncAt: metaGet(db, 'last_sync_at', null), lastVerifyAt: metaGet(db, 'last_verify_at', null),
      counts: { files: count('files'), versions: count('versions'), milestones: count('milestones'), tasks: count('tasks'), dirty: count('dirty_paths'), errors: count('sync_errors') },
      dirty: db.prepare('SELECT path, reason, at FROM dirty_paths ORDER BY seq LIMIT 100').all().map((row) => ({ ...row })),
      errors,
    }
  }
}

export { readdirSync, removeTreeByPrefix, sha256Hex }
