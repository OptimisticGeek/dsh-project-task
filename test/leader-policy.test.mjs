import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { initOrg } from '../lib/org.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (relative) => readFileSync(path.join(ROOT, relative), 'utf8')
const CONFIG = normalizeConfig({ version: { auto: false, require: false } })

test('the task-mode policy module and its CLI adapter are removed', () => {
  assert.equal(existsSync(path.join(ROOT, 'lib', 'leader-policy.js')), false, 'lib/leader-policy.js is deleted')
  assert.equal(existsSync(path.join(ROOT, 'lib', 'cli', 'policy.mjs')), false, 'lib/cli/policy.mjs is deleted')
  for (const file of ['lib/http.js', 'client.js', 'index.js', 'lib/cli/catalog.mjs', 'lib/cli/main.mjs', 'lib/cli/new-help.mjs']) {
    const source = read(file)
    assert.equal(source.includes('leader-policy'), false, `${file} must not reference leader-policy`)
    assert.equal(source.includes('/settings/task-mode'), false, `${file} must not reference /settings/task-mode`)
  }
  const catalog = read('lib/cli/catalog.mjs')
  assert.equal(catalog.includes('LEGACY_COMMANDS'), false, 'no legacy compatibility table remains in the catalog')
  assert.equal(/name:\s*'policy'|policy:\s*\{/.test(catalog), false, 'the retired policy command has no catalog entry or hint')
})

test('the settings page no longer renders task-mode, permission or limits controls', () => {
  const client = read('client.js')
  for (const removed of ['settingsModeTitle', 'settingsModeSave', 'settingsPermissionsTitle', 'settingsPermissionsHint', 'settingsPermissionAsk', 'settingsLimitStopLabel', 'save-task-mode', 'data-permission', 'mode-profile', '任务模式', '权限配置']) {
    assert.equal(client.includes(removed), false, `client.js still contains ${removed}`)
  }
})

test('removing leader-policy leaves the user legacy policy file untouched', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-policy-legacy-'))
  const userFile = path.join(os.homedir(), '.config', 'ptask', 'leader-policy.json')
  mkdirSync(path.dirname(userFile), { recursive: true })
  const original = '{"schema":"ptask/leader-policy/v1","projects":{"demo":{"defaultProfile":"milestone-chooser"}}}\n'
  try {
    writeFileSync(userFile, original, 'utf8')
    await initOrg(root, CONFIG)
    await act(root, CONFIG, { action: 'create', title: '策略退场后的任务', by: 'tester' }, 'tester')
    assert.equal(existsSync(userFile), true, 'the legacy user policy file is not deleted')
    assert.equal(readFileSync(userFile, 'utf8'), original, 'the legacy user policy file is not rewritten')
  } finally {
    try { rmSync(userFile, { force: true }) } catch { /* isolated test home */ }
    await rm(root, { recursive: true, force: true })
  }
})
