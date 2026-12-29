import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { cleanupLegacySkillLinks } from '../lib/skill-links.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')

test('skills are absent from the package and the public CLI', () => {
  assert.equal(existsSync(path.join(ROOT, 'skill')), false)
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.files.some((entry) => String(entry).startsWith('skill/')), false)
  const result = spawnSync(process.execPath, [BIN, 'skill', 'status', '--json'], {
    cwd: ROOT, env: testEnv({ PTASK_ACTOR: 'tester', PTASK_SESSION: 'skills-removed' }), encoding: 'utf8', windowsHide: true,
  })
  assert.equal(result.status, 5)
  assert.match(result.stderr, /已移除/)
  assert.match(result.stderr, /彻底移除|已彻底移除/)
})

test('legacy skill link cleanup removes only links into this plugin and keeps copies', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ptask-skill-links-'))
  try {
    const home = path.join(base, 'home')
    const root = path.join(base, 'project')
    const oldSource = path.join(base, 'dsh-project-todo', 'skill', 'project-task-board')
    mkdirSync(oldSource, { recursive: true })
    mkdirSync(path.join(home, '.dsh', 'skills'), { recursive: true })
    mkdirSync(path.join(root, '.agents', 'skills'), { recursive: true })
    const link = path.join(home, '.dsh', 'skills', 'project-task-board')
    symlinkSync(oldSource, link, process.platform === 'win32' ? 'junction' : 'dir')
    const copy = path.join(root, '.agents', 'skills', 'project-task-board')
    mkdirSync(copy, { recursive: true })
    writeFileSync(path.join(copy, 'SKILL.md'), 'user copy', 'utf8')

    const inspect = cleanupLegacySkillLinks({ root, home, repair: false })
    assert.equal(inspect.links.length, 1)
    assert.equal(inspect.removed.length, 0)
    assert.ok(existsSync(link))
    assert.ok(existsSync(copy))

    const repaired = cleanupLegacySkillLinks({ root, home, repair: true })
    assert.equal(repaired.removed.length, 1)
    assert.equal(existsSync(link), false)
    assert.ok(existsSync(oldSource), 'source directory is never deleted')
    assert.ok(existsSync(path.join(copy, 'SKILL.md')), 'user copy is never deleted')
    assert.ok(repaired.copies.some((entry) => entry.path === copy))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
