import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  BUILTIN_PROFILES, FIXED_BOUNDARIES, PERMISSION_ITEMS, allProfiles, defineGear,
  emptyPolicy, normalizeLimits, normalizePermissions, projectPolicy, readPolicy, removeGear,
  saveProjectDefault, saveTaskModeSettings, mayDo,
} from '../lib/leader-policy.js'

async function withFile(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ptask-leader-policy-'))
  try { await run(path.join(dir, 'policy.json')) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('built-in gears have concrete names and cover every permission atom', () => {
  assert.deepEqual(Object.values(BUILTIN_PROFILES).map((gear) => gear.name), [
    '照计划执行', '自选里程碑推进', '自主规划里程碑', '按结果自主推进',
  ])
  for (const gear of Object.values(BUILTIN_PROFILES)) {
    assert.deepEqual(Object.keys(gear.permissions).sort(), Object.keys(PERMISSION_ITEMS).sort())
    assert.ok(gear.limits.stopAfter)
  }
  assert.ok(FIXED_BOUNDARIES.some((text) => text.includes('最终目标')))
})

test('plugin settings atomically save gear, limits, fine permissions and SuperAgent policy', async () => {
  await withFile(async (file) => {
    const initial = await saveTaskModeSettings('/projects/a', {
      defaultProfile: 'milestone-chooser', limits: { maxParallel: 3, maxAttempts: 5 },
      permissions: { 'milestones.structure': 'self', 'approach.shared': 'notify' },
      superAgent: { enabled: true, onFailure: 'continue' },
    }, file, { customId: 'project-1', customName: '项目自定义档位' })
    assert.equal(initial.defaultProfile, 'project-1')
    assert.equal(initial.profile.name, '项目自定义档位')
    assert.equal(initial.permissions['milestones.select'], 'self', 'inherited from chosen built-in gear')
    assert.equal(initial.permissions['milestones.structure'], 'self')
    assert.equal(initial.permissions['approach.shared'], 'notify')
    assert.equal(initial.permissions['scope.adjust'], 'ask', 'unspecified atoms remain ask')
    assert.equal(initial.limits.maxParallel, 3)
    assert.equal(initial.limits.maxAttempts, 5)
    assert.equal(initial.limits.stopAfter, 'milestone')
    assert.equal(initial.limits.autoContinue, false)
    assert.equal(initial.superAgent.enabled, true)
    assert.equal(initial.superAgent.onFailure, 'continue')
    const again = await saveTaskModeSettings('/projects/a', { superAgent: { enabled: false } }, file, { customId: 'project-1' })
    assert.equal(again.superAgent.enabled, false)
    assert.equal(again.superAgent.onFailure, 'continue', 'partial SuperAgent update keeps other values')
    assert.equal(again.limits.maxParallel, 3, 'parallel limit lives only in limits')
    assert.equal(again.defaultProfile, 'project-1', 'saving SuperAgent alone keeps gear')
    await assert.rejects(saveTaskModeSettings('/projects/a', { superAgent: { onFailure: 'explode' } }, file), (error) => error.code === 'INVALID')
    await assert.rejects(saveTaskModeSettings('/projects/a', { defaultProfile: 'missing', limits: { maxAttempts: 2 } }, file), (error) => error.code === 'NOT_FOUND')
    const fallback = await saveTaskModeSettings('/projects/a', { superAgent: { onFailure: 'fallback-current' } }, file)
    assert.equal(fallback.superAgent.onFailure, 'fallback-current')
    const onlySuper = await saveTaskModeSettings('/projects/b', { superAgent: { enabled: true } }, file)
    assert.equal(onlySuper.configured, false)
    assert.equal(onlySuper.superAgent.enabled, true)
    assert.equal(normalizeLimits({ stopAfter: 'goal', autoContinue: true }).autoContinue, false, 'goal boundary always stops')
    assert.deepEqual(normalizeLimits({ stopAfter: 'task', autoContinue: true, maxParallelTasks: 2, waitAtCheckpoint: false, maxRounds: 99 }), { stopAfter: 'task', autoContinue: true, maxParallel: 2 })
    assert.equal('cleanupWorktrees' in projectPolicy('/projects/a', { file }).superAgent, false)
    assert.equal('autoMerge' in projectPolicy('/projects/a', { file }).superAgent, false)
  })
})

test('project default is isolated, validated and does not start a run', async () => {
  await withFile(async (file) => {
    const first = await saveProjectDefault('/projects/a', 'milestone-chooser', {}, file)
    assert.equal(first.defaultProfile, 'milestone-chooser')
    assert.match(first.notice, /不会自动开工/)
    await saveProjectDefault('/projects/b', 'plan-follower', { limits: { maxParallel: 1, stopAfter: 'task' } }, file)
    assert.equal(projectPolicy('/projects/a', { file }).profile.name, '自选里程碑推进')
    assert.equal(projectPolicy('/projects/b', { file }).profile.name, '照计划执行')
    assert.equal(projectPolicy('/projects/c', { file }).configured, false)
    await assert.rejects(saveProjectDefault('/projects/a', 'no-such-gear', {}, file), (error) => error.code === 'NOT_FOUND')
    assert.throws(() => normalizeLimits({ stopAfter: 'forever' }), (error) => error.code === 'INVALID')
    assert.throws(() => normalizePermissions({ 'root.everything': 'self' }), (error) => error.code === 'INVALID')
    assert.throws(() => normalizeLimits({ maxAttempts: 0 }), (error) => error.code === 'INVALID')
  })
})

test('custom gear combines fine permissions and limits with a built-in as template', async () => {
  await withFile(async (file) => {
    const base = readPolicy(file)
    const made = await defineGear(base, 'fast-prototype', {
      from: 'milestone-chooser', name: '快速原型',
      permissions: { 'milestones.structure': 'self', 'approach.shared': 'ask' },
      limits: { maxParallel: 2, maxAttempts: 4 },
    }, file)
    assert.equal(made.result.profile.name, '快速原型')
    assert.equal(made.result.profile.permissions['milestones.select'], 'self')
    assert.equal(made.result.profile.permissions['milestones.structure'], 'self')
    assert.equal(made.result.profile.permissions['approach.shared'], 'ask')
    assert.equal(made.result.profile.limits.stopAfter, 'milestone')
    assert.equal(made.result.profile.limits.maxParallel, 2)
    assert.equal(made.result.profile.limits.maxAttempts, 4)
    await saveProjectDefault('/projects/a', 'fast-prototype', {}, file)
    await assert.rejects(removeGear(readPolicy(file), 'fast-prototype', file), (error) => error.code === 'CONFLICT')
    const policy = readPolicy(file)
    assert.equal(allProfiles(policy)['fast-prototype'].builtin, false)
    await saveProjectDefault('/projects/a', 'milestone-chooser', {}, file)
    await removeGear(readPolicy(file), 'fast-prototype', file)
    assert.equal(allProfiles(readPolicy(file))['fast-prototype'], undefined)
    await assert.rejects(defineGear(emptyPolicy(), 'fast-prototype', { from: 'milestone-chooser', name: '快速原型', permissions: { 'milestones.select': 'always' } }, file), (error) => error.code === 'INVALID')
    assert.equal(mayDo(BUILTIN_PROFILES['plan-follower'].permissions, 'milestones.structure'), 'ask')
  })
})

test('switching to a stricter gear resets limits and partial custom updates stay complete', async () => {
  await withFile(async (file) => {
    await saveProjectDefault('/projects/a', 'milestone-planner', {}, file)
    const original = projectPolicy('/projects/a', { file })
    assert.equal(original.limits.autoContinue, true)
    assert.equal(original.limits.stopAfter, 'milestone')
    const switched = await saveProjectDefault('/projects/a', 'plan-follower', { limits: { maxAttempts: 4 } }, file)
    assert.equal(switched.limits.stopAfter, 'task')
    assert.equal(switched.limits.autoContinue, false, 'stricter gear does not inherit broader continuation')
    assert.equal(switched.limits.maxAttempts, 4)
    const policy = readPolicy(file)
    await defineGear(policy, 'minimal-custom', { name: '只读规划', permissions: { 'milestones.select': 'self' } }, file)
    let project = projectPolicy('/projects/a', { file })
    const custom = (await import('../lib/leader-policy.js')).allProfiles(readPolicy(file))['minimal-custom']
    assert.equal(custom.permissions['milestones.select'], 'self')
    assert.equal(custom.permissions['tasks.start'], 'ask')
    assert.equal(custom.permissions['scope.adjust'], 'ask')
    assert.equal(Object.keys(custom.permissions).length, Object.keys(PERMISSION_ITEMS).length)
    const next = readPolicy(file)
    next.projects['/projects/a'].defaultProfile = 'milestone-chooser'
    await import('node:fs/promises').then(({ writeFile }) => writeFile(file, JSON.stringify(next)))
    await defineGear(next, 'minimal-custom', { permissions: { 'tasks.start': 'self' }, limits: { maxAttempts: 5 } }, file)
    const updated = (await import('../lib/leader-policy.js')).allProfiles(readPolicy(file))['minimal-custom']
    assert.equal(updated.name, '只读规划')
    assert.equal(updated.permissions['milestones.select'], 'self')
    assert.equal(updated.permissions['tasks.start'], 'self')
    assert.equal(updated.permissions['scope.adjust'], 'ask')
    assert.equal(updated.limits.maxAttempts, 5)
  })
})

test('legacy conflicting limits and SuperAgent parallelism migrate into canonical keys', async () => {
  await withFile(async (file) => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, JSON.stringify({ version: 1, gears: {}, projects: { '/legacy': {
      defaultProfile: 'milestone-planner',
      limits: { stopAfter: 'milestone', autoContinue: false, waitAtCheckpoint: false, maxParallelTasks: 1, maxAttempts: 3, maxRounds: 4 },
      superAgent: { enabled: true, maxParallelMainSessions: 3, autoMerge: false, cleanupWorktrees: true, onFailure: 'pause' },

    } } }))
    const migrated = projectPolicy('/legacy', { file })
    assert.deepEqual(migrated.limits, { stopAfter: 'milestone', autoContinue: false, maxParallel: 3, maxAttempts: 3 })
    assert.equal('waitAtCheckpoint' in migrated.limits, false); assert.equal('maxRounds' in migrated.limits, false)
    assert.deepEqual(migrated.superAgent, { enabled: true, onFailure: 'pause' })
    await saveProjectDefault('/legacy', 'milestone-planner', {}, file)
    const raw = JSON.parse(await import('node:fs').then(({ readFileSync }) => readFileSync(file, 'utf8')))
    assert.deepEqual(Object.keys(raw.projects['/legacy'].limits).sort(), ['autoContinue', 'maxAttempts', 'maxParallel', 'stopAfter'])
    assert.equal('maxParallelMainSessions' in raw.projects['/legacy'].superAgent, false)
  })
})
