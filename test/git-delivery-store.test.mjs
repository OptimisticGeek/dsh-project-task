import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { readGitRepoState, readGitTaskState, readGitTaskStates, saveGitRepoState, saveGitTaskState } from '../lib/database.js'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

test('git delivery snapshots persist in SQLite and detail projection reads them without inspecting git', async () => {
  const world = await makeWorld()
  let server = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-delivery-store')
    const created = runCli(world, root, ['create', '--title', '交付去向投影', '--by', 'tester', '--json'])
    assert.equal(created.status, 0, created.stderr)
    const taskId = JSON.parse(created.stdout).task.id
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    assert.equal(readGitRepoState(root), null)
    assert.equal(readGitTaskState(root, taskId), null)

    const scannedAt = '2026-12-25T09:00:00.000Z'
    const checkedAt = '2026-12-25T09:00:01.000Z'
    saveGitRepoState(root, {
      repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt,
      error: null, fingerprint: 'tips-1', branches: [{ name: 'feature/x', tip: 'abc' }],
    })
    saveGitTaskState(root, taskId, {
      deliveredCommit: 'a'.repeat(40), state: 'tracked', localMainContains: false, remoteMainContains: false,
      mainRef: 'refs/heads/main', remoteRef: 'refs/remotes/origin/main', sourceBranch: 'feature/x',
      sourceTipSha: 'b'.repeat(40), sourceTipAt: '2026-12-25T08:55:00.000Z',
      activeBranches: ['origin/feature/x'], evidence: { activeWindowDays: 14, candidates: 30 },
      reason: 'contained in active branch feature/x', fingerprint: 'fp-1', checkedAt,
      riskSince: null, alertTaskId: null,
    })
    let repo = readGitRepoState(root)
    assert.equal(repo.scanOk, true)
    assert.equal(repo.defaultBranch, 'main')
    assert.deepEqual(repo.branches, [{ name: 'feature/x', tip: 'abc' }])
    let state = readGitTaskState(root, taskId)
    assert.equal(state.state, 'tracked')
    assert.equal(state.localMainContains, false)
    assert.equal(state.remoteMainContains, false)
    assert.equal(state.deliveredCommit, 'a'.repeat(40))
    assert.deepEqual(state.activeBranches, ['origin/feature/x'])
    assert.deepEqual(state.evidence, { activeWindowDays: 14, candidates: 30 })
    assert.equal(state.alertTaskId, null)
    assert.equal(readGitTaskStates(root).length, 1)

    // Subsequent background upserts update the same row (no duplicates).
    saveGitTaskState(root, taskId, {
      ...state, state: 'mainline', localMainContains: true, remoteMainContains: false,
      riskSince: null, checkedAt: '2026-12-25T09:05:00.000Z',
    })
    assert.equal(readGitTaskStates(root).length, 1)
    state = readGitTaskState(root, taskId)
    assert.equal(state.state, 'mainline')
    assert.equal(state.localMainContains, true)
    assert.equal(state.remoteMainContains, false)

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const response = await fetch(`http://127.0.0.1:${port}/api/detail?id=${encodeURIComponent(projectId)}&task=${taskId}`)
    assert.equal(response.status, 200)
    const payload = await response.json()
    const task = payload.task || payload
    assert.equal(task.id, taskId)
    assert.equal(task.git.deliveredCommit, 'a'.repeat(40))
    assert.equal(task.git.snapshot.state, 'mainline')
    assert.equal(task.git.snapshot.localMainContains, true)
    assert.equal(task.git.snapshot.remoteMainContains, false)
    assert.equal(task.git.repo.scanOk, true)
    assert.equal(task.git.repo.scannedAt, scannedAt)
    assert.equal(typeof task.git.repo.stale, 'boolean')
    assert.equal(task.deliveredCommit, 'a'.repeat(40))
  } finally {
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
