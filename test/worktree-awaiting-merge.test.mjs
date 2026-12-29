/**
 * T-0316: a registered worktree branch is a merge obligation at done time.
 *
 * Before: 166 real tasks had empty worktree fields while the repo actually
 * used 14 worktrees, and 39 tasks with a doneBranch had mergedInto empty —
 * `done` never checked whether the registered branch was merged, so branches
 * silently drifted away from the ledger.
 *
 * Now: `done` on a task with a recorded worktree branch that is not merged is
 * refused (INVALID) unless the agent either records the real merge
 * (`worktree mark-merged` with the commit it made with git) or explicitly
 * registers the wait (`--awaiting-merge-owner` + `--merge-due`). ptask still
 * never runs git or infers merge state — it reads and records facts only.
 * Tasks without a registered branch are untouched (no regression).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { evaluateCloseout } from '../lib/closeout.js'
import { recordTaskMerged, recordTaskWorktree, worktreeStatus } from '../lib/worktrees.js'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
// Isolate the version gate so these tests exercise only the merge gate.
const CONFIG = normalizeConfig({ version: { auto: false, require: false } })

function gitIn(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** A temp world: <base>/repo is the project; worktrees live beside it. */
async function withWorld(runTest) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-wt-'))
  const root = path.join(base, 'repo')
  await mkdir(root, { recursive: true })
  try {
    await runTest(base, root)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

async function initRepo(root) {
  gitIn(root, 'init', '--quiet', '--initial-branch=main')
  gitIn(root, 'config', 'user.email', 'wt@example.com')
  gitIn(root, 'config', 'user.name', 'Tester')
  await writeFile(path.join(root, 'base.txt'), 'base\n')
  gitIn(root, 'add', 'base.txt')
  gitIn(root, 'commit', '--quiet', '-m', 'base')
}

async function createStarted(root, title, extra = {}) {
  const created = await act(root, CONFIG, { action: 'create', title, by: 'Tester', person: 'Tester', ...extra }, 'Tester')
  await act(root, CONFIG, { action: 'start', id: created.task.id, by: 'Tester', person: 'Tester' }, 'Tester')
  return created.task.id
}

async function taskStatus(root, id) {
  const state = await getState(root, CONFIG)
  return state.board.tasks.find((entry) => entry.id === id)
}

test('done on a registered unmerged branch is refused until merge is recorded or the wait is registered', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    await initRepo(root)
    const id = await createStarted(root, '工作树交付任务')
    const branch = 'ptask/t-0001-worktree-delivery'
    const wtPath = path.join(base, 'wt-task1')
    gitIn(root, 'worktree', 'add', '--quiet', wtPath, '-b', branch, 'main')
    await recordTaskWorktree(root, CONFIG, id, { branch, path: wtPath, base: 'main', by: 'Tester' })

    // Neither merged nor registered-as-waiting → refused, with both ways out named.
    await assert.rejects(
      act(root, CONFIG, { action: 'done', id, evidence: '交付验证', version: 'v1', by: 'Tester', person: 'Tester' }, 'Tester'),
      (error) => error.code === 'INVALID' && /尚未合并/.test(error.message) && /mark-merged/.test(error.message) && /--awaiting-merge-owner/.test(error.message),
    )
    // The refusal is atomic: task still doing, nothing half-written.
    assert.equal((await taskStatus(root, id)).status, 'doing')

    // Explicit wait registration completes the task and warns.
    const done = await act(
      root, CONFIG,
      { action: 'done', id, evidence: '交付验证', version: 'v1', awaitingMergeOwner: 'Tester', mergeDue: '2026-12-31', by: 'Tester', person: 'Tester' },
      'Tester',
    )
    assert.equal(done.ok, true)
    assert.match(done.mergeWarning, /尚未合并/)
    assert.match(done.mergeWarning, /2026-12-31/)
    const task = await taskStatus(root, id)
    assert.equal(task.status, 'done')
    assert.equal(task.awaitingMerge.owner, 'Tester')
    assert.equal(task.awaitingMerge.due, '2026-12-31')
    assert.ok(task.awaitingMerge.since, 'registration stamps when the wait began')

    // The wait is visible in the read-only worktree status.
    const status = await worktreeStatus(root, CONFIG)
    const entry = status.tasks.find((item) => item.id === id)
    assert.ok(entry && entry.awaitingMerge, 'worktree status surfaces awaitingMerge')

    // R4: closeout surfaces the same obligation from real board data (advisory,
    // never gates — the task is done; only the branch merge is pending).
    const closeout = evaluateCloseout((await getState(root, CONFIG)).board)
    const pending = closeout.awaitingMerge.find((item) => item.id === id)
    assert.ok(pending, 'closeout lists the awaiting-merge task')
    assert.equal(pending.owner, 'Tester')
    assert.equal(pending.due, '2026-12-31')
    assert.match(closeout.verdict, /awaiting-merge/)

    // Recording the real merge afterwards discharges the obligation.
    await writeFile(path.join(wtPath, 'change.txt'), 'delivered\n')
    gitIn(wtPath, 'add', 'change.txt')
    gitIn(wtPath, 'commit', '--quiet', '-m', 'deliver work on task branch')
    gitIn(root, 'merge', '--quiet', '--no-ff', '-m', 'merge ptask task branch', branch)
    const mergeCommit = gitIn(root, 'rev-parse', 'HEAD')
    await recordTaskMerged(root, CONFIG, id, { into: 'main', commit: mergeCommit, by: 'Tester' })
    const after = await taskStatus(root, id)
    assert.ok(after.mergedAt, 'merge recorded')
    assert.equal(after.awaitingMerge, null, 'mark-merged clears the wait registration')
  })
})

test('merged-before-done completes without any warning; bad due dates are rejected', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    await initRepo(root)
    const id = await createStarted(root, '先合并再完成的任务')
    const branch = 'ptask/t-0001-merged-first'
    const wtPath = path.join(base, 'wt-task2')
    gitIn(root, 'worktree', 'add', '--quiet', wtPath, '-b', branch, 'main')
    await recordTaskWorktree(root, CONFIG, id, { branch, path: wtPath, base: 'main', by: 'Tester' })
    await writeFile(path.join(wtPath, 'change.txt'), 'delivered\n')
    gitIn(wtPath, 'add', 'change.txt')
    gitIn(wtPath, 'commit', '--quiet', '-m', 'deliver before done')
    gitIn(root, 'merge', '--quiet', '--no-ff', '-m', 'merge before done', branch)
    await recordTaskMerged(root, CONFIG, id, { into: 'main', commit: gitIn(root, 'rev-parse', 'HEAD'), by: 'Tester' })

    const done = await act(root, CONFIG, { action: 'done', id, evidence: '合并后完成', version: 'v1', by: 'Tester', person: 'Tester' }, 'Tester')
    assert.equal(done.ok, true)
    assert.equal(done.mergeWarning, null, 'a merged branch never warns')

    // A malformed due date cannot sneak past the gate.
    const other = await createStarted(root, '日期校验任务')
    const wt2 = path.join(base, 'wt-task3')
    gitIn(root, 'worktree', 'add', '--quiet', wt2, '-b', 'ptask/t-0002-date-check', 'main')
    await recordTaskWorktree(root, CONFIG, other, { branch: 'ptask/t-0002-date-check', path: wt2, base: 'main', by: 'Tester' })
    await assert.rejects(
      act(root, CONFIG, { action: 'done', id: other, evidence: 'x', version: 'v1', awaitingMergeOwner: 'Tester', mergeDue: '31-12-2026', by: 'Tester', person: 'Tester' }, 'Tester'),
      (error) => error.code === 'INVALID' && /YYYY-MM-DD/.test(error.message),
    )
    // Owner without due (or vice versa) is still a refusal, not a silent default.
    await assert.rejects(
      act(root, CONFIG, { action: 'done', id: other, evidence: 'x', version: 'v1', awaitingMergeOwner: 'Tester', by: 'Tester', person: 'Tester' }, 'Tester'),
      (error) => error.code === 'INVALID' && /尚未合并/.test(error.message),
    )
  })
})

test('tasks without a registered worktree branch are unaffected (no regression)', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    await initRepo(root)
    // A descriptive branch hint is not a worktree registration.
    const id = await createStarted(root, '仅分支提示的任务', { branch: 'some/descriptive-branch' })
    const done = await act(root, CONFIG, { action: 'done', id, evidence: '验证通过', version: 'v1', by: 'Tester', person: 'Tester' }, 'Tester')
    assert.equal(done.ok, true)
    assert.equal(done.mergeWarning, null)
    assert.equal((await taskStatus(root, id)).awaitingMerge, null)

    // Plain tasks with no branch fact at all keep working.
    const plain = await createStarted(root, '完全无分支任务')
    const plainDone = await act(root, CONFIG, { action: 'done', id: plain, evidence: '验证通过', version: 'v1', by: 'Tester', person: 'Tester' }, 'Tester')
    assert.equal(plainDone.ok, true)
  })
})

test('an active SuperAgent dispatch owns the merge; a finished one does not exempt', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    await initRepo(root)
    const stateFile = path.join(base, 'superagent-state.json')
    const previous = process.env.PTASK_SUPERAGENT_STATE
    process.env.PTASK_SUPERAGENT_STATE = stateFile
    try {
      const stateWith = (taskId, branch, status, id) => JSON.stringify({
        version: 1,
        nextId: 2,
        dispatches: [{
          id, root, projectName: 'test', taskId, taskTitle: 'dispatch task', taskBrief: '',
          milestoneCode: null, milestoneName: null,
          branch, baseBranch: 'main', worktreePath: path.join(base, 'wt-x'),
          status, worktreeRegistered: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          attempts: 0, ownerSession: 'x', report: null, mergeCommit: null, error: null,
        }],
      })
      // Task A: a running dispatch owns the merge → done proceeds and names it.
      const a = await createStarted(root, '派工持有的任务')
      const branchA = 'ptask/t-0001-dispatch-owned'
      const wtA = path.join(base, 'wt-a')
      gitIn(root, 'worktree', 'add', '--quiet', wtA, '-b', branchA, 'main')
      await recordTaskWorktree(root, CONFIG, a, { branch: branchA, path: wtA, base: 'main', by: 'Tester' })
      await writeFile(stateFile, stateWith(a, branchA, 'running', 'SA-0001'))
      const doneA = await act(root, CONFIG, { action: 'done', id: a, evidence: '交付验证', version: 'v1', by: 'Tester', person: 'Tester' }, 'Tester')
      assert.equal(doneA.ok, true, 'an active dispatch exempts the awaiting-merge gate')
      assert.match(doneA.mergeWarning, /SA-0001/)
      assert.match(doneA.mergeWarning, /SuperAgent/)

      // Task B: the dispatch is already merged → no exemption, the gate applies.
      const b = await createStarted(root, '派工已结束的任务')
      const branchB = 'ptask/t-0002-merged-dispatch'
      const wtB = path.join(base, 'wt-b')
      gitIn(root, 'worktree', 'add', '--quiet', wtB, '-b', branchB, 'main')
      await recordTaskWorktree(root, CONFIG, b, { branch: branchB, path: wtB, base: 'main', by: 'Tester' })
      await writeFile(stateFile, stateWith(b, branchB, 'merged', 'SA-0002'))
      await assert.rejects(
        act(root, CONFIG, { action: 'done', id: b, evidence: '交付验证', version: 'v1', by: 'Tester', person: 'Tester' }, 'Tester'),
        (error) => error.code === 'INVALID' && /尚未合并/.test(error.message),
      )
    } finally {
      if (previous === undefined) delete process.env.PTASK_SUPERAGENT_STATE
      else process.env.PTASK_SUPERAGENT_STATE = previous
    }
  })
})

test('CLI contract: done flags register the wait, text warns, status and show expose it', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    const cli = (args) =>
      spawnSync(process.execPath, [BIN, '--root', root, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env: testEnv() })
    gitIn(root, 'init', '--quiet', '--initial-branch=main')
    gitIn(root, 'config', 'user.email', 'cli-wt@example.com')
    gitIn(root, 'config', 'user.name', 'Tester')
    await writeFile(path.join(root, 'base.txt'), 'base\n')
    gitIn(root, 'add', 'base.txt')
    gitIn(root, 'commit', '--quiet', '-m', 'base')
    assert.equal(cli(['init']).status, 0)
    const id = JSON.parse(cli(['create', '--title', 'CLI 等待合并任务', '--json']).stdout).task.id
    assert.equal(cli(['start', id]).status, 0)
    const branch = `ptask/${id.toLowerCase()}-cli-wait`
    const wtPath = path.join(base, 'wt-cli')
    gitIn(root, 'worktree', 'add', '--quiet', wtPath, '-b', branch, 'main')
    const recorded = cli(['worktree', 'record', id, '--branch', branch, '--path', wtPath, '--base', 'main', '--json'])
    assert.equal(recorded.status, 0, recorded.stderr)

    // Refusal without either way out.
    const refused = cli(['done', id, '--evidence', '交付验证', '--version', 'v1', '--json'])
    assert.equal(refused.status, 5)
    assert.match(JSON.parse(refused.stderr).message, /尚未合并/)

    // Explicit wait registration succeeds; text output warns; JSON carries the fact.
    const done = cli(['done', id, '--evidence', '交付验证', '--version', 'v1', '--awaiting-merge-owner', 'Tester', '--merge-due', '2026-12-31'])
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /⚠/)
    assert.match(done.stdout, /尚未合并/)
    const shown = JSON.parse(cli(['show', id, '--json']).stdout)
    assert.ok(shown.task.awaitingMerge, 'show exposes awaitingMerge')
    assert.equal(shown.task.awaitingMerge.due, '2026-12-31')
    const status = cli(['worktree', 'status'])
    assert.equal(status.status, 0)
    assert.match(status.stdout, /等待合并/)

    // R4: status and closeout surface the awaiting-merge obligation (advisory).
    const statusJson = JSON.parse(cli(['status', '--json']).stdout)
    assert.ok(statusJson.awaitingMerge, 'status JSON surfaces awaitingMerge')
    assert.equal(statusJson.awaitingMerge.count, 1)
    assert.match(cli(['status']).stdout, /分支未合并/)
    const closeoutJson = JSON.parse(cli(['closeout', '--json']).stdout)
    assert.ok(Array.isArray(closeoutJson.awaitingMerge) && closeoutJson.awaitingMerge.length === 1, 'closeout JSON lists the awaiting-merge task')
    assert.equal(closeoutJson.awaitingMerge[0].id, id)
    assert.equal(closeoutJson.awaitingMerge[0].owner, 'Tester')
    assert.match(closeoutJson.verdict, /awaiting-merge/)
    assert.match(cli(['closeout']).stdout, /已完成但分支未合并/)
  })
})
