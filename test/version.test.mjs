import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getVersionInfo } from '../lib/service.js'
import { resolveDoneVersion, versionDirs } from '../lib/version.js'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0

const CONFIG = {
  store: { path: '.dsh/todos.json' },
  archive: { path: '.dsh/archive.json' },
  batch: { claimLimit: 3 },
  history: { enabled: true, path: '.dsh/todos.history.jsonl' },
  version: { auto: true, require: true, gitDir: '' },
  ui: { enabled: true, defaultTab: 'auto' },
}

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-version-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function initRepo(dir) {
  execFileSync('git', ['init', '--quiet', dir], { windowsHide: true })
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { windowsHide: true })
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Tester'], { windowsHide: true })
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '--quiet', '-m', 'init'], { windowsHide: true })
  return execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { windowsHide: true, encoding: 'utf8' }).trim()
}

test('explicit version wins over git detection', async () => {
  await withRoot(async (root) => {
    const resolved = await resolveDoneVersion(root, CONFIG, { version: ' 1.0.147 ' })
    assert.deepEqual(resolved, { version: '1.0.147', source: 'manual', dir: '', commit: '' })
  })
})

test('completing a done task stamps the git short hash', { skip: !HAS_GIT }, async () => {
  await withRoot(async (root) => {
    const hash = initRepo(root)
    await act(root, CONFIG, { action: 'create', title: '带版本完成' }, 'Tester')
    await act(root, CONFIG, { action: 'claim', id: 'T-0001' }, 'Tester')
    // done 现在要求交付证据（T-0315）：版本断言不变，显式给证据。
    const done = await act(root, CONFIG, { action: 'done', id: 'T-0001', evidence: '版本戳验证通过' }, 'Tester')
    assert.equal(done.version, hash)
    assert.match(done.message, new RegExp(`版本 ${hash}`))
    const task = done.board.tasks.find((candidate) => candidate.id === 'T-0001')
    assert.equal(task.status, 'done')
    assert.equal(task.doneVersion, hash)
    assert.equal(task.doneVersionSource, 'git')
    assert.match(task.deliveredCommit, /^[0-9a-f]{40}$/)
    assert.equal(task.deliveredCommit.slice(0, 7), hash)
    const branch = execFileSync('git', ['-C', root, 'symbolic-ref', '--short', 'HEAD'], { windowsHide: true, encoding: 'utf8' }).trim()
    assert.equal(task.doneBranch, branch, 'completion snapshots the checked-out branch')
    assert.ok(task.deliveryCapturedAt)
    assert.ok(task.doneAt)
  })
})

test('explicit manual version is captured as a label and never claimed as a git commit', { skip: !HAS_GIT }, async () => {
  await withRoot(async (root) => {
    initRepo(root)
    await act(root, CONFIG, { action: 'create', title: '手工标签完成' }, 'Tester')
    await act(root, CONFIG, { action: 'start', id: 'T-0001' }, 'Tester')
    const done = await act(root, CONFIG, { action: 'done', id: 'T-0001', version: 'v1.2.3', evidence: '已验证' }, 'Tester')
    const task = done.board.tasks.find((candidate) => candidate.id === 'T-0001')
    assert.equal(task.doneVersion, 'v1.2.3')
    assert.equal(task.doneVersionSource, 'manual')
    assert.equal(task.deliveredCommit, null)
    assert.ok(task.doneBranch)
    assert.ok(task.deliveryCapturedAt)
  })
})

test('require=true refuses completion without a resolvable version', async () => {
  await withRoot(async (root) => {
    await act(root, CONFIG, { action: 'create', title: '无仓库' }, 'Tester')
    await act(root, CONFIG, { action: 'claim', id: 'T-0001' }, 'Tester')
    await assert.rejects(act(root, CONFIG, { action: 'done', id: 'T-0001' }, 'Tester'), /git 短 hash/)
    const manual = await act(root, CONFIG, { action: 'done', id: 'T-0001', version: 'manual-1', evidence: '手工版本验证通过' }, 'Tester')
    assert.equal(manual.version, 'manual-1')
  })
})
