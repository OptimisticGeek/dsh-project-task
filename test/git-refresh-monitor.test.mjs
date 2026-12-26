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

test('detail service runs an immediate automatic refresh, repeats on schedule, scans nested repositories of a non-git workspace, skips plain folders, and stops cleanly', { skip: !HAS_GIT && 'git is not installed' }, async () => {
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

    // A non-git workspace root with a directly nested repository is scanned
    // for branch status. A genuinely plain folder is skipped without writing
    // a failed sync row.
    const workspace = await initProject(world, 'plain-workspace-root')
    const nested = path.join(workspace, 'child-repo')
    await mkdir(nested, { recursive: true })
    gitAt(nested, 'init', '--quiet', '--initial-branch=main')
    gitAt(nested, 'config', 'user.email', 'refresh@example.com')
    gitAt(nested, 'config', 'user.name', 'Refresh Test')
    gitAt(nested, 'commit', '--allow-empty', '--quiet', '-m', 'nested repo')
    gitAt(nested, 'checkout', '--quiet', '-b', 'feature/nested-open')
    gitAt(nested, 'commit', '--allow-empty', '--quiet', '-m', 'nested open work')
    const plain = await initProject(world, 'plain-folder')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path.join(plain, 'notes.txt'), 'no repository here\n')

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    monitor = createGitRefreshMonitor({ home: world.home, intervalMs: 120, fetch: false })
    assert.equal(monitor.status().active, false)
    monitor.start()
    assert.equal(monitor.status().active, true)
    // A single pass can take many seconds on a loaded machine (git subprocess
    // contention measured ~18s per pass under full-suite load), and the break
    // condition needs an immediate pass plus one scheduled repeat. Keep a
    // generous deadline so the assertion measures behaviour, not scheduling luck.
    const deadline = Date.now() + 120000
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
    assert.equal(workspaceResult.ok, true, JSON.stringify(workspaceResult))
    assert.equal(workspaceResult.inspected, 0, 'workspace branch scan inspects no project-level delivery tasks')
    assert.equal(workspaceResult.updated, 1, 'one nested repository branch snapshot was written')
    assert.equal(workspaceResult.error, null)
    const workspaceState = readGitRepoState(workspace)
    assert.equal(workspaceState.scanOk, true)
    assert.equal(workspaceState.branches.kind, 'workspace')
    assert.deepEqual(workspaceState.branches.repositories.map((item) => item.name), ['child-repo'])
    const nestedBranches = workspaceState.branches.repositories[0].branches
    assert.equal(nestedBranches.find((entry) => entry.name === 'feature/nested-open').state, 'unmerged')
    assert.equal(nestedBranches.find((entry) => entry.isDefault).state, 'default')
    const plainResult = status.last.projects.find((item) => item.name === 'plain-folder')
    assert.deepEqual(plainResult, { projectId: plainResult.projectId, name: 'plain-folder', skipped: 'not-git' })
    assert.equal(readGitRepoState(plain), null, 'a plain folder never receives a failed sync row')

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
    // Same loaded-machine reasoning as above: one immediate pass can take
    // ~18s under full-suite load; 20s was too tight.
    const serverDeadline = Date.now() + 60000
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
