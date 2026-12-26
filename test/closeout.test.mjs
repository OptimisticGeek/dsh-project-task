import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateCloseout, formatCloseout } from '../lib/closeout.js'

// Fictional fixtures only — no real project data.
function task(id, overrides = {}) {
  return {
    id,
    title: `示例任务 ${id}`,
    status: 'open',
    priority: 'P2',
    holder: null,
    parentId: null,
    role: 'task',
    createdAt: '2026-01-01T00:00:00.000Z',
    context: { goal: null, progress: null, decisions: [], openLoops: [] },
    ...overrides,
  }
}

const board = (...tasks) => ({ tasks })

test('clear is false while any leaf task is still open or doing', () => {
  const result = evaluateCloseout(board(
    task('T-0001', { status: 'done' }),
    task('T-0002', { status: 'open' }),
    task('T-0003', { status: 'doing', holder: 'alice' }),
  ))
  assert.equal(result.clear, false)
  assert.deepEqual(result.open.map((entry) => entry.id), ['T-0002'])
  assert.deepEqual(result.doing.map((entry) => entry.id), ['T-0003'])
  assert.equal(result.summary.open, 1)
  assert.equal(result.summary.doing, 1)
})

test('regression: open-only board (no doing) still blocks closeout', () => {
  // The failure mode this gate exists for: reconciling only `doing` and missing
  // leftover `open` work. With nothing in `doing`, a doing-only check would pass.
  const result = evaluateCloseout(board(
    task('T-0010', { status: 'open' }),
    task('T-0011', { status: 'open' }),
    task('T-0012', { status: 'done' }),
  ))
  assert.equal(result.clear, false)
  assert.equal(result.summary.doing, 0)
  assert.equal(result.summary.open, 2)
  assert.deepEqual(result.doing, [])
  assert.match(result.verdict, /open 2 条/)
})

test('clear is true when only done, cancelled and blocked remain', () => {
  const result = evaluateCloseout(board(
    task('T-0020', { status: 'done' }),
    task('T-0021', { status: 'cancelled' }),
    task('T-0022', {
      status: 'blocked',
      context: { goal: null, progress: null, decisions: [], openLoops: [{ text: '待老板确认口径', by: 'lead', at: '2026-01-02T00:00:00.000Z' }] },
    }),
  ))
  assert.equal(result.clear, true)
  assert.equal(result.summary.open, 0)
  assert.equal(result.summary.doing, 0)
  assert.equal(result.summary.blocked, 1)
  assert.equal(result.blocked[0].reason, '待老板确认口径')
  assert.match(result.verdict, /已收口/)
  assert.match(result.verdict, /主动请示/, 'remaining blockers are never silently ignored after closeout')
  assert.match(result.verdict, /推荐推进方案及理由/)
  assert.match(result.verdict, /自行输入/)
  assert.match(result.verdict, /未获真实答复前保持阻塞/)
})

test('blocked without a reason is surfaced, not silently claimed compliant', () => {
  const result = evaluateCloseout(board(
    task('T-0023', { status: 'done' }),
    task('T-0024', { status: 'blocked' }),
    task('T-0025', { status: 'blocked', context: { goal: null, progress: null, decisions: [], openLoops: [{ text: '等客户口径', by: 'lead', at: '2026-01-02T00:00:00.000Z' }] } }),
  ))
  assert.equal(result.clear, true)
  assert.equal(result.summary.blocked, 2)
  assert.deepEqual(result.blockedWithoutReason.map((entry) => entry.id), ['T-0024'])
  assert.match(result.verdict, /未写明原因/)
  assert.match(result.verdict, /T-0024/)
  assert.match(result.verdict, /主动请示/, 'blocked items still need a user-facing ask even when a reason is missing')
})

test('containers and parents are excluded from the open/doing tally', () => {
  const result = evaluateCloseout(board(
    // Parent whose children are all done: the parent must not count as open work.
    task('T-0030', { status: 'open' }),
    task('T-0031', { status: 'done', parentId: 'T-0030' }),
    // Explicit role container with no children: a grouping node, not work.
    task('T-0032', { status: 'open', role: 'container' }),
  ))
  assert.equal(result.clear, true)
  assert.deepEqual(result.open, [])
  assert.equal(result.summary.leaves, 1) // only T-0031 is a leaf
})

test('formatCloseout renders verdict, remaining ids and blocked reasons', () => {
  const result = evaluateCloseout(board(
    task('T-0040', { status: 'open', priority: 'P0' }),
    task('T-0041', {
      status: 'blocked',
      context: { goal: null, progress: null, decisions: [], openLoops: [{ text: '等外部输入', by: 'lead', at: '2026-01-02T00:00:00.000Z' }] },
    }),
  ))
  const text = formatCloseout(result)
  assert.match(text, /台账未收口/)
  assert.match(text, /T-0040/)
  assert.match(text, /等外部输入/)
  assert.match(text, /计数：open 1/)
  assert.match(text, /主动请示/)
  assert.match(text, /推荐推进方案及理由/)
})

test('R4: awaiting-merge (done but unmerged branch) is surfaced as advisory, never gates closeout', () => {
  const result = evaluateCloseout(board(
    task('T-0050', { status: 'done', awaitingMerge: { owner: 'alice', due: '2020-01-01', since: '2026-01-01T00:00:00.000Z' } }),
    task('T-0051', { status: 'done', awaitingMerge: { owner: 'bob', due: '2099-01-01', since: '2026-01-01T00:00:00.000Z' } }),
    task('T-0052', { status: 'done' }),
  ))
  // Does not gate: no open/doing → clear.
  assert.equal(result.clear, true)
  // Surfaced as advisory with owner/due/overdue.
  assert.equal(result.awaitingMerge.length, 2)
  const byId = Object.fromEntries(result.awaitingMerge.map((entry) => [entry.id, entry]))
  assert.equal(byId['T-0050'].owner, 'alice')
  assert.equal(byId['T-0050'].overdue, true)
  assert.equal(byId['T-0051'].overdue, false)
  assert.equal(byId['T-0052'], undefined, 'done tasks without awaitingMerge are not listed')
  assert.match(result.verdict, /awaiting-merge/)
  assert.match(result.verdict, /已过截止/)
  // formatCloseout renders the section.
  const text = formatCloseout(result)
  assert.match(text, /已完成但分支未合并 awaiting-merge（2）/)
  assert.match(text, /T-0050/)
  assert.match(text, /等待 alice/)
  assert.match(text, /已过截止/)
})

test('R4: boards without awaiting-merge are unaffected', () => {
  const result = evaluateCloseout(board(task('T-0060', { status: 'done' })))
  assert.equal(result.clear, true)
  assert.deepEqual(result.awaitingMerge, [])
  assert.doesNotMatch(result.verdict, /awaiting-merge/)
  assert.doesNotMatch(formatCloseout(result), /awaiting-merge/)
})
