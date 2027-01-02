/**
 * T-0533 (E1): `ptask status` closeout summary must render numeric counts.
 * `evaluateCloseout` exposes `open/doing/blocked` as task arrays; the summary
 * line used to interpolate those arrays directly and printed `[object Object]`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

function run(root, args) {
  return spawnSync(process.execPath, [pickBin(args), '--project', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'status-summary-session', PTASK_ACTOR: 'status-tester' }),
  })
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-status-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('status closeout summary is readable with zero open tasks', async () => {
  await withRoot(async (root) => {
    const result = run(root, ['status'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /收口：台账已清零/)
    assert.doesNotMatch(result.stdout, /\[object Object\]/)
  })
})

test('status closeout summary counts open/doing/blocked arrays instead of stringifying them', async () => {
  await withRoot(async (root) => {
    for (const title of ['待办任务', '进行中任务', '阻塞任务']) {
      const created = run(root, ['task', 'create', '--title', title, '--json'])
      assert.equal(created.status, 0, created.stderr)
    }
    assert.equal(run(root, ['task', 'start', 'T-0002', '--json']).status, 0)
    assert.equal(run(root, ['task', 'start', 'T-0003', '--json']).status, 0)
    const blocked = run(root, ['task', 'block', 'T-0003', '--reason', '等待外部确认', '--waiting-on', 'boss', '--json'])
    assert.equal(blocked.status, 0, blocked.stderr)

    const result = run(root, ['status'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /收口：未清零（待办 1 · 进行中 1 · 阻塞 1）/)
    assert.doesNotMatch(result.stdout, /\[object Object\]/)
    assert.doesNotMatch(result.stdout, /待办 T-/)
  })
})

test('status closeout summary reflects multiple open tasks and zero doing/blocked', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['task', 'create', '--title', '待办一', '--json']).status, 0)
    assert.equal(run(root, ['task', 'create', '--title', '待办二', '--json']).status, 0)
    const result = run(root, ['status'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /收口：未清零（待办 2 · 进行中 0 · 阻塞 0）/)
    assert.doesNotMatch(result.stdout, /\[object Object\]/)
  })
})
