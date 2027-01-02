/**
 * ptask-migrate upgrade (v0.6.0): bring a project's docs layout up to date.
 * Idempotent, dry-run safe, reports naming/frontmatter/pointer warnings.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { buildVersionIndex, upgradeProject } from '../lib/upgrade.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')

function write(root, rel, text) {
  const file = path.join(root, ...rel.split('/'))
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-upgrade-'))
  write(root, 'docs/ptask/v0.1.0/info.md', '---\nschema: ptask/v1\nkind: version\nid: v0.1.0\nname: 基线\nstatus: released\n---\n基线版本\n')
  write(root, 'docs/ptask/v0.1.0/plan.md', '# 规划\n')
  write(root, 'docs/versions/v0.1.0.md', '# v0.1.0 版本说明\n')
  write(root, 'docs/versions/v0.1.0_M-0001.md', '# 里程碑文档\n')
  write(root, 'docs/proposals/live-doc.md', '---\ntitle: 活文档\nsummary: 一句话摘要\nstatus: draft\n---\n正文\n')
  write(root, 'docs/proposals/v0.2.0-note.md', '# 命名违规且缺 frontmatter\n')
  return root
}

test('dry-run previews index.md creation without writing anything', () => {
  const root = fixture()
  try {
    const result = upgradeProject(root, { dryRun: true })
    assert.equal(result.ok, true)
    assert.equal(result.dryRun, true)
    assert.deepEqual(result.changed, ['docs/ptask/v0.1.0/index.md'])
    assert.equal(existsSync(path.join(root, 'docs', 'ptask', 'v0.1.0', 'index.md')), false)
    const step = result.steps.find((entry) => entry.id === 'version-index')
    assert.equal(step.status, 'would-change')
    assert.deepEqual(step.detail.created, ['docs/ptask/v0.1.0/index.md'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('upgrade creates a valid index.md, reports warnings, and a second run is a no-op', () => {
  const root = fixture()
  try {
    const first = upgradeProject(root, { dryRun: false })
    assert.equal(first.dryRun, false)
    assert.deepEqual(first.changed, ['docs/ptask/v0.1.0/index.md'])
    const indexFile = path.join(root, 'docs', 'ptask', 'v0.1.0', 'index.md')
    assert.equal(existsSync(indexFile), true)
    const text = readFileSync(indexFile, 'utf8')
    for (const pointer of ['plan.md', 'docs/versions/v0.1.0.md', 'docs/versions/v0.1.0_M-0001.md']) {
      assert.ok(text.includes(pointer), `index.md points at existing resource: ${pointer}`)
    }
    assert.equal(text.split(/\r?\n/).some((line) => line.startsWith('|') && line.includes('docs/proposals/')), false, 'proposals are not force-linked without a real relation')
    assert.equal(text.includes('info.md'), false, 'version entity info.md is not a resource pointer')
    assert.equal(text.includes('M-0001/info.md'), false, 'milestone entity files are not indexed as version-level resources')
    const naming = first.steps.find((entry) => entry.id === 'proposals-naming')
    assert.equal(naming.status, 'warning')
    assert.ok(naming.detail.warnings.some((line) => line.includes('v0.2.0-note.md')))
    const front = first.steps.find((entry) => entry.id === 'proposals-frontmatter')
    assert.equal(front.status, 'warning')
    assert.ok(front.detail.warnings.some((line) => line.includes('v0.2.0-note.md')))

    const second = upgradeProject(root, { dryRun: false })
    assert.deepEqual(second.changed, [])
    assert.equal(second.steps.find((entry) => entry.id === 'version-index').status, 'ok')
    assert.deepEqual(second.steps.find((entry) => entry.id === 'version-index').detail.existing, ['docs/ptask/v0.1.0/index.md'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('existing index.md pointers are validated and missing targets are reported', () => {
  const root = fixture()
  try {
    write(root, 'docs/ptask/v0.1.0/index.md', [
      '# v0.1.0 资源索引',
      '',
      '## 开发规划',
      '',
      '| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |',
      '|---|---|---|---|---|---|',
      '| 规划 | 规划 | plan.md | draft | ok | 2027-01-01 |',
      '| 旧方案 | 方案 | docs/proposals/missing.md | draft | gone | 2027-01-01 |',
      '| 废弃稿 | 方案 | docs/proposals/old.md | superseded | 废弃 | 2027-01-01 |',
      '',
    ].join('\n'))
    write(root, 'docs/proposals/old.md', '---\nstatus: superseded\nsummary: old\n---\n')
    const result = upgradeProject(root, { dryRun: true })
    const pointers = result.steps.find((entry) => entry.id === 'index-pointers')
    assert.equal(pointers.status, 'warning')
    assert.equal(pointers.detail.checked, 3)
    assert.equal(pointers.detail.missing.length, 2)
    assert.ok(pointers.detail.missing.some((line) => line.includes('missing.md')))
    assert.ok(pointers.detail.missing.some((line) => line.includes('superseded')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('upgrade fails cleanly when the project has no docs/ptask ledger', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-upgrade-empty-'))
  try {
    assert.throws(() => upgradeProject(root, { dryRun: true }), (error) => error.code === 'NO_PROJECT')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skips version directories without info.md and ignores entity dirs in mkdir list', () => {
  const root = fixture()
  try {
    mkdirSync(path.join(root, 'docs', 'ptask', 'v9.9.9'), { recursive: true })
    write(root, 'docs/ptask/v9.9.9/notes.md', 'not an entity\n')
    const result = upgradeProject(root, { dryRun: true })
    const step = result.steps.find((entry) => entry.id === 'version-index')
    assert.ok(step.detail.dirsWithoutInfo.includes('v9.9.9'))
    assert.equal(result.changed.includes('docs/ptask/v9.9.9/index.md'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('CLI: ptask-migrate upgrade --dry-run --json returns structured preview and writes nothing', () => {
  const root = fixture()
  try {
    const result = spawnSync(process.execPath, [MIGRATE_BIN, 'upgrade', '--project', root, '--dry-run', '--json'], {
      encoding: 'utf8', windowsHide: true, env: testEnv({ PTASK_SESSION: 'upgrade-test', PTASK_DAEMON: '0' }),
    })
    assert.equal(result.status, 0, result.stderr)
    const data = JSON.parse(result.stdout)
    assert.equal(data.ok, true)
    assert.equal(data.action, 'upgrade')
    assert.equal(data.dryRun, true)
    assert.deepEqual(data.changed, ['docs/ptask/v0.1.0/index.md'])
    assert.equal(existsSync(path.join(root, 'docs', 'ptask', 'v0.1.0', 'index.md')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildVersionIndex lists only existing version-level resources (no milestones/tasks)', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-upgrade-index-'))
  try {
    write(root, 'docs/ptask/v0.2.0/info.md', '---\nid: v0.2.0\n---\n')
    assert.equal(buildVersionIndex(root, 'v0.2.0').includes('plan.md'), false)
    write(root, 'docs/ptask/v0.2.0/plan.md', '# 规划\n')
    write(root, 'docs/ptask/v0.2.0/M-0099/info.md', '---\nid: M-0099\n---\n')
    write(root, 'docs/ptask/v0.2.0/notes.md', '# 版本说明笔记\n')
    const text = buildVersionIndex(root, 'v0.2.0')
    assert.ok(text.includes('plan.md'))
    assert.ok(text.includes('notes.md'))
    assert.equal(text.includes('M-0099'), false)
    assert.equal(text.includes('docs/versions/v0.2.0.md'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
