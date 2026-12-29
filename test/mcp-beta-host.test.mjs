import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

async function waitFor(check, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = check()
    if (value) return value
    await wait(50)
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}

function mockCtx(registrations, warnings) {
  const effects = []
  const ctx = {
    mcpManager: {
      register: (name, entry) => {
        registrations.push({ name, entry })
        return { dispose: () => {} }
      },
    },
    inject: (services, callback) => {
      if (services.every((serviceName) => ctx[serviceName] !== undefined)) callback(ctx)
    },
    on: () => {},
    effect: (factory) => {
      effects.push(factory)
      return () => {}
    },
    get: () => undefined,
    logger: { warn: (message) => warnings.push(message) },
  }
  return { ctx, effects }
}

async function rpc(url, token, method, params = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return { status: response.status, body: await response.json() }
}

test('DSH host owns the long-lived HTTP endpoint and registers the actual fallback URL for dshTransport=http', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-host-cfg-'))
  const occupied = net.createServer()
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve))
  const configuredPort = occupied.address().port
  const configFile = path.join(cfgDir, 'mcp.json')
  await writeFile(configFile, JSON.stringify({
    enabled: true,
    dshTransport: 'http',
    http: { host: '127.0.0.1', port: configuredPort, path: '/mcp', token: 'host-secret' },
  }))
  const previous = process.env.PTASK_MCP_CONFIG
  process.env.PTASK_MCP_CONFIG = configFile
  const registrations = []
  const warnings = []
  const { ctx, effects } = mockCtx(registrations, warnings)
  let disposer = null
  try {
    apply(ctx, {})
    assert.ok(effects.length >= 1, 'mcpManager effect is registered')
    disposer = effects[0]()
    const registration = await waitFor(() => registrations[0])
    const statePath = path.join(cfgDir, 'mcp-state.json')
    const state = await waitFor(() => {
      if (!existsSync(statePath)) return null
      try { return JSON.parse(readFileSync(statePath, 'utf8')) } catch { return null }
    })
    assert.equal(state.pid, process.pid, 'the DSH host process owns the HTTP listener')
    assert.equal(state.state, 'ready')
    assert.notEqual(state.port, configuredPort, 'the host records the actual port after fallback')
    assert.equal(registration.name, 'ptask')
    assert.equal(registration.entry.transport, 'streamable-http')
    assert.equal(registration.entry.url, `http://127.0.0.1:${state.port}/mcp`)
    assert.deepEqual(registration.entry.headers, { Authorization: 'Bearer host-secret' })

    const unauthorized = await rpc(registration.entry.url, '', 'ping')
    assert.equal(unauthorized.status, 401)
    const ping = await rpc(registration.entry.url, 'host-secret', 'ping')
    assert.equal(ping.status, 200)
    assert.ok(ping.body.result)
    const tools = await rpc(registration.entry.url, 'host-secret', 'tools/list')
    assert.equal(tools.status, 200)
    assert.deepEqual(tools.body.result.tools.map((tool) => tool.name).sort(), ['guide', 'inbox', 'milestone', 'status', 'task', 'version'])
    assert.deepEqual(warnings, [])
  } finally {
    if (disposer) disposer()
    await new Promise((resolve) => occupied.close(resolve))
    await waitFor(() => !existsSync(path.join(cfgDir, 'mcp-state.json')), 3000).catch(() => {})
    if (previous === undefined) delete process.env.PTASK_MCP_CONFIG
    else process.env.PTASK_MCP_CONFIG = previous
    await rm(cfgDir, { recursive: true, force: true })
  }
})

test('DSH host still owns HTTP while registering stdio as the default transport', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-host-stdio-cfg-'))
  const configFile = path.join(cfgDir, 'mcp.json')
  const port = await freePort()
  await writeFile(configFile, JSON.stringify({
    enabled: true,
    dshTransport: 'stdio',
    http: { host: '127.0.0.1', port, path: '/mcp', token: '' },
  }))
  const previous = process.env.PTASK_MCP_CONFIG
  process.env.PTASK_MCP_CONFIG = configFile
  const registrations = []
  const warnings = []
  const { ctx, effects } = mockCtx(registrations, warnings)
  let disposer = null
  try {
    apply(ctx, {})
    disposer = effects[0]()
    const registration = await waitFor(() => registrations[0])
    assert.equal(registration.entry.transport, 'stdio')
    assert.equal(registration.entry.command, process.execPath)
    assert.ok(registration.entry.args.some((arg) => arg.endsWith('ptask.mjs')))
    const statePath = path.join(cfgDir, 'mcp-state.json')
    const state = await waitFor(() => {
      if (!existsSync(statePath)) return null
      try {
        const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
        return parsed.state === 'ready' ? parsed : null
      } catch { return null }
    })
    assert.equal(state.pid, process.pid)
    const ping = await rpc(`http://127.0.0.1:${state.port}/mcp`, '', 'ping')
    assert.equal(ping.status, 200)
    assert.deepEqual(warnings, [])
  } finally {
    if (disposer) disposer()
    await waitFor(() => !existsSync(path.join(cfgDir, 'mcp-state.json')), 3000).catch(() => {})
    if (previous === undefined) delete process.env.PTASK_MCP_CONFIG
    else process.env.PTASK_MCP_CONFIG = previous
    await rm(cfgDir, { recursive: true, force: true })
  }
})
