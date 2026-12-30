/**
 * T-0521 (A4): one documentation contract across prompt v1.3, the three
 * templates, VERSIONING, the PM handbook, CLI help and CLI output.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const read = (relative) => readFileSync(path.join(ROOT, relative), 'utf8')

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--project', root, ...args], {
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

test('version-notes prompt is v1.3 and covers final-state ledgers, no append, evidence layering and rewrite timing', () => {
  const prompt = read('docs/templates/version-notes-prompt.md')
  assert.match(prompt, /^# 版本说明生成提示词（v1\.3）/m)
  assert.equal(prompt.includes('v1.2'), false, 'no stale v1.2 prompt heading')
  assert.equal(prompt.includes('v1.1'), false, 'no stale v1.1 reference')
  for (const phrase of ['台账只写最终态（任务 / 里程碑 / 版本）', '禁止 `--append`，一律整篇重写', '证据分层', '只在验收/发版/最终结果变化时重写', '不逐任务追加', 'doneEvidence']) {
    assert.ok(prompt.includes(phrase), `prompt keeps: ${phrase}`)
  }
})

test('the three templates cite v1.3 and state the rewrite-only-at-acceptance/release rhythm', () => {
  for (const file of ['docs/templates/task-dispatch-contract.md', 'docs/templates/milestone-acceptance-form.md', 'docs/templates/retro-form.md']) {
    const text = read(file)
    assert.equal(text.includes('v1.1'), false, `${file} drops the stale v1.1 reference`)
    assert.equal(text.includes('v1.2'), false, `${file} has no stale v1.2 reference`)
    assert.ok(text.includes('v1.3'), `${file} cites v1.3`)
    for (const phrase of ['整篇重写', '不逐任务追加', '--append']) {
      assert.ok(text.includes(phrase), `${file} keeps: ${phrase}`)
    }
  }
})

test('VERSIONING and the PM handbook drop append advice and the retired prompt CLI path', () => {
  const versioning = read('docs/VERSIONING.md')
  assert.equal(versioning.includes('skill/project-task-board'), false, 'old skill reference path is gone')
  assert.equal(versioning.includes('ptask version prompt'), false, 'retired version prompt command is not referenced')
  assert.equal(versioning.includes('v1.1'), false)
  assert.equal(versioning.includes('v1.2'), false)
  assert.ok(versioning.includes('docs/templates/version-notes-prompt.md'))
  assert.ok(versioning.includes('DSH 插件配置页'))
  assert.ok(versioning.includes('整篇重写'))
  assert.ok(versioning.includes('不逐任务追加'))
  for (const line of versioning.split(/\r?\n/).filter((entry) => entry.includes('--append'))) {
    assert.match(line, /仅兼容|不用于正式文档|禁用 `--append`|禁用 --append/, `--append is only mentioned as compatibility or a prohibition: ${line}`)
  }

  const handbook = read('docs/PM-OPERATIONS-HANDBOOK.md')
  assert.equal(handbook.includes('ptask version prompt'), false)
  assert.equal(handbook.includes('v1.1'), false)
  assert.equal(handbook.includes('v1.2'), false)
  assert.equal(handbook.includes('skill/project-task-board'), false)
  assert.ok(handbook.includes('v1.3'))
  assert.ok(handbook.includes('整篇重写'))
  assert.ok(handbook.includes('不逐任务追加'))
  assert.ok(handbook.includes('验收节奏'))
  for (const line of handbook.split(/\r?\n/).filter((entry) => entry.includes('--append'))) {
    assert.match(line, /仅兼容|不用于正式文档|不加 `--append`|禁用 `--append`|禁用 --append/, `--append is only a compat / anti-advice mention: ${line}`)
  }
})

test('schema help marks --append as compatibility-only and no longer advertises version prompt', () => {
  const schema = read('lib/cli/schema.mjs')
  assert.equal(schema.includes("action('prompt'"), false, 'removed version prompt action is not advertised')
  assert.equal(schema.includes('ptask version prompt'), false)
  const appendDoc = schema.split(/\r?\n/).find((line) => line.trim().startsWith('append:'))
  assert.ok(appendDoc, 'the shared append flag doc exists')
  assert.match(appendDoc, /仅兼容/)
  assert.match(appendDoc, /不用于正式文档/)
  assert.ok(schema.includes('version-notes-prompt.md v1.3'), 'version note/compile help points at prompt v1.3')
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
    const milestone = json(root, ['milestone', 'create', '--name', '文档链路', '--description', '统一文档规范', '--deliverable', '提示词与模板'])
    assert.equal(milestone.status, 0, milestone.stderr)
    const ms = milestone.data.milestone
    writeFileSync(path.join(root, 'draft.md'), '## 关键变更\n\n- 最终结果\n\n## 验证\n\n- 命令通过\n\n## 注意\n\n- 无\n', 'utf8')

    const note = json(root, ['version', 'note', 'v0.1.0', '--milestone', ms.code, '--title', '文档链路', '--file', 'draft.md'])
    assert.equal(note.status, 0, note.stderr)
    assert.match(note.data.message, /version-notes-prompt\.md v1\.3 整篇重写，不追加/)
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
    assert.match(compiled.data.message, /version-notes-prompt\.md v1\.3 整篇重写，不追加/)
    const compiledText = run(root, ['version', 'compile', 'v0.1.0'])
    assert.equal(compiledText.status, 0, compiledText.stderr)
    assert.match(compiledText.stdout, /整篇重写/)
    assert.match(compiledText.stdout, /不追加/)

    // version prompt is a removed command in the 0.5.0 CLI.
    const removed = run(root, ['version', 'prompt'])
    assert.equal(removed.status, 5)
    assert.match(removed.stderr, /已移除/)
    assert.match(removed.stderr, /DSH/)
    const help = run(root, ['version', '--help'])
    assert.equal(help.status, 0, help.stderr)
    assert.equal(/^\s*prompt\b/m.test(help.stdout), false, 'version help does not advertise the removed prompt action')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
