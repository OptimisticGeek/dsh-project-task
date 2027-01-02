/**
 * T-0542: block idempotency + scheduled-wait subtype.
 *
 * Two state-machine gaps closed:
 * 1. Re-blocking a blocked task used to require an unblock→block dance (the
 *    task briefly returned to open). `block` is now idempotent: it updates the
 *    reason/metadata in place, keeping holder protection and merging metadata.
 * 2. Date-driven waits (scheduled tasks whose first actionable moment is in the
 *    future) had no state of their own and were forced into the decision-block
 *    semantics. `--scheduled-for YYYY-MM-DD` marks a scheduled wait; closeout
 *    groups it separately and does not demand the ask-through obligation.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { evaluateCloseout } from '../lib/closeout.js'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-reblock-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function run(root, args, extraEnv = {}) {
  return spawnSync(process.execPath, [pickBin(args), '--root', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    // DSH_SESSION_ID pinned so the actor (session id) diverges from the person
    // (OS-user fallback): re-block must guard on person, not on the actor id.
    env: { ...testEnv(), PTASK_SESSION: 'reblock-test-session', DSH_SESSION_ID: 'session-dsh-reblock-test', PTASK_RECLAIM: '0', ...extraEnv },
  })
}

function json(root, args, extraEnv = {}) {
  const result = run(root, [...args, '--json'], extraEnv)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('re-block is idempotent: metadata merges in place, no unblock dance needed', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['task', 'create', '--title', '幂等阻塞测试', '--priority', 'P1'])
    const id = created.data.task.id
    assert.equal(json(root, ['task', 'start', id]).status, 0)

    const first = json(root, ['task', 'block', id, '--reason', '第一版原因', '--waiting-on', 'boss', '--owner', '小王', '--review-on', '2099-01-01'])
    assert.equal(first.status, 0, first.stderr)
    assert.equal(first.data.blockMeta.waitingOn, 'boss')
    assert.equal(first.data.blockMeta.owner, '小王')

    // re-block with a new reason + a different waiting-on: in place, merged.
    const again = json(root, ['task', 'block', id, '--reason', '第二版原因', '--waiting-on', 'tech'])
    assert.equal(again.status, 0, again.stderr)
    assert.match(again.data.message, /已更新阻塞/)
    assert.equal(again.data.blockMeta.waitingOn, 'tech', 'new waiting-on wins')
    assert.equal(again.data.blockMeta.owner, '小王', 'unspecified fields keep previous values')
    assert.equal(again.data.blockMeta.reviewOn, '2099-01-01', 'review-on preserved')

    // status stayed blocked the whole time; the newest reason is the latest loop.
    const shown = json(root, ['task', 'show', id, '--full'])
    assert.equal(shown.data.task.status, 'blocked')
    const loops = shown.data.task.context.openLoops || []
    assert.equal(loops[loops.length - 1].text, '第二版原因')
    assert.ok(loops.some((loop) => loop.text === '第一版原因'), 'earlier reason stays in history')
  })
})

test('scheduled-for marks a date-driven wait; closeout separates it from decisions', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['task', 'create', '--title', '定时任务', '--priority', 'P2'])
    const id = created.data.task.id
    assert.equal(json(root, ['task', 'start', id]).status, 0)

    const bad = json(root, ['task', 'block', id, '--reason', '日期格式错误', '--scheduled-for', '2026/06/01'])
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr + bad.stdout, /YYYY-MM-DD|需要/)

    const blocked = json(root, ['task', 'block', id, '--reason', '等待定时窗口', '--scheduled-for', '2026-06-01'])
    assert.equal(blocked.status, 0, blocked.stderr)
    assert.equal(blocked.data.blockMeta.scheduledFor, '2026-06-01')
    assert.equal(blocked.data.blockMeta.waitingOn, null, 'scheduled waits do not force a waiting-on value')
    assert.match(blocked.data.message, /定时 2026-06-01/)

    const shownJson = json(root, ['task', 'show', id, '--full'])
    assert.equal(shownJson.data.task.blockMeta.scheduledFor, '2026-06-01')
    const shownText = run(root, ['task', 'show', id, '--full'])
    assert.match(shownText.stdout, /阻塞信息：定时 2026-06-01/)

    // closeout: scheduled-only board is clear, grouped under 定时等待, and the
    // ask-through obligation does NOT apply (nothing needs a decision right now).
    const closeout = run(root, ['status', '--closeout'])
    assert.equal(closeout.status, 0, closeout.stderr)
    assert.match(closeout.stdout, /定时等待项/)
    assert.doesNotMatch(closeout.stdout, /主动请示/)
    assert.match(closeout.stdout, /\[定时等待\]/)
    assert.match(closeout.stdout, /定时 2026-06-01/)

    // status embeds the closeout projection; its blockedByWaiting carries the scheduled group.
    const status = json(root, ['status'])
    assert.deepEqual(status.data.closeout.blockedByWaiting.scheduled, [id])
  })
})

test('mixed board: decision items still carry the ask-through obligation', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const a = json(root, ['task', 'create', '--title', '待拍板任务', '--priority', 'P1']).data.task.id
    const b = json(root, ['task', 'create', '--title', '定时任务', '--priority', 'P2']).data.task.id
    for (const id of [a, b]) assert.equal(json(root, ['task', 'start', id]).status, 0)
    assert.equal(json(root, ['task', 'block', a, '--reason', '待老板拍板', '--waiting-on', 'boss']).status, 0)
    assert.equal(json(root, ['task', 'block', b, '--reason', '等待定时窗口', '--scheduled-for', '2026-07-01']).status, 0)

    const closeout = run(root, ['status', '--closeout'])
    assert.equal(closeout.status, 0)
    assert.match(closeout.stdout, /待拍板项/)
    assert.match(closeout.stdout, /定时等待项/)
    assert.match(closeout.stdout, /主动请示/, 'decision blocks keep the ask-through duty')
    assert.match(closeout.stdout, /\[老板\/决策\]/)
    assert.match(closeout.stdout, /\[定时等待\]/)

    const status = json(root, ['status'])
    assert.deepEqual(status.data.closeout.blockedByWaiting.boss, [a])
    assert.deepEqual(status.data.closeout.blockedByWaiting.scheduled, [b])
  })
})

test('evaluateCloseout unit: scheduled group separation and verdict wording', () => {
  const task = (id, overrides = {}) => ({
    id,
    title: `任务 ${id}`,
    status: 'blocked',
    priority: 'P2',
    holder: null,
    parentId: null,
    role: 'task',
    createdAt: '2026-01-01T00:00:00.000Z',
    context: { goal: null, progress: null, decisions: [], openLoops: [{ text: '原因', by: 'lead', at: '2026-01-02T00:00:00.000Z' }] },
    ...overrides,
  })
  const board = (...tasks) => ({ tasks })

  // scheduled-only: clear, no ask-through duty.
  const scheduledOnly = evaluateCloseout(board(
    task('T-0001', { blockMeta: { waitingOn: null, scheduledFor: '2026-06-01', since: '2026-01-01T00:00:00.000Z' } }),
  ))
  assert.equal(scheduledOnly.clear, true)
  assert.deepEqual(scheduledOnly.blockedByWaiting.scheduled, ['T-0001'])
  assert.match(scheduledOnly.verdict, /定时等待项/)
  assert.doesNotMatch(scheduledOnly.verdict, /主动请示/)

  // mixed: ask-through duty stays for the decision item.
  const mixed = evaluateCloseout(board(
    task('T-0002', { blockMeta: { waitingOn: 'boss', scheduledFor: null, since: '2026-01-01T00:00:00.000Z' } }),
    task('T-0003', { blockMeta: { waitingOn: null, scheduledFor: '2026-07-01', since: '2026-01-01T00:00:00.000Z' } }),
  ))
  assert.equal(mixed.clear, true)
  assert.deepEqual(mixed.blockedByWaiting.boss, ['T-0002'])
  assert.deepEqual(mixed.blockedByWaiting.scheduled, ['T-0003'])
  assert.match(mixed.verdict, /待拍板项/)
  assert.match(mixed.verdict, /定时等待项/)
  assert.match(mixed.verdict, /主动请示/)

  // regression: legacy blocked tasks (no blockMeta) stay unclassified.
  const legacy = evaluateCloseout(board(task('T-0004')))
  assert.deepEqual(legacy.blockedByWaiting.unclassified, ['T-0004'])
})
