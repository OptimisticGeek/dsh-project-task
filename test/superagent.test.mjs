import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act } from '../lib/service.js'
import { saveTaskModeSettings } from '../lib/leader-policy.js'
import { dispatchTask, startDispatch, reportDispatch, collectDispatch, fallbackDispatch, superagentStatus } from '../lib/superagent.js'
import { recordTaskWorktree, recordTaskMerged } from '../lib/worktrees.js'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const CONFIG = { batch: { claimLimit: 3 }, history: { enabled: true }, version: { auto: false, require: false, gitDir: '' }, context: { maxDecisions: 50, maxOpenLoops: 20 } }

test('SuperAgent dispatches independent main-session assignments with capacity, reports and integration', { skip: !HAS_GIT }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-superagent-'))
  const root = path.join(base, 'repo')
  const policyFile = path.join(base, 'policy.json')
  const stateFile = path.join(base, 'dispatch.json')
  const trees = path.join(base, 'trees')
  // One coherent world: the in-process act() calls (done gate reads the dispatch
  // ledger to honour the SuperAgent merge obligation) must see the same state
  // file the lib functions and the CLI write to.
  const previousState = process.env.PTASK_SUPERAGENT_STATE
  process.env.PTASK_SUPERAGENT_STATE = stateFile
  try {
    const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim()
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', root], { windowsHide: true })
    git(root, 'config', 'user.email', 'test@example.com'); git(root, 'config', 'user.name', 'Tester')
    writeFileSync(path.join(root, 'README.md'), 'base\n'); git(root, 'add', 'README.md'); git(root, 'commit', '--quiet', '-m', 'init')
    const make = async (title) => (await act(root, CONFIG, { action: 'create', title, priority: 'P1', by: 'Tester' }, 'Tester', { cwd: root })).task
    const a = await make('parallel frontend'), b = await make('parallel backend'), c = await make('later integration')
    const configured = await saveTaskModeSettings(root, { defaultProfile: 'milestone-chooser', limits: { maxParallel: 2 }, superAgent: { enabled: true, autoMerge: true, cleanupWorktrees: true, onFailure: 'pause' } }, policyFile, { customId: 'project-1' })
    assert.equal(configured.superAgent.enabled, true)
    assert.equal(configured.limits.maxParallel, 2)
    assert.equal(configured.superAgent.maxParallelMainSessions, undefined)
    const opts = { stateFile, policyFile, dir: trees, by: 'Tester' }
    const da = await dispatchTask(root, CONFIG, a.id, opts)
    const db = await dispatchTask(root, CONFIG, b.id, opts)
    assert.equal(da.dispatch.id, 'SA-0001'); assert.equal(db.dispatch.id, 'SA-0002')
    assert.equal(da.capacity.used, 1); assert.equal(db.capacity.max, 2)
    assert.notEqual(da.dispatch.branch, db.dispatch.branch); assert.notEqual(da.dispatch.worktreePath, db.dispatch.worktreePath)
    assert.match(da.assignment, /独立工作目录/); assert.match(da.assignment, /superagent report SA-0001/)
    assert.equal(da.gitAction.kind, 'create-worktree'); assert.equal(existsSync(da.dispatch.worktreePath), false, 'dispatch only plans; Agent still has to run git')
    for (const [task, dispatch] of [[a, da], [b, db]]) {
      git(root, 'worktree', 'add', '-b', dispatch.dispatch.branch, dispatch.dispatch.worktreePath, 'main')
      await recordTaskWorktree(root, CONFIG, task.id, { branch: dispatch.dispatch.branch, path: dispatch.dispatch.worktreePath, base: 'main' })
    }
    await assert.rejects(dispatchTask(root, CONFIG, c.id, opts), (error) => error.code === 'CAPACITY')
    await startDispatch(da.dispatch.id, { sessionId: 'main-A', stateFile }); await startDispatch(db.dispatch.id, { sessionId: 'main-B', stateFile })
    writeFileSync(path.join(da.dispatch.worktreePath, 'front.txt'), 'front\n'); git(da.dispatch.worktreePath, 'add', 'front.txt'); git(da.dispatch.worktreePath, 'commit', '--quiet', '-m', 'front')
    writeFileSync(path.join(db.dispatch.worktreePath, 'back.txt'), 'back\n'); git(db.dispatch.worktreePath, 'add', 'back.txt'); git(db.dispatch.worktreePath, 'commit', '--quiet', '-m', 'back')
    assert.equal(existsSync(path.join(root, 'front.txt')), false); assert.equal(existsSync(path.join(da.dispatch.worktreePath, 'back.txt')), false)
    for (const [task, dispatch] of [[a, da], [b, db]]) {
      await act(root, CONFIG, { action: 'start', id: task.id, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: dispatch.dispatch.worktreePath })
      await act(root, CONFIG, { action: 'done', id: task.id, by: 'Tester', person: 'Tester', evidence: `${task.title} verified in isolated worktree` }, 'Tester', { cwd: dispatch.dispatch.worktreePath })
    }
    await reportDispatch(da.dispatch.id, { status: 'ready', summary: 'frontend verified', stateFile })
    await reportDispatch(db.dispatch.id, { status: 'ready', summary: 'backend verified', stateFile })
    const planned = await collectDispatch(root, CONFIG, da.dispatch.id, { stateFile, policyFile })
    assert.equal(planned.ok, true); assert.equal(planned.dispatch.status, 'awaiting_merge'); assert.equal(planned.gitAction.kind, 'merge-and-cleanup')
    assert.equal(existsSync(path.join(root, 'front.txt')), false, 'collect never runs git merge itself')
    let ca, cb
    for (const dispatch of [da.dispatch, db.dispatch]) {
      git(root, 'merge', '--no-ff', '--no-edit', '-m', `merge ${dispatch.id}`, dispatch.branch)
      const commit = git(root, 'rev-parse', 'HEAD')
      git(root, 'worktree', 'remove', dispatch.worktreePath); git(root, 'branch', '-d', dispatch.branch)
      await recordTaskMerged(root, CONFIG, dispatch.taskId, { into: 'main', commit, worktreeRemoved: true, branchDeleted: true })
      const collected = await collectDispatch(root, CONFIG, dispatch.id, { stateFile, policyFile, commit })
      assert.equal(collected.ok, true); assert.equal(collected.dispatch.status, 'merged')
      if (dispatch.id === da.dispatch.id) ca = collected; else cb = collected
    }
    assert.ok(existsSync(path.join(root, 'front.txt'))); assert.ok(existsSync(path.join(root, 'back.txt')))
    assert.equal(existsSync(da.dispatch.worktreePath), false); assert.equal(existsSync(db.dispatch.worktreePath), false)
    const status = await superagentStatus({ stateFile, root })
    assert.equal(status.counts.merged, 2)
    await saveTaskModeSettings(root, { superAgent: { enabled: false } }, policyFile)
    await assert.rejects(dispatchTask(root, CONFIG, c.id, opts), (error) => error.code === 'FORBIDDEN')
  } finally {
    if (previousState === undefined) delete process.env.PTASK_SUPERAGENT_STATE
    else process.env.PTASK_SUPERAGENT_STATE = previousState
    await rm(base, { recursive: true, force: true })
  }
})

test('fallback-current is gated by config and tells the current coordinator Session to take over without a new worktree', { skip: !HAS_GIT }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-sa-fallback-'))
  const root = path.join(base, 'repo')
  const policyFile = path.join(base, 'policy.json')
  const stateFile = path.join(base, 'dispatch.json')
  try {
    const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim()
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', root], { windowsHide: true })
    git(root, 'config', 'user.email', 'test@example.com'); git(root, 'config', 'user.name', 'Tester')
    writeFileSync(path.join(root, 'README.md'), 'base\n'); git(root, 'add', 'README.md'); git(root, 'commit', '--quiet', '-m', 'init')
    const task = (await act(root, CONFIG, { action: 'create', title: 'fallback task', by: 'Tester' }, 'Tester', { cwd: root })).task
    await saveTaskModeSettings(root, { defaultProfile: 'plan-follower', superAgent: { enabled: true, onFailure: 'pause', autoMerge: false } }, policyFile)
    const queued = await dispatchTask(root, CONFIG, task.id, { stateFile, policyFile, dir: path.join(base, 'trees'), by: 'Tester' })
    await assert.rejects(fallbackDispatch(queued.dispatch.id, { stateFile, policyFile, reason: 'git worktree add failed' }), (error) => error.code === 'FORBIDDEN')
    await saveTaskModeSettings(root, { superAgent: { onFailure: 'fallback-current' } }, policyFile)
    const result = await fallbackDispatch(queued.dispatch.id, { stateFile, policyFile, reason: 'git worktree add failed' })
    assert.equal(result.ok, true); assert.equal(result.dispatch.status, 'fallback_current')
    assert.match(result.instruction, /当前协调主会话直接接手/); assert.match(result.instruction, /ptask start T-0001/)
    const status = await superagentStatus({ stateFile })
    assert.equal(status.dispatches[0].status, 'fallback_current')
    assert.equal(existsSync(path.join(base, 'trees', task.id)), false)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
