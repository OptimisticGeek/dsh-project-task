import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getPeople, getState } from '../lib/service.js'
import { storeFor } from '../lib/store.js'
import { normalizeConfig } from '../lib/config.js'
import { initOrg } from '../lib/org.js'
import { setGlobalUsername } from '../lib/database.js'
import { testEnv } from '../test-support/home.mjs'

const CONFIG = normalizeConfig({
  version: { auto: false, require: false },
})

const CLI = new URL('../test-support/legacy-cli.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

function gitAvailable() {
  try {
    return spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0
  } catch {
    return false
  }
}

function cli(root, args) {
  return spawnSync(process.execPath, [CLI, '--root', root, ...args, '--json'], { encoding: 'utf8', windowsHide: true, env: testEnv() })
}

/**
 * Regression for the recurring "two identities" symptom: `whoami` reported the
 * configured username while the board projected the most frequent stored
 * spelling, so one human appeared as `OptimisticGeek` and `optimisticGeek` on
 * different surfaces. The configured username must now win everywhere.
 */
test('configured username is the single canonical spelling across whoami, board and new writes', async (t) => {
  if (!gitAvailable()) return t.skip('git 不可用')
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-casing-'))
  try {
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root, windowsHide: true }).status, 0)
    const commit = spawnSync(
      'git',
      ['-C', root, '-c', 'user.name=optimisticGeek', '-c', 'user.email=git@example.com', 'commit', '--allow-empty', '-m', 'seed'],
      { windowsHide: true },
    )
    assert.equal(commit.status, 0, commit.stderr)
    await initOrg(root, CONFIG)
    // The human behind the keyboard configures their name with capital-O,
    // while git history carries the lowercase spelling.
    setGlobalUsername('OptimisticGeek')

    const made = await act(root, CONFIG, { action: 'create', title: '新写入', person: 'optimisticGeek' }, 'dsh:optimisticGeek', { cwd: root })
    assert.equal(made.task.createdBy, 'OptimisticGeek', '新写入按 configured 拼写存储')

    // Legacy rows bypass canonicalization and carry the lowercase spelling.
    const store = storeFor(root, CONFIG)
    await store.mutate('test', 'tester', (board) => {
      for (const task of board.tasks) {
        task.holder = 'optimisticGeek'
        task.createdBy = 'optimisticGeek'
        task.claimedBy = 'optimisticGeek'
      }
      return { changedTasks: board.tasks.map((task) => task.id) }
    })

    const state = await getState(root, CONFIG, { cwd: root })
    for (const task of state.board.tasks) {
      assert.equal(task.holder, 'OptimisticGeek', '看板投影优先 configured 拼写')
      assert.equal(task.createdBy, 'OptimisticGeek')
    }

    const { people } = await getPeople(root, CONFIG, {})
    const mine = people.filter((entry) => entry.name.toLowerCase() === 'optimisticgeek')
    assert.equal(mine.length, 1, '同一人只有一条人员记录')
    assert.equal(mine[0].name, 'OptimisticGeek')
    assert.equal(mine[0].source, 'me')

    const whoami = JSON.parse(cli(root, ['whoami']).stdout)
    assert.equal(whoami.person, 'OptimisticGeek')
    const shown = JSON.parse(cli(root, ['show', made.task.id]).stdout)
    assert.equal(shown.task.holder, 'OptimisticGeek', 'show 表面与 whoami 一致')
    const listed = JSON.parse(cli(root, ['list']).stdout)
    for (const task of listed.tasks) assert.equal(task.holder, 'OptimisticGeek', 'list 表面与 whoami 一致')

    // Starting with a lowercase person keeps the single configured spelling.
    const started = await act(root, CONFIG, { action: 'start', id: made.task.id, person: 'optimisticGeek' }, 'dsh:optimisticGeek', { cwd: root })
    assert.equal(started.task.holder, 'OptimisticGeek')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})