import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const SOURCE = path.join(ROOT, 'skills', 'ptask-workflow')

function install(target) {
  const result = spawnSync(process.execPath, [BIN, 'skills', 'install', '--project', target, '--json'], {
    cwd: ROOT,
    env: testEnv({ PTASK_SESSION: 'skills-install-test' }),
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout.trim().split(/\r?\n/).pop())
}

function tempRoot() {
  return mkdtempSync(path.join(os.tmpdir(), 'ptask-skills-install-'))
}

test('skills install links the bundled skill into the project and is idempotent', () => {
  const root = tempRoot()
  try {
    const first = install(root)
    assert.equal(first.ok, true)
    assert.equal(first.status, 'installed')
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    assert.equal(first.target, target)
    assert.equal(lstatSync(target).isSymbolicLink(), true)
    assert.equal(realpathSync(target), realpathSync(SOURCE))
    assert.equal(existsSync(path.join(target, 'SKILL.md')), true)

    const second = install(root)
    assert.equal(second.status, 'linked')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skills install never overwrites an existing user copy', () => {
  const root = tempRoot()
  try {
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    mkdirSync(target, { recursive: true })
    writeFileSync(path.join(target, 'SKILL.md'), 'user copy', 'utf8')
    const result = install(root)
    assert.equal(result.status, 'skipped')
    assert.equal(result.reason, 'existing-path-is-not-a-link')
    assert.equal(readFileSync(path.join(target, 'SKILL.md'), 'utf8'), 'user copy')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skills install skips a link that points somewhere else', () => {
  const root = tempRoot()
  const other = tempRoot()
  try {
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    mkdirSync(path.dirname(target), { recursive: true })
    symlinkSync(other, target, process.platform === 'win32' ? 'junction' : 'dir')
    const result = install(root)
    assert.equal(result.status, 'skipped')
    assert.equal(result.reason, 'existing-link-points-elsewhere')
    assert.equal(realpathSync(target), realpathSync(other))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})
