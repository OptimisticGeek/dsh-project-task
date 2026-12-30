import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { initOrg } from '../lib/org.js'
import { progressActivity } from '../lib/progress-activity.js'
import { API_CHANNEL, registerConnectionRoutes } from '../lib/http.js'
import { startDetailServer } from '../lib/detail-server.js'
import { freePort } from '../test-support/detail-helpers.mjs'

const CONFIG = normalizeConfig({ version: { auto: false, require: false } })

test('progressActivity fingerprints committed task and organization changes without exposing task content', () => {
  const base = {
    board: { revision: 1, tasks: [{ id: 'T-0001', title: '私有标题', status: 'open', updatedAt: '2026-01-01T00:00:00.000Z', context: {} }] },
    archived: [],
    milestones: [],
    stages: [],
  }
  const start = progressActivity(base)
  assert.equal(start.signature.length, 64)
  assert.equal(start.hasTasks, true)
  assert.equal(start.revision, 1)
  assert.deepEqual(start.counts, { active: 1, archived: 0, open: 1, doing: 0, blocked: 0, done: 0, cancelled: 0, total: 1 })
  assert.deepEqual(start.doing, [])
  assert.equal(JSON.stringify(start).includes('私有标题'), false, 'only opaque fingerprint and counts leave the Host')

  const same = progressActivity(structuredClone(base))
  assert.equal(same.signature, start.signature, 'ordinary reads do not change activity')

  const doingState = structuredClone(base)
  doingState.board.tasks[0].status = 'doing'
  doingState.board.tasks[0].effectiveStatus = 'doing'
  doingState.board.tasks[0].context.progress = '私有进展正文'
  doingState.board.revision = 2
  const doing = progressActivity(doingState)
  assert.notEqual(doing.signature, start.signature)
  assert.deepEqual(doing.counts, { active: 1, archived: 0, open: 0, doing: 1, blocked: 0, done: 0, cancelled: 0, total: 1 })
  assert.deepEqual(doing.doing, ['T-0001'])
  assert.equal(JSON.stringify(doing).includes('私有进展正文'), false)

  const edited = structuredClone(doingState)
  edited.board.tasks[0].context.progress = '又写回一次进展'
  edited.board.tasks[0].updatedAt = '2026-01-01T00:01:00.000Z'
  assert.notEqual(progressActivity(edited).signature, doing.signature, 'deliberate progress writeback changes the signature')

  const blocked = structuredClone(base)
  blocked.board.tasks[0].effectiveStatus = 'blocked'
  assert.equal(progressActivity(blocked).counts.blocked, 1)

  const archived = structuredClone(base)
  archived.board.tasks = []
  archived.board.revision = 2
  archived.archived = [{ id: 'T-0002', status: 'done', updatedAt: '2026-01-02T00:00:00.000Z', context: {} }]
  const history = progressActivity(archived)
  assert.equal(history.hasTasks, true)
  assert.deepEqual(history.counts, { active: 0, archived: 1, open: 0, doing: 0, blocked: 0, done: 1, cancelled: 0, total: 1 })
  assert.notEqual(history.signature, start.signature)
})

test('progress-watch only projects task-mode sessions and never leaks task text or project paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-watch-'))
  let server = null
  const previousPort = process.env.PTASK_PORT
  try {
    await initOrg(root, CONFIG)
    const port = await freePort()
    process.env.PTASK_PORT = String(port)
    server = await startDetailServer({ home: os.homedir(), port })
    const routes = new Map()
    let preset = 'task-mode'
    let presetThrows = false
    const session = { header: { cwd: root, origin: 'user' } }
    const services = {
      agents: { get: (id) => (id === 'session-task' ? { session } : undefined) },
      agentPresets: { presetForSession: () => { if (presetThrows) throw new Error('registry unavailable'); return preset } },
      workingDirectory: { get: () => root },
    }
    const ctx = {
      get: (name) => services[name],
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return async () => {} } } },
    }
    registerConnectionRoutes(ctx, () => CONFIG, '/dsh-project-task')
    const watch = async (query = 'sessionId=session-task') => {
      const route = routes.get(`${API_CHANNEL}/dsh-project-task/progress-watch`)
      assert.ok(route, 'progress-watch route is mounted')
      const response = await route.fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task/progress-watch?${query}`))
      return { status: response.status, body: await response.json() }
    }

    preset = 'standard'
    let result = await watch()
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { ok: true, sessionId: 'session-task', taskMode: { active: false, preset: 'standard' }, activity: null, progress: null })

    presetThrows = true
    result = await watch()
    assert.equal(result.status, 200)
    assert.equal(result.body.taskMode.active, false, 'preset lookup problems never auto-open or fail chat polling')
    presetThrows = false

    preset = 'task-mode'
    result = await watch()
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.ok, true)
    assert.deepEqual(result.body.taskMode, { active: true, preset: 'task-mode' })
    assert.equal(result.body.project.name, path.basename(root))
    assert.equal(result.body.activity.hasTasks, false)
    assert.equal(result.body.activity.counts.total, 0)
    assert.equal(result.body.progress.available, true)
    assert.match(result.body.progress.url, new RegExp(`^http://127\\.0\\.0\\.1:${port}/progress\\?id=prj_[a-f0-9]+&session=session-task$`), 'auto-open link carries the task-mode session id for personal filtering')
    const emptySignature = result.body.activity.signature

    const created = await act(root, CONFIG, { action: 'create', title: '私有任务标题不得外泄', priority: 'P1', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: created.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'context_progress', id: created.task.id, text: '私有进展正文不得外泄', by: 'tester' }, 'tester')
    result = await watch()
    assert.equal(result.status, 200)
    assert.equal(result.body.activity.hasTasks, true)
    assert.deepEqual(result.body.activity.doing, [created.task.id])
    assert.deepEqual(result.body.activity.counts, { active: 1, archived: 0, open: 0, doing: 1, blocked: 0, done: 0, cancelled: 0, total: 1 })
    const activeSignature = result.body.activity.signature
    assert.notEqual(activeSignature, emptySignature)
    const text = JSON.stringify(result.body)
    for (const secret of ['私有任务标题不得外泄', '私有进展正文不得外泄', root, os.homedir()]) assert.equal(text.includes(secret), false, `watch projection leaked ${secret}`)
    const revision = result.body.activity.revision

    // Polling itself is read-only: repeated reads return the same fingerprint and revision.
    result = await watch()
    assert.equal(result.body.activity.signature, activeSignature)
    assert.equal(result.body.activity.revision, revision)
    await act(root, CONFIG, { action: 'context_progress', id: created.task.id, text: '第二条真实写回', by: 'tester' }, 'tester')
    result = await watch()
    assert.notEqual(result.body.activity.signature, activeSignature)

    const state = await getState(root, CONFIG, { cwd: root })
    assert.equal(progressActivity(state).doing[0], created.task.id)
    const linkRoute = routes.get(`${API_CHANNEL}/dsh-project-task/progress-link`)
    assert.ok(linkRoute, 'progress-link route is mounted')
    const linkResponse = await linkRoute.fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task/progress-link?sessionId=session-task`))
    assert.equal(linkResponse.status, 200)
    const linkBody = await linkResponse.json()
    assert.equal(linkBody.ok, true)
    assert.equal(linkBody.detail.available, true)
    assert.match(linkBody.detail.origin, new RegExp(`^http://127\\.0\\.0\\.1:${port}$`))
    const linkText = JSON.stringify(linkBody)
    for (const secret of ['私有任务标题不得外泄', '私有进展正文不得外泄', root, os.homedir()]) assert.equal(linkText.includes(secret), false, `progress-link projection leaked ${secret}`)
    assert.equal((await watch('sessionId=unknown-session')).status, 400)
    assert.equal((await watch('')).body.code, 'NO_PROJECT')
  } finally {
    if (server) await server.close()
    if (previousPort === undefined) delete process.env.PTASK_PORT
    else process.env.PTASK_PORT = previousPort
    await rm(root, { recursive: true, force: true })
  }
})
