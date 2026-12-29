import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { API_CHANNEL, registerConnectionRoutes } from '../lib/http.js'
import { normalizeConfig } from '../lib/config.js'
import { normalizeMcpConfig } from '../lib/mcp/config.mjs'
import {
  DSH_MCP_ROW_ID,
  DSH_MCP_ROW_MODULE,
  buildMcpServer,
  copyMcpSnippet,
  formatMcpSnippet,
  normalizeSyncSettings,
  prepareExternalSync,
  readDshSyncInfo,
  readMcpSyncView,
  syncMcpExternalSettings,
  syncMcpToDsh,
} from '../lib/mcp/sync.mjs'

function workspace() {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-sync-'))
  const home = path.join(base, 'home')
  mkdirSync(home, { recursive: true })
  const mcpFile = path.join(base, 'mcp.json')
  const env = { HOME: home, USERPROFILE: home, PTASK_MCP_CONFIG: mcpFile, PATH: process.env.PATH || '' }
  const writeConfig = (config) => writeFileSync(mcpFile, `${JSON.stringify(config, null, 2)}\n`)
  return { base, home, mcpFile, env, writeConfig, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

function config(overrides = {}) {
  return normalizeMcpConfig({
    enabled: true,
    dshTransport: 'stdio',
    http: { host: '127.0.0.1', port: 41740, path: '/mcp', token: 'secret-token' },
    ...overrides,
  })
}

function write(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

function targetFiles(home) {
  return {
    codex: path.join(home, '.codex', 'config.toml'),
    'claude-code': path.join(home, '.claude.json'),
    cursor: path.join(home, '.cursor', 'mcp.json'),
    'kimi-code': path.join(home, '.kimi-code', 'mcp.json'),
    zcode: path.join(home, '.zcode', 'cli', 'config.json'),
    antigravity: path.join(home, '.gemini', 'config', 'mcp_config.json'),
    workbuddy: path.join(home, '.workbuddy', 'mcp.json'),
  }
}

test('MCP server descriptions and copy snippets use the right fields for stdio and HTTP', () => {
  const mcp = config()
  const stdio = buildMcpServer(mcp, { transport: 'stdio', execPath: 'node', binPath: '/plugin/bin/ptask.mjs', env: {} })
  assert.equal(stdio.command, 'node')
  assert.deepEqual(stdio.args, ['/plugin/bin/ptask.mjs', 'mcp', 'serve'])
  assert.equal(stdio.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(stdio.env.PTASK_DAEMON, '0')
  assert.equal(stdio.env.PTASK_DETAIL_AUTOSTART, '0')

  const http = buildMcpServer(mcp, { transport: 'http' })
  assert.equal(http.url, 'http://127.0.0.1:41740/mcp')
  assert.equal(http.headers.Authorization, 'Bearer secret-token')

  const generic = formatMcpSnippet('generic-json', stdio)
  assert.equal(generic.language, 'json')
  assert.equal(JSON.parse(generic.snippet).mcpServers.ptask.type, 'stdio')

  const codex = formatMcpSnippet('codex', http)
  assert.equal(codex.language, 'toml')
  assert.match(codex.snippet, /\[mcp_servers\.ptask\]/)
  assert.match(codex.snippet, /http_headers = \{ Authorization = "Bearer secret-token" \}/)
  assert.equal(codex.containsSecret, true)

  const dsh = formatMcpSnippet('dsh-patch', http)
  assert.equal(dsh.language, 'yaml')
  assert.match(dsh.snippet, /name: "@deepseek-ai\/dsh-mcp-manager\/server"/)
  assert.match(dsh.snippet, /transport: streamable-http/)
  assert.match(dsh.snippet, /url: "http:\/\/127\.0\.0\.1:41740\/mcp"/)

  const claudeHttp = JSON.parse(formatMcpSnippet('claude-code', http).snippet).mcpServers.ptask
  assert.deepEqual(claudeHttp, {
    type: 'http',
    url: 'http://127.0.0.1:41740/mcp',
    headers: { Authorization: 'Bearer secret-token' },
  })
  const cursorHttp = JSON.parse(formatMcpSnippet('cursor', http).snippet).mcpServers.ptask
  assert.equal(cursorHttp.type, undefined)
  assert.equal(cursorHttp.url, 'http://127.0.0.1:41740/mcp')
  const cursorStdio = JSON.parse(formatMcpSnippet('cursor', stdio).snippet).mcpServers.ptask
  assert.equal(cursorStdio.type, 'stdio')

  const kim = JSON.parse(formatMcpSnippet('kimi-code', stdio).snippet).mcpServers.ptask
  assert.equal(kim.transport, undefined)
  assert.equal(kim.command, 'node')
  const zcode = JSON.parse(formatMcpSnippet('zcode', http).snippet)
  assert.equal(zcode.mcp.servers.ptask.type, 'http')
  assert.equal(zcode.mcp.servers.ptask.url, 'http://127.0.0.1:41740/mcp')
  const antigravity = JSON.parse(formatMcpSnippet('antigravity', http).snippet).mcpServers.ptask
  assert.equal(antigravity.serverUrl, 'http://127.0.0.1:41740/mcp')
  const workbuddy = JSON.parse(formatMcpSnippet('workbuddy', stdio).snippet).mcpServers.ptask
  assert.equal(workbuddy.type, 'stdio')
})

test('copy and view read the persisted sync transport and per-agent files without exposing the token', async () => {
  const scope = workspace()
  try {
    scope.writeConfig({
      ...config(),
      sync: {
        transport: 'http',
        targets: {
          codex: { enabled: true, file: '~/custom/codex.toml' },
          cursor: { enabled: false, file: '~/custom/cursor.json' },
        },
      },
    })
    const copy = copyMcpSnippet({ format: 'claude-code' }, { home: scope.home, env: scope.env })
    const parsed = JSON.parse(copy.snippet)
    assert.equal(parsed.mcpServers.ptask.type, 'http')
    assert.equal(parsed.mcpServers.ptask.headers.Authorization, 'Bearer secret-token', 'an explicit copy contains the token')
    assert.equal(copy.containsSecret, true)

    const view = await readMcpSyncView(undefined, { home: scope.home, env: scope.env })
    assert.equal(view.config.transport, 'http')
    assert.equal(view.config.targets.find((entry) => entry.id === 'codex').file, '~/custom/codex.toml')
    assert.equal(view.config.targets.find((entry) => entry.id === 'cursor').file, '~/custom/cursor.json')
    assert.equal(JSON.stringify(view).includes('secret-token'), false, 'the settings view never echoes the token')
    assert.ok(Array.isArray(view.copyFormats) && view.copyFormats.length >= 7)
  } finally {
    scope.cleanup()
  }
})

test('external sync merges every target, preserves existing entries and writes both transports', () => {
  const scope = workspace()
  try {
    const files = targetFiles(scope.home)
    scope.writeConfig(config())
    write(files.codex, '# keep this comment\n[mcp_servers.other]\ncommand = "other"\n\n[other]\nfoo = "bar"\n')
    write(files['claude-code'], JSON.stringify({ theme: 'dark', mcpServers: { existing: { type: 'stdio', command: 'x' } } }, null, 2))
    write(files.cursor, JSON.stringify({ mcpServers: { existing: { command: 'x', args: [] } } }, null, 2))
    write(files['kimi-code'], JSON.stringify({ mcpServers: { existing: { command: 'x' } } }, null, 2))
    write(files.zcode, JSON.stringify({ plugins: { keep: true }, mcp: { servers: { existing: { command: 'x' } } } }, null, 2))
    write(files.antigravity, '')
    write(files.workbuddy, JSON.stringify({ mcpServers: { existing: { command: 'x' } } }, null, 2))
    const targets = Object.fromEntries(Object.entries(files).map(([id, file]) => [id, { enabled: true, file }]))

    const httpResult = syncMcpExternalSettings({ transport: 'http', targets }, { home: scope.home, env: scope.env })
    assert.equal(httpResult.results.length, 7)
    assert.ok(httpResult.results.every((result) => result.action === 'merged'))
    const codex = readFileSync(files.codex, 'utf8')
    assert.match(codex, /# keep this comment/)
    assert.match(codex, /\[mcp_servers\.other\]/)
    assert.match(codex, /\[other\]/)
    assert.match(codex, /\[mcp_servers\.ptask\]/)
    assert.match(codex, /http_headers = \{ Authorization = "Bearer secret-token" \}/)
    const claude = JSON.parse(readFileSync(files['claude-code'], 'utf8'))
    assert.equal(claude.theme, 'dark')
    assert.equal(claude.mcpServers.existing.command, 'x')
    assert.equal(claude.mcpServers.ptask.type, 'http')
    assert.equal(claude.mcpServers.ptask.headers.Authorization, 'Bearer secret-token')
    const cursor = JSON.parse(readFileSync(files.cursor, 'utf8'))
    assert.equal(cursor.mcpServers.existing.command, 'x')
    assert.equal(cursor.mcpServers.ptask.type, undefined)
    assert.equal(cursor.mcpServers.ptask.url, 'http://127.0.0.1:41740/mcp')
    const kimi = JSON.parse(readFileSync(files['kimi-code'], 'utf8'))
    assert.equal(kimi.mcpServers.ptask.url, 'http://127.0.0.1:41740/mcp')
    const zcode = JSON.parse(readFileSync(files.zcode, 'utf8'))
    assert.equal(zcode.plugins.keep, true)
    assert.equal(zcode.mcp.servers.existing.command, 'x')
    assert.equal(zcode.mcp.servers.ptask.type, 'http')
    const antigravity = JSON.parse(readFileSync(files.antigravity, 'utf8'))
    assert.equal(antigravity.mcpServers.ptask.serverUrl, 'http://127.0.0.1:41740/mcp')
    const workbuddy = JSON.parse(readFileSync(files.workbuddy, 'utf8'))
    assert.equal(workbuddy.mcpServers.existing.command, 'x')
    assert.equal(workbuddy.mcpServers.ptask.type, 'http')

    // A later stdio sync updates our entry while keeping the other entries.
    const stdioResult = syncMcpExternalSettings({ transport: 'stdio', targets }, { home: scope.home, env: scope.env })
    assert.equal(stdioResult.transport, 'stdio')
    const codexStdio = readFileSync(files.codex, 'utf8')
    assert.match(codexStdio, /\[mcp_servers\.other\]/)
    assert.match(codexStdio, /command = /)
    assert.match(codexStdio, /ELECTRON_RUN_AS_NODE = "1"/)
    assert.match(codexStdio, /PTASK_DAEMON = "0"/)
    assert.match(codexStdio, /PTASK_DETAIL_AUTOSTART = "0"/)
    const claudeStdio = JSON.parse(readFileSync(files['claude-code'], 'utf8'))
    assert.equal(claudeStdio.mcpServers.ptask.type, 'stdio')
    assert.equal(claudeStdio.mcpServers.ptask.command, process.execPath)
    const stored = JSON.parse(readFileSync(scope.mcpFile, 'utf8'))
    assert.equal(stored.sync.transport, 'stdio')
    assert.equal(stored.http.token, 'secret-token', 'sync settings never drop the stored token')
    assert.equal(stored.sync.targets.codex.file, files.codex)
  } finally {
    scope.cleanup()
  }
})

test('missing target files are created, while malformed targets fail before any file changes', () => {
  const scope = workspace()
  try {
    const files = targetFiles(scope.home)
    scope.writeConfig(config())
    const cursor = { enabled: true, file: files.cursor }
    const created = syncMcpExternalSettings({ transport: 'http', targets: { cursor } }, { home: scope.home, env: scope.env })
    assert.equal(created.results[0].action, 'created')
    assert.equal(JSON.parse(readFileSync(files.cursor, 'utf8')).mcpServers.ptask.url, 'http://127.0.0.1:41740/mcp')

    write(files.cursor, JSON.stringify({ mcpServers: { keep: { command: 'keep' } } }))
    write(files['claude-code'], '{broken')
    const beforeCursor = readFileSync(files.cursor, 'utf8')
    const beforeConfig = readFileSync(scope.mcpFile, 'utf8')
    assert.throws(
      () => syncMcpExternalSettings({
        transport: 'http',
        targets: {
          cursor: { enabled: true, file: files.cursor },
          'claude-code': { enabled: true, file: files['claude-code'] },
        },
      }, { home: scope.home, env: scope.env }),
      /Claude Code 配置 .*校验失败：不是合法 JSON.*原文件未修改/,
    )
    assert.equal(readFileSync(files.cursor, 'utf8'), beforeCursor, 'a validation error in one target leaves all targets untouched')
    assert.equal(readFileSync(scope.mcpFile, 'utf8'), beforeConfig, 'the sync settings are not saved when validation fails')

    write(files.codex, '[mcp_servers.ptask\ncommand = "broken"\n')
    const beforeCodex = readFileSync(files.codex, 'utf8')
    assert.throws(
      () => syncMcpExternalSettings({ transport: 'stdio', targets: { codex: { enabled: true, file: files.codex } } }, { home: scope.home, env: scope.env }),
      /Codex 配置 [\s\S]*校验失败：不是合法 TOML[\s\S]*原文件未修改/,
    )
    assert.equal(readFileSync(files.codex, 'utf8'), beforeCodex)
  } finally {
    scope.cleanup()
  }
})

test('agent paths are configurable per target and duplicate paths are rejected', () => {
  const scope = workspace()
  try {
    const files = targetFiles(scope.home)
    const settings = normalizeSyncSettings({
      transport: 'http',
      targets: {
        codex: { enabled: true, file: '~/custom/codex.toml' },
        cursor: { enabled: true, file: files.cursor },
      },
    }, { config: config(), home: scope.home, env: scope.env })
    assert.equal(settings.targets.codex.file, '~/custom/codex.toml')
    assert.equal(settings.targets.cursor.file, files.cursor)
    assert.throws(
      () => prepareExternalSync({
        config: config(),
        transport: 'http',
        settings: normalizeSyncSettings({
          transport: 'http',
          targets: {
            'claude-code': { enabled: true, file: files.cursor },
            cursor: { enabled: true, file: files.cursor },
          },
        }, { config: config(), home: scope.home, env: scope.env }),
        home: scope.home,
        env: scope.env,
      }),
      /多个 agent 指向同一配置文件/,
    )
    assert.equal(existsSync(files.cursor), false)
  } finally {
    scope.cleanup()
  }
})

test('DSH sync inserts, updates, detects plugin auto-registration and refuses unsafe writes', async () => {
  const scope = workspace()
  try {
    const baseConfig = config()
    const inserted = []
    const updated = []
    const rows = []
    const configEditor = {
      configuration: () => rows,
      insert: async (row) => inserted.push(row),
      editRow: async (entry, change) => updated.push(change({}, {})),
    }
    const insertCtx = {
      get: (name) => name === 'mcpManager' ? { list: async () => [] } : name === 'configEditor' ? configEditor : undefined,
    }
    const insertedResult = await syncMcpToDsh({ config: baseConfig, transport: 'http', ctx: insertCtx, home: scope.home, env: scope.env })
    assert.equal(insertedResult.action, 'inserted')
    assert.equal(inserted.length, 1)
    assert.equal(insertedResult.rowId, DSH_MCP_ROW_ID)
    assert.deepEqual(inserted[0], {
      id: DSH_MCP_ROW_ID,
      name: DSH_MCP_ROW_MODULE,
      config: {
        serverName: 'ptask',
        transport: 'streamable-http',
        url: 'http://127.0.0.1:41740/mcp',
        headers: { Authorization: 'Bearer secret-token' },
      },
    })

    rows.push({ entry: { options: { id: DSH_MCP_ROW_ID, name: DSH_MCP_ROW_MODULE } }, inserted: true })
    const editCtx = {
      get: (name) => name === 'mcpManager' ? { list: async () => [] } : name === 'configEditor' ? configEditor : undefined,
    }
    const updatedResult = await syncMcpToDsh({ config: baseConfig, transport: 'stdio', ctx: editCtx, home: scope.home, env: scope.env })
    assert.equal(updatedResult.action, 'updated')
    assert.equal(updated.length, 1)
    assert.equal(updated[0].transport, 'stdio')
    assert.equal(updated[0].command, process.execPath)
    assert.deepEqual(updated[0].args.slice(1), ['mcp', 'serve'])
    assert.equal(updated[0].env.PTASK_DETAIL_AUTOSTART, '0')

    const already = await syncMcpToDsh({
      config: baseConfig,
      transport: 'http',
      ctx: { get: (name) => name === 'mcpManager' ? { list: async () => [{ name: 'ptask', configured: false }] } : undefined },
      home: scope.home,
      env: scope.env,
    })
    assert.equal(already.action, 'already-registered')
    assert.equal(already.source, 'plugin-registration')

    await assert.rejects(
      () => syncMcpToDsh({
        config: baseConfig,
        transport: 'http',
        ctx: { get: (name) => name === 'mcpManager' ? { list: async () => [] } : undefined },
        home: scope.home,
        env: scope.env,
      }),
      /configEditor/,
    )
    await assert.rejects(
      () => syncMcpToDsh({ config: { ...baseConfig, enabled: false }, transport: 'http', ctx: insertCtx, home: scope.home, env: scope.env }),
      /MCP 服务已禁用/,
    )

    rows.length = 0
    rows.push({ entry: { options: { id: 'other-row', name: 'other-plugin' } }, inserted: true })
    await assert.rejects(
      () => syncMcpToDsh({
        config: baseConfig,
        transport: 'http',
        ctx: { get: (name) => name === 'mcpManager' ? { list: async () => [{ name: 'ptask', configured: true }] } : name === 'configEditor' ? configEditor : undefined },
        home: scope.home,
        env: scope.env,
      }),
      /同名 MCP 服务器/,
    )

    const info = await readDshSyncInfo({
      get: (name) => name === 'mcpManager' ? { list: async () => [{ name: 'ptask', configured: false }] } : name === 'configEditor' ? configEditor : undefined,
    }, { home: scope.home, env: { ...scope.env, DSH_PROFILE: 'desktop', DSH_PROFILE_DIR: path.join(scope.home, '.dsh', 'profiles', 'desktop') } })
    assert.equal(info.autoRegistered, true)
    assert.equal(info.available, true)
    assert.equal(info.patchFile, '~/.dsh/profiles/desktop/cordis.patch.yml')
  } finally {
    scope.cleanup()
  }
})

test('MCP sync API exposes view, copy, external merge and DSH sync actions', async () => {
  const scope = workspace()
  const previous = process.env.PTASK_MCP_CONFIG
  process.env.PTASK_MCP_CONFIG = scope.mcpFile
  try {
    scope.writeConfig(config())
    const target = path.join(scope.home, 'custom-cursor.json')
    write(target, JSON.stringify({ mcpServers: { keep: { command: 'keep' } } }))
    const routes = new Map()
    const inserted = []
    const ctx = {
      get: (name) => name === 'mcpManager' ? { list: async () => [] } : name === 'configEditor' ? { configuration: () => [], insert: async (row) => inserted.push(row), editRow: async () => {} } : undefined,
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => {} } } },
    }
    registerConnectionRoutes(ctx, () => normalizeConfig({}), '/dsh-project-task')
    const route = (suffix) => routes.get(`${API_CHANNEL}/dsh-project-task${suffix}`)
    const request = (suffix, init) => route(suffix).fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task${suffix}`, init))
    const post = (body) => request('/settings/mcp-sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((response) => response.json())

    const view = await request('/settings/mcp-sync').then((response) => response.json())
    assert.equal(view.ok, true)
    assert.equal(view.config.transport, 'stdio')
    assert.equal(view.config.targets.length, 7)
    assert.equal(JSON.stringify(view).includes('secret-token'), false)

    const copy = await post({ action: 'copy', format: 'codex', transport: 'http' })
    assert.equal(copy.ok, true)
    assert.equal(copy.format, 'codex')
    assert.match(copy.snippet, /\[mcp_servers\.ptask\]/)
    assert.match(copy.snippet, /http_headers/)

    const synced = await post({
      action: 'sync',
      transport: 'http',
      targets: { cursor: { enabled: true, file: target } },
    })
    assert.equal(synced.ok, true)
    assert.equal(synced.results.length, 1)
    const merged = JSON.parse(readFileSync(target, 'utf8'))
    assert.equal(merged.mcpServers.keep.command, 'keep')
    assert.equal(merged.mcpServers.ptask.url, 'http://127.0.0.1:41740/mcp')
    assert.equal(synced.view.config.transport, 'http')

    const dsh = await post({ action: 'dsh', transport: 'http' })
    assert.equal(dsh.ok, true)
    assert.equal(dsh.action, 'inserted')
    assert.equal(inserted.length, 1)
    assert.equal(inserted[0].config.transport, 'streamable-http')

    const bad = await post({ action: 'unknown' })
    assert.equal(bad.ok, false)
    assert.match(bad.message, /未知 MCP 同步操作/)
  } finally {
    if (previous === undefined) delete process.env.PTASK_MCP_CONFIG
    else process.env.PTASK_MCP_CONFIG = previous
    scope.cleanup()
  }
})
