import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act } from '../lib/service.js'
import { saveTaskModeSettings } from '../lib/leader-policy.js'
import { dispatchTask, startDispatch, reportDispatch, collectDispatch, fallbackDispatch, superagentStatus } from '../lib/superagent.js'

const CONFIG = { batch: { claimLimit: 3 }, history: { enabled: true }, version: { auto: false, require: false, gitDir: '' }, context: { maxDecisions: 50, maxOpenLoops: 20 } }

test('SuperAgent dispatches independent assignments, enforces capacity, reports and collects without Git bookkeeping', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-superagent-'))
  const root = path.join(base, 'repo')
  const policyFile = path.join(base, 'policy.json')
  const stateFile = path.join(base, 'dispatch.json')
  try {
    const make = async (title) => (await act(root, CONFIG, { action: 'create', title, priority: 'P1', by: 'Tester' }, 'Tester', { cwd: root })).task
    const a = await make('parallel frontend')
    const b = await make('parallel backend')
    const c = await make('later integration')
    const configured = await saveTaskModeSettings(root, { defaultProfile: 'milestone-chooser', limits: { maxParallel: 2 }, superAgent: { enabled: true, onFailure: 'pause' } }, policyFile, { customId: 'project-1' })
    assert.equal(configured.superAgent.enabled, true)
    assert.equal(configured.limits.maxParallel, 2)
    assert.equal('autoMerge' in configured.superAgent, false)
    assert.equal('cleanupWorktrees' in configured.superAgent, false)
    const opts = { stateFile, policyFile, by: 'Tester' }
    const da = await dispatchTask(root, CONFIG, a.id, opts)
    const db = await dispatchTask(root, CONFIG, b.id, opts)
    assert.equal(da.dispatch.id, 'SA-0001')
    assert.equal(db.dispatch.id, 'SA-0002')
    assert.equal(da.capacity.used, 1)
    assert.equal(db.capacity.max, 2)
    assert.equal('branch' in da.dispatch, false)
    assert.equal('worktreePath' in da.dispatch, false)
    assert.match(da.assignment, /ptask task start T-0001/)
    await assert.rejects(dispatchTask(root, CONFIG, c.id, opts), (error) => error.code === 'CAPACITY')

    await startDispatch(da.dispatch.id, { sessionId: 'main-A', stateFile })
    await startDispatch(db.dispatch.id, { sessionId: 'main-B', stateFile })
    for (const [task, dispatch] of [[a, da], [b, db]]) {
      await act(root, CONFIG, { action: 'start', id: task.id, by: 'Tester', person: 'Tester', session: dispatch.dispatch.ownerSession }, 'Tester', { cwd: root })
      await act(root, CONFIG, { action: 'done', id: task.id, by: 'Tester', person: 'Tester', session: dispatch.dispatch.ownerSession, evidence: `${task.title} verified` }, 'Tester', { cwd: root })
    }
    await reportDispatch(da.dispatch.id, { status: 'ready', summary: 'frontend verified', stateFile })
    await reportDispatch(db.dispatch.id, { status: 'ready', summary: 'backend verified', stateFile })
    const ca = await collectDispatch(root, CONFIG, da.dispatch.id, { stateFile })
    const cb = await collectDispatch(root, CONFIG, db.dispatch.id, { stateFile })
    assert.equal(ca.dispatch.status, 'collected')
    assert.equal(cb.dispatch.status, 'collected')
    const status = await superagentStatus({ stateFile, root })
    assert.equal(status.counts.collected, 2)
    await saveTaskModeSettings(root, { superAgent: { enabled: false } }, policyFile)
    await assert.rejects(dispatchTask(root, CONFIG, c.id, opts), (error) => error.code === 'FORBIDDEN')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('fallback-current is gated by config and tells the current coordinator Session to take over', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-sa-fallback-'))
  const root = path.join(base, 'repo')
  const policyFile = path.join(base, 'policy.json')
  const stateFile = path.join(base, 'dispatch.json')
  try {
    const task = (await act(root, CONFIG, { action: 'create', title: 'fallback task', by: 'Tester' }, 'Tester', { cwd: root })).task
    await saveTaskModeSettings(root, { defaultProfile: 'plan-follower', superAgent: { enabled: true, onFailure: 'pause' } }, policyFile)
    const queued = await dispatchTask(root, CONFIG, task.id, { stateFile, policyFile, by: 'Tester' })
    await assert.rejects(fallbackDispatch(queued.dispatch.id, { stateFile, policyFile, reason: 'worker unavailable' }), (error) => error.code === 'FORBIDDEN')
    await saveTaskModeSettings(root, { superAgent: { onFailure: 'fallback-current' } }, policyFile)
    const result = await fallbackDispatch(queued.dispatch.id, { stateFile, policyFile, reason: 'worker unavailable' })
    assert.equal(result.dispatch.status, 'fallback_current')
    assert.match(result.instruction, /当前协调主会话直接接手/)
    assert.match(result.instruction, /ptask task start T-0001/)
    const status = await superagentStatus({ stateFile })
    assert.equal(status.dispatches[0].status, 'fallback_current')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
