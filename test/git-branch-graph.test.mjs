import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readGitRepoState } from '../lib/database.js'
import { syncGitDelivery } from '../lib/git-monitor.js'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0

function git(root, args, extraEnv) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: extraEnv ? { ...process.env, ...extraEnv } : undefined }).trim()
}

function commit(root, message) {
  git(root, ['commit', '--allow-empty', '--quiet', '-m', message])
}

function mergeNoFf(root, branch, message) {
  git(root, ['merge', '--quiet', '--no-ff', '--no-edit', '-m', message, branch])
}

test('git sync stores a branch-subject merge graph: merged into default, merged only into another branch, local-only, unmerged, remote-only, and survives a failed fetch', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-branch-graph-fixture')
    const bare = path.join(world.base, 'origin.git')
    await mkdir(bare)
    execFileSync('git', ['init', '--bare', '--quiet', bare], { windowsHide: true })
    git(root, ['init', '-b', 'main', '--quiet'])
    git(root, ['config', 'user.email', 'graph@example.com'])
    git(root, ['config', 'user.name', 'Graph Test'])
    commit(root, 'base')
    git(root, ['remote', 'add', 'origin', bare])
    git(root, ['push', '--quiet', '-u', 'origin', 'main'])
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    // 1. A feature branch merged into main and pushed with main.
    git(root, ['checkout', '--quiet', '-b', 'feature/merged'])
    commit(root, 'merged work')
    git(root, ['checkout', '--quiet', 'main'])
    mergeNoFf(root, 'feature/merged', 'merge feature/merged')
    git(root, ['push', '--quiet', 'origin', 'main'])

    // 2. Merged into the local default branch only; origin/main does not have it.
    git(root, ['checkout', '--quiet', '-b', 'feature/local-only'])
    commit(root, 'local-only work')
    git(root, ['checkout', '--quiet', 'main'])
    mergeNoFf(root, 'feature/local-only', 'merge feature/local-only')

    // 3. An integration branch contains a topic branch, but neither is in main.
    git(root, ['checkout', '--quiet', '-b', 'feature/integration', 'origin/main'])
    commit(root, 'integration work')
    git(root, ['checkout', '--quiet', '-b', 'feature/topic'])
    commit(root, 'topic work')
    git(root, ['checkout', '--quiet', 'feature/integration'])
    mergeNoFf(root, 'feature/topic', 'merge topic into integration')

    // 4. Plain unmerged local branch.
    git(root, ['checkout', '--quiet', '-b', 'feature/unmerged', 'origin/main'])
    commit(root, 'unmerged work')
    git(root, ['push', '--quiet', 'origin', 'feature/unmerged'])

    // 5. Remote-only branch (no local twin) unmerged into anything.
    git(root, ['checkout', '--quiet', '-b', 'feature/remote-only', 'origin/main'])
    commit(root, 'remote-only work')
    git(root, ['push', '--quiet', 'origin', 'feature/remote-only'])
    git(root, ['checkout', '--quiet', 'main'])
    git(root, ['branch', '--quiet', '-D', 'feature/remote-only'])

    const first = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.deepEqual(first.branchStates, { merged: 1, merged_elsewhere: 1, local_only: 1, unmerged: 3, unknown: 0 })

    let repo = readGitRepoState(root)
    let byName = Object.fromEntries(repo.branches.map((entry) => [entry.name, entry]))
    const targetNames = (name) => byName[name].mergedInto.map((target) => `${target.kind}:${target.name}`)

    assert.equal(byName.main.isDefault, true)
    assert.equal(byName.main.state, 'default', 'the default branch is exposed as the merge target, not counted as a subject')
    assert.deepEqual(byName.main.contains, ['feature/local-only', 'feature/merged'], 'main lists the branches merged into it')

    assert.equal(byName['feature/merged'].state, 'merged')
    assert.deepEqual(targetNames('feature/merged'), ['default:main', 'remote:origin/main'])
    assert.deepEqual(byName['feature/merged'].contains, [])

    assert.equal(byName['feature/local-only'].state, 'local_only', 'merged locally is not reported as merged on origin/main')
    assert.deepEqual(targetNames('feature/local-only'), ['default:main'])
    assert.equal(byName['feature/local-only'].localMainContains, true)
    assert.equal(byName['feature/local-only'].remoteMainContains, false)

    assert.equal(byName['feature/integration'].state, 'unmerged', 'being the integration target does not mean it is merged itself')
    assert.deepEqual(targetNames('feature/integration'), [])
    assert.deepEqual(byName['feature/integration'].contains, ['feature/topic'])

    assert.equal(byName['feature/topic'].state, 'merged_elsewhere')
    assert.deepEqual(targetNames('feature/topic'), ['branch:feature/integration'], 'topic is merged into integration, not main')
    assert.deepEqual(byName['feature/topic'].contains, [])

    assert.equal(byName['feature/unmerged'].state, 'unmerged')
    assert.equal(byName['feature/unmerged'].lonely, true, 'a terminal branch not merged into main or any other branch is lonely')
    assert.equal(byName['feature/integration'].lonely, true, 'an integration tip with older branches merged into it is still a lonely terminal when nothing contains it')
    assert.equal(byName['feature/topic'].lonely, false, 'a branch already merged into another branch is not a lonely endpoint')
    assert.equal(byName['feature/merged'].lonely, false)
    assert.equal(byName['feature/local-only'].lonely, false)
    assert.equal(byName.main.lonely, false)
    assert.deepEqual(targetNames('feature/unmerged'), [])

    assert.equal(byName['feature/remote-only'].state, 'unmerged')
    assert.equal(byName['feature/remote-only'].local, false)
    assert.equal(byName['feature/remote-only'].remoteTracked, true)
    assert.equal(byName['feature/remote-only'].remote, true, 'a remote-only branch is still a subject')
    assert.equal(byName['feature/remote-only'].localTip, null)

    // Pushing main makes the local-only merge visible on origin/main too.
    git(root, ['push', '--quiet', 'origin', 'main'])
    const second = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(second.ok, true)
    assert.deepEqual(second.branchStates, { merged: 2, merged_elsewhere: 1, local_only: 0, unmerged: 3, unknown: 0 })
    repo = readGitRepoState(root)
    byName = Object.fromEntries(repo.branches.map((entry) => [entry.name, entry]))
    assert.equal(byName['feature/local-only'].state, 'merged')
    assert.deepEqual(targetNames('feature/local-only'), ['default:main', 'remote:origin/main'])

    // A deleted branch disappears from the inventory; the still-existing
    // default branch keeps the fact that it contains it via the remaining rows.
    git(root, ['branch', '--quiet', '-d', 'feature/merged'])
    const third = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(third.ok, true)
    repo = readGitRepoState(root)
    byName = Object.fromEntries(repo.branches.map((entry) => [entry.name, entry]))
    assert.equal(byName['feature/merged'], undefined)
    assert.deepEqual(byName.main.contains, ['feature/local-only'])

    // A failing fetch marks the scan failed but preserves the last branch graph.
    const beforeFailure = JSON.parse(JSON.stringify(readGitRepoState(root).branches))
    git(root, ['remote', 'set-url', 'origin', path.join(world.base, 'missing-remote.git')])
    const failed = await syncGitDelivery(root, { git: {} }, { fetch: true, nowMs: Date.now() })
    assert.equal(failed.ok, false)
    repo = readGitRepoState(root)
    assert.equal(repo.scanOk, false)
    assert.match(repo.error, /fetch failed/)
    assert.deepEqual(repo.branches, beforeFailure, 'failed scans keep the previous branch graph untouched')
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('git sync discovers a non-origin remote instead of assuming origin, so delivery into the real remote default branch is not misreported as lonely', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-non-origin-remote')
    const bare = path.join(world.base, 'upstream.git')
    await mkdir(bare)
    execFileSync('git', ['init', '--bare', '--quiet', bare], { windowsHide: true })
    git(root, ['init', '-b', 'main', '--quiet'])
    git(root, ['config', 'user.email', 'remote@example.com'])
    git(root, ['config', 'user.name', 'Remote Test'])
    commit(root, 'base')
    git(root, ['remote', 'add', 'upstream', bare])
    git(root, ['push', '--quiet', '-u', 'upstream', 'main'])
    const base = git(root, ['rev-parse', 'HEAD'])

    git(root, ['checkout', '--quiet', '-b', 'feature/delivered'])
    commit(root, 'delevered feature work')
    git(root, ['checkout', '--quiet', 'main'])
    mergeNoFf(root, 'feature/delivered', 'merge delivered feature')
    git(root, ['push', '--quiet', 'upstream', 'main'])
    // Local main is intentionally behind the real remote default branch.
    git(root, ['reset', '--hard', '--quiet', base])
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    const result = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.remote, 'upstream')
    const repo = readGitRepoState(root)
    assert.equal(repo.remoteName, 'upstream')
    assert.equal(repo.defaultBranch, 'main')
    const delivered = repo.branches.find((entry) => entry.name === 'feature/delivered')
    assert.equal(delivered.localMainContains, false)
    assert.equal(delivered.remoteMainContains, true, 'containment is checked against upstream/main even when origin does not exist')
    assert.equal(delivered.state, 'merged')
    assert.equal(delivered.lonely, false)
    assert.deepEqual(delivered.mergedInto, [{ name: 'upstream/main', kind: 'remote' }])
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('branch snapshots distinguish patch-equivalent (cherry-picked) content and count uncommitted worktree changes without exposing paths', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-patch-and-dirty')
    git(root, ['init', '--quiet', '--initial-branch=main'])
    git(root, ['config', 'user.email', 'patch@example.com'])
    git(root, ['config', 'user.name', 'Patch Test'])
    await writeFile(path.join(root, 'a.txt'), 'base\n')
    git(root, ['add', 'a.txt'])
    git(root, ['commit', '--quiet', '-m', 'base'])
    git(root, ['checkout', '--quiet', '-b', 'feature/equiv'])
    await writeFile(path.join(root, 'a.txt'), 'feature change\n')
    // Pin the committer date to the past: a cherry-pick stamps the CURRENT time
    // as committer, so with a same-second original the two commit objects could
    // be byte-identical (same tree/parent/author/message/committer-second) and
    // the hashes would collide — making the "different commit id" assertion and
    // the unmerged/patch-equivalent expectations below flaky (~40% on a fast
    // machine). A pinned date makes the divergence deterministic.
    git(root, ['commit', '--quiet', '-am', 'feature change'], { GIT_COMMITTER_DATE: '2020-01-01T00:00:00+08:00' })
    const originalTip = git(root, ['rev-parse', 'HEAD'])
    git(root, ['checkout', '--quiet', 'main'])
    git(root, ['cherry-pick', '--quiet', originalTip])
    assert.notEqual(git(root, ['rev-parse', 'HEAD']), originalTip, 'cherry-pick creates a different commit id')
    git(root, ['checkout', '--quiet', '-b', 'feature/pending'])
    await writeFile(path.join(root, 'b.txt'), 'pending work\n')
    git(root, ['add', 'b.txt'])
    git(root, ['commit', '--quiet', '-m', 'pending work'])
    git(root, ['checkout', '--quiet', 'main'])

    const dirtyWorktree = path.join(world.base, 'dirty-worktree')
    const cleanWorktree = path.join(world.base, 'clean-worktree')
    git(root, ['worktree', 'add', '--quiet', dirtyWorktree, 'feature/equiv'])
    git(root, ['worktree', 'add', '--quiet', cleanWorktree, 'feature/pending'])
    await writeFile(path.join(dirtyWorktree, 'a.txt'), 'uncommitted tracked edit\n')
    await writeFile(path.join(dirtyWorktree, 'new-untracked.txt'), 'untracked\n')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    const result = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(result.ok, true, JSON.stringify(result))
    const repo = readGitRepoState(root)
    const byName = Object.fromEntries(repo.branches.map((entry) => [entry.name, entry]))
    const equivalent = byName['feature/equiv']
    assert.equal(equivalent.state, 'unmerged', 'cherry-picked content is not an ancestor of main')
    assert.equal(equivalent.lonely, true, 'it is still a terminal branch candidate for cleanup')
    assert.equal(equivalent.patchEquivalent, true, 'the tip patch is already applied to main by an equivalent commit')
    assert.equal(equivalent.patchEquivalentIn, 'main')
    assert.deepEqual(equivalent.dirty, { tracked: 1, untracked: 1, total: 2 }, 'uncommitted tracked and untracked changes are counted for its checkout')
    const pending = byName['feature/pending']
    assert.equal(pending.patchEquivalent, false)
    assert.equal(pending.patchEquivalentIn, null)
    assert.deepEqual(pending.dirty, { tracked: 0, untracked: 0, total: 0 }, 'a clean checked-out branch reports zero changes')
    assert.equal(JSON.stringify(repo).includes('dirty-worktree'), false, 'worktree paths never enter the snapshot')
    assert.equal(JSON.stringify(repo).includes(world.base.replace(/\\/g, '\\\\')), false)
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('lonely branch snapshots attribute explicit task delivery commits, list shared commit tasks, and expose pending or unattributed records without guessing from prose', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-attribution-fixture')
    git(root, ['init', '--quiet', '--initial-branch=main'])
    git(root, ['config', 'user.email', 'attribution@example.com'])
    git(root, ['config', 'user.name', 'Attribution Test'])
    commit(root, 'base on main')
    const baseCommit = git(root, ['rev-parse', 'HEAD'])
    git(root, ['checkout', '--quiet', '-b', 'feature/delivery'])
    commit(root, 'known delivery work')
    const deliveredCommit = git(root, ['rev-parse', 'HEAD'])
    commit(root, 'unexplained follow-up')
    const unexplainedCommit = git(root, ['rev-parse', 'HEAD'])
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const cli = (cwd, args, label) => {
      const result = runCli(world, cwd, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    const completedOnBranch = (title, version) => {
      const id = cli(root, ['create', '--title', title], `create ${title}`).task.id
      cli(root, ['start', id], `start ${id}`)
      cli(root, ['done', id, '--version', version, '--evidence', `${title} 已验证`], `done ${id}`)
      return id
    }
    // Two tasks explicitly point at the same commit in this branch.
    const first = completedOnBranch('delivered work item', deliveredCommit.slice(0, 7))
    const second = completedOnBranch('second item on the same delivery commit', deliveredCommit.slice(0, 8))
    // Completed while checked out on the branch, but records a mainline commit.
    const recordedOnMain = completedOnBranch('completion whose recorded version is on main', baseCommit.slice(0, 8))
    // Completed while checked out on the branch with only a human version label.
    const manual = completedOnBranch('completion with only a human version label', 'v1.2.3')
    git(root, ['checkout', '--quiet', 'main'])
    // A completion on main is not specific to the feature branch.
    completedOnBranch('mainline task outside the feature history', baseCommit.slice(0, 7))

    const synced = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(synced.ok, true, JSON.stringify(synced))
    const stored = readGitRepoState(root)
    const entry = stored.branches.find((branch) => branch.name === 'feature/delivery')
    assert.equal(entry.lonely, true)
    assert.ok(entry.attribution, 'every successful lonely scan carries an attribution record')
    assert.deepEqual(entry.attribution.linkedTasks, [
      { id: first, title: 'delivered work item', commit: deliveredCommit },
      { id: second, title: 'second item on the same delivery commit', commit: deliveredCommit },
    ], 'all tasks explicitly delivering the carried commit are listed; a task outside the branch is not')
    assert.deepEqual(entry.attribution.pendingTasks.map((task) => [task.id, task.reason, task.commit]), [
      [recordedOnMain, 'already_in_main', baseCommit],
      [manual, 'no_commit_hash', null],
    ], 'branch-recorded completions that cannot be confirmed as branch-delivered commits are pending with a concrete reason')
    assert.equal(entry.attribution.pendingTasks[1].version, 'v1.2.3')
    assert.deepEqual(entry.attribution.unattributedCommits.map(({ sha, subject }) => ({ sha, subject })), [{ sha: unexplainedCommit, subject: 'unexplained follow-up' }], 'a commit with no matching task delivery hash is listed by hash and subject')
    assert.ok(entry.attribution.unattributedCommits.every((commit) => Number.isFinite(Date.parse(commit.at))), 'unattributed commits carry their commit timestamp for version-window attribution')
    assert.equal(entry.attribution.unattributedCommitCount, 1)
    assert.equal(entry.attribution.uniqueCommitCount, 2)
    assert.equal(entry.attribution.truncated, false)
    assert.equal(stored.branches.find((branch) => branch.isDefault).attribution, undefined, 'the default branch is not annotated as a lonely subject')
    const frozen = JSON.stringify(stored.branches)
    assert.equal(frozen.includes('base on main'), false, 'commit subjects are reported, never worktree paths or unrelated history dumps')
    assert.equal(frozen.includes(world.base.replace(/\\/g, '\\\\')), false)
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('branch snapshots record local-vs-remote push status: unpushed default branch, synced branch, local-only branch, and no fact without a remote', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-push-status-fixture')
    const bare = path.join(world.base, 'push-origin.git')
    await mkdir(bare)
    execFileSync('git', ['init', '--bare', '--quiet', bare], { windowsHide: true })
    git(root, ['init', '-b', 'main', '--quiet'])
    git(root, ['config', 'user.email', 'push@example.com'])
    git(root, ['config', 'user.name', 'Push Test'])
    commit(root, 'base')
    git(root, ['remote', 'add', 'origin', bare])
    git(root, ['push', '--quiet', '-u', 'origin', 'main'])
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    // One unpushed commit on the default branch: main is ahead of origin/main.
    commit(root, 'unpushed main work')
    // A feature branch pushed to its own remote twin: in sync with it.
    git(root, ['checkout', '--quiet', '-b', 'feature/synced'])
    commit(root, 'synced feature work')
    git(root, ['push', '--quiet', '-u', 'origin', 'feature/synced'])
    git(root, ['checkout', '--quiet', 'main'])
    // A feature branch never pushed: local only, no remote twin.
    git(root, ['checkout', '--quiet', '-b', 'feature/local-only'])
    commit(root, 'local-only work')
    git(root, ['checkout', '--quiet', 'main'])

    const synced = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(synced.ok, true, JSON.stringify(synced))
    const byName = Object.fromEntries(readGitRepoState(root).branches.map((entry) => [entry.name, entry]))
    assert.deepEqual(byName.main.push, { hasRemoteTwin: true, ahead: 1, behind: 0 }, 'the default branch reports one unpushed commit ahead of origin/main')
    assert.deepEqual(byName['feature/synced'].push, { hasRemoteTwin: true, ahead: 0, behind: 0 }, 'a branch pushed to its remote twin is in sync')
    assert.deepEqual(byName['feature/local-only'].push, { hasRemoteTwin: false, ahead: null, behind: null }, 'a branch with no remote twin is reported as not pushed')

    // A repository without any remote has nothing to push to: no push fact at all.
    const loneRoot = await initProject(world, 'git-push-status-no-remote')
    git(loneRoot, ['init', '-b', 'main', '--quiet'])
    git(loneRoot, ['config', 'user.email', 'lone@example.com'])
    git(loneRoot, ['config', 'user.name', 'Lone Test'])
    commit(loneRoot, 'lone base')
    const loneSync = await syncGitDelivery(loneRoot, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(loneSync.ok, true, JSON.stringify(loneSync))
    const loneByName = Object.fromEntries(readGitRepoState(loneRoot).branches.map((entry) => [entry.name, entry]))
    assert.equal(loneByName.main.push, undefined, 'without a remote the default branch carries no push fact')
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('ahead branches record unpushed commits and the tasks that delivered them, including on the default branch, while local-only branches get no unpushed detail', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-push-detail-fixture')
    const bare = path.join(world.base, 'push-detail-origin.git')
    await mkdir(bare)
    execFileSync('git', ['init', '--bare', '--quiet', bare], { windowsHide: true })
    git(root, ['init', '-b', 'main', '--quiet'])
    git(root, ['config', 'user.email', 'pushdetail@example.com'])
    git(root, ['config', 'user.name', 'Push Detail Test'])
    commit(root, 'base on main')
    git(root, ['remote', 'add', 'origin', bare])
    git(root, ['push', '--quiet', '-u', 'origin', 'main'])

    // feature/ahead gets a pushed base, then two unpushed commits.
    git(root, ['checkout', '--quiet', '-b', 'feature/ahead'])
    commit(root, 'feature base')
    git(root, ['push', '--quiet', '-u', 'origin', 'feature/ahead'])
    git(root, ['checkout', '--quiet', 'main'])
    // One unpushed commit on the default branch itself.
    commit(root, 'main unpushed work')
    const mainUnpushed = git(root, ['rev-parse', 'HEAD'])
    git(root, ['checkout', '--quiet', 'feature/ahead'])
    commit(root, 'task delivered work')
    const taskCommit = git(root, ['rev-parse', 'HEAD'])
    commit(root, 'unexplained work')
    const unexplainedCommit = git(root, ['rev-parse', 'HEAD'])
    // A branch with no remote twin at all.
    git(root, ['checkout', '--quiet', '-b', 'feature/local-only'])
    commit(root, 'local only work')
    git(root, ['checkout', '--quiet', 'main'])

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const cli = (args, label) => {
      const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    const taskId = cli(['create', '--title', 'delivered the unpushed work'], 'create task').task.id
    cli(['start', taskId], `start ${taskId}`)
    cli(['done', taskId, '--version', taskCommit.slice(0, 7), '--evidence', 'delivered the unpushed work verified'], `done ${taskId}`)

    const synced = await syncGitDelivery(root, { git: {} }, { fetch: false, nowMs: Date.now() })
    assert.equal(synced.ok, true, JSON.stringify(synced))
    const byName = Object.fromEntries(readGitRepoState(root).branches.map((entry) => [entry.name, entry]))

    // The default branch is ahead and lists its own unpushed commit.
    assert.equal(byName.main.push.ahead, 1)
    assert.deepEqual(byName.main.pushDetail, {
      linkedTasks: [],
      unpushedCommits: [{ sha: mainUnpushed, subject: 'main unpushed work', at: byName.main.pushDetail.unpushedCommits[0].at }],
      unpushedCommitCount: 1,
      uniqueCommitCount: 1,
      truncated: false,
    }, 'the default branch carries an unpushed-work detail with no linked task')
    assert.ok(Number.isFinite(Date.parse(byName.main.pushDetail.unpushedCommits[0].at)), 'unpushed commits carry their commit timestamp')

    // feature/ahead links the task that delivered one unpushed commit and
    // lists the other unpushed commit, which no task references.
    assert.equal(byName['feature/ahead'].push.ahead, 2)
    assert.deepEqual(byName['feature/ahead'].pushDetail.linkedTasks, [{ id: taskId, title: 'delivered the unpushed work', commit: taskCommit }])
    assert.deepEqual(byName['feature/ahead'].pushDetail.unpushedCommits.map(({ sha, subject }) => ({ sha, subject })), [{ sha: unexplainedCommit, subject: 'unexplained work' }])
    assert.ok(Number.isFinite(Date.parse(byName['feature/ahead'].pushDetail.unpushedCommits[0].at)), 'unpushed commits carry their commit timestamp')
    assert.equal(byName['feature/ahead'].pushDetail.unpushedCommitCount, 1)
    assert.equal(byName['feature/ahead'].pushDetail.uniqueCommitCount, 2)
    assert.equal(byName['feature/ahead'].pushDetail.truncated, false)

    // A branch with no remote twin reports "not pushed" but has no unpushed detail.
    assert.deepEqual(byName['feature/local-only'].push, { hasRemoteTwin: false, ahead: null, behind: null })
    assert.equal(byName['feature/local-only'].pushDetail, undefined)

    const frozen = JSON.stringify(byName)
    assert.equal(frozen.includes('base on main'), false, 'only unpushed commit subjects are reported, not unrelated history')
    assert.equal(frozen.includes(world.base.replace(/\\/g, '\\\\')), false, 'no host paths leak into the snapshot')
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
