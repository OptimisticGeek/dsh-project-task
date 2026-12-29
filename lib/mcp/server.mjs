/**
 * Minimal MCP server for the 0.5.0-beta feasibility slice.
 *
 * Transports: JSON-RPC over stdio and streamable HTTP on loopback. Starting
 * any MCP service automatically starts the HTTP endpoint. Configuration is
 * read internally from the plugin-managed MCP config file (see config.mjs).
 */
import http from 'node:http'
import readline from 'node:readline'
import { readMcpConfig } from './config.mjs'
import {
  acquireHttpOwnership,
  markOwnerReady,
  releaseHttpOwnership,
  stateUrl,
} from './owner.mjs'
import { SERVER_INSTRUCTIONS, SERVER_NAME, SERVER_VERSION, TOOLS, callTool, readResource, resourceList } from './tools.mjs'

const MAX_BODY = 4 * 1024 * 1024

function isLoopbackOrigin(value) {
  try {
    const url = new URL(value)
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)
  } catch {
    return false
  }
}

function hostnameOf(hostHeader) {
  const value = String(hostHeader || '').trim()
  if (!value) return ''
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end > 0 ? value.slice(0, end + 1) : value
  }
  return value.split(':')[0]
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

export async function handleRpc(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return null
  const { id, method, params } = message
  if (id === undefined || id === null) {
    // notifications (initialized, cancelled, progress, ...) need no response
    return null
  }
  try {
    if (method === 'initialize') {
      return rpcResult(id, {
        protocolVersion: params && params.protocolVersion ? params.protocolVersion : '2025-03-26',
        capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: SERVER_INSTRUCTIONS,
      })
    }
    if (method === 'ping') return rpcResult(id, {})
    if (method === 'tools/list') return rpcResult(id, { tools: TOOLS })
    if (method === 'tools/call') {
      const name = params && params.name
      const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      const result = await callTool(name, args)
      const text = JSON.stringify(result)
      return rpcResult(id, {
        content: [{ type: 'text', text }],
        structuredContent: result,
        ...(result && result.ok === false ? { isError: true } : {}),
      })
    }
    if (method === 'resources/list') return rpcResult(id, { resources: resourceList() })
    if (method === 'resources/templates/list') return rpcResult(id, { resourceTemplates: [] })
    if (method === 'resources/read') {
      const resource = readResource(params && params.uri)
      if (!resource) return rpcError(id, -32002, `未知资源：${params && params.uri}`)
      return rpcResult(id, { contents: [resource] })
    }
    return rpcError(id, -32601, `Method not found: ${method}`)
  } catch (error) {
    return rpcError(id, -32603, error && error.message ? String(error.message) : String(error))
  }
}

async function handleHttpMessage(message) {
  if (Array.isArray(message)) {
    const responses = []
    for (const item of message) {
      const response = await handleRpc(item)
      if (response) responses.push(response)
    }
    return responses.length ? responses : null
  }
  return handleRpc(message)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function allowedHost(req, config) {
  const value = String(req.headers.host || '').trim()
  const hostName = hostnameOf(value).toLowerCase()
  if (['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostName)) return true
  if (config.http.allowRemote) return true
  return false
}

export function createMcpHttpServer(config, options = {}) {
  const httpConfig = config.http
  const server = http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
      res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (!allowedHost(req, config)) return send(403, rpcError(null, -32000, 'Host 不在允许范围（默认仅本机回环）'))
    if (req.headers.origin && !isLoopbackOrigin(req.headers.origin) && !httpConfig.allowRemote) {
      return send(403, rpcError(null, -32000, 'Origin 不在允许范围'))
    }
    if (httpConfig.token) {
      const auth = String(req.headers.authorization || '')
      if (auth !== `Bearer ${httpConfig.token}`) return send(401, rpcError(null, -32001, 'Unauthorized'))
    }
    const pathname = (() => {
      try { return new URL(req.url || '/', 'http://127.0.0.1').pathname } catch { return '' }
    })()
    if (pathname !== httpConfig.path) return send(404, rpcError(null, -32004, 'Not found'))
    if (req.method === 'OPTIONS') return send(405, rpcError(null, -32000, 'CORS disabled'))
    if (req.method === 'DELETE') return send(200, { ok: true })
    if (req.method === 'GET') return send(405, rpcError(null, -32000, 'GET stream not enabled; use POST /mcp'))
    if (req.method !== 'POST') return send(405, rpcError(null, -32000, 'Method not allowed'))
    let message
    try {
      const text = await readBody(req)
      message = JSON.parse(text)
    } catch (error) {
      return send(error && error.statusCode === 413 ? 413 : 400, rpcError(null, -32700, 'Parse error'))
    }
    const response = await handleHttpMessage(message)
    if (response === null) return send(202)
    return send(200, response)
  })
  return server
}

export async function startMcpHttpServer(config, options = {}) {
  if (!config.enabled) return null
  const ownership = options.ownership || (await acquireHttpOwnership(config, options.ownershipOptions))
  if (!ownership.owned) {
    const state = ownership.state
    return {
      owned: false,
      reused: true,
      server: null,
      port: state.port,
      host: state.host,
      path: state.path,
      url: stateUrl(state),
      close: async () => {},
    }
  }
  const httpConfig = config.http
  const server = createMcpHttpServer(config, options)
  let port = httpConfig.port
  const maxAttempts = httpConfig.allowRemote ? 1 : 20
  let lastError = null
  try {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        await new Promise((resolve, reject) => {
          const onError = (error) => {
            server.removeListener('listening', onListening)
            reject(error)
          }
          const onListening = () => {
            server.removeListener('error', onError)
            resolve()
          }
          server.once('error', onError)
          server.once('listening', onListening)
          server.listen(port, httpConfig.host)
        })
        const actualPort = server.address().port
        const endpoint = {
          host: httpConfig.host,
          port: actualPort,
          path: httpConfig.path,
          url: `http://${httpConfig.host.includes(':') && !httpConfig.host.startsWith('[') ? `[${httpConfig.host}]` : httpConfig.host}:${actualPort}${httpConfig.path}`,
        }
        markOwnerReady(ownership, endpoint)
        let closed = false
        return {
          owned: true,
          reused: false,
          server,
          ...endpoint,
          close: async () => {
            if (closed) return
            closed = true
            releaseHttpOwnership(ownership)
            await new Promise((resolve) => {
              server.close(() => resolve())
            })
          },
        }
      } catch (error) {
        lastError = error
        if (error && error.code === 'EADDRINUSE' && attempt + 1 < maxAttempts) {
          port += 1
          continue
        }
        throw error
      }
    }
    throw lastError || new Error('MCP HTTP 服务无法监听')
  } catch (error) {
    releaseHttpOwnership(ownership)
    throw error
  }
}

export async function serveStdio({ config, httpHandle } = {}) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  const write = (message) => {
    process.stdout.write(`${JSON.stringify(message)}\n`)
  }
  rl.on('line', async (line) => {
    const text = line.trim()
    if (!text) return
    let message
    try {
      message = JSON.parse(text)
    } catch {
      write(rpcError(null, -32700, 'Parse error'))
      return
    }
    const response = await handleHttpMessage(message)
    if (!response) return
    if (Array.isArray(response)) for (const item of response) write(item)
    else write(response)
  })
  try {
    await new Promise((resolve) => rl.once('close', resolve))
  } finally {
    // A stdio client owns this process lifetime: when its pipe closes, the
    // auto-enabled HTTP endpoint must stop too (or this process would leak an
    // orphan listener). A reused endpoint is owned by another process and its
    // close() is a no-op.
    await httpHandle?.close?.().catch(() => {})
  }
}

export async function serveMcp() {
  const { config } = readMcpConfig()
  if (!config.enabled) {
    throw new Error('MCP 服务已通过插件配置禁用（mcp.enabled=false）')
  }
  const ownership = await acquireHttpOwnership(config)
  const httpHandle = await startMcpHttpServer(config, { ownership })
  if (httpHandle) {
    process.stderr.write(
      httpHandle.reused
        ? `ptask MCP HTTP 复用已有实例：${httpHandle.url}（PID ${ownership.state?.pid ?? '未知'}）\n`
        : `ptask MCP HTTP 已自动启用：${httpHandle.url}\n`,
    )
  }
  const stop = async () => {
    if (httpHandle) await httpHandle.close().catch(() => {})
  }
  process.once('SIGINT', () => { stop().finally(() => process.exit(0)) })
  process.once('SIGTERM', () => { stop().finally(() => process.exit(0)) })
  await serveStdio({ config, httpHandle })
}
