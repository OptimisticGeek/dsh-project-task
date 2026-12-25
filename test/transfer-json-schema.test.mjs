import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))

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
