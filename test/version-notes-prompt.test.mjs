/**
 * Version-notes generation prompt is configurable via
 * `versioning.notesPrompt`: project-relative path validation, custom file
 * resolution, bundled fallback with warning, and `ptask version prompt`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'
import {
  DEFAULT_NOTES_PROMPT,
  normalizeVersioningConfig,
} from '../lib/versioning.js'
import {
  DEFAULT_NOTES_PROMPT_PATH,
  resetStoredVersionPrompt,
  resolveVersionNotesPrompt,
  saveStoredVersionPrompt,
} from '../lib/version-notes.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'notes-prompt-test' }

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: ENV,
    cwd: root,
  })
}

function runWithEnv(root, args, extraEnv) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...ENV, ...extraEnv },
    cwd: root,
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-notes-prompt-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('versioning.notesPrompt defaults to the project prompt path and rejects unsafe paths', () => {
  const defaults = normalizeVersioningConfig(null)
  assert.equal(DEFAULT_NOTES_PROMPT, 'docs/templates/version-notes-prompt.md')
  assert.equal(DEFAULT_NOTES_PROMPT_PATH, 'docs/templates/version-notes-prompt.md')
  assert.equal(defaults.notesPrompt, DEFAULT_NOTES_PROMPT)
  const custom = normalizeVersioningConfig({ notesPrompt: 'docs/prompts/my-notes.md' })
  assert.equal(custom.notesPrompt, 'docs/prompts/my-notes.md')
  const backslashes = normalizeVersioningConfig({ notesPrompt: 'docs\\prompts\\my-notes.md' })
  assert.equal(backslashes.notesPrompt, 'docs/prompts/my-notes.md')
  for (const bad of ['../outside.md', '/etc/passwd', 'C:\\prompts\\x.md', 'docs/../../x.md', 'docs//x.md']) {
    assert.throws(() => normalizeVersioningConfig({ notesPrompt: bad }), /notesPrompt/, `rejects ${bad}`)
  }
})

test('resolveVersionNotesPrompt returns custom project prompt, falls back to bundled prompt with warning, and resolves relative paths safely', async () => {
  await withRoot(async (root) => {
    // No project prompt file: bundled fallback with a warning; content is usable.
    const fallback = resolveVersionNotesPrompt(root, { versioning: normalizeVersioningConfig(null) })
    assert.equal(fallback.path, DEFAULT_NOTES_PROMPT)
    assert.equal(fallback.exists, false)
    assert.equal(fallback.source, 'bundled')
    assert.equal(fallback.fallback, true)
    assert.match(fallback.warning || '', /已回退为插件内置提示词/)
    assert.match(fallback.content, /版本说明生成提示词/)
    assert.equal(fallback.effectivePath, null)
    assert.equal(JSON.stringify(fallback).includes(root.replace(/\\/g, '\\\\')), false, 'no absolute host path returned')

    // Custom project prompt: read live with project-relative metadata.
    mkdirSync(path.join(root, 'docs', 'prompts'), { recursive: true })
    const customFile = path.join(root, 'docs', 'prompts', 'my-notes.md')
    writeFileSync(customFile, '# 自定义提示词\n\n先写一句结论，再列三条重点。\n', 'utf8')
    const cfg = { versioning: normalizeVersioningConfig({ notesPrompt: 'docs/prompts/my-notes.md' }) }
    const custom = resolveVersionNotesPrompt(root, cfg)
    assert.equal(custom.path, 'docs/prompts/my-notes.md')
    assert.equal(custom.custom, true)
    assert.equal(custom.exists, true)
    assert.equal(custom.source, 'custom')
    assert.equal(custom.fallback, false)
    assert.equal(custom.warning, null)
    assert.equal(custom.effectivePath, 'docs/prompts/my-notes.md')
    assert.match(custom.content, /先写一句结论/)
    assert.ok(custom.updatedAt, 'updatedAt reflects the file mtime')

    // Edit in place: the next resolve sees the new content without a restart.
    writeFileSync(customFile, '# 自定义提示词 v2\n\n只写最终结果。\n', 'utf8')
    const updated = resolveVersionNotesPrompt(root, cfg)
    assert.match(updated.content, /只写最终结果/)

    // Missing custom file: back to bundled with an explicit custom-path warning.
    const missing = resolveVersionNotesPrompt(root, { versioning: normalizeVersioningConfig({ notesPrompt: 'docs/prompts/missing.md' }) })
    assert.equal(missing.path, 'docs/prompts/missing.md')
    assert.equal(missing.exists, false)
    assert.equal(missing.source, 'bundled')
    assert.equal(missing.fallback, true)
    assert.match(missing.warning || '', /自定义提示词 docs\/prompts\/missing\.md/)
    assert.match(missing.content, /版本说明生成提示词/)

    // Default project prompt file present: source=default, no warning.
    mkdirSync(path.join(root, 'docs', 'templates'), { recursive: true })
    writeFileSync(path.join(root, 'docs', 'templates', 'version-notes-prompt.md'), '# 项目默认提示词\n\n模式 A / 模式 B。\n', 'utf8')
    const projectDefault = resolveVersionNotesPrompt(root, { versioning: normalizeVersioningConfig(null) })
    assert.equal(projectDefault.source, 'default')
    assert.equal(projectDefault.exists, true)
    assert.equal(projectDefault.fallback, false)
    assert.equal(projectDefault.warning, null)
    assert.match(projectDefault.content, /项目默认提示词/)
  })
})

test('ptask version prompt reports the effective prompt as text and JSON and follows config changes live', async () => {
  await withRoot(async (root) => {
    const bundled = json(root, ['version', 'prompt'])
    assert.equal(bundled.status, 0, bundled.stderr)
    assert.equal(bundled.data.action, 'version_prompt')
    assert.equal(bundled.data.source, 'bundled')
    assert.equal(bundled.data.fallback, true)
    assert.match(bundled.data.path, /docs\/templates\/version-notes-prompt\.md/)
    assert.match(bundled.data.sourceLabel, /插件内置提示词/)
    assert.match(bundled.data.content, /版本说明生成提示词/)
    assert.equal(JSON.stringify(bundled.data).includes(root.replace(/\\/g, '\\\\')), false, 'JSON output never leaks the host root')

    const textBundled = run(root, ['version', 'prompt'])
    assert.equal(textBundled.status, 0, textBundled.stderr)
    assert.match(textBundled.stdout, /版本说明生成提示词：docs\/templates\/version-notes-prompt\.md/)
    assert.match(textBundled.stdout, /生效来源：插件内置提示词（回退）/)
    assert.match(textBundled.stdout, /提示：/)
    assert.match(textBundled.stdout, /模式 A/)

    mkdirSync(path.join(root, 'docs', 'prompts'), { recursive: true })
    writeFileSync(path.join(root, 'docs', 'prompts', 'team.md'), '# 团队版本说明提示词\n\n一句话结论 + 三点变化。\n', 'utf8')
    mkdirSync(path.join(root, 'docs', 'ptask'), { recursive: true })
    writeFileSync(path.join(root, 'docs', 'ptask', 'config.json'), JSON.stringify({ versioning: { notesPrompt: 'docs/prompts/team.md' } }), 'utf8')
    const custom = json(root, ['version', 'prompt'])
    assert.equal(custom.status, 0, custom.stderr)
    assert.equal(custom.data.path, 'docs/prompts/team.md')
    assert.equal(custom.data.source, 'custom')
    assert.equal(custom.data.exists, true)
    assert.equal(custom.data.fallback, false)
    assert.equal(custom.data.warning, null)
    assert.equal(custom.data.sourceLabel, '项目自定义提示词')
    assert.match(custom.data.content, /一句话结论 \+ 三点变化/)
    const textCustom = run(root, ['version', 'prompt'])
    assert.match(textCustom.stdout, /生效来源：项目自定义提示词/)
    assert.match(textCustom.stdout, /团队版本说明提示词/)

    // Invalid path in config is rejected at parse time (hard error, no silent fallback).
    writeFileSync(path.join(root, 'docs', 'ptask', 'config.json'), JSON.stringify({ versioning: { notesPrompt: '../escape.md' } }), 'utf8')
    const invalid = json(root, ['version', 'prompt'])
    assert.equal(invalid.status, 6, 'invalid notesPrompt fails config parsing (PARSE_ERROR)')
    assert.match(invalid.stdout + invalid.stderr, /notesPrompt|PARSE_ERROR/)
  })
})

test('prompt saved in DSH plugin settings overrides defaults, is read by ptask version prompt, and reset restores the default', async () => {
  await withRoot(async (root) => {
    const store = path.join(root, '.prompt-store.json')
    const env = { PTASK_VERSION_PROMPT_PATH: store }
    const custom = '# 插件设置自定义提示词\n\n只写结论和三点重点。\n'
    const saved = saveStoredVersionPrompt(custom, env)
    assert.match(saved.updatedAt, /^\d{4}-/)
    const resolved = resolveVersionNotesPrompt(root, { versioning: normalizeVersioningConfig(null) }, { env })
    assert.equal(resolved.source, 'settings')
    assert.equal(resolved.custom, true)
    assert.equal(resolved.path, null, 'settings prompt is not a project file path')
    assert.equal(resolved.fallback, false)
    assert.equal(resolved.warning, null)
    assert.equal(resolved.content, custom.trim())
    assert.ok(resolved.updatedAt, 'settings prompt carries its saved timestamp')
    const defaultOnly = resolveVersionNotesPrompt(root, { versioning: normalizeVersioningConfig(null) }, { env, ignoreStored: true })
    assert.notEqual(defaultOnly.source, 'settings')
    assert.match(defaultOnly.content, /版本说明生成提示词/)

    const cli = runWithEnv(root, ['version', 'prompt', '--json'], env)
    assert.equal(cli.status, 0, cli.stderr)
    const payload = JSON.parse(cli.stdout)
    assert.equal(payload.source, 'settings')
    assert.equal(payload.sourceLabel, '插件设置自定义提示词')
    assert.equal(payload.content, custom.trim())
    assert.equal(payload.path, null)
    const text = runWithEnv(root, ['version', 'prompt'], env)
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /生效来源：插件设置自定义提示词/)
    assert.match(text.stdout, /只写结论和三点重点/)
    resetStoredVersionPrompt(env)
    const afterReset = resolveVersionNotesPrompt(root, { versioning: normalizeVersioningConfig(null) }, { env })
    assert.notEqual(afterReset.source, 'settings')
    assert.notEqual(afterReset.content, custom.trim())
    assert.match(afterReset.content, /版本说明生成提示词/)
    const afterCli = runWithEnv(root, ['version', 'prompt', '--json'], env)
    assert.equal(afterCli.status, 0, afterCli.stderr)
    const afterPayload = JSON.parse(afterCli.stdout)
    assert.notEqual(afterPayload.source, 'settings')
    assert.match(afterPayload.content, /版本说明生成提示词/)

    // Empty/oversized prompts are rejected before touching the stored file.
    assert.throws(() => saveStoredVersionPrompt('   ', env), /不能为空/)
    assert.throws(() => saveStoredVersionPrompt('x'.repeat(64 * 1024 + 1), env), /过长/)
  })
})
