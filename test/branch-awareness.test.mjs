import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { normalizeTask } from '../lib/model.js'
import { currentGitBranch } from '../lib/git.js'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: true, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

async function withRepo(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-branch-'))
  try {
    const git = (...args) => execFileSync('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8' }).trim()
    git('init', '--quiet', '--initial-branch=main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Tester')
    git('commit', '--allow-empty', '--quiet', '-m', 'init')
    await run(root, git)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function taskOf(state, id) {
  return state.board.tasks.find((task) => task.id === id)
}

test('branches are optional metadata: legacy automatic bindings normalize away while real worktrees keep their branch', () => {
  const legacy = normalizeTask({ id: 'T-0001', title: 'old without branch', createdAt: '2025-01-01T00:00:00.000Z' })
  assert.equal(legacy.branch, null)
  assert.equal(legacy.branchSource, 'unbound')
  assert.equal(legacy.doneBranch, null)

  for (const source of ['git', 'legacy', 'unknown']) {
    const old = normalizeTask({ id: 'T-0002', title: 'old pre-bound task', branch: 'main', branchSource: source, createdAt: '2025-01-01T00:00:00.000Z' })
    assert.equal(old.branch, null, `automatic/legacy ${source} binding is not kept`)
    assert.equal(old.branchSource, 'unbound')
  }
  const historical = normalizeTask({ id: 'T-0003', title: 'old done task', branch: 'main', branchSource: 'git', doneBranch: 'main', status: 'done' })
  assert.equal(historical.branch, null, 'pre-binding no longer attaches to the task')
  assert.equal(historical.doneBranch, 'main', 'the factual branch observed at completion stays available as history')

  const hint = normalizeTask({ id: 'T-0004', title: 'hinted task', branch: 'release/next', branchSource: 'explicit' })
  assert.equal(hint.branch, 'release/next')
  assert.equal(hint.branchSource, 'explicit')
  assert.equal(hint.worktreePath, null)

  const worktree = normalizeTask({
    id: 'T-0005', title: 'dispatched worktree', branch: 'ptask/t-0005-demo', branchSource: 'git',
    worktreePath: path.join(os.tmpdir(), 'demo-worktree'), worktreeBase: 'main',
  })
  assert.equal(worktree.branch, 'ptask/t-0005-demo', 'a real isolated worktree still records the branch it uses')
  assert.equal(worktree.branchSource, 'worktree')
})

test('tasks created without a branch are unbound and remain fully usable across branches and detached HEAD', { skip: !HAS_GIT }, async () => {
  await withRepo(async (root, git) => {
    const by = 'Tester'
    const call = (payload) => act(root, CONFIG, { by, person: by, ...payload }, by, { cwd: root })
    assert.equal(currentGitBranch(root), 'main')
    const plain = await call({ action: 'create', title: 'no branch required', priority: 'P1' })
    const hinted = await call({ action: 'create', title: 'optional branch hint', branch: 'release/next', priority: 'P2' })
    const cleared = await call({ action: 'create', title: 'temporary hint', branch: 'scope/only-a-hint', priority: 'P2' })
    const parentHint = await call({ action: 'create', title: 'optional hint on a parent task', branch: 'scope/parent-hint', priority: 'P2' })
    assert.equal(plain.task.branch, null)
    assert.equal(plain.task.branchSource, 'unbound')
    assert.equal(plain.task.doneBranch, null)
    assert.equal(hinted.task.branch, 'release/next')
    assert.equal(hinted.task.branchSource, 'explicit')
    assert.equal(cleared.task.branch, 'scope/only-a-hint')

    git('switch', '--quiet', '-c', 'feature/test')
    assert.equal(currentGitBranch(root), 'feature/test')

    // Ordinary edits, optional hint updates/clearing and children are not
    // restricted to whichever branch was checked out at creation time.
    const updated = await call({ action: 'update', id: plain.task.id, title: 'edited on another branch', priority: 'P0' })
    assert.equal(updated.task.title, 'edited on another branch')
    assert.equal(updated.task.branch, null)
    const noted = await call({ action: 'update', id: hinted.task.id, notes: 'still independent from release/next' })
    assert.equal(noted.task.branch, 'release/next')
    const unbound = await call({ action: 'update', id: cleared.task.id, branch: '' })
    assert.equal(unbound.task.branch, null)
    assert.equal(unbound.task.branchSource, 'unbound')
    const child = await call({ action: 'create', title: 'child under hinted parent', parentId: parentHint.task.id })
    assert.equal(child.task.parentId, parentHint.task.id)

    // Batch selection/claim is global; optional branch hints do not filter it.
    const batch = await call({ action: 'claim_batch', by, person: by, limit: 3 })
    assert.deepEqual(new Set(batch.claimed), new Set([plain.task.id, hinted.task.id, cleared.task.id]))
    assert.equal(taskOf(await getState(root, CONFIG, { cwd: root }), hinted.task.id).status, 'doing')

    await call({ action: 'context_progress', id: plain.task.id, text: 'progress written on feature/test' })
    await call({ action: 'context_decision', id: plain.task.id, text: 'branch is metadata only' })
    await call({ action: 'context_loop', id: plain.task.id, text: 'follow up after merge' })
    await call({ action: 'block', id: hinted.task.id, reason: 'verification pause' })
    const blocked = await call({ action: 'unblock', id: hinted.task.id })
    assert.equal(blocked.ok, true)
    assert.equal(taskOf(await getState(root, CONFIG, { cwd: root }), hinted.task.id).status, 'doing')

    const firstDone = await call({ action: 'done', id: plain.task.id, evidence: 'cross-branch work verified' })
    assert.equal(firstDone.ok, true)
    const afterFirst = await getState(root, CONFIG, { cwd: root })
    assert.equal(taskOf(afterFirst, plain.task.id).status, 'done')
    assert.equal(taskOf(afterFirst, plain.task.id).branch, null)
    assert.equal(taskOf(afterFirst, plain.task.id).doneBranch, 'feature/test', 'completion records the branch actually observed')

    // Detached HEAD is not a barrier either: edits, progress, release/claim,
    // unblock and completion all keep working; no code inspects branch ownership.
    git('checkout', '--quiet', '--detach')
    assert.equal(currentGitBranch(root), null)
    assert.equal((await call({ action: 'update', id: hinted.task.id, priority: 'P0' })).task.priority, 'P0')
    await call({ action: 'context_progress', id: hinted.task.id, text: 'detached progress accepted' })
    const released = await call({ action: 'release', id: cleared.task.id })
    assert.equal(released.ok, true)
    assert.equal(taskOf(await getState(root, CONFIG, { cwd: root }), cleared.task.id).status, 'open')
    const reclaimed = await call({ action: 'claim_batch', by, person: by, limit: 3 })
    assert.ok(reclaimed.claimed.includes(cleared.task.id), 'detached HEAD does not exclude an unbound task from batch claiming')
    await call({ action: 'done', id: cleared.task.id, evidence: 'completed from detached HEAD' })
    const secondDone = await call({ action: 'done', id: hinted.task.id, evidence: 'optional hint did not gate completion' })
    assert.equal(secondDone.ok, true)

    const final = await getState(root, CONFIG, { cwd: root })
    const first = taskOf(final, plain.task.id)
    const second = taskOf(final, hinted.task.id)
    const third = taskOf(final, cleared.task.id)
    assert.equal(first.context.progress, 'progress written on feature/test')
    assert.equal(first.context.decisions.at(-1).text, 'branch is metadata only')
    assert.equal(second.context.progress, 'detached progress accepted')
    assert.equal(second.status, 'done')
    assert.equal(second.branch, 'release/next', 'the optional hint is preserved as metadata')
    assert.equal(second.doneBranch, null, 'detached completion is recorded honestly, never backfilled from the hint')
    assert.equal(third.status, 'done')
    assert.equal(third.doneBranch, null)

    // The old guard is removed rather than bypassed with --force.
    const serviceSource = await readFile(new URL('../lib/service.js', import.meta.url), 'utf8')
    assert.doesNotMatch(serviceSource, /BRANCH_MISMATCH|assertBoundTaskBranch|assertTaskBranch|BRANCH_GUARDED/)
    const modelSource = await readFile(new URL('../lib/model.js', import.meta.url), 'utf8')
    assert.doesNotMatch(modelSource, /task\.branch\s*&&\s*task\.branch\s*!==\s*branch/)
  })
})

test('doneBranch observes the target repository, not an unrelated caller checkout', { skip: !HAS_GIT }, async () => {
  const caller = await mkdtemp(path.join(os.tmpdir(), 'ptask-caller-'))
  try {
    const gitCaller = (...args) => execFileSync('git', ['-C', caller, ...args], { windowsHide: true, encoding: 'utf8' }).trim()
    gitCaller('init', '--quiet', '--initial-branch=caller-main')
    gitCaller('config', 'user.email', 'test@example.com')
    gitCaller('config', 'user.name', 'Tester')
    gitCaller('commit', '--allow-empty', '--quiet', '-m', 'caller init')
    await withRepo(async (root, git) => {
      git('switch', '--quiet', '-c', 'target-feature')
      const created = await act(root, CONFIG, { action: 'create', title: 'independent task', by: 'Tester' }, 'Tester', { cwd: caller })
      assert.equal(created.task.branch, null, 'caller or target checkout never auto-binds a new task')
      assert.equal(created.task.branchSource, 'unbound')
      await act(root, CONFIG, { action: 'start', id: created.task.id, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
      const finished = await act(root, CONFIG, { action: 'done', id: created.task.id, by: 'Tester', person: 'Tester', evidence: 'verified from unrelated caller' }, 'Tester', { cwd: caller })
      const task = finished.board.tasks.find((candidate) => candidate.id === created.task.id)
      assert.equal(task.doneBranch, 'target-feature')
      assert.equal(task.branch, null)
      git('switch', '--quiet', 'main')
      const updated = await act(root, CONFIG, { action: 'update', id: task.id, priority: 'P0', by: 'Tester' }, 'Tester', { cwd: caller })
      assert.equal(updated.task.priority, 'P0')
    })
  } finally {
    await rm(caller, { recursive: true, force: true })
  }
})
