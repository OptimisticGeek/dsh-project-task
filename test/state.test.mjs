import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState, getTask } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { orgStoreFor, initOrg } from '../lib/org.js'

const CONFIG = normalizeConfig({
  version: { auto: false, require: false },
})

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-state-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('getState exposes versions, milestones, tags and derived task fields', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const org = orgStoreFor(root, CONFIG)
    await org.createVersion({ code: 'v1.0.0', name: '版本一', description: '目标/范围/验收口径' }, 'tester')
    const created = await org.createMilestone({ name: 'Q4', versionCode: 'v1.0.0', description: '目标与范围', deliverable: '可验收交付物' }, 'tester')
    const milestoneCode = created.result.milestone.code
    await act(root, CONFIG, { action: 'create', title: '任务', milestoneCode, tags: ['REQ'], by: 'tester' }, 'tester')

    const state = await getState(root, CONFIG, {})
    assert.equal(state.stages, undefined, 'the stage layer is gone from the derived state')
    assert.ok(state.versions.some((entry) => entry.code === 'v1.0.0'))
    const milestone = state.milestones.find((entry) => entry.code === milestoneCode)
    assert.equal(milestone.versionCode, 'v1.0.0')
    assert.equal(milestone.milestoneLabel, 'v1.0.0-M2', 'the version default milestone holds seq 1')
    assert.equal(milestone.progress.total, 1)
    assert.equal(state.tags.find((tag) => tag.code === 'REQ').status, 'draft')
    const task = state.board.tasks[0]
    assert.equal(task.milestoneCode, milestoneCode)
    assert.equal(task.versionCode, 'v1.0.0')
    assert.equal(task.milestoneLabel, 'v1.0.0-M2')
    assert.equal(task.effectiveStatus, 'open')
    assert.equal(task.isReady, true)
    assert.ok(Array.isArray(task.blocking))
    assert.ok(Array.isArray(task.preconditions))
    const pool = state.milestones.find((entry) => entry.code === 'default')
    assert.equal(pool.name, '需求池', 'the version-less default milestone is named 需求池')
    assert.equal(pool.milestoneLabel, '需求池', 'the default milestone label is 需求池, not a version-scoped label')
    assert.equal(pool.versionCode, null, '需求池 never belongs to a version')
  })
})

test('getTask returns evaluated preconditions, milestone, version and commits array', async () => {
  await withRoot(async (root) => {
    await act(root, CONFIG, { action: 'create', title: 'A', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'pre_add', id: 'T-0001', type: 'manual_confirm' }, 'tester')
    const detail = await getTask(root, CONFIG, 'T-0001', {})
    assert.equal(detail.milestone.code, 'default', 'a bare task lands in the inbox')
    assert.equal(detail.milestone.name, '需求池', 'the bare task lands in 需求池')
    assert.equal(detail.task.milestoneName, '需求池')
    assert.equal(detail.task.milestoneLabel, '需求池')
    assert.equal(detail.version, null, 'the inbox belongs to no version')
    assert.equal(detail.preconditions[0].type, 'manual_confirm')
    assert.equal(detail.preconditions[0].satisfied, false)
    assert.ok(Array.isArray(detail.relatedCommits))
  })
})
