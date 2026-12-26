/**
 * Command contract tests (T-0314): every top-level command the skill
 * `project-task-board` teaches must actually route and run against a temporary
 * ledger. Catches drift in both directions:
 *
 * 1. the skill teaches `ptask X` but the router does not know X — the original
 *    bug: `unblock`/`reopen`/`dep` were documented top-level yet only existed
 *    under `ptask task ...`;
 * 2. the high-frequency daily flow silently regresses (state machine, gates).
 *
 * The verb list is parsed from the skill document itself, so updating the skill
 * without wiring the router (or vice versa) fails here instead of in a user's
 * session. Lines that talk about REMOVED commands are skipped on purpose.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const SKILL_CLI = fileURLToPath(new URL('../skill/project-task-board/references/cli.md', import.meta.url))

function run(root, args, extraEnv = {}) {
  const rootArgs = root ? ['--root', root] : []
  return spawnSync(process.execPath, [BIN, ...rootArgs, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: 'contract-test-session', ...extraEnv },
  })
}

function json(root, args, extraEnv = {}) {
  const result = run(root, [...args, '--json'], extraEnv)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-contract-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** Top-level verbs taught by the skill cli.md (tables + code blocks). */
function taughtVerbs(text) {
  const verbs = new Set()
  for (const line of text.split('\n')) {
    if (line.includes('移除')) continue // the "已从 CLI 移除" section documents retired commands
    for (const match of line.matchAll(/ptask\s+([a-z][a-z0-9-]*)/g)) verbs.add(match[1])
  }
  return verbs
}

test('skill cli.md daily verbs all route at the top level (no 未知命令)', async () => {
  const text = await readFile(SKILL_CLI, 'utf8')
  const verbs = taughtVerbs(text)
  // Guard the parser itself: the verbs behind T-0314 and the daily six must be present.
  for (const expected of ['unblock', 'reopen', 'dep', 'start', 'done', 'block', 'release', 'create', 'status', 'ready', 'show', 'note']) {
    assert.ok(verbs.has(expected), `cli.md should teach top-level \`${expected}\` (parser sanity)`)
  }
  assert.ok(verbs.size >= 20, `expected a meaningful verb list, got ${verbs.size}`)
  for (const verb of verbs) {
    const result = run(null, [verb, '--help'])
    const combined = `${result.stdout}${result.stderr}`
    assert.equal(result.status, 0, `ptask ${verb} --help should exit 0, got ${result.status}: ${combined.slice(0, 200)}`)
    assert.ok(!combined.includes('未知命令'), `ptask ${verb} --help must not report 未知命令 (router/skill drift): ${combined.slice(0, 200)}`)
  }
})

test('top-level unblock/reopen/dep drive the state machine in a temp ledger', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    // create → dependency gate → done dependency → start blocked-then-unblocked flow
    const created = json(root, ['create', '--title', '契约测试任务', '--priority', 'P1'])
    assert.equal(created.status, 0, created.stderr)
    assert.equal(created.data.task.id, 'T-0001')
    assert.equal(json(root, ['create', '--title', '契约依赖项']).data.task.id, 'T-0002')

    const depAdd = json(root, ['dep', 'add', 'T-0001', '--blocked-by', 'T-0002'])
    assert.equal(depAdd.status, 0, depAdd.stderr)
    const depList = json(root, ['dep', 'list', 'T-0001'])
    assert.equal(depList.status, 0, depList.stderr)
    assert.deepEqual(depList.data.dependsOn.map((entry) => entry.id), ['T-0002'])

    // Hard dependency not done yet: start must refuse with NOT_READY (10).
    const notReady = run(root, ['start', 'T-0001'])
    assert.equal(notReady.status, 10)
    assert.match(notReady.stderr, /NOT_READY/)

    // done requires doing: start the dependency first, then complete it.
    assert.equal(json(root, ['start', 'T-0002']).status, 0)
    assert.equal(json(root, ['done', 'T-0002', '--evidence', '契约测试证据', '--version', 'v-contract']).status, 0)
    const started = json(root, ['start', 'T-0001'])
    assert.equal(started.status, 0, started.stderr)
    assert.equal(started.data.task.status, 'doing')

    // block → unblock (holder present → back to doing)
    const blocked = json(root, ['block', 'T-0001', '--reason', '契约测试阻塞'])
    assert.equal(blocked.status, 0, blocked.stderr)
    const unblocked = json(root, ['unblock', 'T-0001'])
    assert.equal(unblocked.status, 0, unblocked.stderr)
    assert.equal(json(root, ['show', 'T-0001']).data.task.status, 'doing', 'unblock with holder returns doing')

    // release (holder drops) → start again → notes → update → suggest → timeline
    assert.equal(json(root, ['release', 'T-0001', '--note', '契约测试释放']).status, 0)
    assert.equal(json(root, ['start', 'T-0001']).status, 0)
    assert.equal(run(root, ['note', 'decision', 'T-0001', '契约决策']).status, 0)
    assert.equal(run(root, ['note', 'progress', 'T-0001', '契约进度', '--append']).status, 0)
    assert.equal(run(root, ['note', 'loop', 'T-0001', '契约未闭环']).status, 0)
    assert.equal(json(root, ['update', 'T-0001', '--title', '契约测试任务改']).status, 0)
    assert.equal(json(root, ['suggest']).status, 0)
    assert.equal(json(root, ['timeline', '--limit', '5']).status, 0)
    const listed = json(root, ['list', '--status', 'doing'])
    assert.equal(listed.status, 0, listed.stderr)
    assert.ok(listed.data.tasks.some((task) => task.id === 'T-0001'))

    // done → reopen (done → open) → done again → closeout clear
    assert.equal(json(root, ['done', 'T-0001', '--evidence', '契约测试证据2', '--version', 'v-contract2']).status, 0)
    const reopened = json(root, ['reopen', 'T-0001'])
    assert.equal(reopened.status, 0, reopened.stderr)
    assert.equal(json(root, ['show', 'T-0001']).data.task.status, 'open', 'reopen moves done back to open')
    // done requires doing: re-claim after reopen before completing again.
    assert.equal(json(root, ['start', 'T-0001']).status, 0)
    assert.equal(json(root, ['done', 'T-0001', '--evidence', '契约测试证据3', '--version', 'v-contract3']).status, 0)

    const closeout = json(root, ['closeout'])
    assert.equal(closeout.status, 0, closeout.stderr)
    assert.equal(closeout.data.clear, true, 'both tasks done → ledger clear')

    // Read-only top-level verbs still answer.
    for (const args of [['status'], ['ready'], ['show', 'T-0001', '--brief'], ['whoami'], ['sessions'], ['ping'], ['sync-parents', '--dry-run']]) {
      const result = json(root, args)
      assert.equal(result.status, 0, `ptask ${args.join(' ')} should exit 0: ${result.stderr}`)
    }
  })
})

test('task-domain spellings keep working alongside the top-level short verbs', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    assert.equal(json(root, ['task', 'create', '--title', '域形态任务']).data.task.id, 'T-0001')
    // Domain form must remain a first-class spelling (hidden alias), not break.
    const unblock = json(root, ['task', 'unblock', 'T-9999'])
    assert.equal(unblock.status, 3)
    assert.match(unblock.stderr, /NOT_FOUND/)
    const reopen = json(root, ['task', 'reopen', 'T-9999'])
    assert.equal(reopen.status, 3)
    const dep = json(root, ['task', 'dep', 'list', 'T-0001'])
    assert.equal(dep.status, 0, dep.stderr)
    // Top-level short verb with the same name routes identically.
    const topLevel = json(root, ['unblock', 'T-9999'])
    assert.equal(topLevel.status, 3)
    assert.match(topLevel.stderr, /NOT_FOUND/)
  })
})

test('schema and help advertise the top-level task verbs', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const schema = json(root, ['schema'])
    assert.equal(schema.status, 0)
    assert.ok(Array.isArray(schema.data.topLevelTaskVerbs), 'schema exposes topLevelTaskVerbs')
    for (const verb of ['unblock', 'reopen', 'dep']) {
      assert.ok(schema.data.topLevelTaskVerbs.includes(verb), `schema topLevelTaskVerbs includes ${verb}`)
    }
    const help = run(root, ['--help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /unblock <id> \/ reopen <id>/, 'daily help lists unblock/reopen')
    const helpAll = run(root, ['help', '--all'])
    assert.equal(helpAll.status, 0)
    assert.match(helpAll.stdout, /任务域顶层短命令/, 'help --all explains top-level short verbs')
    const verbLine = helpAll.stdout.split('\n').find((line) => line.includes('任务域顶层短命令')) || ''
    for (const verb of ['unblock', 'reopen', 'dep', 'create-batch', 'sync-parents']) {
      assert.ok(verbLine.includes(verb), `top-level verb list includes ${verb}`)
    }
  })
})
