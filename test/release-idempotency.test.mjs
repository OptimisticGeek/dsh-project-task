/**
 * T-0320: release idempotency and honest feedback.
 *
 * - Releasing a task that is not held used to "succeed" again: it nested the
 *   「中断于…」 progress inside itself, appended a duplicate open loop and
 *   wrote a duplicate history row (real boards had 27 tasks released more
 *   than once). Now it is a no-op that writes nothing.
 * - create's message now says the task is open + assigned to you and names
 *   `ptask start` — 「已新建」 alone read as "already started".
 * - milestone create surfaces the new stage codes; task update --stage names
 *   the old → new transition instead of a bare 「已更新」.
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-release-'))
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
    env: { ...testEnv(), PTASK_SESSION: 'release-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('releasing an unheld task is a no-op: no nested progress, no duplicate loops, no revision bump', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '幂等任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)

    // First release: real handoff.
    const released = json(root, ['release', id, '--note', '等客户确认'])
    assert.equal(released.status, 0, released.stderr)
    assert.notEqual(released.data.noop, true)
    const afterFirst = json(root, ['note', 'get', id])
    assert.match(afterFirst.data.context.progress, /中断于/)
    const loopsFirst = afterFirst.data.context.openLoops.length
    assert.ok(loopsFirst >= 1)
    const revisionAfterFirst = json(root, ['show', id]).data.revision

    // Second release: nothing is held → no-op, writes nothing.
    const second = json(root, ['release', id, '--note', '重复释放'])
    assert.equal(second.status, 0, second.stderr)
    assert.equal(second.data.noop, true)
    assert.match(second.data.message, /无需释放/)
    assert.equal(json(root, ['show', id]).data.revision, revisionAfterFirst, 'no-op must not bump the revision')
    const afterSecond = json(root, ['note', 'get', id])
    assert.equal(afterSecond.data.context.progress, afterFirst.data.context.progress, 'progress must not nest again')
    assert.equal(afterSecond.data.context.openLoops.length, loopsFirst, 'no duplicate open loop')
    assert.doesNotMatch(afterSecond.data.context.progress, /中断于[^：]*：中断于/, 'no nested 中断于 markers')

    // A fresh task (open + holder, never started) still uses the holder-fix
    // path — clearing a pre-assignment is a real action, not the no-op.
    const fresh = json(root, ['create', '--title', '预指派任务']).data.task.id
    const cleared = json(root, ['release', fresh])
    assert.equal(cleared.status, 0, cleared.stderr)
    assert.notEqual(cleared.data.noop, true, 'open+holder release is a holder fix, not a no-op')
    assert.match(cleared.data.message, /已清除占用/)
  })
})

test('create says the task is open + yours and names ptask start', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['create', '--title', '归属任务'])
    assert.equal(created.status, 0, created.stderr)
    assert.equal(created.data.task.status, 'open')
    assert.match(created.data.message, /已归属你/)
    // T-0539: the create hint names the live `task start` form.
    assert.match(created.data.message, /ptask task start/)

    const claim = json(root, ['create', '--title', '认领任务', '--claim'])
    assert.match(claim.data.message, /已归属你/, '--claim is the default behaviour and says so')

    // Assigning someone else: no self-claim hint.
    const other = json(root, ['create', '--title', '指派他人', '--holder', '同事甲'])
    assert.equal(other.status, 0, other.stderr)
    assert.doesNotMatch(other.data.message, /已归属你/)
  })
})

test('milestone create surfaces version membership; update --milestone names the transition', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    // org v2: milestones hang on a version; the hard gates carry goal + deliverable.
    const version = json(root, ['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(version.status, 0, version.stderr)
    const research = json(root, ['milestone', 'create', '--name', '调研', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(research.status, 0, research.stderr)
    assert.equal(research.data.milestone.versionCode, 'v1.0.0')
    assert.equal(research.data.milestone.name, '调研')
    assert.match(research.data.message, /v1\.0\.0-M1/, 'the message carries the derived version label')
    const implementation = json(root, ['milestone', 'create', '--name', '实现', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(implementation.status, 0, implementation.stderr)
    assert.equal(implementation.data.milestone.name, '实现')
    assert.equal(implementation.data.milestone.versionSeq, 2, '调研 seq 1, 实现 seq 2 (no empty default milestone)')

    const target = implementation.data.milestone.code
    const id = json(root, ['create', '--title', '换里程碑任务']).data.task.id
    const upd = json(root, ['update', id, '--milestone', target])
    assert.equal(upd.status, 0, upd.stderr)
    assert.match(upd.data.message, /→/, 'transition arrow in the message')
    assert.match(upd.data.message, /实现/, 'new milestone named in the message')
    assert.equal(json(root, ['show', id]).data.task.milestoneCode, target)
  })
})
