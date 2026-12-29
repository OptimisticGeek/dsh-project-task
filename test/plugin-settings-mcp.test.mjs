/**
 * Plugin settings API for the MCP service: the settings page reads and writes
 * `mcp.json` only; runtime status comes from `mcp-state.json`; tokens are never
 * echoed. Applying/validating the file is covered by the host/runtime tests.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { API_CHANNEL, registerConnectionRoutes } from '../lib/http.js'
import { normalizeConfig } from '../lib/config.js'
import { DEFAULT_MCP_CONFIG } from '../lib/mcp/config.mjs'

function mount() {
  const routes = new Map()
  const ctx = {
    get: () => undefined,
    connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => {} } } },
  }
  registerConnectionRoutes(ctx, () => normalizeConfig({}), '/dsh-project-task')
  const route = (suffix) => routes.get(`${API_CHANNEL}/dsh-project-task${suffix.split('?')[0]}`)
  const request = (suffix, init) => route(suffix).fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task${suffix}`, init))
  return { routes, route, request }
}

test('MCP settings API reads defaults, writes only the user-editable fields, masks the token, and reports runtime status', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-settings-'))
  const configFile = path.join(dir, 'mcp.json')
  const stateFile = path.join(dir, 'mcp-state.json')
  const previous = process.env.PTASK_MCP_CONFIG
  process.env.PTASK_MCP_CONFIG = configFile
  try {
    const { routes, route, request } = mount()
    assert.ok(routes.has(`${API_CHANNEL}/dsh-project-task/settings/mcp`))
    assert.deepEqual(route('/settings/mcp').methods, ['GET', 'POST'])
    const get = async () => (await request('/settings/mcp', { method: 'GET' })).json()
    const post = async (body) => (await request('/settings/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })).json()

    let view = await get()
    assert.equal(view.ok, true)
    assert.equal(view.storage.endsWith('mcp.json'), true)
    assert.equal(view.stateStorage.endsWith('mcp-state.json'), true)
    assert.equal(view.config.enabled, true)
    assert.equal(view.config.dshTransport, 'stdio')
    assert.equal(view.config.http.host, DEFAULT_MCP_CONFIG.http.host)
    assert.equal(view.config.http.port, DEFAULT_MCP_CONFIG.http.port)
    assert.equal(view.config.http.path, DEFAULT_MCP_CONFIG.http.path)
    assert.equal(view.config.http.allowRemote, false)
    assert.equal(view.config.http.tokenSet, false)
    assert.equal('token' in view.config.http, false, 'the token is never returned to the page')
    assert.equal(view.runtime.state, 'not-running')
    assert.equal(view.runtime.running, false)
    assert.equal(view.runtime.pid, null)
    assert.equal(view.mcpManagerAvailable, false, 'a host without mcpManager reports the degradation hint')
    assert.equal(existsSync(configFile), false, 'viewing does not create mcp.json')

    // Unknown keys survive editing; the token is stored but never echoed.
    writeFileSync(configFile, JSON.stringify({ customTopLevel: { keep: true }, http: { keepMe: 'yes' }, enabled: true }, null, 2))
    const token = 'settings-secret-token'
    let saved = await post({
      enabled: true,
      dshTransport: 'http',
      http: { host: ' 127.0.0.1 ', port: '41888', path: ' /custom ', allowRemote: false, token },
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.saved, true)
    assert.equal(saved.config.dshTransport, 'http')
    assert.equal(saved.config.http.port, 41888)
    assert.equal(saved.config.http.path, '/custom')
    assert.equal(saved.config.http.tokenSet, true)
    assert.equal(JSON.stringify(saved).includes(token), false, 'the response never contains the token')
    let stored = JSON.parse(readFileSync(configFile, 'utf8'))
    assert.deepEqual(stored.customTopLevel, { keep: true })
    assert.equal(stored.http.keepMe, 'yes')
    assert.equal(stored.http.token, token)
    assert.equal(stored.http.port, 41888)
    assert.equal(stored.http.path, '/custom')
    assert.equal(stored.dshTransport, 'http')

    // Leaving the token blank keeps the stored token.
    saved = await post({ enabled: false, dshTransport: 'stdio', http: { host: '127.0.0.1', port: '41888', path: '/mcp', allowRemote: false } })
    assert.equal(saved.config.http.tokenSet, true)
    stored = JSON.parse(readFileSync(configFile, 'utf8'))
    assert.equal(stored.http.token, token)
    assert.equal(stored.enabled, false)
    assert.equal(stored.dshTransport, 'stdio')

    // Clearing the token is explicit.
    saved = await post({ enabled: true, http: { clearToken: true } })
    assert.equal(saved.config.http.tokenSet, false)
    stored = JSON.parse(readFileSync(configFile, 'utf8'))
    assert.equal(stored.http.token, '')
    assert.equal(JSON.stringify(saved).includes(token), false, 'cleared token is not echoed either')

    // A corrupt file cannot be read, but saving rebuilds it from the form.
    writeFileSync(configFile, '{not-json')
    view = await get()
    assert.equal(view.ok, true)
    assert.match(view.configError, /mcp\.json/)
    assert.equal(view.config.http.tokenSet, false)
    saved = await post({ enabled: true, dshTransport: 'stdio', http: { host: '127.0.0.1', port: 41740, path: '/mcp', allowRemote: false } })
    assert.equal(saved.ok, true)
    assert.equal(saved.configError, null)
    assert.equal(JSON.parse(readFileSync(configFile, 'utf8')).http.port, 41740)

    // Runtime status is read from mcp-state.json, not from the config file.
    writeFileSync(stateFile, JSON.stringify({ pid: process.pid, state: 'ready', host: '127.0.0.1', port: 41999, path: '/mcp', url: 'http://127.0.0.1:41999/mcp', updatedAt: '2026-12-29T16:00:00.000Z' }))
    view = await get()
    assert.equal(view.runtime.state, 'ready')
    assert.equal(view.runtime.running, true)
    assert.equal(view.runtime.pid, process.pid)
    assert.equal(view.runtime.url, 'http://127.0.0.1:41999/mcp')
    assert.equal(view.runtime.updatedAt, '2026-12-29T16:00:00.000Z')

    writeFileSync(stateFile, JSON.stringify({ pid: 0, state: 'ready', host: '127.0.0.1', port: 41999, path: '/mcp', url: 'http://127.0.0.1:41999/mcp' }))
    view = await get()
    assert.equal(view.runtime.state, 'stale')
    assert.equal(view.runtime.running, false)
    assert.equal(view.runtime.pidAlive, false)

    writeFileSync(stateFile, JSON.stringify({ pid: 0, state: 'error', error: 'MCP HTTP 配置 port 必须是 1024–65535 的整数', updatedAt: '2026-12-29T16:01:00.000Z' }))
    view = await get()
    assert.equal(view.runtime.state, 'error')
    assert.equal(view.runtime.running, false)
    assert.match(view.runtime.applyError, /port 必须是 1024–65535/)
  } finally {
    if (previous === undefined) delete process.env.PTASK_MCP_CONFIG
    else process.env.PTASK_MCP_CONFIG = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
