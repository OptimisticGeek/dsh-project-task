import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { orgStoreFor, initOrg } from '../lib/org.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false } })

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-org-progress-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** org v2: milestones hang on a version; the create gates require goal + deliverable. */
async function seedVersion(store) {
  await store.createVersion({ code: 'v1.0.0', name: '版本一', description: '目标/范围/验收口径' }, 'tester')
}

async function seedMilestone(store, milestoneName) {
  const created = await store.createMilestone({ name: milestoneName, versionCode: 'v1.0.0', description: '目标与范围', deliverable: '可验收交付物' }, 'tester')
  return created.result.milestone.code
}

test('derived milestone and version progress count leaf work and keep archived done tasks', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    await seedVersion(store)
    const developCode = await seedMilestone(store, '开发交付')
    const acceptCode = await seedMilestone(store, '验收闭环')
    const create = async (title, extra = {}) =>
      (await act(root, CONFIG, { action: 'create', title, priority: 'P1', by: 'tester', ...extra }, 'tester')).task
    const finish = async (id) => {
      await act(root, CONFIG, { action: 'start', id, by: 'tester' }, 'tester')
      await act(root, CONFIG, { action: 'done', id, version: 'v1.0.0', evidence: '回归通过', by: 'tester' }, 'tester')
    }

    const shipped = await create('已交付并归档', { milestoneCode: developCode })
    const pending = await create('仍在开发', { milestoneCode: developCode })
    const parent = await create('验收汇总', { milestoneCode: acceptCode })
    const child = await create('验收子项', { milestoneCode: acceptCode, parentId: parent.id })
    await finish(shipped.id)
    await finish(child.id)

    const before = await getState(root, CONFIG, {})
    assert.deepEqual(before.milestones.find((milestone) => milestone.code === developCode).progress, { done: 1, total: 2 })
    assert.deepEqual(before.milestones.find((milestone) => milestone.code === acceptCode).progress, { done: 1, total: 1 }, 'the parent container is not counted twice')
    assert.deepEqual(before.versions.find((version) => version.code === 'v1.0.0').progress, { done: 2, total: 3 })

    await act(root, CONFIG, { action: 'archive', id: shipped.id, by: 'tester' }, 'tester')
    const after = await getState(root, CONFIG, {})
    assert.equal(after.board.tasks.some((task) => task.id === shipped.id), false, 'fixture really moved out of the active board')
    assert.equal(after.archived.some((task) => task.id === shipped.id), true)
    assert.deepEqual(after.milestones.find((milestone) => milestone.code === developCode).progress, { done: 1, total: 2 }, 'archiving delivered work must not reduce milestone progress')
    assert.deepEqual(after.milestones.find((milestone) => milestone.code === acceptCode).progress, { done: 1, total: 1 })
    assert.deepEqual(after.versions.find((version) => version.code === 'v1.0.0').progress, { done: 2, total: 3 }, 'version progress stays stable after archiving')

    await finish(pending.id)
    const completed = await getState(root, CONFIG, {})
    assert.deepEqual(completed.milestones.find((milestone) => milestone.code === developCode).progress, { done: 2, total: 2 })
    assert.deepEqual(completed.versions.find((version) => version.code === 'v1.0.0').progress, { done: 3, total: 3 })
    assert.equal(completed.currentVersion?.code, 'v1.0.0', 'starting work in a planning version activates it as the current release train')
  })
})

test('cancelled leaf work is excluded from derived milestone progress', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    await seedVersion(store)
    const milestoneCode = await seedMilestone(store, '只计有效交付')
    const done = await act(root, CONFIG, { action: 'create', title: '保留的完成项', milestoneCode, by: 'tester' }, 'tester')
    const dropped = await act(root, CONFIG, { action: 'create', title: '取消的旧路径', milestoneCode, by: 'tester' }, 'tester')
    const open = await act(root, CONFIG, { action: 'create', title: '仍在进行', milestoneCode, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: done.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: done.task.id, version: 'v1.0.0', evidence: '已验收', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: dropped.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'update', id: dropped.task.id, status: 'cancelled', force: true, by: 'tester' }, 'tester', { cwd: root })
    const state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((task) => task.id === open.task.id).status, 'open')
    assert.deepEqual(state.milestones.find((milestone) => milestone.code === milestoneCode).progress, { done: 1, total: 2 })
    assert.deepEqual(state.versions.find((version) => version.code === 'v1.0.0').progress, { done: 1, total: 2 })
  })
})