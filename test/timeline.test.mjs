import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getTimeline } from '../lib/service.js'
import { storeFor } from '../lib/store.js'

const CONFIG = {
  store: { path: '.dsh/todos.json' },
  archive: { path: '.dsh/archive.json' },
  batch: { claimLimit: 3 },
  history: { enabled: true, path: '.dsh/logs/timeline.jsonl' },
  version: { auto: false, require: false, gitDir: '' },
  ui: { enabled: true, defaultTab: 'auto' },
}

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-timeline-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('timeline is stored in SQLite, not a live JSONL file, and is newest-first with a cap of 20', async () => {
  await withRoot(async (root) => {
    for (let index = 1; index <= 25; index += 1) {
      await act(root, CONFIG, { action: 'create', title: `任务${index}`, priority: 'P2' }, 'tester')
    }
    assert.equal(existsSync(path.join(root, '.dsh', 'logs', 'timeline.jsonl')), false, 'history must not be mirrored as a live JSONL file')
    assert.equal((await storeFor(root, CONFIG).readHistoryLog()).length, 25)
    const data = await getTimeline(root, CONFIG, {})
    assert.equal(data.limit, 20)
    assert.equal(data.total, 25)
    assert.equal(data.matched, 25)
    assert.equal(data.entries.length, 20)
    assert.deepEqual(data.entries[0].taskIds, ['T-0025'])
    assert.equal(data.entries[19].taskIds[0], 'T-0006')
  })
})

test('clearing the timeline never touches tasks, archive or revision', async () => {
  await withRoot(async (root) => {
    for (let index = 1; index <= 5; index += 1) {
      await act(root, CONFIG, { action: 'create', title: `任务${index}` }, 'tester')
    }
    await assert.rejects(act(root, CONFIG, { action: 'timeline_clear' }, 'tester'), /confirm/)
    const cleared = await act(root, CONFIG, { action: 'timeline_clear', confirm: true }, 'tester')
    assert.equal(cleared.cleared, 5)
    assert.deepEqual(await storeFor(root, CONFIG).readHistoryLog(), [])
    const data = await getTimeline(root, CONFIG, {})
    assert.equal(data.total, 0)
    const state = await act(root, CONFIG, { action: 'check' }, 'tester')
    assert.match(state.message, /共 5 个任务/)
    assert.equal(state.board.revision, 5)
    assert.ok(state.board.tasks.every((task) => task.status === 'open'))
    // The board keeps working after the log is gone.
    await act(root, CONFIG, { action: 'create', title: '清空后新建' }, 'tester')
    assert.equal((await getTimeline(root, CONFIG, {})).total, 1)
  })
})
