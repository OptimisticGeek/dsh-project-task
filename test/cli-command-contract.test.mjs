/**
 * Public CLI contract: exactly 6 commands / 33 actions, commands/actions outside
 * the catalog are plain unknown errors (no compatibility layer), and the daily
 * flow drives the shared task core end to end.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { ACTIONS, ACTION_COUNT, COMMAND_COUNT, COMMANDS } from '../lib/cli/catalog.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

function run(root, args, extraEnv = {}) {
  const rootArgs = root ? ['--project', root] : []
  return spawnSync(process.execPath, [pickBin([...rootArgs, ...args]), ...rootArgs, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'contract-test-session', PTASK_ACTOR: 'contract-tester', ...extraEnv }),
  })
}

function json(root, args, extraEnv = {}) {
  const result = run(root, [...args, '--json'], extraEnv)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-contract-'))
  try {
    assert.equal(spawnSync(process.execPath, [MIGRATE_BIN, 'init', '--project', root], { encoding: 'utf8', windowsHide: true, env: testEnv({ PTASK_SESSION: 'contract-test-session', PTASK_ACTOR: 'contract-tester' }) }).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('the CLI catalog is exactly 6 commands and 33 actions', () => {
assert.equal(COMMAND_COUNT, 6)
  assert.equal(ACTION_COUNT, 33) // v0.6.0: init/migrate/backup/skills 迁出到 ptask-migrate 独立入口；T-0608: version archive --force 逃生门保留
  assert.deepEqual(COMMANDS.map((command) => command.name), ['status', 'task', 'version', 'milestone', 'inbox', 'doctor'])
  assert.deepEqual(
    ACTIONS.filter((entry) => entry.command === 'task').map((entry) => entry.action),
    ['list', 'show', 'create', 'update', 'start', 'complete', 'block', 'unblock', 'release', 'handoff', 'reopen', 'note', 'dependency', 'heartbeat'],
  )
  assert.ok(ACTIONS.some((entry) => entry.command === 'version' && entry.action === 'lint'), 'version lint is part of the public catalog')
  const result = run(null, ['--help'])
  assert.equal(result.status, 0)
  for (const command of COMMANDS) assert.match(result.stdout, new RegExp(`\\b${command.name}\\b`))
})

test('every new command help exits cleanly and old top-level commands are unknown', async () => {
  for (const command of COMMANDS) {
    const result = run(null, [command.name, '--help'])
    assert.equal(result.status, 0, `${command.name} --help: ${result.stderr}`)
    assert.doesNotMatch(result.stdout, /未知命令/)
  }
  for (const oldArgs of [
    ['start', 'T-0001'], ['done', 'T-0001', '--evidence', 'x'], ['create', '--title', 'x'],
    ['ready'], ['closeout'], ['whoami'], ['admin', 'backup-export'],
    ['skill', 'status'], ['worktree', 'status'], ['policy', 'show'],
  ]) {
    const result = run(null, oldArgs)
    assert.equal(result.status, 5, `${oldArgs.join(' ')}: ${result.stdout}${result.stderr}`)
    assert.match(result.stderr, /未知命令/)
    assert.doesNotMatch(result.stderr, /已移除|请改用/)
  }
})

test('new CLI drives the task state machine, notes, dependency and status closeout', async () => {
  await withRoot(async (root) => {
    const first = json(root, ['task', 'create', '--title', '契约测试任务', '--priority', 'P1'])
    assert.equal(first.status, 0, first.stderr)
    assert.equal(first.data.task.id, 'T-0001')
    const second = json(root, ['task', 'create', '--title', '契约依赖项'])
    assert.equal(second.status, 0, second.stderr)
    assert.equal(second.data.task.id, 'T-0002')

    const depAdd = json(root, ['task', 'dependency', 'add', 'T-0001', '--blocked-by', 'T-0002'])
    assert.equal(depAdd.status, 0, depAdd.stderr)
    const depList = json(root, ['task', 'dependency', 'list', 'T-0001'])
    assert.deepEqual(depList.data.dependsOn.map((entry) => entry.id), ['T-0002'])

    const notReady = run(root, ['task', 'start', 'T-0001'])
    assert.equal(notReady.status, 10)
    assert.match(notReady.stderr, /NOT_READY/)

    assert.equal(json(root, ['task', 'start', 'T-0002']).status, 0)
    assert.equal(json(root, ['task', 'start', 'T-0002', '--takeover']).status, 0, 'a same-session takeover request is idempotent')
    const doneDep = json(root, ['task', 'complete', 'T-0002', '--evidence', '契约测试证据', '--version', 'v-contract'])
    assert.equal(doneDep.status, 0, doneDep.stderr)

    const started = json(root, ['task', 'start', 'T-0001'])
    assert.equal(started.status, 0, started.stderr)
    assert.equal(started.data.task.status, 'doing')
    const note = json(root, ['task', 'note', 'T-0001', '--kind', 'progress', '契约进度'])
    assert.equal(note.status, 0, note.stderr)
    const decision = json(root, ['task', 'note', 'T-0001', '--kind', 'decision', '契约决策'])
    assert.equal(decision.status, 0, decision.stderr)

    const blocked = json(root, ['task', 'block', 'T-0001', '--reason', '契约测试阻塞'])
    assert.equal(blocked.status, 0, blocked.stderr)
    assert.equal(json(root, ['task', 'show', 'T-0001']).data.task.status, 'blocked')
    const unblocked = json(root, ['task', 'unblock', 'T-0001'])
    assert.equal(unblocked.status, 0, unblocked.stderr)
    assert.equal(json(root, ['task', 'show', 'T-0001']).data.task.status, 'doing')

    const noteRelease = json(root, ['task', 'release', 'T-0001', '--note', '契约测试释放'])
    assert.equal(noteRelease.status, 0, noteRelease.stderr)
    assert.equal(json(root, ['task', 'show', 'T-0001']).data.task.holder, null)
    assert.equal(json(root, ['task', 'start', 'T-0001']).status, 0)

    const completed = json(root, ['task', 'complete', 'T-0001', '--evidence', '契约测试证据2', '--version', 'v-contract2'])
    assert.equal(completed.status, 0, completed.stderr)
    const reopened = json(root, ['task', 'reopen', 'T-0001'])
    assert.equal(reopened.status, 0, reopened.stderr)
    assert.equal(json(root, ['task', 'show', 'T-0001']).data.task.status, 'open')

    const status = json(root, ['status'])
    assert.equal(status.status, 0, status.stderr)
    assert.equal(status.data.ok, true)
    assert.ok(status.data.actorInfo)
    assert.match(status.data.summary, /未开始/)
    const closeout = json(root, ['status', '--closeout'])
    assert.equal(closeout.status, 0, closeout.stderr)
    assert.equal(closeout.data.clear, false)
    assert.ok(closeout.data.open.some((task) => task.id === 'T-0001'))

    const ready = json(root, ['task', 'list', '--ready'])
    assert.equal(ready.status, 0, ready.stderr)
    assert.ok(Array.isArray(ready.data.tasks))
  })
})

test('new CLI version/milestone/inbox/backup commands route to the shared core', async () => {
  await withRoot(async (root) => {
    const created = json(root, ['version', 'create', 'v0.2.0', '--name', '新 CLI 版本', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(created.status, 0, created.stderr)
    assert.equal(created.data.version.status, 'active')
    const milestone = json(root, ['milestone', 'create', '--name', '新 CLI 里程碑', '--version', 'v0.2.0', '--description', '验证新 CLI 里程碑', '--deliverable', '新 CLI 流程'])
    assert.equal(milestone.status, 0, milestone.stderr)
    assert.equal(milestone.data.milestone.code, 'M-0001')
    const listed = json(root, ['milestone', 'list', '--version', 'v0.2.0'])
    assert.equal(listed.status, 0, listed.stderr)
    assert.ok(listed.data.milestones.some((entry) => entry.code === 'M-0001'))

    const inbox = json(root, ['inbox', 'list'])
    assert.equal(inbox.status, 0, inbox.stderr)
    assert.equal(inbox.data.ok, true)

    const backupFile = path.join(root, 'backup.json')
    const migrateRun = (args) => spawnSync(process.execPath, [MIGRATE_BIN, '--project', root, ...args], { encoding: 'utf8', windowsHide: true, env: testEnv({ PTASK_SESSION: 'contract-test-session', PTASK_ACTOR: 'contract-tester' }) })
    const exported = migrateRun(['backup', 'export', '--out', backupFile, '--json'])
    assert.equal(exported.status, 0, exported.stderr)
    assert.equal(JSON.parse(exported.stdout).action, 'backup_export')
    const imported = json(root, ['version', 'list'])
    assert.equal(imported.status, 0, imported.stderr)
    const importedBackup = migrateRun(['backup', 'import', backupFile, '--json'])
    assert.equal(importedBackup.status, 0, importedBackup.stderr)
    assert.equal(JSON.parse(importedBackup.stdout).ok, true)
  })
})
