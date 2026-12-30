import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { API_CHANNEL, registerConnectionRoutes, registerHttp } from '../lib/http.js'
import { normalizeConfig } from '../lib/config.js'

/**
 * Mount the portable API on a fake shared Fetch registry. The handler resolves
 * `agents` / `workingDirectory` per request, so a missing service is a normal
 * case here, not a crash.
 */
function mount(services = {}) {
  const routes = new Map()
  const ctx = {
    get: (name) => services[name],
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return async () => {}
        },
      },
    },
  }
  registerConnectionRoutes(ctx, () => normalizeConfig({}), '/dsh-project-task')
  return { routes, ctx }
}

const get = (routes, path) => routes.get(API_CHANNEL + '/dsh-project-task' + path)

test('the API mounts read-only task routes plus explicit username and backup settings routes', () => {
  const { routes } = mount()
  const getRoutes = ['/health', '/sessions/alive', '/state', '/progress-link', '/progress-watch', '/task', '/settings', '/settings/export', '/settings/skills']
  const postRoutes = ['/settings/username', '/settings/import', '/settings/skills/install']
  assert.deepEqual(
    [...routes.keys()].sort(),
    [...new Set([...getRoutes, ...postRoutes, '/settings/hot-versions'])].map((suffix) => `${API_CHANNEL}/dsh-project-task${suffix}`).sort(),
  )
  for (const suffix of getRoutes) assert.deepEqual(get(routes, suffix).methods, ['GET'], `${suffix} must be read-only`)
  for (const suffix of postRoutes) assert.deepEqual(get(routes, suffix).methods, ['POST'], `${suffix} is an explicit settings action`)
  assert.equal(get(routes, '/settings/task-mode'), undefined, 'task-mode settings endpoint is removed')
  assert.equal(get(routes, '/settings/version-prompt'), undefined, 'version-prompt settings endpoint is removed')
  assert.deepEqual(get(routes, '/settings/hot-versions').methods, ['GET', 'POST'])
  assert.deepEqual(get(routes, '/settings/skills').methods, ['GET'])
  assert.deepEqual(get(routes, '/settings/skills/install').methods, ['POST'])
  for (const removed of ['/action', '/version', '/timeline', '/people', '/export', '/settings/action', '/settings/mcp', '/settings/mcp-sync', '/settings/task-mode', '/settings/version-prompt', '/skills', '/skills/install', '/session-badges']) {
    assert.equal(get(routes, removed), undefined, `${removed} must not be mounted`)
  }
})

test('health reports the Host-half services through the Fetch channel', async () => {
  const { routes } = mount()
  const response = await get(routes, '/health').fetch(new Request('http://localhost/api/dsh-project-task/health'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.match(body.version, /^\d+\.\d+\.\d+/)
  assert.deepEqual(body.services, { webServer: false, agents: false, workingDirectory: false })
  assert.match(body.hint, /缺少 agents 服务/)
})

test('sessions/alive reports authoritative host liveness from the agents service', async () => {
  const live = new Map([['session-a', {}], ['sub-agent-1', {}]])
  const { routes } = mount({ agents: { get: (id) => live.get(id) } })
  const response = await get(routes, '/sessions/alive').fetch(new Request('http://localhost/api/dsh-project-task/sessions/alive?ids=session-a,sub-agent-1,gone'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.authoritative, true)
  assert.equal(body.hostPid, process.pid)
  assert.deepEqual(body.alive, ['session-a', 'sub-agent-1'])
  assert.deepEqual(body.notAlive, ['gone'])
  assert.deepEqual(body.unknown, [])

  const withoutAgents = mount()
  const fallback = await (await get(withoutAgents.routes, '/sessions/alive').fetch(new Request('http://localhost/api/dsh-project-task/sessions/alive?ids=session-a'))).json()
  assert.equal(fallback.authoritative, false)
  assert.deepEqual(fallback.unknown, ['session-a'])
  assert.deepEqual(fallback.alive, [])
})

test('the legacy webServer prefix rejects undeclared writes and task mutations with 405', async () => {
  let handler = null
  const ctx = {
    get: () => undefined,
    webServer: {
      register: (entry) => {
        handler = entry.handler
        return () => {}
      },
    },
  }
  registerHttp(ctx, () => normalizeConfig({}), '/dsh-project-task')
  assert.equal(typeof handler, 'function')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const path of ['/dsh-project-task/action', '/dsh-project-task/import', '/dsh-project-task/skills', '/dsh-project-task/state']) {
      const result = await new Promise((resolve, reject) => {
        const headers = {}
        const req = { method, url: path, headers: {}, socket: { remoteAddress: '127.0.0.1' } }
        const res = {
          statusCode: 200,
          setHeader(name, value) { headers[name.toLowerCase()] = value },
          end(chunk) { resolve({ status: this.statusCode, headers, body: Buffer.from(String(chunk)).toString('utf8') }) },
        }
        Promise.resolve(handler(req, res)).catch(reject)
      })
      assert.equal(result.status, 405, `${method} ${path}`)
      assert.equal(result.headers.allow, 'GET')
      assert.equal(JSON.parse(result.body).code, 'METHOD_NOT_ALLOWED')
    }
  }
})
