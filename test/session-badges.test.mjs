import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { initOrg } from '../lib/org.js'
import { API_CHANNEL, registerConnectionRoutes } from '../lib/http.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false } })
const CONNECTION_ROUTE = `${API_CHANNEL}/dsh-project-task/session-badges`

test('session-badges returns batched, content-free task counters only for sessions whose project has tasks', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-badges-root-'))
  const emptyRoot = await mkdtemp(path.join(os.tmpdir(), 'ptask-badges-empty-'))
  try {
    await initOrg(root, CONFIG)
    const open = await act(root, CONFIG, { action: 'create', title: '私有标题一', priority: 'P1', by: 'tester' }, 'tester')
    const doing = await act(root, CONFIG, { action: 'create', title: '私有标题二', priority: 'P1', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: doing.task.id, by: 'tester' }, 'tester')
    const blocked = await act(root, CONFIG, { action: 'create', title: '私有标题三', priority: 'P1', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'block', id: blocked.task.id, reason: '等审批', by: 'tester' }, 'tester')
    const done = await act(root, CONFIG, { action: 'create', title: '私有标题四', priority: 'P1', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: done.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: done.task.id, version: 'v0.2.0', evidence: '已验证', by: 'tester' }, 'tester')

    const sessions = {
      'session-a': { session: { header: { cwd: root } } },
      'session-a2': { session: { header: { cwd: root } } },
      'session-empty': { session: { header: { cwd: emptyRoot } } },
      'session-no-dir': { session: { header: {} } },
    }
    const ctx = {
      get: (name) =>
        name === 'agents'
          ? { get: (id) => sessions[id] }
          : name === 'workingDirectory'
            ? { get: (session) => session?.header?.cwd || '' }
            : undefined,
      connection: {
        fetch: {
          register: () => async () => {},
        },
      },
    }
    const routes = new Map()
    ctx.connection.fetch.register = (route) => {
      routes.set(route.path, route)
      return async () => {}
    }
    registerConnectionRoutes(ctx, () => CONFIG, '/dsh-project-task')
    const route = routes.get(CONNECTION_ROUTE)
    assert.ok(route, 'session-badges route is mounted')
    assert.deepEqual(route.methods, ['GET'])

    const before = await getState(root, CONFIG)
    const ids = ['session-a', 'session-a2', 'session-empty', 'session-no-dir', 'session-unknown', 'session-a']
    const response = await route.fetch(
      new Request(`http://localhost${CONNECTION_ROUTE}?ids=${encodeURIComponent(ids.join(','))}`),
    )
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.deepEqual(Object.keys(body.sessions).sort(), ['session-a', 'session-a2'])
    for (const id of ['session-a', 'session-a2']) {
      assert.deepEqual(body.sessions[id], {
        counts: { open: 1, doing: 1, blocked: 1, active: 3, done: 1, cancelled: 0, total: 4 },
      })
    }
    const text = JSON.stringify(body)
    for (const secret of ['私有标题一', '私有标题二', '私有标题三', '私有标题四', '等审批', root, emptyRoot, os.homedir()]) {
      assert.equal(text.includes(secret), false, `badge projection leaked ${secret}`)
    }

    const empty = await route.fetch(new Request(`http://localhost${CONNECTION_ROUTE}`))
    assert.equal(empty.status, 200)
    assert.deepEqual(await empty.json(), { ok: true, sessions: {} })

    const after = await getState(root, CONFIG)
    assert.equal(after.board.revision, before.board.revision, 'reading badges never writes the board')
    assert.equal(after.board.tasks.length, before.board.tasks.length)
    assert.equal(after.board.tasks.find((task) => task.id === open.task.id).status, 'open')

    // The carrier only exposes GET; write verbs stay rejected.
    const post = await route.fetch(new Request(`http://localhost${CONNECTION_ROUTE}`, { method: 'POST' }))
    assert.equal(post.status, 405)
    assert.equal((await post.json()).code, 'METHOD_NOT_ALLOWED')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(emptyRoot, { recursive: true, force: true })
  }
})

test('session-badges answers empty when the host has no agents service', async () => {
  const routes = new Map()
  const ctx = {
    get: () => undefined,
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return async () => {}
        },
      },
    },
  }
  registerConnectionRoutes(ctx, () => CONFIG, '/dsh-project-task')
  const response = await routes.get(CONNECTION_ROUTE).fetch(
    new Request(`http://localhost${CONNECTION_ROUTE}?ids=session-a`),
  )
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, sessions: {} })
})
