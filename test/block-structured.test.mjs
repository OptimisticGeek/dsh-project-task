/**
 * T-0327: structured block write-back.
 *
 * Real blocked items concentrated in scope/client/authorization but the
 * reason was one long free-text field needing manual classification (21+
 * blocked at once in a real board). `block` now accepts optional structured
 * waiting info (--waiting-on client|boss|tech|other, --owner, --review-on);
 * closeout/status group by waiting target and flag overdue reviews. reason
 * stays the free-text authority; legacy blocked tasks stay valid (grouped
 * as unclassified, no forced backfill); unblock clears the structure.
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-blockmeta-'))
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
    env: { ...testEnv(), PTASK_SESSION: 'blockmeta-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('block stores structured waiting info; show/list/closeout/status reflect it', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '等客户口径的任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)

    const blocked = json(root, ['block', id, '--reason', '等客户确认交付口径', '--waiting-on', 'client', '--owner', '小王', '--review-on', '2099-01-01'])
    assert.equal(blocked.status, 0, blocked.stderr)
    assert.equal(blocked.data.blockMeta.waitingOn, 'client')
    assert.equal(blocked.data.blockMeta.owner, '小王')
    assert.equal(blocked.data.blockMeta.reviewOn, '2099-01-01')
    assert.match(blocked.data.message, /等待：client · 小王 · 复核 2099-01-01/)

    // show (full) exposes the structure in JSON and text.
    assert.equal(json(root, ['show', id, '--full']).data.task.blockMeta.waitingOn, 'client')
    const shownText = run(root, ['show', id, '--full'])
    assert.match(shownText.stdout, /阻塞信息：等待 client · 负责人 小王 · 复核 2099-01-01/)

    // list viewPick carries blockMeta.
    const listed = json(root, ['list', '--status', 'blocked'])
    assert.equal(listed.data.tasks[0].blockMeta.waitingOn, 'client')

    // closeout groups by waiting target; a future review date is not overdue.
    const closeout = json(root, ['closeout'])
    assert.deepEqual(closeout.data.blockedByWaiting.client, [id])
    assert.equal(closeout.data.blocked[0].overdue, false)
    assert.equal(closeout.data.blocked[0].reviewOn, '2099-01-01')
    const closeoutText = run(root, ['closeout'])
    assert.match(closeoutText.stdout, /\[客户\]/)
    assert.match(closeoutText.stdout, /复核 2099-01-01/)

    // status reports the breakdown.
    const status = json(root, ['status'])
    assert.equal(status.data.blockedByWaiting.client, 1)
    const statusText = run(root, ['status'])
    assert.match(statusText.stdout, /阻塞按等待对象：客户 1/)
  })
})

test('validation, defaults, overdue flag, unblock clearing and legacy compatibility', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '校验任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)

    // Invalid enum / date refused before any write.
    const badWaiting = run(root, ['block', id, '--reason', 'x', '--waiting-on', 'vendor'])
    assert.equal(badWaiting.status, 5)
    assert.match(badWaiting.stderr, /--waiting-on 非法/)
    assert.equal(json(root, ['show', id]).data.task.status, 'doing')
    const badDate = run(root, ['block', id, '--reason', 'x', '--review-on', '2027-1-1'])
    assert.equal(badDate.status, 5)
    assert.match(badDate.stderr, /YYYY-MM-DD/)
    assert.equal(json(root, ['show', id]).data.task.status, 'doing')

    // Owner-only block defaults the category to other.
    const ownerOnly = json(root, ['block', id, '--reason', '等小王回复', '--owner', '小王'])
    assert.equal(ownerOnly.status, 0, ownerOnly.stderr)
    assert.equal(ownerOnly.data.blockMeta.waitingOn, 'other')
    assert.equal(ownerOnly.data.blockMeta.owner, '小王')

    // An overdue review date is flagged.
    assert.equal(json(root, ['unblock', id]).status, 0)
    assert.equal(json(root, ['block', id, '--reason', '等复核', '--waiting-on', 'boss', '--review-on', '2020-01-01']).status, 0)
    const overdue = json(root, ['closeout'])
    assert.equal(overdue.data.blocked[0].overdue, true)
    assert.match(run(root, ['closeout']).stdout, /已逾期（复核 2020-01-01）/)

    // unblock clears the structure.
    assert.equal(json(root, ['unblock', id]).status, 0)
    assert.equal(json(root, ['show', id, '--full']).data.task.blockMeta, null)

    // Legacy-style block (no structured flags) stays valid → unclassified.
    assert.equal(json(root, ['block', id, '--reason', '旧式阻塞']).status, 0)
    const closeout = json(root, ['closeout'])
    assert.deepEqual(closeout.data.blockedByWaiting.unclassified, [id])
    assert.equal(closeout.data.blocked[0].blockMeta, null)
    assert.equal(closeout.data.blocked[0].reason, '旧式阻塞')
  })
})