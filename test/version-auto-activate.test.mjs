import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('starting a task in a planning version auto-activates it; a closed active version becomes released, an unfinished one blocks the start', async () => {
  const world = await makeWorld()
  try {
    const root = await initProject(world, 'auto-activate-planning')
    const run = (args) => runCli(world, root, [...args, '--by', 'tester', '--json'])
    ok(run(['version', 'create', 'v1.0.0', '--name', '当前版本', '--description', '目标/范围/验收口径', '--activate']), 'create v1 active')
    const m1 = ok(run(['milestone', 'create', '--name', '里程碑一', '--description', '目标', '--deliverable', '交付物']), 'm1').milestone
    const a = ok(run(['create', '--title', '当前版本任务', '--milestone', m1.code]), 'create a').task.id
    ok(run(['version', 'create', 'v2.0.0', '--name', '下一版本', '--description', '目标/范围/验收口径']), 'create v2 planning')
    const m2 = ok(run(['milestone', 'create', '--name', '里程碑二', '--version', 'v2.0.0', '--description', '目标', '--deliverable', '交付物']), 'm2').milestone
    const b = ok(run(['create', '--title', '下一版本任务', '--milestone', m2.code]), 'create b').task.id

    // v1.0.0 is still active and has unfinished work -> starting v2.0.0's task is refused, nothing changes.
    const refused = run(['start', b])
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr + refused.stdout, /尚未收口|未完成任务/, 'the refusal names the unfinished active version')
    assert.match(refused.stderr + refused.stdout, /v1\.0\.0/)
    let versions = ok(run(['version', 'list']), 'list after refusal').versions
    assert.equal(versions.find((v) => v.code === 'v2.0.0').status, 'planning')
    assert.equal(versions.find((v) => v.code === 'v1.0.0').status, 'active')
    let tasks = ok(run(['list', '--all']), 'list after refusal').tasks
    assert.equal(tasks.find((t) => t.id === b).status, 'open', 'the refused start did not write doing')

    // Close v1.0.0: finish its task and accept its milestone.
    ok(run(['start', a]), 'start a')
    ok(run(['done', a, '--evidence', '完成并验证', '--version', 'v1.0.0']), 'done a')
    // Still not closed: milestone m1 has not been accepted yet.
    const stillRefused = run(['start', b])
    assert.notEqual(stillRefused.status, 0)
    assert.match(stillRefused.stderr + stillRefused.stdout, /未验收里程碑/)
    ok(run(['milestone', 'update', m1.code, '--status', 'done', '--evidence', '对照标准验收通过']), 'accept m1')

    const started = ok(run(['start', b]), 'start b after v1 closed')
    assert.equal(started.versionActivation.activated, 'v2.0.0')
    assert.equal(started.versionActivation.released, 'v1.0.0')
    assert.match(started.message, /已自动激活版本 v2\.0\.0/)
    versions = ok(run(['version', 'list']), 'list after auto activation').versions
    const v1 = versions.find((v) => v.code === 'v1.0.0')
    const v2 = versions.find((v) => v.code === 'v2.0.0')
    assert.equal(v1.status, 'released', 'the closed previous active version becomes released')
    assert.ok(v1.releasedAt, 'releasedAt is recorded')
    assert.equal(v2.status, 'active')
    assert.ok(v2.activatedAt)
    assert.equal(versions.length, 2, 'auto-activation never creates a version')
    tasks = ok(run(['list', '--all']), 'list after activation').tasks
    assert.equal(tasks.find((t) => t.id === b).status, 'doing')

    // A released version is never auto-reactivated: a new task under v1.0.0 can start, but active stays v2.0.0.
    const c = ok(run(['create', '--title', '旧版本补记任务', '--milestone', m1.code]), 'create c under released version').task.id
    const cStart = ok(run(['start', c]), 'start c in released version')
    assert.equal(cStart.versionActivation, undefined)
    versions = ok(run(['version', 'list']), 'list after released-version start').versions
    assert.equal(versions.find((v) => v.code === 'v2.0.0').status, 'active')
    assert.equal(versions.find((v) => v.code === 'v1.0.0').status, 'released')
  } finally {
    await cleanupWorld(world)
  }
})

test('no active version: the first start activates the existing planning version; pool tasks never trigger activation', async () => {
  const world = await makeWorld()
  try {
    const root = await initProject(world, 'auto-activate-none')
    const run = (args) => runCli(world, root, [...args, '--by', 'tester', '--json'])
    ok(run(['version', 'create', 'v1.0.0', '--name', '规划版本', '--description', '目标/范围/验收口径']), 'create planning version')
    const m = ok(run(['milestone', 'create', '--name', '里程碑', '--version', 'v1.0.0', '--description', '目标', '--deliverable', '交付物']), 'milestone').milestone
    const pool = ok(run(['create', '--title', '需求池想法']), 'pool task').task.id
    const poolStart = ok(run(['start', pool]), 'start pool task')
    assert.equal(poolStart.versionActivation, undefined)
    let versions = ok(run(['version', 'list']), 'list before').versions
    assert.equal(versions.find((v) => v.code === 'v1.0.0').status, 'planning', 'pool tasks do not activate a version')

    const t = ok(run(['create', '--title', '规划版本任务', '--milestone', m.code]), 'create task').task.id
    const started = ok(run(['start', t]), 'start task in planning version')
    assert.equal(started.versionActivation.activated, 'v1.0.0')
    assert.equal(started.versionActivation.released, null)
    versions = ok(run(['version', 'list']), 'list after').versions
    assert.equal(versions.find((v) => v.code === 'v1.0.0').status, 'active')
    assert.equal(versions.length, 1, 'no version was created by auto-activation')
  } finally {
    await cleanupWorld(world)
  }
})
