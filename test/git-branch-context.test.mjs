import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gitBranchContext } from '../lib/git.js'
import { act } from '../lib/service.js'
import { buildProgressView } from '../lib/progress-data.js'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

function gitAt(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { windowsHide: true, encoding: 'ascii', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function initRepo(dir, branch) {
  gitAt(dir, 'init', '--quiet', '--initial-branch=main')
  gitAt(dir, 'config', 'user.email', 'test@example.com')
  gitAt(dir, 'config', 'user.name', 'Tester')
  gitAt(dir, 'commit', '--allow-empty', '--quiet', '-m', 'init')
  if (branch && branch !== 'main') gitAt(dir, 'checkout', '--quiet', '-b', branch)
}

test('workspace branch context groups nested repositories and linked worktrees without leaking host paths', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'ptask-workspace-branches-'))
  try {
    const apiRepo = path.join(workspace, 'api')
    const workerRepo = path.join(workspace, 'worker')
    await mkdir(apiRepo, { recursive: true })
    await mkdir(workerRepo, { recursive: true })
    initRepo(apiRepo, 'feature/api-permissions')
    initRepo(workerRepo, 'feature/workspace-branch-display')
    // A linked worktree lives as a sibling folder inside the same workspace;
    // its .git is a file pointing into worker/.git/worktrees/....
    gitAt(workerRepo, 'worktree', 'add', '--quiet', '-b', 'feature/worker-side', path.join(workspace, 'worker-side'), 'main')

    const context = gitBranchContext(workspace)
    assert.equal(context.branch, null, 'a workspace itself has no single checked-out branch')
    assert.deepEqual(context.repositories, [
      { name: 'api', branch: 'feature/api-permissions', worktreeCount: 0 },
      { name: 'worker', branch: 'feature/workspace-branch-display', worktreeCount: 1 },
    ])
    assert.equal(JSON.stringify(context).includes(workspace), false, 'API context exposes folder names and branches, never absolute paths')

    // Existing single-repository behavior is unchanged for roots, nested
    // directories, and linked worktrees viewed directly.
    assert.deepEqual(gitBranchContext(apiRepo), { branch: 'feature/api-permissions', repositories: [] })
    const nested = path.join(workerRepo, 'src', 'module')
    await mkdir(nested, { recursive: true })
    assert.deepEqual(gitBranchContext(nested), { branch: 'feature/workspace-branch-display', repositories: [] })
    assert.deepEqual(gitBranchContext(path.join(workspace, 'worker-side')), { branch: 'feature/worker-side', repositories: [] })

    // An empty/plain directory is not mistaken for a multi-repo workspace.
    const plain = await mkdtemp(path.join(os.tmpdir(), 'ptask-plain-folder-'))
    try {
      await mkdir(path.join(plain, 'ordinary-folder'), { recursive: true })
      assert.deepEqual(gitBranchContext(plain), { branch: null, repositories: [] })
    } finally {
      await rm(plain, { recursive: true, force: true })
    }

    // The live progress projection carries the same structured context.
    await act(workspace, CONFIG, { action: 'create', title: '多仓工作区进度', priority: 'P1', by: 'Tester' }, 'Tester', { cwd: workspace })
    const view = await buildProgressView(workspace, CONFIG, { projectId: 'prj_workspace' })
    assert.equal(view.branch, null)
    assert.deepEqual(view.repositories, context.repositories)
    assert.equal(JSON.stringify(view).includes(workspace), false, 'progress projection never exposes the host workspace path')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
