import test from 'node:test'
import assert from 'node:assert/strict'
import { TEST_HOME, testEnv } from '../test-support/home.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTask, emptyArchive, emptyBoard } from '../lib/model.js'
import { emptyOrg as orgDocument } from '../lib/org.js'
import { projectKey, projectRecordByKey } from '../lib/database.js'
import { resolveProjectRoot, resolveProjectRootFromCwd } from '../lib/project.js'
import { validateProjectEntry } from '../lib/global-config.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const SNAPSHOT_NAMES = ['tasks.json', 'archive.json', 'milestones.json', 'tags.json', 'history.jsonl']

function run(cwd, args = []) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', windowsHide: true, env: testEnv() })
}

async function withRoot(prefix, fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix))
  const real = path.resolve(root)
  try { await fn(real) } finally { await rm(real, { recursive: true, force: true }) }
}

function registryFile() {
  return path.join(TEST_HOME, '.config', 'ptask', 'config.json')
}

async function legacyFiles(root) {
  const dir = path.join(root, 'docs', 'ptask')
  await mkdir(dir, { recursive: true })
  const board = emptyBoard('legacy-demo')
  createTask(board, { title: '旧项目里的任务', notes: '等待升级导入' })
  board.revision = 4
  await writeFile(path.join(dir, 'tasks.json'), JSON.stringify(board), 'utf8')
  await writeFile(path.join(dir, 'archive.json'), JSON.stringify(emptyArchive('legacy-demo')), 'utf8')
  await writeFile(path.join(dir, 'milestones.json'), JSON.stringify(orgDocument()), 'utf8')
  await writeFile(path.join(dir, 'tags.json'), JSON.stringify({ version: 1, revision: 0, updatedAt: new Date().toISOString(), tags: [] }), 'utf8')
  await writeFile(path.join(dir, 'history.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), revision: 4, action: 'create', by: 'legacy', taskIds: ['T-0001'] })}\n`, 'utf8')
  return dir
}

test('fresh install without any snapshot: CLI init/create and nested-cwd discovery work from SQLite', async () => {
  await withRoot('ptask-fresh-', async (root) => {
    const nested = path.join(root, 'packages', 'deep', 'src')
    await mkdir(nested, { recursive: true })
    const init = run(root, ['init'])
    assert.equal(init.status, 0, init.stderr || init.stdout)
    assert.match(init.stdout, /已初始化任务/)
    assert.doesNotMatch(init.stdout, /JSON 快照/)
    for (const name of SNAPSHOT_NAMES) assert.equal(existsSync(path.join(root, 'docs', 'ptask', name)), false, `fresh init must not create ${name}`)

    const created = run(root, ['create', '--title', '全新 SQLite 任务', '--priority', 'P1'])
    assert.equal(created.status, 0, created.stderr || created.stdout)
    // No --root: nearest SQLite project row wins for a nested directory without .git or snapshots.
    const shown = run(nested, ['show', 'T-0001', '--json'])
    assert.equal(shown.status, 0, shown.stderr || shown.stdout)
    assert.equal(JSON.parse(shown.stdout).task.title, '全新 SQLite 任务')
    assert.equal(resolveProjectRootFromCwd(nested), root)
    const ctx = { get: (name) => (name === 'workingDirectory' ? { get: () => nested } : undefined) }
    assert.equal(resolveProjectRoot(ctx, { header: { cwd: nested } }), root)

    const registry = JSON.parse(await readFile(registryFile(), 'utf8'))
    const entry = Object.values(registry.projects).find((item) => path.resolve(item.root) === root)
    assert.ok(entry, 'detail registration is persisted for a project that never had snapshot files')
    assert.equal(entry.board, 'docs/ptask/tasks.json', 'board remains registry metadata only, not a required file')
    assert.equal((await validateProjectEntry(entry)).valid, true)
    for (const name of ['tasks.json', 'archive.json', 'milestones.json', 'tags.json', 'history.jsonl']) assert.equal(existsSync(path.join(root, 'docs', 'ptask', name)), false)

    // Even removing the entire legacy docs/ptask directory (including local identity) cannot break SQLite discovery.
    await rm(path.join(root, 'docs'), { recursive: true, force: true })
    const afterDelete = run(nested, ['show', 'T-0001', '--json'])
    assert.equal(afterDelete.status, 0, afterDelete.stderr || afterDelete.stdout)
    assert.equal(JSON.parse(afterDelete.stdout).task.title, '全新 SQLite 任务')
    const doctor = run(nested, ['doctor', '--json'])
    assert.equal(doctor.status, 0, doctor.stderr || doctor.stdout)
    assert.ok(JSON.parse(doctor.stdout).checks.some((check) => check.name === 'database' && check.status === 'ok'))
  })
})

test('upgrade with old snapshots imports once, deletes originals only after success, then nested discovery/registration rely on SQLite alone', async () => {
  await withRoot('ptask-upgrade-', async (root) => {
    const dir = await legacyFiles(root)
    const nested = path.join(root, 'modules', 'child')
    await mkdir(nested, { recursive: true })
    // No --root and no .git: legacy marker locates it for the one-time import.
    const shown = run(nested, ['show', 'T-0001', '--json'])
    assert.equal(shown.status, 0, shown.stderr || shown.stdout)
    assert.equal(JSON.parse(shown.stdout).task.title, '旧项目里的任务')
    const record = projectRecordByKey(projectKey(root))
    assert.ok(record, 'project row committed to SQLite')
    for (const name of SNAPSHOT_NAMES) assert.equal(existsSync(path.join(dir, name)), false, `originals removed after committed import: ${name}`)

    const registry = JSON.parse(await readFile(registryFile(), 'utf8'))
    const entry = Object.values(registry.projects).find((item) => path.resolve(item.root) === root)
    assert.ok(entry)
    assert.equal((await validateProjectEntry(entry)).valid, true)
    await rm(path.join(root, 'docs'), { recursive: true, force: true })
    const later = run(nested, ['show', 'T-0001', '--json'])
    assert.equal(later.status, 0, later.stderr || later.stdout)
    assert.equal(resolveProjectRootFromCwd(nested), root)
    assert.equal((await validateProjectEntry(entry)).valid, true, 'deleted snapshot does not invalidate detail registry once SQLite row exists')
  })
})

test('invalid old snapshots fail the one-time import, name the retained files, keep all originals, and can be retried after repair', async () => {
  await withRoot('ptask-bad-json-', async (root) => {
    const dir = path.join(root, 'docs', 'ptask')
    await mkdir(dir, { recursive: true })
    const nested = path.join(root, 'sub')
    await mkdir(nested)
    const tasksFile = path.join(dir, 'tasks.json')
    const historyFile = path.join(dir, 'history.jsonl')
    await writeFile(tasksFile, '{ broken json', 'utf8')
    await writeFile(historyFile, '{"action":"create"}\n', 'utf8')
    const failed = run(nested, ['show', 'T-0001', '--json'])
    assert.notEqual(failed.status, 0)
    const failure = JSON.parse(failed.stderr.trim())
    assert.equal(failure.code, 'PARSE_ERROR')
    assert.match(failure.message, /旧快照已保留/)
    assert.ok(failure.message.includes(tasksFile), 'error names the retained task snapshot path')
    assert.equal(await readFile(tasksFile, 'utf8'), '{ broken json', 'corrupt original is byte-for-byte retained')
    assert.equal(await readFile(historyFile, 'utf8'), '{"action":"create"}\n')
    assert.equal(projectRecordByKey(projectKey(root)), null, 'failed import leaves no partial SQLite project row')

    const board = emptyBoard('legacy-demo')
    createTask(board, { title: '修复后导入', notes: '恢复可读后重试' })
    await writeFile(tasksFile, JSON.stringify(board), 'utf8')
    const retried = run(nested, ['show', 'T-0001', '--json'])
    assert.equal(retried.status, 0, retried.stderr || retried.stdout)
    assert.equal(JSON.parse(retried.stdout).task.title, '修复后导入')
    assert.equal(existsSync(tasksFile), false)
    assert.equal(existsSync(historyFile), false)
  })
})

test('structurally invalid secondary old snapshot retains every original and clearly reports failure', async () => {
  await withRoot('ptask-bad-org-', async (root) => {
    const dir = await legacyFiles(root) // writes the original org before we corrupt it
    // Also make sure default org came from lib/model's re-export shape, then corrupt explicitly.
    await writeFile(path.join(dir, 'milestones.json'), JSON.stringify({ version: 1, revision: 0, milestones: 'not-an-array', stages: [] }), 'utf8')
    const failed = run(root, ['show', 'T-0001', '--json'])
    assert.notEqual(failed.status, 0)
    const failure = JSON.parse(failed.stderr.trim())
    assert.equal(failure.code, 'PARSE_ERROR')
    assert.match(failure.message, /旧快照已保留/)
    assert.ok(failure.message.includes(path.join(dir, 'milestones.json')))
    assert.equal(projectRecordByKey(projectKey(root)), null)
    for (const name of SNAPSHOT_NAMES) assert.equal(existsSync(path.join(dir, name)), true, `all originals retained on failure: ${name}`)
  })
})
