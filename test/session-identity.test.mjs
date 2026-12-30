import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
// Isolate from the ambient DSH session: service-level tests pass sessions
// explicitly; an inherited DSH_SESSION_ID would silently stamp every write
// with the test runner's own session.
delete process.env.DSH_SESSION_ID
delete process.env.PTASK_SESSION
import { emptyBoard, createTask, claimTask, completeTask, releaseTask, claimBatch, releaseBatch, normalizeTask } from '../lib/model.js'
import { resolveSession, shortSession } from '../lib/actor.js'
import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { storeFor } from '../lib/store.js'
import { formatAge, freshTakeoverMs, listHeartbeats, readHeartbeat, sessionEvidence, touchHeartbeat } from '../lib/presence.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const CONFIG = normalizeConfig({ version: { auto: false, require: false } })

// Two distinct DSH sessions of the same person — the exact shape of the
// cross-session clash reported from real ledgers (T-0081 incident).
const SESSION_A = 'session-aaaaaaaa1111-1111-1111-1111-111111111111'
const SESSION_B = 'session-bbbbbbbb2222-2222-2222-2222-222222222222'

function boardWith(title = '任务') {
  const board = emptyBoard('test')
  const task = createTask(board, { title, priority: 'P1' }, 'alice')
  return { board, task }
}

/** Run `fn` with takeover freshness disabled (tests that simulate a gone session). */
async function withNoFreshness(fn) {
  const previous = process.env.PTASK_TAKEOVER_FRESH_MS
  process.env.PTASK_TAKEOVER_FRESH_MS = '0'
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.PTASK_TAKEOVER_FRESH_MS
    else process.env.PTASK_TAKEOVER_FRESH_MS = previous
  }
}

/* ------------------------------------------------- identity resolution */

test('resolveSession: PTASK_SESSION wins over DSH_SESSION_ID; absent means null', () => {
  assert.equal(resolveSession({ PTASK_SESSION: 'x1', DSH_SESSION_ID: 'x2' }), 'x1')
  assert.equal(resolveSession({ DSH_SESSION_ID: 'session-y' }), 'session-y')
  assert.equal(resolveSession({ PTASK_SESSION: '  ', DSH_SESSION_ID: 'session-y' }), 'session-y')
  assert.equal(resolveSession({}), null)
})

test('shortSession handles prefixed ids, bare subagent uuids and arbitrary labels', () => {
  assert.equal(shortSession('session-c3374c31-0a50-4971-b0ad-b95586fdeefc'), 'c3374c31')
  assert.equal(shortSession('f952fd6e-12e7-4570-a67f-eb84abfbcb23'), 'f952fd6e')
  assert.equal(shortSession('my-custom-session-label'), 'my-custom-session-label')
  assert.equal(shortSession(null), '')
})

test('normalizeTask defaults missing session fields to null', () => {
  const task = { id: 'T-0001', title: 'x', status: 'open', priority: 'P2', urgency: 3 }
  normalizeTask(task)
  assert.equal(task.holderSession, null)
  assert.equal(task.createdSession, null)
})

/* ------------------------------------------------------- model guards */

test('claimTask stamps holderSession; same-session re-claim stays idempotent', () => {
  const { board, task } = boardWith()
  const created = createTask(board, { title: '另一个', createdSession: SESSION_A }, 'alice')
  assert.equal(created.createdSession, SESSION_A)
  assert.equal(claimTask(board, task.id, 'alice', false, SESSION_A), true)
  assert.equal(task.holderSession, SESSION_A)
  assert.equal(claimTask(board, task.id, 'alice', false, SESSION_A), false)
})

test('claimTask refuses a different session of the same person with a guided SESSION_HELD', () => {
  const { board, task } = boardWith()
  claimTask(board, task.id, 'alice', false, SESSION_A)
  assert.throws(() => claimTask(board, task.id, 'alice', false, SESSION_B), (error) => {
    assert.equal(error.code, 'SESSION_HELD')
    assert.match(error.message, /另一会话/)
    assert.match(error.message, /aaaaaaaa/)
    assert.match(error.message, /ptask task start .* --takeover 接管/)
    assert.equal(error.data.heldBySession, SESSION_A)
    return true
  })
  claimTask(board, task.id, 'alice', true, SESSION_B)
  assert.equal(task.holderSession, SESSION_B)
})

test('legacy tasks without holderSession keep person-level semantics until re-claimed', () => {
  const { board, task } = boardWith()
  claimTask(board, task.id, 'alice', false, null)
  assert.equal(task.holderSession, null)
  assert.equal(claimTask(board, task.id, 'alice', false, SESSION_B), false, 'idempotent no-op keeps legacy untracked')
  assert.equal(task.holderSession, null)
  releaseTask(board, task.id, 'alice', false, null)
  claimTask(board, task.id, 'alice', false, SESSION_B)
  assert.equal(task.holderSession, SESSION_B, 'a real claim transition starts tracking')
})

test('completeTask refuses another session with a takeover hint; holder session can finish', () => {
  const { board, task } = boardWith()
  claimTask(board, task.id, 'alice', false, SESSION_A)
  assert.throws(() => completeTask(board, task.id, 'alice', { session: SESSION_B, evidence: 'e' }), (error) => {
    assert.equal(error.code, 'SESSION_HELD')
    assert.match(error.message, /takeover/)
    return true
  })
  completeTask(board, task.id, 'alice', { session: SESSION_A, evidence: 'e', version: 'v1' })
  assert.equal(task.status, 'done')
  assert.equal(task.holderSession, SESSION_A, 'completion keeps the historical holder session')
})

test('backfill completion clears holder and session tracking like the claim', () => {
  const { board, task } = boardWith()
  claimTask(board, task.id, 'alice', false, SESSION_A)
  completeTask(board, task.id, 'alice', { backfill: true, version: 'v9', evidence: '补记', session: SESSION_B })
  assert.equal(task.status, 'done')
  assert.equal(task.holder, null)
  assert.equal(task.holderSession, null)
})

test('releaseTask refuses another session; force releases and clears tracking', () => {
  const { board, task } = boardWith()
  claimTask(board, task.id, 'alice', false, SESSION_A)
  assert.throws(() => releaseTask(board, task.id, 'alice', false, SESSION_B), (error) => {
    assert.equal(error.code, 'SESSION_HELD')
    assert.match(error.message, /takeover|release --force/)
    return true
  })
  releaseTask(board, task.id, 'alice', true, SESSION_B)
  assert.equal(task.status, 'open')
  assert.equal(task.holder, null)
  assert.equal(task.holderSession, null)
})

test('batches never touch another session’s holds', () => {
  const board = emptyBoard('test')
  const a = createTask(board, { title: 'A', priority: 'P1' }, 'alice')
  const b = createTask(board, { title: 'B', priority: 'P1' }, 'alice')
  claimTask(board, a.id, 'alice', false, SESSION_A)
  const outcome = claimBatch(board, 'alice', null, 5, false, SESSION_B)
  assert.deepEqual(outcome.claimed, [b.id])
  assert.equal(board.tasks.find((entry) => entry.id === b.id).holderSession, SESSION_B)
  const released = releaseBatch(board, 'alice', null, SESSION_B)
  assert.deepEqual(released, [b.id], 'release_batch skips the other session’s hold')
  assert.equal(board.tasks.find((entry) => entry.id === a.id).holderSession, SESSION_A)
  assert.equal(board.tasks.find((entry) => entry.id === a.id).status, 'doing')
})

/* ------------------------------------------------------ presence basics */

test('heartbeat files round-trip and evidence assembles from available signals', () => {
  const id = 'session-eeeeeeee4444-4444-4444-4444-444444444444'
  assert.equal(readHeartbeat(id), null, 'no heartbeat before the first write')
  const record = touchHeartbeat(id, { command: 'task list' })
  assert.ok(record, 'touchHeartbeat writes under the isolated test home')
  assert.equal(readHeartbeat(id).lastCommand, 'task list')
  assert.ok(listHeartbeats().some((entry) => entry.id === id))
  const staleTask = { updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }
  const evidence = sessionEvidence({ sessionId: id, task: staleTask })
  assert.ok(evidence.heartbeat, 'heartbeat signal present')
  assert.ok(evidence.taskActivity, 'task activity signal present')
  assert.equal(evidence.freshest.source, 'ptask 心跳', 'freshest signal wins')
  assert.ok(evidence.freshestAgeMs < 60_000)
  assert.match(formatAge(90_000), /分钟前/)
  assert.match(formatAge(2 * 3600_000), /小时前/)
})

/* ------------------------------------------------------ service guards */

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-session-'))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('service: create/start stamp sessions; cross-session start/done/release give guided SESSION_HELD', async () => {
  await withRoot(async (root) => {
    const created = await act(root, CONFIG, { action: 'create', title: '跨会话防护验证', by: 'alice', session: SESSION_A }, 'alice')
    const id = created.task.id
    assert.equal(created.task.createdSession, SESSION_A)
    assert.equal(created.task.holderSession, SESSION_A, 'default ownership is stamped with the creating session')

    const started = await act(root, CONFIG, { action: 'start', id, by: 'alice', session: SESSION_A }, 'alice')
    assert.match(started.message, /已开始/)
    let state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((entry) => entry.id === id).holderSession, SESSION_A)

    const again = await act(root, CONFIG, { action: 'start', id, by: 'alice', session: SESSION_A }, 'alice')
    assert.match(again.message, /已在执行/, 'same-session re-start stays idempotent')

    await assert.rejects(
      act(root, CONFIG, { action: 'start', id, by: 'alice', session: SESSION_B }, 'alice'),
      (error) => {
        assert.equal(error.code, 'SESSION_HELD')
        assert.match(error.message, /aaaaaaaa/)
        assert.match(error.message, /ptask status --sessions/)
        assert.match(error.message, /ptask task start .* --takeover 接管/)
        assert.equal(error.data.heldBySession, SESSION_A)
        assert.ok(error.data.evidence, 'evidence travels with the error')
        return true
      },
    )
    await assert.rejects(
      act(root, CONFIG, { action: 'done', id, by: 'alice', session: SESSION_B, evidence: 'x' }, 'alice'),
      (error) => { assert.equal(error.code, 'SESSION_HELD'); assert.match(error.message, /takeover/); return true },
    )
    await assert.rejects(
      act(root, CONFIG, { action: 'release', id, by: 'alice', session: SESSION_B }, 'alice'),
      (error) => { assert.equal(error.code, 'SESSION_HELD'); assert.match(error.message, /takeover/); return true },
    )

    // Additive writes stay open across sessions (subagents report progress).
    const note = await act(root, CONFIG, { action: 'context_progress', id, text: '跨会话进度写回', by: 'alice', session: SESSION_A }, 'alice')
    assert.equal(note.ok, true)
  })
})

test('service: new tasks default to creator ownership, stay ready, and any unstarted task can be claimed without unlocking', async () => {
  await withRoot(async (root) => {
    const created = await act(root, CONFIG, { action: 'create', title: '默认归属', by: 'alice', person: 'alice', session: SESSION_A }, 'alice')
    const id = created.task.id
    assert.equal(created.task.status, 'open')
    assert.equal(created.task.holder, 'alice')
    assert.equal(created.task.holderSession, SESSION_A)
    assert.equal(created.task.createdSession, SESSION_A)
    let state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((entry) => entry.id === id).isReady, true, 'pre-assigned open task is still ready')

    // A different person, in a different session, claims directly. No release,
    // takeover or --force is involved, and ownership transfers to the claimer.
    const taken = await act(root, CONFIG, { action: 'start', id, by: 'bob', person: 'bob', session: SESSION_B }, 'bob')
    assert.equal(taken.task.status, 'doing')
    assert.equal(taken.task.holder, 'bob')
    assert.equal(taken.task.claimedBy, 'bob')
    assert.equal(taken.task.holderSession, SESSION_B)
    assert.equal(taken.task.createdBy, 'alice', 'original creator stays recorded')
    assert.equal(taken.task.createdSession, SESSION_A, 'original creating session stays recorded')
    await assert.rejects(
      act(root, CONFIG, { action: 'start', id, by: 'alice', person: 'alice', session: SESSION_A }, 'alice'),
      /./,
      'once started, another person can no longer silently take over',
    )

    // Same person, another session: the auto-assigned owner is only a default,
    // so that session may also claim an unstarted task directly.
    const second = await act(root, CONFIG, { action: 'create', title: '同人跨会话开放认领', by: 'alice', person: 'alice', session: SESSION_A }, 'alice')
    const claimed = await act(root, CONFIG, { action: 'start', id: second.task.id, by: 'alice', person: 'alice', session: SESSION_B }, 'alice')
    assert.equal(claimed.task.status, 'doing')
    assert.equal(claimed.task.holder, 'alice')
    assert.equal(claimed.task.holderSession, SESSION_B)
    assert.equal(claimed.task.createdSession, SESSION_A)
  })
})

test('service: takeover claims a gone session’s task without force and records evidence', async () => {
  await withNoFreshness(async () => {
    await withRoot(async (root) => {
      const created = await act(root, CONFIG, { action: 'create', title: '死会话遗留任务', by: 'alice', session: SESSION_A }, 'alice')
      const id = created.task.id
      await act(root, CONFIG, { action: 'start', id, by: 'alice', session: SESSION_A }, 'alice')

      const taken = await act(root, CONFIG, { action: 'takeover', id, by: 'alice', session: SESSION_B }, 'alice')
      assert.match(taken.message, /已接管/)
      assert.match(taken.message, /aaaaaaaa/)
      let state = await getState(root, CONFIG, {})
      assert.equal(state.board.tasks.find((entry) => entry.id === id).holderSession, SESSION_B)
      assert.equal(state.board.tasks.find((entry) => entry.id === id).status, 'doing')

      const log = await storeFor(root, CONFIG).readHistoryLog()
      const takeover = log.find((entry) => entry.action === 'takeover')
      assert.ok(takeover, 'history records the takeover action')
      assert.equal(takeover.session, SESSION_B)
      assert.equal(takeover.takeover.from, SESSION_A)
      assert.ok(takeover.takeover.evidence, 'presence evidence snapshot recorded')

      // The taker can now complete it; the old holder session cannot.
      const done = await act(root, CONFIG, { action: 'done', id, by: 'alice', session: SESSION_B, evidence: '接管后完成', version: 'v1' }, 'alice')
      assert.match(done.message, /已完成/)
    })
  })
})

test('service: takeover refuses a freshly active session and honors --force as fallback', async () => {
  await withRoot(async (root) => {
    const created = await act(root, CONFIG, { action: 'create', title: '活跃会话的任务', by: 'alice', session: SESSION_A }, 'alice')
    const id = created.task.id
    await act(root, CONFIG, { action: 'start', id, by: 'alice', session: SESSION_A }, 'alice')
    touchHeartbeat(SESSION_A, { command: 'task list' })

    await assert.rejects(
      act(root, CONFIG, { action: 'takeover', id, by: 'alice', session: SESSION_B }, 'alice'),
      (error) => {
        assert.equal(error.code, 'SESSION_HELD')
        assert.match(error.message, /活动新鲜/)
        assert.match(error.message, /--force/)
        assert.equal(error.data.heldBySession, SESSION_A)
        return true
      },
    )
    let state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((entry) => entry.id === id).holderSession, SESSION_A, 'refused takeover changes nothing')

    const forced = await act(root, CONFIG, { action: 'takeover', id, by: 'alice', session: SESSION_B, force: true }, 'alice')
    assert.match(forced.message, /已接管/)
    state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((entry) => entry.id === id).holderSession, SESSION_B)
  })
})

test('service: takeover never crosses people and never bypasses readiness', async () => {
  await withNoFreshness(async () => {
    await withRoot(async (root) => {
      const created = await act(root, CONFIG, { action: 'create', title: '别人的任务', by: 'alice', session: SESSION_A }, 'alice')
      const id = created.task.id
      await act(root, CONFIG, { action: 'start', id, by: 'alice', session: SESSION_A }, 'alice')
      await assert.rejects(
        act(root, CONFIG, { action: 'takeover', id, by: 'bob', session: SESSION_B }, 'bob'),
        (error) => { assert.equal(error.code, 'CONFLICT'); assert.match(error.message, /不同负责人/); return true },
      )

      const blocked = await act(root, CONFIG, { action: 'create', title: '有依赖的任务', by: 'alice', session: SESSION_A }, 'alice')
      const blocker = await act(root, CONFIG, { action: 'create', title: '前置任务', by: 'alice', session: SESSION_A }, 'alice')
      await act(root, CONFIG, { action: 'dep_add', id: blocked.task.id, dependsOn: blocker.task.id, by: 'alice', session: SESSION_A }, 'alice')
      await assert.rejects(
        act(root, CONFIG, { action: 'takeover', id: blocked.task.id, by: 'alice', session: SESSION_B }, 'alice'),
        (error) => { assert.equal(error.code, 'NOT_READY'); return true },
      )
    })
  })
})

test('service: takeover of a legacy doing task starts session tracking', async () => {
  await withNoFreshness(async () => {
    await withRoot(async (root) => {
      const created = await act(root, CONFIG, { action: 'create', title: '旧任务无会话记录', by: 'alice' }, 'alice')
      const id = created.task.id
      await act(root, CONFIG, { action: 'start', id, by: 'alice' }, 'alice')
      let state = await getState(root, CONFIG, {})
      assert.equal(state.board.tasks.find((entry) => entry.id === id).holderSession, null)
      const taken = await act(root, CONFIG, { action: 'takeover', id, by: 'alice', session: SESSION_B }, 'alice')
      assert.match(taken.message, /已认领/, 'same person, no recorded holder session: plain claim')
      state = await getState(root, CONFIG, {})
      assert.equal(state.board.tasks.find((entry) => entry.id === id).holderSession, SESSION_B)
    })
  })
})

test('service: create --claim pre-assignment stamps the holder session only for self', async () => {
  await withRoot(async (root) => {
    const mine = await act(root, CONFIG, { action: 'create', title: '建了就归自己', by: 'alice', holder: 'alice', session: SESSION_A }, 'alice')
    assert.equal(mine.task.holderSession, SESSION_A)
    const theirs = await act(root, CONFIG, { action: 'create', title: '指派给别人', by: 'alice', holder: 'bob', session: SESSION_A }, 'alice')
    assert.equal(theirs.task.holder, 'bob')
    assert.equal(theirs.task.holderSession, null, 'assigning to another person does not invent a holder session')
  })
})

/* ------------------------------------------------------------ CLI end */

test('CLI: whoami/session/sessions and the guided takeover flow end to end', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-session-cli-'))
  try {
    await mkdir(root, { recursive: true })
    const run = (args, session, extra = {}) =>
      spawnSync(process.execPath, [BIN, '--root', root, ...args], {
        cwd: root,
        env: testEnv({ PTASK_SESSION: session, PTASK_TAKEOVER_FRESH_MS: '0', ...extra }),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
      })
    const init = run(['init'], SESSION_A)
    assert.equal(init.status, 0, init.stderr)
    const who = JSON.parse(run(['whoami', '--json'], SESSION_A).stdout)
    assert.equal(who.session, SESSION_A)

    const created = JSON.parse(run(['create', '--title', 'CLI 跨会话', '--json'], SESSION_A).stdout)
    const id = created.task.id
    assert.equal(created.task.holderSession, SESSION_A, 'new task defaults to the creating session owner')
    assert.equal(run(['start', id], SESSION_A).status, 0)

    // Session B's start is a guided refusal: exit 11, holder named, next steps given.
    const clash = run(['start', id, '--json'], SESSION_B)
    assert.equal(clash.status, 11, `expected SESSION_HELD exit 11, got ${clash.status}: ${clash.stderr}${clash.stdout}`)
    // stderr can carry the Node 22 node:sqlite ExperimentalWarning alongside
    // the JSON error; pick the JSON document itself.
    const clashJson = JSON.parse(clash.stderr.split('\n').find((line) => line.trimStart().startsWith('{')))
    assert.equal(clashJson.code, 'SESSION_HELD')
    assert.equal(clashJson.data.heldBySession, SESSION_A)
    assert.match(clash.stderr, /aaaaaaaa/)
    assert.match(clash.stderr, /ptask status --sessions/)

    // Session B can inspect the occupant before deciding.
    const sessionInfo = JSON.parse(run(['session', 'aaaaaaaa', '--json'], SESSION_B).stdout)
    assert.equal(sessionInfo.session.id, SESSION_A, 'short code resolves to the full session id')
    assert.ok(sessionInfo.session.held.some((task) => task.id === id))
    assert.ok(sessionInfo.session.evidence.heartbeat, 'occupant heartbeat visible')
    const sessionsList = JSON.parse(run(['sessions', '--json'], SESSION_B).stdout)
    assert.ok(sessionsList.sessions.some((entry) => entry.session === SESSION_A))

    // A hold from a session that never ran the CLI (no heartbeat file): the
    // short code still resolves through the ledger's recorded session ids.
    const SESSION_C = 'session-cccccccc3333-3333-3333-3333-333333333333'
    const ghost = await act(root, CONFIG, { action: 'create', title: 'Ghost session task', by: 'alice', session: SESSION_C }, 'alice')
    await act(root, CONFIG, { action: 'start', id: ghost.task.id, by: 'alice', session: SESSION_C }, 'alice')
    const ghostInfo = JSON.parse(run(['session', 'cccccccc', '--json'], SESSION_B).stdout)
    assert.equal(ghostInfo.session.id, SESSION_C, 'short code resolves via ledger holderSession without a heartbeat')
    assert.ok(ghostInfo.session.held.some((task) => task.id === ghost.task.id))

    // Gone-session takeover needs no force flag.
    const taken = run(['takeover', id], SESSION_B)
    assert.equal(taken.status, 0, taken.stderr)
    assert.match(taken.stdout, /已接管/)

    const show = JSON.parse(run(['show', id, '--json', '--full'], SESSION_B).stdout)
    assert.equal(show.task.holderSession, SESSION_B)
    assert.ok(show.history.some((entry) => entry.action === 'takeover'))
    const list = JSON.parse(run(['task', 'list', '--json', '--status', 'doing'], SESSION_B).stdout)
    const row = list.tasks.find((entry) => entry.id === id)
    assert.equal(row.holderSession, SESSION_B, 'list view carries the holder session')

    // Freshness guard: a just-active occupant blocks takeover unless --force.
    const freshRoot = await mkdtemp(path.join(os.tmpdir(), 'ptask-session-cli-fresh-'))
    try {
      await mkdir(freshRoot, { recursive: true })
      const runFresh = (args, session) =>
        spawnSync(process.execPath, [BIN, '--root', freshRoot, ...args], {
          cwd: freshRoot,
          env: testEnv({ PTASK_SESSION: session }),
          encoding: 'utf8',
          windowsHide: true,
          timeout: 30_000,
        })
      runFresh(['init'], SESSION_A)
      const freshCreated = JSON.parse(runFresh(['create', '--title', '活跃任务', '--json'], SESSION_A).stdout)
      const freshId = freshCreated.task.id
      runFresh(['start', freshId], SESSION_A)
      const refused = runFresh(['takeover', freshId], SESSION_B)
      assert.equal(refused.status, 11, `expected freshness refusal, got ${refused.status}: ${refused.stderr}`)
      assert.match(refused.stderr, /活动新鲜/)
      const forced = runFresh(['takeover', freshId, '--force'], SESSION_B)
      assert.equal(forced.status, 0, forced.stderr)
      assert.match(forced.stdout, /已接管/)
    } finally {
      await rm(freshRoot, { recursive: true, force: true })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
