import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'
import { DETAIL_CODE_STAMP, probeDetailService } from '../lib/detail-server.js'
import { persistDetailPort } from '../lib/global-config.js'

const REPO_ROOT = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)))

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }

async function health(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => { if (!settled) { settled = true; resolve(value) } }
    let request
    try {
      request = http.get({ host: '127.0.0.1', port, path: '/api/health', agent: false, timeout: timeoutMs, headers: { Host: `127.0.0.1:${port}`, Accept: 'application/json', Connection: 'close' } }, (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => { body += chunk })
        response.on('end', () => {
          try { finish(response.statusCode === 200 ? JSON.parse(body) : null) } catch { finish(null) }
        })
        response.on('error', () => finish(null))
      })
    } catch {
      finish(null)
      return
    }
    request.on('timeout', () => { request.destroy(); finish(null) })
    request.on('error', () => finish(null))
  })
}

async function waitHealth(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const data = await health(port)
    if (data) return data
    if (Date.now() >= deadline) return null
    await sleep(60)
  }
}

function killPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return
  try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ }
}

function spawnOldStampServer(port, home) {
  const moduleUrl = pathToFileURL(path.join(REPO_ROOT, 'lib', 'detail-server.js')).href
  const code = `import { startDetailServer } from ${JSON.stringify(moduleUrl)}; await startDetailServer({ home: process.argv[1], port: Number(process.argv[2]), codeStamp: 'old-stamp-for-test' }); setInterval(() => {}, 1000);`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, home, String(port)], {
    env: { ...process.env, HOME: home, USERPROFILE: home, PTASK_DETAIL_FALLBACK: '0' },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  return child
}

/** An old-code detail service that answers /api/health, but slower than the first probe timeout. */
function spawnSlowOldStampServer(port) {
  const code = `import http from 'node:http'; const port = Number(process.argv[1]); http.createServer((req, res) => { setTimeout(() => { const body = JSON.stringify({ ok: true, service: 'ptask-detail', version: '0.1.0', pid: process.pid, port, codeStamp: 'old-stamp-for-test' }); res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }); res.end(body); }, 1000); }).listen(port, '127.0.0.1'); setInterval(() => {}, 1000);`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, String(port)], {
    env: { ...process.env, PTASK_DETAIL_FALLBACK: '0' },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  return child
}

/**
 * A hung, own `detail serve` process: command line is our CLI, it holds the port
 * with a TCP listener, and never answers HTTP (simulates a stalled old server).
 */
function spawnStalledOwnListener(port) {
  const cliEntry = path.join(REPO_ROOT, 'bin', 'ptask.mjs')
  const code = `const net = require('node:net'); const port = Number(process.argv[process.argv.length - 1]); net.createServer(() => {}).listen(port, '127.0.0.1'); setInterval(() => {}, 1000);`
  const child = spawn(process.execPath, ['-e', code, cliEntry, 'detail', 'serve', '--port', String(port)], {
    env: { ...process.env, PTASK_DETAIL_FALLBACK: '0' },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  return child
}

async function waitListening(port, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const ok = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      const done = (value) => { try { socket.destroy() } catch { /* ignore */ } resolve(value) }
      socket.setTimeout(300, () => done(false))
      socket.once('connect', () => done(true))
      socket.once('error', () => done(false))
    })
    if (ok) return true
    if (Date.now() >= deadline) return false
    await sleep(60)
  }
}

function startForeignServer(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      socket.on('error', () => {})
      socket.once('data', () => {
        const body = '{"ok":true,"service":"not-ptask"}'
        socket.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
      })
    })
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

test('detail service lifecycle: persisted port is reused, stale-code process is auto-restarted on the same port, occupied port falls back and persists', async () => {
  const world = await makeWorld()
  const pids = new Set()
  let foreign = null
  try {
    const root = await initProject(world, 'detail-lifecycle')
    ok(runCli(world, root, ['create', '--title', '详情服务端口验收', '--json']), 'create task')
    const portA = await freePort()
    await persistDetailPort(portA, { home: world.home })
    assert.equal((await readRegistry(world)).port, portA, 'persisted port record starts at portA')

    // 1) Fresh start: no service -> starts on the persisted port with current code and persists it.
    const first = ok(runCli(world, root, ['detail', 'link', 'T-0001', '--json']), 'first detail link')
    assert.equal(first.port, portA)
    assert.equal(first.serviceStarted, true)
    assert.match(first.url, new RegExp(`:${portA}/detail\\?id=`))
    let h = await waitHealth(portA)
    assert.ok(h, 'service healthy on persisted port')
    assert.equal(h.service, 'ptask-detail')
    assert.equal(h.codeStamp, DETAIL_CODE_STAMP, 'fresh service runs current code')
    assert.ok(h.pid !== process.pid)
    pids.add(h.pid)
    assert.equal((await readRegistry(world)).port, portA, 'persisted record matches listening port')

    // 2) Same-code service is reused without restart; status reports port == persisted record and fresh code.
    const second = ok(runCli(world, root, ['detail', 'link', 'T-0001', '--json']), 'second detail link')
    assert.equal(second.port, portA)
    assert.equal(second.serviceStarted, false)
    const status = ok(runCli(world, root, ['detail', 'status', '--json']), 'detail status')
    assert.equal(status.running, true)
    assert.equal(status.port, portA)
    assert.equal(status.codeStale, false)
    assert.equal(status.serviceCodeStamp, DETAIL_CODE_STAMP)
    assert.equal(status.port, (await readRegistry(world)).port, 'status port equals persisted record')

    // 3) Simulate a leftover OLD-CODE resident process on the persisted port (startup/upgrade case).
    killPid(h.pid)
    for (let i = 0; i < 40; i++) { if (!(await health(portA))) break; await sleep(50) }
    spawnOldStampServer(portA, world.home)
    const old = await waitHealth(portA)
    assert.ok(old && old.codeStamp === 'old-stamp-for-test', 'old-code service is listening on the persisted port')
    pids.add(old.pid)
    const restarted = ok(runCli(world, root, ['detail', 'link', 'T-0001', '--json']), 'detail link after upgrade')
    assert.equal(restarted.port, portA, 'restart reuses the persisted port when it is free')
    assert.equal(restarted.serviceRestarted, true, 'old-code process was detected and restarted')
    const fresh = await waitHealth(portA)
    assert.ok(fresh)
    assert.notEqual(fresh.pid, old.pid, 'a new process now serves the port')
    assert.equal(fresh.codeStamp, DETAIL_CODE_STAMP, 'restarted service runs the current installed code')
    assert.equal(fresh.port, portA)
    pids.add(fresh.pid)
    assert.equal((await readRegistry(world)).port, portA, 'port and persisted record still match after restart')
    const statusAfterRestart = ok(runCli(world, root, ['detail', 'status', '--json']), 'status after restart')
    assert.equal(statusAfterRestart.port, portA)
    assert.equal(statusAfterRestart.codeStale, false)
    assert.equal(statusAfterRestart.service.pid, fresh.pid)

    // 4) Persisted port is occupied by ANOTHER program: pick an available port, persist it, and use it in links.
    killPid(fresh.pid)
    for (let i = 0; i < 40; i++) { if (!(await health(portA))) break; await sleep(50) }
    foreign = await startForeignServer(portA)
    const moved = ok(runCli(world, root, ['detail', 'link', 'T-0001', '--json']), 'detail link with occupied persisted port')
    assert.notEqual(moved.port, portA, 'fallback chooses another port instead of failing')
    assert.equal(moved.portChanged, true)
    assert.equal(moved.serviceStarted, true)
    assert.match(moved.url, new RegExp(`:${moved.port}/detail\\?id=`))
    const persistedAfterMove = (await readRegistry(world)).port
    assert.equal(persistedAfterMove, moved.port, 'persisted record updated to the actual fallback port')
    const onNewPort = await waitHealth(moved.port)
    assert.ok(onNewPort && onNewPort.codeStamp === DETAIL_CODE_STAMP)
    pids.add(onNewPort.pid)
    assert.equal(onNewPort.port, moved.port)

    // 5) Subsequent status/start reuse the NEW persisted port (not the old occupied one).
    const statusMoved = ok(runCli(world, root, ['detail', 'status', '--json']), 'status after fallback')
    assert.equal(statusMoved.running, true)
    assert.equal(statusMoved.port, moved.port)
    assert.equal(statusMoved.port, persistedAfterMove)
    assert.equal(statusMoved.codeStale, false)
    const reused = ok(runCli(world, root, ['detail', 'link', 'T-0001', '--json']), 'detail link reuses moved persisted port')
    assert.equal(reused.port, moved.port)
    assert.equal(reused.serviceStarted, false, 'existing current-code service on the newly persisted port is reused')
    // The probe helper agrees the service is current.
    const probe = await probeDetailService(moved.port)
    assert.equal(probe.state, 'running')
    assert.equal(probe.service.codeStamp, DETAIL_CODE_STAMP)
  } finally {
    if (foreign) await new Promise((resolve) => foreign.close(resolve))
    for (const pid of pids) killPid(pid)
    await sleep(120)
    await cleanupWorld(world)
  }
})

test('warm-up after a project command starts on the persisted port and auto-restarts a stale-code resident service on that same port', async () => {
  const { warmDetailService } = await import('../lib/cli/detail.mjs')
  const world = await makeWorld()
  const savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  const pids = new Set()
  try {
    process.env.HOME = world.home
    process.env.USERPROFILE = world.home
    const root = await initProject(world, 'detail-warm')
    ok(runCli(world, root, ['create', '--title', '预热验收', '--json']), 'create task')
    const portA = await freePort()
    await persistDetailPort(portA, { home: world.home })

    const started = await warmDetailService({ home: world.home, env: {} })
    assert.equal(started.state, 'running')
    assert.equal(started.started, true)
    assert.equal(started.port, portA)
    const h = await waitHealth(portA)
    assert.ok(h && h.codeStamp === DETAIL_CODE_STAMP && h.port === portA)
    pids.add(h.pid)
    assert.equal((await readRegistry(world)).port, portA)

    const reused = await warmDetailService({ home: world.home, env: {} })
    assert.equal(reused.state, 'running')
    assert.equal(reused.started, false)
    assert.equal(reused.port, portA)

    // Stale-code resident process on the persisted port -> warm-up restarts it in place.
    killPid(h.pid)
    for (let i = 0; i < 40; i++) { if (!(await health(portA))) break; await sleep(50) }
    spawnOldStampServer(portA, world.home)
    const old = await waitHealth(portA)
    assert.ok(old && old.codeStamp === 'old-stamp-for-test')
    pids.add(old.pid)
    const refreshed = await warmDetailService({ home: world.home, env: {} })
    assert.equal(refreshed.state, 'running')
    assert.equal(refreshed.port, portA)
    assert.equal(refreshed.restarted, true)
    const fresh = await waitHealth(portA)
    assert.ok(fresh && fresh.codeStamp === DETAIL_CODE_STAMP && fresh.pid !== old.pid)
    pids.add(fresh.pid)
    assert.equal((await readRegistry(world)).port, fresh.port, 'persisted port equals the restarted service port')
  } finally {
    for (const pid of pids) killPid(pid)
    await sleep(120)
    if (savedEnv.HOME === undefined) delete process.env.HOME; else process.env.HOME = savedEnv.HOME
    if (savedEnv.USERPROFILE === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = savedEnv.USERPROFILE
    await cleanupWorld(world)
  }
})

test('a slow or stalled own detail service on the persisted port is evicted and restarted on that SAME port (no port drift)', async () => {
  const world = await makeWorld()
  const pids = new Set()
  try {
    const root = await initProject(world, 'detail-no-drift')
    ok(runCli(world, root, ['create', '--title', '端口不漂移验收', '--json']), 'create task')
    const portA = await freePort()
    await persistDetailPort(portA, { home: world.home })

    // 1) Old-code service is slow to answer health (1000ms > first 700ms probe): it must be restarted in place.
    const slow = spawnSlowOldStampServer(portA)
    pids.add(slow.pid)
    assert.equal(await waitListening(portA), true, 'slow old-code server is listening')
    const restarted = ok(runCli(world, root, ['detail', 'link', 'T-0001', '--json']), 'detail link while old health is slow')
    assert.equal(restarted.port, portA, 'a slow health reply must not move the persisted port')
    assert.notEqual(restarted.portChanged, true, 'no fallback port change is reported')
    assert.equal(restarted.serviceRestarted, true, 'the slow old-code process was recognized and restarted')
    const fresh = await waitHealth(portA)
    assert.ok(fresh && fresh.codeStamp === DETAIL_CODE_STAMP && fresh.port === portA)
    assert.notEqual(fresh.pid, slow.pid)
    pids.add(fresh.pid)
    assert.equal((await readRegistry(world)).port, portA)

    // 2) Own detail process is completely stalled (holds the port, no HTTP reply): evict it and reuse the SAME port.
    killPid(fresh.pid)
    for (let i = 0; i < 40; i++) { if ((await probeDetailService(portA, { timeoutMs: 200 })).state === 'closed') break; await sleep(50) }
    const stalled = spawnStalledOwnListener(portA)
    pids.add(stalled.pid)
    assert.equal(await waitListening(portA), true, 'stalled own listener holds the persisted port')
    assert.equal((await probeDetailService(portA, { timeoutMs: 500 })).state, 'occupied', 'stalled listener does not answer health')
    const revived = ok(runCli(world, root, ['detail', 'link', 'T-0001', '--json']), 'detail link while own listener is stalled')
    assert.equal(revived.port, portA, 'a stalled own detail process is evicted, not bypassed with a new port')
    assert.notEqual(revived.portChanged, true, 'no fallback port change is reported')
    assert.equal(revived.serviceStarted, true)
    assert.match(revived.url, new RegExp(`:${portA}/detail\\?id=`))
    const after = await waitHealth(portA)
    assert.ok(after && after.codeStamp === DETAIL_CODE_STAMP && after.port === portA)
    assert.notEqual(after.pid, stalled.pid, 'the stalled process was replaced')
    pids.add(after.pid)
    assert.equal((await readRegistry(world)).port, portA, 'persisted port never changed')
    const status = ok(runCli(world, root, ['detail', 'status', '--json']), 'detail status after recovery')
    assert.equal(status.running, true)
    assert.equal(status.port, portA)
    assert.equal(status.codeStale, false)
  } finally {
    for (const pid of pids) killPid(pid)
    await sleep(160)
    await cleanupWorld(world)
  }
})

test('progress-link fast path reuses a healthy detail service even when its code stamp differs from the Host module', async () => {
  const { prepareDetailLinks } = await import('../lib/cli/detail.mjs')
  const { configFor } = await import('../lib/config.js')
  const world = await makeWorld()
  const savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  const pids = new Set()
  try {
    process.env.HOME = world.home
    process.env.USERPROFILE = world.home
    const root = await initProject(world, 'detail-fastpath')
    const port = await freePort()
    await persistDetailPort(port, { home: world.home })
    spawnOldStampServer(port, world.home)
    const old = await waitHealth(port)
    assert.ok(old && old.codeStamp === 'old-stamp-for-test', 'an old-stamp detail service is listening')
    pids.add(old.pid)
    const startedAt = Date.now()
    const detail = await prepareDetailLinks(root, configFor(root, {}), 'detail-fastpath')
    const elapsed = Date.now() - startedAt
    assert.equal(detail.available, true)
    assert.equal(detail.port, port)
    assert.equal(detail.reused, true, 'the running service is returned via the fast path')
    assert.match(detail.origin, new RegExp(`:${port}$`))
    const after = await waitHealth(port)
    assert.ok(after)
    assert.equal(after.pid, old.pid, 'a healthy service is reused, not killed/restarted for a stale Host code stamp')
    assert.equal(after.codeStamp, 'old-stamp-for-test')
    assert.ok(elapsed < 2000, `fast path must not wait on a restart loop (${elapsed}ms)`)
  } finally {
    for (const pid of pids) killPid(pid)
    await sleep(160)
    process.env.HOME = savedEnv.HOME
    process.env.USERPROFILE = savedEnv.USERPROFILE
    await cleanupWorld(world)
  }
})
