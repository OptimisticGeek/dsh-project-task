import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { act } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { storeFor } from '../lib/store.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const CONFIG = normalizeConfig({ version: { auto: false, require: false }, reclaim: { enabled: false } })

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-history-'))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('history stats and prune are scoped: preview changes nothing, confirm deletes only older entries', async () => {
  await withRoot(async (root) => {
    const created = await act(root, CONFIG, { action: 'create', title: '历史清理验证', priority: 'P1', by: 'alice' }, 'alice')
    await act(root, CONFIG, { action: 'start', id: created.task.id, by: 'alice' }, 'alice')
    await act(root, CONFIG, { action: 'context_progress', id: created.task.id, text: '写回一条进展', by: 'alice' }, 'alice')
    const store = storeFor(root, CONFIG)
    const before = await store.historyStats()
    assert.ok(before.count >= 3)
    assert.ok(before.bytes > 0)

    const future = new Date(Date.now() + 86400_000).toISOString()
    const preview = await store.pruneHistory(future, { dryRun: true })
    assert.equal(preview.dryRun, true)
    assert.equal(preview.deleted, 0)
    assert.equal(preview.matched, before.count)
    assert.equal((await store.historyStats()).count, before.count, 'preview never deletes')

    const past = new Date(Date.now() - 86400_000).toISOString()
    const none = await store.pruneHistory(past, { dryRun: false })
    assert.equal(none.matched, 0)
    assert.equal((await store.historyStats()).count, before.count, 'cutoff in the past matches nothing')

    const actual = await store.pruneHistory(future, { dryRun: false })
    assert.equal(actual.deleted, before.count)
    assert.equal((await store.historyStats()).count, 0)
    // Ledger data itself is untouched by history pruning.
    const { getState } = await import('../lib/service.js')
    const state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((task) => task.id === created.task.id).status, 'doing')
  })
})

test('CLI admin history-prune previews by default, requires --confirm to delete, and doctor reports size', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-history-cli-'))
  try {
    const run = (args) => spawnSync(process.execPath, [BIN, '--root', root, ...args], { cwd: root, env: testEnv({ PTASK_RECLAIM: '0' }), encoding: 'utf8', windowsHide: true, timeout: 30_000 })
    assert.equal(run(['init']).status, 0)
    assert.equal(run(['create', '--title', 'CLI 历史清理', '--json']).status, 0)
    assert.equal(run(['start', 'T-0001', '--json']).status, 0)
    const future = new Date(Date.now() + 86400_000).toISOString()

    const preview = JSON.parse(run(['admin', 'history-prune', '--before', future, '--json']).stdout)
    assert.equal(preview.ok, true)
    assert.equal(preview.dryRun, true)
    assert.equal(preview.deleted, 0)
    assert.ok(preview.matched >= 2)
    assert.match(preview.message, /预览/)

    const doctor = JSON.parse(run(['doctor', '--json']).stdout)
    const historyCheck = doctor.checks.find((check) => check.name === 'history')
    assert.match(historyCheck.detail, /SQLite（\d+ 条 · [\d.]+ KB/)

    const confirmed = JSON.parse(run(['admin', 'history-prune', '--before', future, '--confirm', '--json']).stdout)
    assert.equal(confirmed.ok, true)
    assert.equal(confirmed.dryRun, false)
    assert.equal(confirmed.deleted, preview.matched)
    assert.equal(confirmed.after.count, 0)
    const after = JSON.parse(run(['doctor', '--json']).stdout).checks.find((check) => check.name === 'history')
    assert.match(after.detail, /SQLite（0 条 · 0 KB/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('history.retentionDays config: default 0 (keep forever), accepts positive retention', () => {
  assert.equal(normalizeConfig({}).history.retentionDays, 0)
  assert.equal(normalizeConfig({ history: { retentionDays: 90 } }).history.retentionDays, 90)
  assert.equal(normalizeConfig({ history: { retentionDays: -5 } }).history.retentionDays, 0)
})