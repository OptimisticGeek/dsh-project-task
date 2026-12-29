import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { act, getState, getTask, reclaimStaleTasks } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { buildProgressView } from '../lib/progress-data.js'
import { presenceDir } from '../lib/presence.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const CONFIG = normalizeConfig({ version: { auto: false, require: false }, reclaim: { enabled: true, afterMinutes: 360 } })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-reclaim-'))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('stale doing claims are released back to open with a handoff record, never completed or archived', async () => {
  await withRoot(async (root) => {
    const created = await act(root, CONFIG, { action: 'create', title: '长时间没人接手的实现', priority: 'P1', by: 'alice' }, 'alice')
    const id = created.task.id
    await act(root, CONFIG, { action: 'start', id, by: 'alice' }, 'alice')
    await act(root, CONFIG, { action: 'context_progress', id, text: '接口骨架已完成，等待接入真实数据', by: 'alice' }, 'alice')
    const before = await getState(root, CONFIG, {})
    const doing = before.board.tasks.find((task) => task.id === id)
    assert.equal(doing.status, 'doing')
    assert.equal(doing.holder, 'alice')

    // Still inside the lease: nothing changes.
    const early = await reclaimStaleTasks(root, CONFIG, { nowMs: Date.now() + 60_000, afterMs: 360 * 60_000 })
    assert.deepEqual(early.reclaimed, [])
    assert.equal((await getState(root, CONFIG, {})).board.tasks.find((task) => task.id === id).status, 'doing')

    // Disabled explicitly: never sweeps even when long overdue.
    const disabled = await reclaimStaleTasks(root, CONFIG, { nowMs: Date.now() + 48 * 3600_000, afterMs: 1, enabled: false })
    assert.equal(disabled.disabled, true)
    assert.deepEqual(disabled.reclaimed, [])
    assert.equal((await getState(root, CONFIG, {})).board.tasks.find((task) => task.id === id).status, 'doing')

    // Dry run reports an actionable candidate without writing.
    const preview = await reclaimStaleTasks(root, CONFIG, { nowMs: Date.now() + 7 * 3600_000, afterMs: 6 * 3600_000, dryRun: true })
    assert.equal(preview.dryRun, true)
    assert.deepEqual(preview.reclaimed, [])
    assert.equal(preview.candidates.length, 1)
    assert.equal(preview.candidates[0].id, id)
    assert.equal(preview.candidates[0].holder, 'alice')
    assert.match(preview.message, /自动回收预览/)
    assert.equal((await getState(root, CONFIG, {})).board.tasks.find((task) => task.id === id).status, 'doing')

    const now = Date.now() + 7 * 3600_000
    const result = await reclaimStaleTasks(root, CONFIG, { nowMs: now, afterMs: 6 * 3600_000 })
    assert.equal(result.ok, true)
    assert.equal(result.reclaimed.length, 1)
    assert.equal(result.reclaimed[0].id, id)
    assert.equal(result.reclaimed[0].previousHolder, 'alice')
    assert.equal(result.reclaimed[0].title, '长时间没人接手的实现')
    assert.match(result.message, /已自动回收 1 个/)
    assert.match(result.message, /未完成或归档任何任务/)

    const state = await getState(root, CONFIG, {})
    const task = state.board.tasks.find((entry) => entry.id === id)
    assert.equal(task.status, 'open', 'reclaimed work returns to the ready pool')
    assert.equal(task.holder, null)
    assert.equal(task.releasedBy, 'auto')
    assert.equal(task.doneAt, null)
    assert.equal(task.doneEvidence, null)
    assert.equal(task.doneVersion, null)
    assert.equal(task.context.progress, '接口骨架已完成，等待接入真实数据', 'real progress is preserved, not overwritten by a generic interruption string')
    const handoff = task.context.openLoops.at(-1)
    assert.match(handoff.text, /^\[自动回收\]/)
    assert.match(handoff.text, /原负责人 alice/)
    assert.match(handoff.text, /420 分钟没有写回实际进展/)
    assert.match(handoff.text, /已有进展已保留/)
    assert.equal(handoff.by, 'auto')
    assert.equal(state.archived.length, 0, 'reclaim never archives')
    assert.equal(state.counts.open, 1)
    assert.equal(state.counts.doing, 0)

    const detail = await getTask(root, CONFIG, id, {})
    assert.equal(detail.history[0].action, 'reclaim_stale')
    assert.equal(detail.history[0].by, 'auto')
    assert.ok(detail.history.some((entry) => entry.action === 'context_progress'), 'progress history is retained')

    // Idempotent: another sweep sees no doing task and changes nothing.
    const again = await reclaimStaleTasks(root, CONFIG, { nowMs: now + 3600_000, afterMs: 1 })
    assert.deepEqual(again.reclaimed, [])
    assert.equal((await getTask(root, CONFIG, id, {})).history.length, detail.history.length)
  })
})

test('reclaim ignores active, completed, blocked and open work and respects configuration', async () => {
  await withRoot(async (root) => {
    const make = async (title, by = 'tester') => (await act(root, CONFIG, { action: 'create', title, priority: 'P1', by }, by)).task.id
    const active = await make('刚写过进展的进行中')
    await act(root, CONFIG, { action: 'start', id: active, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'context_progress', id: active, text: '正在实现第二部分', by: 'tester' }, 'tester')
    const finished = await make('已经完成')
    await act(root, CONFIG, { action: 'start', id: finished, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: finished, version: 'v1', evidence: '测试通过', by: 'tester' }, 'tester')
    const blocked = await make('被阻塞')
    await act(root, CONFIG, { action: 'block', id: blocked, reason: '等审批', by: 'tester' }, 'tester')
    const open = await make('尚未开始')
    const recent = await reclaimStaleTasks(root, CONFIG, { nowMs: Date.now() + 30_000, afterMs: 60_000 })
    assert.deepEqual(recent.reclaimed, [], 'only doing tasks inside grace are untouched')
    assert.equal(recent.checked, 1)
    const state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((task) => task.id === active).status, 'doing')
    assert.equal(state.board.tasks.find((task) => task.id === finished).status, 'done')
    assert.equal(state.board.tasks.find((task) => task.id === blocked).status, 'blocked')
    assert.equal(state.board.tasks.find((task) => task.id === open).status, 'open')
    assert.equal(normalizeConfig({}).reclaim.enabled, true)
    assert.equal(normalizeConfig({}).reclaim.afterMinutes, 360)
    assert.deepEqual(normalizeConfig({ reclaim: { enabled: false, afterMinutes: 15 } }).reclaim, { enabled: false, afterMinutes: 15 })
    assert.deepEqual(normalizeConfig({ reclaim: { afterMinutes: -5 } }).reclaim, { enabled: true, afterMinutes: 1 })
  })
})

test('any normal ptask CLI command lazily reclaims overdue doing tasks and keeps JSON stdout clean', async () => {
  await withRoot(async (root) => {
    const run = (args, extra = {}) => spawnSync(process.execPath, [BIN, '--root', root, ...args], { encoding: 'utf8', windowsHide: true, env: testEnv({ PTASK_DETAIL_AUTOSTART: '0', ...extra }) })
    let result = run(['init'])
    assert.equal(result.status, 0, result.stderr)
    result = run(['create', '--title', '自动回收验证', '--priority', 'P1', '--json'])
    assert.equal(result.status, 0, result.stderr)
    const id = JSON.parse(result.stdout).task.id
    result = run(['start', id, '--json'])
    assert.equal(result.status, 0, result.stderr)
    result = run(['note', 'progress', id, '已做到第二步，还差验证', '--json'])
    assert.equal(result.status, 0, result.stderr)
    await sleep(30)

    // Pure reads no longer sweep: show is side-effect free.
    result = run(['show', id, '--json', '--full'], { PTASK_RECLAIM_AFTER_MS: '10' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).task.status, 'doing', 'read command does not mutate the ledger')
    assert.doesNotMatch(result.stderr, /自动回收/)

    // A mutating command still sweeps lazily before doing its own work.
    result = run(['update', id, '--notes', '触发惰性清扫', '--json'], { PTASK_RECLAIM_AFTER_MS: '10' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stderr, /自动回收 1 个长期无写回的任务占用/)
    const shown = JSON.parse(run(['show', id, '--json', '--full'], { PTASK_RECLAIM: '0' }).stdout)
    assert.equal(shown.task.status, 'open')
    assert.equal(shown.task.holder, null)
    assert.equal(shown.task.releasedBy, 'auto')
    assert.equal(shown.task.context.progress, '已做到第二步，还差验证')
    assert.match(shown.task.context.openLoops.at(-1).text, /自动回收/)
    assert.equal(shown.task.doneEvidence, null)
    assert.equal(JSON.parse(result.stdout).ok, true, 'stderr notice never corrupts stdout JSON')

    // Disabling via environment prevents automatic and manual sweeps.
    result = run(['create', '--title', '关闭自动回收', '--json'])
    const second = JSON.parse(result.stdout).task.id
    run(['start', second, '--json'])
    await sleep(30)
    result = run(['admin', 'reclaim-stale', '--dry-run', '--json'], { PTASK_RECLAIM_AFTER_MS: '10', PTASK_RECLAIM: '0' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).disabled, true)
    assert.equal(JSON.parse(run(['show', second, '--json'], { PTASK_RECLAIM: '0' }).stdout).task.status, 'doing')
  })
})

test('presence-aware lease keeps a silent doing task while its holding session is still active', async () => {
  const SESSION_A = 'session-aaaaaaaa7777-7777-7777-7777-777777777777'
  await withRoot(async (root) => {
    const created = await act(root, CONFIG, { action: 'create', title: '长任务活跃会话', priority: 'P1', by: 'alice', session: SESSION_A }, 'alice')
    const id = created.task.id
    await act(root, CONFIG, { action: 'start', id, by: 'alice', session: SESSION_A }, 'alice')
    const now = Date.now()
    const dir = presenceDir(process.env)
    mkdirSync(dir, { recursive: true })
    const heartbeat = path.join(dir, `${SESSION_A}.json`)
    const writeHeartbeat = (lastSeenMs) => {
      writeFileSync(heartbeat, JSON.stringify({ id: SESSION_A, lastSeenAt: new Date(lastSeenMs).toISOString(), lastCommand: 'note' }), 'utf8')
    }

    // Task went silent 7h ago, but the session heartbeat is only 5h old:
    // within the 6h lease the session is still active -> keep the hold.
    writeHeartbeat(now + 2 * 3600_000)
    const kept = await reclaimStaleTasks(root, CONFIG, { nowMs: now + 7 * 3600_000, afterMs: 6 * 3600_000 })
    assert.deepEqual(kept.reclaimed, [])
    assert.equal(kept.activeHolds.length, 1)
    assert.equal(kept.activeHolds[0].id, id)
    let state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((task) => task.id === id).status, 'doing')
    assert.equal(state.board.tasks.find((task) => task.id === id).holderSession, SESSION_A)

    // Heartbeat is now 9h old at the same evaluation time -> session gone -> reclaim.
    writeHeartbeat(now - 2 * 3600_000)
    const reclaimed = await reclaimStaleTasks(root, CONFIG, { nowMs: now + 7 * 3600_000, afterMs: 6 * 3600_000 })
    assert.equal(reclaimed.reclaimed.length, 1)
    assert.equal(reclaimed.reclaimed[0].id, id)
    state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((task) => task.id === id).status, 'open')
  })
})

test('--no-sweep opts a mutating command out of lazy reclaim for that invocation', async () => {
  await withRoot(async (root) => {
    const run = (args, extra = {}) => spawnSync(process.execPath, [BIN, '--root', root, ...args], { encoding: 'utf8', windowsHide: true, env: testEnv({ PTASK_DETAIL_AUTOSTART: '0', ...extra }) })
    assert.equal(run(['init']).status, 0)
    const created = JSON.parse(run(['create', '--title', '免清扫验证', '--json']).stdout)
    const id = created.task.id
    assert.equal(run(['start', id, '--json']).status, 0)
    await sleep(30)
    const skipped = run(['update', id, '--notes', '先不回收', '--no-sweep', '--json'], { PTASK_RECLAIM_AFTER_MS: '10' })
    assert.equal(skipped.status, 0, skipped.stderr)
    assert.doesNotMatch(skipped.stderr, /自动回收/)
    assert.equal(JSON.parse(run(['show', id, '--json'], { PTASK_RECLAIM: '0' }).stdout).task.status, 'doing')
  })
})

test('polling the read-only progress projection triggers lazy reclaim without a CLI write', async () => {
  await withRoot(async (root) => {
    const created = await act(root, CONFIG, { action: 'create', title: '只剩进度页在轮询', priority: 'P1', by: 'alice' }, 'alice')
    await act(root, CONFIG, { action: 'start', id: created.task.id, by: 'alice' }, 'alice')
    const view = await buildProgressView(root, normalizeConfig({ version: { auto: false, require: false }, reclaim: { enabled: true, afterMinutes: 1 } }), {
      projectId: 'prj_test',
      reclaim: { nowMs: Date.now() + 5 * 60_000, afterMs: 60_000 },
    })
    assert.equal(view.tasks.some((task) => task.id === created.task.id), true, 'the task is still visible in the project')
    const projected = view.tasks.find((task) => task.id === created.task.id)
    assert.equal(projected.status, 'open', 'progress polling performed the lazy sweep')
    assert.equal(projected.expanded, false)
    assert.equal(projected.holder, null)
    const detail = await getTask(root, normalizeConfig({ version: { auto: false, require: false } }), created.task.id, {})
    assert.equal(detail.history[0].action, 'reclaim_stale')
    assert.match(detail.task.context.openLoops.at(-1).text, /自动回收/)
  })
})
