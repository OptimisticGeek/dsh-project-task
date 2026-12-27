import test from 'node:test'
import assert from 'node:assert/strict'
import { milestoneHealthWarnings, formatMilestoneWarnings, MILESTONE_STALE_DAYS } from '../lib/milestone-health.js'

// Fictional fixtures only — no real project data.
const NOW = '2026-12-26T00:00:00.000Z'
const ago = (days) => new Date(Date.parse(NOW) - days * 24 * 60 * 60 * 1000).toISOString()

const milestone = (code, overrides = {}) => ({
  code,
  name: `里程碑 ${code}`,
  status: 'active',
  createdAt: ago(30),
  updatedAt: ago(30),
  ...overrides,
})
// org v2: tasks resolve their milestone directly (task.milestoneCode); the
// stage layer is retired (boss decision 2026-12-28).
const task = (id, milestoneCode, status, updatedAt = ago(1)) => ({ id, milestoneCode, status, updatedAt, parentId: null })

const run = (milestones, boardTasks, archivedTasks = [], options = {}) =>
  milestoneHealthWarnings(milestones, boardTasks, archivedTasks, { now: NOW, ...options })

test('single-task milestone is flagged as single-task', () => {
  const warnings = run(
    [milestone('default'), milestone('M-0001')],
    [task('T-0001', 'M-0001', 'open')],
  )
  assert.deepEqual(warnings.map((w) => w.kind), ['single-task'])
  assert.equal(warnings[0].code, 'M-0001')
  assert.equal(warnings[0].total, 1)
  assert.equal(warnings[0].done, 0)
})

test('all-done active milestone is flagged awaiting-acceptance', () => {
  const warnings = run(
    [milestone('default'), milestone('M-0002')],
    [task('T-0002', 'M-0002', 'done'), task('T-0003', 'M-0002', 'done')],
  )
  assert.deepEqual(warnings.map((w) => w.kind), ['awaiting-acceptance'])
  assert.equal(warnings[0].total, 2)
  assert.equal(warnings[0].done, 2)
})

test('done single-task milestone flags both single-task and awaiting-acceptance', () => {
  const warnings = run(
    [milestone('default'), milestone('M-0003')],
    [task('T-0004', 'M-0003', 'done')],
  )
  assert.deepEqual(warnings.map((w) => w.kind).sort(), ['awaiting-acceptance', 'single-task'])
})

test('stale milestone flagged only past the threshold', () => {
  // Two open tasks keep the single-task rule out of the way: only staleness varies.
  const twoOpen = (updatedAt) => [task('T-0005', 'M-0004', 'open', updatedAt), task('T-0006', 'M-0004', 'open', updatedAt)]
  const stale = run([milestone('default'), milestone('M-0004')], twoOpen(ago(MILESTONE_STALE_DAYS + 1)))
  assert.deepEqual(stale.map((w) => w.kind), ['stale'])
  assert.equal(stale[0].days, MILESTONE_STALE_DAYS + 1)
  assert.equal(stale[0].lastActivity, ago(MILESTONE_STALE_DAYS + 1))
  const fresh = run([milestone('default'), milestone('M-0004')], twoOpen(ago(MILESTONE_STALE_DAYS - 1)))
  assert.deepEqual(fresh, [])
})

test('empty active milestone goes stale once old enough', () => {
  const warnings = run([milestone('default'), milestone('M-0005', { updatedAt: ago(20) })], [])
  assert.deepEqual(warnings.map((w) => w.kind), ['stale'])
})

test('default, done, archived and blocked-upstream milestones are skipped', () => {
  const boardTasks = [task('T-0006', 'M-0006', 'open')]
  const warnings = run(
    [
      milestone('default'),
      milestone('M-0006', { status: 'done' }),
      milestone('M-0007', { status: 'archived' }),
      milestone('M-0008', { effectiveStatus: 'blocked_by_upstream' }),
    ],
    boardTasks,
  )
  assert.deepEqual(warnings, [])
})

test('cancelled tasks do not count; archived done tasks count toward done', () => {
  // One archived done task + one cancelled task + one live done task → all-done → awaiting-acceptance only.
  const warnings = run(
    [milestone('default'), milestone('M-0009')],
    [task('T-0010', 'M-0009', 'done'), task('T-0011', 'M-0009', 'cancelled')],
    [task('T-0012', 'M-0009', 'done')],
  )
  assert.deepEqual(warnings.map((w) => w.kind), ['awaiting-acceptance'])
  assert.equal(warnings[0].total, 2)
  assert.equal(warnings[0].done, 2)
})

test('tasks with unknown milestone codes are ignored', () => {
  // Fresh milestone: if the orphan-milestone task were miscounted it would surface
  // as single-task; a correctly ignored task leaves no warning at all.
  const warnings = run(
    [milestone('default'), milestone('M-0010', { updatedAt: ago(1) })],
    [task('T-0013', 'M-9999', 'open')],
  )
  assert.deepEqual(warnings, [])
})

test('formatMilestoneWarnings renders counts and stays empty for no warnings', () => {
  assert.equal(formatMilestoneWarnings([]), '')
  const line = formatMilestoneWarnings([
    { kind: 'awaiting-acceptance' },
    { kind: 'single-task' },
    { kind: 'single-task' },
  ])
  assert.match(line, /里程碑健康警告 3 条/)
  assert.match(line, /待验收 1 \/ 单任务 2 \/ 长期停滞 0/)
})