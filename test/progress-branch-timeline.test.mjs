import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { saveGitRepoState, saveGitTaskState } from '../lib/database.js'
import { buildProgressView } from '../lib/progress-data.js'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('progress projection builds a read-only branch merge timeline from SQLite snapshots, preferring main and highlighting risk first', async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'branch-timeline-projection')
    execFileSync('git', ['-C', root, 'init', '--quiet', '--initial-branch=main'], { windowsHide: true })
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const doneWith = (title, version) => {
      const id = run(['create', '--title', title]).task.id
      run(['start', id], `start ${id}`)
      run(['done', id, '--version', version, '--evidence', `${title}已验证。`], `done ${id}`)
      return id
    }
    const ids = {
      mainline: doneWith('已进入主分支的交付', 'v-main'),
      local: doneWith('仅本地主分支的交付', 'v-local'),
      tracked: doneWith('活跃分支上的交付', 'v-tracked'),
      orphan: doneWith('非活跃分支上的孤立交付', 'v-orphan'),
      unknown: doneWith('手工标签待核验', 'v1.2.3'),
      legacy: doneWith('只有旧记录的交付', 'v-legacy'),
    }
    const open = run(['create', '--title', '尚未完成的任务']).task.id
    run(['start', open], 'start open task')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const now = Date.now()
    const iso = new Date(now - 60000).toISOString()
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'repo-fp', branches: [] })
    const commit = (n) => String(n).repeat(40).slice(0, 40)
    const base = { localMainContains: null, remoteMainContains: null, mainRef: 'refs/heads/main', remoteRef: 'refs/remotes/origin/main', sourceTipSha: null, sourceTipAt: null, activeBranches: [], evidence: {}, fingerprint: 'x', checkedAt: iso, riskSince: null, alertTaskId: null }
    saveGitTaskState(root, ids.mainline, { ...base, state: 'mainline', deliveredCommit: commit('a'), localMainContains: true, remoteMainContains: true, sourceBranch: 'feature/already-merged', reason: 'contained_in_main' })
    saveGitTaskState(root, ids.local, { ...base, state: 'local_main_only', deliveredCommit: commit('b'), localMainContains: true, remoteMainContains: false, sourceBranch: 'feature/local-delivery', reason: 'not_in_remote_main' })
    saveGitTaskState(root, ids.tracked, { ...base, state: 'tracked', deliveredCommit: commit('c'), localMainContains: false, remoteMainContains: false, sourceBranch: 'feature/active-delivery', activeBranches: ['feature/active-delivery'], reason: 'contained_in_active_branch' })
    saveGitTaskState(root, ids.orphan, { ...base, state: 'orphaned', deliveredCommit: commit('d'), localMainContains: false, remoteMainContains: false, sourceBranch: 'feature/orphaned-delivery', activeBranches: [], reason: 'not_in_main_or_active_branch', riskSince: iso, alertTaskId: 'T-9999' })
    saveGitTaskState(root, ids.unknown, { ...base, state: 'unknown', deliveredCommit: null, sourceBranch: 'main', reason: 'manual_version' })

    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_timeline', reclaim: { enabled: false }, nowMs: now })
    const timeline = view.branchTimeline
    assert.equal(timeline.repo.defaultBranch, 'main')
    assert.equal(timeline.repo.remoteName, 'origin')
    assert.equal(timeline.repo.stale, false)
    assert.equal(timeline.repo.scanOk, true)
    assert.deepEqual(timeline.counts, { total: 6, mainline: 1, local_main_only: 1, tracked: 1, orphaned: 1, unknown: 2 })
    assert.deepEqual(timeline.items.map((item) => item.state), ['orphaned', 'tracked', 'local_main_only', 'unknown', 'unknown', 'mainline'], 'risk first, merged last')
    assert.equal(timeline.items[0].id, ids.orphan)
    assert.equal(timeline.items[0].branch, 'feature/orphaned-delivery')
    assert.equal(timeline.items[0].riskSince, iso)
    assert.equal(timeline.items[0].alertTaskId, 'T-9999')
    assert.equal(timeline.items[0].commit, commit('d'))
    assert.equal(timeline.items[1].id, ids.tracked)
    assert.equal(timeline.items[1].branch, 'feature/active-delivery')
    assert.equal(timeline.items[2].branch, 'main', 'local main containment displays the main branch instead of the original feature branch')
    const unknownItems = timeline.items.filter((item) => item.state === 'unknown')
    assert.deepEqual(new Set(unknownItems.map((item) => item.id)), new Set([ids.unknown, ids.legacy]))
    const legacy = unknownItems.find((item) => item.id === ids.legacy)
    assert.equal(legacy.branch, 'main', 'legacy completion record without a snapshot remains visible as unverified')
    assert.equal(legacy.checkedAt, null)
    assert.equal(legacy.commit, null)
    assert.equal(timeline.items.at(-1).id, ids.mainline)
    assert.equal(timeline.items.at(-1).branch, 'main', 'main containment wins over the original feature branch')
    assert.equal(timeline.items.at(-1).commit, commit('a'))
    assert.equal(timeline.items.some((item) => item.id === open), false, 'unfinished tasks never appear as deliveries')
    assert.match(timeline.items.find((item) => item.id === ids.mainline).checkedAt, /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(JSON.stringify(view).includes(root), false, 'timeline never leaks the host project root')

    const stale = await buildProgressView(root, CONFIG, { projectId: 'prj_timeline', reclaim: { enabled: false }, nowMs: now + 16 * 60 * 1000 })
    assert.equal(stale.branchTimeline.repo.stale, true, 'old scan heartbeat is flagged without pretending task verdicts vanished')
    assert.equal(stale.branchTimeline.items.length, 6)
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
