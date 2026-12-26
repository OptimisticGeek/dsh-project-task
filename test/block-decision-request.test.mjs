/**
 * T-0380 (R19): `ptask block --decision '<json>'` — the structured decision
 * card behind the progress page's task-dedicated reply options. Verifies the
 * same-transaction validation (a malformed card rejects the whole block), the
 * normalized storage shape, and the lifecycle (unblock/release clear the card).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

const VALID = JSON.stringify({
  question: '接口改动走哪个方案？',
  options: [
    { label: '加字段', sendText: '同意按方案二（加字段）推进', recommended: true, why: '改动面小，不新增写端点' },
    { label: '新端点', sendText: '用方案三（新端点），注意补审计边界' },
  ],
})

const cardOf = (shown) => (shown.task && shown.task.context && shown.task.context.decisionRequest) || shown.decisionRequest || null

test('ptask block --decision: validation, storage and lifecycle of the decision card', async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'block-decision')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const create = (title) => JSON.parse(runCli(world, root, ['create', '--title', title, '--json']).stdout).task.id
    const show = (id) => JSON.parse(runCli(world, root, ['show', id, '--full', '--json']).stdout)

    // A valid card blocks successfully and is stored normalized.
    const good = create('带决策卡')
    assert.equal(runCli(world, root, ['start', good]).status, 0)
    const blockedResult = runCli(world, root, [
      'block', good,
      '--reason', '等老板拍板【决策点：方案】【候选：加字段｜新端点】【推荐：A】',
      '--waiting-on', 'boss',
      '--decision', VALID,
      '--json',
    ])
    assert.equal(blockedResult.status, 0, blockedResult.stderr || blockedResult.stdout)
    const payload = JSON.parse(blockedResult.stdout)
    assert.ok(payload.decisionRequest, 'block result carries the decisionRequest')
    assert.equal(payload.decisionRequest.question, '接口改动走哪个方案？')
    assert.equal(payload.decisionRequest.options.length, 2)
    assert.equal(payload.decisionRequest.options[0].recommended, true)
    assert.equal(payload.decisionRequest.options[1].recommended, false)
    assert.ok(payload.decisionRequest.askedAt, 'askedAt stamped')
    assert.match(payload.message, /决策卡已写入/, 'message announces the card')
    const shown = show(good)
    assert.equal(shown.task.status, 'blocked')
    const stored = cardOf(shown)
    assert.ok(stored, 'card persisted on the task')
    assert.equal(stored.options[0].label, '加字段')
    assert.equal(stored.options[1].sendText, '用方案三（新端点），注意补审计边界')
    assert.ok(shown.task.blockMeta, 'waiting-on boss retained alongside the card')

    // Malformed cards reject the WHOLE block (same-transaction semantics):
    // the task stays doing, nothing half-written.
    const cases = [
      ['{not json', '非法 JSON'],
      [JSON.stringify({ question: '', options: [{ sendText: 'a' }, { sendText: 'b' }] }), '空 question'],
      [JSON.stringify({ question: 'q', options: [{ sendText: 'a' }] }), '选项不足 2 项'],
      [JSON.stringify({ question: 'q', options: [{ sendText: 'a' }, { sendText: 'b' }, { sendText: 'c' }, { sendText: 'd' }, { sendText: 'e' }] }), '选项超过 4 项'],
      [JSON.stringify({ question: 'q', options: [{}, { sendText: 'b' }] }), '缺 sendText'],
      [JSON.stringify({ question: 'q', options: [{ sendText: 'a', recommended: true }, { sendText: 'b', recommended: true }] }), '两个推荐'],
    ]
    for (const [decision, label] of cases) {
      const bad = create('非法决策-' + label)
      assert.equal(runCli(world, root, ['start', bad]).status, 0)
      const result = runCli(world, root, ['block', bad, '--reason', 'x', '--decision', decision, '--json'])
      assert.notEqual(result.status, 0, `${label}: block must reject`)
      assert.equal(show(bad).task.status, 'doing', `${label}: task untouched (same transaction)`)
    }

    // unblock clears the card (a live task must not keep a stale one).
    assert.equal(runCli(world, root, ['unblock', good]).status, 0)
    assert.equal(cardOf(show(good)), null, 'unblock clears the decision card')

    // release clears the card too (blocked-state attribute).
    const released = create('释放清除')
    assert.equal(runCli(world, root, ['start', released]).status, 0)
    assert.equal(runCli(world, root, ['block', released, '--reason', '等拍板', '--decision', VALID]).status, 0)
    assert.ok(cardOf(show(released)), 'card present before release')
    assert.equal(runCli(world, root, ['release', released, '--force']).status, 0)
    assert.equal(cardOf(show(released)), null, 'release clears the decision card')
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})