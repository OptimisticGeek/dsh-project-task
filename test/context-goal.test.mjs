/**
 * T-0318: context.goal had a fully wired read side (brief, view, doctor,
 * detail, transfer, start-brief nextStep) but zero write entries —
 * `create --goal` was silently ignored, `note goal` was INVALID, and the
 * start brief dead-ended with 「补充 context.goal 后再开始」 while doctor
 * warned about a 100% missing rate on real boards (371/371 tasks).
 *
 * Now:
 * - note goal / create --goal / update --goal all write the same field;
 *   --clear (note) and empty string (update) clear it;
 * - nextStep falls back through progress → task description → title instead
 *   of dead-ending (goal stays optional);
 * - doctor only warns when a project actually uses goal and active tasks miss
 *   it; an unused field is neutral, not a permanent alarm.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-goal-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: 'goal-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('note goal sets, overwrites, shows and clears context.goal', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '目标任务']).data.task.id

    // Neither text nor --clear → INVALID, nothing written.
    const invalid = run(root, ['note', 'goal', id])
    assert.equal(invalid.status, 5)
    assert.match(invalid.stderr, /note goal 需要目标文本/)
    assert.equal(json(root, ['show', id]).data.goal, null)

    const set = json(root, ['note', 'goal', id, '交付可验收的 CLI'])
    assert.equal(set.status, 0, set.stderr)
    assert.equal(set.data.goal, '交付可验收的 CLI')

    // Read side reflects it: show brief + note get.
    assert.equal(json(root, ['show', id]).data.goal, '交付可验收的 CLI')
    assert.match(run(root, ['note', 'get', id]).stdout, /目标：交付可验收的 CLI/)

    // Overwrite, then clear.
    assert.equal(json(root, ['note', 'goal', id, '新目标']).data.goal, '新目标')
    const cleared = json(root, ['note', 'goal', id, '--clear'])
    assert.equal(cleared.status, 0, cleared.stderr)
    assert.equal(cleared.data.goal, null)
    assert.equal(json(root, ['show', id]).data.goal, null)
  })
})

test('create --goal and update --goal write the same field', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['create', '--title', '建单带目标', '--goal', '创建即有目标'])
    assert.equal(created.status, 0, created.stderr)
    assert.equal(created.data.task.context.goal, '创建即有目标')
    const id = created.data.task.id

    const updated = json(root, ['update', id, '--goal', '更新后的目标'])
    assert.equal(updated.status, 0, updated.stderr)
    assert.equal(json(root, ['show', id]).data.goal, '更新后的目标')

    // Empty string clears, same as note goal --clear.
    json(root, ['update', id, '--goal', ''])
    assert.equal(json(root, ['show', id]).data.goal, null)

    // The no-field error now names --goal among the editable fields.
    const none = run(root, ['update', id])
    assert.equal(none.status, 5)
    assert.match(none.stderr, /--goal/)
  })
})

test('start brief nextStep falls back instead of dead-ending on a missing goal', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    // Notes present → point at the description, name the optional enrichment.
    const withNotes = json(root, ['create', '--title', '描述任务', '--notes', '实现 X 并验证 Y']).data.task.id
    const started1 = json(root, ['start', withNotes])
    assert.equal(started1.status, 0, started1.stderr)
    assert.match(started1.data.brief.nextStep, /按任务描述推进/)
    assert.match(started1.data.brief.nextStep, /note goal/)
    assert.doesNotMatch(started1.data.brief.nextStep, /补充 context\.goal 后再开始/)

    // Progress present (no goal) → resume from progress.
    const withProgress = json(root, ['create', '--title', '进度任务']).data.task.id
    assert.equal(run(root, ['note', 'progress', withProgress, '已完成一半']).status, 0)
    const started2 = json(root, ['start', withProgress])
    assert.match(started2.data.brief.nextStep, /从已有进度继续/)

    // Goal present → goal still wins as the direction.
    const withGoal = json(root, ['create', '--title', '目标任务', '--goal', '按目标走']).data.task.id
    const started3 = json(root, ['start', withGoal])
    assert.match(started3.data.brief.nextStep, /按目标推进：按目标走/)

    // Bare task → title-based, still actionable.
    const bare = json(root, ['create', '--title', '裸任务']).data.task.id
    const started4 = json(root, ['start', bare])
    assert.match(started4.data.brief.nextStep, /按任务标题推进/)
    assert.match(started4.data.brief.nextStep, /note goal/)
  })
})

test('doctor context check is denoised: unused goal is neutral, inconsistent usage warns', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    // Fresh project, no goals anywhere → ok with neutral guidance (no 100% alarm).
    const doctor1 = json(root, ['doctor'])
    assert.equal(doctor1.status, 0, doctor1.stderr)
    const ctx1 = doctor1.data.checks.find((check) => check.name === 'context')
    assert.equal(ctx1.status, 'ok')
    assert.match(ctx1.detail, /未使用 context\.goal/)

    // One task uses goal, an active task does not → warn (inconsistent usage).
    const a = json(root, ['create', '--title', '有目标任务', '--goal', '目标 A']).data.task.id
    json(root, ['create', '--title', '无目标活跃任务'])
    const doctor2 = json(root, ['doctor'])
    const ctx2 = doctor2.data.checks.find((check) => check.name === 'context')
    assert.equal(ctx2.status, 'warn')
    assert.match(ctx2.detail, /目标缺失率/)
    assert.match(ctx2.detail, /note goal/)

    // Clear the only goal → neutral again.
    json(root, ['note', 'goal', a, '--clear'])
    const doctor3 = json(root, ['doctor'])
    const ctx3 = doctor3.data.checks.find((check) => check.name === 'context')
    assert.equal(ctx3.status, 'ok')
    assert.match(ctx3.detail, /未使用 context\.goal/)
  })
})