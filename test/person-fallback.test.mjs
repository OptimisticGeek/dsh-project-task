import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { testEnv } from '../test-support/home.mjs'
import { act, getTask } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false }, reclaim: { enabled: false } })

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-person-fallback-'))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('an explicit holder no longer becomes the acting person: attribution stays with the caller', async () => {
  await withRoot(async (root) => {
    // Direct service call: assign to bob without sending an explicit person.
    const assigned = await act(root, CONFIG, { action: 'create', title: '指派给同事的任务', by: 'codex:alice', holder: 'bob' }, 'codex:alice')
    assert.equal(assigned.task.holder, 'bob')
    assert.equal(assigned.task.createdBy, 'alice', 'creator is the caller, never the assignee')
    assert.equal(assigned.task.holderSession, null, 'assigning to another person does not invent a holder session')

    // Explicit person still wins.
    const explicit = await act(root, CONFIG, { action: 'create', title: '显式 person', by: 'codex:alice', person: 'carol', holder: 'bob' }, 'codex:alice')
    assert.equal(explicit.task.createdBy, 'carol')

    // Claim by holder still records that holder as the owner, while history actor stays the caller.
    const claimed = await act(root, CONFIG, { action: 'claim', id: assigned.task.id, by: 'codex:alice', holder: 'bob' }, 'codex:alice')
    assert.equal(claimed.board.tasks.find((task) => task.id === assigned.task.id).holder, 'bob')
    const detail = await getTask(root, CONFIG, assigned.task.id, {})
    assert.equal(detail.history.at(-1).by, 'codex:alice')
  })
})