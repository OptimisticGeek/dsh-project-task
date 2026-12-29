/**
 * DSH plugin settings API for the version-notes prompt: view, save, restore
 * default; storage in the machine-local plugin store; saved content is
 * immediately effective (backend resolver / CLI), while the progress page
 * never receives prompt content.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { act } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { databaseInfo } from '../lib/database.js'
import { API_CHANNEL, registerConnectionRoutes } from '../lib/http.js'
import { resolveVersionNotesPrompt } from '../lib/version-notes.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const CONFIG = normalizeConfig({ version: { auto: false, require: false }, history: { enabled: true } })

function mount(configOf) {
  const routes = new Map()
  const ctx = {
    get: () => undefined,
    connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => {} } } },
  }
  registerConnectionRoutes(ctx, configOf, '/dsh-project-task')
  const route = (suffix) => routes.get(`${API_CHANNEL}/dsh-project-task${suffix.split('?')[0]}`)
  const request = (suffix, init) => route(suffix).fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task${suffix}`, init))
  return { routes, route, request }
}

test('plugin settings version-prompt API views, saves and restores defaults; saved content takes effect in CLI', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-prompt-settings-'))
  const store = path.join(root, '.prompt-store.json')
  const previous = process.env.PTASK_VERSION_PROMPT_PATH
  process.env.PTASK_VERSION_PROMPT_PATH = store
  try {
    await act(root, CONFIG, { action: 'create', title: '提示词设置项目', priority: 'P1', by: 'tester' }, 'tester')
    const id = databaseInfo(root).projectId
    const { routes, request } = mount(() => CONFIG)
    assert.ok(routes.has(`${API_CHANNEL}/dsh-project-task/settings/version-prompt`))

    const getPrompt = async () => (await request(`/settings/version-prompt?projectId=${id}`, { method: 'GET' })).json()
    const postPrompt = async (body) =>
      (await request('/settings/version-prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()

    let view = await getPrompt()
    assert.equal(view.ok, true)
    assert.equal(view.projectId, id)
    assert.equal(view.custom, false, 'no custom prompt initially')
    assert.equal(view.source === 'settings', false)
    assert.equal(view.prompt, view.defaultPrompt, 'the default prompt is shown initially')
    assert.match(view.prompt, /版本说明生成提示词/, 'the bundled/project default prompt is retained')
    assert.equal(view.storage, '~/.config/ptask/version-notes-prompt.json')
    assert.equal(existsSync(store), false, 'viewing does not create the store')

    const custom = '# 团队自定义提示词\n\n只写结论和三点重点，保存后立即生效。\n'
    const saved = await postPrompt({ projectId: id, prompt: custom })
    assert.equal(saved.ok, true)
    assert.equal(saved.saved, true)
    assert.equal(saved.reset, false)
    assert.equal(saved.custom, true)
    assert.equal(saved.source, 'settings')
    assert.equal(saved.sourceLabel, '插件设置自定义提示词')
    assert.equal(saved.prompt, custom.trim())
    assert.notEqual(saved.defaultPrompt, saved.prompt, 'default prompt stays available for restore')
    assert.match(saved.defaultPrompt, /版本说明生成提示词/)
    assert.equal(existsSync(store), true)
    const stored = JSON.parse(readFileSync(store, 'utf8'))
    assert.equal(stored.version, 1)
    assert.equal(stored.prompt, custom.trim())
    assert.ok(stored.updatedAt)

    const afterSave = await getPrompt()
    assert.equal(afterSave.custom, true)
    assert.equal(afterSave.prompt, custom.trim())
    // The prompt feature reads the saved content immediately.
    const resolved = resolveVersionNotesPrompt(root, CONFIG)
    assert.equal(resolved.source, 'settings')
    assert.equal(resolved.content, custom.trim())
    const cli = spawnSync(process.execPath, [BIN, '--root', root, 'version', 'prompt', '--json'], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...testEnv(), PTASK_VERSION_PROMPT_PATH: store },
    })
    assert.equal(cli.status, 0, cli.stderr || cli.stdout)
    const cliPayload = JSON.parse(cli.stdout)
    assert.equal(cliPayload.source, 'settings')
    assert.equal(cliPayload.content, custom.trim())
    assert.equal(cliPayload.sourceLabel, '插件设置自定义提示词')

    // Empty / invalid bodies are rejected and leave the saved prompt untouched.
    const empty = await postPrompt({ projectId: id, prompt: '   ' })
    assert.equal(empty.ok, false)
    assert.match(empty.message, /提示词不能为空/)
    assert.equal(resolveVersionNotesPrompt(root, CONFIG).content, custom.trim())
    const tooLong = await postPrompt({ projectId: id, prompt: 'x'.repeat(64 * 1024 + 1) })
    assert.equal(tooLong.ok, false)
    assert.match(tooLong.message, /过长/)

    // Restore default clears the custom prompt, saves the reset state, and the
    // backend/CLI immediately use the default prompt again.
    const reset = await postPrompt({ projectId: id, reset: true })
    assert.equal(reset.ok, true)
    assert.equal(reset.saved, true)
    assert.equal(reset.reset, true)
    assert.equal(reset.custom, false)
    assert.equal(reset.prompt, reset.defaultPrompt)
    assert.match(reset.prompt, /版本说明生成提示词/)
    const resetStored = JSON.parse(readFileSync(store, 'utf8'))
    assert.equal(resetStored.prompt, null, 'restore default is persisted explicitly')
    assert.ok(resetStored.updatedAt)
    const afterReset = resolveVersionNotesPrompt(root, CONFIG)
    assert.notEqual(afterReset.source, 'settings')
    assert.equal(afterReset.content, reset.prompt)
    const cliReset = spawnSync(process.execPath, [BIN, '--root', root, 'version', 'prompt', '--json'], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...testEnv(), PTASK_VERSION_PROMPT_PATH: store },
    })
    assert.equal(cliReset.status, 0, cliReset.stderr || cliReset.stdout)
    const cliResetPayload = JSON.parse(cliReset.stdout)
    assert.notEqual(cliResetPayload.source, 'settings')
    assert.equal(cliResetPayload.content, reset.defaultPrompt)

    // A corrupted store falls back to the default instead of breaking the API.
    const { writeFileSync } = await import('node:fs')
    writeFileSync(store, '{not-json', 'utf8')
    const fallbackView = await getPrompt()
    assert.equal(fallbackView.ok, true)
    assert.equal(fallbackView.custom, false)
    assert.match(fallbackView.prompt, /版本说明生成提示词/)
  } finally {
    if (previous === undefined) delete process.env.PTASK_VERSION_PROMPT_PATH
    else process.env.PTASK_VERSION_PROMPT_PATH = previous
    await rm(root, { recursive: true, force: true })
  }
})
