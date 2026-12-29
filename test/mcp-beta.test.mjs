import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { mkdtempSync } from 'node:fs'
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

function runCli(root, args, env = {}) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args, '--json'], {
    encoding: 'utf8', cwd: CWD, env: { ...ENV, ...env }, windowsHide: true,
  })
}

/** End a stdio child without missing an exit that already happened. */
async function stopChild(child) {
  const exited = new Promise((resolve) => {
    const done = () => resolve()
    child.once('exit', done)
    if (child.exitCode !== null || child.signalCode !== null) {
      child.off('exit', done)
      resolve()
    }
  })
  if (child.exitCode === null && child.signalCode === null) {
    child.stdin.end()
    child.kill('SIGTERM')
  }
  await exited
}

async function waitForHttp(url, token = '', timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
      })
      if (response.ok) return response
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`HTTP endpoint did not start: ${url}`)
}

test('MCP config validation is internal and rejects unsafe non-loopback settings', async () => {
  const { readMcpConfig, normalizeMcpConfig } = await import('../lib/mcp/config.mjs')
  assert.equal(normalizeMcpConfig({}).http.host, '127.0.0.1')
  assert.equal(normalizeMcpConfig({}).http.port, 41740)
  assert.throws(() => normalizeMcpConfig({ http: { host: '0.0.0.0' } }), /allowRemote/)
  assert.throws(() => normalizeMcpConfig({ http: { host: '0.0.0.0', allowRemote: true } }), /token/)
  assert.equal(normalizeMcpConfig({ http: { host: '127.0.0.1', port: 41888, token: 't' } }).http.token, 't')
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ptask-mcp-config-'))
  try {
    const file = path.join(dir, '.config', 'ptask', 'mcp.json')
    await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(file), { recursive: true }))
    await writeFile(file, JSON.stringify({ enabled: true, http: { port: 41888 } }))
    const read = readMcpConfig({ home: dir, env: {} })
    assert.equal(read.config.http.port, 41888)
    assert.equal(read.config.enabled, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ptask mcp serve exposes project task tools over stdio and auto-enables local HTTP', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-project-'))
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-cfg-'))
  const configFile = path.join(cfgDir, 'mcp.json')
  const port = await freePort()
  const token = 'beta-token'
  await writeFile(configFile, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token } }))
  assert.equal(runCli(root, ['init']).status, 0)
  const child = spawn(process.execPath, [BIN, 'mcp', 'serve'], {
    cwd: CWD,
    env: { ...ENV, PTASK_MCP_CONFIG: configFile },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const waiters = new Map()
  const responses = []
  child.stdout.on('data', () => {
    const lines = stdout.split(/\r?\n/)
    stdout = lines.pop() || ''
    for (const line of lines) {
      if (!line.trim()) continue
      const message = JSON.parse(line)
      responses.push(message)
      const waiter = waiters.get(message.id)
      if (waiter) { waiters.delete(message.id); waiter(message) }
    }
  })
  let nextId = 1
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => { waiters.delete(id); reject(new Error(`timeout waiting for ${method}: ${stderr}`)) }, 10000)
    waiters.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1' }, capabilities: {} })
    assert.equal(init.result.serverInfo.name, 'ptask')
    const list = await rpc('tools/list')
    assert.deepEqual(list.result.tools.map((tool) => tool.name), ['status', 'task', 'version', 'milestone', 'inbox', 'guide'])
    assert.ok(!list.result.tools.some((tool) => ['worktree', 'superagent', 'policy'].includes(tool.name)))
    const created = await rpc('tools/call', { name: 'task', arguments: { action: 'create', project: root, title: 'MCP beta smoke' } })
    assert.equal(created.result.structuredContent.ok, true)
    const taskId = created.result.structuredContent.data.id || created.result.structuredContent.data.task?.id
    assert.ok(taskId, JSON.stringify(created.result))
    const started = await rpc('tools/call', { name: 'task', arguments: { action: 'start', project: root, id: taskId } })
    assert.equal(started.result.structuredContent.ok, true)
    const listed = await rpc('tools/call', { name: 'task', arguments: { action: 'list', project: root, query: taskId } })
    assert.equal(listed.result.structuredContent.ok, true)
    const guide = await rpc('tools/call', { name: 'guide', arguments: { action: 'read', topic: 'usage' } })
    assert.equal(guide.result.structuredContent.ok, true)
    const resources = await rpc('resources/list')
    assert.ok(resources.result.resources.some((resource) => resource.uri === 'ptask://guide/usage'))
    const read = await rpc('resources/read', { uri: 'ptask://guide/usage' })
    assert.match(read.result.contents[0].text, /ptask MCP/)
    // HTTP endpoint was auto-enabled by the same MCP service.
    const noToken = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })
    assert.equal(noToken.status, 401)
    const httpPing = await waitForHttp(`http://127.0.0.1:${port}/mcp`, token)
    assert.equal(httpPing.status, 200)
    const httpStatus = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'status', arguments: { project: root } } }),
    })
    const httpBody = await httpStatus.json()
    assert.equal(httpBody.result.structuredContent.ok, true)
    const badOrigin = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, origin: 'http://evil.example' }, body: '{}',
    })
    assert.equal(badOrigin.status, 403)
  } finally {
    await stopChild(child)
    await rm(root, { recursive: true, force: true })
    await rm(cfgDir, { recursive: true, force: true })
  }
})
