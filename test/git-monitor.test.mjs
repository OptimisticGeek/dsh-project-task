import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { readGitRepoState, readGitTaskStates } from '../lib/database.js'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0

function git(root, args, extraEnv = {}) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('git sync classifies mainline/local-only/tracked/orphaned/unknown, accepts recorded short commit hashes, and skips unchanged task rows', { skip: !HAS_GIT }, async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'git-monitor-fixture')
    const bare = path.join(world.base, 'origin.git')
    await mkdir(bare)
    execFileSync('git', ['init', '--bare', '--quiet', bare], { windowsHide: true })
    git(root, ['init', '-b', 'main', '--quiet'])
    git(root, ['config', 'user.email', 'monitor@example.com'])
    git(root, ['config', 'user.name', 'Monitor Test'])
    git(root, ['commit', '--allow-empty', '--quiet', '-m', 'base'])
    git(root, ['remote', 'add', 'origin', bare])
    git(root, ['push', '--quiet', '-u', 'origin', 'main'])
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    const doneTask = (title) => {
      const created = json(runCli(world, root, ['create', '--title', title, '--by', 'tester', '--json']), `create ${title}`).task.id
      json(runCli(world, root, ['start', created, '--by', 'tester', '--json']), `start ${created}`)
      json(runCli(world, root, ['done', created, '--by', 'tester', '--evidence', `${title} 已验证`, '--json']), `done ${created}`)
      return created
    }

    // 1. Tracked: committed on a fresh feature branch whose tip is still active.
    git(root, ['checkout', '--quiet', '-b', 'feature/active'])
    git(root, ['commit', '--allow-empty', '--quiet', '-m', 'tracked change'])
    const trackedCommit = git(root, ['rev-parse', 'HEAD'])
    const trackedId = doneTask('活跃分支上的交付')

    // 2. Local main only: committed on main, not yet pushed to origin/main.
    git(root, ['checkout', '--quiet', 'main'])
    git(root, ['commit', '--allow-empty', '--quiet', '-m', 'local main change'])
    const localMainCommit = git(root, ['rev-parse', 'HEAD'])
    const localMainId = doneTask('仅本地主分支的交付')

    // 3. Tracked on another active branch.
    git(root, ['checkout', '--quiet', '-b', 'feature/second'])
    git(root, ['commit', '--allow-empty', '--quiet', '-m', 'second active'])
    const secondId = doneTask('第二活跃分支上的交付')

    // 4. Orphaned: its branch tip becomes older than the active window.
    git(root, ['checkout', '--quiet', '-b', 'feature/old'])
    git(root, ['commit', '--allow-empty', '--quiet', '-m', 'old work'])
    const orphanId = doneTask('非活跃分支上的交付')
    git(root, ['commit', '--allow-empty', '--quiet', '-m', 'old tip'], { GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' })

    // 5. Manual version label: cannot be verified as a commit.
    git(root, ['checkout', '--quiet', 'main'])
    const manualCreated = json(runCli(world, root, ['create', '--title', '手工版本交付', '--by', 'tester', '--json']), 'create manual').task.id
    json(runCli(world, root, ['start', manualCreated, '--by', 'tester', '--json']), 'start manual')
    json(runCli(world, root, ['done', manualCreated, '--by', 'tester', '--evidence', '手工验收', '--version', 'v1.2.3', '--json']), 'done manual')

    // 6. Manual short commit hash: a hexadecimal version recorded with --version
    // is verifiable when it resolves to a real commit in this repository.
    const manualHashCreated = json(runCli(world, root, ['create', '--title', '显式短哈希交付', '--by', 'tester', '--json']), 'create manual hash').task.id
    json(runCli(world, root, ['start', manualHashCreated, '--by', 'tester', '--json']), 'start manual hash')
    json(runCli(world, root, ['done', manualHashCreated, '--by', 'tester', '--evidence', '短哈希摘要核验', '--version', localMainCommit.slice(0, 7), '--json']), 'done manual hash')

    const first = json(runCli(world, root, ['git', 'sync', '--no-fetch', '--json']), 'sync first')
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(first.defaultBranch, 'main')
    assert.equal(first.fetched, false)
    assert.equal(first.inspected, 6)
    assert.equal(first.updated, 6)
    assert.equal(first.unchanged, 0)

    let repo = readGitRepoState(root)
    assert.equal(repo.scanOk, true)
    assert.equal(repo.defaultBranch, 'main')
    assert.ok(repo.branches.some((entry) => entry.name === 'feature/active' && entry.active === true))
    assert.ok(repo.branches.some((entry) => entry.name === 'feature/old' && entry.active === false))

    let byId = Object.fromEntries(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
    assert.equal(byId[trackedId].state, 'tracked')
    assert.equal(byId[trackedId].deliveredCommit, trackedCommit)
    assert.deepEqual(byId[trackedId].activeBranches, ['feature/active'])
    assert.equal(byId[trackedId].localMainContains, false)
    assert.equal(byId[trackedId].remoteMainContains, false)
    assert.equal(byId[trackedId].sourceBranch, 'feature/active')
    assert.equal(byId[localMainId].state, 'local_main_only')
    assert.equal(byId[localMainId].localMainContains, true)
    assert.equal(byId[localMainId].remoteMainContains, false)
    assert.equal(byId[secondId].state, 'tracked')
    assert.deepEqual(byId[secondId].activeBranches, ['feature/second'])
    assert.equal(byId[orphanId].state, 'orphaned')
    assert.deepEqual(byId[orphanId].activeBranches, [])
    assert.equal(byId[orphanId].sourceBranch, 'feature/old')
    assert.equal(byId[manualCreated].state, 'unknown')
    assert.equal(byId[manualCreated].reason, 'manual_version')
    assert.equal(byId[manualCreated].deliveredCommit, null)
    assert.equal(byId[manualHashCreated].state, 'local_main_only', 'a recorded short commit hash is checked directly without requiring the structured snapshot')
    assert.equal(byId[manualHashCreated].deliveredCommit, localMainCommit, 'short hash resolves to the full commit object for traceability')
    assert.equal(byId[manualHashCreated].localMainContains, true)
    assert.equal(byId[manualHashCreated].remoteMainContains, false)
    assert.equal(byId[manualHashCreated].reason, 'not_in_remote_main')

    const firstStamps = Object.fromEntries(Object.entries(byId).map(([id, entry]) => [id, entry.checkedAt]))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = json(runCli(world, root, ['git', 'sync', '--no-fetch', '--json']), 'sync second')
    assert.equal(second.updated, 0, 'unchanged verdicts must not rewrite task rows')
    assert.equal(second.unchanged, 6)
    byId = Object.fromEntries(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
    assert.deepEqual(Object.fromEntries(Object.entries(byId).map(([id, entry]) => [id, entry.checkedAt])), firstStamps, 'task checked_at stays untouched when nothing changed')
    repo = readGitRepoState(root)
    assert.ok(repo.scannedAt >= second.scannedAt, 'repo scan heartbeat is current')

    // Publishing local main moves the local-only task to mainline without rerunning done.
    git(root, ['push', '--quiet', 'origin', 'main'])
    const third = json(runCli(world, root, ['git', 'sync', '--no-fetch', '--json']), 'sync after push')
    assert.equal(third.ok, true)
    assert.ok(third.updated >= 1)
    byId = Object.fromEntries(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
    assert.equal(byId[localMainId].state, 'mainline')
    assert.equal(byId[localMainId].remoteMainContains, true)
    assert.equal(byId[localMainId].reason, 'contained_in_main')
    assert.equal(byId[manualHashCreated].state, 'mainline', 'the short-hash delivery follows the same push transition')
    assert.equal(byId[manualHashCreated].remoteMainContains, true)

    // Confirmed orphan must stay inactive for the grace period before one
    // system notification task is created; rescanning is idempotent.
    const previousNow = process.env.PTASK_GIT_NOW_MS
    try {
      const baseline = Date.parse(readGitRepoState(root).scannedAt)
      byId = Object.fromEntries(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
      assert.ok(byId[orphanId].riskSince, 'first confirmed orphan starts the risk clock')
      const originalRiskSince = byId[orphanId].riskSince
      assert.equal(byId[orphanId].alertTaskId, null)
      process.env.PTASK_GIT_NOW_MS = String(baseline + 25 * 3600000)
      const alarmRun = json(runCli(world, root, ['git', 'sync', '--no-fetch', '--json']), 'sync after grace')
      assert.equal(alarmRun.ok, true)
      assert.equal(alarmRun.alerts.length, 1)
      assert.equal(alarmRun.alerts[0].taskId, orphanId)
      const alertId = alarmRun.alerts[0].alertTaskId
      assert.match(alertId, /^T-\d+$/)
      byId = Object.fromEntries(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
      assert.equal(byId[orphanId].alertTaskId, alertId)
      assert.equal(byId[orphanId].riskSince, originalRiskSince, 'grace clock is measured from first confirmed detection')
      const alertTask = json(runCli(world, root, ['show', alertId, '--full', '--json']), 'show alert task').task
      assert.match(alertTask.title, /\[分支提醒\].*疑似遗漏/)
      assert.equal(alertTask.status, 'open')
      assert.equal(alertTask.priority, 'P1')
      assert.match(alertTask.notes, new RegExp(`原任务 ${orphanId}`))
      assert.match(alertTask.notes, new RegExp(byId[orphanId].deliveredCommit))
      const original = json(runCli(world, root, ['show', orphanId, '--json']), 'original remains done').task
      assert.equal(original.status, 'done', 'notification must not reopen or block the original task')

      const again = json(runCli(world, root, ['git', 'sync', '--no-fetch', '--json']), 'sync again after alert')
      assert.equal(again.alerts.length, 0, 'no duplicate notification while still orphaned')
      assert.equal(again.updated, 0)
      assert.equal(again.unchanged, 6, 'alert task itself is not inspected as a delivery')

      // New activity on the attributed branch restores tracked state and clears risk_since.
      git(root, ['checkout', '--quiet', 'feature/old'])
      git(root, ['commit', '--allow-empty', '--quiet', '-m', 'revived branch work'])
      const revived = json(runCli(world, root, ['git', 'sync', '--no-fetch', '--json']), 'sync after revival')
      assert.equal(revived.ok, true)
      byId = Object.fromEntries(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
      assert.equal(byId[orphanId].state, 'tracked')
      assert.ok(byId[orphanId].activeBranches.includes('feature/old'))
      assert.ok(byId[orphanId].evidence.sourceAheadCount >= 1, 'missing-branch follow-up counts commits after delivery')
      assert.equal(byId[orphanId].riskSince, null, 'recovery clears the risk clock')
      assert.equal(byId[orphanId].alertTaskId, alertId, 'existing notification link stays for dedupe/audit')
      assert.equal(revived.alerts.length, 0)

      // A branch outside the top-N candidate budget still counts when it is
      // active and contains the delivery commit (top-N is never proof of loss).
      const narrowed = json(runCli(world, root, ['git', 'sync', '--no-fetch', '--limit', '1', '--json']), 'sync with tiny candidate budget')
      assert.equal(narrowed.activeCandidates.length, 1)
      byId = Object.fromEntries(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
      assert.equal(byId[secondId].state, 'tracked')
      assert.ok(byId[secondId].activeBranches.includes('feature/second'), 'beyond-budget active branch is still detected')
    } finally {
      if (previousNow === undefined) delete process.env.PTASK_GIT_NOW_MS
      else process.env.PTASK_GIT_NOW_MS = previousNow
    }

    // A failing fetch never downgrades the last reliable per-task snapshot.
    git(root, ['remote', 'set-url', 'origin', path.join(world.base, 'missing-remote.git')])
    const beforeFailure = readGitTaskStates(root)
    const failedRun = runCli(world, root, ['git', 'sync', '--json'])
    assert.notEqual(failedRun.status, 0)
    const failed = JSON.parse(failedRun.stdout)
    assert.equal(failed.ok, false)
    assert.match(failed.error, /fetch failed/)
    assert.deepEqual(readGitTaskStates(root), beforeFailure, 'task verdicts remain untouched on fetch failure')
    assert.equal(readGitRepoState(root).scanOk, false)
    assert.match(readGitRepoState(root).error, /fetch failed/)
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
