import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { readGitRepoState, readGitTaskState } from '../lib/database.js'
import { createGitRefreshMonitor, DEFAULT_GIT_REFRESH_INTERVAL_MS } from '../lib/git-refresh.js'
import { cleanupWorld, freePort, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function gitAt(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function runJson(world, root, args, label) {
  const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
  assert.equal(result.status, 0, `${label || args.join(' ')}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('automatic git refresh defaults to every five minutes and allows an explicit interval override', () => {
  const monitor = createGitRefreshMonitor({ home: '/unused', env: {} })
  assert.equal(monitor.status().intervalMs, DEFAULT_GIT_REFRESH_INTERVAL_MS)
  assert.equal(DEFAULT_GIT_REFRESH_INTERVAL_MS, 300000)
  assert.equal(monitor.status().active, false)
  monitor.stop()
  const configured = createGitRefreshMonitor({ home: '/unused', env: { PTASK_GIT_REFRESH_MS: '45000' } })
  assert.equal(configured.status().intervalMs, 45000)
  configured.stop()
})

test('detail service runs an immediate automatic refresh, repeats on schedule, skips non-git workspaces, and stops cleanly', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  let server = null
  let monitor = null
  try {
    const repo = await initProject(world, 'auto-refresh-repo')
    gitAt(repo, 'init', '--quiet', '--initial-branch=main')
    gitAt(repo, 'config', 'user.email', 'refresh@example.com')
    gitAt(repo, 'config', 'user.name', 'Refresh Test')
    gitAt(repo, 'commit', '--allow-empty', '--quiet', '-m', 'delivery base')
    const shortHash = gitAt(repo, 'rev-parse', '--short=7', 'HEAD')
    const fullHash = gitAt(repo, 'rev-parse', 'HEAD')
    const created = runJson(world, repo, ['create', '--title', '自动刷新交付'], 'create').task.id
    runJson(world, repo, ['start', created], 'start')
    runJson(world, repo, ['done', created, '--version', shortHash, '--evidence', '短哈希交付已记录。'], 'done short hash')

    // A multi-repository workspace root and a plain folder have no single
    // repository at the registered root; the monitor must skip both.
    const workspace = await initProject(world, 'plain-workspace-root')
    const nested = path.join(workspace, 'child-repo')
    await mkdir(nested, { recursive: true })
    gitAt(nested, 'init', '--quiet', '--initial-branch=main')
    gitAt(nested, 'config', 'user.email', 'refresh@example.com')
    gitAt(nested, 'config', 'user.name', 'Refresh Test')
    gitAt(nested, 'commit', '--allow-empty', '--quiet', '-m', 'nested repo')

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    monitor = createGitRefreshMonitor({ home: world.home, intervalMs: 120, fetch: false })
    assert.equal(monitor.status().active, false)
    monitor.start()
    assert.equal(monitor.status().active, true)
    const deadline = Date.now() + 25000
    while (Date.now() < deadline) {
      const status = monitor.status()
      if (status.passes >= 2 && status.running === false && status.last) break
      await sleep(60)
    }
    let status = monitor.status()
    assert.ok(status.passes >= 2, `automatic monitor completed an immediate pass and at least one scheduled repeat: ${JSON.stringify(status)}`)
    assert.equal(status.intervalMs, 120)
    assert.equal(status.running, false)
    assert.equal(status.last.ok, true)
    assert.equal(status.last.fetched, false)
    assert.ok(status.last.durationMs >= 0 && status.last.finishedAt)
    assert.equal(status.last.passes, status.passes)

    const repoResult = status.last.projects.find((item) => item.name === 'auto-refresh-repo')
    assert.equal(repoResult.ok, true)
    assert.equal(repoResult.inspected, 1)
    assert.equal(repoResult.error, null)
    assert.ok(repoResult.durationMs >= 0)
    const workspaceResult = status.last.projects.find((item) => item.name === 'plain-workspace-root')
    assert.deepEqual(workspaceResult, { projectId: workspaceResult.projectId, name: 'plain-workspace-root', skipped: 'not-git' })
    assert.equal(readGitRepoState(workspace), null, 'a non-git workspace never receives a failed sync row')

    const verdict = readGitTaskState(repo, created)
    assert.equal(verdict.state, 'mainline', 'the monitor resolves a recorded short hash without manual watch or CLI sync; a local-only repo has no remote main to lag')
    assert.equal(verdict.deliveredCommit, fullHash)
    assert.equal(verdict.localMainContains, true)
    assert.equal(verdict.remoteMainContains, null)
    assert.equal(readGitRepoState(repo).scanOk, true)
    assert.equal(readGitRepoState(repo).stale, undefined)
    // Repeats use the incremental cache after the first pass.
    assert.ok(status.last.projects.find((item) => item.name === 'auto-refresh-repo').unchanged <= 1)

    const beforeStop = status.passes
    monitor.stop()
    assert.equal(monitor.status().active, false)
    await sleep(320)
    assert.equal(monitor.status().passes, beforeStop, 'no scheduled pass runs after stop')

    // Production `startDetailServer({gitRefresh:true})` owns the monitor and
    // stops it with the server. Existing default-off servers stay untouched.
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port, gitRefresh: true, gitRefreshOptions: { intervalMs: 60000, fetch: false } })
    assert.ok(server.gitMonitor)
    const serverDeadline = Date.now() + 20000
    while (Date.now() < serverDeadline) {
      const s = server.gitMonitor.status()
      if (s.passes >= 1 && !s.running && s.last) break
      await sleep(50)
    }
    const serverStatus = server.gitMonitor.status()
    assert.equal(serverStatus.active, true)
    assert.ok(serverStatus.passes >= 1)
    assert.equal(serverStatus.last.fetched, false)
    assert.equal(serverStatus.last.projects.find((item) => item.name === 'auto-refresh-repo').ok, true)
    const ownedMonitor = server.gitMonitor
    await server.close()
    server = null
    assert.equal(ownedMonitor.status().active, false)
  } finally {
    if (monitor) monitor.stop()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
