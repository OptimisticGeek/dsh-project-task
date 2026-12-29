import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'
import { openIndexDatabase, ensureSchema, isInitialized, INDEX_SCHEMA_VERSION, withTransaction, ftsAvailable } from '../lib/index/db.js'
import { applyEntity, deleteDoc, removeFileByPath, removeTreeByPrefix, readFileRow } from '../lib/index/apply.js'
import { coldBuild, enumerateDocFiles } from '../lib/index/build.js'
import { readSnapshot } from '../lib/index/fsutil.js'

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-index-build-'))
  const dbPath = path.join(root, 'index.sqlite')
  const write = (location, entity) => {
    const abs = path.join(root, ...location.path.split('/'))
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
  }
  const version = normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收口径', status: 'active', order: 0, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const milestone = normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑一', description: '描述', status: 'active', order: 1, deliverable: '交付物', acceptanceCriteria: ['标准一'], createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const defaultMilestone = normalizeMilestoneEntry({ code: 'default', versionCode: null, name: '需求池', description: '', status: 'active', order: 0, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const task = (id, extra = {}) => normalizeTask({
    id, title: `任务 ${id}`, status: 'open', priority: 'P2', priorityRank: 2, milestoneCode: 'M-0001', holder: null, tags: ['alpha', 'beta'],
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
  write(taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }), t1)
  write(taskLocation({ id: 'T-0002', versionId: 'v0.1.0', milestoneId: 'M-0001' }), t2)
  write(taskLocation({ id: 'T-0100', versionId: null, milestoneId: 'default' }), poolTask)
  mkdirSync(path.join(root, 'docs', 'ptask'), { recursive: true })
  writeFileSync(path.join(root, 'docs', 'ptask', 'config.json'), '{"versioning":{}}', 'utf8')
  writeFileSync(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), '# inbox', 'utf8')
  writeFileSync(path.join(root, 'docs', 'ptask', 'v0.1.0', 'M-0001', 'notes.md'), '# loose note', 'utf8')
  return { root, dbPath, version, milestone, defaultMilestone, tasks: { t1, t2, poolTask }, write }
}

function count(db, table) {
  return Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n)
}

test('cold build: indexes all whitelisted docs once, ignores non-docs, records unknown md, fills FTS and metadata', () => {
  const fx = makeFixture()
  let db = null
  try {
    db = openIndexDatabase(fx.dbPath)
    assert.equal(isInitialized(db), false)
    const { files, unknown } = enumerateDocFiles(fx.root, {})
    assert.equal(files.length, 6)
    assert.deepEqual(unknown.map((entry) => entry.path), ['docs/ptask/v0.1.0/M-0001/notes.md'])
    const stats = coldBuild(db, { root: fx.root, config: {}, gitTree: 'tree-abc' })
    assert.equal(stats.files, 6)
    assert.equal(stats.parsed, 6)
    assert.equal(stats.invalid, 0)
    assert.equal(stats.unknown, 1)
    assert.equal(isInitialized(db), true)
    assert.equal(count(db, 'versions'), 1)
    assert.equal(count(db, 'milestones'), 2)
    assert.equal(count(db, 'tasks'), 3)
    assert.equal(count(db, 'files'), 6)
    const t1 = db.prepare('SELECT * FROM tasks WHERE id = ?').get('T-0001')
    assert.equal(t1.milestone_id, 'M-0001')
    assert.equal(t1.version_id, 'v0.1.0')
    assert.equal(t1.invalid, 0)
    assert.equal(JSON.parse(t1.data_json).notes, fx.tasks.t1.notes)
    const pool = db.prepare('SELECT * FROM tasks WHERE id = ?').get('T-0100')
    assert.equal(pool.milestone_id, 'default')
    assert.equal(pool.version_id, null)
    const defaultMs = db.prepare('SELECT * FROM milestones WHERE id = ?').get('default')
    assert.equal(defaultMs.version_id, null)
    const file = readFileRow(db, 'docs/ptask/v0.1.0/M-0001/T-0001.md')
    assert.equal(file.kind, 'task')
    assert.equal(file.doc_id, 'T-0001')
    assert.equal(file.mtime_ns, String(readSnapshot(path.join(fx.root, 'docs', 'ptask', 'v0.1.0', 'M-0001', 'T-0001.md')).stat.mtimeNs))
    assert.equal(count(db, 'task_tags'), 5)
    assert.equal(count(db, 'task_deps'), 2)
    const err = db.prepare('SELECT * FROM sync_errors WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/notes.md')
    assert.equal(err.code, 'UNKNOWN_DOC')
    if (ftsAvailable(db)) {
      const hits = db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('0001')
      assert.equal(hits.length, 1, 'FTS finds the indexed task')
      assert.equal(db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('已完成任务').length, 1, 'FTS indexes the title')
    }
    db.close()
  } finally {
    try { db?.close() } catch { /* ignore */ }
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('cold build isolates invalid files and duplicate ids (invalid rows excluded, errors listed, other rows intact)', () => {
  const fx = makeFixture()
  let db = null
  try {
    writeFileSync(path.join(fx.root, 'docs', 'ptask', 'v0.1.0', 'M-0001', 'T-0002.md'), '---\nkind: task\n---\nbroken', 'utf8')
    const dupLoc = taskLocation({ id: 'T-0001', versionId: null, milestoneId: 'default' })
    const dupAbs = path.join(fx.root, ...dupLoc.path.split('/'))
    writeFileSync(dupAbs, encodeDocument('task', fx.tasks.t1), 'utf8')
    db = openIndexDatabase(fx.dbPath)
    const stats = coldBuild(db, { root: fx.root, config: {} })
    assert.equal(stats.invalid, 1)
    assert.ok(stats.duplicates >= 1)
    assert.equal(count(db, 'tasks'), 2, 'T-0001 and T-0100 rows exist; T-0002 invalid file has no row')
    const bad = db.prepare('SELECT * FROM sync_errors WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md')
    assert.ok(bad && bad.code === 'INVALID')
    const t1 = db.prepare('SELECT invalid FROM tasks WHERE id = ?').get('T-0001')
    assert.equal(t1.invalid, 1, 'duplicate id excludes the entity')
    const dupErrors = db.prepare("SELECT path FROM sync_errors WHERE code = 'DUPLICATE_ID'").all()
    assert.equal(dupErrors.length, 2)
    assert.equal(count(db, 'task_tags'), 1, 'relations of the conflicted task are dropped; pool task keeps its own')
    if (ftsAvailable(db)) assert.equal(db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('0001').length, 0)
    db.close()
  } finally {
    try { db?.close() } catch { /* ignore */ }
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('single-file apply touches only that entity row; stat-only does not rewrite entity; delete removes relations/FTS', () => {
  const fx = makeFixture()
  let db = null
  try {
    db = openIndexDatabase(fx.dbPath)
    coldBuild(db, { root: fx.root, config: {} })
    const before = {
      versions: db.prepare('SELECT data_json FROM versions WHERE id = ?').get('v0.1.0').data_json,
      milestones: db.prepare('SELECT data_json FROM milestones WHERE id = ?').get('M-0001').data_json,
      t2: db.prepare('SELECT rowid, data_json FROM tasks WHERE id = ?').get('T-0002'),
    }
    const abs = path.join(fx.root, 'docs', 'ptask', 'v0.1.0', 'M-0001', 'T-0001.md')
    const updated = { ...fx.tasks.t1, title: '任务 T-0001（已更新）', status: 'doing', revision: 3, notes: '新正文\n\n## 新小节\n内容' }
    writeFileSync(abs, encodeDocument('task', updated), 'utf8')
    const snap = readSnapshot(abs)
    const loc = taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' })
    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n)
    withTransaction(db, () => applyEntity(db, { location: loc, doc: updated, stat: snap.stat, sha256: snap.sha256, racy: false }))
    const changes = Number(db.prepare('SELECT total_changes() AS n').get().n) - changesBefore
    // deleteDoc (fts+tags+deps+task = up to 5) + insert task + tags + deps + fts + files upsert + error delete ≈ small constant
    assert.ok(changes > 0 && changes < 25, `single-file apply wrote ${changes} row changes, expected only the touched entry`)
    assert.equal(db.prepare('SELECT title, status FROM tasks WHERE id = ?').get('T-0001').title, '任务 T-0001（已更新）')
    assert.equal(db.prepare('SELECT data_json FROM versions WHERE id = ?').get('v0.1.0').data_json, before.versions)
    assert.equal(db.prepare('SELECT data_json FROM milestones WHERE id = ?').get('M-0001').data_json, before.milestones)
    const t2After = db.prepare('SELECT rowid, data_json FROM tasks WHERE id = ?').get('T-0002')
    assert.equal(t2After.rowid, before.t2.rowid, 'other task row untouched (same rowid)')
    assert.equal(t2After.data_json, before.t2.data_json, 'other task data untouched')
    if (ftsAvailable(db)) {
      assert.equal(db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('"已更新"').length, 1)
      assert.equal(db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('"正文"').length, 1, 'old notes text was removed from FTS (only T-0002 still has it)')
    }

    // stat-only refresh must not write any entity row
    const entityBefore = db.prepare('SELECT rowid, title, data_json FROM tasks WHERE id = ?').get('T-0001')
    const changesBefore2 = Number(db.prepare('SELECT total_changes() AS n').get().n)
    withTransaction(db, () => db.prepare('UPDATE files SET mtime_ns = ?, size = ?, ino = ?, indexed_at = ? WHERE path = ?').run('1', 1, '1', '2026-12-29T09:00:00.000Z', loc.path))
    assert.ok(Number(db.prepare('SELECT total_changes() AS n').get().n) - changesBefore2 <= 1)
    const t1After = db.prepare('SELECT rowid, title, data_json FROM tasks WHERE id = ?').get('T-0001')
    assert.equal(t1After.rowid, entityBefore.rowid)
    assert.equal(t1After.title, entityBefore.title)
    assert.equal(t1After.data_json, entityBefore.data_json)

    // delete one task file: only its rows disappear
    withTransaction(db, () => removeFileByPath(db, loc.path))
    assert.equal(count(db, 'tasks'), 2)
    assert.equal(db.prepare('SELECT id FROM tasks WHERE id = ?').get('T-0001'), undefined)
    assert.equal(db.prepare('SELECT task_id FROM task_tags WHERE task_id = ?').get('T-0001'), undefined)
    assert.equal(db.prepare('SELECT task_id FROM task_deps WHERE task_id = ?').get('T-0001'), undefined)
    assert.equal(db.prepare('SELECT rowid FROM tasks WHERE id = ?').get('T-0002').rowid, before.t2.rowid)
    assert.equal(readFileRow(db, loc.path), null)

    // deleting the milestone directory prefix cascades through its files
    withTransaction(db, () => removeTreeByPrefix(db, 'docs/ptask/v0.1.0/M-0001'))
    assert.equal(db.prepare('SELECT id FROM tasks WHERE id = ?').get('T-0002'), undefined)
    assert.equal(readFileRow(db, 'docs/ptask/v0.1.0/M-0001/info.md'), null)
    assert.ok(count(db, 'versions') === 1, 'version info.md outside the prefix stays')
    db.close()
  } finally {
    try { db?.close() } catch { /* ignore */ }
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('schema version mismatch rebuilds an empty schema (disposable cache); deleteDoc cleans one entity', () => {
  const fx = makeFixture()
  let db = null
  try {
    db = openIndexDatabase(fx.dbPath)
    ensureSchema(db)
    db.exec('PRAGMA user_version = 999')
    const res = ensureSchema(db)
    assert.equal(res.rebuilt, true)
    assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), INDEX_SCHEMA_VERSION)
    assert.equal(isInitialized(db), false, 'rebuilt schema must be cold-built before use')
    coldBuild(db, { root: fx.root, config: {} })
    const version = db.prepare('SELECT data_json FROM versions WHERE id = ?').get('v0.1.0')
    withTransaction(db, () => deleteDoc(db, 'version', 'v0.1.0'))
    assert.equal(db.prepare('SELECT data_json FROM versions WHERE id = ?').get('v0.1.0'), undefined)
    assert.ok(version)
    // A rebuild after deleting the database file gives the same entity content again.
    db.close()
    rmSync(fx.dbPath, { force: true })
    db = openIndexDatabase(fx.dbPath)
    coldBuild(db, { root: fx.root, config: {} })
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n, 3)
    db.close()
  } finally {
    try { db?.close() } catch { /* ignore */ }
    rmSync(fx.root, { recursive: true, force: true })
  }
})
