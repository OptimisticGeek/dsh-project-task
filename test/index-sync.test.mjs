import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'
import { DocIndex } from '../lib/index/sync.js'
import { gitHeadTree } from '../lib/index/git.js'

const OLD = new Date(Date.now() - 120_000)

function ageTree(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) ageTree(abs)
    else if (entry.isFile()) utimesSync(abs, OLD, OLD)
  }
}

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-index-sync-'))
  const docs = path.join(root, 'docs', 'ptask')
  const dbPath = path.join(root, 'index.sqlite')
  const write = (location, entity) => {
    const abs = path.join(root, ...location.path.split('/'))
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
    return abs
  }
  const stamp = '2026-12-29T00:00:00.000Z'
  const version = normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收口径', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 })
  const milestone = normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑一', description: '描述一', status: 'active', order: 1, deliverable: '交付物一', acceptanceCriteria: ['标准一'], createdAt: stamp, updatedAt: stamp, revision: 1 })
  const milestone2 = normalizeMilestoneEntry({ ...milestone, code: 'M-0002', name: '里程碑二', order: 2 })
  const defaultMilestone = normalizeMilestoneEntry({ code: 'default', versionCode: null, name: '需求池', description: '', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 })
  const task = (id, extra = {}) => normalizeTask({
    id, title: `任务 ${id}`, status: 'open', priority: 'P2', milestoneCode: 'M-0001', holder: null, tags: ['alpha', 'beta'],
    dependsOn: [{ id: 'T-0999', type: 'hard', note: '依赖' }], context: { goal: `目标-${id}` },
    createdAt: stamp, updatedAt: stamp, revision: 0, notes: `正文-${id}`, ...extra,
  })
  const t1 = task('T-0001', { notes: '正文-T-0001 uniquealpha' })
  const t2 = task('T-0002', { status: 'done', doneAt: stamp, title: '已完成任务', notes: '正文-T-0002 uniquebeta' })
  const poolTask = normalizeTask({ id: 'T-0100', title: '需求池任务', status: 'open', priority: 'P3', milestoneCode: 'default', tags: ['pool'], createdAt: stamp, updatedAt: stamp, notes: '收存想法' })
  const paths = {
    t1: write(taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }), t1),
    t2: write(taskLocation({ id: 'T-0002', versionId: 'v0.1.0', milestoneId: 'M-0001' }), t2),
    pool: write(taskLocation({ id: 'T-0100', versionId: null, milestoneId: 'default' }), poolTask),
    version: write(versionLocation('v0.1.0'), version),
    m1: write(milestoneLocation({ id: 'M-0001', versionId: 'v0.1.0' }), milestone),
    m2: write(milestoneLocation({ id: 'M-0002', versionId: 'v0.1.0' }), milestone2),
    defaultMs: write(milestoneLocation({ id: 'default', versionId: null }), defaultMilestone),
  }
  ageTree(docs)
  return { root, docs, dbPath, version, milestone, milestone2, tasks: { t1, t2, poolTask }, paths, rel: { t1: 'docs/ptask/v0.1.0/M-0001/T-0001.md', t2: 'docs/ptask/v0.1.0/M-0001/T-0002.md' } }
}

function fileRow(db, p) {
  return db.prepare('SELECT * FROM files WHERE path = ?').get(p)
}

function row(db, table, id) {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)
}

function snapshotOthers(db, skipIds) {
  const out = {}
  for (const id of ['T-0001', 'T-0002', 'T-0100']) if (!skipIds.includes(id)) out[id] = JSON.stringify(row(db, 'tasks', id))
  out.version = JSON.stringify(row(db, 'versions', 'v0.1.0'))
  out.m1 = JSON.stringify(row(db, 'milestones', 'M-0001'))
  out.m2 = JSON.stringify(row(db, 'milestones', 'M-0002'))
  return out
}

function openIndex(fx) {
  const idx = new DocIndex({ root: fx.root, dbPath: fx.dbPath, n: 3 })
  if (!idx.isInitialized()) idx.init()
  return idx
}

test('modify one task file: only that entry is parsed and written; other summary and file rows stay byte-identical', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    const before = snapshotOthers(db, ['T-0001'])
    const t2FileBefore = JSON.stringify(db.prepare('SELECT * FROM files WHERE path = ?').get(fx.rel.t2))
    const t1FileBefore = fileRow(db, fx.rel.t1)
    assert.ok(t1FileBefore)
    const updated = { ...fx.tasks.t1, title: '任务 T-0001（已更新）', status: 'doing', revision: 4 }
    writeFileSync(fx.paths.t1, encodeDocument('task', updated), 'utf8')
    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n)
    const stats = idx.syncPaths([fx.paths.t1], { reason: 'test-edit' })
    const changes = Number(db.prepare('SELECT total_changes() AS n').get().n) - changesBefore
    assert.equal(stats.parsed, 1, 'exactly one file parsed')
    assert.equal(stats.processed, 1)
    assert.equal(stats.updated, 1)
    assert.ok(changes > 0 && changes < 16, `only the touched files row + summary row were written (${changes})`)
    const t1 = row(db, 'tasks', 'T-0001')
    assert.equal(t1.title, '任务 T-0001（已更新）')
    assert.equal(t1.status, 'doing')
    assert.equal('data_json' in t1, false, 'no document JSON is stored in the summary row')
    assert.equal(db.prepare('SELECT path FROM files WHERE kind = ? AND entity_id = ?').get('task', 'T-0001').path, fx.rel.t1)
    assert.deepEqual(snapshotOthers(db, ['T-0001']), before, 'other summary rows unchanged')
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM files WHERE path = ?').get(fx.rel.t2)), t2FileBefore, 'other file rows unchanged')
    assert.equal(idx.pendingCount(), 0)
    const status = idx.status()
    assert.equal(status.fts, false)
    assert.equal(status.counts.dirty, 0)
    assert.equal(status.counts.errors, 0)
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('add, delete and move: added path inserts one row; delete removes files+summary; move across milestones updates placement only', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    const t3 = normalizeTask({ id: 'T-0003', title: '新增任务', status: 'open', priority: 'P1', milestoneCode: 'M-0002', urgency: 3, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', notes: '新增正文' })
    const t3Loc = taskLocation({ id: 'T-0003', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const t3Abs = path.join(fx.root, ...t3Loc.path.split('/'))
    writeFileSync(t3Abs, encodeDocument('task', t3), 'utf8')
    let stats = idx.syncPaths([t3Abs], { reason: 'test-add' })
    assert.equal(stats.inserted, 1)
    assert.equal(row(db, 'tasks', 'T-0003').title, '新增任务')
    assert.equal(row(db, 'tasks', 'T-0003').milestone_id, 'M-0002')
    assert.equal(db.prepare('SELECT entity_id FROM files WHERE path = ?').get(t3Loc.path).entity_id, 'T-0003')

    // Delete T-0002: both the file mapping and the summary row disappear.
    unlinkSync(fx.paths.t2)
    stats = idx.syncPaths([fx.paths.t2], { reason: 'test-delete' })
    assert.equal(stats.deleted, 1)
    assert.equal(row(db, 'tasks', 'T-0002'), undefined)
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get(fx.rel.t2), undefined)

    // Move T-0001 to M-0002: new path replaces old, summary keeps the same id with updated milestone.
    const movedLoc = taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const movedAbs = path.join(fx.root, ...movedLoc.path.split('/'))
    mkdirSync(path.dirname(movedAbs), { recursive: true })
    writeFileSync(movedAbs, encodeDocument('task', fx.tasks.t1), 'utf8')
    unlinkSync(fx.paths.t1)
    idx.syncPaths([fx.paths.t1, movedAbs], { reason: 'test-move' })
    assert.equal(row(db, 'tasks', 'T-0001').milestone_id, 'M-0002')
    assert.equal(row(db, 'tasks', 'T-0001').title, '任务 T-0001')
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get(fx.rel.t1), undefined)
    assert.equal(db.prepare('SELECT entity_id FROM files WHERE path = ?').get(movedLoc.path).entity_id, 'T-0001')
    assert.equal(idx.status().counts.tasks, 3, 'T-0001, T-0003, T-0100')
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('touch without content change only refreshes stat; duplicate id excludes both and heals after the copy is removed; invalid heals on fix', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    const summaryBefore = JSON.stringify(row(db, 'tasks', 'T-0001'))
    const fileBefore = db.prepare('SELECT * FROM files WHERE path = ?').get(fx.rel.t1)
    const later = new Date(Date.now() + 5_000)
    utimesSync(fx.paths.t1, later, later)
    const touched = idx.syncPaths([fx.paths.t1], { reason: 'test-touch' })
    assert.equal(touched.statOnly, 1)
    assert.equal(touched.updated, 0)
    assert.equal(touched.inserted, 0)
    assert.equal(JSON.stringify(row(db, 'tasks', 'T-0001')), summaryBefore, 'summary row is untouched when only stat changed')
    const fileAfter = db.prepare('SELECT * FROM files WHERE path = ?').get(fx.rel.t1)
    assert.notEqual(fileAfter.mtime_ns, fileBefore.mtime_ns)
    assert.equal(fileAfter.sha256, fileBefore.sha256)

    // Duplicate id: copy T-0001 into the demand pool path (different version).
    const dupLoc = taskLocation({ id: 'T-0001', versionId: null, milestoneId: 'default' })
    const dupAbs = path.join(fx.root, ...dupLoc.path.split('/'))
    copyFileSync(fx.paths.t1, dupAbs)
    const dupStats = idx.syncPaths([dupAbs], { reason: 'test-dup' })
    assert.equal(dupStats.conflicts, 1)
    assert.equal(row(db, 'tasks', 'T-0001'), undefined, 'duplicate id leaves the summary')
    assert.equal(fileRow(db, fx.rel.t1).invalid, 1)
    assert.equal(fileRow(db, dupLoc.path).invalid, 1)
    const dupErrors = db.prepare("SELECT path FROM sync_errors WHERE code = 'DUPLICATE_ID' ORDER BY path").all().map((r) => r.path)
    assert.deepEqual(dupErrors, [dupLoc.path, fx.rel.t1])
    // Delete the copy, then sync both paths: the surviving original heals automatically.
    unlinkSync(dupAbs)
    idx.syncPaths([dupAbs, fx.paths.t1], { reason: 'test-heal-dup' })
    assert.equal(row(db, 'tasks', 'T-0001').title, '任务 T-0001')
    assert.equal(fileRow(db, fx.rel.t1).invalid, 0)
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get(dupLoc.path), undefined)
    assert.equal(db.prepare("SELECT count(*) AS n FROM sync_errors WHERE code = 'DUPLICATE_ID'").get().n, 0)

    // Invalid document: summary row removed, other rows fine, then heals when the file is fixed.
    writeFileSync(fx.paths.t2, '---\nkind: task\n---\nbroken', 'utf8')
    const badStats = idx.syncPaths([fx.paths.t2], { reason: 'test-invalid' })
    assert.equal(badStats.invalid, 1)
    assert.equal(row(db, 'tasks', 'T-0002'), undefined)
    assert.equal(fileRow(db, fx.rel.t2).invalid, 1)
    assert.equal(db.prepare('SELECT code FROM sync_errors WHERE path = ?').get(fx.rel.t2).code, 'INVALID')
    assert.equal(row(db, 'tasks', 'T-0001').title, '任务 T-0001', 'other rows are untouched by the invalid file')
    writeFileSync(fx.paths.t2, encodeDocument('task', { ...fx.tasks.t2, title: '已修复任务' }), 'utf8')
    const fixedStats = idx.syncPaths([fx.paths.t2], { reason: 'test-fixed' })
    assert.equal(fixedStats.invalid, 0)
    assert.equal(row(db, 'tasks', 'T-0002').title, '已修复任务')
    assert.equal(fileRow(db, fx.rel.t2).invalid, 0)
    assert.equal(db.prepare('SELECT * FROM sync_errors WHERE path = ?').get(fx.rel.t2), undefined)
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('git pull path: tree diff only processes changed paths (A/M/R/D) and advances the recorded tree after success', () => {
  const fx = makeFixture()
  let idx = null
  try {
    const git = (...args) => execFileSync('git', ['-C', fx.root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Tester')
    git('config', 'core.autocrlf', 'false')
    git('add', '-A')
    git('commit', '-q', '-m', 'initial docs')
    const tree0 = gitHeadTree(fx.root)
    assert.ok(tree0)
    idx = new DocIndex({ root: fx.root, dbPath: fx.dbPath, n: 3 })
    idx.init()
    assert.equal(idx.status().git.recordedTree, tree0)
    const db = idx.db
    const before = snapshotOthers(db, ['T-0001'])

    // Commit 1: modify T-0001, add T-0003 under M-0002, delete the pool task T-0100, rename T-0002 -> M-0002/T-0002.md.
    writeFileSync(fx.paths.t1, encodeDocument('task', { ...fx.tasks.t1, title: '任务 T-0001（git 修改）', revision: 5 }), 'utf8')
    const t3 = normalizeTask({ id: 'T-0003', title: 'git 新增任务', status: 'open', priority: 'P1', milestoneCode: 'M-0002', urgency: 3, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', notes: 'uniquegitadd' })
    const t3Loc = taskLocation({ id: 'T-0003', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const t3Abs = path.join(fx.root, ...t3Loc.path.split('/'))
    writeFileSync(t3Abs, encodeDocument('task', t3), 'utf8')
    unlinkSync(fx.paths.pool)
    git('mv', 'docs/ptask/v0.1.0/M-0001/T-0002.md', 'docs/ptask/v0.1.0/M-0002/T-0002.md')
    git('add', '-A')
    git('commit', '-q', '-m', 'change four paths')
    const tree1 = gitHeadTree(fx.root)
    assert.notEqual(tree1, tree0)

    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n)
    const res = idx.syncGit()
    const changes = Number(db.prepare('SELECT total_changes() AS n').get().n) - changesBefore
    assert.equal(res.changed, true)
    assert.equal(res.gitTree, tree1)
    assert.equal(res.stats.parsed, 3, 'only T-0001 (M), T-0003 (A) and the new T-0002 path were parsed; deleted T-0100 is not read')
    assert.equal(res.advanced, true)
    assert.equal(idx.status().git.recordedTree, tree1)
    assert.equal(row(db, 'tasks', 'T-0001').title, '任务 T-0001（git 修改）')
    assert.equal(row(db, 'tasks', 'T-0002').milestone_id, 'M-0002')
    assert.equal(row(db, 'tasks', 'T-0003').milestone_id, 'M-0002')
    assert.equal(row(db, 'tasks', 'T-0100'), undefined)
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md'), undefined)
    assert.equal(db.prepare('SELECT entity_id FROM files WHERE path = ?').get('docs/ptask/v0.1.0/M-0002/T-0002.md').entity_id, 'T-0002')
    assert.ok(changes < 80, `git incremental sync only wrote changed entries (${changes} row changes for 4 paths)`)
    assert.equal(JSON.stringify(row(db, 'versions', 'v0.1.0')), before.version)
    assert.equal(JSON.stringify(row(db, 'milestones', 'M-0001')), before.m1)
    // A second syncGit with no tree change is a no-op.
    const again = idx.syncGit()
    assert.equal(again.changed, false)
    assert.equal(again.stats.parsed, 0)

    // Commit 2: modify one file only; tree diff sees exactly one path.
    writeFileSync(t3Abs, encodeDocument('task', { ...t3, title: 'git 新增任务 v2', revision: 2 }), 'utf8')
    git('add', '-A')
    git('commit', '-q', '-m', 'modify one')
    const res2 = idx.syncGit()
    assert.equal(res2.stats.parsed, 1)
    assert.equal(row(db, 'tasks', 'T-0003').title, 'git 新增任务 v2')
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})

test('missed-scan safety: reconcile catches offline edits/deletes, queue seq is durable, deep verify catches mtime-preserving tampering and index tampering', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    writeFileSync(fx.paths.t1, encodeDocument('task', { ...fx.tasks.t1, title: '离线修改', revision: 7 }), 'utf8')
    utimesSync(fx.paths.t1, OLD, OLD)
    unlinkSync(fx.paths.pool)
    idx.enqueue('*', 'test-overflow')
    const rec = idx.drain()
    assert.equal(rec.parsed, 1, 'reconcile parsed only the changed file; unchanged files were stat-only')
    assert.equal(row(db, 'tasks', 'T-0001').title, '离线修改')
    assert.equal(row(db, 'tasks', 'T-0100'), undefined)

    // Queue durability: a second event bumps seq; processing the old snapshot must not delete the newer queue row.
    idx.enqueue(fx.paths.t1, 'first')
    const firstSeq = db.prepare('SELECT seq FROM dirty_paths WHERE path = ?').get(fx.rel.t1).seq
    idx.enqueue(fx.paths.t1, 'second')
    const secondSeq = db.prepare('SELECT seq FROM dirty_paths WHERE path = ?').get(fx.rel.t1).seq
    assert.ok(secondSeq > firstSeq)
    const kept = db.prepare('DELETE FROM dirty_paths WHERE path = ? AND seq = ?').run(fx.rel.t1, firstSeq)
    assert.equal(Number(kept.changes), 0, 'stale delete keeps the newer pending event')
    idx.drain()
    assert.equal(idx.pendingCount(), 0)

    // mtime-preserving, same-size edit while no event reaches the index: reconcile cannot see it...
    const t1Abs = fx.paths.t1
    const beforeStat = statSync(t1Abs)
    const txt = encodeDocument('task', { ...fx.tasks.t1, title: '离线修改', revision: 7 }).replace('离线修改', '隐藏篡改')
    assert.equal(Buffer.byteLength(txt), beforeStat.size, 'tamper keeps the same byte length')
    writeFileSync(t1Abs, txt, 'utf8')
    utimesSync(t1Abs, beforeStat.atime, beforeStat.mtime)
    const skipped = idx.reconcile()
    assert.equal(skipped.parsed, 0, 'stat tuple is identical, so reconcile intentionally skips the file')
    assert.equal(row(db, 'tasks', 'T-0001').title, '离线修改')
    // ...but deep verify reads + hashes + reparses everything and repairs it.
    const verified = idx.verifyDeep()
    assert.ok(verified.checked >= 6)
    assert.ok(verified.repaired >= 1)
    assert.equal(row(db, 'tasks', 'T-0001').title, '隐藏篡改')
    const second = idx.verifyDeep()
    assert.equal(second.repaired, 0, 'deep verify is idempotent once repaired')

    // Someone tampers with a summary row inside the index DB (not the file): deep verify compares re-parsed docs with rows.
    db.prepare("UPDATE tasks SET title = '索引被手改' WHERE id = 'T-0002'").run()
    const third = idx.verifyDeep()
    assert.ok(third.repaired >= 1)
    assert.equal(row(db, 'tasks', 'T-0002').title, '已完成任务')
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})
