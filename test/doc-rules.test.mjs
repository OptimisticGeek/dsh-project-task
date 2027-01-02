/**
 * T-0521/T-0538: one documentation contract across the skill doc-writing
 * reference, the three templates, VERSIONING, the PM handbook, CLI help and
 * CLI output. The separate version-notes generation prompt is removed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const read = (relative) => readFileSync(path.join(ROOT, relative), 'utf8')

function run(root, args) {
  return spawnSync(process.execPath, [pickBin(args), '--project', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'doc-rules-test', PTASK_ACTOR: 'doc-rules-tester' }),
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('skill doc-writing is the single writing-rules source and the old prompt template is gone', () => {
  assert.equal(existsSync(path.join(ROOT, 'docs', 'templates', 'version-notes-prompt.md')), false, 'the prompt template is removed')
  const doc = read('skills/ptask-workflow/references/doc-writing.md')
  for (const phrase of ['只写最终状态', '整篇重写，禁止追加', '证据分层', '不逐任务追加', '对照预期目标写实际结果']) {
    assert.ok(doc.includes(phrase), `doc-writing keeps: ${phrase}`)
  }
  assert.ok(read('skills/ptask-workflow/SKILL.md').includes('references/doc-writing.md'))
})

test('the three templates point at the skill doc-writing reference and state the rewrite-only-at-acceptance/release rhythm', () => {
  for (const file of ['docs/templates/task-dispatch-contract.md', 'docs/templates/milestone-acceptance-form.md', 'docs/templates/retro-form.md']) {
    const text = read(file)
    assert.equal(text.includes('version-notes-prompt'), false, `${file} no longer points at the removed prompt`)
    assert.equal(text.includes('v1.3'), false, `${file} has no stale v1.3 reference`)
    assert.ok(text.includes('doc-writing.md'), `${file} cites doc-writing.md`)
    for (const phrase of ['整篇重写', '不逐任务追加', '--append']) {
      assert.ok(text.includes(phrase), `${file} keeps: ${phrase}`)
    }
  }
})

test('VERSIONING and the PM handbook drop the removed prompt feature and keep the writing rules', () => {
  for (const file of ['docs/VERSIONING.md', 'docs/PM-OPERATIONS-HANDBOOK.md']) {
    const text = read(file)
    assert.equal(text.includes('version-notes-prompt'), false, `${file} drops the removed prompt path`)
    assert.equal(text.includes('notesPrompt'), false, `${file} drops the removed notesPrompt config`)
    assert.equal(text.includes('版本说明生成提示词'), false, `${file} drops the removed prompt feature name`)
    assert.equal(text.includes('ptask version prompt'), false, `${file} no longer references version prompt as current`)
    assert.equal(text.includes('skill/project-task-board'), false, `${file} drops the old skill reference path`)
    assert.equal(text.includes('v1.1'), false)
    assert.equal(text.includes('v1.2'), false)
    assert.ok(text.includes('doc-writing.md'), `${file} points at the skill doc-writing reference`)
    assert.ok(text.includes('整篇重写'))
    assert.ok(text.includes('不逐任务追加'))
    for (const line of text.split(/\r?\n/).filter((entry) => entry.includes('--append'))) {
      assert.match(line, /仅兼容|不用于正式文档|禁用 `--append`|禁用 --append|不加 `--append`/, `--append is only mentioned as compatibility or a prohibition: ${line}`)
    }
  }
})

test('schema help marks --append as compatibility-only and points at the skill doc-writing reference', () => {
  const schema = read('test-support/legacy-cli/schema.mjs')
  assert.equal(schema.includes("action('prompt'"), false, 'removed version prompt action is not advertised')
  assert.equal(schema.includes('ptask version prompt'), false)
  assert.equal(schema.includes('version-notes-prompt'), false)
  assert.equal(schema.includes('notesPrompt'), false)
  const appendDoc = schema.split(/\r?\n/).find((line) => line.trim().startsWith('append:'))
  assert.ok(appendDoc, 'the shared append flag doc exists')
  assert.match(appendDoc, /仅兼容/)
  assert.match(appendDoc, /不用于正式文档/)
  assert.ok(schema.includes('references/doc-writing.md'), 'version note/compile help points at the skill doc-writing reference')
  const noteLine = schema.split(/\r?\n/).find((line) => line.includes("action('note', '由里程碑编写"))
  assert.match(noteLine, /整篇重写/)
  assert.match(noteLine, /仅兼容旧调用，不用于正式文档/)
})

test('version note and compile outputs remind the writer to rewrite the whole document and never append', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-doc-rules-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    const version = json(root, ['version', 'create', 'v0.1.0', '--name', '文档规范', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(version.status, 0, version.stderr)
    const milestone = json(root, ['milestone', 'create', '--name', '文档链路', '--description', '统一文档规范', '--deliverable', '文档写作规则与模板'])
    assert.equal(milestone.status, 0, milestone.stderr)
    const ms = milestone.data.milestone
    writeFileSync(path.join(root, 'draft.md'), '## 关键变更\n\n- 最终结果\n\n## 验证\n\n- 命令通过\n\n## 注意\n\n- 无\n', 'utf8')

    const note = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms.code, '--title', '文档链路', '--file', 'draft.md'])
    assert.equal(note.status, 0, note.stderr)
    assert.match(note.data.message, /references\/doc-writing\.md 整篇重写，不追加/)
    const noteText = run(root, ['version', 'note', 'v0.1.0', '--milestone', ms.code, '--title', '文档链路', '--file', 'draft.md'])
    assert.equal(noteText.status, 0, noteText.stderr)
    assert.match(noteText.stdout, /整篇重写/)
    assert.match(noteText.stdout, /不追加/)

    const appended = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms.code, '--text', '## 关键变更\n\n- 兼容调用', '--append', '--no-sync'])
    assert.equal(appended.status, 0, appended.stderr)
    assert.match(appended.data.message, /仅兼容旧调用，不用于正式文档/)
    assert.match(appended.data.message, /整篇重写/)

    writeFileSync(path.join(root, 'final.md'), '# v0.1.0 版本说明\n\n最终结果。\n', 'utf8')
    const compiled = json(root, ['version', 'compile', 'v0.1.0', '--notes-file', 'final.md'])
    assert.equal(compiled.status, 0, compiled.stderr)
    assert.match(compiled.data.message, /references\/doc-writing\.md 整篇重写，不追加/)
    const compiledText = run(root, ['version', 'compile', 'v0.1.0'])
    assert.equal(compiledText.status, 0, compiledText.stderr)
    assert.match(compiledText.stdout, /整篇重写/)
    assert.match(compiledText.stdout, /不追加/)

    // version prompt is not a command anymore: plain unknown action, no compatibility hint.
    const removed = run(root, ['version', 'prompt'])
    assert.equal(removed.status, 5)
    assert.match(removed.stderr, /未知 version 子命令：prompt/)
    assert.doesNotMatch(removed.stderr, /已移除|请改用/)
    const help = run(root, ['version', '--help'])
    assert.equal(help.status, 0, help.stderr)
    assert.equal(/^\s*prompt\b/m.test(help.stdout), false, 'version help does not advertise the removed prompt action')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
