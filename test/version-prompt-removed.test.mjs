/**
 * The version-notes generation prompt feature is removed end to end:
 * no bundled template, no project config field, no local store, no settings UI.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import '../test-support/home.mjs'
import { testEnv } from '../test-support/home.mjs'
import { normalizeVersioningConfig } from '../lib/versioning.js'
import { configIssues, normalizeConfig, RETIRED_CONFIG_KEYS } from '../lib/config.js'
import * as versionNotes from '../lib/version-notes.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (relative) => readFileSync(path.join(ROOT, relative), 'utf8')

test('prompt template, package entry and prompt helpers are removed', () => {
  assert.equal(existsSync(path.join(ROOT, 'docs', 'templates', 'version-notes-prompt.md')), false)
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.files.includes('docs/templates/version-notes-prompt.md'), false)
  for (const name of ['resolveVersionNotesPrompt', 'saveStoredVersionPrompt', 'resetStoredVersionPrompt', 'bundledVersionNotesPrompt', 'versionPromptStorePath']) {
    assert.equal(name in versionNotes, false, `version-notes.js no longer exports ${name}`)
  }
  assert.equal('DEFAULT_NOTES_PROMPT_PATH' in versionNotes, false)
})

test('versioning.notesPrompt is retired and never reaches the normalized config', () => {
  const versioning = normalizeVersioningConfig({ notesPrompt: 'docs/prompts/x.md' })
  assert.equal(Object.prototype.hasOwnProperty.call(versioning, 'notesPrompt'), false)
  const config = normalizeConfig({ versioning: { notesPrompt: '../escape.md' } })
  assert.equal(config.versioning.notesPrompt, undefined)
  const issues = configIssues({ versioning: { notesPrompt: 'docs/prompts/x.md' } })
  assert.deepEqual(issues.retired.map((entry) => entry.key), ['versioning.notesPrompt'])
  assert.equal(issues.retired[0].reason, RETIRED_CONFIG_KEYS['versioning.notesPrompt'])
  assert.equal(issues.retired[0].reason.includes('ptask-workflow'), true)
  assert.deepEqual(issues.unknown, [])
})

test('settings UI and progress page carry no version-notes prompt copy', () => {
  const client = read('client.js')
  for (const phrase of ['版本说明生成提示词', 'version-notes-prompt', '/settings/version-prompt', 'settingsPrompt', '保存提示词', 'save-version-prompt']) {
    assert.equal(client.includes(phrase), false, `client.js drops ${phrase}`)
  }
  const progress = read('templates/progress.js')
  for (const phrase of ['生成提示词', 'version-notes-prompt', 'notesPrompt', 'version prompt']) {
    assert.equal(progress.includes(phrase), false, `progress.js drops ${phrase}`)
  }
})

test('CLI version prompt is reported as removed and points at the skill doc-writing reference', () => {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'ptask.mjs'), 'version', 'prompt'], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'prompt-removed-test' }),
  })
  assert.equal(result.status, 5, result.stderr || result.stdout)
  const output = result.stdout + result.stderr
  assert.match(output, /已移除/)
  assert.match(output, /ptask-workflow/)
  assert.equal(output.includes('DSH 插件设置'), false, 'removed prompt no longer points at a settings UI')
})
