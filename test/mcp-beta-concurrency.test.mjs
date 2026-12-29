import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { startHostMcpService } from '../lib/mcp/server.mjs'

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

function initProject(root) {
  const result = spawnSync(process.execPath, [BIN, '--root', root, 'init', '--json'], {
    cwd: CWD, env: ENV, encoding: 'utf8', windowsHide: true,
  })
  assert.equal(result.status, 0, result.stderr)
}

async function call(url, name, args) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(30000),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  return body.result.structuredContent
}

test('one MCP HTTP service handles concurrent writes for multiple projects without cross-project leakage', async () => {
  const cfgDir = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-concurrency-cfg-'))
  const rootA = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-project-a-'))
  const rootB = mkdtempSync(path.join(os.tmpdir(), 'ptask-mcp-project-b-'))
  const configFile = path.join(cfgDir, 'mcp.json')
  const port = await freePort()
  await writeFile(configFile, JSON.stringify({ enabled: true, http: { host: '127.0.0.1', port, path: '/mcp', token: '' } }))
  const previous = process.env.PTASK_MCP_CONFIG
  process.env.PTASK_MCP_CONFIG = configFile
  let service = null
  try {
    initProject(rootA)
    initProject(rootB)
    service = await startHostMcpService()
    assert.equal(service.enabled, true)
    assert.equal(service.reused, false)
    assert.ok(service.ownership?.owned)

    const jobs = []
    for (let i = 0; i < 12; i += 1) {
      for (const [root, label] of [[rootA, 'A'], [rootB, 'B']]) {
        jobs.push(call(service.url, 'task', {
          action: 'create',
          project: root,
          title: `并发任务 ${label}-${i}`,
        }))
      }
    }
    const created = await Promise.all(jobs)
    for (const result of created) assert.equal(result.ok, true, JSON.stringify(result))
    const idsA = created.filter((_, index) => index % 2 === 0).map((result) => result.data.task.id)
    const idsB = created.filter((_, index) => index % 2 === 1).map((result) => result.data.task.id)
    assert.equal(new Set(idsA).size, 12, 'project A has 12 distinct ids')
    assert.equal(new Set(idsB).size, 12, 'project B has 12 distinct ids')

    const [listA, listB, statusA, statusB] = await Promise.all([
      call(service.url, 'task', { action: 'list', project: rootA }),
      call(service.url, 'task', { action: 'list', project: rootB }),
      call(service.url, 'status', { project: rootA }),
      call(service.url, 'status', { project: rootB }),
    ])
    for (const result of [listA, listB, statusA, statusB]) assert.equal(result.ok, true, JSON.stringify(result))
    const titlesA = listA.data.tasks.map((task) => task.title).sort()
    const titlesB = listB.data.tasks.map((task) => task.title).sort()
    assert.equal(titlesA.length, 12)
    assert.equal(titlesB.length, 12)
    assert.ok(titlesA.every((title) => title.includes('A-')))
    assert.ok(titlesB.every((title) => title.includes('B-')))
    assert.equal(statusA.data.counts.total, 12)
    assert.equal(statusB.data.counts.total, 12)

    // A concurrent read while writes are still settling still returns valid JSON.
    const reads = await Promise.all(Array.from({ length: 8 }, (_, i) => call(service.url, 'status', { project: i % 2 === 0 ? rootA : rootB })))
    for (const result of reads) assert.equal(result.ok, true, JSON.stringify(result))
  } finally {
    if (service) await service.close().catch(() => {})
    if (previous === undefined) delete process.env.PTASK_MCP_CONFIG
    else process.env.PTASK_MCP_CONFIG = previous
    await Promise.all([rm(rootA, { recursive: true, force: true }), rm(rootB, { recursive: true, force: true }), rm(cfgDir, { recursive: true, force: true })])
  }
})
