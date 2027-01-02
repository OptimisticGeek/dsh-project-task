/**
 * T-0552: CLI guidance completion regression tests.
 *
 * - milestone link: the detail page renders #M-xxxx anchors, but no command
 *   produced milestone links before (task show --link rejects M- ids, the removed
 *   `detail link` hint pointed there). Now milestone link generates the url and
 *   validates existence/format.
 * - task show --link regression: task links keep working.
 * - the complete guard names the remedy (task start) instead of just refusing.
 * - milestone help lists the new link action.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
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

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-guidance-'))
  try { await runTest(root) } finally { await rm(root, { recursive: true, force: true }) }
}

function run(root, args, extraEnv = {}) {
  return spawnSync(process.execPath, [pickBin(args), '--root', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
    env: { ...testEnv(), PTASK_SESSION: 'cli-guidance-test', DSH_SESSION_ID: 'session-dsh-guidance-test', PTASK_RECLAIM: '0', ...extraEnv },
  })
}

function json(root, args, extraEnv = {}) {
  const result = run(root, [...args, '--json'], extraEnv)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('milestone link generates a #M- anchor url and validates existence and format', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    // milestones belong to a version — seed an active one first
    const seeded = json(root, ['version', 'create', 'v9.9.9', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(seeded.status, 0, seeded.stderr)
    const ms = json(root, ['milestone', 'create', '--name', '指引里程碑', '--description', '目标', '--deliverable', '交付物', '--criteria', '标准'])
    assert.equal(ms.status, 0, ms.stderr)
    const code = ms.data.milestone.code
    // registration happens on any project command; status is the documented one
    assert.equal(run(root, ['status']).status, 0)
    const linked = json(root, ['milestone', 'link', code])
    assert.equal(linked.status, 0, linked.stderr)
    assert.ok(linked.data.url.includes('#' + code), 'url carries the milestone anchor: ' + linked.data.url)
    assert.equal(linked.data.milestone.id, code)
    assert.ok(linked.data.url.startsWith('http://127.0.0.1:'))
    // unknown milestone -> NOT_FOUND
    const missing = json(root, ['milestone', 'link', 'M-9999'])
    assert.equal(missing.status, 3)
    assert.ok(missing.stderr.includes('M-9999'))
    // bad format -> INVALID (no auto-correction)
    const bad = json(root, ['milestone', 'link', 'X-1234'])
    assert.equal(bad.status, 5)
    // missing id -> INVALID
    const none = json(root, ['milestone', 'link'])
    assert.equal(none.status, 5)
  })
})

test('task show --link still generates task links (regression)', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['task', 'create', '--title', '链接任务'])
    assert.equal(created.status, 0, created.stderr)
    const id = created.data.task.id
    assert.equal(run(root, ['status']).status, 0)
    const linked = json(root, ['task', 'show', id, '--link'])
    assert.equal(linked.status, 0, linked.stderr)
    assert.ok(linked.data.url.includes('#' + id), 'url carries the task anchor: ' + linked.data.url)
    assert.equal(linked.data.task.id, id)
  })
})

test('completing a not-started task names the remedy instead of just refusing', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['task', 'create', '--title', '守卫任务'])
    const id = created.data.task.id
    const done = json(root, ['task', 'complete', id, '--evidence', '证据'])
    assert.equal(done.status, 4) // CONFLICT
    assert.ok(done.stderr.includes('task start ' + id), 'message names the start remedy: ' + done.stderr)
  })
})

test('milestone help lists the link action', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const help = run(root, ['milestone', '--help'])
    assert.equal(help.status, 0)
    assert.ok(help.stdout.includes('link'))
  })
})

test('starting a task whose hard dependency is unfinished names the soft-dependency remedy', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const dep = json(root, ['task', 'create', '--title', '依赖任务'])
    const depId = dep.data.task.id
    const target = json(root, ['task', 'create', '--title', '契约任务', '--blocked-by', depId])
    const targetId = target.data.task.id
    const started = json(root, ['task', 'start', targetId])
    assert.equal(started.status, 10) // NOT_READY
    assert.ok(
      started.stderr.includes(`dependency update ${targetId} --blocked-by ${depId} --dep-type soft`),
      'message names the dependency update remedy: ' + started.stderr,
    )
  })
})

test('a soft dependency does not block start; start help names the soft semantics', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const dep = json(root, ['task', 'create', '--title', '契约依赖'])
    const depId = dep.data.task.id
    const target = json(root, ['task', 'create', '--title', '契约先行', '--blocked-by', depId, '--dep-type', 'soft'])
    const targetId = target.data.task.id
    const started = json(root, ['task', 'start', targetId])
    assert.equal(started.status, 0, started.stderr)
    const help = run(root, ['task', 'start', '--help'])
    assert.equal(help.status, 0)
    assert.ok(help.stdout.includes('soft'), 'start help mentions soft dependencies')
  })
})
