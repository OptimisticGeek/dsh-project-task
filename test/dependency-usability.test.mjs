/**
 * T-0550: dependency-management usability regression tests.
 *
 * Covers the contract-parallel friction observed in multi-agent development:
 * - comma/repeated --blocked-by multi-id adds and removes (atomic, all-or-nothing)
 * - --dep-type alias accepted on dep add (the old surface silently ignored it)
 * - dep update changes an existing edge type/note (the missing hard->soft move)
 * - unknown dep flags fail loudly instead of being ignored
 * - re-adding an existing dependency conflicts and points at dep update
 * - help renders the update row and the comma multi-id forms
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-dep-usability-'))
  try { await runTest(root) } finally { await rm(root, { recursive: true, force: true }) }
}

function run(root, args, extraEnv = {}) {
  return spawnSync(process.execPath, [pickBin(args), '--root', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: 'dep-usability-test', DSH_SESSION_ID: 'session-dsh-dep-test', PTASK_RECLAIM: '0', ...extraEnv },
  })
}

function json(root, args, extraEnv = {}) {
  const result = run(root, [...args, '--json'], extraEnv)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

function createTask(root, title) {
  const res = json(root, ['task', 'create', '--title', title])
  assert.equal(res.status, 0, res.stderr)
  return res.data.task.id
}

test('dep add accepts comma and repeated --blocked-by; an unknown id rolls the whole batch back', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const a = createTask(root, '任务甲')
    const b = createTask(root, '任务乙')
    const c = createTask(root, '任务丙')
    const added = json(root, ['task', 'dependency', 'add', a, '--blocked-by', b + ',' + c])
    assert.equal(added.status, 0, added.stderr)
    const listed = json(root, ['task', 'dependency', 'list', a])
    assert.equal(listed.status, 0)
    assert.deepEqual(listed.data.dependsOn.map((d) => d.id).sort(), [b, c].sort())
    // repeated-flag form parses each id (existing edges -> CONFLICT, not NOT_FOUND)
    const repeated = json(root, ['task', 'dependency', 'add', a, '--blocked-by', b, '--blocked-by', c])
    assert.equal(repeated.status, 4)
    assert.ok(repeated.stderr.includes(b))
    // atomicity: a batch with one unknown id leaves no partial edges
    const bad = json(root, ['task', 'dependency', 'add', a, '--blocked-by', b + ',T-9999'])
    assert.equal(bad.status, 3) // NOT_FOUND
    assert.ok(bad.stderr.includes('T-9999'))
    const after = json(root, ['task', 'dependency', 'list', a])
    assert.deepEqual(after.data.dependsOn.map((d) => d.id).sort(), [b, c].sort(), 'failed batch must not leave partial edges')
  })
})

test('dep add honors --dep-type (alias of --type) instead of silently defaulting to hard', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const a = createTask(root, '任务甲')
    const b = createTask(root, '任务乙')
    const c = createTask(root, '任务丙')
    const soft = json(root, ['task', 'dependency', 'add', a, '--blocked-by', b, '--dep-type', 'soft'])
    assert.equal(soft.status, 0, soft.stderr)
    const hard = json(root, ['task', 'dependency', 'add', a, '--blocked-by', c, '--type', 'hard'])
    assert.equal(hard.status, 0, hard.stderr)
    const listed = json(root, ['task', 'dependency', 'list', a])
    const byId = Object.fromEntries(listed.data.dependsOn.map((d) => [d.id, d]))
    assert.equal(byId[b].type, 'soft')
    assert.equal(byId[c].type, 'hard')
  })
})

test('dep update changes an existing edge type and note; guards stay loud', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const a = createTask(root, '任务甲')
    const b = createTask(root, '任务乙')
    json(root, ['task', 'dependency', 'add', a, '--blocked-by', b])
    const updated = json(root, ['task', 'dependency', 'update', a, '--blocked-by', b, '--dep-type', 'soft', '--note', '契约先行'])
    assert.equal(updated.status, 0, updated.stderr)
    assert.ok(updated.data.message.includes('soft'))
    const listed = json(root, ['task', 'dependency', 'list', a])
    assert.equal(listed.data.dependsOn[0].type, 'soft')
    assert.equal(listed.data.dependsOn[0].note, '契约先行')
    // nothing to update -> INVALID
    const nothing = json(root, ['task', 'dependency', 'update', a, '--blocked-by', b])
    assert.equal(nothing.status, 5)
    assert.ok(nothing.stderr.includes('至少一项'))
    // invalid type -> INVALID
    const badType = json(root, ['task', 'dependency', 'update', a, '--blocked-by', b, '--dep-type', 'medium'])
    assert.equal(badType.status, 5)
    // missing edge -> NOT_FOUND pointing at dep add
    const missing = json(root, ['task', 'dependency', 'update', a, '--blocked-by', 'T-9999', '--dep-type', 'soft'])
    assert.equal(missing.status, 3)
    assert.ok(missing.stderr.includes('dependency add'))
  })
})

test('re-adding an existing dependency conflicts and points at dep update', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const a = createTask(root, '任务甲')
    const b = createTask(root, '任务乙')
    json(root, ['task', 'dependency', 'add', a, '--blocked-by', b])
    const again = json(root, ['task', 'dependency', 'add', a, '--blocked-by', b])
    assert.equal(again.status, 4) // CONFLICT
    assert.ok(again.stderr.includes('dependency update'))
  })
})

test('dep subcommands reject unknown flags instead of ignoring them', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const a = createTask(root, '任务甲')
    const b = createTask(root, '任务乙')
    const typo = json(root, ['task', 'dependency', 'add', a, '--blocked-by', b, '--dep-typee', 'soft'])
    assert.equal(typo.status, 5)
    assert.ok(typo.stderr.includes('--dep-typee'))
    // valid flags still pass the guard
    const okFlag = json(root, ['task', 'dependency', 'add', a, '--blocked-by', b, '--note', '备注'])
    assert.equal(okFlag.status, 0, okFlag.stderr)
    // unknown subcommand fails loudly
    const badSub = json(root, ['task', 'dependency', 'toggle', a, '--blocked-by', b])
    assert.equal(badSub.status, 5)
    assert.ok(badSub.stderr.includes('list / add / remove / update'))
  })
})

test('dep remove accepts comma-separated ids and the positional form still works', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const a = createTask(root, '任务甲')
    const b = createTask(root, '任务乙')
    const c = createTask(root, '任务丙')
    json(root, ['task', 'dependency', 'add', a, '--blocked-by', b + ',' + c])
    const removed = json(root, ['task', 'dependency', 'remove', a, '--blocked-by', b + ',' + c])
    assert.equal(removed.status, 0, removed.stderr)
    const listed = json(root, ['task', 'dependency', 'list', a])
    assert.equal(listed.data.dependsOn.length, 0)
    // positional single-edge form (backward compatibility)
    json(root, ['task', 'dependency', 'add', a, b])
    const listed2 = json(root, ['task', 'dependency', 'list', a])
    assert.deepEqual(listed2.data.dependsOn.map((d) => d.id), [b])
  })
})

test('dependency help lists the update row and comma multi-id forms', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const help = run(root, ['task', 'dependency', '--help'])
    assert.equal(help.status, 0)
    assert.ok(help.stdout.includes('update <id> --blocked-by'))
    assert.ok(help.stdout.includes('blocked-by <id[,id...]>'))
    assert.ok(help.stdout.includes('--dep-type'))
  })
})
