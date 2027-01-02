import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { buildBranchOverview, makeBranchStore } from '../lib/branch-overview.js'

const run = promisify(execFile)
async function g(dir, args) {
  return (await run('git', ['-C', dir, ...args], { windowsHide: true, encoding: 'utf8' })).stdout
}
let seq = 0
async function commit(dir, subject) {
  seq += 1
  await writeFile(path.join(dir, 'f' + String(seq).padStart(3, '0') + '.txt'), 'x ' + seq)
  await g(dir, ['add', '-A'])
  await g(dir, ['commit', '-m', subject, '--no-verify'])
  return (await g(dir, ['rev-parse', 'HEAD'])).trim()
}

async function makeRepo() {
  const dir = await mkdtemp(path.join(tmpdir(), 'branch-overview-'))
  const origin = path.join(dir, 'origin.git')
  await rm(origin, { recursive: true, force: true })
  await mkdir(origin, { recursive: true })
  const work = path.join(dir, 'work')
  await rm(work, { recursive: true, force: true })
  await g(origin, ['init', '--bare', '-b', 'main', '.'])
  await g(origin, ['clone', '.', work])
  for (const [k, v] of [['user.email', 't@l'], ['user.name', 't'], ['commit.gpgsign', 'false'], ['advice.detachedHead', 'false']]) {
    await g(work, ['config', k, v])
  }
  const hashes = []
  for (let i = 1; i <= 8; i += 1) {
    const tid = i % 4 === 0 ? ' (T-' + String(i / 4).padStart(4, '0') + ')' : ''
    hashes.push(await commit(work, 'feat: step ' + i + tid))
  }
  await g(work, ['push', 'origin', 'main'])
  const u1 = await commit(work, 'feat: unpushed one')
  await commit(work, 'chore: unpushed two')
  await g(work, ['tag', 'v0.0.1', hashes[7]])
  await g(work, ['checkout', '-b', 'feat/merged'])
  await commit(work, 'feat: merged part one')
  await commit(work, 'feat: merged part two')
  await g(work, ['checkout', 'main'])
  await g(work, ['merge', '--no-ff', '-m', 'merge feat/merged', 'feat/merged'])
  await g(work, ['push', 'origin', 'main'])
  await g(work, ['checkout', '-b', 'feat/squash'])
  const s1 = await commit(work, 'feat: squash part one (T-0003)')
  await commit(work, 'feat: squash part two')
  await g(work, ['checkout', 'main'])
  await g(work, ['merge', '--squash', 'feat/squash'])
  await g(work, ['commit', '-m', 'chore: squash merge', '--no-verify'])
  await g(work, ['checkout', '-b', 'feat/open'])
  const o1 = await commit(work, 'feat: open part one (T-0004)')
  await commit(work, 'feat: open part two')
  await g(work, ['checkout', 'main'])
  await g(work, ['checkout', '-b', 'feat/orphan'])
  await commit(work, 'chore: random cleanup')
  await g(work, ['checkout', 'main'])
  const tasks = [
    { id: 'T-0001', title: 'a', doneVersion: hashes[3].slice(0, 7) },
    { id: 'T-0002', title: 'b', doneVersion: hashes[7].slice(0, 7) },
    { id: 'T-0003', title: 'c', doneVersion: s1.slice(0, 7) },
    { id: 'T-0004', title: 'd', doneVersion: o1.slice(0, 7) },
    { id: 'T-0005', title: 'e', doneVersion: null },
    { id: 'T-0008', title: 'tagged', doneVersion: 'v0.0.1' },
  ]
  tasks.forEach((t) => { t.status = 'done' })
  return { dir, work, origin, tasks }
}

const strip = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'computedAt' ? undefined : x)))

async function dated(g, dir, subject, when) {
  const env = { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }
  const { execFile: ef } = await import('node:child_process')
  const { promisify: pr } = await import('node:util')
  await pr(ef)('git', ['-C', dir, 'add', '-A'], { env })
  await pr(ef)('git', ['-C', dir, 'commit', '-m', subject, '--no-verify'], { env })
  return (await g(dir, ['rev-parse', 'HEAD'])).trim()
}

test('non-repo degrades to available=false', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'branch-overview-none-'))
  const view = await buildBranchOverview(dir, [], makeBranchStore())
  assert.equal(view.available, false)
  assert.equal(view.reason, 'NOT_A_REPOSITORY')
  await rm(dir, { recursive: true, force: true })
})

test('cold build classifies branches, tasks and push state', async () => {
  const { work, tasks } = await makeRepo()
  const view = await buildBranchOverview(work, tasks, makeBranchStore())
  assert.equal(view.available, true)
  assert.equal(view.main.name, 'main')
  assert.equal(view.main.remote, 'origin/main')
  assert.equal(view.main.ahead, 1, 'ahead counts unpushed commits once, not doubled')
  assert.equal(view.main.unpushed.length, 1)
  assert.ok(view.main.unpushed.every((u) => u.subject && u.subject.length > 0), 'unpushed subjects resolved')
  const byName = Object.fromEntries(view.branches.map((b) => [b.name, b]))
  assert.equal(byName['feat/merged'].state, 'merged')
  assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(byName['feat/merged'].lastAt), 'branch carries last commit datetime')
  assert.ok(byName['feat/open'].tasks.every((tk) => tk && typeof tk === 'object' && tk.id && typeof tk.title === 'string'), 'branch tasks carry id+title')
  assert.equal(byName['feat/squash'].state, 'merged')
  assert.equal(byName['feat/open'].state, 'independent')
  assert.equal(byName['feat/orphan'].state, 'independent')
  assert.ok(byName['feat/squash'].tasks.some((tk) => tk.id === 'T-0003'), 'anchor task associated to its branch')
  const openIds = view.unlandedTasks.map((u) => u.id)
  assert.ok(openIds.includes('T-0004'), 'unlanded task listed (branch not merged)')
  assert.ok(openIds.includes('T-0003'), 'squash content not pushed to remote => unlanded under remote baseline')
  assert.ok(!openIds.includes('T-0001'), 'pushed and merged task is landed, not listed')
  assert.deepEqual(view.unlandedTasks.find((u) => u.id === 'T-0004').onBranches, ['feat/open'])
  assert.equal(view.main.behind, 0)
  assert.deepEqual(view.unmatchedTaskIds, ['T-0005'])
  assert.ok(!view.unmatchedTaskIds.includes('T-0008'), 'version tag resolved to a commit anchor')
  assert.ok(view.taskLinks.some((l) => l.id === 'T-0001' && l.basis === 'direct'), 'direct anchor present')
  assert.equal(view.unlandedTasks.find((u) => u.id === 'T-0004').title, 'd', 'task rows carry title for id+title display')
  assert.ok(view.commitWithoutTask.some((c) => c.subject === 'chore: random cleanup'), 'orphan commit unmapped')
})

test('warm incremental equals cold rebuild after mutations', async () => {
  const { work, tasks } = await makeRepo()
  const store = makeBranchStore()
  await buildBranchOverview(work, tasks, store)
  await commit(work, 'feat: later main one (T-0006)')
  await g(work, ['checkout', 'feat/open'])
  await commit(work, 'feat: later open')
  await g(work, ['checkout', 'main'])
  await g(work, ['branch', '-D', 'feat/orphan'])
  await g(work, ['checkout', '-b', 'feat/fresh'])
  const f1 = await commit(work, 'feat: fresh (T-0007)')
  await g(work, ['checkout', 'main'])
  const tasks2 = [...tasks, { id: 'T-0006', title: 'f', doneVersion: (await g(work, ['rev-parse', 'HEAD'])).slice(0, 7), status: 'done' }]
  const warm = await buildBranchOverview(work, tasks2, store)
  const cold = await buildBranchOverview(work, tasks2, makeBranchStore())
  assert.deepEqual(strip(warm), strip(cold), 'warm incremental projection equals cold rebuild')
  const byName = Object.fromEntries(warm.branches.map((b) => [b.name, b]))
  assert.ok(!byName['feat/orphan'], 'deleted branch dropped from cache')
  assert.ok(byName['feat/fresh'], 'new branch picked up')
  assert.ok(byName['feat/fresh'].tasks.some((tk) => tk.id === 'T-0007'))
  assert.ok(byName['feat/open'].tasks.some((tk) => tk.id === 'T-0004'))
})

test('time-interval matching binds unique, lists ambiguous, leaves unmatched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'branch-overview-time-'))
  await g(dir, ['init', '-b', 'main', '.'])
  for (const [k, v] of [['user.email', 't@l'], ['user.name', 't'], ['commit.gpgsign', 'false']]) {
    await g(dir, ['config', k, v])
  }
  await writeFile(path.join(dir, 'a.txt'), 'a')
  const hA = await dated(g, dir, 'feat: a (T-0001)', '2026-01-01T10:00:00Z')
  await g(dir, ['checkout', '-b', 'feat/w'])
  await writeFile(path.join(dir, 'b.txt'), 'b')
  const hB = await dated(g, dir, 'chore: b', '2026-01-01T11:00:00Z')
  await writeFile(path.join(dir, 'd.txt'), 'd')
  const hD = await dated(g, dir, 'chore: d', '2026-01-01T11:30:00Z')
  await writeFile(path.join(dir, 'e.txt'), 'e')
  const hE = await dated(g, dir, 'chore: e', '2026-01-08T11:00:00Z')
  await g(dir, ['checkout', 'feat/w'])
  await writeFile(path.join(dir, 't4.txt'), 't4')
  const hT4 = await dated(g, dir, 'feat: T-0004 work', '2026-01-12T10:00:00Z')
  await g(dir, ['checkout', 'main'])
  await writeFile(path.join(dir, 'm.txt'), 'm')
  const hM = await dated(g, dir, 'chore: m2', '2026-01-08T10:30:00Z')
  const tasks = [
    { id: 'T-0001', title: 'a', doneVersion: hA.slice(0, 7), status: 'done', doneAt: '2026-01-01T10:00:00Z' },
    { id: 'T-0002', title: 'b', doneVersion: 'HEAD', status: 'done', doneAt: '2026-01-01T12:00:00Z' },
    { id: 'T-0003', title: 'c', doneVersion: 'HEAD', status: 'done', doneAt: '2026-01-08T12:00:00Z' },
    { id: 'T-0004', title: 'd', doneVersion: 'HEAD', status: 'done', doneAt: '2020-01-01T00:00:00Z' },
  ]
  const view = await buildBranchOverview(dir, tasks, makeBranchStore())
  // T-0003's window holds landed main commit M2 and branch commit E: landed
  // commits are not candidates, so E binds uniquely.
  const timeLink = view.taskLinks.find((l) => l.id === 'T-0003')
  assert.ok(timeLink && timeLink.basis === 'time' && timeLink.commit === hE.slice(0, 7), 'unique not-landed hit binds by time')
  const groups = view.ambiguousGroups
  assert.equal(groups.length, 1, 'same-candidate tasks collapse into one group')
  assert.deepEqual(groups[0].tasks.map((t) => t.id), ['T-0002'], 'group lists its tasks')
  const candHashes = groups[0].candidates.map((x) => x.hash)
  assert.ok(candHashes.includes(hB.slice(0, 7)) && candHashes.includes(hD.slice(0, 7)), 'group candidates are the not-landed window commits')
  assert.ok(!candHashes.includes(hM.slice(0, 7)), 'landed main commits are never candidates')
  assert.deepEqual(view.unmatchedTaskIds, [], 'subject fallback covers placeholder-doneVersion task on a branch')
  assert.ok(view.unlandedTasks.some((u) => u.id === 'T-0004' && u.commit === hT4.slice(0, 7)), 'subject-convention fallback counts as unlanded')
  const shownHashes = view.commitWithoutTask.map((x) => x.hash)
  assert.ok(shownHashes.includes(hB.slice(0, 7)) && shownHashes.includes(hD.slice(0, 7)), 'not-landed pool commits shown')
  assert.ok(!shownHashes.includes(hE.slice(0, 7)) && !shownHashes.includes(hM.slice(0, 7)), 'uniquely matched and landed commits leave the shown pool')
  await rm(dir, { recursive: true, force: true })
})

test('branches merged into another branch are merged_elsewhere, not independent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'branch-overview-merged-elsewhere-'))
  await g(dir, ['init', '-b', 'main', '.'])
  for (const [k, v] of [['user.email', 't@l'], ['user.name', 't'], ['commit.gpgsign', 'false']]) await g(dir, ['config', k, v])
  await writeFile(path.join(dir, 'm.txt'), 'm')
  await g(dir, ['add', '-A'])
  await g(dir, ['commit', '-m', 'chore: base', '--no-verify'])
  await g(dir, ['checkout', '-b', 'feat/d'])
  await writeFile(path.join(dir, 'd.txt'), 'd')
  await g(dir, ['add', '-A'])
  await g(dir, ['commit', '-m', 'chore: d0', '--no-verify'])
  for (const name of ['feat/a', 'feat/b', 'feat/c']) {
    await g(dir, ['checkout', '-b', name])
    await writeFile(path.join(dir, name.replace('feat/', '') + '.txt'), name)
    await g(dir, ['add', '-A'])
    await g(dir, ['commit', '-m', 'feat: ' + name + ' work', '--no-verify'])
    await g(dir, ['checkout', 'feat/d'])
    await g(dir, ['merge', '--no-ff', '-m', 'merge ' + name, name])
  }
  await g(dir, ['checkout', 'main'])
  await writeFile(path.join(dir, 'dup.txt'), 'dup')
  await g(dir, ['add', '-A'])
  await g(dir, ['commit', '-m', 'feat: dup subject', '--no-verify'])
  await g(dir, ['checkout', '-b', 'feat/dup'])
  await writeFile(path.join(dir, 'dup2.txt'), 'dup2')
  await g(dir, ['add', '-A'])
  await g(dir, ['commit', '-m', 'feat: dup subject', '--no-verify'])
  await g(dir, ['checkout', 'main'])
  const view = await buildBranchOverview(dir, [], makeBranchStore())
  const repo = view.repos[0]
  const byName = Object.fromEntries(repo.branches.map((b) => [b.name, b]))
  assert.equal(byName['feat/dup'].state, 'merged', 'same-subject squash/rebase content counts as merged')
  assert.equal(byName['feat/a'].state, 'merged_elsewhere', 'A merged into D')
  assert.equal(byName['feat/b'].state, 'merged_elsewhere', 'B merged into D')
  assert.equal(byName['feat/c'].state, 'merged_elsewhere', 'C merged into D')
  assert.equal(byName['feat/d'].state, 'independent', 'D is the latest carrier, not merged into anything')
  await rm(dir, { recursive: true, force: true })
})

test('multi-repo discovery keeps repos independent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'branch-overview-multi-'))
  const setup = async (name) => {
    const d = path.join(root, name)
    await mkdir(d, { recursive: true })
    await g(d, ['init', '-b', 'main', '.'])
    for (const [k, v] of [['user.email', 't@l'], ['user.name', 't'], ['commit.gpgsign', 'false']]) {
      await g(d, ['config', k, v])
    }
    return d
  }
  const a = await setup('subA')
  await writeFile(path.join(a, 'a.txt'), 'a')
  const hA = await commit(a, 'feat: a (T-0001)')
  await g(a, ['checkout', '-b', 'feat/x'])
  await writeFile(path.join(a, 'x.txt'), 'x')
  await commit(a, 'feat: x part')
  await g(a, ['checkout', 'main'])
  const b = await setup('subB')
  await writeFile(path.join(b, 'b.txt'), 'b')
  await commit(b, 'feat: b')
  await g(b, ['checkout', '-b', 'feat/y'])
  await writeFile(path.join(b, 'y.txt'), 'y')
  await commit(b, 'feat: y part')
  await g(b, ['checkout', 'main'])
  const view = await buildBranchOverview(root, [{ id: 'T-0001', title: 'a', doneVersion: hA.slice(0, 7), status: 'done' }], makeBranchStore())
  assert.equal(view.repos.length, 2)
  assert.deepEqual(view.repos.map((r) => r.path), ['subA', 'subB'])
  const ra = view.repos[0]
  const rb = view.repos[1]
  assert.equal(ra.branches[0].name, 'feat/x')
  assert.equal(ra.branches[0].state, 'independent')
  assert.equal(rb.branches[0].name, 'feat/y')
  assert.ok(ra.taskLinks.some((l) => l.id === 'T-0001' && l.basis === 'direct'), 'anchor lives in its own repo')
  assert.equal(rb.taskLinks.length, 0, 'no cross-repo task binding')
  const aHashes = new Set(ra.commitWithoutTask.map((x) => x.hash))
  const bHashes = new Set(rb.commitWithoutTask.map((x) => x.hash))
  for (const h of bHashes) assert.ok(!aHashes.has(h), 'commit pools do not mix')
  await rm(root, { recursive: true, force: true })
})

test('remote tracking follows the default branch, not a hardcoded origin/main', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'branch-overview-remote-'))
  const bare = await mkdtemp(path.join(tmpdir(), 'branch-overview-bare-'))
  await g(dir, ['init', '-b', 'master', '.'])
  for (const [k, v] of [['user.email', 't@l'], ['user.name', 't'], ['commit.gpgsign', 'false']]) await g(dir, ['config', k, v])
  await g(bare, ['init', '--bare', '-b', 'master', '.'])
  await commit(dir, 'chore: base')
  await g(dir, ['remote', 'add', 'origin', bare])
  await g(dir, ['push', '-u', 'origin', 'master'])
  await commit(dir, 'chore: ahead')
  const view = await buildBranchOverview(dir, [], makeBranchStore())
  const repo = view.repos[0]
  assert.equal(repo.main.remote, 'origin/master', 'remote ref follows master upstream')
  assert.equal(repo.main.ahead, 1)
  assert.equal(repo.main.behind, 0)
  await rm(dir, { recursive: true, force: true })
  await rm(bare, { recursive: true, force: true })
})

test('multi-remote picks by rules and flags ambiguity', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'branch-overview-mr-'))
  const b1 = await mkdtemp(path.join(tmpdir(), 'branch-overview-mr1-'))
  const b2 = await mkdtemp(path.join(tmpdir(), 'branch-overview-mr2-'))
  await g(dir, ['init', '-b', 'master', '.'])
  for (const [k, v] of [['user.email', 't@l'], ['user.name', 't'], ['commit.gpgsign', 'false']]) await g(dir, ['config', k, v])
  await g(b1, ['init', '--bare', '-b', 'master', '.'])
  await g(b2, ['init', '--bare', '-b', 'master', '.'])
  await g(b2, ['symbolic-ref', 'HEAD', 'refs/heads/other'])
  await commit(dir, 'chore: base')
  await g(dir, ['remote', 'add', 'origin', b1])
  await g(dir, ['remote', 'add', 'mirror', b2])
  await g(dir, ['push', 'origin', 'master'])
  await g(dir, ['push', 'mirror', 'master'])
  await g(dir, ['fetch', 'origin'])
  await g(dir, ['fetch', 'mirror'])
  let view = await buildBranchOverview(dir, [], makeBranchStore())
  assert.equal(view.repos[0].main.remote, 'origin/master', 'R2: remote HEAD pointing at master wins')
  assert.equal(view.repos[0].main.remoteAmbiguous, false, 'mirror HEAD points elsewhere')
  await g(b2, ['symbolic-ref', 'HEAD', 'refs/heads/master'])
  await g(dir, ['fetch', 'mirror'])
  view = await buildBranchOverview(dir, [], makeBranchStore())
  const m = view.repos[0].main
  assert.equal(m.remoteAmbiguous, true, 'two remotes with HEAD at master')
  assert.equal(m.remote, 'origin/master', 'R4: origin preferred')
  assert.deepEqual(m.remoteCandidates.slice().sort(), ['mirror/master', 'origin/master'], 'candidates exposed')
  await rm(dir, { recursive: true, force: true })
  await rm(b1, { recursive: true, force: true })
  await rm(b2, { recursive: true, force: true })
})

test('history rewrite invalidates cached set', async () => {
  const { work, tasks } = await makeRepo()
  const store = makeBranchStore()
  await buildBranchOverview(work, tasks, store)
  await g(work, ['checkout', 'feat/open'])
  const oldTip = (await g(work, ['rev-parse', 'HEAD'])).trim()
  await g(work, ['reset', '--hard', 'HEAD~1'])
  await g(work, ['checkout', 'main'])
  const warm = await buildBranchOverview(work, tasks, store)
  const cold = await buildBranchOverview(work, tasks, makeBranchStore())
  assert.deepEqual(strip(warm), strip(cold), 'rewritten branch recomputed, matches cold build')
  const byName = Object.fromEntries(warm.branches.map((b) => [b.name, b]))
  assert.equal(byName['feat/open'].state, 'independent')
  assert.notEqual(byName['feat/open'].tip, oldTip.slice(0, 7), 'rewritten tip reflected after invalidation')
})