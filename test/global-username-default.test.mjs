import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TEST_HOME } from '../test-support/home.mjs'
import { DatabaseSync } from 'node:sqlite'
import { globalGitUserName } from '../lib/actor.js'
import { getGlobalUsername, globalDatabasePath, setGlobalUsername } from '../lib/database.js'

// This test worker owns a fresh temporary HOME. Provide a global git name
// before the first database open so initialization has a deterministic seed.
writeFileSync(path.join(TEST_HOME, '.gitconfig'), '[user]\n\tname = 全局 Git 名\n\temail = global@example.invalid\n', 'utf8')

test('first database initialization defaults global username to the user global git name, while an explicit clear stays empty', () => {
  assert.equal(globalGitUserName(TEST_HOME), '全局 Git 名')
  assert.equal(getGlobalUsername(), '全局 Git 名', 'unset global username is seeded from ~/.gitconfig user.name')
  const first = new DatabaseSync(globalDatabasePath(), { readOnly: true })
  try {
    assert.equal(first.prepare("SELECT value FROM settings WHERE key = 'global_username'").get().value, '全局 Git 名')
  } finally { first.close() }

  // Explicit clear is persistent; reopening the database must not re-seed it.
  setGlobalUsername('')
  assert.equal(getGlobalUsername(), '')
  const cleared = new DatabaseSync(globalDatabasePath(), { readOnly: true })
  try {
    assert.deepEqual({ ...cleared.prepare("SELECT value FROM settings WHERE key = 'global_username'").get() }, { value: '' })
  } finally { cleared.close() }
  assert.equal(getGlobalUsername(), '', 'clearing is not undone by later initialization checks')
})

test('global default reads HOME-level git config, prefers ~/.gitconfig, and ignores repository-local names', () => {
  mkdirSync(path.join(TEST_HOME, '.config', 'git'), { recursive: true })
  writeFileSync(path.join(TEST_HOME, '.config', 'git', 'config'), '[user]\n\tname = 另一个全局名称\n', 'utf8')
  assert.equal(globalGitUserName(TEST_HOME), '全局 Git 名', '~/.gitconfig wins over ~/.config/git/config')

  const fallbackHome = mkdtempSync(path.join(os.tmpdir(), 'ptask-gitconfig-fallback-'))
  try {
    mkdirSync(path.join(fallbackHome, '.config', 'git'), { recursive: true })
    writeFileSync(path.join(fallbackHome, '.config', 'git', 'config'), '[user]\n\tname = XDG 全局名\n', 'utf8')
    assert.equal(globalGitUserName(fallbackHome), 'XDG 全局名', 'XDG global config is the fallback when ~/.gitconfig is absent')
  } finally { rmSync(fallbackHome, { recursive: true, force: true }) }

  // A repository-local user.name lives in <repo>/.git/config, which this
  // HOME-only resolver never reads; it cannot replace the global default.
  const repo = mkdtempSync(path.join(os.tmpdir(), 'ptask-local-gitname-'))
  try {
    mkdirSync(path.join(repo, '.git'), { recursive: true })
    writeFileSync(path.join(repo, '.git', 'config'), '[user]\n\tname = 仓库本地名\n', 'utf8')
    assert.equal(globalGitUserName(TEST_HOME), '全局 Git 名')
  } finally { rmSync(repo, { recursive: true, force: true }) }
})
