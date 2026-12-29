import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-index-cli-'))
  const home = path.join(root, 'home')
  mkdirSync(home, { recursive: true })
  const dbPath = path.join(root, 'cache', 'index.sqlite')
  const write = (location, entity) => {
    const abs = path.join(root, ...location.path.split('/'))
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
    return abs
  }
  const version = normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收口径', status: 'active', order: 0, createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const milestone = normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑一', description: '描述', status: 'active', order: 1, deliverable: '交付物', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', revision: 1 })
  const task = normalizeTask({ id: 'T-0001', title: 'CLI 任务', status: 'open', priority: 'P2', milestoneCode: 'M-0001', createdAt: '2026-12-29T00:00:00.000Z', updatedAt: '2026-12-29T00:00:00.000Z', notes: '任务正文' })
  write(versionLocation('v0.1.0'), version)
  write(milestoneLocation({ id: 'M-0001', versionId: 'v0.1.0' }), milestone)
  const taskAbs = write(taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }), task)
  const old = new Date(Date.now() - 120_000)
  for (const rel of ['docs/ptask/v0.1.0/info.md', 'docs/ptask/v0.1.0/M-0001/info.md', 'docs/ptask/v0.1.0/M-0001/T-0001.md']) utimesSync(path.join(root, ...rel.split('/')), old, old)
  return { root, home, dbPath, taskAbs, task }
}

function runCli(project, args) {
  const env = { HOME: project.home, USERPROFILE: project.home, PTASK_DAEMON: '0', PTASK_DETAIL_AUTOSTART: '0', PTASK_INDEX_PATH: project.dbPath }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PATH', 'TEMP', 'TMP', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return spawnSync(process.execPath, [BIN, '--root', project.root, ...args], { cwd: project.root, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 })
}

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('ptask index CLI: status/init/sync --path/reconcile/verify/rebuild with clean JSON output', () => {
  const project = makeProject()
  try {
    const before = json(runCli(project, ['index', 'status', '--json']), 'status before init')
    assert.equal(before.ok, true)
    assert.equal(before.initialized, false)
    assert.equal(before.dbPath, project.dbPath)

    const init = json(runCli(project, ['index', 'init', '--json']), 'init')
    assert.equal(init.ok, true)
    assert.equal(init.parsed, 3)
    const status = json(runCli(project, ['index', 'status', '--json']), 'status')
    assert.equal(status.initialized, true)
    assert.equal(status.counts.tasks, 1)
    assert.equal(status.counts.versions, 1)
    assert.equal(status.counts.milestones, 1)
    assert.equal(status.fts, false); assert.equal(status.hot.versions[0], 'v0.1.0')

    // Modify one file and sync only that path through the CLI.
    const updated = { ...project.task, title: 'CLI 任务（同步后）', revision: 2 }
    writeFileSync(project.taskAbs, encodeDocument('task', updated), 'utf8')
    const old = new Date(Date.now() - 120_000)
    utimesSync(project.taskAbs, old, old)
    const synced = json(runCli(project, ['index', 'sync', '--path', 'docs/ptask/v0.1.0/M-0001/T-0001.md', '--json']), 'sync path')
    assert.equal(synced.ok, true)
    assert.equal(synced.stats.parsed, 1)
    assert.equal(synced.stats.updated, 1)
    assert.equal(synced.stats.inserted + synced.stats.deleted, 0)

    const verified = json(runCli(project, ['index', 'verify', '--json']), 'verify')
    assert.equal(verified.ok, true)
    assert.equal(verified.deep, true)
    assert.equal(verified.checked, 3)
    assert.equal(verified.repaired, 0)

    const reconciled = json(runCli(project, ['index', 'reconcile', '--json']), 'reconcile')
    assert.equal(reconciled.ok, true)
    assert.equal(reconciled.parsed, 0)

    const rebuilt = json(runCli(project, ['index', 'rebuild', '--json']), 'rebuild')
    assert.equal(rebuilt.ok, true)
    assert.equal(rebuilt.parsed, 3)
    const after = json(runCli(project, ['index', 'status', '--json']), 'status after')
    assert.equal(after.counts.tasks, 1)

    const text = runCli(project, ['index', 'status'])
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /索引库：/)
    assert.match(text.stdout, /任务 1/)
  } finally {
    rmSync(project.root, { recursive: true, force: true })
  }
})

test('ptask index help is registered in the command registry', () => {
  const project = makeProject()
  try {
    const help = runCli(project, ['index', '--help'])
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /ptask index —/)
    for (const action of ['status', 'init', 'sync', 'reconcile', 'verify', 'rebuild', 'watch']) assert.match(help.stdout, new RegExp(action))
    const actionHelp = runCli(project, ['help', 'index', 'sync'])
    assert.equal(actionHelp.status, 0, actionHelp.stderr)
    assert.match(actionHelp.stdout, /--git/)
    assert.match(actionHelp.stdout, /--path/)
    const all = spawnSync(process.execPath, [BIN, 'help', '--all'], { encoding: 'utf8', windowsHide: true })
    assert.equal(all.status, 0)
    assert.match(all.stdout, /index status\|init\|sync\|reconcile\|verify\|rebuild\|watch/)
  } finally {
    rmSync(project.root, { recursive: true, force: true })
  }
})
