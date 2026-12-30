import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { detectedSkillTargets, installSkills, skillStatus } from '../lib/skills-install.js'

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

test('skill targets only include the project and agent directories that exist', () => {
  const root = tempRoot()
  const home = tempRoot()
  try {
    mkdirSync(path.join(home, '.claude'))
    mkdirSync(path.join(home, '.workbuddy'))
    mkdirSync(path.join(home, '.cursor'))
    const ids = detectedSkillTargets({ root, home }).map((target) => target.id)
    assert.deepEqual(ids, ['project', 'claude', 'cursor', 'workbuddy'])
    assert.equal(ids.includes('codex'), false, 'missing agent directories are hidden')
    assert.equal(ids.includes('trae'), false, 'missing agent directories are hidden')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('one-click install links every detected target and skips existing conflicts', () => {
  const root = tempRoot()
  const home = tempRoot()
  try {
    mkdirSync(path.join(home, '.claude', 'skills', 'ptask-workflow'), { recursive: true })
    writeFileSync(path.join(home, '.claude', 'skills', 'ptask-workflow', 'SKILL.md'), 'user copy', 'utf8')
    mkdirSync(path.join(home, '.workbuddy'))
    mkdirSync(path.join(home, '.cursor'))

    const before = skillStatus({ root, home })
    assert.deepEqual(before.targets.map((target) => target.id), ['project', 'claude', 'cursor', 'workbuddy'])
    assert.deepEqual(before.targets.map((target) => target.state), ['missing', 'conflict', 'missing', 'missing'])

    const first = installSkills({ root, home })
    assert.deepEqual(first.results.map((result) => [result.targetId, result.status]), [
      ['project', 'installed'],
      ['claude', 'skipped'],
      ['cursor', 'installed'],
      ['workbuddy', 'installed'],
    ])
    assert.equal(first.complete, false)
    assert.equal(readFileSync(path.join(home, '.claude', 'skills', 'ptask-workflow', 'SKILL.md'), 'utf8'), 'user copy')
    for (const rel of ['.agents/skills', '.cursor/skills', '.workbuddy/skills']) {
      assert.equal(realpathSync(path.join(rel.startsWith('.agents') ? root : home, rel, 'ptask-workflow')), realpathSync(SOURCE))
    }

    // Removing the user conflict lets a later one-click complete every visible target.
    rmSync(path.join(home, '.claude', 'skills', 'ptask-workflow'), { recursive: true, force: true })
    const second = installSkills({ root, home })
    assert.equal(second.complete, true)
    assert.ok(second.view.targets.every((target) => target.state === 'linked'))
    assert.equal(second.view.targets.some((target) => target.id === 'codex'), false)
    assert.throws(() => installSkills({ root, home, targets: ['codex'] }), /未检测到|未知或未检测到/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
