/**
 * T-0315: the done delivery gate.
 *
 * Before: `done --version v1` could succeed with doneEvidence=null (nothing
 * proved delivery), and an auto-resolved git hash could silently stamp a stale
 * worktree commit as the delivery version (real incident: T-0421).
 *
 * Now:
 * - explicit --evidence wins; when both it and the auto git-commit summary are
 *   empty the completion is refused (INVALID) unless --allow-empty-evidence is
 *   given deliberately; a refusal leaves the task untouched (transaction);
 * - the done result reports versionSource (manual/git/none) and warns when the
 *   version came from an auto git hash;
 * - release/deploy tasks (title heuristic) must name an explicit release tag —
 *   hash-shaped versions are refused with the rule spelled out;
 * - backfill is held to the same evidence gate (one rule, no loophole).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const DEFAULT_CONFIG = normalizeConfig({}) // version.require=true, auto=true — production defaults
const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0

function gitIn(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-gate-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function createStarted(root, config, title, person = 'tester') {
  const created = await act(root, config, { action: 'create', title, by: person, person }, person)
  await act(root, config, { action: 'start', id: created.task.id, by: person, person }, person)
  return created.task.id
}

async function taskStatus(root, config, id) {
  const state = await getState(root, config)
  const task = state.board.tasks.find((entry) => entry.id === id)
  return task
}

test('done without any evidence is refused; explicit evidence passes; override is deliberate', async () => {
  await withRoot(async (root) => {
    const id = await createStarted(root, DEFAULT_CONFIG, '门禁任务')
    // Non-git sandbox + explicit version, but no evidence anywhere → refused.
    await assert.rejects(
      act(root, DEFAULT_CONFIG, { action: 'done', id, version: 'v-gate', by: 'tester', person: 'tester' }, 'tester'),
      (error) => error.code === 'INVALID' && /无交付证据/.test(error.message),
    )
    // The refusal is atomic: the task is still doing, nothing half-written.
    assert.equal((await taskStatus(root, DEFAULT_CONFIG, id)).status, 'doing')

    // Explicit evidence passes and lands verbatim in doneEvidence.
    const done = await act(root, DEFAULT_CONFIG, { action: 'done', id, version: 'v-gate', evidence: '35/35 通过', by: 'tester', person: 'tester' }, 'tester')
    assert.equal(done.ok, true)
    assert.equal(done.versionSource, 'manual')
    assert.equal(done.versionWarning, null)
    const task = await taskStatus(root, DEFAULT_CONFIG, id)
    assert.equal(task.status, 'done')
    assert.equal(task.doneEvidence, '35/35 通过')
    assert.equal(task.doneVersionSource, 'manual')

    // --allow-empty-evidence is the documented explicit override.
    const id2 = await createStarted(root, DEFAULT_CONFIG, '确无证据任务')
    const done2 = await act(root, DEFAULT_CONFIG, { action: 'done', id: id2, version: 'v-gate', allowEmptyEvidence: true, by: 'tester', person: 'tester' }, 'tester')
    assert.equal(done2.ok, true)
    const task2 = await taskStatus(root, DEFAULT_CONFIG, id2)
    assert.equal(task2.status, 'done')
    assert.equal(task2.doneEvidence, null)
  })
})

test('backfill is held to the same evidence gate', async () => {
  await withRoot(async (root) => {
    const created = await act(root, DEFAULT_CONFIG, { action: 'create', title: '补记任务', by: 'tester', person: 'tester' }, 'tester')
    const id = created.task.id
    await assert.rejects(
      act(root, DEFAULT_CONFIG, { action: 'done', id, backfill: true, version: 'v-old', by: 'tester', person: 'tester' }, 'tester'),
      (error) => error.code === 'INVALID' && /无交付证据/.test(error.message),
    )
    const done = await act(root, DEFAULT_CONFIG, { action: 'done', id, backfill: true, version: 'v-old', allowEmptyEvidence: true, by: 'tester', person: 'tester' }, 'tester')
    assert.equal(done.ok, true)
    assert.equal((await taskStatus(root, DEFAULT_CONFIG, id)).status, 'done')
  })
})

test('release/deploy tasks require an explicit release tag, not a git hash', async () => {
  await withRoot(async (root) => {
    const release = await createStarted(root, DEFAULT_CONFIG, '发布 v9 客户端')
    // No explicit version (auto hash would win) → refused with the rule.
    await assert.rejects(
      act(root, DEFAULT_CONFIG, { action: 'done', id: release, evidence: '发布验收通过', by: 'tester', person: 'tester' }, 'tester'),
      (error) => error.code === 'INVALID' && /必须显式 --version <release tag>/.test(error.message),
    )
    // Hash-shaped manual version → refused, message names the replacement.
    await assert.rejects(
      act(root, DEFAULT_CONFIG, { action: 'done', id: release, version: 'abc1234', evidence: '发布验收通过', by: 'tester', person: 'tester' }, 'tester'),
      (error) => error.code === 'INVALID' && /形如 git hash/.test(error.message),
    )
    // A real release tag passes.
    const done = await act(root, DEFAULT_CONFIG, { action: 'done', id: release, version: 'v9.0.0', evidence: '发布验收通过', by: 'tester', person: 'tester' }, 'tester')
    assert.equal(done.ok, true)
    assert.equal(done.version, 'v9.0.0')

    // The heuristic only constrains release/deploy titles: a normal task may
    // record a hash-shaped version.
    const plain = await createStarted(root, DEFAULT_CONFIG, '普通修复任务')
    const plainDone = await act(root, DEFAULT_CONFIG, { action: 'done', id: plain, version: 'abc1234', evidence: '修复验证通过', by: 'tester', person: 'tester' }, 'tester')
    assert.equal(plainDone.ok, true)

    // deploy (English) is detected too.
    const deploy = await createStarted(root, DEFAULT_CONFIG, 'deploy staging environment')
    await assert.rejects(
      act(root, DEFAULT_CONFIG, { action: 'done', id: deploy, version: 'deadbeef', evidence: '部署验证', by: 'tester', person: 'tester' }, 'tester'),
      (error) => error.code === 'INVALID' && /形如 git hash/.test(error.message),
    )
  })
})

test('auto git evidence satisfies the gate and stamps versionSource=git with a warning', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withRoot(async (root) => {
    gitIn(root, 'init', '--quiet', '--initial-branch=main')
    gitIn(root, 'config', 'user.email', 'gate@example.com')
    gitIn(root, 'config', 'user.name', 'Gate Test')
    const id = await createStarted(root, DEFAULT_CONFIG, '自动证据任务', 'Gate Test')
    await writeFile(path.join(root, 'work.txt'), 'delivered\n')
    gitIn(root, 'add', 'work.txt')
    gitIn(root, 'commit', '--quiet', '-m', `deliver ${id}: 自动证据验证`)
    // No --evidence, no --version: the commit summary is the evidence and the
    // short hash the version — both allowed, the version path warns.
    const done = await act(root, DEFAULT_CONFIG, { action: 'done', id, by: 'Gate Test', person: 'Gate Test' }, 'Gate Test')
    assert.equal(done.ok, true)
    assert.equal(done.versionSource, 'git')
    assert.match(done.versionWarning, /自动 git hash/)
    assert.match(done.evidence, new RegExp(id), 'auto evidence comes from the commit mentioning the task id')
    const task = await taskStatus(root, DEFAULT_CONFIG, id)
    assert.equal(task.doneVersionSource, 'git')
    assert.equal(task.doneEvidence, done.evidence)
  })
})

test('CLI contract: gate refusal is INVALID on stderr, success JSON/text carry versionSource', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withRoot(async (root) => {
    const cli = (args) =>
      spawnSync(process.execPath, [BIN, '--root', root, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env: testEnv() })
    gitIn(root, 'init', '--quiet', '--initial-branch=main')
    gitIn(root, 'config', 'user.email', 'cli-gate@example.com')
    gitIn(root, 'config', 'user.name', 'Cli Gate')
    assert.equal(cli(['init']).status, 0)
    const created = JSON.parse(cli(['create', '--title', 'CLI 自动证据任务', '--json']).stdout).task.id
    assert.equal(cli(['start', created]).status, 0)

    // Refusal path on the CLI: no evidence anywhere → exit 5, stderr JSON.
    const refused = cli(['done', created, '--version', 'v-cli', '--json'])
    assert.equal(refused.status, 5)
    const refusal = JSON.parse(refused.stderr)
    assert.equal(refusal.ok, false)
    assert.equal(refusal.code, 'INVALID')
    assert.match(refusal.message, /无交付证据/)

    // Auto-evidence success path: JSON carries versionSource + warning.
    await writeFile(path.join(root, 'work.txt'), 'delivered\n')
    gitIn(root, 'add', 'work.txt')
    gitIn(root, 'commit', '--quiet', '-m', `deliver ${created}: CLI 自动证据`)
    const doneJson = cli(['done', created, '--json'])
    assert.equal(doneJson.status, 0, doneJson.stderr)
    const done = JSON.parse(doneJson.stdout)
    assert.equal(done.versionSource, 'git')
    assert.match(done.versionWarning, /自动 git hash/)
    assert.match(done.evidence, new RegExp(created))

    // Text mode surfaces the auto-hash warning visibly.
    const second = JSON.parse(cli(['create', '--title', 'CLI 文本警告任务', '--json']).stdout).task.id
    assert.equal(cli(['start', second]).status, 0)
    await writeFile(path.join(root, 'second.txt'), 'second\n')
    gitIn(root, 'add', 'second.txt')
    gitIn(root, 'commit', '--quiet', '-m', `deliver ${second}: 文本路径`)
    const doneText = cli(['done', second])
    assert.equal(doneText.status, 0, doneText.stderr)
    assert.match(doneText.stdout, /⚠/)
    assert.match(doneText.stdout, /自动 git hash/)
  })
})
