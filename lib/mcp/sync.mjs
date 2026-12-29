/**
 * MCP configuration copy and sync.
 *
 * This module does two things only:
 *  - render the ptask MCP server entry as a paste-ready snippet for a chosen
 *    target format;
 *  - merge that entry into external agent config files, or write a DSH
 *    mcp-manager row through DSH's own config editor.
 *
 * It never connects to MCP servers, starts/stops them, or reads runtime state.
 * External files are parsed and merged in memory first; a validation failure
 * leaves every target untouched. Writes use a temp file + rename and roll back
 * already written targets if a later write fails.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { mcpConfigPath, normalizeMcpConfig } from './config.mjs'

export const MCP_SYNC_SERVER_NAME = 'ptask'
export const DSH_MCP_ROW_ID = 'mcp-server-ptask'
export const DSH_MCP_ROW_MODULE = '@deepseek-ai/dsh-mcp-manager/server'

const PTASK_BIN = fileURLToPath(new URL('../../bin/ptask.mjs', import.meta.url))
const BOM = Buffer.from([0xef, 0xbb, 0xbf])
const TRANSPORTS = new Set(['stdio', 'http'])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validTransport(value) {
  return TRANSPORTS.has(value)
}

function requireTransport(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  if (!validTransport(value)) throw new Error(`传输方式必须是 stdio 或 http，收到：${String(value)}`)
  return value
}

function envText(env, key) {
  const value = env && env[key]
  return typeof value === 'string' && value.trim() ? value.trim() : ''
}

function expandHome(text, home) {
  if (text === '~') return home
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(home, text.slice(2))
  return text
}

function expandEnv(text, env) {
  const source = env || {}
  return String(text)
    .replace(/%([^%]+)%/g, (match, name) => (Object.prototype.hasOwnProperty.call(source, name) ? String(source[name] ?? '') : match))
    .replace(/\$\{([^}]+)\}/g, (match, name) => (Object.prototype.hasOwnProperty.call(source, name) ? String(source[name] ?? '') : match))
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, name) => (Object.prototype.hasOwnProperty.call(source, name) ? String(source[name] ?? '') : match))
}

function envDirectory(env, key, fallback, home) {
  const value = envText(env, key)
  return value ? path.resolve(expandHome(value, home)) : fallback
}

function agentDefinitions() {
  return [
    {
      id: 'codex',
      label: 'Codex',
      format: 'codex',
      defaultFile: ({ home, env }) => path.join(envDirectory(env, 'CODEX_HOME', path.join(home, '.codex'), home), 'config.toml'),
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      format: 'claude-code',
      defaultFile: ({ home, env }) => path.join(envDirectory(env, 'CLAUDE_CONFIG_DIR', home, home), '.claude.json'),
    },
    {
      id: 'cursor',
      label: 'Cursor',
      format: 'cursor',
      defaultFile: ({ home }) => path.join(home, '.cursor', 'mcp.json'),
    },
    {
      id: 'kimi-code',
      label: 'Kimi Code',
      format: 'kimi-code',
      defaultFile: ({ home, env }) => path.join(envDirectory(env, 'KIMI_CODE_HOME', path.join(home, '.kimi-code'), home), 'mcp.json'),
    },
    {
      id: 'zcode',
      label: 'ZCode',
      format: 'zcode',
      defaultFile: ({ home }) => path.join(home, '.zcode', 'cli', 'config.json'),
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      format: 'antigravity',
      defaultFile: ({ home }) => path.join(home, '.gemini', 'config', 'mcp_config.json'),
    },
    {
      id: 'workbuddy',
      label: 'WorkBuddy',
      format: 'workbuddy',
      defaultFile: ({ home }) => path.join(home, '.workbuddy', 'mcp.json'),
    },
  ]
}

const AGENTS = agentDefinitions()

/** Public agent list (no machine paths) for UI/tests. */
export const MCP_SYNC_AGENTS = AGENTS.map(({ id, label, format }) => ({ id, label, format }))

/** Copy/output formats; the label is target-neutral so both UI languages can show it. */
export const MCP_COPY_FORMATS = [
  { id: 'generic-json', label: 'JSON (mcpServers)', language: 'json' },
  { id: 'dsh-patch', label: 'DSH profile patch (YAML)', language: 'yaml' },
  { id: 'codex', label: 'Codex (config.toml)', language: 'toml' },
  { id: 'claude-code', label: 'Claude Code (.claude.json)', language: 'json' },
  { id: 'cursor', label: 'Cursor (mcp.json)', language: 'json' },
  { id: 'kimi-code', label: 'Kimi Code (mcp.json)', language: 'json' },
  { id: 'zcode', label: 'ZCode (config.json)', language: 'json' },
  { id: 'antigravity', label: 'Antigravity (mcp_config.json)', language: 'json' },
  { id: 'workbuddy', label: 'WorkBuddy (mcp.json)', language: 'json' },
]

function displayPath(file, home) {
  const relative = path.relative(home, file)
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return `~/${relative.split(path.sep).join('/')}`
  return file
}

function baseTargets({ home, env }) {
  const targets = {}
  for (const agent of AGENTS) targets[agent.id] = { enabled: false, file: agent.defaultFile({ home, env }) }
  return targets
}

/**
 * Normalize sync settings against defaults/current settings.
 * `base` lets a caller update only some fields (for example the transport).
 */
export function normalizeSyncSettings(input = {}, { config, home = os.homedir(), env = process.env, base } = {}) {
  const raw = isObject(input) ? input : {}
  const previousTargets = isObject(base?.targets) ? base.targets : baseTargets({ home, env })
  const rawTargets = Array.isArray(raw.targets)
    ? Object.fromEntries(raw.targets.filter((entry) => isObject(entry) && entry.id).map((entry) => [entry.id, entry]))
    : isObject(raw.targets)
      ? raw.targets
      : {}
  const targets = {}
  for (const agent of AGENTS) {
    const previous = isObject(previousTargets[agent.id]) ? previousTargets[agent.id] : { enabled: false, file: agent.defaultFile({ home, env }) }
    const entry = isObject(rawTargets[agent.id]) ? rawTargets[agent.id] : {}
    const file = typeof entry.file === 'string' && entry.file.trim() ? entry.file.trim() : previous.file
    targets[agent.id] = {
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : previous.enabled === true,
      file,
    }
  }
  const transport = validTransport(raw.transport)
    ? raw.transport
    : validTransport(base?.transport)
      ? base.transport
      : config?.dshTransport === 'http'
        ? 'http'
        : 'stdio'
  return { transport, targets }
}

function storedSync(sync) {
  const targets = {}
  for (const agent of AGENTS) {
    const entry = sync.targets[agent.id]
    targets[agent.id] = { enabled: entry.enabled === true, file: entry.file }
  }
  return { transport: sync.transport, targets }
}

function readMcpRawFile({ home = os.homedir(), env = process.env } = {}) {
  const file = mcpConfigPath({ home, env })
  if (!existsSync(file)) return { file, raw: {} }
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`MCP 配置文件 ${file} 不是合法 JSON：${error.message}`)
  }
  if (!isObject(raw)) throw new Error(`MCP 配置文件 ${file} 必须是 JSON 对象`)
  return { file, raw }
}

function readSyncState({ home = os.homedir(), env = process.env } = {}) {
  const { file, raw } = readMcpRawFile({ home, env })
  const config = normalizeMcpConfig(raw)
  return { file, raw, config, sync: normalizeSyncSettings(raw.sync, { config, home, env }) }
}

function writeSyncSettings(sync, { home = os.homedir(), env = process.env } = {}) {
  const { file, raw } = readMcpRawFile({ home, env })
  raw.sync = storedSync(sync)
  const mode = existsSync(file) ? statSync(file).mode & 0o777 : 0o600
  atomicWrite(file, Buffer.from(`${JSON.stringify(raw, null, 2)}\n`, 'utf8'), mode)
}

function atomicWrite(file, data, mode) {
  const directory = path.dirname(file)
  mkdirSync(directory, { recursive: true })
  const tmp = path.join(directory, `.${path.basename(file)}.ptask-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`)
  try {
    writeFileSync(tmp, data, { mode })
    try {
      chmodSync(tmp, mode)
    } catch {
      /* Windows and some filesystems ignore POSIX modes. */
    }
    renameSync(tmp, file)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      /* best-effort temp cleanup */
    }
    throw error
  }
}

function localHttpUrl(http) {
  let host = String(http?.host || '127.0.0.1').trim()
  if (host === '0.0.0.0') host = '127.0.0.1'
  else if (host === '::' || host === '[::]') host = '[::1]'
  else if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`
  const endpoint = String(http?.path || '/mcp')
  return `http://${host}:${http?.port ?? 41740}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`
}

/**
 * Build the ptask MCP server description used by every formatter/writer.
 * `transport` is the sync transport, not the DSH auto-registration transport.
 */
export function buildMcpServer(config, options = {}) {
  const transport = options.transport || (config.dshTransport === 'http' ? 'http' : 'stdio')
  if (!validTransport(transport)) throw new Error(`传输方式必须是 stdio 或 http，收到：${String(transport)}`)
  const name = options.serverName || MCP_SYNC_SERVER_NAME
  const http = config.http || {}
  if (transport === 'http') {
    const headers = http.token ? { Authorization: `Bearer ${http.token}` } : {}
    return { name, transport: 'http', url: localHttpUrl(http), headers }
  }
  const env = {
    ELECTRON_RUN_AS_NODE: '1',
    PTASK_DAEMON: '0',
    PTASK_DETAIL_AUTOSTART: '0',
  }
  const childEnvironment = options.env || process.env
  if (childEnvironment.PTASK_MCP_CONFIG) env.PTASK_MCP_CONFIG = String(childEnvironment.PTASK_MCP_CONFIG)
  return {
    name,
    transport: 'stdio',
    command: options.execPath || process.execPath,
    args: [options.binPath || PTASK_BIN, 'mcp', 'serve'],
    env,
  }
}

function jsonEntry(agentId, server) {
  if (server.transport === 'http') {
    const fields = { url: server.url, ...(Object.keys(server.headers || {}).length ? { headers: { ...server.headers } } : {}) }
    if (agentId === 'antigravity') return { serverUrl: server.url, ...(fields.headers ? { headers: fields.headers } : {}) }
    const typed = agentId === 'claude-code' || agentId === 'workbuddy' || agentId === 'generic-json' || agentId === 'zcode'
    return typed ? { type: 'http', ...fields } : fields
  }
  const fields = {
    command: server.command,
    args: [...server.args],
    ...(Object.keys(server.env || {}).length ? { env: { ...server.env } } : {}),
  }
  const typed = agentId === 'claude-code' || agentId === 'workbuddy' || agentId === 'generic-json' || agentId === 'cursor'
  return typed ? { type: 'stdio', ...fields } : fields
}

function jsonDocument(agentId, server) {
  const entry = jsonEntry(agentId, server)
  if (agentId === 'zcode') return { mcp: { servers: { [server.name]: entry } } }
  return { mcpServers: { [server.name]: entry } }
}

function tomlString(value) {
  return JSON.stringify(String(value))
}

function tomlKey(value) {
  const name = String(value)
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name)
}

function tomlInlineTable(values) {
  return `{ ${Object.entries(values).map(([key, value]) => `${tomlKey(key)} = ${tomlString(value)}`).join(', ')} }`
}

function codexTomlBlock(server) {
  const lines = [`[mcp_servers.${tomlKey(server.name)}]`]
  if (server.transport === 'http') {
    lines.push(`url = ${tomlString(server.url)}`)
    if (Object.keys(server.headers || {}).length) lines.push(`http_headers = ${tomlInlineTable(server.headers)}`)
  } else {
    lines.push(`command = ${tomlString(server.command)}`)
    lines.push(`args = [${server.args.map(tomlString).join(', ')}]`)
    if (Object.keys(server.env || {}).length) lines.push(`env = ${tomlInlineTable(server.env)}`)
  }
  return `${lines.join('\n')}\n`
}

function yamlKey(value) {
  const name = String(value)
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name)
}

function yamlString(value) {
  return JSON.stringify(String(value))
}

function dshYamlPatch(server) {
  const lines = [
    '- insert:',
    `    - id: mcp-server-${server.name}`,
    `      name: ${yamlString(DSH_MCP_ROW_MODULE)}`,
    '      config:',
    `        serverName: ${yamlString(server.name)}`,
    `        transport: ${server.transport === 'http' ? 'streamable-http' : 'stdio'}`,
  ]
  if (server.transport === 'http') {
    lines.push(`        url: ${yamlString(server.url)}`)
    if (Object.keys(server.headers || {}).length) {
      lines.push('        headers:')
      for (const [key, value] of Object.entries(server.headers)) lines.push(`          ${yamlKey(key)}: ${yamlString(value)}`)
    }
  } else {
    lines.push(`        command: ${yamlString(server.command)}`)
    lines.push('        args:')
    for (const arg of server.args) lines.push(`          - ${yamlString(arg)}`)
    if (Object.keys(server.env || {}).length) {
      lines.push('        env:')
      for (const [key, value] of Object.entries(server.env)) lines.push(`          ${yamlKey(key)}: ${yamlString(value)}`)
    }
  }
  return `${lines.join('\n')}\n`
}

function snippetResult(spec, server, text) {
  return {
    format: spec.id,
    label: spec.label,
    language: spec.language,
    snippet: text,
    containsSecret: Boolean(server.transport === 'http' && server.headers?.Authorization),
  }
}

/** Generate a paste-ready snippet for one target format. */
export function formatMcpSnippet(format, server) {
  const spec = MCP_COPY_FORMATS.find((entry) => entry.id === format)
  if (!spec) throw new Error(`不支持的 MCP 配置格式：${String(format)}`)
  if (format === 'codex') return snippetResult(spec, server, codexTomlBlock(server))
  if (format === 'dsh-patch') return snippetResult(spec, server, dshYamlPatch(server))
  const target = format === 'generic-json' ? 'generic-json' : format
  const doc = jsonDocument(target, server)
  return snippetResult(spec, server, `${JSON.stringify(doc, null, 2)}\n`)
}

function ensureObject(parent, key, label) {
  if (parent[key] === undefined) parent[key] = {}
  if (!isObject(parent[key])) throw new Error(`${label} 必须是 JSON 对象`)
  return parent[key]
}

function mergeJsonAgent(agentId, text, exists, server) {
  const allowEmpty = agentId === 'antigravity'
  let document = {}
  if (exists) {
    if (text.trim() === '') {
      if (!allowEmpty) throw new Error('文件为空，不是合法 JSON')
    } else {
      try {
        document = JSON.parse(text)
      } catch (error) {
        throw new Error(`不是合法 JSON：${error.message}`)
      }
      if (!isObject(document)) throw new Error('顶层必须是 JSON 对象')
    }
  }
  if (agentId === 'zcode') {
    const mcp = ensureObject(document, 'mcp', 'mcp')
    const servers = ensureObject(mcp, 'servers', 'mcp.servers')
    servers[server.name] = jsonEntry(agentId, server)
  } else {
    const servers = ensureObject(document, 'mcpServers', 'mcpServers')
    servers[server.name] = jsonEntry(agentId, server)
  }
  return `${JSON.stringify(document, null, 2)}\n`
}

function tomlHeaderPath(line) {
  const text = line.trim()
  if (!text.startsWith('[')) return null
  const array = text.startsWith('[[')
  const open = array ? 2 : 1
  const close = array ? ']]' : ']'
  const end = text.indexOf(close, open)
  if (end < 0) return null
  const inner = text.slice(open, end).trim()
  const parts = []
  let index = 0
  while (index < inner.length) {
    while (inner[index] === ' ' || inner[index] === '\t') index += 1
    if (index >= inner.length) break
    let part = ''
    if (inner[index] === '"') {
      let cursor = index + 1
      let escaped = false
      while (cursor < inner.length) {
        const char = inner[cursor]
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') break
        cursor += 1
      }
      if (cursor >= inner.length) return null
      try {
        part = JSON.parse(inner.slice(index, cursor + 1))
      } catch {
        return null
      }
      index = cursor + 1
    } else if (inner[index] === "'") {
      const cursor = inner.indexOf("'", index + 1)
      if (cursor < 0) return null
      part = inner.slice(index + 1, cursor)
      index = cursor + 1
    } else {
      let cursor = index
      while (cursor < inner.length && inner[cursor] !== '.') cursor += 1
      part = inner.slice(index, cursor).trim()
      index = cursor
    }
    if (!part) return null
    parts.push(part)
    while (inner[index] === ' ' || inner[index] === '\t') index += 1
    if (inner[index] === '.') index += 1
    else if (index < inner.length) return null
  }
  return parts.length ? parts : null
}

function removeTomlTable(text, prefix) {
  const lines = text.split(/\r?\n/)
  const kept = []
  let removed = 0
  let dropping = false
  for (const line of lines) {
    const parts = tomlHeaderPath(line)
    if (parts) {
      const matches = parts.length >= prefix.length && prefix.every((part, index) => parts[index] === part)
      if (matches) {
        removed += 1
        dropping = true
        continue
      }
      dropping = false
    }
    if (!dropping) kept.push(line)
  }
  return { text: kept.join('\n'), removed }
}

function mergeCodexToml(text, exists, server) {
  if (!exists) {
    const created = codexTomlBlock(server)
    parseToml(created)
    return created
  }
  let parsed
  try {
    parsed = parseToml(text)
  } catch (error) {
    throw new Error(`不是合法 TOML：${error.message}`)
  }
  if (!isObject(parsed)) throw new Error('顶层必须是 TOML 表')
  if (parsed.mcp_servers !== undefined && !isObject(parsed.mcp_servers)) throw new Error('mcp_servers 必须是表')
  const existing = parsed.mcp_servers?.[server.name]
  const { text: stripped, removed } = removeTomlTable(text, ['mcp_servers', server.name])
  if (existing !== undefined && removed === 0) {
    throw new Error(`mcp_servers.${server.name} 使用了非独立表写法，无法在不重写整份文件的前提下安全合并`)
  }
  const base = stripped.replace(/\s+$/, '')
  const next = `${base ? `${base}\n\n` : ''}${codexTomlBlock(server)}`
  let verified
  try {
    verified = parseToml(next)
  } catch (error) {
    throw new Error(`合并后的 TOML 校验失败：${error.message}`)
  }
  if (!isObject(verified.mcp_servers) || !isObject(verified.mcp_servers[server.name])) {
    throw new Error('合并后的 TOML 中未找到 mcp_servers 条目')
  }
  return next
}

function readTarget(agent, file, { home, env }) {
  const exists = existsSync(file)
  let resolved = file
  let before = null
  let mode = 0o600
  if (exists) {
    let stats
    try {
      stats = lstatSync(file)
      if (stats.isSymbolicLink()) {
        resolved = realpathSync(file)
        stats = statSync(resolved)
      }
    } catch (error) {
      throw new Error(`${agent.label} 同步文件 ${displayPath(file, home)} 无法读取：${error.message}`)
    }
    if (!stats.isFile()) throw new Error(`${agent.label} 同步文件 ${displayPath(file, home)} 不是常规文件`)
    try {
      before = readFileSync(resolved)
    } catch (error) {
      throw new Error(`${agent.label} 同步文件 ${displayPath(file, home)} 无法读取：${error.message}`)
    }
    mode = stats.mode & 0o777
  }
  const hasBom = Boolean(before && before.length >= 3 && before[0] === BOM[0] && before[1] === BOM[1] && before[2] === BOM[2])
  const text = before ? before.subarray(hasBom ? 3 : 0).toString('utf8') : ''
  let nextText
  try {
    nextText = agent.id === 'codex' ? mergeCodexToml(text, exists, agent.server) : mergeJsonAgent(agent.id, text, exists, agent.server)
  } catch (error) {
    throw new Error(`${agent.label} 配置 ${displayPath(file, home)} 校验失败：${error.message}；原文件未修改`)
  }
  return {
    id: agent.id,
    label: agent.label,
    file: resolved,
    displayFile: displayPath(file, home),
    existed: exists,
    before,
    mode,
    next: Buffer.concat([hasBom ? BOM : Buffer.alloc(0), Buffer.from(nextText, 'utf8')]),
    format: agent.format,
  }
}

function resolveTargetPath(input, { home, env }) {
  const raw = String(input || '').trim()
  if (!raw) throw new Error('同步文件路径不能为空')
  const expanded = expandHome(expandEnv(raw, env), home)
  if (!path.isAbsolute(expanded)) throw new Error(`同步文件路径必须是绝对路径或以 ~ 开头：${raw}`)
  return path.normalize(expanded)
}

/**
 * Validate and prepare every selected target in memory. No file is changed.
 * Returns { server, prepared }; call commitPreparedSync(prepared) to write.
 */
export function prepareExternalSync({ config, transport, settings, home = os.homedir(), env = process.env, execPath, binPath }) {
  if (!settings || !isObject(settings.targets)) throw new Error('同步目标配置不正确')
  if (config?.enabled === false) throw new Error('MCP 服务已禁用，无法同步；请先启用 MCP 服务')
  const server = buildMcpServer(config, { transport, env, execPath, binPath })
  const selected = AGENTS.filter((agent) => settings.targets[agent.id]?.enabled === true)
  if (!selected.length) throw new Error('至少选择一个外部 agent')
  const seen = new Map()
  const prepared = []
  for (const agent of selected) {
    const file = resolveTargetPath(settings.targets[agent.id].file, { home, env })
    const key = process.platform === 'win32' ? file.toLowerCase() : file
    if (seen.has(key)) throw new Error(`多个 agent 指向同一配置文件 ${displayPath(file, home)}：${seen.get(key)} 与 ${agent.id}`)
    seen.set(key, agent.id)
    prepared.push(readTarget({ ...agent, server }, file, { home, env }))
  }
  return { server, prepared }
}

/** Write prepared targets atomically, rolling back earlier writes on failure. */
export function commitPreparedSync(prepared) {
  const written = []
  try {
    for (const target of prepared) {
      atomicWrite(target.file, target.next, target.mode)
      written.push(target)
    }
  } catch (error) {
    const rollbackErrors = []
    for (const target of written.reverse()) {
      try {
        if (target.existed) atomicWrite(target.file, target.before, target.mode)
        else unlinkSync(target.file)
      } catch (rollbackError) {
        rollbackErrors.push(`${target.label}: ${rollbackError.message}`)
      }
    }
    const rollback = rollbackErrors.length ? `；回滚失败：${rollbackErrors.join('; ')}` : '；已回滚已写入文件'
    throw new Error(`同步到外部 agent 失败：${error.message || error}${rollback}`)
  }
  return prepared.map((target) => ({
    id: target.id,
    label: target.label,
    file: target.file,
    displayFile: target.displayFile,
    format: target.format,
    action: target.existed ? 'merged' : 'created',
  }))
}

function dshServerConfig(server) {
  const config = {
    serverName: server.name,
    transport: server.transport === 'http' ? 'streamable-http' : 'stdio',
  }
  if (server.transport === 'http') {
    config.url = server.url
    if (Object.keys(server.headers || {}).length) config.headers = { ...server.headers }
  } else {
    config.command = server.command
    config.args = [...server.args]
    if (Object.keys(server.env || {}).length) config.env = { ...server.env }
  }
  return config
}

function getService(ctx, name) {
  if (!ctx || typeof ctx.get !== 'function') return undefined
  try {
    return ctx.get(name)
  } catch {
    return undefined
  }
}

function dshProfileOptions({ home = os.homedir(), env = process.env } = {}) {
  const profile = String(envText(env, 'DSH_PROFILE') || 'desktop')
  const profileDir = envText(env, 'DSH_PROFILE_DIR') || path.join(home, '.dsh', 'profiles', profile)
  return { profile, patchFile: path.join(profileDir, 'cordis.patch.yml') }
}

/** Read whether DSH already has ptask and whether a config editor is available. */
export async function readDshSyncInfo(ctx, { home = os.homedir(), env = process.env } = {}) {
  const { profile, patchFile } = dshProfileOptions({ home, env })
  const mcpManager = getService(ctx, 'mcpManager')
  const configEditor = getService(ctx, 'configEditor')
  const info = {
    available: false,
    serverName: MCP_SYNC_SERVER_NAME,
    rowId: DSH_MCP_ROW_ID,
    profile,
    patchFile: displayPath(patchFile, home),
    mcpManagerAvailable: Boolean(mcpManager),
    configEditorAvailable: Boolean(configEditor),
    autoRegistered: false,
    configured: false,
    rowExists: false,
    rowEditable: false,
    message: null,
  }
  if (mcpManager && typeof mcpManager.list === 'function') {
    try {
      const servers = await mcpManager.list()
      const existing = Array.isArray(servers) ? servers.find((server) => server.name === MCP_SYNC_SERVER_NAME) : null
      info.autoRegistered = Boolean(existing && existing.configured === false)
      info.configured = Boolean(existing && existing.configured !== false)
    } catch (error) {
      info.message = `无法读取 DSH MCP 服务器列表：${error.message || error}`
    }
  }
  if (configEditor && typeof configEditor.configuration === 'function') {
    try {
      const rows = configEditor.configuration()
      const row = Array.isArray(rows)
        ? rows.find((item) => item.entry?.options?.id === DSH_MCP_ROW_ID && item.entry?.options?.name === DSH_MCP_ROW_MODULE)
        : null
      info.rowExists = Boolean(row)
      info.rowEditable = row?.inserted === true
    } catch (error) {
      info.message = info.message || `无法读取 DSH profile 配置行：${error.message || error}`
    }
  }
  info.available = info.autoRegistered || (info.mcpManagerAvailable && info.configEditorAvailable)
  return info
}

/**
 * Write/refresh DSH's own MCP server row. DSH already auto-registers `ptask`
 * while this plugin is loaded; in that case we intentionally do not add a
 * duplicate row and report `already-registered`.
 */
export async function syncMcpToDsh({ config, transport, ctx, home = os.homedir(), env = process.env, execPath, binPath } = {}) {
  if (config?.enabled === false) throw new Error('MCP 服务已禁用，无法同步到 DSH；请先启用 MCP 服务')
  const server = buildMcpServer(config, { transport, env, execPath, binPath })
  const mcpManager = getService(ctx, 'mcpManager')
  const configEditor = getService(ctx, 'configEditor')
  if (!mcpManager) throw new Error('当前 DSH 缺少 mcpManager 服务，无法同步 MCP 配置')
  let servers = []
  if (typeof mcpManager.list === 'function') {
    try {
      servers = await mcpManager.list()
    } catch (error) {
      throw new Error(`无法读取 DSH MCP 服务器列表：${error.message || error}`)
    }
  }
  const registered = Array.isArray(servers) ? servers.find((entry) => entry.name === server.name && entry.configured === false) : null
  if (registered) {
    return {
      ok: true,
      action: 'already-registered',
      source: 'plugin-registration',
      serverName: server.name,
      rowId: DSH_MCP_ROW_ID,
    }
  }
  if (!configEditor) throw new Error('当前 DSH 缺少 configEditor 服务，无法写入 profile 配置')
  if (typeof configEditor.configuration !== 'function') throw new Error('当前 DSH configEditor 不支持配置行操作')
  let rows
  try {
    rows = configEditor.configuration()
  } catch (error) {
    throw new Error(`无法读取 DSH profile 配置：${error.message || error}`)
  }
  const row = Array.isArray(rows)
    ? rows.find((item) => item.entry?.options?.id === DSH_MCP_ROW_ID && item.entry?.options?.name === DSH_MCP_ROW_MODULE)
    : null
  const dshConfig = dshServerConfig(server)
  if (row) {
    if (row.inserted !== true) throw new Error(`DSH 中的 ${DSH_MCP_ROW_ID} 不是当前 profile 添加的配置行，无法安全更新`)
    try {
      await configEditor.editRow(row.entry, () => dshConfig)
    } catch (error) {
      throw new Error(`DSH 未应用 MCP 配置：${error.message || error}`)
    }
    return { ok: true, action: 'updated', serverName: server.name, rowId: DSH_MCP_ROW_ID }
  }
  const configured = Array.isArray(servers) ? servers.find((entry) => entry.name === server.name && entry.configured !== false) : null
  if (configured) throw new Error(`DSH 已存在同名 MCP 服务器 ${server.name}（非 ${DSH_MCP_ROW_ID} 配置行），无法安全覆盖`)
  try {
    await configEditor.insert({ id: DSH_MCP_ROW_ID, name: DSH_MCP_ROW_MODULE, config: dshConfig })
  } catch (error) {
    throw new Error(`DSH 未应用 MCP 配置：${error.message || error}`)
  }
  return { ok: true, action: 'inserted', serverName: server.name, rowId: DSH_MCP_ROW_ID }
}

/** Settings-page view for copy/sync (never contains the token). */
export async function readMcpSyncView(ctx, { home = os.homedir(), env = process.env } = {}) {
  const state = readSyncState({ home, env })
  return {
    ok: true,
    storage: displayPath(state.file, home),
    config: {
      enabled: state.config.enabled,
      transport: state.sync.transport,
      serverName: MCP_SYNC_SERVER_NAME,
      targets: AGENTS.map((agent) => ({
        id: agent.id,
        label: agent.label,
        format: agent.format,
        enabled: state.sync.targets[agent.id].enabled,
        file: state.sync.targets[agent.id].file,
      })),
    },
    dsh: await readDshSyncInfo(ctx, { home, env }),
    copyFormats: MCP_COPY_FORMATS,
  }
}

/** Generate copy text for the current config. Does not write any file. */
export function copyMcpSnippet({ format, transport } = {}, { home = os.homedir(), env = process.env, execPath, binPath } = {}) {
  const state = readSyncState({ home, env })
  const chosen = requireTransport(transport, state.sync.transport)
  const server = buildMcpServer(state.config, { transport: chosen, env, execPath, binPath })
  return formatMcpSnippet(format || 'generic-json', server)
}

/** Save settings and merge the entry into every selected external agent file. */
export function syncMcpExternalSettings(body = {}, { home = os.homedir(), env = process.env, execPath, binPath, ctx } = {}) {
  const state = readSyncState({ home, env })
  const transport = requireTransport(body.transport, state.sync.transport)
  const desired = normalizeSyncSettings(
    { transport, targets: body.targets },
    { config: state.config, home, env, base: state.sync },
  )
  const { server, prepared } = prepareExternalSync({
    config: state.config,
    transport: desired.transport,
    settings: desired,
    home,
    env,
    execPath,
    binPath,
  })
  writeSyncSettings(desired, { home, env })
  const results = commitPreparedSync(prepared)
  return {
    ok: true,
    results,
    transport: desired.transport,
    serverName: server.name,
  }
}

/** Sync to DSH via its own mcp-manager/config-editor path, then persist the transport choice. */
export async function syncMcpDshSettings(body = {}, ctx, { home = os.homedir(), env = process.env, execPath, binPath } = {}) {
  const state = readSyncState({ home, env })
  const transport = requireTransport(body.transport, state.sync.transport)
  if (!state.config.enabled) throw new Error('MCP 服务已禁用，无法同步到 DSH；请先启用 MCP 服务')
  const desired = normalizeSyncSettings({ transport }, { config: state.config, home, env, base: state.sync })
  const result = await syncMcpToDsh({
    config: state.config,
    transport: desired.transport,
    ctx,
    home,
    env,
    execPath,
    binPath,
  })
  writeSyncSettings(desired, { home, env })
  return { ...result, transport: desired.transport, serverName: MCP_SYNC_SERVER_NAME }
}
