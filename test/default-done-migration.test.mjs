import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'default-done-migration-test' }

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: ENV,
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

function createDone(root, title) {
  const created = json(root, ['create', '--title', title])
  assert.equal(created.status, 0, created.stderr)
  const id = created.data.task.id
  assert.equal(json(root, ['start', id]).status, 0)
  const done = json(root, ['done', id, '--evidence', '验证通过', '--version', 'v0.1.0'])
  assert.equal(done.status, 0, done.stderr)
  return id
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-default-done-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('migrate default-done moves completed demand-pool tasks (board and archive) to V0.1.0 history milestone and is idempotent', async () => {
  await withRoot(async (root) => {
    // Seed completed demand-pool tasks before any version exists (pre-version legacy state).
    const doneBoard = createDone(root, '存量已完成A')
    const doneArchived = createDone(root, '存量已完成B')
    const archived = json(root, ['admin', 'archive', doneArchived])
    assert.equal(archived.status, 0, archived.stderr)
    const blocked = json(root, ['create', '--title', '搁置需求'])
    assert.equal(json(root, ['block', blocked.data.task.id, '--reason', '等以后再评估']).status, 0)
    const cancelled = json(root, ['create', '--title', '取消的需求'])
    assert.equal(json(root, ['admin', 'delete', cancelled.data.task.id]).status, 0)

    const version = json(root, ['version', 'create', 'v0.1.0', '--name', '基线', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(version.status, 0, version.stderr)
    const history = json(root, [
      'milestone', 'create', '--name', '历史已完成需求归档', '--version', 'v0.1.0',
      '--description', '承载存量已完成需求', '--deliverable', '存量已完成任务归入基线版本',
    ])
    assert.equal(history.status, 0, history.stderr)
    const target = history.data.milestone.code

    const defaultDoneBefore = json(root, ['list', '--milestone', 'default', '--status', 'done', '--all'])
    assert.equal(defaultDoneBefore.data.tasks.length, 1)
    const archivedDoneBefore = json(root, ['list', '--archived', '--milestone', 'default', '--all'])
    assert.equal(archivedDoneBefore.data.tasks.length, 1)

    const preview = json(root, ['migrate', 'default-done', '--dry-run'])
    assert.equal(preview.status, 0, preview.stderr)
    assert.equal(preview.data.dryRun, true)
    assert.equal(preview.data.migrated, false)
    assert.equal(preview.data.summary.targetMilestone, target, 'default target prefers V0.1.0 历史已完成需求归档')
    assert.deepEqual({ board: preview.data.summary.board, archived: preview.data.summary.archived, total: preview.data.summary.total }, { board: 1, archived: 1, total: 2 })
    assert.equal(json(root, ['list', '--milestone', 'default', '--status', 'done', '--all']).data.tasks.length, 1, 'dry-run does not write')
    assert.equal(json(root, ['list', '--archived', '--milestone', 'default', '--all']).data.tasks.length, 1, 'dry-run keeps archive unchanged')

    const migrated = json(root, ['migrate', 'default-done'])
    assert.equal(migrated.status, 0, migrated.stderr)
    assert.equal(migrated.data.migrated, true)
    assert.deepEqual({ board: migrated.data.summary.board, archived: migrated.data.summary.archived, total: migrated.data.summary.total }, { board: 1, archived: 1, total: 2 })
    assert.equal(migrated.data.summary.targetMilestone, target)
    assert.ok(migrated.data.backup && existsSync(migrated.data.backup), 'migration leaves a database backup')

    assert.equal(json(root, ['list', '--milestone', 'default', '--status', 'done', '--all']).data.tasks.length, 0)
    assert.equal(json(root, ['list', '--archived', '--milestone', 'default', '--all']).data.tasks.length, 0)
    const moved = json(root, ['show', doneBoard])
    assert.equal(moved.data.task.milestoneCode, target)
    assert.equal(moved.data.task.status, 'done')
    const movedArchived = json(root, ['list', '--archived', '--milestone', target, '--all'])
    assert.deepEqual(movedArchived.data.tasks.map((task) => task.id), [doneArchived])
    const targetMilestone = json(root, ['milestone', 'get', target])
    assert.equal(targetMilestone.data.milestone.progress.done, 2)
    assert.equal(targetMilestone.data.milestone.progress.total, 2)
    // Parked/cancelled demand-pool entries stay in the demand pool.
    assert.equal(json(root, ['show', blocked.data.task.id]).data.task.milestoneCode, 'default')
    assert.equal(json(root, ['show', cancelled.data.task.id]).data.task.milestoneCode, 'default')

    const again = json(root, ['migrate', 'default-done'])
    assert.equal(again.status, 0, again.stderr)
    assert.equal(again.data.migrated, false)
    assert.match(again.data.message, /无需迁移/)
  })
})

test('versioned projects refuse completing tasks still in the demand pool, and allow completion after claiming to a version milestone', async () => {
  await withRoot(async (root) => {
    const version = json(root, ['version', 'create', 'v0.1.0', '--name', '基线', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(version.status, 0, version.stderr)
    const target = json(root, ['milestone', 'create', '--name', '版本交付', '--version', 'v0.1.0', '--description', '目标', '--deliverable', '交付物']).data.milestone.code
    const created = json(root, ['create', '--title', '需求池待办'])
    const id = created.data.task.id
    assert.equal(json(root, ['start', id]).status, 0)
    const rejected = json(root, ['done', id, '--evidence', '验证通过', '--version', 'v0.1.0'])
    assert.equal(rejected.status, 5, `expected INVALID, got ${rejected.status}: ${rejected.stderr}`)
    assert.match(JSON.stringify(rejected.data || rejected.stderr), /需求池|--milestone/)
    assert.equal(json(root, ['show', id]).data.task.status, 'doing')
    const moved = json(root, ['update', id, '--milestone', target])
    assert.equal(moved.status, 0, moved.stderr)
    const done = json(root, ['done', id, '--evidence', '验证通过', '--version', 'v0.1.0'])
    assert.equal(done.status, 0, done.stderr)
    assert.equal(json(root, ['show', id]).data.task.milestoneCode, target)
  })
})
