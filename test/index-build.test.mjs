import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'
import { openIndexDatabase, ensureSchema, isInitialized, INDEX_SCHEMA_VERSION, metaGet } from '../lib/index/db.js'
import { readFileRow } from '../lib/index/apply.js'
import { coldBuild, enumerateDocFiles } from '../lib/index/build.js'
import { readSnapshot } from '../lib/index/fsutil.js'

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-index-build-'))
  const dbPath = path.join(root, 'index.sqlite')
  const write = (location, entity) => {
    const abs = path.join(root, ...location.path.split('/'))
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
    return abs
  }
  const version = normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收口径', status: 'active', order: 0, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const milestone = normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑一', description: '描述', status: 'active', order: 1, deliverable: '交付物', acceptanceCriteria: ['标准一'], createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const defaultMilestone = normalizeMilestoneEntry({ code: 'default', versionCode: null, name: '需求池', description: '', status: 'active', order: 0, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const task = (id, extra = {}) => normalizeTask({
    id, title: `任务 ${id}`, status: 'open', priority: 'P2', milestoneCode: 'M-0001', holder: null, tags: ['alpha', 'beta'],
    dependsOn: [{ id: 'T-0999', type: 'hard', note: '依赖' }], context: { goal: `目标-${id}` },
    createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 0,
    notes: `正文-${id}\n\n## 小节\n无特殊含义`, ...extra,
  })
  const poolTask = normalizeTask({ id: 'T-0100', title: '需求池任务', status: 'open', priority: 'P3', milestoneCode: 'default', tags: ['pool'], createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', notes: '收存想法' })
  const t1 = task('T-0001')
  const t2 = task('T-0002', { status: 'done', title: '已完成任务' })
  write(versionLocation('v0.1.0'), version)
  write(milestoneLocation({ id: 'M-0001', versionId: 'v0.1.0' }), milestone)
  write(milestoneLocation({ id: 'default', versionId: null }), defaultMilestone)
  const t1Abs = write(taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }), t1)
  write(taskLocation({ id: 'T-0002', versionId: 'v0.1.0', milestoneId: 'M-0001' }), t2)
  write(taskLocation({ id: 'T-0100', versionId: null, milestoneId: 'default' }), poolTask)
  mkdirSync(path.join(root, 'docs', 'ptask'), { recursive: true })
  writeFileSync(path.join(root, 'docs', 'ptask', 'config.json'), '{"versioning":{}}', 'utf8')
  writeFileSync(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), '# inbox', 'utf8')
  writeFileSync(path.join(root, 'docs', 'ptask', 'v0.1.0', 'M-0001', 'notes.md'), '# loose note', 'utf8')
  return { root, dbPath, version, milestone, defaultMilestone, tasks: { t1, t2, poolTask }, t1Abs, write }
}

function count(db, table) {
  return Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n)
}

test('cold build (v0.4.1): indexes hot docs once into thin summary tables, ignores loose files, fills metadata', () => {
  const fx = makeFixture()
  let db = null
  try {
    db = openIndexDatabase(fx.dbPath)
    assert.equal(isInitialized(db), false)
    const { files, unknown } = enumerateDocFiles(fx.root, {})
    assert.equal(files.length, 6)
    assert.deepEqual(unknown.map((entry) => entry.path), ['docs/ptask/v0.1.0/M-0001/notes.md'])
    const stats = coldBuild(db, { root: fx.root, config: {}, gitTree: 'tree-abc', n: 3 })
    assert.equal(stats.files, 6)
    assert.equal(stats.parsed, 6)
    assert.equal(stats.invalid, 0)
    assert.equal(stats.skippedCold, 0)
    assert.deepEqual(stats.hotVersions, ['v0.1.0'])
    assert.equal(isInitialized(db), true)
    assert.equal(count(db, 'versions'), 1)
    assert.equal(count(db, 'milestones'), 2)
    assert.equal(count(db, 'tasks'), 3)
    assert.equal(count(db, 'files'), 6)
    assert.equal(count(db, 'dirty_paths'), 0)
    assert.equal(count(db, 'sync_errors'), 0)
    assert.equal(metaGet(db, 'git_tree'), 'tree-abc')
    assert.equal(metaGet(db, 'hot_versions'), 'v0.1.0')
    assert.equal(metaGet(db, 'hot_n'), '3')
    // Summary rows hold progress fields only; details remain in the Markdown file.
    const t1 = db.prepare('SELECT * FROM tasks WHERE id = ?').get('T-0001')
    assert.equal(t1.title, '任务 T-0001')
    assert.equal(t1.status, 'open')
    assert.equal(t1.priority, 'P2')
    assert.equal(t1.milestone_id, 'M-0001')
    assert.equal(t1.archived, 0)
    assert.equal(t1.done_at, null)
    assert.equal('data_json' in t1, false)
    const pool = db.prepare('SELECT * FROM tasks WHERE id = ?').get('T-0100')
    assert.equal(pool.milestone_id, 'default')
    const defaultMs = db.prepare('SELECT * FROM milestones WHERE id = ?').get('default')
    assert.equal(defaultMs.version_id, null)
    assert.equal(db.prepare('SELECT version_id FROM milestones WHERE id = ?').get('M-0001').version_id, 'v0.1.0')
    const file = readFileRow(db, 'docs/ptask/v0.1.0/M-0001/T-0001.md')
    assert.equal(file.kind, 'task')
    assert.equal(file.entity_id, 'T-0001')
    assert.equal(file.invalid, 0)
    assert.equal(file.mtime_ns, String(readSnapshot(fx.t1Abs).stat.mtimeNs))
    assert.equal(file.sha256.length, 64)
    // No relation tables, stats tables or FTS shadow tables exist in the new schema.
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
    assert.deepEqual(names.sort(), ['dirty_paths', 'files', 'meta', 'milestones', 'sync_errors', 'tasks', 'versions'])
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, INDEX_SCHEMA_VERSION)
    db.close()
  } finally {
    try { db?.close() } catch { /* ignore */ }
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('cold build isolates invalid files and duplicate ids without disturbing valid summary rows', () => {
  const fx = makeFixture()
  let db = null
  try {
    writeFileSync(path.join(fx.root, 'docs', 'ptask', 'v0.1.0', 'M-0001', 'T-0002.md'), '---\nkind: task\n---\nbroken', 'utf8')
    const dupLoc = taskLocation({ id: 'T-0001', versionId: null, milestoneId: 'default' })
    const dupAbs = path.join(fx.root, ...dupLoc.path.split('/'))
    writeFileSync(dupAbs, encodeDocument('task', fx.tasks.t1), 'utf8')
    db = openIndexDatabase(fx.dbPath)
    const stats = coldBuild(db, { root: fx.root, config: {}, n: 3 })
    assert.equal(stats.invalid, 1, 'malformed T-0002 file counted as invalid')
    assert.ok(stats.duplicates >= 1, 'duplicate T-0001 detected')
    assert.equal(count(db, 'tasks'), 1, 'only the unrelated pool task keeps a summary row; invalid and duplicated ids are excluded')
    const bad = db.prepare('SELECT * FROM sync_errors WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md')
    assert.ok(bad && bad.code === 'INVALID')
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks WHERE id = ?').get('T-0002').n, 0, 'invalid document has no summary row')
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks WHERE id = ?').get('T-0001').n, 0, 'duplicate id is excluded from the summary')
    const dupErrors = db.prepare("SELECT path FROM sync_errors WHERE code = 'DUPLICATE_ID' ORDER BY path").all()
    assert.deepEqual(dupErrors.map((row) => row.path), ['docs/ptask/_pool/default/T-0001.md', 'docs/ptask/v0.1.0/M-0001/T-0001.md'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks WHERE id = ?').get('T-0100').n, 1, 'unrelated pool task stays intact')
    assert.equal(db.prepare('SELECT count(*) AS n FROM milestones').get().n, 2)
    db.close()
  } finally {
    try { db?.close() } catch { /* ignore */ }
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('schema mismatch discards the old cache shape and rebuilds empty thin tables (cache is disposable)', () => {
  const fx = makeFixture()
  let db = null
  try {
    db = openIndexDatabase(fx.dbPath)
    // Simulate a v0.4.0 (schema v1) file: old tables with JSON/FTS/relation remnants.
    db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, data_json TEXT NOT NULL, invalid INTEGER NOT NULL DEFAULT 0)')
    db.exec('CREATE TABLE task_tags (task_id TEXT, tag TEXT)')
    db.exec('CREATE TABLE tasks_fts (title, notes)')
    db.exec("INSERT INTO tasks(id, data_json) VALUES ('T-OLD', '{}')")
    db.exec('PRAGMA user_version = 1')
    const result = ensureSchema(db)
    assert.equal(result.rebuilt, true)
    assert.equal(result.fts, false)
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
    assert.deepEqual(names.sort(), ['dirty_paths', 'files', 'meta', 'milestones', 'sync_errors', 'tasks', 'versions'])
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, INDEX_SCHEMA_VERSION)
    assert.equal(isInitialized(db), false)
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n, 0, 'old rows are dropped, not migrated')
    const stats = coldBuild(db, { root: fx.root, config: {}, n: 3 })
    assert.equal(stats.parsed, 6)
    assert.equal(count(db, 'tasks'), 3, 'Markdown is the source and rebuilds the new cache')
    db.close()
  } finally {
    try { db?.close() } catch { /* ignore */ }
    rmSync(fx.root, { recursive: true, force: true })
  }
})
