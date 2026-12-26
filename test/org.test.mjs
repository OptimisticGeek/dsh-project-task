import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { orgStoreFor, initOrg, normalizeOrg } from '../lib/org.js'
import { tagStoreFor } from '../lib/tags.js'
import { TodoError } from '../lib/model.js'

const CONFIG = normalizeConfig({
  version: { auto: false, require: false },
})

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-org-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('milestone create keeps stages explicit and the default inbox deletable-safe', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const created = await store.createMilestone({ name: 'Q4', stages: ['调研', '实现'] }, 'tester')
    assert.equal(created.result.milestone.code, 'M-0001')
    assert.deepEqual(created.result.stages.map((stage) => stage.name), ['调研', '实现'])
    assert.equal(created.result.stages[0].status, 'active')
    assert.equal(created.result.stages[1].status, 'pending')

    // T-0386: no implicit「未分类」stage — a bare create has none; a missing
    // acceptance criteria set is a soft warning, never a block.
    const bare = await store.createMilestone({ name: '无阶段无标准' }, 'tester')
    assert.deepEqual(bare.result.stages, [])
    assert.match(bare.result.warning, /未填验收标准/)
    const ready = await store.createMilestone({ name: '有标准', acceptanceCriteria: ['标准一'] }, 'tester')
    assert.equal(ready.result.warning, '')

    await assert.rejects(store.deleteMilestone('default', {}, 'tester'), /默认里程碑/)
    await assert.rejects(store.deleteStage('default', {}, 'tester'), /默认阶段/)
  })
})

test('stage dependencies mark blocked_by_upstream but never block tasks', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const created = await store.createMilestone({ name: 'Q4', stages: ['调研', '实现'] }, 'tester')
    const [research, build] = created.result.stages
    await store.addStageDep(build.code, research.code, 'stage', '', 'tester')
    await act(root, CONFIG, { action: 'create', title: '实现任务', stageCode: build.code, by: 'tester' }, 'tester')

    const state = await getState(root, CONFIG, {})
    const stage = state.stages.find((entry) => entry.code === build.code)
    assert.equal(stage.effectiveStatus, 'blocked_by_upstream')
    const task = state.board.tasks.find((entry) => entry.title === '实现任务')
    assert.equal(task.isReady, true)
  })
})

test('milestone dependencies block org status and cycles are rejected', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const first = await store.createMilestone({ name: 'M1' }, 'tester')
    const second = await store.createMilestone({ name: 'M2' }, 'tester')
    await store.addMilestoneDep(second.result.milestone.code, first.result.milestone.code, '', 'tester')
    let state = await getState(root, CONFIG, {})
    assert.equal(state.milestones.find((entry) => entry.code === 'M-0002').effectiveStatus, 'blocked_by_upstream')

    await assert.rejects(
      store.addMilestoneDep(first.result.milestone.code, second.result.milestone.code, '', 'tester'),
      (error) => error instanceof TodoError && error.code === 'DEPENDENCY_CYCLE',
    )
    state = await getState(root, CONFIG, {})
    assert.equal(state.milestones.find((entry) => entry.code === 'M-0001').dependsOnMilestone.length, 0)
  })
})

test('milestone acceptance fields round-trip and validate', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const created = await store.createMilestone(
      { name: '结构化', acceptanceCriteria: ['标准一', '标准二'], deliverable: '交付物X', acceptMode: 'user', reason: '合同阶段' },
      'tester',
    )
    const milestone = created.result.milestone
    assert.deepEqual(milestone.acceptanceCriteria, ['标准一', '标准二'])
    assert.equal(milestone.deliverable, '交付物X')
    assert.equal(milestone.acceptMode, 'user')
    assert.equal(milestone.reason, '合同阶段')

    // Criteria also accept a delimited string (service payloads may carry one).
    const updated = await store.updateMilestone(milestone.code, { acceptanceCriteria: '新标准A，新标准B' }, 'tester')
    assert.deepEqual(updated.result.milestone.acceptanceCriteria, ['新标准A', '新标准B'])
    await assert.rejects(store.updateMilestone(milestone.code, { acceptMode: 'boss' }, 'tester'), /验收方式非法/)
  })
})

test('milestone done requires evidence; user/customer modes require sign-off', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const created = await store.createMilestone({ name: '需验收', acceptanceCriteria: ['标准一'] }, 'tester')
    const code = created.result.milestone.code

    await assert.rejects(
      store.updateMilestone(code, { status: 'done' }, 'tester'),
      (error) => error instanceof TodoError && error.code === 'INVALID' && /验收证据/.test(error.message),
    )

    const closed = await store.updateMilestone(code, { status: 'done', evidence: '真实交付物+验证方式' }, 'tester')
    assert.equal(closed.result.milestone.status, 'done')
    assert.equal(closed.result.milestone.doneEvidence, '真实交付物+验证方式')
    assert.equal(closed.result.milestone.acceptedBy, 'tester')
    assert.ok(closed.result.milestone.acceptedAt)

    // user/customer sign-off modes: evidence alone is not enough.
    const signed = await store.createMilestone({ name: '客户验收', acceptMode: 'customer' }, 'tester')
    const signedCode = signed.result.milestone.code
    await assert.rejects(
      store.updateMilestone(signedCode, { status: 'done', evidence: '交付了' }, 'tester'),
      (error) => error instanceof TodoError && /签收凭证/.test(error.message),
    )
    const closedSigned = await store.updateMilestone(signedCode, { status: 'done', evidence: '交付了', signOff: '老板 2026-12-26 确认通过' }, 'tester')
    assert.equal(closedSigned.result.milestone.status, 'done')
    assert.equal(closedSigned.result.milestone.signOff, '老板 2026-12-26 确认通过')
  })
})

test('legacy org documents normalize with acceptance-field defaults', () => {
  const normalized = normalizeOrg({
    version: 1,
    revision: 0,
    milestones: [
      { code: 'default', name: '默认' },
      { code: 'M-0009', name: '旧里程碑', status: 'active' },
    ],
    stages: [{ code: 'default', milestoneCode: 'default' }],
  })
  const old = normalized.milestones.find((entry) => entry.code === 'M-0009')
  assert.deepEqual(old.acceptanceCriteria, [])
  assert.equal(old.deliverable, '')
  assert.equal(old.acceptMode, 'self')
  assert.equal(old.reason, '')
  assert.equal(old.doneEvidence, '')
  assert.equal(old.signOff, '')
  assert.equal(old.acceptedAt, null)
  assert.equal(old.acceptedBy, '')
})

test('awaitingAcceptance derives when every leaf task is done but the milestone stays active', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    const created = await store.createMilestone({ name: '待验收', acceptanceCriteria: ['标准一'] }, 'tester')
    const milestoneCode = created.result.milestone.code
    const stageCreated = await store.createStage({ milestoneCode, name: '实现' }, 'tester')
    const stageCode = stageCreated.result.stage.code
    await act(root, CONFIG, { action: 'create', title: '任务一', stageCode, by: 'tester' }, 'tester')

    let state = await getState(root, CONFIG, {})
    const taskId = state.board.tasks.find((entry) => entry.title === '任务一').id
    assert.equal(state.milestones.find((entry) => entry.code === milestoneCode).awaitingAcceptance, false)

    await act(root, CONFIG, { action: 'start', id: taskId, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: taskId, evidence: '交付了', version: 'v-test', by: 'tester' }, 'tester')

    // All tasks done, milestone still active → the acceptance event is missing.
    state = await getState(root, CONFIG, {})
    assert.equal(state.milestones.find((entry) => entry.code === milestoneCode).awaitingAcceptance, true)

    // A new open task clears the gap; closing the milestone clears the flag.
    await act(root, CONFIG, { action: 'create', title: '任务二', stageCode, by: 'tester' }, 'tester')
    state = await getState(root, CONFIG, {})
    assert.equal(state.milestones.find((entry) => entry.code === milestoneCode).awaitingAcceptance, false)

    await store.updateMilestone(milestoneCode, { status: 'done', evidence: '验收通过' }, 'tester')
    state = await getState(root, CONFIG, {})
    const closed = state.milestones.find((entry) => entry.code === milestoneCode)
    assert.equal(closed.status, 'done')
    assert.equal(closed.awaitingAcceptance, false)
  })
})
