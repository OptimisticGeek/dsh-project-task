import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], { encoding: 'utf8', windowsHide: true, env: testEnv() })
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-migrate-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function v2Board() {
  return {
    version: 2,
    project: 'demo',
    nextId: 3,
    revision: 9,
    updatedAt: '2026-01-01T00:00:00.000Z',
    tasks: [
      {
        id: 'T-0001',
        legacyId: 'A-1',
        parentId: null,
        title: '旧任务',
        status: 'open',
        priority: 'P1',
        urgency: 3,
        holder: null,
        size: 'M',
        notes: '',
        tags: ['REQ'],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        statusChangedAt: '2026-01-01T00:00:00.000Z',
        claimedAt: null,
        archivedAt: null,
        archiveExempt: false,
        doneAt: null,
        doneVersion: null,
        doneEvidence: null,
      },
    ],
  }
}

test('explicit v2 legacy migration imports into SQLite, backs up the old file, and removes imported originals', async () => {
  await withRoot(async (root) => {
    await mkdir(path.join(root, 'docs', 'ptask'), { recursive: true })
    const file = path.join(root, 'docs', 'ptask', 'tasks.json')
    await writeFile(file, JSON.stringify(v2Board()), 'utf8')

    const dry = run(root, ['migrate', '--dry-run', '--json'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 2)

    const migrated = run(root, ['migrate', '--json'])
    assert.equal(migrated.status, 0, migrated.stderr)
    const report = JSON.parse(migrated.stdout)
    assert.equal(report.migrated, true)
    assert.equal(report.fromVersion, 2)
    assert.equal(report.tasks, 1)
    assert.equal(existsSync(file), false, 'imported v2 snapshot is deleted from its original location')
    for (const name of ['archive.json', 'milestones.json', 'tags.json', 'history.jsonl']) {
      assert.equal(existsSync(path.join(root, 'docs', 'ptask', name)), false, `no project snapshot is generated or left behind: ${name}`)
    }
    // The hidden migration safety copy preserves the original v2 snapshot for rollback.
    const backupRoot = path.join(root, 'docs', 'ptask', '.backup')
    assert.ok(existsSync(backupRoot))
    const backupDirs = readdirSync(backupRoot)
    assert.equal(backupDirs.length, 1)
    const saved = JSON.parse(await readFile(path.join(backupRoot, backupDirs[0], 'tasks.json'), 'utf8'))
    assert.equal(saved.version, 2)
    assert.equal(saved.revision, 9)
    assert.equal(saved.nextId, 3)
    assert.equal(saved.tasks[0].legacyId, 'A-1')

    const shown = run(root, ['show', 'T-0001', '--json'])
    assert.equal(shown.status, 0, shown.stderr)
    const task = JSON.parse(shown.stdout).task
    // org v2: legacy tasks without a stage land in the milestone inbox directly.
    assert.equal(task.milestoneCode, 'default')
    assert.equal(task.legacyId, 'A-1')
    const status = run(root, ['status', '--json'])
    assert.equal(JSON.parse(status.stdout).revision, 9)
  })
})

test('migrate is idempotent once the board is v3', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const first = run(root, ['migrate', '--json'])
    assert.equal(first.status, 0, first.stderr)
    assert.equal(JSON.parse(first.stdout).migrated, false)
    const second = run(root, ['migrate', '--json'])
    assert.equal(second.status, 0, second.stderr)
    assert.equal(JSON.parse(second.stdout).migrated, false)
  })
})