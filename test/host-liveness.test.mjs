import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { testEnv } from '../test-support/home.mjs'
import { evaluatePresence, formatEvidence, hostLiveness, touchHeartbeat } from '../lib/presence.js'
import { apply } from '../index.js'

const SESSION_A = 'session-aaaaaaaa1234-1234-1234-1234-123412341234'
const SESSION_B = 'session-bbbbbbbb5678-5678-5678-5678-567812345678'

test('host liveness snapshot is authoritative when the host pid is alive, and falls back otherwise', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ptask-host-live-'))
  const presenceDir = path.join(dir, 'sessions')
  const file = path.join(dir, 'host-agents.json')
  try {
    const env = { PTASK_PRESENCE_DIR: presenceDir, PTASK_HOST_AGENTS_FILE: file }
    await writeFile(file, JSON.stringify({ version: 1, hostPid: process.pid, updatedAt: new Date().toISOString(), agents: [SESSION_A] }), 'utf8')
    const host = hostLiveness(env)
    assert.equal(host.authoritative, true)
    assert.equal(host.agents.has(SESSION_A), true)

    // A listed session is alive even with zero heuristic signals.
    const listed = evaluatePresence({ sessionId: SESSION_A, windowMs: 60000, env })
    assert.equal(listed.authoritative, true)
    assert.equal(listed.active, true)
    assert.equal(listed.evidence.host.alive, true)
    assert.match(formatEvidence(listed.evidence), /宿主存活登记：活跃/)

    // A session absent from the host snapshot is gone even if a heartbeat file is fresh.
    touchHeartbeat(SESSION_B, { command: 'note' }, env)
    const absent = evaluatePresence({ sessionId: SESSION_B, windowMs: 60000, env })
    assert.equal(absent.authoritative, true)
    assert.equal(absent.active, false, 'authoritative host membership overrides a fresh heuristic signal')
    assert.match(formatEvidence(absent.evidence), /宿主存活登记：不在运行/)

    // Dead host pid -> snapshot ignored, heuristic evaluation applies again.
    await writeFile(file, JSON.stringify({ version: 1, hostPid: 999999, agents: [SESSION_A] }), 'utf8')
    assert.equal(hostLiveness(env), null)
    const fallback = evaluatePresence({ sessionId: SESSION_B, windowMs: 60000, env })
    assert.equal(fallback.authoritative, false)
    assert.equal(fallback.active, true, 'fresh heartbeat still protects when no authoritative host is reachable')
    const fallbackA = evaluatePresence({ sessionId: SESSION_A, windowMs: 60000, env })
    assert.equal(fallbackA.active, false, 'no signals and no authoritative host -> not active')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('plugin host publishes live agents on agent/created and removes them on agent/disposed', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ptask-host-publish-'))
  const file = path.join(dir, 'host-agents.json')
  const previous = process.env.PTASK_HOST_AGENTS_FILE
  process.env.PTASK_HOST_AGENTS_FILE = file
  try {
    const handlers = new Map()
    const ctx = {
      inject: () => {},
      on: (name, fn) => { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn) },
      effect: () => () => {},
      get: () => undefined,
      logger: { warn: () => {} },
    }
    apply(ctx, {})
    const agent = { id: 'agent-1', session: { header: { id: SESSION_A } }, ctx: { effect: () => () => {}, get: () => undefined } }
    for (const fn of handlers.get('agent/created') || []) fn({ agent, source: 'new' })
    let snapshot = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(snapshot.hostPid, process.pid)
    assert.deepEqual(snapshot.agents, ['agent-1', SESSION_A])
    for (const fn of handlers.get('agent/disposed') || []) fn({ agent })
    snapshot = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(snapshot.agents, [])
  } finally {
    if (previous === undefined) delete process.env.PTASK_HOST_AGENTS_FILE
    else process.env.PTASK_HOST_AGENTS_FILE = previous
    await rm(dir, { recursive: true, force: true })
  }
})