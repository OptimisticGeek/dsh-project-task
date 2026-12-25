import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { saveGitRepoState } from '../lib/database.js'
import { buildProgressView } from '../lib/progress-data.js'
import { cleanupWorld, initProject, makeWorld } from '../test-support/detail-helpers.mjs'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

test('progress projection exposes repository branches as subjects with merge destinations, not completed tasks', async () => {
  const world = await makeWorld()
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'branch-graph-projection')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const now = Date.now()
    const iso = new Date(now - 60000).toISOString()
    const sha = (ch) => ch.repeat(40)
    const branches = [
      { name: 'main', isDefault: true, state: 'default', tip: sha('a'), tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: ['feature/local-only', 'feature/merged'], push: { hasRemoteTwin: true, ahead: 2, behind: 0 }, pushDetail: { linkedTasks: [{ id: 'T-0201', title: 'main delivery', commit: sha('a') }], unpushedCommits: [{ sha: sha('c'), subject: 'unpushed main commit' }], unpushedCommitCount: 1, uniqueCommitCount: 2, truncated: false } },
      { name: 'feature/merged', state: 'merged', tip: sha('b'), tipAt: new Date(now - 500000).toISOString(), active: true, local: true, remoteTracked: false, remote: false, mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }], contains: [], push: { hasRemoteTwin: true, ahead: 0, behind: 0 } },
      { name: 'feature/local-only', state: 'local_only', tip: sha('c'), tipAt: new Date(now - 400000).toISOString(), active: true, local: true, remoteTracked: false, remote: false, mergedInto: [{ name: 'main', kind: 'default' }], contains: [], push: { hasRemoteTwin: false, ahead: null, behind: null } },
      { name: 'feature/integration', state: 'unmerged', tip: sha('d'), tipAt: new Date(now - 300000).toISOString(), active: true, local: true, remoteTracked: false, remote: false, mergedInto: [], contains: ['feature/topic'], attribution: {
        linkedTasks: [{ id: 'T-0101', title: 'carried delivery', commit: sha('d') }, { id: 'T-0102', title: 'same commit second task', commit: sha('d') }],
        pendingTasks: [{ id: 'T-0103', title: 'recorded another version', version: 'v9', commit: sha('a'), reason: 'already_in_main' }, { id: 'T-bad', title: '', version: null, commit: '/tmp/leak', reason: 'invented' }],
        unattributedCommits: [{ sha: sha('e'), subject: 'no task recorded this' }, { sha: 'not-a-sha', subject: 'dropped' }],
        unattributedCommitCount: 3,
        uniqueCommitCount: 4,
        truncated: true,
      } },
      { name: 'feature/topic', state: 'merged_elsewhere', tip: sha('e'), tipAt: new Date(now - 200000).toISOString(), active: true, local: true, remoteTracked: false, remote: false, mergedInto: [{ name: 'feature/integration', kind: 'branch' }], contains: [], push: { hasRemoteTwin: true, ahead: -3, behind: 'abc', extra: 'ignored' }, pushDetail: { linkedTasks: [{ id: 'T-x', title: '', commit: 'not-a-sha' }, { id: 'T-y', title: 'valid task', commit: sha('e') }], unpushedCommits: [{ sha: 'bad', subject: 'dropped' }], unpushedCommitCount: -5, uniqueCommitCount: 'abc', truncated: 'yes' } },
      { name: 'feature/unmerged', state: 'unmerged', tip: sha('f'), tipAt: new Date(now - 100000).toISOString(), active: true, local: false, remoteTracked: true, remote: true, mergedInto: [], contains: [], patchEquivalent: true, patchEquivalentIn: 'origin/main', dirty: { tracked: 2, untracked: 1, total: 3 }, push: { hasRemoteTwin: true, ahead: 1, behind: 2 } },
      { name: 'feature/unverified', state: 'unknown', tip: sha('1'), tipAt: iso, active: false, local: true, remoteTracked: false, remote: false, mergedInto: [], contains: [] },
    ]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'repo-fp', branches })

    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_branch_graph', reclaim: { enabled: false }, nowMs: now })
    const graph = view.branchGraph
    assert.equal(view.branchTimeline, undefined, 'the old task-centric timeline is no longer emitted')
    assert.equal(graph.repo.defaultBranch, 'main')
    assert.equal(graph.repo.remoteName, 'origin')
    assert.equal(graph.repo.stale, false)
    assert.equal(graph.repo.scanOk, true)
    assert.equal(graph.scanned, true)
    assert.deepEqual(graph.trunk, { name: 'main', tip: sha('a'), tipAt: iso, active: true, push: { hasRemoteTwin: true, ahead: 2, behind: 0 }, pushDetail: { linkedTasks: [{ id: 'T-0201', title: 'main delivery', commit: sha('a') }], unpushedCommits: [{ sha: sha('c'), subject: 'unpushed main commit' }], unpushedCommitCount: 1, uniqueCommitCount: 2, truncated: false } })
    assert.deepEqual(graph.counts, { total: 6, merged: 1, merged_elsewhere: 1, local_only: 1, unmerged: 2, unknown: 1 })
    assert.deepEqual(graph.items.map((item) => item.name), ['feature/unmerged', 'feature/integration', 'feature/topic', 'feature/local-only', 'feature/unverified', 'feature/merged'], 'action first: unmerged, merged only elsewhere, local-only, unknown, then merged')
    assert.equal(graph.items.some((item) => 'id' in item || 'title' in item || 'doneAt' in item), false, 'branch rows never carry task identity or completion fields')
    assert.equal(graph.items.some((item) => item.name === 'main'), false, 'the default branch is the trunk/target, not counted as a branch needing merge')

    const byName = Object.fromEntries(graph.items.map((item) => [item.name, item]))
    assert.deepEqual(byName['feature/unmerged'].mergedInto, [])
    assert.equal(byName['feature/unmerged'].lonely, true, 'terminal unmerged branches are marked lonely')
    assert.equal(byName['feature/integration'].lonely, true, 'a terminal that contains older merged branches is still lonely')
    assert.equal(byName['feature/topic'].lonely, false, 'branches merged into another branch are excluded')
    assert.equal(byName['feature/local-only'].lonely, false)
    assert.equal(byName['feature/merged'].lonely, false)
    assert.equal(byName['feature/unverified'].lonely, false)
    assert.equal(byName['feature/merged'].normal, true, 'a branch verified as merged into the default branch is classified normal')
    for (const name of ['feature/local-only', 'feature/topic', 'feature/integration', 'feature/unmerged', 'feature/unverified']) {
      assert.equal(byName[name].normal, false, `${name} is not counted as a normal merged branch`)
    }
    assert.deepEqual(graph.trunk.push, { hasRemoteTwin: true, ahead: 2, behind: 0 }, 'the trunk exposes the default branch push status')
    assert.deepEqual(byName['feature/merged'].push, { hasRemoteTwin: true, ahead: 0, behind: 0 }, 'a synced branch keeps zero ahead/behind')
    assert.deepEqual(byName['feature/local-only'].push, { hasRemoteTwin: false, ahead: null, behind: null }, 'a local-only branch is projected as not pushed')
    assert.deepEqual(byName['feature/unmerged'].push, { hasRemoteTwin: true, ahead: 1, behind: 2 }, 'ahead/behind pass through unchanged')
    assert.deepEqual(byName['feature/topic'].push, { hasRemoteTwin: true, ahead: null, behind: null }, 'invalid ahead/behind values normalize to null and extra fields are dropped')
    assert.equal(byName['feature/unverified'].push, null, 'a branch without a push fact projects as null')
    assert.deepEqual(byName['feature/topic'].pushDetail, { linkedTasks: [{ id: 'T-x', title: '', commit: null }, { id: 'T-y', title: 'valid task', commit: sha('e') }], unpushedCommits: [], unpushedCommitCount: 0, uniqueCommitCount: 0, truncated: false }, 'pushDetail hardens invalid commits/counts and drops bad shas')
    assert.equal(byName['feature/unmerged'].pushDetail, null, 'a branch without unpushed detail projects as null')
    assert.equal(byName['feature/merged'].pushDetail, null, 'a synced branch carries no unpushed detail')
    assert.equal(byName['feature/unmerged'].patchEquivalent, true)
    assert.equal(byName['feature/unmerged'].patchEquivalentIn, 'origin/main')
    assert.deepEqual(byName['feature/unmerged'].dirty, { tracked: 2, untracked: 1, total: 3 })
    assert.equal(byName['feature/integration'].patchEquivalent, false)
    assert.equal(byName['feature/integration'].dirty, null)
    assert.deepEqual(byName['feature/integration'].attribution.linkedTasks, [
      { id: 'T-0101', title: 'carried delivery', commit: sha('d') },
      { id: 'T-0102', title: 'same commit second task', commit: sha('d') },
    ], 'linked tasks are projected with their delivery commit')
    assert.deepEqual(byName['feature/integration'].attribution.pendingTasks, [
      { id: 'T-0103', title: 'recorded another version', version: 'v9', commit: sha('a'), reason: 'already_in_main' },
      { id: 'T-bad', title: '', version: null, commit: null, reason: 'not_in_branch' },
    ], 'pending attribution keeps only known reasons and full commit hashes')
    assert.deepEqual(byName['feature/integration'].attribution.unattributedCommits, [{ sha: sha('e'), subject: 'no task recorded this' }])
    assert.equal(byName['feature/integration'].attribution.unattributedCommitCount, 3)
    assert.equal(byName['feature/integration'].attribution.uniqueCommitCount, 4)
    assert.equal(byName['feature/integration'].attribution.truncated, true)
    assert.equal(byName['feature/unmerged'].attribution, null, 'old snapshots without attribution stay explicitly not analyzed')
    assert.equal(byName['feature/unmerged'].scope, 'remote')
    assert.equal(byName['feature/unmerged'].tip, sha('f'))
    assert.deepEqual(byName['feature/integration'].contains, ['feature/topic'])
    assert.deepEqual(byName['feature/integration'].mergedInto, [], 'an integration branch is itself unmerged until it reaches a target')
    assert.deepEqual(byName['feature/topic'].mergedInto, [{ name: 'feature/integration', kind: 'branch' }])
    assert.deepEqual(byName['feature/local-only'].mergedInto, [{ name: 'main', kind: 'default' }])
    assert.deepEqual(byName['feature/merged'].mergedInto, [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }])
    assert.equal(byName['feature/merged'].tipAt, new Date(now - 500000).toISOString())
    assert.equal(JSON.stringify(view).includes(root), false, 'branch projection never leaks the host project root')

    const stale = await buildProgressView(root, CONFIG, { projectId: 'prj_branch_graph', reclaim: { enabled: false }, nowMs: now + 16 * 60 * 1000 })
    assert.equal(stale.branchGraph.repo.stale, true, 'old scan heartbeat is flagged without dropping branch rows')
    assert.equal(stale.branchGraph.items.length, 6)

    // A snapshot written by an older scanner only has {name,tip,...} entries:
    // keep them visible as unverified branches rather than inventing merges.
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'legacy', branches: [{ name: 'legacy/old', tip: sha('9'), tipAt: iso, active: false, remote: false }] })
    const legacy = (await buildProgressView(root, CONFIG, { projectId: 'prj_branch_graph', reclaim: { enabled: false }, nowMs: now })).branchGraph
    assert.equal(legacy.scanned, false)
    assert.equal(legacy.trunk, null)
    assert.deepEqual(legacy.counts, { total: 1, merged: 0, merged_elsewhere: 0, local_only: 0, unmerged: 0, unknown: 1 })
    assert.equal(legacy.items[0].name, 'legacy/old')
    assert.equal(legacy.items[0].state, 'unknown')
    assert.equal(legacy.items[0].lonely, false)
    assert.equal(legacy.items[0].attribution, null)
    assert.deepEqual(legacy.items[0].mergedInto, [])
    assert.equal(legacy.items[0].tip, sha('9'))
  } finally {
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
