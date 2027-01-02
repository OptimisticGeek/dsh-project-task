import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquireLock, inspectLock, tryAcquireLockSync, releaseAllHeldLocksSync } from '../lib/lock.js'

function tmpdir(tag) {
  return mkdtempSync(path.join(os.tmpdir(), `ptask-lock-${tag}-`))
}

test('acquire records pid/token/session and release validates the token', async () => {
  const dir = tmpdir('basic')
  const lockPath = path.join(dir, 'a.lock')
  try {
    const rel = await acquireLock(lockPath, { session: 'session-abc', holder: 'tester', timeoutMs: 500 })
    const info = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.equal(info.pid, process.pid)
    assert.equal(info.session, 'session-abc')
    assert.equal(info.holder, 'tester')
    assert.match(info.token, /^[0-9a-f]{24}$/)
    assert.equal(inspectLock(lockPath).stale, false)
    const out = await rel()
    assert.equal(out.released, true)
    assert.equal(inspectLock(lockPath).exists, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('wrong-token release fails and never deletes a lock owned by someone else', async () => {
  const dir = tmpdir('token')
  const lockPath = path.join(dir, 'a.lock')
  try {
    const rel = await acquireLock(lockPath, { session: 'session-owner', timeoutMs: 500 })
    const foreignToken = 'token-not-mine'
    writeFileSync(lockPath, JSON.stringify({ ...JSON.parse(readFileSync(lockPath, 'utf8')), token: foreignToken }), 'utf8')
    await assert.rejects(() => rel(), (error) => {
      assert.equal(error.code, 'TOKEN_MISMATCH')
      assert.equal(error.data.retryable, false)
      return true
    })
    assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).token, foreignToken, 'foreign lock stays intact')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dead PID lock is reclaimed on acquire', async () => {
  const dir = tmpdir('dead')
  const lockPath = path.join(dir, 'a.lock')
  try {
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'dead-token', acquiredAt: new Date().toISOString(), at: new Date().toISOString() }), 'utf8')
    const inspected = inspectLock(lockPath)
    assert.equal(inspected.stale, true)
    assert.equal(inspected.reason, 'pid-dead')
    const rel = await acquireLock(lockPath, { timeoutMs: 200 })
    const info = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.notEqual(info.token, 'dead-token')
    assert.equal(info.pid, process.pid)
    await rel()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('session heartbeat timeout reclaims a live-PID lock; fresh heartbeat is never stolen', async () => {
  const dir = tmpdir('hb')
  const presence = path.join(dir, 'presence')
  const lockPath = path.join(dir, 'a.lock')
  const env = { ...process.env, PTASK_PRESENCE_DIR: presence }
  try {
    mkdirSync(presence, { recursive: true })
    const session = 'session-hb-test'
    writeFileSync(path.join(presence, `${session}.json`), JSON.stringify({ id: session, lastSeenAt: new Date(Date.now() - 3_600_000).toISOString() }), 'utf8')
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'old-token', session, acquiredAt: new Date().toISOString() }), 'utf8')
    const inspected = inspectLock(lockPath, { heartbeatStaleMs: 60_000, env })
    assert.equal(inspected.stale, true)
    assert.equal(inspected.reason, 'heartbeat-timeout')
    const rel = await acquireLock(lockPath, { timeoutMs: 200, heartbeatStaleMs: 60_000, env })
    assert.equal(inspectLock(lockPath, { env }).stale, false)
    await rel()
    // Fresh heartbeat + very small staleMs: age alone must not steal a live owner's lock.
    writeFileSync(path.join(presence, `${session}.json`), JSON.stringify({ id: session, lastSeenAt: new Date().toISOString() }), 'utf8')
    const held = await acquireLock(lockPath, { timeoutMs: 200, session, heartbeatMs: 60_000, env })
    await assert.rejects(() => acquireLock(lockPath, { timeoutMs: 60, staleMs: 1, heartbeatStaleMs: 60_000, env }), (error) => error.code === 'CONFLICT')
    await held()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('timeout CONFLICT carries retryable/retryAfterMs/holder/hint', async () => {
  const dir = tmpdir('timeout')
  const lockPath = path.join(dir, 'a.lock')
  try {
    const held = await acquireLock(lockPath, { session: 'session-holder', holder: 'holder', timeoutMs: 200 })
    const started = Date.now()
    await assert.rejects(() => acquireLock(lockPath, { timeoutMs: 120, retryMs: 20, label: '测试锁被占用' }), (error) => {
      assert.equal(error.code, 'CONFLICT')
      assert.match(error.message, /测试锁被占用/)
      assert.equal(error.data.retryable, true)
      assert.ok(error.data.retryAfterMs > 0)
      assert.equal(error.data.holder.pid, process.pid)
      assert.equal(error.data.holder.session, 'session-holder')
      assert.ok(typeof error.data.hint === 'string' && error.data.hint.includes('doctor'))
      return true
    })
    assert.ok(Date.now() - started >= 100, 'waited until the deadline')
    await held()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('async wait yields to the event loop (no blocking sleep) and recovers after release', async () => {
  const dir = tmpdir('async')
  const lockPath = path.join(dir, 'a.lock')
  try {
    const held = await acquireLock(lockPath, { timeoutMs: 100 })
    let ticks = 0
    const ticker = setInterval(() => { ticks += 1 }, 10)
    const waiting = acquireLock(lockPath, { timeoutMs: 3_000, retryMs: 10, maxRetryMs: 40 })
    await new Promise((resolve) => setTimeout(resolve, 80))
    await held()
    const rel = await waiting
    clearInterval(ticker)
    assert.ok(ticks >= 3, `event loop stayed responsive during lock wait (ticks=${ticks})`)
    await rel()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tryAcquireLockSync is non-blocking and releaseAllHeldLocksSync frees held locks', async () => {
  const dir = tmpdir('sync')
  const lockPath = path.join(dir, 'a.lock')
  try {
    const first = tryAcquireLockSync(lockPath, { timeoutMs: 0 })
    assert.ok(first)
    const second = tryAcquireLockSync(lockPath, { timeoutMs: 0 })
    assert.equal(second, null)
    const released = releaseAllHeldLocksSync()
    assert.ok(released.some((entry) => entry.released === true))
    assert.equal(inspectLock(lockPath).exists, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('T-0606: lock holder records session and renews the presence heartbeat while held', async () => {
  const dir = tmpdir('hb-renew')
  const presence = path.join(dir, 'presence')
  const lockPath = path.join(dir, 'a.lock')
  const env = { ...process.env, PTASK_PRESENCE_DIR: presence }
  try {
    const { readHeartbeat, touchHeartbeat } = await import('../lib/presence.js')
    const session = 'session-lock-holder'
    touchHeartbeat(session, { command: 'before' }, env)
    const before = readHeartbeat(session, env)
    const rel = await acquireLock(lockPath, { session, holder: 'tester', timeoutMs: 300, heartbeatMs: 30, env })
    const info = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.equal(info.session, session, 'session recorded on the lock')
    await new Promise((resolve) => setTimeout(resolve, 130))
    const after = readHeartbeat(session, env)
    assert.ok(Date.parse(after.lastSeenAt) >= Date.parse(before.lastSeenAt), 'heartbeat stays fresh while held')
    assert.equal(after.lastCommand, 'lock', 'heartbeat renewal is attributed to the lock holder')
    await rel()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('released tombstone with a live pid is reclaimable immediately and taken over in place', async () => {
  const dir = tmpdir('tombstone')
  const lockPath = path.join(dir, 'a.lock')
  try {
    // Simulates a holder whose unlink failed: the PID is still alive, but the
    // record is marked released, so it must not block subsequent writers.
    writeFileSync(lockPath, JSON.stringify({
      pid: process.pid, token: 'dead-token', session: null, holder: 'old', acquiredAt: new Date().toISOString(), released: true,
    }), 'utf8')
    const inspected = inspectLock(lockPath)
    assert.equal(inspected.stale, true)
    assert.equal(inspected.reason, 'released')
    const rel = await acquireLock(lockPath, { timeoutMs: 500, staleMs: 10_000 })
    const info = JSON.parse(readFileSync(lockPath, 'utf8'))
    assert.notEqual(info.token, 'dead-token')
    assert.equal(info.released, undefined)
    const out = await rel()
    assert.equal(out.released, true)
    assert.equal(inspectLock(lockPath).exists, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
