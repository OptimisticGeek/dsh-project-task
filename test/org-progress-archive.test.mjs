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

test('derived stage and milestone progress count leaf work and keep archived done tasks', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const created = await store.createMilestone({ name: '交付闭环', stages: ['开发', '验收'] }, 'tester')
    const milestoneCode = created.result.milestone.code
    const [develop, accept] = created.result.stages
    const create = async (title, extra = {}) =>
      (await act(root, CONFIG, { action: 'create', title, priority: 'P1', by: 'tester', ...extra }, 'tester')).task
    const finish = async (id) => {
      await act(root, CONFIG, { action: 'start', id, by: 'tester' }, 'tester')
      await act(root, CONFIG, { action: 'done', id, version: 'v1.0.0', evidence: '回归通过', by: 'tester' }, 'tester')
    }

    const shipped = await create('已交付并归档', { stageCode: develop.code })
    const pending = await create('仍在开发', { stageCode: develop.code })
    const parent = await create('验收汇总', { stageCode: accept.code })
    const child = await create('验收子项', { stageCode: accept.code, parentId: parent.id })
    await finish(shipped.id)
    await finish(child.id)

    const before = await getState(root, CONFIG, {})
    assert.deepEqual(before.stages.find((stage) => stage.code === develop.code).progress, { done: 1, total: 2 })
    assert.deepEqual(before.stages.find((stage) => stage.code === accept.code).progress, { done: 1, total: 1 }, 'the parent container is not counted twice')
    assert.deepEqual(before.milestones.find((milestone) => milestone.code === milestoneCode).progress, { done: 2, total: 3 })

    await act(root, CONFIG, { action: 'archive', id: shipped.id, by: 'tester' }, 'tester')
    const after = await getState(root, CONFIG, {})
    assert.equal(after.board.tasks.some((task) => task.id === shipped.id), false, 'fixture really moved out of the active board')
    assert.equal(after.archived.some((task) => task.id === shipped.id), true)
    assert.deepEqual(after.stages.find((stage) => stage.code === develop.code).progress, { done: 1, total: 2 }, 'archiving delivered work must not reduce stage progress')
    assert.deepEqual(after.stages.find((stage) => stage.code === accept.code).progress, { done: 1, total: 1 })
    assert.deepEqual(after.milestones.find((milestone) => milestone.code === milestoneCode).progress, { done: 2, total: 3 }, 'milestone progress stays stable after archiving')

    await finish(pending.id)
    const completed = await getState(root, CONFIG, {})
    assert.deepEqual(completed.milestones.find((milestone) => milestone.code === milestoneCode).progress, { done: 3, total: 3 })
  })
})

test('cancelled leaf work is excluded from derived stage and milestone progress', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const created = await store.createMilestone({ name: '只计有效交付', stages: ['实现'] }, 'tester')
    const milestoneCode = created.result.milestone.code
    const stageCode = created.result.stages[0].code
    const done = await act(root, CONFIG, { action: 'create', title: '保留的完成项', stageCode, by: 'tester' }, 'tester')
    const dropped = await act(root, CONFIG, { action: 'create', title: '取消的旧路径', stageCode, by: 'tester' }, 'tester')
    const open = await act(root, CONFIG, { action: 'create', title: '仍在进行', stageCode, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: done.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: done.task.id, version: 'v1.0.0', evidence: '已验收', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: dropped.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'update', id: dropped.task.id, status: 'cancelled', force: true, by: 'tester' }, 'tester', { cwd: root })
    const state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((task) => task.id === open.task.id).status, 'open')
    assert.deepEqual(state.stages.find((stage) => stage.code === stageCode).progress, { done: 1, total: 2 })
    assert.deepEqual(state.milestones.find((milestone) => milestone.code === milestoneCode).progress, { done: 1, total: 2 })
  })
})
