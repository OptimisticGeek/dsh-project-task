import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { testEnv } from '../test-support/home.mjs'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { normalizeConfig } from '../lib/config.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'
import { DocIndex } from '../lib/index/sync.js'
import { ensureProject } from '../lib/database.js'
import { API_CHANNEL, registerConnectionRoutes } from '../lib/http.js'
import { readHotVersionCount } from '../lib/index/hot-set.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false }, history: { enabled: true } })

function writeDoc(root, location, entity) {
  const abs = path.join(root, ...location.path.split('/'))
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
  return abs
}

function ageFiles(paths, msAgo) {
  const at = new Date(Date.now() - msAgo)
  for (const abs of paths) utimesSync(abs, at, at)
}

function setMtime(abs, date) { utimesSync(abs, date, date) }

/** Five versions (v0.4.0 active, v0.3.5 > v0.3.0 > v0.2.0 > v0.1.0 by activity) + demand pool. */
function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-hot-index-'))
  const specs = [
    { code: 'v0.1.0', name: '最早版本', status: 'released', order: 1, ageMs: 4 * 3600_000 },
    { code: 'v0.2.0', name: '第二版本', status: 'released', order: 2, ageMs: 3 * 3600_000 },
    { code: 'v0.3.0', name: '第三版本', status: 'released', order: 3, ageMs: 2 * 3600_000 },
    { code: 'v0.3.5', name: '最近发布', status: 'released', order: 4, ageMs: 1 * 3600_000 },
    { code: 'v0.4.0', name: '当前版本', status: 'active', order: 5, ageMs: 0 },
  ]
  const files = {}
  specs.forEach((spec, index) => {
    const stamp = new Date(Date.now() - spec.ageMs).toISOString()
    const version = normalizeVersionEntry({ code: spec.code, name: spec.name, description: '目标与验收口径', status: spec.status, order: spec.order, createdAt: stamp, updatedAt: stamp, revision: 1, ...(spec.status === 'active' ? { activatedAt: stamp } : {}) })
    const milestone = normalizeMilestoneEntry({ code: `M-000${index + 1}`, versionCode: spec.code, name: `${spec.name}里程碑`, description: '里程碑详细说明', status: 'active', order: 1, deliverable: '交付物说明', acceptanceCriteria: ['验收标准一'], createdAt: stamp, updatedAt: stamp, revision: 1 })
    const task = normalizeTask({ id: `T-000${index + 1}`, title: `${spec.name}任务`, status: 'open', priority: 'P2', milestoneCode: milestone.code, createdAt: stamp, updatedAt: stamp, notes: '任务正文只保存在 Markdown 文件里', evidence: '完成证据也在文件里', context: { progress: '进展正文' } })
    const abs = [
      writeDoc(root, versionLocation(spec.code), version),
      writeDoc(root, milestoneLocation({ id: milestone.code, versionId: spec.code }), milestone),
      writeDoc(root, taskLocation({ id: task.id, versionId: spec.code, milestoneId: milestone.code }), task),
    ]
    ageFiles(abs, spec.ageMs + 60_000)
    files[spec.code] = { abs, taskAbs: abs[2], milestoneAbs: abs[1] }
  })
  const poolStamp = new Date(Date.now() - 10 * 3600_000).toISOString()
  const poolMilestone = normalizeMilestoneEntry({ code: 'default', name: '需求池', description: '池说明', status: 'active', order: 0, deliverable: '需求', createdAt: poolStamp, updatedAt: poolStamp, revision: 1 })
  const poolTask = normalizeTask({ id: 'T-9001', title: '池任务', status: 'open', priority: 'P3', milestoneCode: 'default', createdAt: poolStamp, updatedAt: poolStamp, notes: '池任务正文' })
  const poolFiles = [
    writeDoc(root, milestoneLocation({ id: 'default', versionId: null }), poolMilestone),
    writeDoc(root, taskLocation({ id: poolTask.id, versionId: null, milestoneId: 'default' }), poolTask),
  ]
  ageFiles(poolFiles, 10 * 3600_000 + 60_000)
  return { root, files }
}

function openIndex(root, n) {
  return new DocIndex({ root, config: CONFIG, ...(n === undefined ? {} : { n }) })
}

function withIndex(root, n, fn) {
  const idx = openIndex(root, n)
  try { return fn(idx) } finally { idx.close() }
}

function tableNames(idx) {
  return idx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name)
}

function columns(idx, table) {
  return idx.db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)
}

function sqliteFilesUnder(dir) {
  return readdirSync(dir).filter((name) => name.endsWith('.sqlite') || name.endsWith('.sqlite-wal') || name.endsWith('.sqlite-shm') || name.endsWith('.db'))
}

test('hot index schema: seven thin tables only, no JSON/long-text/FTS/relation/stats tables', () => {
  const { root } = makeProject()
  const idx = openIndex(root, 3)
  try {
    idx.init()
    assert.deepEqual(tableNames(idx), ['dirty_paths', 'files', 'meta', 'milestones', 'sync_errors', 'tasks', 'versions'])
    assert.deepEqual(columns(idx, 'files'), ['path', 'kind', 'entity_id', 'mtime_ns', 'size', 'ino', 'sha256', 'racy', 'invalid', 'indexed_at'])
    assert.deepEqual(columns(idx, 'versions'), ['id', 'name', 'status', 'order_no', 'activated_at', 'created_at', 'released_at'])
    assert.deepEqual(columns(idx, 'milestones'), ['id', 'version_id', 'name', 'status', 'order_no'])
    assert.deepEqual(columns(idx, 'tasks'), ['id', 'milestone_id', 'title', 'status', 'priority', 'holder', 'archived', 'parent_id', 'created_at', 'updated_at', 'claimed_at', 'done_at'])
    assert.deepEqual(columns(idx, 'meta'), ['key', 'value'])
    assert.deepEqual(columns(idx, 'dirty_paths'), ['path', 'seq', 'reason', 'at'])
    assert.deepEqual(columns(idx, 'sync_errors'), ['path', 'code', 'message', 'at'])
    // No table stores documents, long text or derived stats.
    const allColumns = tableNames(idx).flatMap((table) => columns(idx, table))
    for (const forbidden of ['data_json', 'description', 'notes', 'evidence', 'detail', 'tags', 'depends_on', 'context', 'acceptance_criteria', 'leaf_total', 'done_count']) {
      assert.equal(allColumns.includes(forbidden), false, `no ${forbidden} column in any table`)
    }
    const indexes = idx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name)
    assert.deepEqual(indexes, ['files_doc', 'milestones_version', 'tasks_board', 'tasks_milestone', 'tasks_parent'])
    assert.equal(idx.status().fts, false)
    assert.equal(idx.status().schemaVersion, 2)
    // One working-tree-local SQLite file in docs/ptask/_index.
    const indexDir = path.join(root, 'docs', 'ptask', '_index')
    assert.equal(idx.dbPath, path.join(indexDir, 'hot.sqlite'))
    assert.deepEqual(sqliteFilesUnder(indexDir).filter((name) => !name.endsWith('-wal') && !name.endsWith('-shm')), ['hot.sqlite'])
  } finally {
    idx.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('1+N+1 hot scope: only active + N most recent other versions + pool get rows; cold versions stay files', () => {
  const { root, files } = makeProject()
  const idx = openIndex(root, 3)
  try {
    idx.init()
    let status = idx.status()
    assert.deepEqual(status.hot.versions, ['v0.4.0', 'v0.3.5', 'v0.3.0', 'v0.2.0'], 'active first, then the 3 most recently active other versions')
    assert.equal(status.hot.n, 3)
    assert.equal(status.hot.active, 'v0.4.0')
    assert.deepEqual(status.counts, { files: 14, versions: 4, milestones: 5, tasks: 5, dirty: 0, errors: 0 })
    const taskIds = idx.db.prepare('SELECT id FROM tasks ORDER BY id').all().map((row) => row.id)
    assert.deepEqual(taskIds, ['T-0002', 'T-0003', 'T-0004', 'T-0005', 'T-9001'], 'pool task is hot; the oldest version (T-0001) has no row')
    const paths = idx.db.prepare('SELECT path FROM files ORDER BY path').all().map((row) => row.path)
    assert.equal(paths.some((p) => p.includes('/v0.1.0/')), false, 'cold version has no files rows')
    assert.equal(paths.some((p) => p.startsWith('docs/ptask/_pool/default/')), true, 'demand pool is always indexed')
    // Summary rows carry only progress fields; detail reads the Markdown file by path.
    const row = idx.db.prepare('SELECT * FROM tasks WHERE id = ?').get('T-0005')
    assert.equal(row.title, '当前版本任务')
    assert.equal(row.status, 'open')
    assert.equal(row.milestone_id, 'M-0005')
    const pathRow = idx.db.prepare("SELECT path FROM files WHERE kind = 'task' AND entity_id = ?").get('T-0005')
    assert.equal(pathRow.path, 'docs/ptask/v0.4.0/M-0005/T-0005.md')
    const detail = readFileSync(path.join(root, ...pathRow.path.split('/')), 'utf8')
    assert.match(detail, /任务正文只保存在 Markdown 文件里/)
    assert.match(detail, /完成证据也在文件里/)

    // Editing a cold version without making it recent must not write any row.
    const coldTask = files['v0.1.0'].taskAbs
    const stale = new Date(Date.now() - 4 * 3600_000)
    writeFileSync(coldTask, readFileSync(coldTask, 'utf8').replace('最早版本任务', '最早版本任务（冷版本已手改）'), 'utf8')
    setMtime(coldTask, stale)
    idx.reconcile()
    status = idx.status()
    assert.deepEqual(status.hot.versions, ['v0.4.0', 'v0.3.5', 'v0.3.0', 'v0.2.0'])
    assert.deepEqual(status.counts, { files: 14, versions: 4, milestones: 5, tasks: 5, dirty: 0, errors: 0 })
    assert.equal(idx.db.prepare('SELECT count(*) AS n FROM files WHERE path LIKE ?').get('docs/ptask/v0.1.0/%').n, 0)
    assert.match(readFileSync(coldTask, 'utf8'), /冷版本已手改/, 'cold Markdown is the source and still editable')
  } finally {
    idx.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('N changes rebuild the single hot DB; activity promotes a cold version and evicts the least recent one', () => {
  const { root, files } = makeProject()
  try {
    withIndex(root, 0, (idx) => {
      idx.init()
      assert.deepEqual(idx.status().hot.versions, ['v0.4.0'], 'N=0 keeps only active (+ pool)')
      assert.deepEqual(idx.db.prepare('SELECT id FROM tasks ORDER BY id').all().map((row) => row.id), ['T-0005', 'T-9001'])
      assert.equal(idx.status().counts.files, 5, 'active version (3 files) + pool (2 files)')
    })

    withIndex(root, 2, (idx) => {
      idx.init()
      assert.deepEqual(idx.status().hot.versions, ['v0.4.0', 'v0.3.5', 'v0.3.0'])
      assert.deepEqual(idx.db.prepare('SELECT id FROM tasks ORDER BY id').all().map((row) => row.id), ['T-0003', 'T-0004', 'T-0005', 'T-9001'])
      assert.equal(idx.db.prepare('SELECT count(*) AS n FROM tasks WHERE id = ?').get('T-0002').n, 0, 'v0.2.0 was evicted by the smaller N')
    })

    // A cold version becomes recent (new local activity) -> promoted on next maintenance.
    writeFileSync(files['v0.1.0'].taskAbs, readFileSync(files['v0.1.0'].taskAbs, 'utf8').replace('最早版本任务', '最早版本任务（冷版本手改）'), 'utf8')
    setMtime(files['v0.1.0'].taskAbs, new Date())
    withIndex(root, 2, (idx) => {
      idx.init()
      assert.deepEqual(idx.status().hot.versions, ['v0.4.0', 'v0.1.0', 'v0.3.5'], 'v0.1.0 promoted; v0.3.0 (least recent) evicted')
      const ids = idx.db.prepare('SELECT id FROM tasks ORDER BY id').all().map((row) => row.id)
      assert.deepEqual(ids, ['T-0001', 'T-0004', 'T-0005', 'T-9001'])
      assert.equal(idx.db.prepare('SELECT title FROM tasks WHERE id = ?').get('T-0001').title, '最早版本任务（冷版本手改）', 'promotion cold-builds the current Markdown, including edits made while cold')
      assert.equal(idx.db.prepare('SELECT count(*) AS n FROM files WHERE path LIKE ?').get('docs/ptask/v0.3.0/%').n, 0)
      // Still exactly one SQLite file, no per-version databases, and all Markdown kept.
      const indexDir = path.join(root, 'docs', 'ptask', '_index')
      assert.deepEqual(sqliteFilesUnder(indexDir).filter((name) => !name.endsWith('-wal') && !name.endsWith('-shm')), ['hot.sqlite'])
      assert.equal(existsSync(files['v0.3.0'].taskAbs), true)
      assert.equal(existsSync(files['v0.2.0'].taskAbs), true)
    })
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('plugin settings API: N defaults to 3, validates 0..20, saves globally and rebuilds the hot index immediately', async () => {
  const { root } = makeProject()
  const settingsFile = path.join(testEnv().USERPROFILE, '.config', 'ptask', 'hot-versions.json')
  const previousEnv = process.env.PTASK_HOT_VERSIONS
  delete process.env.PTASK_HOT_VERSIONS
  try {
    rmSync(settingsFile, { force: true })
    const record = ensureProject(root, CONFIG)
    const id = record.id
    let idx = openIndex(root)
    idx.init()
    assert.deepEqual(idx.status().hot.versions, ['v0.4.0', 'v0.3.5', 'v0.3.0', 'v0.2.0'], 'default setting N=3')
    idx.close()

    const routes = new Map()
    const ctx = { get: () => undefined, connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => {} } } } }
    registerConnectionRoutes(ctx, () => CONFIG, '/dsh-project-task')
    const request = (suffix, init) => routes.get(`${API_CHANNEL}/dsh-project-task${suffix.split('?')[0]}`).fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task${suffix}`, init))
    const get = async () => (await request(`/settings/hot-versions?projectId=${id}`, { method: 'GET' })).json()
    const post = async (body) => (await request('/settings/hot-versions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()

    let view = await get()
    assert.equal(view.ok, true)
    assert.equal(view.hotVersions, 3)
    assert.equal(view.defaultHotVersions, 3)
    assert.equal(view.maxHotVersions, 20)
    assert.deepEqual(view.hot, ['v0.4.0', 'v0.3.5', 'v0.3.0', 'v0.2.0'])
    assert.equal(existsSync(settingsFile), false, 'viewing does not create the settings file')

    const saved = await post({ projectId: id, hotVersions: 0 })
    assert.equal(saved.ok, true)
    assert.equal(saved.saved, true)
    assert.equal(saved.hotVersions, 0)
    assert.deepEqual(saved.hot, ['v0.4.0'])
    assert.ok(Array.isArray(saved.affected) && saved.affected.some((item) => item.projectId === id && Array.isArray(item.hot) && item.hot.length === 1 && item.hot[0] === 'v0.4.0'))
    assert.equal(existsSync(settingsFile), true)
    const stored = JSON.parse(readFileSync(settingsFile, 'utf8'))
    assert.equal(stored.hotVersions, 0)
    assert.ok(stored.updatedAt)
    assert.equal(readHotVersionCount(), 0)
    idx = openIndex(root)
    assert.equal(idx.isInitialized(), true)
    assert.deepEqual(idx.status().hot.versions, ['v0.4.0'], 'save rebuilt the existing hot DB for N=0')
    assert.deepEqual(idx.db.prepare('SELECT id FROM tasks ORDER BY id').all().map((row) => row.id), ['T-0005', 'T-9001'])
    idx.close()

    for (const bad of [-1, 21, 2.5, 'abc', '', null]) {
      const rejected = await post({ projectId: id, hotVersions: bad })
      assert.equal(rejected.ok, false, `rejects ${String(bad)}`)
      assert.equal(rejected.code, 'INVALID')
      assert.match(rejected.message, /0–20/)
    }
    assert.equal(JSON.parse(readFileSync(settingsFile, 'utf8')).hotVersions, 0, 'invalid values never overwrite the saved setting')

    setMtime(filesTask(root), new Date())
    const savedOne = await post({ projectId: id, hotVersions: 1 })
    assert.equal(savedOne.hotVersions, 1)
    assert.deepEqual(savedOne.hot, ['v0.4.0', 'v0.1.0'], 'most recently active other version joins active')
    idx = openIndex(root)
    assert.deepEqual(idx.status().hot.versions, ['v0.4.0', 'v0.1.0'])
    assert.deepEqual(idx.db.prepare('SELECT id FROM tasks ORDER BY id').all().map((row) => row.id), ['T-0001', 'T-0005', 'T-9001'])
    idx.close()
    const after = await get()
    assert.equal(after.hotVersions, 1)
    assert.deepEqual(after.hot, ['v0.4.0', 'v0.1.0'])
  } finally {
    rmSync(settingsFile, { force: true })
    if (previousEnv === undefined) delete process.env.PTASK_HOT_VERSIONS
    else process.env.PTASK_HOT_VERSIONS = previousEnv
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

function filesTask(root) {
  return path.join(root, 'docs', 'ptask', 'v0.1.0', 'M-0001', 'T-0001.md')
}
