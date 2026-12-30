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

test('progress-watch follows the doing task held by each session in any preset and never leaks task text or project paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-watch-'))
  let server = null
  const previousPort = process.env.PTASK_PORT
  const previousSession = process.env.PTASK_SESSION
  const previousDshSession = process.env.DSH_SESSION_ID
  // Deterministic attribution: tests speak for `payload.session` or for an
  // external terminal with no session identity at all.
  delete process.env.PTASK_SESSION
  delete process.env.DSH_SESSION_ID
  try {
    await initOrg(root, CONFIG)
    const port = await freePort()
    process.env.PTASK_PORT = String(port)
    server = await startDetailServer({ home: os.homedir(), port })
    const routes = new Map()
    // The preset registry is deliberately absent from the decision and would
    // even throw if consulted: the watch gate is session-doing based, not
    // preset based (Agent Mode / ptc and standard sessions behave the same).
    let presetCalls = 0
    const session = { header: { cwd: root, origin: 'user' } }
    const services = {
      agents: { get: (id) => (['session-agent', 'session-other', 'session-legacy'].includes(id) ? { session } : undefined) },
      agentPresets: {
        presetForSession: () => {
          presetCalls += 1
          throw new Error('registry unavailable')
        },
      },
      workingDirectory: { get: () => root },
    }
    const ctx = {
      get: (name) => services[name],
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return async () => {} } } },
    }
    registerConnectionRoutes(ctx, () => CONFIG, '/dsh-project-task')
    const watch = async (sessionId = 'session-agent') => {
      const route = routes.get(`${API_CHANNEL}/dsh-project-task/progress-watch`)
      assert.ok(route, 'progress-watch route is mounted')
      const query = sessionId === '' ? '' : `sessionId=${encodeURIComponent(sessionId)}`
      const response = await route.fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task/progress-watch?${query}`))
      return { status: response.status, body: await response.json() }
    }

    // No task at all: a tiny inactive stub, no preset consulted.
    let result = await watch()
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, { ok: true, sessionId: 'session-agent', active: false, doing: [], activity: null, progress: null })
    assert.equal(presetCalls, 0, 'progress-watch never consults agent presets')

    // Creating an open task attributed to this session is not doing yet.
    const created = await act(root, CONFIG, { action: 'create', title: '私有任务标题不得外泄', priority: 'P1', by: 'tester', session: 'session-agent' }, 'tester')
    result = await watch()
    assert.equal(result.body.active, false, 'an open task alone does not activate the watcher')
    assert.deepEqual(result.body.doing, [])
    assert.equal(result.body.activity, null)
    assert.equal(result.body.progress, null)

    // Starting in a non-task-mode session (Agent Mode / ptc, no preset gate)
    // activates the watcher and projects only this session's doing task ids.
    await act(root, CONFIG, { action: 'start', id: created.task.id, by: 'tester', session: 'session-agent' }, 'tester')
    result = await watch()
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.ok, true)
    assert.equal(result.body.active, true)
    assert.deepEqual(result.body.doing, [created.task.id])
    assert.equal(result.body.project.name, path.basename(root))
    assert.equal(result.body.activity.hasTasks, true)
    assert.equal(result.body.activity.counts.doing, 1)
    assert.equal(result.body.progress.available, true)
    assert.match(result.body.progress.url, new RegExp(`^http://127\\.0\\.0\\.1:${port}/progress\\?id=prj_[a-f0-9]+&session=session-agent$`), 'auto-open link carries the session id for personal filtering')
    const activeSignature = result.body.activity.signature
    const leakCheck = (body) => {
      const text = JSON.stringify(body)
      for (const secret of ['私有任务标题不得外泄', '私有进展正文不得外泄', '第二条真实写回', root, os.homedir()]) {
        assert.equal(text.includes(secret), false, `watch projection leaked ${secret}`)
      }
    }
    leakCheck(result.body)

    // Another session is never activated by someone else's doing task, even
    // though the shared project board is running work.
    result = await watch('session-other')
    assert.equal(result.status, 200)
    assert.equal(result.body.active, false, 'a session holding no doing task stays inactive')
    assert.deepEqual(result.body.doing, [])
    assert.equal(result.body.activity, null)
    assert.equal(result.body.progress, null)

    // Progress writeback changes the content-free fingerprint, and repeated
    // polls stay read-only.
    await act(root, CONFIG, { action: 'context_progress', id: created.task.id, text: '私有进展正文不得外泄', by: 'tester', session: 'session-agent' }, 'tester')
    result = await watch()
    assert.equal(result.body.active, true)
    assert.deepEqual(result.body.doing, [created.task.id])
    assert.notEqual(result.body.activity.signature, activeSignature)
    const editedSignature = result.body.activity.signature
    const revision = result.body.activity.revision
    result = await watch()
    assert.equal(result.body.activity.signature, editedSignature)
    assert.equal(result.body.activity.revision, revision)
    await act(root, CONFIG, { action: 'context_progress', id: created.task.id, text: '第二条真实写回', by: 'tester', session: 'session-agent' }, 'tester')
    result = await watch()
    assert.notEqual(result.body.activity.signature, editedSignature)
    leakCheck(result.body)

    // Legacy/untracked start: a task created by a session and started from an
    // external terminal (no PTASK_SESSION / DSH_SESSION_ID) records no
    // holderSession. It stays attributed to its creating session through the
    // createdSession fallback, while a session that neither created nor holds
    // it stays inactive.
    const legacy = await act(root, CONFIG, { action: 'create', title: '历史任务标题', priority: 'P2', by: 'tester', session: 'session-legacy' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: legacy.task.id, by: 'tester' }, 'tester')
    const state = await getState(root, CONFIG, { cwd: root })
    assert.equal(state.board.tasks.find((task) => task.id === legacy.task.id).holderSession, null, 'external terminal start records no holder session')
    assert.equal(state.board.tasks.find((task) => task.id === legacy.task.id).createdSession, 'session-legacy')
    result = await watch('session-legacy')
    assert.equal(result.body.active, true, 'the creating session still owns its untracked start')
    assert.deepEqual(result.body.doing, [legacy.task.id])
    result = await watch('session-other')
    assert.equal(result.body.active, false, 'an unrelated session never picks up someone else\'s untracked start')
    leakCheck(result.body)
    assert.equal(progressActivity(state).doing.includes(created.task.id), true)

    const linkRoute = routes.get(`${API_CHANNEL}/dsh-project-task/progress-link`)
    assert.ok(linkRoute, 'progress-link route is mounted')
    const linkResponse = await linkRoute.fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task/progress-link?sessionId=session-agent`))
    assert.equal(linkResponse.status, 200)
    const linkBody = await linkResponse.json()
    assert.equal(linkBody.ok, true)
    assert.equal(linkBody.detail.available, true)
    assert.match(linkBody.detail.origin, new RegExp(`^http://127\\.0\\.0\\.1:${port}$`))
    leakCheck(linkBody)
    assert.equal((await watch('unknown-session')).status, 400)
    assert.equal((await watch('')).body.code, 'NO_PROJECT')
  } finally {
    if (server) await server.close()
    if (previousPort === undefined) delete process.env.PTASK_PORT
    else process.env.PTASK_PORT = previousPort
    if (previousSession === undefined) delete process.env.PTASK_SESSION
    else process.env.PTASK_SESSION = previousSession
    if (previousDshSession === undefined) delete process.env.DSH_SESSION_ID
    else process.env.DSH_SESSION_ID = previousDshSession
    await rm(root, { recursive: true, force: true })
  }
})
