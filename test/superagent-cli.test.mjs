import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { act } from '../lib/service.js'
import { saveTaskModeSettings } from '../lib/leader-policy.js'
import { recordTaskMerged } from '../lib/worktrees.js'
import { testEnv } from '../test-support/home.mjs'

// CLI-layer coverage for the SuperAgent flow. test/superagent.test.mjs drives the
// lib functions directly; this suite drives the REAL `ptask` CLI (bin/ptask.mjs)
// so argument parsing, --json output, exit codes and error gating are covered too.
const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const CONFIG = { batch: { claimLimit: 3 }, history: { enabled: true }, version: { auto: false, require: false, gitDir: '' }, context: { maxDecisions: 50, maxOpenLoops: 20 } }

test('SuperAgent flow works end to end through the real ptask CLI', { skip: !HAS_GIT }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-sa-cli-'))
  const root = path.join(base, 'repo')
  const policyFile = path.join(base, 'policy.json')
  const stateFile = path.join(base, 'dispatch.json')
  const trees = path.join(base, 'trees')
  // One coherent world: in-process act() calls (done gate) must see the same
  // dispatch ledger the CLI writes via PTASK_SUPERAGENT_STATE.
  const previousState = process.env.PTASK_SUPERAGENT_STATE
  process.env.PTASK_SUPERAGENT_STATE = stateFile
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim()
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [BIN, '--root', root, '--by', 'Tester', ...args], {
      encoding: 'utf8', windowsHide: true,
      env: testEnv({ PTASK_LEADER_POLICY_PATH: policyFile, PTASK_SUPERAGENT_STATE: stateFile }),
    })
    let json = null
    try { json = JSON.parse(r.stdout) } catch { /* non-JSON output (errors go to stderr) */ }
    return { code: r.status, json, text: (r.stdout || '') + (r.stderr || '') }
  }
  try {
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', root], { windowsHide: true })
    git(root, 'config', 'user.email', 'test@example.com'); git(root, 'config', 'user.name', 'Tester')
    writeFileSync(path.join(root, 'README.md'), 'base\n'); git(root, 'add', 'README.md'); git(root, 'commit', '--quiet', '-m', 'init')
    await saveTaskModeSettings(root, { defaultProfile: 'milestone-chooser', limits: { maxParallel: 2 }, superAgent: { enabled: true, autoMerge: true, cleanupWorktrees: true, onFailure: 'pause' } }, policyFile, { customId: 'project-1' })
    const make = async (title) => (await act(root, CONFIG, { action: 'create', title, priority: 'P1', by: 'Tester' }, 'Tester', { cwd: root })).task
    const A = await make('parallel frontend')
    const B = await make('parallel backend')
    const C = await make('later integration')

    // dispatch returns SA ids + the assignment contract; over-capacity is rejected.
    const d1 = cli('superagent', 'dispatch', A.id, '--base', 'main', '--dir', trees, '--json')
    assert.equal(d1.code, 0, d1.text)
    assert.equal(d1.json.dispatch.id, 'SA-0001')
    assert.match(d1.text, /superagent report SA-0001/)
    assert.equal(d1.json.gitAction.kind, 'create-worktree')
    const d2 = cli('superagent', 'dispatch', B.id, '--base', 'main', '--dir', trees, '--json')
    assert.equal(d2.json.dispatch.id, 'SA-0002')
    const d3 = cli('superagent', 'dispatch', C.id, '--base', 'main', '--dir', trees, '--json')
    assert.notEqual(d3.code, 0)
    assert.match(d3.text, /CAPACITY/)

    // The Agent creates the worktrees; ptask only registers them.
    const da = d1.json.dispatch
    const db = d2.json.dispatch
    git(root, 'worktree', 'add', '-b', da.branch, da.worktreePath, 'main')
    assert.equal(cli('worktree', 'record', A.id, '--branch', da.branch, '--path', da.worktreePath, '--base', 'main', '--json').code, 0)
    git(root, 'worktree', 'add', '-b', db.branch, db.worktreePath, 'main')
    cli('worktree', 'record', B.id, '--branch', db.branch, '--path', db.worktreePath, '--base', 'main', '--json')

    // start → running; deliver in the isolated worktree; done with evidence.
    const st = cli('superagent', 'start', 'SA-0001', '--session', 'main-A', '--json')
    assert.equal(st.code, 0, st.text)
    assert.equal(st.json.dispatch.status, 'running')
    writeFileSync(path.join(da.worktreePath, 'front.txt'), 'front\n'); git(da.worktreePath, 'add', 'front.txt'); git(da.worktreePath, 'commit', '--quiet', '-m', 'front')
    await act(root, CONFIG, { action: 'start', id: A.id, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: da.worktreePath })
    const dn = await act(root, CONFIG, { action: 'done', id: A.id, by: 'Tester', person: 'Tester', evidence: 'frontend verified in isolated worktree' }, 'Tester', { cwd: da.worktreePath })
    assert.equal(dn.ok, true)
    assert.equal(dn.board.tasks.find((t) => t.id === A.id).status, 'done')

    // report ready → collect returns awaiting_merge + a gitAction, never merging itself.
    assert.equal(cli('superagent', 'report', 'SA-0001', '--status', 'ready', '--summary', 'frontend verified', '--json').json.dispatch.status, 'ready')
    const col = cli('superagent', 'collect', 'SA-0001', '--json')
    assert.equal(col.json.dispatch.status, 'awaiting_merge')
    assert.equal(col.json.gitAction.kind, 'merge-and-cleanup')
    assert.equal(existsSync(path.join(root, 'front.txt')), false, 'collect must not run git merge itself')

    // The Agent merges, registers, then collects with the real commit → merged.
    git(root, 'merge', '--no-ff', '--no-edit', '-m', 'merge SA-0001', da.branch)
    const commit = git(root, 'rev-parse', 'HEAD')
    git(root, 'worktree', 'remove', da.worktreePath); git(root, 'branch', '-d', da.branch)
    await recordTaskMerged(root, CONFIG, A.id, { into: 'main', commit, worktreeRemoved: true, branchDeleted: true })
    const col2 = cli('superagent', 'collect', 'SA-0001', '--commit', commit, '--into', 'main', '--json')
    assert.equal(col2.json.dispatch.status, 'merged')
    assert.equal(existsSync(path.join(root, 'front.txt')), true)

    // status reflects the merged dispatch; disabling SuperAgent forbids new dispatch; unknown subcommand fails.
    assert.equal(cli('superagent', 'status', '--json').json.counts.merged, 1)
    await saveTaskModeSettings(root, { superAgent: { enabled: false } }, policyFile)
    const dis = cli('superagent', 'dispatch', C.id, '--base', 'main', '--dir', trees, '--json')
    assert.notEqual(dis.code, 0)
    assert.match(dis.text, /FORBIDDEN/)
    assert.notEqual(cli('superagent', 'bogus', '--json').code, 0)
  } finally {
    if (previousState === undefined) delete process.env.PTASK_SUPERAGENT_STATE
    else process.env.PTASK_SUPERAGENT_STATE = previousState
    await rm(base, { recursive: true, force: true })
  }
})
