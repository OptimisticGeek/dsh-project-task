import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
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

async function startServer(config, env = {}) {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-flow-cfg-'))
  const configFile = path.join(cfgDir, 'mcp.json')
  await writeFile(configFile, JSON.stringify(config))
  const child = spawn(process.execPath, [BIN, 'mcp', 'serve'], {
    cwd: CWD,
    env: { ...ENV, PTASK_MCP_CONFIG: configFile, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  const waiters = new Map()
  let nextId = 1
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdout.on('data', () => {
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
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => { waiters.delete(id); reject(new Error(`timeout ${method}: ${stderr}`)) }, 10000)
    waiters.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  await rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'flow-test', version: '1' }, capabilities: {} })
  const call = async (name, args) => {
    const response = await rpc('tools/call', { name, arguments: args })
    assert.ok(response.result, JSON.stringify(response))
    return response.result.structuredContent
  }
  const stop = async () => {
    await stopChild(child)
    await rm(cfgDir, { recursive: true, force: true })
  }
  return { call, stop, rpc, stderr: () => stderr, statePath: path.join(cfgDir, 'mcp-state.json') }
}

test('MCP beta covers task/version/milestone/inbox/guide business flow', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-flow-root-'))
  const port = await freePort()
  assert.equal(runCli(root, ['init']).status, 0)
  const server = await startServer({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: '' } })
  try {
    const version = await server.call('version', { action: 'create', project: root, code: 'v0.2.0', name: 'MCP beta', description: '验证 MCP 任务管理闭环', activate: true })
    assert.equal(version.ok, true, JSON.stringify(version))
    const versions = await server.call('version', { action: 'list', project: root })
    assert.equal(versions.ok, true)
    assert.ok(JSON.stringify(versions.data).includes('v0.2.0'))

    const milestone = await server.call('milestone', { action: 'create', project: root, name: 'MCP 里程碑', version: 'v0.2.0', description: '验证 MCP 里程碑能力', deliverable: '可验收的 MCP 流程' })
    assert.equal(milestone.ok, true, JSON.stringify(milestone))
    const milestoneCode = milestone.data?.milestone?.code || milestone.data?.code
    assert.ok(milestoneCode, JSON.stringify(milestone))
    const milestones = await server.call('milestone', { action: 'list', project: root })
    assert.equal(milestones.ok, true)
    assert.ok(JSON.stringify(milestones.data).includes('MCP 里程碑'))

    const created = await server.call('task', { action: 'create', project: root, title: 'MCP 端点到端点任务', milestone: milestoneCode })
    assert.equal(created.ok, true, JSON.stringify(created))
    const taskId = created.data?.id || created.data?.task?.id
    assert.ok(taskId, JSON.stringify(created))
    const started = await server.call('task', { action: 'start', project: root, id: taskId })
    assert.equal(started.ok, true, JSON.stringify(started))
    const note = await server.call('task', { action: 'note', project: root, id: taskId, kind: 'progress', text: '已完成 MCP 流程验证' })
    assert.equal(note.ok, true, JSON.stringify(note))
    const done = await server.call('task', { action: 'complete', project: root, id: taskId, evidence: 'MCP beta flow passed', version: 'v0.2.0' })
    assert.equal(done.ok, true, JSON.stringify(done))

    const inbox = await server.call('inbox', { action: 'list', project: root })
    assert.equal(inbox.ok, true)
    const guides = await server.call('guide', { action: 'list' })
    assert.equal(guides.ok, true)
    assert.ok(guides.data.guides.some((entry) => entry.topic === 'versioning'))
    const guide = await server.call('guide', { action: 'read', topic: 'protocol' })
    assert.equal(guide.ok, true)
    assert.match(guide.text || guide.data?.text || '', /任务生命周期/)
  } finally {
    await server.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test('MCP beta HTTP endpoint falls back to next port when configured port is occupied', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-fallback-root-'))
  const port = await freePort()
  const occupied = net.createServer()
  await new Promise((resolve) => occupied.listen(port, '127.0.0.1', resolve))
  assert.equal(runCli(root, ['init']).status, 0)
  const server = await startServer({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: '' } })
  try {
    await new Promise((resolve) => setTimeout(resolve, 800))
    const { readFileSync } = await import('node:fs')
    const state = JSON.parse(readFileSync(server.statePath, 'utf8'))
    assert.notEqual(state.port, port, 'actual port falls back when configured port is occupied')
    assert.ok(state.port > 0)
    const response = await fetch(`http://127.0.0.1:${state.port}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'status', arguments: { project: root } } }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.result.structuredContent.ok, true)
  } finally {
    await server.stop()
    await new Promise((resolve) => occupied.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})
