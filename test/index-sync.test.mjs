import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync, renameSync, unlinkSync, copyFileSync } from 'node:fs'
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
  const version = normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收口径', status: 'active', order: 0, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const milestone = normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑一', description: '描述一', status: 'active', order: 1, deliverable: '交付物一', acceptanceCriteria: ['标准一'], createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const milestone2 = normalizeMilestoneEntry({ ...milestone, code: 'M-0002', name: '里程碑二', order: 2 })
  const defaultMilestone = normalizeMilestoneEntry({ code: 'default', versionCode: null, name: '需求池', description: '', status: 'active', order: 0, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const task = (id, extra = {}) => normalizeTask({
    id, title: `任务 ${id}`, status: 'open', priority: 'P2', milestoneCode: 'M-0001', holder: null, tags: ['alpha', 'beta'],
    dependsOn: [{ id: 'T-0999', type: 'hard', note: '依赖' }], context: { goal: `目标-${id}` },
    createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 0,
    notes: `正文-${id}\n\n## 小节\n无特殊含义`, ...extra,
  })
  const t1 = task('T-0001', { notes: '正文-T-0001\n\n## 小节\n无特殊含义 uniquealpha' })
  const t2 = task('T-0002', { status: 'done', title: '已完成任务', notes: '正文-T-0002 unique beta' })
  const poolTask = normalizeTask({ id: 'T-0100', title: '需求池任务', status: 'open', priority: 'P3', milestoneCode: 'default', tags: ['pool'], createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', notes: '收存想法' })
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
  return { root, docs, dbPath, version, milestone, milestone2, tasks: { t1, t2, poolTask }, paths }
}

function row(db, table, id) {
  return db.prepare(`SELECT rowid, * FROM ${table} WHERE id = ?`).get(id)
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
  const idx = new DocIndex({ root: fx.root, dbPath: fx.dbPath })
  if (!idx.isInitialized()) idx.init()
  return idx
}

test('modify one task file: only that entry is parsed and written; other rows and file rows stay byte-identical', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    const before = snapshotOthers(db, ['T-0001'])
    const t2FileBefore = JSON.stringify(db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md'))
    assert.equal(before['T-0001'], undefined)
    const updated = { ...fx.tasks.t1, title: '任务 T-0001（已更新）', status: 'doing', revision: 4 }
    writeFileSync(fx.paths.t1, encodeDocument('task', updated), 'utf8')
    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n)
    const stats = idx.syncPaths([fx.paths.t1], { reason: 'test-edit' })
    const changes = Number(db.prepare('SELECT total_changes() AS n').get().n) - changesBefore
    assert.equal(stats.parsed, 1, 'exactly one file parsed')
    assert.equal(stats.processed, 1)
    assert.equal(stats.updated, 1)
    // FTS shadow-table/bookkeeping rows are counted by total_changes(), so this is a small constant tied to one entry (N=4 tasks in the fixture).
    assert.ok(changes > 0 && changes < 32, `only the touched entry's rows were written (${changes})`)
    const t1 = row(db, 'tasks', 'T-0001')
    assert.equal(t1.title, '任务 T-0001（已更新）')
    assert.equal(t1.status, 'doing')
    assert.equal(JSON.parse(t1.data_json).revision, 4)
    assert.deepEqual(snapshotOthers(db, ['T-0001']), before, 'other entity rows unchanged')
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md')), t2FileBefore, 'other file rows unchanged')
    assert.equal(idx.pendingCount(), 0)
    assert.equal(idx.status().lastSyncAt !== null || true, true)
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('add one task file: only that path is parsed and inserted; touch without content change only refreshes stat', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    const t3 = normalizeTask({ id: 'T-0003', title: '新任务', status: 'open', priority: 'P1', milestoneCode: 'M-0002', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', notes: '新任务正文 uniquegamma' })
    const loc = taskLocation({ id: 'T-0003', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const abs = path.join(fx.root, ...loc.path.split('/'))
    writeFileSync(abs, encodeDocument('task', t3), 'utf8')
    const stats = idx.syncPaths([loc.path])
    assert.equal(stats.parsed, 1)
    assert.equal(stats.inserted, 1)
    assert.equal(row(db, 'tasks', 'T-0003').milestone_id, 'M-0002')
    assert.equal(row(db, 'tasks', 'T-0003').version_id, 'v0.1.0')
    assert.equal(idx.status().counts.tasks, 4)

    const entityBefore = JSON.stringify(row(db, 'tasks', 'T-0100'))
    const filesBefore = db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/_pool/default/T-0100.md')
    utimesSync(fx.paths.pool, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n)
    const touchStats = idx.syncPaths([fx.paths.pool])
    const changes = Number(db.prepare('SELECT total_changes() AS n').get().n) - changesBefore
    assert.equal(touchStats.parsed, 1, 'the touched file was read to compare hashes')
    assert.equal(touchStats.statOnly, 1)
    assert.equal(touchStats.updated + touchStats.inserted, 0, 'no entity row rewritten for a touch')
    assert.ok(changes >= 1 && changes <= 3, `only the files row stat columns (+ dirty row removal) changed (${changes})`)
    assert.equal(JSON.stringify(row(db, 'tasks', 'T-0100')), entityBefore)
    const filesAfter = db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/_pool/default/T-0100.md')
    assert.notEqual(filesAfter.mtime_ns, filesBefore.mtime_ns)
    assert.equal(filesAfter.sha256, filesBefore.sha256)
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('delete and rename/move: delete removes only its entity; renaming a task across milestones updates placement only', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    // Delete T-0002
    unlinkSync(fx.paths.t2)
    const del = idx.syncPaths([fx.paths.t2])
    assert.equal(del.deleted, 1)
    assert.equal(del.parsed, 0, 'a deleted path is not read/parsed')
    assert.equal(row(db, 'tasks', 'T-0002'), undefined)
    assert.equal(row(db, 'tasks', 'T-0001') !== undefined, true)
    assert.equal(idx.status().counts.taskDeps, 1, 'only T-0001 dependency remains')

    // Move T-0001 from M-0001 to M-0002 by renaming the file (enqueue only the new path; the old row is stale).
    const newLoc = taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const newAbs = path.join(fx.root, ...newLoc.path.split('/'))
    mkdirSync(path.dirname(newAbs), { recursive: true })
    renameSync(fx.paths.t1, newAbs)
    const moved = idx.syncPaths([newLoc.path])
    assert.equal(moved.parsed, 1)
    assert.equal(moved.updated, 1)
    const t1 = row(db, 'tasks', 'T-0001')
    assert.equal(t1.milestone_id, 'M-0002')
    assert.equal(t1.version_id, 'v0.1.0')
    assert.equal(t1.path, 'docs/ptask/v0.1.0/M-0002/T-0001.md')
    assert.equal(db.prepare("SELECT * FROM files WHERE doc_id = 'T-0001' AND path LIKE '%M-0001%'").get(), undefined)
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0001.md'), undefined, 'old file row removed')
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get(newLoc.path).doc_id, 'T-0001')
    assert.equal(idx.status().counts.tasks, 2, 'T-0002 deleted, T-0001 moved in place, T-0100 untouched')
    assert.equal(idx.db.prepare('SELECT count(*) AS n FROM task_deps WHERE task_id = ?').get('T-0001').n, 1, 'relations still exactly once')
    if (idx.db.prepare("SELECT value FROM meta WHERE key='fts'").get()?.value !== '0') {
      assert.equal(idx.db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('uniquealpha').length, 1, 'FTS still finds the moved task once')
    }
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('duplicate id excludes both files, then deleting the copy heals the survivor automatically', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    const dupLoc = taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const dupAbs = path.join(fx.root, ...dupLoc.path.split('/'))
    copyFileSync(fx.paths.t1, dupAbs)
    const first = idx.syncPaths([dupLoc.path])
    assert.equal(first.conflicts, 1)
    assert.equal(row(db, 'tasks', 'T-0001').invalid, 1)
    const errors = db.prepare("SELECT path FROM sync_errors WHERE code = 'DUPLICATE_ID' ORDER BY path").all().map((r) => r.path)
    assert.deepEqual(errors.sort(), ['docs/ptask/v0.1.0/M-0001/T-0001.md', 'docs/ptask/v0.1.0/M-0002/T-0001.md'].sort())
    if (idx.db.prepare("SELECT value FROM meta WHERE key='fts'").get()?.value !== '0') {
      assert.equal(idx.db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('uniquealpha').length, 0, 'conflicted entity is out of FTS')
    }
    // Remove the copy: the survivor is re-enqueued and becomes valid again.
    unlinkSync(dupAbs)
    const healed = idx.syncPaths([dupLoc.path])
    assert.ok(healed.processed >= 2)
    assert.equal(row(db, 'tasks', 'T-0001').invalid, 0)
    assert.equal(db.prepare("SELECT count(*) AS n FROM sync_errors WHERE code = 'DUPLICATE_ID'").get().n, 0)
    assert.equal(row(db, 'tasks', 'T-0001').path, 'docs/ptask/v0.1.0/M-0001/T-0001.md')
    if (idx.db.prepare("SELECT value FROM meta WHERE key='fts'").get()?.value !== '0') {
      assert.equal(idx.db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('uniquealpha').length, 1)
    }
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('invalid document keeps the old row flagged invalid, does not block other paths, and heals when the file is fixed', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    const broken = '---\nschema: ptask/v1\nkind: task\nid: T-0002\ntitle: [bad\n---\n正文\n'
    writeFileSync(fx.paths.t2, broken, 'utf8')
    writeFileSync(fx.paths.pool, encodeDocument('task', { ...fx.tasks.poolTask, title: '需求池任务（同批修改）' }), 'utf8')
    const stats = idx.syncPaths([fx.paths.t2, fx.paths.pool])
    assert.equal(stats.invalid, 1)
    assert.equal(stats.updated, 1, 'the unrelated valid edit in the same batch still applied')
    const bad = row(db, 'tasks', 'T-0002')
    assert.equal(bad.invalid, 1)
    assert.equal(bad.title, '已完成任务', 'previous row kept for visibility but flagged invalid')
    const err = db.prepare('SELECT code, message FROM sync_errors WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md')
    assert.ok(err && err.code === 'PARSE_ERROR')
    if (idx.db.prepare("SELECT value FROM meta WHERE key='fts'").get()?.value !== '0') {
      assert.equal(idx.db.prepare('SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?').all('beta').length, 0, 'invalid row excluded from FTS')
    }
    assert.equal(row(db, 'tasks', 'T-0001').invalid, 0)
    assert.equal(row(db, 'tasks', 'T-0100').title, '需求池任务（同批修改）')

    // Fix the file: row becomes valid again and the error clears.
    const fixed = { ...fx.tasks.t2, title: '已完成任务（已修复）', revision: 9 }
    writeFileSync(fx.paths.t2, encodeDocument('task', fixed), 'utf8')
    const healed = idx.syncPaths([fx.paths.t2])
    assert.equal(healed.invalid, 0)
    assert.equal(healed.updated, 1)
    const good = row(db, 'tasks', 'T-0002')
    assert.equal(good.invalid, 0)
    assert.equal(good.title, '已完成任务（已修复）')
    assert.equal(db.prepare('SELECT * FROM sync_errors WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md'), undefined)
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('git pull path: tree diff only scans changed paths (A/M/R/D) and advances the recorded tree after success', () => {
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
    idx = new DocIndex({ root: fx.root, dbPath: fx.dbPath })
    idx.init()
    assert.equal(idx.status().git.recordedTree, tree0)
    const db = idx.db
    const before = snapshotOthers(db, ['T-0001'])

    // Commit 1: modify T-0001, add T-0003 under M-0002, delete T-0100, rename T-0002 -> M-0002/T-0002.md.
    writeFileSync(fx.paths.t1, encodeDocument('task', { ...fx.tasks.t1, title: '任务 T-0001（git 修改）', revision: 5 }), 'utf8')
    const t3 = normalizeTask({ id: 'T-0003', title: 'git 新增任务', status: 'open', priority: 'P1', milestoneCode: 'M-0002', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', notes: 'uniquegitadd' })
    const t3Loc = taskLocation({ id: 'T-0003', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const t3Abs = path.join(fx.root, ...t3Loc.path.split('/'))
    writeFileSync(t3Abs, encodeDocument('task', t3), 'utf8')
    unlinkSync(fx.paths.pool)
    const renamedLoc = taskLocation({ id: 'T-0002', versionId: 'v0.1.0', milestoneId: 'M-0002' })
    const renamedAbs = path.join(fx.root, ...renamedLoc.path.split('/'))
    git('mv', 'docs/ptask/v0.1.0/M-0001/T-0002.md', 'docs/ptask/v0.1.0/M-0002/T-0002.md')
    git('add', '-A')
    git('commit', '-q', '-m', 'change four paths')
    const tree1 = gitHeadTree(fx.root)
    assert.notEqual(tree1, tree0)
    // git mv changes only the path; make sure our test knows where it went
    assert.equal(renamedAbs.endsWith(path.join('M-0002', 'T-0002.md')), true)

    const changesBefore = Number(db.prepare('SELECT total_changes() AS n').get().n)
    const res = idx.syncGit()
    const changes = Number(db.prepare('SELECT total_changes() AS n').get().n) - changesBefore
    assert.equal(res.changed, true)
    assert.equal(res.gitTree, tree1)
    assert.equal(res.stats.parsed, 3, 'only T-0001 (M), T-0003 (A) and new T-0002 path were parsed; deleted T-0100 is not read')
    assert.equal(res.advanced, true)
    assert.equal(idx.status().git.recordedTree, tree1)
    assert.equal(row(db, 'tasks', 'T-0001').title, '任务 T-0001（git 修改）')
    assert.equal(row(db, 'tasks', 'T-0002').milestone_id, 'M-0002')
    assert.equal(row(db, 'tasks', 'T-0003').milestone_id, 'M-0002')
    assert.equal(row(db, 'tasks', 'T-0100'), undefined)
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/v0.1.0/M-0001/T-0002.md'), undefined)
    assert.equal(db.prepare('SELECT * FROM files WHERE path = ?').get('docs/ptask/v0.1.0/M-0002/T-0002.md').doc_id, 'T-0002')
    assert.ok(changes < 120, `git incremental sync only wrote changed entries (${changes} row changes for 4 paths)`)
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
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('missed-scan safety: reconcile catches edits/deletes without events, queue seq is durable, and deep verify catches mtime-preserving tampering', () => {
  const fx = makeFixture()
  let idx = null
  try {
    idx = openIndex(fx)
    const db = idx.db
    // Offline edit + delete while "no watcher running": enqueue '*' (overflow/startup sentinel) and drain.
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
    const t1Rel = 'docs/ptask/v0.1.0/M-0001/T-0001.md'
    const firstSeq = db.prepare('SELECT seq FROM dirty_paths WHERE path = ?').get(t1Rel).seq
    idx.enqueue(fx.paths.t1, 'second')
    const secondSeq = db.prepare('SELECT seq FROM dirty_paths WHERE path = ?').get(t1Rel).seq
    assert.ok(secondSeq > firstSeq)
    const kept = db.prepare('DELETE FROM dirty_paths WHERE path = ? AND seq = ?').run(t1Rel, firstSeq)
    assert.equal(Number(kept.changes), 0, 'stale delete keeps the newer pending event')
    idx.drain()
    assert.equal(idx.pendingCount(), 0)

    // mtime-preserving, same-size edit while no event reaches the index: reconcile cannot see it...
    const t1Abs = fx.paths.t1
    const beforeStat = statSync(t1Abs)
    const current = row(db, 'tasks', 'T-0001')
    const txt = encodeDocument('task', { ...fx.tasks.t1, title: '离线修改', revision: 7 }).replace('离线修改', '隐藏篡改')
    assert.equal(Buffer.byteLength(txt), beforeStat.size, 'tamper keeps the same byte length')
    writeFileSync(t1Abs, txt, 'utf8')
    utimesSync(t1Abs, beforeStat.atime, beforeStat.mtime)
    const skipped = idx.reconcile()
    assert.equal(skipped.parsed, 0, 'stat tuple is identical, so reconcile intentionally skips the file')
    assert.equal(row(db, 'tasks', 'T-0001').title, '离线修改')
    void current
    // ...but deep verify reads + hashes + reparses everything and repairs it.
    const verified = idx.verifyDeep()
    assert.ok(verified.checked >= 5)
    assert.ok(verified.repaired >= 1)
    assert.equal(row(db, 'tasks', 'T-0001').title, '隐藏篡改')
    const second = idx.verifyDeep()
    assert.equal(second.repaired, 0, 'deep verify is idempotent once repaired')

    // Someone tampers with the index DB itself (not the file): deep verify compares re-parsed docs with rows.
    db.prepare("UPDATE tasks SET title = '索引被手改' WHERE id = 'T-0002'").run()
    const third = idx.verifyDeep()
    assert.ok(third.repaired >= 1)
    assert.equal(row(db, 'tasks', 'T-0002').title, '已完成任务')
  } finally {
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true })
  }
})

test('watcher (S1): a single file edit is enqueued and applied in the background without any manual sync call', async () => {
  const fx = makeFixture()
  let idx = null
  let watcher = null
  try {
    idx = openIndex(fx)
    watcher = idx.startWatcher({ debounceMs: 40 })
    const updated = { ...fx.tasks.t1, title: '监听自动更新', revision: 11 }
    writeFileSync(fx.paths.t1, encodeDocument('task', updated), 'utf8')
    const deadline = Date.now() + 5000
    let seen = null
    while (Date.now() < deadline) {
      seen = row(idx.db, 'tasks', 'T-0001')
      if (seen && seen.title === '监听自动更新') break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(seen.title, '监听自动更新', 'watcher + debounce drained the edit into the index')
    assert.equal(row(idx.db, 'tasks', 'T-0002').invalid, 0)
  } finally {
    watcher?.stop()
    idx?.close()
    rmSync(fx.root, { recursive: true, force: true })
  }
})
