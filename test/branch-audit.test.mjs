/**
 * T-0321: read-only branch-overdue audit.
 *
 * Real repos drift silently: 14 worktrees, 19 local branches, unmerged
 * feature branches 70+ commits behind, dirty checkouts, leftover stashes —
 * and status/doctor/closeout said nothing. This suite proves the audit
 * classifies merged / patch-equivalent / unique branches, grades severity by
 * behind+age thresholds (and local-only/dirty escalation), surfaces warnings
 * through worktree status / status / closeout (cache-first), and — critically
 * — never mutates the repository.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { auditBranches, branchAuditCachePath, readBranchAuditCache } from '../lib/branch-audit.js'
import { normalizeConfig } from '../lib/config.js'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const TWELVE_DAYS_MS = 12 * 86_400_000

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function gitWithEnv(dir, env, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }).trim()
}

/** Snapshot every observable repo fact the audit must not touch. */
function repoFingerprint(dir) {
  const refs = git(dir, 'for-each-ref', '--format=%(refname)%09%(objectname)')
  const worktrees = git(dir, 'worktree', 'list')
  const statuses = [dir, ...git(dir, 'worktree', 'list', '--porcelain').split(/\r?\n/).filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))]
    .map((entry) => `${entry}\n${git(entry, '--no-optional-locks', 'status', '--porcelain')}`)
    .join('\n---\n')
  const stashes = git(dir, 'stash', 'list')
  return { refs, worktrees, statuses, stashes }
}

async function withWorld(runTest) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-audit-'))
  const root = path.join(base, 'repo')
  await mkdir(root, { recursive: true })
  try {
    await runTest(base, root)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

async function fixture(base, root) {
  git(root, 'init', '--quiet', '--initial-branch=main')
  git(root, 'config', 'user.email', 'audit@example.com')
  git(root, 'config', 'user.name', 'Audit Test')
  await writeFile(path.join(root, 'base.txt'), 'base\n')
  git(root, 'add', 'base.txt')
  git(root, 'commit', '--quiet', '-m', 'base')

  // A bare remote so one branch can have a real upstream (localOnly=false).
  const remote = path.join(base, 'origin.git')
  await mkdir(remote)
  git(root, 'init', '--bare', '--quiet', remote)
  git(root, 'remote', 'add', 'origin', remote)

  // 1. feat/merged — fully merged into main.
  git(root, 'checkout', '--quiet', '-b', 'feat/merged')
  await writeFile(path.join(root, 'merged.txt'), 'merged\n')
  git(root, 'add', 'merged.txt')
  git(root, 'commit', '--quiet', '-m', 'merged work')
  git(root, 'checkout', '--quiet', 'main')
  git(root, 'merge', '--quiet', '--no-ff', '-m', 'merge feat/merged', 'feat/merged')

  // 2. feat/cherry — unique commit cherry-picked onto main (patch-equivalent).
  git(root, 'checkout', '--quiet', '-b', 'feat/cherry')
  await writeFile(path.join(root, 'cherry.txt'), 'cherry\n')
  git(root, 'add', 'cherry.txt')
  git(root, 'commit', '--quiet', '-m', 'cherry work')
  const cherryCommit = git(root, 'rev-parse', 'HEAD')
  git(root, 'checkout', '--quiet', 'main')
  git(root, 'cherry-pick', '--quiet', cherryCommit)

  // 3. feat/old — pushed (has upstream) but its tip is 12 days old.
  git(root, 'checkout', '--quiet', '-b', 'feat/old', 'main')
  await writeFile(path.join(root, 'old.txt'), 'old\n')
  git(root, 'add', 'old.txt')
  const oldDate = new Date(Date.now() - TWELVE_DAYS_MS).toISOString()
  gitWithEnv(root, { GIT_COMMITTER_DATE: oldDate, GIT_AUTHOR_DATE: oldDate }, 'commit', '--quiet', '-m', 'old work')
  git(root, 'push', '--quiet', '-u', 'origin', 'feat/old')

  // 4. feat/dirty — unique commit + uncommitted changes in its worktree.
  const dirtyPath = path.join(base, 'wt-dirty')
  git(root, 'worktree', 'add', '--quiet', dirtyPath, '-b', 'feat/dirty', 'main')
  await writeFile(path.join(dirtyPath, 'dirty.txt'), 'dirty committed\n')
  git(dirtyPath, 'add', 'dirty.txt')
  git(dirtyPath, 'commit', '--quiet', '-m', 'dirty work')
  await writeFile(path.join(dirtyPath, 'uncommitted.txt'), 'uncommitted\n')
  await writeFile(path.join(dirtyPath, 'base.txt'), 'dirty tracked edit\n')
  // Keep a stash entry around (apply preserves the dirty worktree state).
  gitWithEnv(dirtyPath, {}, 'stash', 'push', '--quiet', '--include-untracked', '-m', 'audit stash')
  git(dirtyPath, 'stash', 'apply', '--quiet')
  return { dirtyPath }
}

test('classifies merged / patch-equivalent / unique branches and grades severity', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    const { dirtyPath } = await fixture(base, root)
    const before = repoFingerprint(root)

    const audit = await auditBranches(root, normalizeConfig({}))

    assert.equal(audit.ok, true, JSON.stringify(audit.error || ''))
    assert.equal(audit.defaultBranch, 'main')
    const byName = Object.fromEntries(audit.branches.map((entry) => [entry.branch, entry]))

    // Merged: clean, no severity.
    assert.equal(byName['feat/merged'].state, 'merged')
    assert.equal(byName['feat/merged'].severity, 'none')

    // Patch-equivalent: content already on main via cherry-pick.
    assert.equal(byName['feat/cherry'].state, 'patch-equivalent')
    assert.equal(byName['feat/cherry'].patchEquivalent, true)
    assert.equal(byName['feat/cherry'].severity, 'none')

    // Old + pushed (upstream exists → not local-only) → red via age.
    const old = byName['feat/old']
    assert.equal(old.state, 'unique')
    assert.equal(old.localOnly, false, 'pushed branch has an upstream')
    assert.equal(old.severity, 'red', '12-day-old tip is red at the default 10-day threshold')
    assert.ok(old.reasons.some((reason) => /天/.test(reason)), 'age is named in the reasons')

    // Dirty worktree branch → red via dirty escalation; worktree path reported.
    const dirty = byName['feat/dirty']
    assert.equal(dirty.state, 'unique')
    assert.equal(dirty.severity, 'red')
    assert.ok(dirty.dirty && dirty.dirty.total >= 2, 'uncommitted tracked + untracked counted')
    // git reports worktree paths with forward slashes; compare resolved forms.
    assert.equal(path.resolve(dirty.worktree), path.resolve(dirtyPath))
    assert.ok(dirty.reasons.some((reason) => /未提交改动/.test(reason)))

    // Summary counts.
    assert.ok(audit.summary.merged >= 1)
    assert.ok(audit.summary.patchEquivalent >= 1)
    assert.ok(audit.summary.bySeverity.red >= 2, 'old + dirty are red')
    assert.ok(audit.summary.stashes >= 1, 'stash counted')
    assert.ok(audit.warnings.every((warning) => warning.severity !== 'none'))

    // Read-only: every observable repo fact is untouched.
    const after = repoFingerprint(root)
    assert.deepEqual(after, before, 'the audit must not mutate refs, worktrees, checkouts or stashes')
  })
})

test('thresholds are configurable: raising redDays demotes the old branch', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    await fixture(base, root)
    const relaxed = await auditBranches(root, normalizeConfig({ branchAudit: { redDays: 100, redBehind: 1000, orangeDays: 100, orangeBehind: 1000 } }))
    const old = relaxed.branches.find((entry) => entry.branch === 'feat/old')
    assert.equal(old.severity, 'yellow', '12-day age still trips the 2-day yellow threshold')
    const strict = await auditBranches(root, normalizeConfig({ branchAudit: { yellowBehind: 0, yellowDays: 0, orangeDays: 0, orangeBehind: 0, redDays: 0, redBehind: 0 } }))
    const uniqueBranches = strict.branches.filter((entry) => entry.state === 'unique')
    assert.ok(uniqueBranches.length >= 2)
    assert.ok(uniqueBranches.every((entry) => entry.severity === 'red'), 'zero thresholds make every unique branch red')
  })
})

test('non-git directory degrades quietly', async () => {
  const plain = await mkdtemp(path.join(os.tmpdir(), 'ptask-audit-plain-'))
  try {
    const audit = await auditBranches(plain, normalizeConfig({}))
    assert.equal(audit.ok, false)
    assert.match(audit.error, /git/)
    assert.deepEqual(audit.warnings, [])
  } finally {
    await rm(plain, { recursive: true, force: true })
  }
})

test('worktree audit caches; status/closeout/doctor surface branchWarnings from the cache', { skip: !HAS_GIT && 'git is not installed' }, async () => {
  await withWorld(async (base, root) => {
    await fixture(base, root)
    const env = testEnv()
    const cli = (args) => spawnSync(process.execPath, [BIN, '--root', root, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env })
    assert.equal(cli(['init']).status, 0)

    // The explicit refresh point runs the audit and writes the cache.
    const auditRun = cli(['worktree', 'audit', '--json'])
    assert.equal(auditRun.status, 0, auditRun.stderr)
    const auditDoc = JSON.parse(auditRun.stdout)
    assert.equal(auditDoc.ok, true)
    assert.equal(auditDoc.cached, false)
    assert.ok(auditDoc.summary.bySeverity.red >= 1)
    const cacheFile = branchAuditCachePath(root)
    const cachedDoc = JSON.parse(await readFile(cacheFile, 'utf8'))
    assert.equal(cachedDoc.ok, true)

    // A fresh cache is reused, not recomputed.
    const auditCached = JSON.parse(cli(['worktree', 'audit', '--json']).stdout)
    assert.equal(auditCached.cached, true)

    // status and closeout carry the warnings without running git inline.
    const status = JSON.parse(cli(['status', '--json']).stdout)
    assert.ok(Array.isArray(status.branchWarnings), 'status JSON has branchWarnings')
    assert.ok(status.branchWarnings.length >= 1)
    assert.equal(status.branchAudit.generatedAt, auditDoc.generatedAt)
    const closeout = JSON.parse(cli(['closeout', '--json']).stdout)
    assert.ok('branchWarnings' in closeout, 'closeout JSON has branchWarnings')
    assert.ok(Array.isArray(closeout.branchWarnings))

    // doctor reports the branches check (cache fresh → used as-is).
    const doctor = JSON.parse(cli(['doctor', '--json']).stdout)
    const branchesCheck = doctor.checks.find((check) => check.name === 'branches')
    assert.ok(branchesCheck, 'doctor has a branches check')
    assert.match(branchesCheck.detail, /分支|未合并|已合并/)

    // Text surfaces mention the warnings.
    const statusText = cli(['status'])
    assert.match(statusText.stdout, /分支逾期警告/)
    const worktreeStatus = cli(['worktree', 'status'])
    assert.match(worktreeStatus.stdout, /分支审计/)

    // The cache reader agrees with the CLI view.
    const read = await readBranchAuditCache(root, normalizeConfig({}))
    assert.equal(read.fresh, true)
    assert.ok(read.data.summary.bySeverity.red >= 1)
  })
})
