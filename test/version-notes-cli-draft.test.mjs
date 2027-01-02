/**
 * T-0526 (B4): CLI JSON output for auto-compiled version notes carries the
 * draft banner/flags and unknown-heading warnings; --notes-file final notes do
 * not. (Text output wiring in lib/cli/org.mjs / lib/service.js is tracked
 * separately; these assertions stay valid after that wiring.)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { VERSION_NOTES_DRAFT_BANNER, VERSION_NOTES_DRAFT_LABEL } from '../lib/version-notes.js'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

function run(root, args) {
  return spawnSync(process.execPath, [pickBin(args), '--project', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'version-notes-draft-session', PTASK_ACTOR: 'version-notes-tester' }),
  })
}

function json(root, args, label) {
  const result = run(root, [...args, '--json'])
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-version-notes-cli-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('CLI compile JSON marks mechanical drafts and unknown-heading warnings; --notes-file final notes are not drafts', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v0.1.0', '--name', '草稿检查', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const ms = json(root, ['milestone', 'create', '--name', '草稿里程碑', '--description', '目标', '--deliverable', '交付物'], 'milestone create').milestone
    const note = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms.code, '--title', '草稿里程碑', '--text', '## 关键变更\n- 已改\n## 自定义段落\n- 未识别内容'], 'version note')
    assert.equal(note.synced.draft, true, 'version note 自动同步产物是草稿')
    assert.equal(note.synced.warnings.length, 1)
    assert.match(note.synced.warnings[0], /未识别标题「自定义段落」/)
    assert.match(note.synced.warnings[0], /--notes-file/)

    const compiled = json(root, ['version', 'compile', 'v0.1.0'], 'version compile')
    assert.equal(compiled.source, 'compiled')
    assert.equal(compiled.draft, true)
    assert.equal(compiled.written, true)
    assert.equal(compiled.content.split('\n')[0], VERSION_NOTES_DRAFT_BANNER)
    assert.ok(compiled.content.split('\n')[0].includes(VERSION_NOTES_DRAFT_LABEL))
    assert.ok(compiled.content.includes('<!-- ptask:version-notes v0.1.0 -->'))
    assert.equal(compiled.warnings.length, 1, 'CLI --json 输出带未识别标题告警')
    assert.match(compiled.warnings[0], /自定义段落/)
    const autoFile = await readFile(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8')
    assert.equal(autoFile, compiled.content)

    const finalContent = '# v0.1.0 版本说明\n\n人工定稿：按 v1.3 整篇重写。\n'
    const finalFile = path.join(root, 'final.md')
    await writeFile(finalFile, finalContent, 'utf8')
    const final = json(root, ['version', 'compile', 'v0.1.0', '--notes-file', 'final.md'], 'version compile --notes-file')
    assert.equal(final.source, 'manual')
    assert.equal(final.draft, false)
    assert.deepEqual(final.warnings, [])
    assert.equal(final.content, finalContent)
    assert.equal(final.content.includes(VERSION_NOTES_DRAFT_LABEL), false)
    assert.equal(final.content.includes('ptask:version-notes'), false)
    assert.equal(await readFile(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8'), finalContent)

    // Human final notes survive a plain recompile untouched (draft=false).
    const kept = json(root, ['version', 'compile', 'v0.1.0'], 'version compile keep final')
    assert.equal(kept.source, 'existing')
    assert.equal(kept.draft, false)
    assert.equal(kept.content, finalContent)
    assert.deepEqual(kept.warnings, [])
  })
})

test('CLI release warns on auto-draft version notes (compiled/fallback/existing-auto) while manual final stays non-draft', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v0.1.0', '--name', '自动草稿发版', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const ms = json(root, ['milestone', 'create', '--name', '草稿里程碑', '--description', '目标', '--deliverable', '交付物'], 'milestone create').milestone
    json(root, ['version', 'note', 'v0.1.0', '--milestone', ms.code, '--title', '草稿里程碑', '--text', '## 关键变更\n- 自动汇总内容\n## 自定义段落\n- 未识别内容'], 'version note')
    const released = json(root, ['version', 'release', 'v0.1.0'], 'version release')
    assert.equal(released.version.status, 'released')
    assert.equal(released.notes.source, 'compiled')
    assert.equal(released.notes.draft, true, '发版结果保留草稿来源标记')
    assert.match(released.warnings.join('\n'), /机械草稿/, 'release merges the draft warning')
    assert.match(released.warnings.join('\n'), /禁止直接发布/)
    assert.match(released.warnings.join('\n'), /未识别标题「自定义段落」/, 'release merges compiled heading warnings')
    assert.match(released.warnings.join('\n'), /--notes-file/)
    assert.match(released.message, /已生成（机械草稿，禁止直接发布）/)
    assert.equal(released.message.includes('已定稿'), false, 'auto draft is never called 已定稿')
    assert.equal(released.message.includes('（人工定稿）'), false, 'auto draft is never labelled 人工定稿')
    const doc = await readFile(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8')
    assert.equal(doc.split('\n')[0], VERSION_NOTES_DRAFT_BANNER)
    const textOut = run(root, ['version', 'release', 'v0.1.0'])
    assert.equal(textOut.status, 0, textOut.stderr)
    assert.match(textOut.stdout, /已存在（自动草稿，禁止直接发布）/)
    assert.match(textOut.stdout, /机械草稿/)
    assert.match(textOut.stdout, /禁止直接发布/)
    assert.match(textOut.stdout, /existing（已有自动草稿）/)
    assert.equal(textOut.stdout.includes('已定稿'), false)
    const existingDraft = JSON.parse((run(root, ['version', 'release', 'v0.1.0', '--json'])).stdout)
    assert.equal(existingDraft.notes.source, 'existing')
    assert.equal(existingDraft.notes.draft, true, 'existing auto-marked doc stays a draft')
    assert.match(existingDraft.warnings.join('\n'), /机械草稿/)
    assert.match(existingDraft.warnings.join('\n'), /禁止直接发布/)

    // Version with a human final note: release keeps draft=false.
    json(root, ['version', 'create', 'v0.2.0', '--name', '人工定稿发版', '--description', '目标/范围/验收口径', '--activate'], 'version create 2')
    const finalFile = path.join(root, 'final-v020.md')
    await writeFile(finalFile, '# v0.2.0 版本说明\n\n人工定稿正文。\n', 'utf8')
    const released2 = json(root, ['version', 'release', 'v0.2.0', '--notes-file', 'final-v020.md'], 'version release 2')
    assert.equal(released2.version.status, 'released')
    assert.equal(released2.notes.source, 'manual')
    assert.equal(released2.notes.draft, false)
    assert.deepEqual(released2.warnings, [], 'human final notes never trigger a draft warning')
    assert.match(released2.message, /已定稿/)
    assert.equal(released2.message.includes('机械草稿'), false)
    assert.equal(released2.message.includes('禁止直接发布'), false)
    const doc2 = await readFile(path.join(root, 'docs', 'versions', 'v0.2.0.md'), 'utf8')
    assert.equal(doc2, '# v0.2.0 版本说明\n\n人工定稿正文。\n')
    assert.equal(doc2.includes(VERSION_NOTES_DRAFT_LABEL), false)

    // Existing human-written notes without a notes-file are also not drafts.
    json(root, ['version', 'create', 'v0.3.0', '--name', '已有定稿发版', '--description', '目标/范围/验收口径', '--activate'], 'version create 3')
    const versionsDir = path.join(root, 'docs', 'versions')
    await writeFile(path.join(versionsDir, 'v0.3.0.md'), '# v0.3.0 版本说明\n\n人手写好的定稿。\n', 'utf8')
    const released3 = json(root, ['version', 'release', 'v0.3.0'], 'version release 3')
    assert.equal(released3.version.status, 'released')
    assert.equal(released3.notes.source, 'existing')
    assert.equal(released3.notes.draft, false)
    assert.deepEqual(released3.warnings, [], 'existing human final notes are not drafts')
    assert.match(released3.message, /已存在（人工定稿）/)
    assert.equal(released3.message.includes('机械草稿'), false)
    assert.equal(released3.message.includes('禁止直接发布'), false)

    // A fallback auto draft (no milestone docs, no notes) is flagged too.
    json(root, ['version', 'create', 'v0.4.0', '--name', '回退草稿发版', '--description', '目标/范围/验收口径', '--activate'], 'version create 4')
    const released4 = json(root, ['version', 'release', 'v0.4.0'], 'version release 4')
    assert.equal(released4.notes.source, 'fallback')
    assert.equal(released4.notes.draft, true)
    assert.match(released4.warnings.join('\n'), /机械草稿/)
    assert.match(released4.warnings.join('\n'), /禁止直接发布/)
    assert.match(released4.message, /已生成（机械草稿，禁止直接发布）/)
    assert.equal(released4.message.includes('已定稿'), false)
  })
})
