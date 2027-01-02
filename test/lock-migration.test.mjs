import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DocIndex } from '../lib/index/sync.js'
import { acquireLock, inspectLock } from '../lib/lock.js'
import { acquireLock as acquireFsLock, LOCK_WAIT_MS } from '../lib/fs-store.js'
import { fileReadBoardSync, fileMutateBoard } from '../lib/ledger/file-ledger.js'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function writeDoc(root, location, entity) {
  const abs = path.join(root, ...location.path.split('/'))
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
}

function makeLedger(tag) {
  const root = mkdtempSync(path.join(os.tmpdir(), `ptask-ledger-${tag}-`))
  const stamp = '2027-01-01T00:00:00.000Z'
  const version = normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 })
  const milestone = normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑', description: '描述', status: 'active', order: 1, deliverable: '交付物', acceptanceCriteria: ['标准'], createdAt: stamp, updatedAt: stamp, revision: 1 })
  const defaultMilestone = normalizeMilestoneEntry({ code: 'default', versionCode: null, name: '需求池', description: '', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 })
  const task = normalizeTask({ id: 'T-0001', title: '任务一', status: 'open', priority: 'P2', urgency: 3, milestoneCode: 'M-0001', createdAt: stamp, updatedAt: stamp })
  writeDoc(root, versionLocation('v0.1.0'), version)
  writeDoc(root, milestoneLocation({ id: 'M-0001', versionId: 'v0.1.0' }), milestone)
  writeDoc(root, milestoneLocation({ id: 'default', versionId: null }), defaultMilestone)
  writeDoc(root, taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }), task)
  return { root, config: {} }
}

test('T-0595/T-0596: DocIndex sync path fails fast without blocking; async path waits with async backoff and succeeds', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-docindex-lock-'))
  const dbPath = path.join(root, 'index.sqlite')
  try {
    const fx = makeLedger('idx')
    const lockPath = `${dbPath}.lock`
    const held = await acquireLock(lockPath, { timeoutMs: 300, holder: 'tester', session: '' })
    const idx = new DocIndex({ root: fx.root, dbPath, n: 3 })
    try {
      const started = Date.now()
      assert.throws(() => idx.syncPaths(['docs/ptask/v0.1.0/M-0001/T-0001.md']), (error) => {
        assert.equal(error.code, 'CONFLICT')
        assert.equal(error.data?.retryable, true)
        assert.equal(error.data?.holder?.pid, process.pid)
        return true
      })
      assert.ok(Date.now() - started < 400, 'sync path never waits (no sleepSync)')

      let ticks = 0
      const ticker = setInterval(() => { ticks += 1 }, 10)
      const waiting = idx.initAsync()
      await sleep(120)
      await held()
      const result = await waiting
      clearInterval(ticker)
      assert.ok(result.parsed >= 1, 'cold init parsed the fixture docs')
      assert.ok(ticks >= 3, `event loop stayed responsive while async acquire waited (ticks=${ticks})`)
    } finally {
      idx.close()
    }
    assert.equal(inspectLock(lockPath).exists, false, 'lock released after async path')
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('T-0595: ledger write lock uses unified token format and reads never conflict while the write lock is held', async () => {
  const fx = makeLedger('read')
  try {
    const board = await fileMutateBoard(fx.root, fx.config, 'test_touch', 'tester', () => ({ changedTasks: [] }))
    assert.equal(board.board.tasks.length, 1)
    const lockPath = path.join(fx.root, 'docs', 'ptask', '.ptask-write.lock')
    // Hold the write lock as a live owner with a fresh heartbeat.
    const session = 'session-read-test'
    const held = await acquireLock(lockPath, { timeoutMs: 300, session, heartbeatMs: 5_000, holder: 'ledger-write' })
    const raw = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.equal(raw.token.length > 0, true)
    assert.equal(raw.session, session)
    const started = Date.now()
    const read = fileReadBoardSync(fx.root, fx.config)
    assert.equal(read.tasks.length, 1)
    assert.equal(read.tasks[0].id, 'T-0001')
    assert.ok(Date.now() - started < 1_500, 'read path takes no lock wait')
    await held()
    assert.equal(inspectLock(lockPath).exists, false)
  } finally {
    rmSync(fx.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('T-0595: fs-store.acquireLock writes unified lock JSON and rejects when a live owner holds it', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ptask-fsstore-'))
  try {
    const lockFile = path.join(dir, 'store.lock')
    const release = await acquireFsLock(lockFile)
    const info = JSON.parse(readFileSync(lockFile, 'utf8'))
    assert.equal(info.pid, process.pid)
    assert.match(info.token, /^[0-9a-f]+$/)
    const before = Date.now()
    await assert.rejects(() => acquireFsLock(lockFile), (error) => error.code === 'CONFLICT')
    assert.ok(Date.now() - before >= LOCK_WAIT_MS - 600, 'waited until deadline before failing')
    await release()
    assert.equal(inspectLock(lockFile).exists, false)
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
