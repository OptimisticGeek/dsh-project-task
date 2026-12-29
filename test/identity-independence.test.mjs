import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TEST_HOME, testEnv } from '../test-support/home.mjs'
import { getGlobalUsername, setGlobalUsername } from '../lib/database.js'
import { samePerson } from '../lib/person.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const GLOBAL_CONFIG = path.join(TEST_HOME, '.gitconfig')

function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

function cli(cwd, args, extra = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_DETAIL_AUTOSTART: '0', ...extra }),
  })
}

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return result.stdout
}

function initRepo(dir, author) {
  mkdirSync(dir, { recursive: true })
  assert.equal(git(dir, ['init', '--quiet', '--initial-branch=main']).status, 0)
  writeFileSync(path.join(dir, 'README.md'), `${author}\n`)
  assert.equal(git(dir, ['add', 'README.md']).status, 0)
  const committed = git(dir, ['-c', `user.name=${author}`, '-c', `user.email=${author}@example.invalid`, 'commit', '-q', '-m', 'initial'])
  assert.equal(committed.status, 0, committed.stderr)
}

test('ptask identity is anchored to the target project, tolerates gitconfig casing and does not require historical authorship', () => {
  // Global git identity differs only in case from the project's commit authors.
  assert.equal(git(os.tmpdir(), ['config', '--file', GLOBAL_CONFIG, 'user.name', 'OptimisticGeek']).status, 0)
  assert.equal(git(os.tmpdir(), ['config', '--file', GLOBAL_CONFIG, 'user.email', 'optimisticgeek@example.invalid']).status, 0)
  const base = mkdtempSync(path.join(os.tmpdir(), 'ptask-identity-'))
  try {
    // A different repository the caller may happen to be working in.
    const callerRepo = path.join(base, 'other-repo-caller')
    initRepo(callerRepo, 'somebody-else')
    assert.equal(git(callerRepo, ['config', 'user.name', 'callerLocalUser']).status, 0)

    // Project A is not a git repository at all.
    const plain = path.join(base, 'plain-project')
    mkdirSync(plain)
    ok(cli(plain, ['init']), 'init plain')
    // Remove any configured username to exercise the git/fallback identity path.
    setGlobalUsername('')
    assert.equal(getGlobalUsername(), '')
    const unrelated = path.join(base, 'unrelated-caller')
    mkdirSync(unrelated)
    const fromPlain = JSON.parse(ok(cli(plain, ['whoami', '--json']), 'whoami plain'))
    const fromCaller = JSON.parse(ok(cli(callerRepo, ['--root', plain, 'whoami', '--json']), 'whoami from other repo with --root'))
    const fromUnrelated = JSON.parse(ok(cli(unrelated, ['--root', plain, 'whoami', '--json']), 'whoami from unrelated with --root'))
    assert.equal(fromPlain.actor, 'OptimisticGeek')
    assert.equal(fromCaller.actor, fromPlain.actor, 'another repository local user.name must not leak into this project')
    assert.equal(fromUnrelated.actor, fromPlain.actor)
    for (const result of [fromCaller, fromUnrelated]) {
      assert.equal(result.actor, 'OptimisticGeek')
      assert.equal(result.person, 'OptimisticGeek')
      assert.notEqual(result.actor, 'callerLocalUser')
    }
    const c1 = JSON.parse(ok(cli(unrelated, ['--root', plain, 'create', '--title', '从别的仓库调用建单', '--json']), 'create from unrelated'))
    assert.equal(c1.task.createdBy, 'OptimisticGeek')
    const c2 = JSON.parse(ok(cli(callerRepo, ['--root', plain, 'create', '--title', '从其他仓库调用建单', '--json']), 'create from caller repo'))
    assert.equal(samePerson(c2.task.createdBy, 'OptimisticGeek'), true, 'casing variants are one person')
    assert.notEqual(c2.task.createdBy, 'callerLocalUser')

    // Project B is a real repo whose only historical author is differently named
    // and lowercase; global user.name (OptimisticGeek) is not in git history.
    const repoProject = path.join(base, 'repo-project')
    initRepo(repoProject, 'optimisticGeek')
    ok(cli(repoProject, ['init']), 'init repo project')
    setGlobalUsername('')
    const r1 = JSON.parse(ok(cli(repoProject, ['create', '--title', '大小写不同仍可建单', '--json']), 'create case mismatch'))
    assert.equal(samePerson(r1.task.createdBy, 'optimisticGeek'), true)
    const started = ok(cli(repoProject, ['start', r1.task.id, '--json']), 'start with global casing different from author')
    assert.equal(samePerson(JSON.parse(started).task.holder, 'optimisticGeek'), true)
    const fromCallerRoot = JSON.parse(ok(cli(callerRepo, ['--root', repoProject, 'whoami', '--json']), 'whoami repo target from other caller'))
    assert.equal(fromCallerRoot.actor, 'OptimisticGeek', 'target project identity wins over calling repo local user')
    assert.notEqual(fromCallerRoot.gitName, 'callerLocalUser')

    // Project C: the user's global identity has not authored any commit yet.
    // Creating and taking own task must work; inventing an unrelated holder must not.
    const newContrib = path.join(base, 'new-contributor-repo')
    initRepo(newContrib, 'SomebodyElse')
    ok(cli(newContrib, ['init']), 'init new contributor project')
    setGlobalUsername('')
    const r3 = JSON.parse(ok(cli(newContrib, ['create', '--title', '新贡献者建单', '--json']), 'create by not-yet-author'))
    assert.equal(r3.task.createdBy, 'OptimisticGeek')
    const r3start = ok(cli(newContrib, ['start', r3.task.id, '--json']), 'new contributor may start own task')
    assert.equal(JSON.parse(r3start).task.status, 'doing')
    assert.equal(samePerson(JSON.parse(r3start).task.holder, 'OptimisticGeek'), true)
    const invented = cli(newContrib, ['create', '--title', '乱指定不存在的人', '--holder', 'GhostPerson', '--json'])
    assert.notEqual(invented.status, 0, 'unknown assignee is still rejected')
    assert.match(invented.stderr + invented.stdout, /负责人必须是|INVALID/)
  } finally {
    setGlobalUsername('')
    rmSync(base, { recursive: true, force: true })
  }
})
