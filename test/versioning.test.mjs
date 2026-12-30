/**
 * T-0437: version naming rules, project-level versioning config, v0.1.0
 * baseline migration, and the version notes / compile / release archive CLI.
 *
 * All scenarios run against an isolated TEST_HOME ledger or temporary project
 * roots; no real project data is migrated and nothing is published.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'
import { globalDatabasePath } from '../lib/database.js'
import { DEFAULT_VERSION, nowIso } from '../lib/model.js'
import { normalizeOrg, upgradeV1ToV2, validateOrg } from '../lib/org.js'
import {
  describeVersionFormat,
  isValidVersionCode,
  nextVersionCode,
  normalizeVersionCode,
  normalizeVersioningConfig,
} from '../lib/versioning.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'versioning-test' }

function run(root, args, options = {}) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...ENV, ...(options.env || {}) },
    cwd: options.cwd || root,
  })
}

function json(root, args, options = {}) {
  const result = run(root, [...args, '--json'], options)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-versioning-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('versioning config defaults to v{x.y.z}, bumps minor, and supports project custom formats', () => {
  const defaults = normalizeVersioningConfig(null)
  assert.equal(defaults.format, 'v{x.y.z}')
  assert.equal(defaults.autoIncrement, 'minor')
  assert.equal(defaults.notesDir, 'docs/versions')
  assert.equal(defaults.archiveDir, 'docs/versions/archive')
  assert.equal(DEFAULT_VERSION, 'v0.1.0')
  assert.equal(isValidVersionCode('v0.1.0', { versioning: defaults }), true)
  assert.equal(isValidVersionCode('v0.1', { versioning: defaults }), false)
  assert.equal(isValidVersionCode('../v0.1.0', { versioning: defaults }), false)
  const cfg = { versioning: defaults }
  assert.equal(nextVersionCode([], cfg), 'v0.1.0')
  assert.equal(nextVersionCode([{ code: 'v0.1.0' }], cfg), 'v0.2.0')
  assert.equal(nextVersionCode([{ code: 'v0.1.0' }, { code: 'v1.2.3' }], cfg), 'v1.3.0')
  assert.equal(nextVersionCode([{ code: 'v1.2.9' }, { code: 'v2.0.0' }], cfg), 'v2.1.0')

  const patch = { versioning: normalizeVersioningConfig({ autoIncrement: 'patch' }) }
  assert.equal(nextVersionCode([{ code: 'v0.1.0' }], patch), 'v0.1.1')
  const major = { versioning: normalizeVersioningConfig({ autoIncrement: 'major' }) }
  assert.equal(nextVersionCode([{ code: 'v0.1.0' }], major), 'v1.0.0')
  const twoPart = { versioning: normalizeVersioningConfig({ format: 'v{x.y}' }) }
  assert.equal(nextVersionCode([], twoPart), 'v0.1')
  assert.equal(nextVersionCode([{ code: 'v0.1' }], twoPart), 'v0.2')

  const custom = normalizeVersioningConfig({ pattern: '^release-\\d+$', notesDir: 'notes', archiveDir: 'notes/archive' })
  assert.equal(custom.format, 'v{x.y.z}')
  assert.equal(custom.pattern, '^release-\\d+$')
  const onlyNotes = normalizeVersioningConfig({ notesDir: 'release-notes' })
  assert.equal(onlyNotes.notesDir, 'release-notes')
  assert.equal(onlyNotes.archiveDir, 'release-notes/archive', 'archive follows custom notesDir unless set explicitly')
  assert.equal(isValidVersionCode('release-7', { versioning: custom }), true)
  assert.equal(isValidVersionCode('v0.1.0', { versioning: custom }), false)
  assert.equal(nextVersionCode([{ code: 'release-1' }], { versioning: custom }), null, 'custom regex needs explicit codes')
  assert.equal(normalizeVersionCode('Release-7', { versioning: custom }), 'Release-7', 'custom casing is preserved')
  assert.match(describeVersionFormat({ versioning: custom }), /release-\\d\+/)
  assert.throws(() => normalizeVersioningConfig({ pattern: '[' }), /正则/)
  assert.throws(() => normalizeVersioningConfig({ format: 'other' }), /versioning\.format/)
})

test('legacy v0.0 baseline reads as v0.1.0 and upgradeV1ToV2 uses the new baseline', () => {
  const legacy = {
    version: 2,
    revision: 1,
    updatedAt: nowIso(),
    nextMilestoneId: 3,
    versions: [{ code: 'v0.0', name: '历史基线', description: '', status: 'archived', order: 0, createdAt: nowIso(), updatedAt: nowIso(), revision: 0 }],
    milestones: [
      { code: 'default', name: '默认', description: '', status: 'active', order: 0, versionCode: null, versionSeq: null, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
      { code: 'M-0001', name: '旧里程碑', description: '', status: 'done', order: 1, versionCode: 'v0.0', versionSeq: 1, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
    ],
  }
  const normalized = normalizeOrg(legacy)
  validateOrg(normalized)
  assert.equal(normalized.versions[0].code, 'v0.1.0')
  assert.equal(normalized.milestones.find((entry) => entry.code === 'M-0001').versionCode, 'v0.1.0')

  const v1 = {
    version: 1,
    revision: 1,
    updatedAt: nowIso(),
    nextMilestoneId: 2,
    nextStageId: 1,
    milestones: [
      { code: 'default', name: '默认', description: '', status: 'active', order: 0, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
      { code: 'M-0001', name: '旧里程碑', description: '', status: 'done', order: 1, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
    ],
    stages: [{ code: 'S-0001', milestoneCode: 'M-0001', name: '旧阶段', status: 'done', order: 0, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 }],
  }
  const upgraded = upgradeV1ToV2({ org: v1, board: { tasks: [] }, archive: { tasks: [] } })
  assert.equal(upgraded.org.versions[0].code, 'v0.1.0')
  assert.equal(upgraded.org.versions[0].status, 'archived')
  assert.equal(upgraded.org.milestones.find((entry) => entry.code === 'M-0001').versionSeq, 1)
})

test('project config versioning custom pattern works and omitted codes are always refused (no auto numbering)', async () => {
  await withRoot(async (root) => {
    mkdirSync(path.join(root, 'docs', 'ptask'), { recursive: true })
    writeFileSync(path.join(root, 'docs', 'ptask', 'config.json'), JSON.stringify({
      versioning: { pattern: '^release-\\d+$', notesDir: 'versions', archiveDir: 'versions/archive' },
    }), 'utf8')
    const noAuto = json(root, ['version', 'create', '--name', '自定义格式', '--description', '目标/范围/验收口径'])
    assert.equal(noAuto.status, 5)
    assert.match(noAuto.stderr, /版本号必须由用户确认/)
    const noCandidates = json(root, ['version', 'suggest'])
    assert.equal(noCandidates.status, 0, noCandidates.stderr)
    assert.deepEqual(noCandidates.data.candidates, [], 'custom patterns yield no derivable candidates')
    const explicit = json(root, ['version', 'create', 'release-1', '--name', '自定义格式', '--activate', '--description', '目标/范围/验收口径'])
    assert.equal(explicit.status, 0, explicit.stderr)
    assert.equal(explicit.data.version.code, 'release-1')
    const explicitMs = json(root, ['milestone', 'create', '--name', '自定义里程碑', '--version', 'release-1', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(explicitMs.status, 0, explicitMs.stderr)
    assert.equal(explicitMs.data.milestone.versionCode, 'release-1')
    const invalid = json(root, ['version', 'create', 'v0.2.0', '--name', '不符合项目格式', '--description', '目标/范围/验收口径'])
    assert.equal(invalid.status, 5)
  })
  await withRoot(async (root) => {
    mkdirSync(path.join(root, 'docs', 'ptask'), { recursive: true })
    writeFileSync(path.join(root, 'docs', 'ptask', 'config.json'), JSON.stringify({
      versioning: { autoIncrement: 'patch' },
    }), 'utf8')
    // autoIncrement only orders/sets the suggested candidates; it never
    // creates or fills in a version number on its own.
    const omitted = json(root, ['version', 'create', '--name', '修订流', '--description', '目标/范围/验收口径'])
    assert.equal(omitted.status, 5)
    assert.match(omitted.stderr, /版本号必须由用户确认/)
    const suggested = json(root, ['version', 'suggest'])
    assert.equal(suggested.status, 0, suggested.stderr)
    assert.equal(suggested.data.candidates[0].code, 'v0.1.0', 'patch preference starts from the initial code on an empty project')
    const explicit = json(root, ['version', 'create', 'v0.1.0', '--name', '修订流', '--description', '目标/范围/验收口径'])
    assert.equal(explicit.status, 0, explicit.stderr)
    const after = json(root, ['version', 'suggest'])
    assert.equal(after.data.candidates[0].code, 'v0.1.1', 'a user-confirmed patch is offered as the first candidate')
  })
})

test('version note writes milestone docs, syncs version notes, and compile preserves manual finals', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v0.1.0', '--name', '基线版本', '--description', '版本目标说明', '--activate'])
    const ms1 = json(root, ['milestone', 'create', '--name', '版本规范', '--description', '统一版本规则', '--deliverable', '版本规则与命令']).data.milestone
    const ms2 = json(root, ['milestone', 'create', '--name', '进度页版本页', '--description', '新增版本页', '--deliverable', '版本标签页']).data.milestone

    const note1 = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms1.code, '--title', '版本命名落地', '--text', '## 关键变更\n\n- 统一版本号为 v0.1.0\n\n## 验证\n\n- 全量测试通过'])
    assert.equal(note1.status, 0, note1.stderr)
    assert.equal(note1.data.note.milestoneCode, ms1.code)
    assert.equal(note1.data.note.fileName, `v0.1.0_${ms1.code}.md`)
    const msFile = path.join(root, 'docs', 'versions', `v0.1.0_${ms1.code}.md`)
    assert.ok(existsSync(msFile), 'milestone doc uses ${version}_M-xxxx.md')
    const ms1Label = `v0.1.0-M${ms1.versionSeq}`
    assert.match(readFileSync(msFile, 'utf8'), new RegExp('^# ' + ms1Label + ' 版本命名落地'))

    const compiled = readFileSync(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8')
    assert.match(compiled, /## 主要变更[\s\S]*统一版本号为 v0\.1\.0/)
    assert.match(compiled, /## 使用与验证[\s\S]*全量测试通过/)

    const note2 = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms2.code, '--text', '## 关键变更\n\n- 新增版本标签页\n\n## 注意\n\n- 不影响任务数据'])
    assert.equal(note2.status, 0, note2.stderr)
    const merged = readFileSync(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8')
    assert.match(merged, /## 主要变更[\s\S]*统一版本号为 v0\.1\.0[\s\S]*新增版本标签页/)
    assert.match(merged, /## 注意事项[\s\S]*不影响任务数据/)
    for (const forbidden of [`v0.1.0_${ms1.code}.md`, `v0.1.0_${ms2.code}.md`, ms1.code, ms2.code]) {
      assert.equal(merged.includes(forbidden), false, `compiled notes are not a per-milestone listing: ${forbidden}`)
    }

    const notes = json(root, ['version', 'notes', 'v0.1.0'])
    assert.equal(notes.status, 0, notes.stderr)
    assert.equal(notes.data.milestoneDocs.length, 2)
    assert.equal(notes.data.notes.exists, true)
    assert.match(notes.data.notes.content, /新增版本标签页/)

    // A manual final version note (no auto marker) is preserved by note/compile
    // until an explicit --notes-file or --force overrides it.
    const manual = '# v0.1.0 版本说明\n\n用日常语言写成的简短定稿说明。\n'
    writeFileSync(path.join(root, 'docs', 'versions', 'v0.1.0.md'), manual, 'utf8')
    const note3 = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms1.code, '--text', '## 关键变更\n\n- 追加一条变更', '--append', '--no-sync'])
    assert.equal(note3.status, 0, note3.stderr)
    assert.match(note3.data.message, /跳过版本说明同步/)
    const kept = json(root, ['version', 'compile', 'v0.1.0'])
    assert.equal(kept.status, 0, kept.stderr)
    assert.equal(kept.data.written, false)
    assert.equal(kept.data.source, 'existing')
    assert.equal(readFileSync(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8'), manual)

    const finalContent = '# v0.1.0 版本说明\n\n这是核实最新口径后的最终版本说明。\n'
    const finalFile = path.join(root, 'final-notes.md')
    writeFileSync(finalFile, finalContent, 'utf8')
    const written = json(root, ['version', 'compile', 'v0.1.0', '--notes-file', 'final-notes.md'])
    assert.equal(written.status, 0, written.stderr)
    assert.equal(written.data.source, 'manual')
    assert.equal(readFileSync(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8'), finalContent)
    const forced = json(root, ['version', 'compile', 'v0.1.0', '--force'])
    assert.equal(forced.status, 0, forced.stderr)
    assert.equal(forced.data.written, true)
    assert.equal(forced.data.source, 'compiled')

    // Tasks no longer write version notes; --task is rejected with guidance.
    const taskNote = json(root, ['version', 'note', 'v0.1.0', '--task', 'T-0001', '--text', '## 关键变更\n- x'])
    assert.equal(taskNote.status, 5)
    assert.match(taskNote.stderr, /不再按任务编写|--milestone/)
    // Milestone must exist, belong to this version, and not be the inbox.
    const otherVersion = json(root, ['version', 'create', 'v0.2.0', '--name', '其他版本', '--description', '目标/范围/验收口径'])
    assert.equal(otherVersion.status, 0, otherVersion.stderr)
    const otherMs = json(root, ['milestone', 'create', '--name', '其他里程碑', '--version', 'v0.2.0', '--description', '目标', '--deliverable', '交付物']).data.milestone
    const wrongVersion = json(root, ['version', 'note', 'v0.1.0', '--milestone', otherMs.code, '--text', 'x'])
    assert.equal(wrongVersion.status, 5)
    assert.match(wrongVersion.stderr, /属于版本 v0\.2\.0/)
    const inbox = json(root, ['version', 'note', 'v0.1.0', '--milestone', 'default', '--text', 'x'])
    assert.equal(inbox.status, 5)
    assert.match(inbox.stderr, /未归属任何版本/)
    const missingMs = json(root, ['version', 'note', 'v0.1.0', '--milestone', 'M-9999', '--text', 'x'])
    assert.equal(missingMs.status, 3)
    const missingArg = json(root, ['version', 'note', 'v0.1.0', '--text', 'x'])
    assert.equal(missingArg.status, 5)
    assert.match(missingArg.stderr, /需要 --milestone/)
    const emptyText = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms1.code, '--text', '   '])
    assert.equal(emptyText.status, 5)
    const missingVersion = json(root, ['version', 'notes', 'v9.9.9'])
    assert.equal(missingVersion.status, 3)
  })
})

test('version release finalises notes, archives milestone docs with recoverable copies, and keeps only the final doc', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v0.1.0', '--name', '基线版本', '--description', '目标与范围', '--activate'])
    const ms = json(root, ['milestone', 'create', '--name', '发版里程碑', '--description', '完成发版', '--deliverable', '版本说明']).data.milestone
    json(root, ['version', 'note', 'v0.1.0', '--milestone', ms.code, '--title', '里程碑文档', '--text', '## 关键变更\n\n- 第一项改动\n\n## 验证\n\n- 测试通过'])
    const activeDir = path.join(root, 'docs', 'versions')
    assert.ok(existsSync(path.join(activeDir, `v0.1.0_${ms.code}.md`)))

    const released = json(root, ['version', 'release', 'v0.1.0'])
    assert.equal(released.status, 0, released.stderr)
    assert.equal(released.data.version.status, 'released')
    assert.ok(released.data.version.releasedAt)
    assert.equal(released.data.archive.moved.length, 1)
    assert.equal(released.data.coverage.complete, true)
    assert.deepEqual(released.data.coverage.required, [], 'no tasks means no required milestone document for coverage')
    assert.deepEqual(released.data.coverage.documented, [ms.code])
    assert.deepEqual(released.data.coverage.missing, [])
    assert.equal(released.data.warnings.length, 1, 'auto-compiled notes release carries the draft warning')
    assert.match(released.data.warnings[0], /机械草稿/)
    assert.match(released.data.warnings[0], /禁止直接发布/)
    assert.match(released.data.message, /已生成（机械草稿，禁止直接发布）/)
    assert.equal(released.data.message.includes('已定稿'), false, 'auto draft is never called 已定稿')
    assert.match(released.data.message, /来源：compiled/)

    const remaining = readFileSync(path.join(activeDir, 'v0.1.0.md'), 'utf8')
    assert.match(remaining, /第一项改动/)
    assert.equal(existsSync(path.join(activeDir, `v0.1.0_${ms.code}.md`)), false, 'active dir keeps only the final version doc')
    const archiveCopy = path.join(activeDir, 'archive', 'v0.1.0', `v0.1.0_${ms.code}.md`)
    assert.ok(existsSync(archiveCopy), 'archived copy is recoverable')
    assert.match(readFileSync(archiveCopy, 'utf8'), /第一项改动/)
    const manifest = JSON.parse(readFileSync(path.join(activeDir, 'archive', 'v0.1.0', 'manifest.json'), 'utf8'))
    assert.equal(manifest.version, 'v0.1.0')
    assert.equal(manifest.files.length, 1)
    assert.equal(manifest.files[0].milestoneCode, ms.code)
    assert.equal(manifest.notesFile, 'v0.1.0.md')

    const notes = json(root, ['version', 'notes', 'v0.1.0'])
    assert.equal(notes.data.milestoneDocs.length, 0)
    assert.equal(notes.data.archived.exists, true)
    assert.equal(notes.data.archived.milestoneDocs.length, 1)
    assert.equal(notes.data.archived.milestoneDocs[0].milestoneCode, ms.code)
    assert.equal(notes.data.archived.milestoneDocs[0].fileName, `v0.1.0_${ms.code}.md`)

    // Releasing a version with no milestone docs and no notes file still leaves
    // a readable minimal final doc (fallback), so the archive invariant holds.
    const next = json(root, ['version', 'create', 'v0.2.0', '--name', '下一版', '--description', '下一版目标', '--activate'])
    assert.equal(next.status, 0, next.stderr)
    const released2 = json(root, ['version', 'release', 'v0.2.0'])
    assert.equal(released2.status, 0, released2.stderr)
    const fallback = readFileSync(path.join(activeDir, 'v0.2.0.md'), 'utf8')
    assert.match(fallback, /下一版目标/)
    assert.equal(readdirSync(activeDir).some((name) => name.startsWith('v0.2.0_M-')), false)

    // `version update --status released` takes the same release path (notes +
    // archive); a planning version cannot skip active and leaves no doc behind.
    const third = json(root, ['version', 'create', 'v0.3.0', '--name', '更新发版', '--description', '更新说明', '--activate'])
    assert.equal(third.status, 0, third.stderr)
    const updatedRelease = json(root, ['version', 'update', 'v0.3.0', '--status', 'released'])
    assert.equal(updatedRelease.status, 0, updatedRelease.stderr)
    assert.equal(updatedRelease.data.version.status, 'released')
    assert.ok(existsSync(path.join(activeDir, 'v0.3.0.md')))
    const planning = json(root, ['version', 'create', 'v0.4.0', '--name', '未激活', '--description', '目标/范围/验收口径'])
    assert.equal(planning.status, 0, planning.stderr)
    const illegal = json(root, ['version', 'release', 'v0.4.0'])
    assert.equal(illegal.status, 5)
    assert.equal(existsSync(path.join(activeDir, 'v0.4.0.md')), false, 'failed release must not write version docs')
  })
})

test('version release reports missing milestone docs instead of silently skipping them', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v0.1.0', '--name', '发版覆盖', '--description', '目标/范围/验收口径', '--activate'])
    const documented = json(root, ['milestone', 'create', '--name', '有文档但无任务', '--description', '目标', '--deliverable', '成果']).data.milestone
    const missing = json(root, ['milestone', 'create', '--name', '缺文档里程碑', '--description', '目标', '--deliverable', '成果']).data.milestone
    json(root, ['create', '--title', '缺文档里程碑的任务', '--milestone', missing.code])
    json(root, ['version', 'note', 'v0.1.0', '--milestone', documented.code, '--title', '有文档', '--text', '## 关键变更\n- 已写文档'])
    const released = json(root, ['version', 'release', 'v0.1.0'])
    assert.equal(released.status, 0, released.stderr)
    assert.equal(released.data.coverage.complete, false)
    assert.deepEqual(released.data.coverage.required.map((item) => item.code), [missing.code], 'only milestones carrying tasks are required')
    assert.deepEqual(released.data.coverage.missing.map((item) => item.code), [missing.code])
    assert.match(released.data.warnings.join('\n'), new RegExp(`${missing.code} 缺文档里程碑`))
    assert.match(released.data.message, /里程碑文档覆盖不完整/)
    assert.match(released.data.message, /来源：compiled/)
  })
})

test('docHint only fires on milestone acceptance (with rewrite wording), never on task done', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v0.1.0', '--name', '文档提示', '--description', '目标/范围/验收口径', '--activate'])
    const ms = json(root, ['milestone', 'create', '--name', '提示里程碑', '--description', '目标', '--deliverable', '成果']).data.milestone
    const task = json(root, ['create', '--title', '待完成任务', '--milestone', ms.code]).data.task
    json(root, ['start', task.id])
    const done = json(root, ['done', task.id, '--evidence', '已完成', '--version', 'v0.1.0'])
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.data.docHint, undefined, 'task complete no longer nudges milestone documents')
    assert.equal(done.data.message.includes('里程碑版本文档'), false, 'done text carries no milestone-doc nudge')
    assert.equal(existsSync(path.join(root, 'docs', 'versions', `v0.1.0_${ms.code}.md`)), false, 'hint never writes the milestone doc')

    // A stale doc (written before the last task change) gets a review hint at acceptance.
    const staleMs = json(root, ['milestone', 'create', '--name', '滞后里程碑', '--description', '目标', '--deliverable', '成果']).data.milestone
    const staleTask = json(root, ['create', '--title', '后完成任务', '--milestone', staleMs.code]).data.task
    json(root, ['start', staleTask.id])
    json(root, ['version', 'note', 'v0.1.0', '--milestone', staleMs.code, '--title', '滞后里程碑', '--text', '## 关键变更\n- 先写文档', '--no-sync'])
    const staleDone = json(root, ['done', staleTask.id, '--evidence', '已完成', '--version', 'v0.1.0'])
    assert.equal(staleDone.status, 0, staleDone.stderr)
    assert.equal(staleDone.data.docHint, undefined, 'stale docs are not chased on task complete')
    const staleAccepted = json(root, ['milestone', 'update', staleMs.code, '--status', 'done', '--evidence', '验证通过'])
    assert.equal(staleAccepted.status, 0, staleAccepted.stderr)
    assert.match(staleAccepted.data.docHint || '', /之后任务/)
    assert.match(staleAccepted.data.docHint || '', /整篇重写/)
    assert.match(staleAccepted.data.docHint || '', /不要追加/)
    assert.match(staleAccepted.data.docHint || '', /--file/)
    assert.match(staleAccepted.data.docHint || '', /整篇覆盖/)
    assert.match(staleAccepted.data.docHint || '', /不会自动覆盖现有文档/)
    assert.match(staleAccepted.data.message, /里程碑版本文档更新于/)
    assert.match(readFileSync(path.join(root, 'docs', 'versions', `v0.1.0_${staleMs.code}.md`), 'utf8'), /先写文档/, 'hint does not rewrite the existing doc')
    // Repeating the same acceptance (no new acceptance result) is deduped.
    const repeatedAccepted = json(root, ['milestone', 'update', staleMs.code, '--status', 'done', '--evidence', '验证通过'])
    assert.equal(repeatedAccepted.status, 0, repeatedAccepted.stderr)
    assert.equal(repeatedAccepted.data.docHint, undefined, 'same acceptance result does not re-prompt')
    assert.equal(repeatedAccepted.data.message.includes('里程碑版本文档'), false)
    // A genuinely new acceptance result (changed evidence) re-arms the hint.
    const renewedAccepted = json(root, ['milestone', 'update', staleMs.code, '--status', 'done', '--evidence', '复核后的新验收结论'])
    assert.equal(renewedAccepted.status, 0, renewedAccepted.stderr)
    assert.match(renewedAccepted.data.docHint || '', /整篇重写/)

    // Missing docs are also surfaced when accepting a milestone.
    const ms2 = json(root, ['milestone', 'create', '--name', '验收缺文档', '--description', '目标', '--deliverable', '成果']).data.milestone
    const task2 = json(root, ['create', '--title', '任务2', '--milestone', ms2.code]).data.task
    json(root, ['start', task2.id])
    json(root, ['done', task2.id, '--evidence', '完成', '--version', 'v0.1.0'])
    const accepted2 = json(root, ['milestone', 'update', ms2.code, '--status', 'done', '--evidence', '验证通过'])
    assert.equal(accepted2.status, 0, accepted2.stderr)
    assert.match(accepted2.data.docHint || '', /还没有里程碑版本文档/)
    assert.match(accepted2.data.docHint || '', /整篇重写/)
    assert.match(accepted2.data.docHint || '', /不要追加/)
    assert.match(accepted2.data.message, /还没有里程碑版本文档/)
  })
})

/* ----------------------------------------- migrate version-v0.1.0 CLI */

function v2OrgFixture() {
  return {
    version: 2,
    revision: 5,
    updatedAt: nowIso(),
    nextMilestoneId: 4,
    versions: [
      { code: 'v0.0', name: '历史基线（默认版本）', description: '历史说明', status: 'archived', order: 0, releasedAt: null, createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
      { code: 'v4.10', name: '层级模型重构', description: '重构目标', status: 'active', order: 1, releasedAt: null, createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
    ],
    milestones: [
      { code: 'default', name: '默认', description: '', status: 'active', order: 0, versionCode: null, versionSeq: null, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
      { code: 'M-0001', name: '旧一', description: '', status: 'done', order: 1, versionCode: 'v0.0', versionSeq: 1, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
      { code: 'M-0002', name: '旧二', description: '', status: 'done', order: 2, versionCode: 'v0.0', versionSeq: 2, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
      { code: 'M-0003', name: '重构一', description: '', status: 'active', order: 3, versionCode: 'v4.10', versionSeq: 1, dependsOnMilestone: [], createdAt: nowIso(), updatedAt: nowIso(), revision: 0 },
    ],
  }
}

function createV2Database(file) {
  mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL UNIQUE,
      root TEXT NOT NULL,
      name TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      state_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE tasks (
      project_id INTEGER NOT NULL,
      task_id TEXT NOT NULL,
      parent_id TEXT,
      status TEXT NOT NULL,
      priority TEXT NOT NULL,
      holder TEXT,
      milestone_code TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL,
      updated_at TEXT,
      task_json TEXT NOT NULL,
      PRIMARY KEY (project_id, task_id)
    );
  `)
  db.exec('PRAGMA user_version = 2')
  const stamp = nowIso()
  const state = {
    board: { version: 4, project: 'demo', nextId: 1, revision: 1, updatedAt: stamp, tasks: [] },
    archive: { version: 3, project: 'demo', revision: 0, updatedAt: stamp, tasks: [] },
    org: v2OrgFixture(),
  }
  db.prepare('INSERT INTO projects (project_key, root, name, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('demo-key', 'C:/demo', 'demo', JSON.stringify(state), stamp, stamp)
  db.close()
}

test('migrate version-v0.1.0 CLI: dry-run previews, apply merges into active v0.1.0 with backup, second run no-ops', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-migrate-v010-'))
  try {
    const file = globalDatabasePath()
    for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
    createV2Database(file)

    const dry = json(root, ['migrate', 'version-v0.1.0', '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.equal(dry.data.migrated, false)
    assert.equal(dry.data.dryRun, true)
    assert.equal(dry.data.summary.changedProjects, 1)
    assert.equal(dry.data.summary.renamedBaseline, 1)
    assert.equal(dry.data.summary.mergedVersions, 1)
    assert.equal(dry.data.summary.remappedMilestones, 1)
    assert.equal(dry.data.summary.versionSeqReassigned, 1)
    const before = new DatabaseSync(file, { readOnly: true })
    try {
      const state = JSON.parse(before.prepare("SELECT state_json FROM projects WHERE name = 'demo'").get().state_json)
      assert.equal(state.org.versions[0].code, 'v0.0', 'dry-run leaves the database untouched')
    } finally {
      before.close()
    }
    const dryText = run(root, ['migrate', 'version-v0.1.0', '--dry-run'])
    assert.equal(dryText.status, 0, dryText.stderr)
    assert.match(dryText.stdout, /迁移预览/)
    assert.match(dryText.stdout, /v0\.1\.0/)

    const applied = json(root, ['migrate', 'version-v0.1.0'])
    assert.equal(applied.status, 0, applied.stderr)
    assert.equal(applied.data.migrated, true)
    assert.ok(applied.data.backup && existsSync(applied.data.backup), 'rollback backup exists')
    const after = new DatabaseSync(file, { readOnly: true })
    try {
      const state = JSON.parse(after.prepare("SELECT state_json FROM projects WHERE name = 'demo'").get().state_json)
      const versions = state.org.versions
      assert.equal(versions.length, 1)
      assert.equal(versions[0].code, 'v0.1.0')
      assert.equal(versions[0].status, 'active')
      assert.equal(versions[0].name, '基线版本（v0.1.0）')
      assert.match(versions[0].description, /历史说明/)
      assert.match(versions[0].description, /重构目标/)
      const milestones = Object.fromEntries(state.org.milestones.map((entry) => [entry.code, entry]))
      assert.equal(milestones['M-0001'].versionCode, 'v0.1.0')
      assert.equal(milestones['M-0001'].versionSeq, 1)
      assert.equal(milestones['M-0002'].versionSeq, 2)
      assert.equal(milestones['M-0003'].versionCode, 'v0.1.0')
      assert.equal(milestones['M-0003'].versionSeq, 3)
      assert.equal(milestones.default.versionCode, null)
    } finally {
      after.close()
    }

    const again = json(root, ['migrate', 'version-v0.1.0'])
    assert.equal(again.status, 0, again.stderr)
    assert.equal(again.data.migrated, false)
    assert.match((again.data.message || '') + again.stdout, /无需迁移|已是 v0\.1\.0/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('activating a version records activatedAt for the commit-time attribution window', async () => {
  await withRoot(async (root) => {
    const created = json(root, ['version', 'create', 'v0.1.0', '--name', '激活时间', '--description', '记录版本激活时间'])
    assert.equal(created.status, 0, created.stderr)
    const before = json(root, ['version', 'list'])
    assert.equal(before.status, 0, before.stderr)
    assert.equal(before.data.versions[0].activatedAt, null, 'planning versions have no activation window')
    const activated = json(root, ['version', 'activate', 'v0.1.0'])
    assert.equal(activated.status, 0, activated.stderr)
    const after = json(root, ['version', 'list'])
    assert.equal(after.status, 0, after.stderr)
    const version = after.data.versions.find((entry) => entry.code === 'v0.1.0')
    assert.equal(version.status, 'active')
    assert.ok(version.activatedAt && Number.isFinite(Date.parse(version.activatedAt)), 'activation records a real timestamp')
    assert.ok(Date.parse(version.activatedAt) >= Date.parse(version.createdAt), 'activatedAt is at or after creation')
    // Re-activating an already active version keeps the original activation time.
    const again = json(root, ['version', 'list'])
    assert.equal(again.status, 0, again.stderr)
    assert.equal(again.data.versions.find((entry) => entry.code === 'v0.1.0').activatedAt, version.activatedAt)
  })
})
