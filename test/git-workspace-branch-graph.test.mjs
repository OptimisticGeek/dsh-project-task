import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { normalizeConfig } from '../lib/config.js'
import { readGitRepoState } from '../lib/database.js'
import { discoverWorkspaceRepositories } from '../lib/git.js'
import { syncGitDelivery } from '../lib/git-monitor.js'
import { buildProgressView } from '../lib/progress-data.js'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const CONFIG = normalizeConfig({ version: { auto: false, require: false }, git: {}, reclaim: { enabled: false } })

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function initRepo(root) {
  git(root, ['init', '--quiet', '--initial-branch=main'])
  git(root, ['config', 'user.email', 'workspace@example.com'])
  git(root, ['config', 'user.name', 'Workspace Test'])
  git(root, ['commit', '--allow-empty', '--quiet', '-m', 'base'])
}

function commit(root, message) {
  git(root, ['commit', '--allow-empty', '--quiet', '-m', message])
}

function mergeNoFf(root, branch, message) {
  git(root, ['merge', '--quiet', '--no-ff', '--no-edit', '-m', message, branch])
}

test('non-git workspace root scans nested repositories independently, projects per-repository branch panels, deduplicates linked worktrees and preserves a failed repo snapshot', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'workspace-branch-graph-fixture')
    const api = path.join(root, 'api')
    const worker = path.join(root, 'worker')
    const notes = path.join(root, 'notes')
    await mkdir(api, { recursive: true })
    await mkdir(worker, { recursive: true })
    await mkdir(notes, { recursive: true })
    await writeFile(path.join(root, 'README.md'), '# non-git workspace\n')
    await writeFile(path.join(notes, 'todo.txt'), 'not a repository\n')

    // api: no remote. feature/api-merged is merged into local main; feature/api-open is not.
    initRepo(api)
    git(api, ['checkout', '--quiet', '-b', 'feature/api-merged'])
    commit(api, 'api merged work')
    git(api, ['checkout', '--quiet', 'main'])
    mergeNoFf(api, 'feature/api-merged', 'merge api feature')
    git(api, ['checkout', '--quiet', '-b', 'feature/api-open'])
    commit(api, 'api open work')
    const apiOpenCommit = git(api, ['rev-parse', 'HEAD'])
    git(api, ['checkout', '--quiet', 'main'])

    // worker: configured non-"origin" remote. worker-merged reaches
    // upstream/main; topic is only in integration. The scanner must discover
    // this remote per repository instead of assuming origin.
    initRepo(worker)
    const bare = path.join(world.base, 'workspace-worker-upstream.git')
    await mkdir(bare)
    execFileSync('git', ['init', '--bare', '--quiet', bare], { windowsHide: true })
    git(worker, ['remote', 'add', 'upstream', bare])
    git(worker, ['push', '--quiet', '-u', 'upstream', 'main'])
    git(worker, ['checkout', '--quiet', '-b', 'feature/worker-merged'])
    commit(worker, 'worker merged work')
    git(worker, ['checkout', '--quiet', 'main'])
    mergeNoFf(worker, 'feature/worker-merged', 'merge worker feature')
    git(worker, ['push', '--quiet', 'upstream', 'main'])
    git(worker, ['checkout', '--quiet', '-b', 'feature/integration', 'upstream/main'])
    commit(worker, 'integration work')
    git(worker, ['checkout', '--quiet', '-b', 'feature/topic'])
    commit(worker, 'topic work')
    git(worker, ['checkout', '--quiet', 'feature/integration'])
    mergeNoFf(worker, 'feature/topic', 'merge topic into integration')
    git(worker, ['checkout', '--quiet', 'main'])
    // A linked worktree directly under the workspace root belongs to worker;
    // its branch appears in worker's inventory, not as a separate repository.
    const workerSide = path.join(root, 'worker-side')
    git(worker, ['worktree', 'add', '--quiet', '-b', 'feature/worker-side', workerSide, 'main'])
    commit(workerSide, 'work in linked worktree')
    const workerSideCommit = git(workerSide, ['rev-parse', 'HEAD'])
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const cli = (cwd, args, label) => {
      const result = runCli(world, cwd, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    const completedOn = (cwd, title, version) => {
      const id = cli(root, ['create', '--title', title], `create ${title}`).task.id
      cli(root, ['start', id], `start ${id}`)
      cli(cwd, ['done', id, '--version', version, '--evidence', `${title} 已验证`], `done ${id}`)
      return id
    }
    // A delivery explicitly recorded against api's lonely tip.
    const apiTask = completedOn(api, 'api delivered work item', apiOpenCommit.slice(0, 7))
    // A delivery on a branch checked out in worker's linked worktree.
    const workerTask = completedOn(workerSide, 'worker side delivered item', workerSideCommit.slice(0, 7))

    const discovered = discoverWorkspaceRepositories(root)
    assert.deepEqual(discovered.map((item) => item.name), ['api', 'worker'])
    assert.equal(discovered.find((item) => item.name === 'worker').worktreeCount, 1)
    assert.equal(JSON.stringify(discovered).includes('notes'), false)

    const first = await syncGitDelivery(root, CONFIG, { fetch: false, nowMs: Date.now() })
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(first.workspace, true)
    assert.equal(first.updated, 2)
    assert.deepEqual(first.repositories.map((item) => item.name), ['api', 'worker'])
    assert.equal(first.branchCount, 6, 'api has 2 feature branches; worker has 4 (including the linked-worktree branch)')

    let stored = readGitRepoState(root)
    assert.equal(stored.scanOk, true)
    assert.equal(stored.defaultBranch, null)
    assert.equal(stored.branches.kind, 'workspace')
    assert.deepEqual(stored.branches.repositories.map((item) => item.name), ['api', 'worker'])
    assert.equal(JSON.stringify(stored.branches).includes(root.replace(/\\/g, '\\\\')), false)
    assert.equal(JSON.stringify(stored.branches).includes('workspace-branch-graph-fixture'), false, 'stored workspace snapshot never contains host paths')

    const storedApi = stored.branches.repositories.find((item) => item.name === 'api')
    const storedWorker = stored.branches.repositories.find((item) => item.name === 'worker')
    const apiByName = Object.fromEntries(storedApi.branches.map((entry) => [entry.name, entry]))
    const workerByName = Object.fromEntries(storedWorker.branches.map((entry) => [entry.name, entry]))
    assert.equal(apiByName.main.state, 'default')
    assert.equal(apiByName['feature/api-merged'].state, 'merged')
    assert.deepEqual(apiByName['feature/api-merged'].mergedInto, [{ name: 'main', kind: 'default' }])
    assert.equal(apiByName['feature/api-open'].state, 'unmerged')
    assert.equal(apiByName['feature/api-open'].lonely, true)
    assert.equal(apiByName['feature/api-merged'].lonely, false)
    assert.equal(apiByName.main.lonely, false)
    assert.equal(apiByName['feature/worker-merged'], undefined, 'one nested repository never leaks branches into another')
    assert.equal(apiByName['feature/worker-side'], undefined)
    assert.equal(workerByName['feature/worker-merged'].state, 'merged')
    assert.equal(storedWorker.remoteName, 'upstream', 'the actual non-origin remote name is stored')
    assert.deepEqual(workerByName['feature/worker-merged'].mergedInto, [{ name: 'main', kind: 'default' }, { name: 'upstream/main', kind: 'remote' }])
    assert.equal(workerByName['feature/topic'].state, 'merged_elsewhere')
    assert.deepEqual(workerByName['feature/topic'].mergedInto, [{ name: 'feature/integration', kind: 'branch' }])
    assert.equal(workerByName['feature/integration'].state, 'unmerged')
    assert.deepEqual(workerByName['feature/integration'].contains, ['feature/topic'])
    assert.equal(workerByName['feature/worker-side'].state, 'unmerged', 'linked worktree branch is parsed from refs/heads')
    assert.equal(workerByName['feature/worker-side'].lonely, true)
    assert.equal(workerByName['feature/integration'].lonely, true, 'integration contains topic but is still an unmerged terminal endpoint')
    assert.equal(workerByName['feature/topic'].lonely, false)
    assert.equal(workerByName['feature/worker-merged'].lonely, false)
    assert.deepEqual(apiByName['feature/api-open'].attribution.linkedTasks, [{ id: apiTask, title: 'api delivered work item', commit: apiOpenCommit }], 'a task delivery hash is attributed only to the repository containing the commit')
    assert.deepEqual(apiByName['feature/api-open'].attribution.pendingTasks, [])
    assert.deepEqual(apiByName['feature/api-open'].attribution.unattributedCommits, [])
    assert.equal(apiByName['feature/api-open'].attribution.uniqueCommitCount, 1)
    assert.deepEqual(workerByName['feature/worker-side'].attribution.linkedTasks, [{ id: workerTask, title: 'worker side delivered item', commit: workerSideCommit }], 'the linked worktree branch resolves attribution inside its primary repository')
    assert.equal(workerByName['feature/worker-side'].attribution.unattributedCommitCount, 0)
    const integrationAttribution = workerByName['feature/integration'].attribution
    assert.deepEqual(integrationAttribution.linkedTasks, [], 'tasks from another repository never attach to this branch')
    assert.equal(integrationAttribution.unattributedCommitCount, 3, 'integration work, topic work and their merge commit have no matching task delivery record')
    assert.deepEqual(integrationAttribution.unattributedCommits.map((item) => item.subject).sort(), ['integration work', 'merge topic into integration', 'topic work'].sort())
    assert.equal(JSON.stringify(stored.branches).includes(world.base.replace(/\\/g, '\\\\')), false, 'attribution never stores worktree or temporary host paths')

    // Read-only progress projection groups branches by nested repository.
    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_workspace_graph', reclaim: { enabled: false } })
    const graph = view.branchGraph
    assert.equal(graph.workspace, true)
    assert.equal(graph.repo, null)
    assert.equal(graph.trunk, null)
    assert.deepEqual(graph.repositories.map((panel) => panel.name), ['api', 'worker'], 'deterministic folder-name order')
    assert.deepEqual(graph.counts, { total: 6, merged: 2, merged_elsewhere: 1, local_only: 0, unmerged: 3, unknown: 0 }, 'aggregate counts sum every nested repository')
    const apiPanel = graph.repositories.find((panel) => panel.name === 'api')
    const workerPanel = graph.repositories.find((panel) => panel.name === 'worker')
    assert.equal(apiPanel.repo.defaultBranch, 'main')
    assert.equal(apiPanel.repo.scanOk, true)
    assert.equal(apiPanel.trunk.name, 'main')
    assert.deepEqual(apiPanel.counts, { total: 2, merged: 1, merged_elsewhere: 0, local_only: 0, unmerged: 1, unknown: 0 })
    assert.deepEqual(apiPanel.items.map((item) => [item.name, item.state]), [['feature/api-open', 'unmerged'], ['feature/api-merged', 'merged']])
    assert.deepEqual(workerPanel.counts, { total: 4, merged: 1, merged_elsewhere: 1, local_only: 0, unmerged: 2, unknown: 0 })
    assert.deepEqual(workerPanel.items.map((item) => item.state), ['unmerged', 'unmerged', 'merged_elsewhere', 'merged'], 'unmerged branches lead, then merged-elsewhere, then merged into main')
    assert.deepEqual(workerPanel.items.slice(0, 2).map((item) => item.name).sort(), ['feature/integration', 'feature/worker-side'], 'both unmerged branches are listed; ties in commit time fall back to branch name')
    assert.deepEqual(workerPanel.items.slice(2).map((item) => item.name), ['feature/topic', 'feature/worker-merged'])
    assert.equal(workerPanel.items.find((item) => item.name === 'feature/topic').mergedInto[0].name, 'feature/integration')
    const apiOpenView = apiPanel.items.find((item) => item.name === 'feature/api-open')
    assert.deepEqual(apiOpenView.attribution.linkedTasks.map((task) => task.id), [apiTask], 'progress API projects linked task IDs for the card without running git')
    assert.deepEqual(apiOpenView.attribution.pendingTasks, [])
    assert.equal(workerPanel.items.find((item) => item.name === 'feature/integration').attribution.unattributedCommits.length, 3)
    assert.equal(JSON.stringify(view).includes(root.replace(/\\/g, '\\\\')), false, 'API never leaks workspace or nested host paths')

    // A fetch failure in one nested repo keeps that repo's previous branches,
    // while the other repository remains freshly scanned.
    const beforeFailure = JSON.parse(JSON.stringify(readGitRepoState(root).branches))
    git(worker, ['remote', 'set-url', 'upstream', path.join(world.base, 'missing-workspace-upstream.git')])
    const failed = await syncGitDelivery(root, CONFIG, { fetch: true, nowMs: Date.now() + 1000 })
    assert.equal(failed.ok, false)
    assert.equal(failed.workspace, true)
    const failedWorker = failed.repositories.find((item) => item.name === 'worker')
    const okApi = failed.repositories.find((item) => item.name === 'api')
    assert.equal(failedWorker.ok, false)
    assert.match(failedWorker.error, /fetch failed/)
    assert.equal(okApi.ok, true)
    stored = readGitRepoState(root)
    assert.equal(stored.scanOk, false)
    const afterFailure = stored.branches.repositories
    const workerBefore = beforeFailure.repositories.find((item) => item.name === 'worker')
    const workerAfter = afterFailure.find((item) => item.name === 'worker')
    assert.equal(workerAfter.scanOk, false)
    assert.deepEqual(workerAfter.branches, workerBefore.branches, 'failed nested repo preserves its branch graph')
    assert.equal(afterFailure.find((item) => item.name === 'api').scanOk, true)
    assert.deepEqual(
      afterFailure.find((item) => item.name === 'api').branches.map((entry) => [entry.name, entry.state]),
      beforeFailure.repositories.find((item) => item.name === 'api').branches.map((entry) => [entry.name, entry.state]),
      'the healthy nested repo is rescanned with the same branches',
    )
    assert.equal(afterFailure.find((item) => item.name === 'api').branches[0].checkedAt, new Date(Date.parse(stored.scannedAt)).toISOString())

    const afterView = await buildProgressView(root, CONFIG, { projectId: 'prj_workspace_graph', reclaim: { enabled: false }, nowMs: Date.now() + 1000 })
    const failedGraphWorker = afterView.branchGraph.repositories.find((panel) => panel.name === 'worker')
    assert.equal(failedGraphWorker.repo.scanOk, false)
    assert.equal(failedGraphWorker.items.length, 4, 'failed panel still shows last known branch subjects with a failure warning')
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
