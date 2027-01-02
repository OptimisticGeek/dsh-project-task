/**
 * T-0541: writeback-staleness advisory.
 *
 * The CLI nudges (never blocks) when the invoking session itself holds doing
 * task(s) that have not been written to for the configured threshold. These
 * tests cover the pure selection/rendering logic, the config surface, the
 * state-loading wrapper with an injected clock, and the CLI wiring smoke.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { staleDoingTasks, buildWritebackAdvisory, writebackReminder } from '../lib/writeback-reminder.js'
import { configFor, normalizeConfig, KNOWN_CONFIG_KEYS, configIssues } from '../lib/config.js'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

function runCli(root, args, extraEnv = {}) {
  return spawnSync(process.execPath, [pickBin(args), '--root', root, ...args], {
    cwd: root,
    env: testEnv({ PTASK_RECLAIM: '0', ...extraEnv }),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  })
}

test('staleDoingTasks selects only session-held doing tasks past the threshold', () => {
  const now = Date.parse('2026-01-01T12:00:00Z')
  const tasks = [
    { id: 'T-1', status: 'doing', holderSession: 's-me', updatedAt: '2026-01-01T11:00:00Z' }, // 60m stale
    { id: 'T-2', status: 'doing', holderSession: 's-other', updatedAt: '2026-01-01T09:00:00Z' }, // other session
    { id: 'T-3', status: 'doing', holderSession: 's-me', updatedAt: '2026-01-01T11:50:00Z' }, // 10m fresh
    { id: 'T-4', status: 'open', holderSession: 's-me', updatedAt: '2026-01-01T09:00:00Z' }, // not doing
    { id: 'T-5', status: 'doing', holderSession: 's-me' }, // no timestamps: skipped, never guessed
    { id: 'T-6', status: 'doing', holderSession: 's-me', statusChangedAt: '2026-01-01T10:30:00Z' }, // fallback stamp: 90m
  ]
  const stale = staleDoingTasks(tasks, { session: 's-me', thresholdMinutes: 30, nowMs: now })
  assert.deepEqual(stale.map((item) => item.id), ['T-6', 'T-1'], 'newest-stale first; T-6 via statusChangedAt fallback')
  assert.equal(stale[0].minutes, 90)
  assert.equal(stale[1].minutes, 60)
})

test('staleDoingTasks without a session never reports anything', () => {
  const tasks = [{ id: 'T-1', status: 'doing', holderSession: 's-me', updatedAt: '2020-01-01T00:00:00Z' }]
  assert.deepEqual(staleDoingTasks(tasks, { session: null, nowMs: Date.now() }), [])
})

test('buildWritebackAdvisory renders one line with threshold, actions and cap', () => {
  assert.equal(buildWritebackAdvisory([]), null)
  assert.equal(buildWritebackAdvisory(null), null)
  const many = Array.from({ length: 5 }, (_, index) => ({ id: `T-${index}`, title: '', minutes: 40 + index }))
  const line = buildWritebackAdvisory(many, { thresholdMinutes: 30 })
  assert.match(line, /写回提醒/)
  assert.match(line, /T-0（已 40 分钟）/)
  assert.match(line, /…等 5 条/)
  assert.match(line, /阈值 30 分钟/)
  assert.match(line, /task note <id> --kind progress/)
  assert.match(line, /task block <id> --reason/)
  assert.match(line, /提醒不阻断本次操作/)
  assert.ok(!line.includes('T-4'), 'only the first 3 tasks are listed')
})

test('reminder config surface: known keys, defaults, clamping, no unknown-key reports', () => {
  assert.ok(KNOWN_CONFIG_KEYS.has('reminder.enabled'))
  assert.ok(KNOWN_CONFIG_KEYS.has('reminder.writebackAfterMinutes'))
  const normalized = normalizeConfig({})
  assert.equal(normalized.reminder.enabled, true)
  assert.equal(normalized.reminder.writebackAfterMinutes, 30)
  const custom = normalizeConfig({ reminder: { enabled: false, writebackAfterMinutes: 5 } })
  assert.equal(custom.reminder.enabled, false)
  assert.equal(custom.reminder.writebackAfterMinutes, 5)
  const clamped = normalizeConfig({ reminder: { writebackAfterMinutes: 0 } })
  assert.equal(clamped.reminder.writebackAfterMinutes, 1)
  const issues = configIssues({ reminder: { enabled: true, writebackAfterMinutes: 30 } })
  assert.deepEqual(issues.unknown, [])
  assert.deepEqual(issues.retired, [])
})

test('writebackReminder reads real state with an injected clock; session/config honored', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-writeback-'))
  const session = 'writeback-test-session'
  try {
    const init = runCli(root, ['init'])
    assert.equal(init.status, 0, init.stderr)
    const created = runCli(root, ['task', 'create', '--title', '提醒接线测试', '--priority', 'P2'])
    assert.equal(created.status, 0, created.stderr)
    const idMatch = /已新建 (T-\d+)/.exec(created.stdout || '')
    assert.ok(idMatch, 'task id parsed from create output')
    const taskId = idMatch[1]
    const started = runCli(root, ['task', 'start', taskId], { PTASK_SESSION: session })
    assert.equal(started.status, 0, started.stderr)

    const config = configFor(root, {})
    const future = Date.now() + 2 * 60 * 60 * 1000 // the task looks 2h stale without touching the DB
    const advisory = await writebackReminder({ root, config, session, cwd: root, nowMs: future })
    assert.ok(advisory, 'advisory rendered for the stale held task')
    assert.match(advisory, new RegExp(taskId))
    assert.match(advisory, /写回提醒/)

    // other session's view stays quiet
    const otherSessionView = await writebackReminder({ root, config, session: 'someone-else', cwd: root, nowMs: future })
    assert.equal(otherSessionView, null)
    // no session (plain terminal) stays quiet
    const noSession = await writebackReminder({ root, config, session: null, cwd: root, nowMs: future })
    assert.equal(noSession, null)
    // disabled config stays quiet
    const disabled = await writebackReminder({ root, config: { ...config, reminder: { ...config.reminder, enabled: false } }, session, cwd: root, nowMs: future })
    assert.equal(disabled, null)
    // a huge threshold stays quiet
    const hugeThreshold = await writebackReminder({ root, config: { ...config, reminder: { ...config.reminder, writebackAfterMinutes: 100000 } }, session, cwd: root, nowMs: future })
    assert.equal(hugeThreshold, null)
    // fresh activity (now) stays quiet
    const fresh = await writebackReminder({ root, config, session, cwd: root, nowMs: Date.now() })
    assert.equal(fresh, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('CLI smoke: reminder wiring never breaks ordinary command output', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-wire-'))
  const session = 'wiring-smoke-session'
  try {
    assert.equal(runCli(root, ['init']).status, 0)
    const created = runCli(root, ['task', 'create', '--title', '接线冒烟', '--priority', 'P2'])
    assert.equal(created.status, 0, created.stderr)
    const taskId = /已新建 (T-\d+)/.exec(created.stdout || '')[1]
    assert.equal(runCli(root, ['task', 'start', taskId], { PTASK_SESSION: session }).status, 0)
    // immediately after start the activity is fresh: no advisory, clean exit, stdout untouched
    const listed = runCli(root, ['task', 'list'], { PTASK_SESSION: session })
    assert.equal(listed.status, 0, listed.stderr)
    assert.doesNotMatch(listed.stderr, /写回提醒/)
    assert.match(listed.stdout, new RegExp(taskId))
    // a write from the command itself also suppresses the advisory
    const noted = runCli(root, ['task', 'note', taskId, '--kind', 'progress', '接线冒烟写回'], { PTASK_SESSION: session })
    assert.equal(noted.status, 0, noted.stderr)
    assert.doesNotMatch(noted.stderr, /写回提醒/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
