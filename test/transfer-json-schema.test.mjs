import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'
import { normalizeConfig } from '../lib/config.js'
import { orgStoreFor, initOrg } from '../lib/org.js'
import { storeFor } from '../lib/store.js'
import { importRows } from '../lib/transfer.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], { encoding: 'utf8', windowsHide: true, env: testEnv() })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr }
}

async function withRoots(count, runTest) {
  const roots = []
  try {
    for (let i = 0; i < count; i += 1) roots.push(await mkdtemp(path.join(os.tmpdir(), 'ptask-json-')))
    await runTest(...roots)
  } finally {
    for (const root of roots) await rm(root, { recursive: true, force: true })
  }
}

/** Build a small board and export it as JSON. Returns the payload. */
async function fixture(root) {
  assert.equal(run(root, ['init']).status, 0)
  assert.equal(run(root, ['task', 'create', '--title', '父任务', '--priority', 'P0']).status, 0)
  assert.equal(run(root, ['task', 'create', '--title', '子任务A', '--parent', 'T-0001', '--notes', '做什么 + 验收']).status, 0)
  assert.equal(run(root, ['task', 'create', '--title', '子任务B', '--parent', 'T-0001']).status, 0)
  assert.equal(run(root, ['task', 'dep', 'add', 'T-0003', '--blocked-by', 'T-0002']).status, 0)
  assert.equal(run(root, ['context', 'decision', 'T-0002', '决策一：复用 OCR']).status, 0)

  const exported = run(root, ['admin', 'export', '--format', 'json', '--scope', 'all'])
  assert.equal(exported.status, 0, exported.stderr)
  const file = exported.stdout.trim().split(/\r?\n/).pop().trim()
  return JSON.parse(await readFile(file, 'utf8'))
}

/**
 * Regression: `--help` used to print one global blob for every command, so the
 * flags of a specific action were undiscoverable without reading CLI source.
 */

test('JSON export/import round-trips structure and is idempotent', async () => {
  await withRoots(2, async (source, target) => {
    const payload = await fixture(source)
    assert.equal(payload.kind, 'ptask.tasks')
    assert.equal(payload.count, 3)
    assert.deepEqual(payload.tasks[2].dependsOn, ['T-0002'])

    const file = path.join(target, 'in.json')
    await writeFile(file, JSON.stringify(payload), 'utf8')
    assert.equal(run(target, ['init']).status, 0)

    const dry = json(target, ['admin', 'import-file', 'in.json', '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.equal(dry.data.created, 3)
    assert.equal(dry.data.updated, 0)
    assert.equal(json(target, ['task', 'list']).data.tasks.length, 0, 'dry-run must not write')

    const go = json(target, ['admin', 'import-file', 'in.json'])
    assert.equal(go.status, 0, go.stderr)
    assert.deepEqual(go.data.rows.map((row) => row.result), ['created', 'created', 'created'])
    assert.deepEqual(go.data.rows.map((row) => row.id), ['T-0001', 'T-0002', 'T-0003'])

    const board = json(target, ['task', 'list', '--full'])
    assert.equal(board.data.tasks.length, 3)
    assert.equal(board.data.tasks[1].parentId, 'T-0001')
    assert.deepEqual(board.data.tasks[2].dependsOn.map((dep) => dep.id), ['T-0002'])
    assert.equal(board.data.tasks[1].context.decisions[0].text, '决策一：复用 OCR')

    const again = json(target, ['admin', 'import-file', 'in.json'])
    assert.equal(again.data.created, 0)
    assert.equal(again.data.updated, 0)
    assert.equal(again.data.unchanged, 3)
  })
})

/**
 * org v2 transfer coverage (T-0435): schema 2 exports carry the milestone org
 * position (milestoneCode/milestoneLabel/versionCode) instead of the retired
 * stageCode; legacy schema-1 rows with stageCode fields import safely (the
 * stage layer is retired, 2026-12-28); flat-row imports with a 阶段 column
 * warn STAGE_COLUMN_IGNORED and map the 里程碑 column instead.
 */
test('schema 2 JSON export carries milestone org fields and round-trips them', async () => {
  await withRoots(2, async (source, target) => {
    assert.equal(run(source, ['init']).status, 0)
    assert.equal(run(source, ['version', 'create', 'v1.0.0', '--name', '传输版本', '--description', '目标/范围/验收口径', '--activate']).status, 0)
    const ms = json(source, ['milestone', 'create', '--name', '实现', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(ms.status, 0, ms.stderr)
    const code = ms.data.milestone.code
    assert.equal(run(source, ['create', '--title', '挂里程碑导出', '--milestone', code]).status, 0)

    const exported = run(source, ['admin', 'export', '--format', 'json', '--scope', 'all'])
    assert.equal(exported.status, 0, exported.stderr)
    const file = exported.stdout.trim().split(/\r?\n/).pop().trim()
    const payload = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(payload.kind, 'ptask.tasks')
    assert.equal(payload.schema, 2, 'the transfer JSON schema is 2 under org v2')
    assert.equal(payload.count, 1)
    assert.equal(payload.tasks[0].milestoneCode, code)
    assert.equal(payload.tasks[0].milestoneLabel, 'v1.0.0-M1')
    assert.equal(payload.tasks[0].versionCode, 'v1.0.0')
    assert.equal(payload.tasks[0].stageCode, undefined, 'the retired stage field never ships')

    // The target rebuilds the same org shape, then imports the payload.
    assert.equal(run(target, ['init']).status, 0)
    assert.equal(run(target, ['version', 'create', 'v1.0.0', '--name', '传输版本', '--description', '目标/范围/验收口径', '--activate']).status, 0)
    assert.equal(run(target, ['milestone', 'create', '--name', '实现', '--description', '目标', '--deliverable', '交付物']).status, 0)
    const inFile = path.join(target, 'in.json')
    await writeFile(inFile, JSON.stringify(payload), 'utf8')
    const imported = json(target, ['admin', 'import-file', 'in.json'])
    assert.equal(imported.status, 0, imported.stderr)
    assert.equal(imported.data.created, 1)
    const board = json(target, ['task', 'list', '--full'])
    assert.equal(board.data.tasks.length, 1)
    assert.equal(board.data.tasks[0].milestoneCode, code)
    assert.equal(board.data.tasks[0].milestoneLabel, 'v1.0.0-M1')
  })
})

test('legacy schema-1 JSON rows with stageCode import safely into the milestone inbox', async () => {
  await withRoots(1, async (target) => {
    assert.equal(run(target, ['init']).status, 0)
    const legacy = {
      kind: 'ptask.tasks',
      schema: 1,
      count: 2,
      tasks: [
        { id: 'T-0001', title: '旧导出任务', stageCode: 'S-0001' },
        { id: 'T-0002', title: '双字段任务', stageCode: 'S-0001', milestoneCode: 'default' },
      ],
    }
    const inFile = path.join(target, 'legacy.json')
    await writeFile(inFile, JSON.stringify(legacy), 'utf8')
    const imported = json(target, ['admin', 'import-file', 'legacy.json'])
    assert.equal(imported.status, 0, imported.stderr)
    assert.equal(imported.data.created, 2)
    const board = json(target, ['task', 'list', '--full'])
    assert.equal(board.data.tasks.length, 2)
    for (const task of board.data.tasks) {
      // The stage layer is retired: stageCode is ignored, tasks land in the inbox.
      assert.equal(task.milestoneCode, 'default')
      assert.equal(task.stageCode, undefined)
    }
  })
})

test('flat-row import ignores the retired 阶段 column with a STAGE_COLUMN_IGNORED notice', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-transfer-flat-'))
  const CONFIG = normalizeConfig({ version: { auto: false, require: false } })
  try {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    await store.createVersion({ code: 'v1.0.0', name: '一', description: '目标' }, 'tester')
    const ms = await store.createMilestone({ name: '实现', versionCode: 'v1.0.0', description: '目标', deliverable: '交付物' }, 'tester')
    const boardStore = storeFor(root, CONFIG)
    const org = await store.read()
    const result = await importRows(boardStore, [
      { title: '带阶段列的任务', stage: 'S-0001', milestone: ms.result.milestone.code },
      { title: '只有阶段列的任务', stage: 'S-0002' },
    ], { org })
    assert.equal(result.imported, 2)
    const notice = result.notices.find((entry) => entry.code === 'STAGE_COLUMN_IGNORED')
    assert.ok(notice, 'the retired stage column produces an ignore notice')
    assert.match(notice.message, /阶段层已退役/)
    const byTitle = new Map(result.board.tasks.map((task) => [task.title, task]))
    assert.equal(byTitle.get('带阶段列的任务').milestoneCode, ms.result.milestone.code, 'the 里程碑 column still maps')
    assert.equal(byTitle.get('只有阶段列的任务').milestoneCode, 'default', 'stage-only rows fall back to the inbox')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
