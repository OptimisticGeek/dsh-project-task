/**
 * R16 route A (boss-approved): the detail service's two restricted localhost
 * write endpoints — POST /api/boss-instruction (append one instruction line)
 * and POST /api/task-action (run the guarded `unblock`, i.e. the boss
 * quick-authorizing a blocked task, through the same service.act() path the
 * CLI uses).
 *
 * Guards verified here: method gate (GET on a write path -> 405), cross-site
 * POST -> 403, input validation (empty text / bad id / bad action -> 400), the
 * instruction actually lands in BOSS-INBOX.md, and the unblock really clears
 * the blocked state via the guarded path.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { startDetailServer } from '../lib/detail-server.js'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

test('R16: restricted write endpoints append boss instructions and run the guarded unblock', async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  let started = null
  try {
    const root = await initProject(world, 'write-routes')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    const created = JSON.parse(runCli(world, root, ['create', '--title', '待授权任务', '--json']).stdout)
    const id = created.task.id
    assert.equal(runCli(world, root, ['start', id]).status, 0)
    assert.equal(runCli(world, root, ['block', id, '--reason', '等老板拍板']).status, 0)

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const base = `http://127.0.0.1:${port}`
    const post = (pathname, body, headers = {}) =>
      fetch(base + pathname, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

    // Method gate: a GET on a write path is not allowed.
    assert.equal((await fetch(base + '/api/boss-instruction')).status, 405)
    // Cross-site POST is refused even though it is loopback.
    assert.equal((await post('/api/boss-instruction', { projectId, text: 'x' }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
    // Empty / whitespace instruction is refused.
    assert.equal((await post('/api/boss-instruction', { projectId, text: '   ' })).status, 400)

    // A valid instruction lands in the project's BOSS-INBOX.md.
    const okRes = await post('/api/boss-instruction', { projectId, text: '加急：检查导出功能' })
    assert.equal(okRes.status, 200)
    assert.equal((await okRes.json()).ok, true)
    const inbox = await readFile(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), 'utf8')
    assert.match(inbox, /加急：检查导出功能/)

    // The guarded unblock clears the blocked state (via service.act()).
    const unblock = await post('/api/task-action', { projectId, id, action: 'unblock' })
    assert.equal(unblock.status, 200, await unblock.text())
    const shown = JSON.parse(runCli(world, root, ['show', id, '--json']).stdout)
    assert.notEqual(shown.task.status, 'blocked', 'unblock clears the blocked state')

    // Bad action / bad task id are refused.
    assert.equal((await post('/api/task-action', { projectId, id, action: 'drop-database' })).status, 400)
    assert.equal((await post('/api/task-action', { projectId, id: 'nope', action: 'unblock' })).status, 400)
  } finally {
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})