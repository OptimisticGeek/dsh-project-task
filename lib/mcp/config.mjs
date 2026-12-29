/**
 * Internal MCP service configuration.
 *
 * The MCP process owns reading/validating/applying this file. User-facing
 * plugin settings (or an operator) only write it; no MCP tool/resource or
 * external CLI argument exposes configuration parsing.
 */
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_MCP_CONFIG = Object.freeze({
  enabled: true,
  http: Object.freeze({
    host: '127.0.0.1',
    port: 41740,
    path: '/mcp',
    token: '',
    allowRemote: false,
  }),
  dshTransport: 'stdio',
  toolLoading: 'eager',
})

export function mcpConfigPath({ home = os.homedir(), env = process.env } = {}) {
  if (env && env.PTASK_MCP_CONFIG) return path.resolve(String(env.PTASK_MCP_CONFIG))
  return path.join(home, '.config', 'ptask', 'mcp.json')
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isLoopbackHost(host) {
  const value = String(host || '').trim().toLowerCase()
  return value === '127.0.0.1' || value === 'localhost' || value === '::1' || value === '[::1]'
}

function normalizeHttp(raw) {
  const input = isObject(raw) ? raw : {}
  const host = typeof input.host === 'string' && input.host.trim() ? input.host.trim() : DEFAULT_MCP_CONFIG.http.host
  const allowRemote = input.allowRemote === true
  const token = typeof input.token === 'string' ? input.token : ''
  let port = input.port === undefined ? DEFAULT_MCP_CONFIG.http.port : Number(input.port)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`MCP HTTP 配置 port 必须是 1024–65535 的整数，收到：${String(input.port)}`)
  }
  if (!isLoopbackHost(host)) {
    if (!allowRemote) throw new Error(`MCP HTTP 配置 host=${host} 不是回环地址；必须显式 allowRemote=true 并提供 token`)
    if (!token) throw new Error(`MCP HTTP 配置 host=${host} 是非回环地址；必须提供非空 token`)
  }
  let endpoint = typeof input.path === 'string' && input.path.trim() ? input.path.trim() : DEFAULT_MCP_CONFIG.http.path
  if (!endpoint.startsWith('/')) endpoint = `/${endpoint}`
  if (endpoint.length > 1 && endpoint.endsWith('/')) endpoint = endpoint.slice(0, -1)
  return { host, port, path: endpoint, token, allowRemote }
}

export function normalizeMcpConfig(raw) {
  const input = isObject(raw) ? raw : {}
  const enabled = input.enabled !== false
  const http = normalizeHttp(input.http)
  const dshTransport = input.dshTransport === 'http' || input.dshTransport === 'streamable-http' ? 'http' : 'stdio'
  const toolLoading = input.toolLoading === 'on-demand' ? 'on-demand' : 'eager'
  return { enabled, http, dshTransport, toolLoading }
}

export function readMcpConfig({ home = os.homedir(), env = process.env } = {}) {
  const file = mcpConfigPath({ home, env })
  if (!existsSync(file)) return { file, config: normalizeMcpConfig({}) }
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`MCP 配置文件 ${file} 不是合法 JSON：${error.message}`)
  }
  if (!isObject(raw)) throw new Error(`MCP 配置文件 ${file} 必须是 JSON 对象`)
  return { file, config: normalizeMcpConfig(raw) }
}

export function mcpStatePath({ home = os.homedir(), env = process.env } = {}) {
  return path.join(path.dirname(mcpConfigPath({ home, env })), 'mcp-state.json')
}
