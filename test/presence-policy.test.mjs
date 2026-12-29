import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { evaluatePresence, touchHeartbeat } from '../lib/presence.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const SESSION = 'session-aaaaaaaabbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

test('unified presence policy: active within window, stale after window, no signal is not active', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ptask-presence-'))
  try {
    const env = { PTASK_PRESENCE_DIR: dir }
    const now = Date.now()
    assert.equal(evaluatePresence({ sessionId: SESSION, windowMs: 60000, env, nowMs: now }).active, false, 'no signal -> not active')
    touchHeartbeat(SESSION, { command: 'note' }, env)
    const fresh = evaluatePresence({ sessionId: SESSION, windowMs: 60000, env, nowMs: now + 1000 })
    assert.equal(fresh.active, true)
    assert.equal(fresh.evidence.heartbeat.lastCommand, 'note')
    const stale = evaluatePresence({ sessionId: SESSION, windowMs: 60000, env, nowMs: now + 120000 })
    assert.equal(stale.active, false, 'heartbeat older than the window is not active')
    assert.ok(stale.evidence.freshestAgeMs > 60000)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('ptask ping renews only the session heartbeat and reports it in JSON', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-ping-'))
  try {
    const run = (args, extra = {}) =>
      spawnSync(process.execPath, [BIN, '--root', root, ...args], {
        cwd: root,
        env: testEnv({ PTASK_DAEMON: '0', PTASK_SESSION: SESSION, ...extra }),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
      })
    assert.equal(run(['init']).status, 0)
    const pinged = run(['ping', '--json'])
    assert.equal(pinged.status, 0, pinged.stderr)
    const payload = JSON.parse(pinged.stdout)
    assert.equal(payload.ok, true)
    assert.equal(payload.action, 'ping')
    assert.equal(payload.session, SESSION)
    assert.equal(payload.heartbeat.lastCommand, 'ping')
    assert.ok(Date.parse(payload.heartbeat.lastSeenAt) > 0)
    assert.equal(JSON.parse(run(['session', 'aaaaaaaa', '--json']).stdout).session.id, SESSION, 'heartbeat written under the session id is resolvable')

    const noSession = run(['ping', '--json'], { PTASK_SESSION: '', DSH_SESSION_ID: '' })
    assert.equal(noSession.status, 0, noSession.stderr)
    assert.equal(JSON.parse(noSession.stdout).heartbeat, null)
    assert.match(JSON.parse(noSession.stdout).message, /没有会话标识/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
