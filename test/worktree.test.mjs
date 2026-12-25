import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { taskBranchName, recordTaskWorktree, recordTaskMerged, recordWorktreeCleaned, worktreeStatus } from '../lib/worktrees.js'
import { resolveProjectRootFromCwd } from '../lib/project.js'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const CONFIG = { batch: { claimLimit: 3 }, history: { enabled: true }, version: { auto: false, require: false, gitDir: '' }, context: { maxDecisions: 50, maxOpenLoops: 20 } }

async function withRepo(run) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-worktrees-'))
  const root = path.join(base, 'repo')
  try {
    const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim()
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', root], { windowsHide: true })
    git(root, 'config', 'user.email', 'test@example.com'); git(root, 'config', 'user.name', 'Tester')
    writeFileSync(path.join(root, 'README.md'), 'base\n'); git(root, 'add', 'README.md'); git(root, 'commit', '--quiet', '-m', 'init')
    await run(root, git, (title) => act(root, CONFIG, { action: 'create', title, by: 'Tester' }, 'Tester', { cwd: root }))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

// These helpers are the "Agent" half: actual git operations happen here, not in ptask.
async function agentCreateWorktree(root, git, task, baseBranch = 'main') {
  const branch = taskBranchName(task)
  const worktreePath = path.join(path.dirname(root), `${path.basename(root)}-worktrees`, task.id)
  git(root, 'worktree', 'add', '-b', branch, worktreePath, baseBranch)
  await recordTaskWorktree(root, CONFIG, task.id, { branch, path: worktreePath, base: baseBranch, by: 'Tester' })
  return { branch, path: worktreePath }
}

function agentMergeOrAbort(root, git, branch, into) {
  const result = spawnSync('git', ['-C', root, 'merge', '--no-ff', '--no-edit', '-m', `merge: ${branch}`, branch], { encoding: 'utf8', windowsHide: true })
  if (result.status === 0) return { ok: true, commit: git(root, 'rev-parse', 'HEAD') }
  const conflicts = git(root, 'diff', '--name-only', '--diff-filter=U').split(/\r?\n/).filter(Boolean)
  git(root, 'merge', '--abort')
  return { ok: false, code: 'MERGE_CONFLICT', paths: conflicts }
}

test('Agent-created task worktrees edit independently, then recorded merge into one branch and cleanup', { skip: !HAS_GIT }, async () => {
  await withRepo(async (root, git, make) => {
    const a = (await make('feature alpha')).task, b = (await make('feature beta')).task
    const wa = await agentCreateWorktree(root, git, a), wb = await agentCreateWorktree(root, git, b)
    assert.notEqual(wa.branch, wb.branch)
    assert.equal(resolveProjectRootFromCwd(wa.path), root, 'CLI inside a linked worktree shares the main ledger')
    assert.ok(git(root, 'worktree', 'list', '--porcelain').replaceAll('\\', '/').toLowerCase().includes(wa.path.replaceAll('\\', '/').toLowerCase()))
    writeFileSync(path.join(wa.path, 'a.txt'), 'alpha\n'); git(wa.path, 'add', 'a.txt'); git(wa.path, 'commit', '--quiet', '-m', 'add a')
    writeFileSync(path.join(wb.path, 'b.txt'), 'beta\n'); git(wb.path, 'add', 'b.txt'); git(wb.path, 'commit', '--quiet', '-m', 'add b')
    assert.equal(existsSync(path.join(root, 'a.txt')), false); assert.equal(existsSync(path.join(root, 'b.txt')), false)
    assert.equal(existsSync(path.join(wa.path, 'b.txt')), false); assert.equal(existsSync(path.join(wb.path, 'a.txt')), false)
    const m1 = agentMergeOrAbort(root, git, wa.branch, 'main'); assert.equal(m1.ok, true)
    assert.equal(readFileSync(path.join(root, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'alpha\n'); assert.equal(existsSync(path.join(root, 'b.txt')), false)
    git(root, 'worktree', 'remove', wa.path); git(root, 'branch', '-d', wa.branch)
    const r1 = await recordTaskMerged(root, CONFIG, a.id, { into: 'main', commit: m1.commit, worktreeRemoved: true, branchDeleted: true, by: 'Tester' })
    assert.equal(r1.mergedInto, 'main')
    const m2 = agentMergeOrAbort(root, git, wb.branch, 'main'); assert.equal(m2.ok, true)
    assert.equal(readFileSync(path.join(root, 'b.txt'), 'utf8').replace(/\r\n/g, '\n'), 'beta\n')
    git(root, 'worktree', 'remove', wb.path); git(root, 'branch', '-d', wb.branch)
    const r2 = await recordTaskMerged(root, CONFIG, b.id, { into: 'main', commit: m2.commit, worktreeRemoved: true, branchDeleted: true, by: 'Tester' })
    assert.equal(r2.remainingWorktree, null)
    assert.equal(git(root, 'rev-list', '--parents', '-1', m2.commit).split(' ').length, 3, 'real merge commit')
    const state = await getState(root, CONFIG, { cwd: root })
    for (const id of [a.id, b.id]) { const task = state.board.tasks.find((item) => item.id === id); assert.ok(task.mergedAt); assert.equal(task.mergedInto, 'main'); assert.equal(task.worktreePath, null); assert.equal(task.branch, null) }
    const status = await worktreeStatus(root, CONFIG)
    assert.equal(status.tasks.length, 2)
  })
})

test('conflicting merge is aborted by the Agent, integration stays clean and task worktree remains until resolution', { skip: !HAS_GIT }, async () => {
  await withRepo(async (root, git, make) => {
    const a = (await make('first line change')).task, b = (await make('second line change')).task
    const wa = await agentCreateWorktree(root, git, a), wb = await agentCreateWorktree(root, git, b)
    writeFileSync(path.join(wa.path, 'README.md'), 'from A\n'); git(wa.path, 'add', 'README.md'); git(wa.path, 'commit', '--quiet', '-m', 'A edits readme')
    writeFileSync(path.join(wb.path, 'README.md'), 'from B\n'); git(wb.path, 'add', 'README.md'); git(wb.path, 'commit', '--quiet', '-m', 'B edits readme')
    const ma = agentMergeOrAbort(root, git, wa.branch, 'main'); assert.equal(ma.ok, true)
    git(root, 'worktree', 'remove', wa.path); git(root, 'branch', '-d', wa.branch)
    await recordTaskMerged(root, CONFIG, a.id, { into: 'main', commit: ma.commit, worktreeRemoved: true, branchDeleted: true, by: 'Tester' })
    const before = git(root, 'rev-parse', 'HEAD')
    const mb = agentMergeOrAbort(root, git, wb.branch, 'main')
    assert.equal(mb.ok, false); assert.equal(mb.code, 'MERGE_CONFLICT'); assert.ok(mb.paths.includes('README.md'))
    assert.equal(git(root, 'rev-parse', 'HEAD'), before, 'integration HEAD unchanged after abort')
    assert.equal(readFileSync(path.join(root, 'README.md'), 'utf8').replace(/\r\n/g, '\n'), 'from A\n')
    assert.equal(git(root, 'status', '--porcelain'), '', 'no half-finished merge left behind')
    assert.equal(git(wb.path, 'status', '--porcelain'), '', 'worker checkout unchanged')
    assert.equal(readFileSync(path.join(wb.path, 'README.md'), 'utf8').replace(/\r\n/g, '\n'), 'from B\n')
    await assert.rejects(recordWorktreeCleaned(root, CONFIG, b.id, { by: 'Tester' }), (error) => error.code === 'CONFLICT')
    assert.ok(existsSync(wb.path))
  })
})
