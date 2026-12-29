/**
 * T-0319: unified command validation and atomicity.
 *
 * Three real defects, one theme — invalid input either died silently or left
 * partial state behind:
 * - `create --priority P9` silently became a P2 task while `update --priority
 *   P9` errored; help even documented the wrong priority range.
 * - `update --status doing|done|blocked` bypassed the dedicated actions'
 *   contracts (readiness check, block reason, delivery gates).
 * - `create --blocked-by T-missing` created the task first and failed on the
 *   dep afterwards, orphaning it — and printing a success JSON first.
 *
 * Now all three fail loudly with INVALID/NOT_FOUND and no side effects, and
 * the schema docs no longer carry duplicate-key drift (--title/--type/--all).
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-validate-'))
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
    env: { ...testEnv(), PTASK_SESSION: 'validate-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('invalid priority is refused by create and update alike, with no side effects', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const bad = run(root, ['create', '--title', '非法优先级', '--priority', 'P9', '--json'])
    assert.equal(bad.status, 5)
    const parsed = JSON.parse(bad.stderr)
    assert.equal(parsed.code, 'INVALID')
    assert.match(parsed.message, /优先级非法/)
    assert.equal(bad.stdout, '', 'no success JSON on refusal')
    // No orphan task was created.
    assert.equal(json(root, ['list']).data.total, 0)

    // Valid priorities work.
    assert.equal(json(root, ['create', '--title', '合法优先级', '--priority', 'P1']).status, 0)
    const id = json(root, ['list']).data.tasks[0].id
    // update validates the same way — the two entry points now agree.
    const upd = run(root, ['update', id, '--priority', 'P9'])
    assert.equal(upd.status, 5)
    assert.match(upd.stderr, /优先级非法/)
    assert.equal(json(root, ['show', id]).data.task.priority, 'P1', 'refused update changed nothing')
  })
})

test('update --status refuses transitions that carry their own contract', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '状态后门任务']).data.task.id
    for (const [status, guide] of [['doing', 'start'], ['done', 'done'], ['blocked', 'block']]) {
      const refused = run(root, ['update', id, '--status', status])
      assert.equal(refused.status, 5)
      assert.match(refused.stderr, new RegExp(`update --status ${status} 会绕过`))
      assert.match(refused.stderr, new RegExp(guide))
    }
    // Nothing changed through the back door.
    assert.equal(json(root, ['show', id]).data.task.status, 'open')

    // open/cancelled carry no extra contract and stay available.
    assert.equal(json(root, ['start', id]).status, 0)
    const released = json(root, ['update', id, '--status', 'open'])
    assert.equal(released.status, 0, released.stderr)
    assert.equal(json(root, ['show', id]).data.task.status, 'open')

    const cancelled = json(root, ['update', id, '--status', 'cancelled'])
    assert.equal(cancelled.status, 0, cancelled.stderr)
    assert.equal(json(root, ['show', id]).data.task.status, 'cancelled')
  })
})

test('create --blocked-by is atomic: a missing dependency refuses the whole create', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    // Missing dependency → NOT_FOUND on stderr, no task, no success JSON.
    const orphan = run(root, ['create', '--title', '孤儿任务', '--blocked-by', 'T-9999', '--json'])
    assert.equal(orphan.status, 3)
    const parsed = JSON.parse(orphan.stderr)
    assert.equal(parsed.code, 'NOT_FOUND')
    assert.match(parsed.message, /依赖任务不存在：T-9999/)
    assert.equal(orphan.stdout, '')
    assert.equal(json(root, ['list']).data.total, 0, 'no orphan task')

    // Existing dependency → task and edge created in one transaction.
    const dep = json(root, ['create', '--title', '依赖项']).data.task.id
    const created = json(root, ['create', '--title', '带依赖任务', '--blocked-by', dep])
    assert.equal(created.status, 0, created.stderr)
    assert.equal(created.data.task.id, 'T-0002')
    const deps = json(root, ['dep', 'list', 'T-0002'])
    assert.deepEqual(deps.data.dependsOn.map((entry) => entry.id), [dep])

    // A valid and a missing dep in one call: still all-or-nothing.
    const mixed = run(root, ['create', '--title', '混合依赖', '--blocked-by', dep, '--blocked-by', 'T-8888', '--json'])
    assert.equal(mixed.status, 3)
    assert.equal(json(root, ['list']).data.total, 2, 'mixed failure leaves no extra task')
  })
})

test('schema docs carry no duplicate-key drift and document the real ranges', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const schema = json(root, ['schema'])
    const taskCmd = schema.data.commands.find((command) => command.name === 'task')
    const create = taskCmd.actions.find((entry) => entry.name === 'create')
    assert.equal(create.flags.find((flag) => flag.name === '--title').desc, '任务标题', 'create --title documents the task title, not the HTML report title')
    assert.match(create.flags.find((flag) => flag.name === '--priority').desc, /P0~P5/)
    const dep = taskCmd.actions.find((entry) => entry.name === 'dep')
    assert.match(dep.flags.find((flag) => flag.name === '--type').desc, /依赖类型/)
    const ready = taskCmd.actions.find((entry) => entry.name === 'ready')
    assert.match(ready.flags.find((flag) => flag.name === '--all').desc, /不限制条数/)
    const exportAction = schema.data.commands.find((command) => command.name === 'admin').actions.find((entry) => entry.name === 'export')
    assert.equal(exportAction.flags.find((flag) => flag.name === '--title').desc, 'HTML 导出报告标题')
  })
})