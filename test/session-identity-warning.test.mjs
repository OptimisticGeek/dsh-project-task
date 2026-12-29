/**
 * T-0317: session identity for external tools.
 *
 * Real boards had a week of start/done writes with session empty: external
 * tools (Codex/Claude-style environments) inject no DSH_SESSION_ID, so
 * holderSession stayed null and the cross-session lock silently did nothing.
 *
 * Now:
 * - start/takeover/done/release without a session identity warn loudly on
 *   stderr (the stdout JSON contract is untouched; the command still works —
 *   visibility fix, not a new gate);
 * - whoami reports the session and its source (PTASK_SESSION / DSH_SESSION_ID /
 *   none) so external tools can verify their setup;
 * - labeled sessions (PTASK_SESSION set once per session, as tools.md teaches)
 *   get the full lock protection: a second session hits SESSION_HELD and can
 *   takeover once the holder is not fresh.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

function gitIn(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

async function withWorld(runTest) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-session-'))
  const root = path.join(base, 'repo')
  await mkdir(root, { recursive: true })
  try {
    await runTest(base, root)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

async function initFixture(root, name) {
  gitIn(root, 'init', '--quiet', '--initial-branch=main')
  gitIn(root, 'config', 'user.email', `${name}@example.com`)
  gitIn(root, 'config', 'user.name', name)
}

test('start/done/release without a session identity warn on stderr but still work', async () => {
  await withWorld(async (base, root) => {
    await initFixture(root, 'NoSession')
    const env = { ...testEnv(), PTASK_SESSION: '', DSH_SESSION_ID: '' }
    const cli = (args) => spawnSync(process.execPath, [BIN, '--root', root, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env })
    assert.equal(cli(['init']).status, 0)
    const id = JSON.parse(cli(['create', '--title', '无会话任务', '--json']).stdout).task.id
    const id2 = JSON.parse(cli(['create', '--title', '无会话任务二', '--json']).stdout).task.id

    const started = cli(['start', id])
    assert.equal(started.status, 0, started.stderr)
    assert.match(started.stderr, /无会话标识/)
    assert.match(started.stderr, /PTASK_SESSION/)
    assert.match(started.stderr, /跨会话锁定/)

    // JSON mode: stdout stays exactly one JSON document; the warning is stderr.
    const done = cli(['done', id, '--evidence', '验证通过', '--version', 'v1', '--json'])
    assert.equal(done.status, 0, done.stderr)
    assert.equal(JSON.parse(done.stdout).ok, true)
    assert.match(done.stderr, /无会话标识/)

    assert.equal(cli(['start', id2]).status, 0)
    const released = cli(['release', id2])
    assert.equal(released.status, 0, released.stderr)
    assert.match(released.stderr, /无会话标识/)

    // whoami reports the absence explicitly.
    const who = JSON.parse(cli(['whoami', '--json']).stdout)
    assert.equal(who.session, null)
    assert.equal(who.sessionSource, 'none')
    const whoText = cli(['whoami'])
    assert.match(whoText.stdout, /sessionSource|session/)
    assert.match(whoText.stdout, /锁定保护不生效/)
  })
})

test('labeled external sessions get lock protection: SESSION_HELD, then takeover', async () => {
  await withWorld(async (base, root) => {
    await initFixture(root, 'ExtUser')
    const presence = path.join(base, 'presence')
    // Window 0 simulates "the holding session is not fresh" without waiting
    // five minutes; the presence dir keeps heartbeats inside the temp world.
    const cli = (label, args) =>
      spawnSync(process.execPath, [BIN, '--root', root, ...args], {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...testEnv(), DSH_SESSION_ID: '', PTASK_SESSION: label, PTASK_PRESENCE_DIR: presence, PTASK_TAKEOVER_FRESH_MS: '0' },
      })
    assert.equal(cli('label-alpha', ['init']).status, 0)
    const id = JSON.parse(cli('label-alpha', ['create', '--title', '外部会话任务', '--json']).stdout).task.id

    const startA = cli('label-alpha', ['start', id])
    assert.equal(startA.status, 0, startA.stderr)
    assert.doesNotMatch(startA.stderr, /无会话标识/, 'a labeled session never gets the warning')

    // A second external session cannot silently take the task over.
    const heldByB = cli('label-beta', ['start', id, '--json'])
    assert.equal(heldByB.status, 11)
    const held = JSON.parse(heldByB.stderr)
    assert.equal(held.ok, false)
    assert.equal(held.code, 'SESSION_HELD')
    assert.equal(held.data.heldBySession, 'label-alpha')
    assert.match(held.message, /label-alpha|takeover/)

    // Holder not fresh → takeover succeeds without --force and re-labels the hold.
    const taken = cli('label-beta', ['takeover', id, '--json'])
    assert.equal(taken.status, 0, taken.stderr)
    const shown = JSON.parse(cli('label-beta', ['show', id, '--json']).stdout)
    assert.equal(shown.task.holderSession, 'label-beta')

    // whoami reflects the label and its source.
    const who = JSON.parse(cli('label-beta', ['whoami', '--json']).stdout)
    assert.equal(who.session, 'label-beta')
    assert.equal(who.sessionSource, 'PTASK_SESSION')
  })
})