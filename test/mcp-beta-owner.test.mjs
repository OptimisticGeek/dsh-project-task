import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync, mkdtempSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const CWD = fileURLToPath(new URL('..', import.meta.url))
const ENV = { ...testEnv(), PTASK_DAEMON: '0', PTASK_DETAIL_AUTOSTART: '0', PTASK_DAEMON_ACTIVE: '' }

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

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitState(statePath, predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const state = JSON.parse(readFileSync(statePath, 'utf8'))
      if (predicate(state)) return state
    } catch {
      /* not written yet */
    }
    await wait(50)
  }
  throw new Error(`state did not match within ${timeoutMs}ms: ${statePath}`)
}

async function ping(port, token = '') {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      signal: AbortSignal.timeout(1000),
    })
    return response.status === 200 && (await response.json()).result !== undefined
  } catch {
    return false
  }
}

function spawnServer(configFile, extra = {}) {
  const child = spawn(process.execPath, [BIN, 'mcp', 'serve'], {
    cwd: CWD,
    env: { ...ENV, PTASK_MCP_CONFIG: configFile, ...extra.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  const waiters = new Map()
  let nextId = 1
  child.stdout.on('data', (chunk) => {
    stdout += chunk
    const lines = stdout.split(/\r?\n/)
    stdout = lines.pop() || ''
    for (const line of lines) {
      if (!line.trim()) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      const waiter = waiters.get(message.id)
      if (waiter) { waiters.delete(message.id); waiter(message) }
    }
  })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => { waiters.delete(id); reject(new Error(`timeout ${method}: ${stderr}`)) }, 10000)
    waiters.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  return {
    child,
    rpc,
    exited,
    stderr: () => stderr,
    async initialize() {
      const response = await rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'owner-test', version: '1' }, capabilities: {} })
      assert.ok(response.result, JSON.stringify(response))
      return response
    },
    async close() {
      const gone = () => child.exitCode !== null || child.signalCode !== null
      if (!gone()) {
        child.stdin.end()
        await Promise.race([exited, wait(2000)])
        if (!gone()) {
          child.kill('SIGTERM')
          await Promise.race([exited, wait(2000)])
        }
      }
      if (!gone()) child.kill('SIGKILL')
    },
  }
}

test('MCP HTTP owner is shared by same-config stdio servers and stops when its owner exits', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-owner-cfg-'))
  const port = await freePort()
  const configFile = path.join(cfgDir, 'mcp.json')
  await writeFile(configFile, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: '' } }))
  const statePath = path.join(cfgDir, 'mcp-state.json')
  const first = spawnServer(configFile)
  let second = null
  try {
    await first.initialize()
    const owned = await waitState(statePath, (state) => state.state === 'ready' && state.pid === first.child.pid)
    assert.ok(await ping(owned.port))

    second = spawnServer(configFile)
    await second.initialize()
    const shared = await waitState(statePath, (state) => state.state === 'ready' && state.pid === first.child.pid)
    assert.match(second.stderr(), /复用已有实例/)
    assert.equal(shared.port, owned.port, 'same-config server reuses the owner endpoint')
    assert.ok(await ping(shared.port), 'HTTP remains alive after the second stdio server connects')

    // Closing the non-owner stdio server must not tear down the shared HTTP.
    await second.close()
    assert.ok(await ping(shared.port))

    // Closing the owner ends its HTTP listener and removes the ownership file.
    await first.close()
    assert.equal(await ping(shared.port), false)
    await wait(150)
    let stateExists = true
    try { JSON.parse(readFileSync(statePath, 'utf8')) } catch { stateExists = false }
    assert.equal(stateExists, false, 'owner removes its state file on stdin close')
  } finally {
    await Promise.all([first.close(), second?.close()])
    await rm(cfgDir, { recursive: true, force: true })
  }
})

test('an active stdio follower automatically takes over when the HTTP owner exits', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-takeover-cfg-'))
  const port = await freePort()
  const configFile = path.join(cfgDir, 'mcp.json')
  await writeFile(configFile, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: '' } }))
  const statePath = path.join(cfgDir, 'mcp-state.json')
  const owner = spawnServer(configFile)
  let follower = null
  try {
    await owner.initialize()
    const owned = await waitState(statePath, (state) => state.state === 'ready' && state.pid === owner.child.pid)
    follower = spawnServer(configFile)
    await follower.initialize()
    assert.match(follower.stderr(), /复用已有实例/)

    owner.child.kill('SIGKILL')
    await owner.exited
    const taken = await waitState(statePath, (state) => state.state === 'ready' && state.pid === follower.child.pid, 8000)
    assert.equal(taken.port, owned.port, 'the follower takes over the recorded endpoint after the owner dies')
    assert.match(follower.stderr(), /已由本进程接管/)
    assert.ok(await ping(taken.port))

    await follower.close()
    await wait(150)
    let stateExists = true
    try { JSON.parse(readFileSync(statePath, 'utf8')) } catch { stateExists = false }
    assert.equal(stateExists, false, 'promoted follower removes its state on exit')
  } finally {
    await Promise.all([owner.close(), follower?.close()])
    await rm(cfgDir, { recursive: true, force: true })
  }
})

test('a stale MCP HTTP owner is taken over after its process dies', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-stale-cfg-'))
  const port = await freePort()
  const configFile = path.join(cfgDir, 'mcp.json')
  await writeFile(configFile, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: '' } }))
  const statePath = path.join(cfgDir, 'mcp-state.json')
  const first = spawnServer(configFile)
  let replacement = null
  try {
    await first.initialize()
    const owned = await waitState(statePath, (state) => state.state === 'ready' && state.pid === first.child.pid)
    first.child.kill('SIGKILL')
    await first.exited
    const stale = JSON.parse(readFileSync(statePath, 'utf8'))
    assert.equal(stale.pid, first.child.pid, 'SIGKILL leaves the stale state behind')

    replacement = spawnServer(configFile)
    await replacement.initialize()
    const taken = await waitState(statePath, (state) => state.state === 'ready' && state.pid === replacement.child.pid)
    assert.equal(taken.port, owned.port, 'replacement reuses the configured port after the stale owner is gone')
    assert.ok(await ping(taken.port))
  } finally {
    await Promise.all([first.close(), replacement?.close()])
    await rm(cfgDir, { recursive: true, force: true })
  }
})

test('an unreadable stale MCP state file does not wedge future starts', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-broken-cfg-'))
  const port = await freePort()
  const configFile = path.join(cfgDir, 'mcp.json')
  await writeFile(configFile, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: '' } }))
  const statePath = path.join(cfgDir, 'mcp-state.json')
  await writeFile(statePath, '{not valid json')
  const server = spawnServer(configFile)
  try {
    await server.initialize()
    const state = await waitState(statePath, (entry) => entry.state === 'ready' && entry.pid === server.child.pid)
    assert.equal(state.port, port)
    assert.ok(await ping(state.port))
  } finally {
    await server.close()
    await rm(cfgDir, { recursive: true, force: true })
  }
})

test('a live MCP HTTP owner with a different configuration is not silently replaced', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-conflict-cfg-'))
  const port = await freePort()
  const firstConfig = path.join(cfgDir, 'mcp.json')
  await writeFile(firstConfig, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: 'one' } }))
  const statePath = path.join(cfgDir, 'mcp-state.json')
  const first = spawnServer(firstConfig)
  const secondConfig = path.join(cfgDir, 'mcp-second.json')
  await writeFile(secondConfig, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: 'two' } }))
  let second = null
  try {
    await first.initialize()
    const owned = await waitState(statePath, (state) => state.state === 'ready' && state.pid === first.child.pid)
    second = spawnServer(secondConfig)
    const exit = await second.exited
    assert.notEqual(exit.code, 0)
    assert.match(second.stderr(), /不同配置运行/)
    assert.ok(await ping(owned.port, 'one'), 'the original owner keeps serving')
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).pid, first.child.pid)
  } finally {
    await Promise.all([first.close(), second?.close()])
    await rm(cfgDir, { recursive: true, force: true })
  }
})
