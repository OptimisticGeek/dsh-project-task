/**
 * Host MCP runtime: config edits are read/validated/applied internally. Valid
 * changes restart the HTTP owner and re-register with DSH; invalid changes keep
 * the last valid service running and surface the error in mcp-state.json.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

async function waitFor(check, timeoutMs = 8000, label = 'condition') {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await wait(80)
  }
  throw new Error(`${label} not met within ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ''}`)
}

async function ping(port, token = '') {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    signal: AbortSignal.timeout(800),
  })
  return response.status
}

async function waitClosed(port, token = '') {
  await waitFor(async () => {
    try {
      await ping(port, token)
      return false
    } catch {
      return true
    }
  }, 6000, `port ${port} closed`)
}

function readState(file) {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

test('host MCP runtime applies valid config edits, keeps the last valid service on invalid config, and stops/re-enables', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-reload-'))
  const configFile = path.join(dir, 'mcp.json')
  const stateFile = path.join(dir, 'mcp-state.json')
  const portA = await freePort()
  const previous = process.env.PTASK_MCP_CONFIG
  process.env.PTASK_MCP_CONFIG = configFile
  const registrations = []
  const warnings = []
  const effects = []
  const ctx = {
    mcpManager: {
      register: (name, entry) => {
        const record = { name, entry, active: true }
        registrations.push(record)
        return { dispose: () => { record.active = false } }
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
  let disposer = null
  const writeConfig = (value) => writeFileSync(configFile, JSON.stringify(value, null, 2))
  try {
    writeConfig({ enabled: true, dshTransport: 'stdio', http: { host: '127.0.0.1', port: portA, path: '/mcp', token: '' } })
    apply(ctx, {})
    disposer = effects[0]()
    await waitFor(() => registrations.length === 1, 8000, 'initial registration')
    let state = await waitFor(() => {
      const next = readState(stateFile)
      return next && next.state === 'ready' ? next : null
    }, 8000, 'initial HTTP state')
    const initialPort = state.port
    assert.equal(state.pid, process.pid)
    assert.equal(await ping(initialPort), 200)
    assert.equal(registrations[0].entry.transport, 'stdio')

    // Valid change: new port, new token, DSH transport switched to HTTP.
    const token = 'reload-secret'
    let portB = await freePort()
    while (portB === initialPort) portB = await freePort()
    writeConfig({ enabled: true, dshTransport: 'http', http: { host: '127.0.0.1', port: portB, path: '/mcp', token } })
    await waitFor(() => registrations.length === 2, 8000, 'second registration')
    assert.equal(registrations[0].active, false, 'the old registration is disposed before re-registering')
    assert.equal(registrations[1].entry.transport, 'streamable-http')
    state = await waitFor(() => {
      const next = readState(stateFile)
      return next && next.state === 'ready' && next.port !== initialPort ? next : null
    }, 8000, 'reloaded HTTP state')
    const reloadedPort = state.port
    assert.equal(registrations[1].entry.url, `http://127.0.0.1:${reloadedPort}/mcp`)
    assert.deepEqual(registrations[1].entry.headers, { Authorization: `Bearer ${token}` })
    assert.equal(state.pid, process.pid)
    assert.equal(await ping(reloadedPort, token), 200)
    await waitClosed(initialPort)
    assert.equal(await (await fetch(`http://127.0.0.1:${reloadedPort}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    })).status, 401, 'the new endpoint requires the configured token')

    // Invalid change: keep the last valid service and surface the error.
    writeConfig({ enabled: true, dshTransport: 'http', http: { host: '127.0.0.1', port: 70000, path: '/mcp', token } })
    state = await waitFor(() => {
      const next = readState(stateFile)
      return next && next.applyError ? next : null
    }, 8000, 'apply error state')
    assert.equal(state.state, 'ready')
    assert.equal(state.port, reloadedPort)
    assert.match(state.applyError, /port/)
    assert.equal(registrations.length, 2, 'invalid config does not re-register')
    assert.equal(await ping(reloadedPort, token), 200, 'the last valid endpoint keeps serving')

    // Reverting to the already-running config clears the error without a restart.
    writeConfig({ enabled: true, dshTransport: 'http', http: { host: '127.0.0.1', port: portB, path: '/mcp', token } })
    state = await waitFor(() => {
      const next = readState(stateFile)
      return next && next.state === 'ready' && !next.applyError ? next : null
    }, 8000, 'cleared apply error')
    assert.equal(state.port, reloadedPort)
    assert.equal(registrations.length, 2)

    // Disabling stops HTTP and disposes the DSH registration.
    writeConfig({ enabled: false, dshTransport: 'http', http: { host: '127.0.0.1', port: portB, path: '/mcp', token } })
    await waitFor(() => registrations[1].active === false && !existsSync(stateFile), 8000, 'disabled service')
    await waitClosed(reloadedPort, token)

    // Re-enabling restarts with the new config.
    const portC = await freePort()
    writeConfig({ enabled: true, dshTransport: 'stdio', http: { host: '127.0.0.1', port: portC, path: '/mcp', token: '' } })
    await waitFor(() => registrations.length === 3, 8000, 're-enabled registration')
    assert.equal(registrations[2].entry.transport, 'stdio')
    state = await waitFor(() => {
      const next = readState(stateFile)
      return next && next.state === 'ready' ? next : null
    }, 8000, 're-enabled HTTP state')
    assert.equal(await ping(state.port), 200)
    assert.equal(warnings.length >= 1, true, 'the invalid config is reported in the host log')
  } finally {
    if (disposer) disposer()
    await wait(400)
    if (previous === undefined) delete process.env.PTASK_MCP_CONFIG
    else process.env.PTASK_MCP_CONFIG = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
