/**
 * Management-side view/write for the MCP service configuration.
 *
 * The settings page only edits and writes `mcp.json`. Validation and
 * application belong to the MCP runtime (`host.mjs`); runtime status is read
 * from `mcp-state.json`. The HTTP API is local-only and never returns the
 * bearer token. No MCP tool/resource, progress/detail page API or CLI argument
 * exposes this configuration.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_MCP_CONFIG, mcpConfigPath } from './config.mjs'
import { pidAlive, readMcpState, stateUrl } from './owner.mjs'

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function displayPath(file) {
  const home = os.homedir()
  const relative = path.relative(home, file)
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return `~/${relative.split(path.sep).join('/')}`
  return file
}

function readStored(file) {
  if (!existsSync(file)) return { raw: null, error: null }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!isObject(raw)) return { raw: null, error: 'mcp.json 顶层必须是 JSON 对象' }
    return { raw, error: null }
  } catch (error) {
    return { raw: null, error: `mcp.json 不是合法 JSON：${error?.message || error}` }
  }
}

function formFrom(raw) {
  const http = isObject(raw?.http) ? raw.http : {}
  return {
    enabled: raw?.enabled !== false,
    dshTransport: raw?.dshTransport === 'http' || raw?.dshTransport === 'streamable-http' ? 'http' : 'stdio',
    http: {
      host: typeof http.host === 'string' && http.host ? http.host : DEFAULT_MCP_CONFIG.http.host,
      port: http.port === undefined || http.port === null ? DEFAULT_MCP_CONFIG.http.port : http.port,
      path: typeof http.path === 'string' && http.path ? http.path : DEFAULT_MCP_CONFIG.http.path,
      allowRemote: http.allowRemote === true,
      tokenSet: typeof http.token === 'string' && http.token.length > 0,
    },
  }
}

function runtimeFromState() {
  const state = readMcpState()
  if (!state) {
    return { state: 'not-running', running: false, pid: null, pidAlive: false, host: null, port: null, path: null, url: null, updatedAt: null, applyError: null, applyErrorAt: null }
  }
  const alive = pidAlive(state.pid)
  let label = state.state || 'unknown'
  if (label === 'ready' && !alive) label = 'stale'
  return {
    state: label,
    running: label === 'ready' && alive,
    pid: Number.isFinite(Number(state.pid)) ? Number(state.pid) : null,
    pidAlive: alive,
    host: state.host || null,
    port: state.port ?? null,
    path: state.path || null,
    url: state.url || (state.host && state.port ? stateUrl(state) : null),
    updatedAt: state.updatedAt || null,
    applyError: state.applyError || state.error || null,
    applyErrorAt: state.applyErrorAt || null,
  }
}

function viewFrom(file, stored, extra = {}) {
  return {
    ok: true,
    storage: displayPath(file),
    stateStorage: displayPath(path.join(path.dirname(file), 'mcp-state.json')),
    config: formFrom(stored.raw),
    configError: stored.error,
    runtime: runtimeFromState(),
    ...extra,
  }
}

/** Build the settings-page view: editable config (token masked) plus runtime status. */
export function readMcpSettings() {
  const file = mcpConfigPath()
  return viewFrom(file, readStored(file))
}

/**
 * Write the user-editable MCP fields to `mcp.json`. Unknown keys and an
 * existing token are preserved. Values are not validated here; the MCP runtime
 * reads/validates the file and reports apply failures through `mcp-state.json`.
 */
export function writeMcpSettings(body) {
  if (!isObject(body)) {
    const error = new Error('MCP 配置请求必须是 JSON 对象')
    error.code = 'INVALID'
    throw error
  }
  const file = mcpConfigPath()
  const stored = readStored(file)
  const raw = isObject(stored.raw) ? { ...stored.raw } : {}

  if (typeof body.enabled === 'boolean') raw.enabled = body.enabled
  if (body.dshTransport === 'http' || body.dshTransport === 'streamable-http') raw.dshTransport = 'http'
  else if (body.dshTransport === 'stdio') raw.dshTransport = 'stdio'

  if (isObject(body.http)) {
    const input = body.http
    const http = isObject(raw.http) ? { ...raw.http } : {}
    for (const key of ['host', 'path']) {
      if (typeof input[key] !== 'string') continue
      const value = input[key].trim()
      if (value) http[key] = value
      else delete http[key]
    }
    if (Object.prototype.hasOwnProperty.call(input, 'port')) {
      if (input.port === '' || input.port === null || input.port === undefined) {
        delete http.port
      } else {
        const numeric = typeof input.port === 'number' ? input.port : Number(String(input.port).trim())
        http.port = Number.isFinite(numeric) && String(input.port).trim() !== '' ? numeric : input.port
      }
    }
    if (typeof input.allowRemote === 'boolean') http.allowRemote = input.allowRemote
    if (input.clearToken === true) http.token = ''
    else if (typeof input.token === 'string' && input.token.length > 0) http.token = input.token
    raw.http = http
  }

  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
  try {
    renameSync(tmp, file)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      /* best-effort temp cleanup */
    }
    throw error
  }
  return viewFrom(file, readStored(file), { saved: true })
}
