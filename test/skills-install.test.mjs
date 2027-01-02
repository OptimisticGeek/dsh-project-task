import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { SKILL_VERSION, detectedSkillTargets, installSkills, skillInstallCommand, skillStatus } from '../lib/skills-install.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const SOURCE = path.join(ROOT, 'skills', 'ptask-workflow')
const SOURCE_TEXT = readFileSync(path.join(SOURCE, 'SKILL.md'), 'utf8')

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

function linkTo(target, source) {
  mkdirSync(path.dirname(target), { recursive: true })
  symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
}

function writeSkillCopy(directory, text) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(path.join(directory, 'SKILL.md'), text, 'utf8')
}

function assertLinkType(result) {
  assert.ok(['symlink', 'junction'].includes(result.linkType), `linkType=${result.linkType}`)
  if (process.platform !== 'win32') assert.equal(result.linkType, 'symlink')
  if (result.linkType === 'junction') {
    assert.equal(process.platform, 'win32')
    assert.ok(result.fallbackReason, 'junction fallback reports the symlink failure reason')
  }
}

function assertLinkToSource(target, source = SOURCE) {
  assert.equal(lstatSync(target).isSymbolicLink(), true, `${target} must be a link, not a copy`)
  assert.equal(lstatSync(target).isDirectory(), false, 'a directory symlink/junction is itself a link')
  assert.equal(realpathSync(target), realpathSync(source))
  assert.equal(realpathSync(path.resolve(path.dirname(target), readlinkSync(target))), realpathSync(source))
}

function readTargetSkill(target) {
  return readFileSync(path.join(target, 'SKILL.md'), 'utf8')
}

test('skills install links the bundled skill into the project and is idempotent', () => {
  const root = tempRoot()
  try {
    const first = install(root)
    assert.equal(first.ok, true)
    assert.equal(first.status, 'installed')
    assertLinkType(first)
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    assert.equal(first.target, target)
    assertLinkToSource(target)
    assert.equal(existsSync(path.join(target, 'SKILL.md')), true)
    assert.equal(readTargetSkill(target), SOURCE_TEXT)
    assert.deepEqual(readdirSync(path.dirname(target)), ['ptask-workflow'], 'no temporary link or copy is left behind')

    const second = install(root)
    assert.equal(second.status, 'linked')
    assert.equal(second.target, target)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skills install updates an outdated copy to a link to the plugin source', () => {
  const root = tempRoot()
  try {
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    writeSkillCopy(target, 'old version')
    const before = skillStatus({ root }).targets.find((entry) => entry.id === 'project')
    assert.equal(before.state, 'outdated')
    assert.equal(before.reason, 'version-mismatch')
    assert.equal(before.versionMatch, false)
    assert.equal(before.installed, false)

    const result = install(root)
    assert.equal(result.status, 'updated')
    assert.equal(result.previousState, 'outdated')
    assertLinkType(result)
    assertLinkToSource(target)
    assert.equal(readTargetSkill(target), SOURCE_TEXT)
    assert.deepEqual(readdirSync(path.dirname(target)), ['ptask-workflow'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skills install converts an identical copy to a link instead of keeping a duplicate', () => {
  const root = tempRoot()
  try {
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    writeSkillCopy(target, SOURCE_TEXT)
    const before = skillStatus({ root }).targets.find((entry) => entry.id === 'project')
    assert.equal(before.state, 'copy')
    assert.equal(before.reason, 'copy-not-link')
    assert.equal(before.versionMatch, true)
    assert.equal(before.installed, false)

    const result = install(root)
    assert.equal(result.status, 'updated')
    assert.equal(result.previousState, 'copy')
    assertLinkType(result)
    assertLinkToSource(target)
    assert.equal(readTargetSkill(target), SOURCE_TEXT)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skills install relinks a link pointing elsewhere without touching its old target', () => {
  const root = tempRoot()
  const other = tempRoot()
  try {
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    writeSkillCopy(other, 'old elsewhere')
    linkTo(target, other)
    const before = skillStatus({ root }).targets.find((entry) => entry.id === 'project')
    assert.equal(before.state, 'outdated')
    assert.equal(before.reason, 'version-mismatch')
    assert.equal(before.existingKind, 'link-elsewhere')

    const result = install(root)
    assert.equal(result.status, 'updated')
    assert.equal(result.previousState, 'outdated')
    assertLinkType(result)
    assertLinkToSource(target)
    assert.equal(readTargetSkill(target), SOURCE_TEXT)
    assert.equal(readTargetSkill(other), 'old elsewhere', 'the old link target is never modified or deleted')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test('a matching link elsewhere is detected for relinking even when the version matches', () => {
  const root = tempRoot()
  const other = tempRoot()
  try {
    const target = path.join(root, '.agents', 'skills', 'ptask-workflow')
    writeSkillCopy(other, SOURCE_TEXT)
    linkTo(target, other)
    const before = skillStatus({ root }).targets.find((entry) => entry.id === 'project')
    assert.equal(before.state, 'relink')
    assert.equal(before.reason, 'points-elsewhere')
    assert.equal(before.versionMatch, true)
    const result = install(root)
    assert.equal(result.status, 'updated')
    assert.equal(result.previousState, 'relink')
    assertLinkToSource(target)
    assert.equal(readTargetSkill(other), SOURCE_TEXT)
    assert.notEqual(realpathSync(target), realpathSync(other))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test('skill targets only include the project and installed agent directories', () => {
  const root = tempRoot()
  const home = tempRoot()
  try {
    for (const directory of [
      '.claude',
      '.cursor',
      '.codeium/windsurf',
      '.kiro',
      '.junie',
      '.qoder',
      '.qoder-cn',
      '.codebuddy',
      '.kilocode',
      '.openclaw',
      '.pi/agent',
      '.factory',
      '.workbuddy',
      // Directories that do not carry a supported skills layout must not be offered.
      '.gemini/config',
      '.copilot',
      '.marvis/skills/market',
      // An arbitrary directory not on the common-agent allowlist is never discovered.
      '.random-agent/skills/ptask-workflow',
    ]) {
      mkdirSync(path.join(home, directory), { recursive: true })
    }
    const ids = detectedSkillTargets({ root, home }).map((target) => target.id)
    assert.deepEqual(ids, [
      'project',
      'claude',
      'cursor',
      'windsurf',
      'kiro',
      'junie',
      'qoder',
      'qoder-cn',
      'codebuddy',
      'kilocode',
      'openclaw',
      'pi',
      'factory',
      'workbuddy',
    ])
    for (const missing of ['codex', 'zcode', 'kimi-code', 'trae', 'dsh', 'agents', 'copilot', 'gemini', 'marvis', 'random-agent']) {
      assert.equal(ids.includes(missing), false, `${missing} is not installed and must stay hidden`)
    }
    // The project target can be withheld when its skills directory does not exist.
    const withoutProject = detectedSkillTargets({ root, home, includeProject: false }).map((target) => target.id)
    assert.equal(withoutProject.includes('project'), false)
    assert.equal(withoutProject.includes('claude'), true)
    const status = skillStatus({ root, home, includeProject: false })
    assert.equal(status.targets.some((target) => target.id === 'project'), false)
    assert.equal(status.command.includes(path.join(root, '.agents', 'skills')), false)
    const missingRoot = path.join(root, 'missing-project')
    assert.equal(detectedSkillTargets({ root: missingRoot, home }).some((target) => target.id === 'project'), false)
    // A nested tool directory only counts when the tool's own directory exists.
    rmSync(path.join(home, '.codeium'), { recursive: true, force: true })
    rmSync(path.join(home, '.pi'), { recursive: true, force: true })
    mkdirSync(path.join(home, '.codeium'), { recursive: true })
    mkdirSync(path.join(home, '.pi'), { recursive: true })
    const after = detectedSkillTargets({ root, home }).map((target) => target.id)
    assert.equal(after.includes('windsurf'), false)
    assert.equal(after.includes('pi'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('one-click install updates outdated/copy/relink targets and skips only non-directory conflicts', () => {
  const root = tempRoot()
  const home = tempRoot()
  const other = tempRoot()
  try {
    writeSkillCopy(path.join(home, '.claude', 'skills', 'ptask-workflow'), 'old copy')
    writeSkillCopy(path.join(home, '.cursor', 'skills', 'ptask-workflow'), SOURCE_TEXT)
    writeSkillCopy(other, 'old elsewhere')
    linkTo(path.join(home, '.qoder', 'skills', 'ptask-workflow'), other)
    mkdirSync(path.join(home, '.junie', 'skills'), { recursive: true })
    writeFileSync(path.join(home, '.junie', 'skills', 'ptask-workflow'), 'stray file', 'utf8')
    mkdirSync(path.join(home, '.workbuddy'), { recursive: true })
    mkdirSync(path.join(home, '.factory'), { recursive: true })

    const before = skillStatus({ root, home })
    assert.deepEqual(before.targets.map((target) => target.id), ['project', 'claude', 'cursor', 'junie', 'qoder', 'factory', 'workbuddy'])
    assert.deepEqual(before.targets.map((target) => target.state), ['missing', 'outdated', 'copy', 'conflict', 'outdated', 'missing', 'missing'])
    assert.equal(before.targets.some((target) => target.id === 'codex'), false, 'uninstalled tools never appear')

    const first = installSkills({ root, home })
    assert.deepEqual(first.results.map((result) => [result.targetId, result.status]), [
      ['project', 'installed'],
      ['claude', 'updated'],
      ['cursor', 'updated'],
      ['junie', 'skipped'],
      ['qoder', 'updated'],
      ['factory', 'installed'],
      ['workbuddy', 'installed'],
    ])
    assert.equal(first.complete, false)
    assert.equal(readFileSync(path.join(home, '.junie', 'skills', 'ptask-workflow'), 'utf8'), 'stray file', 'a non-directory conflict is not deleted')
    for (const result of first.results.filter((entry) => entry.status === 'installed' || entry.status === 'updated')) {
      assertLinkType(result)
    }
    for (const [base, rel] of [
      [root, '.agents/skills/ptask-workflow'],
      [home, '.claude/skills/ptask-workflow'],
      [home, '.cursor/skills/ptask-workflow'],
      [home, '.qoder/skills/ptask-workflow'],
      [home, '.factory/skills/ptask-workflow'],
      [home, '.workbuddy/skills/ptask-workflow'],
    ]) {
      const target = path.join(base, rel)
      assertLinkToSource(target)
      assert.equal(readTargetSkill(target), SOURCE_TEXT)
    }
    assert.equal(readTargetSkill(other), 'old elsewhere')
    for (const directory of ['.claude/skills', '.cursor/skills', '.qoder/skills', '.factory/skills', '.workbuddy/skills']) {
      assert.deepEqual(readdirSync(path.join(home, directory)), ['ptask-workflow'], `${directory} has no leftover copy or temp link`)
    }

    rmSync(path.join(home, '.junie', 'skills', 'ptask-workflow'), { force: true })
    const second = installSkills({ root, home })
    assert.equal(second.complete, true)
    assert.ok(second.view.targets.every((target) => target.state === 'linked'))
    assert.equal(second.view.targets.some((target) => target.id === 'codex'), false)
    assert.throws(() => installSkills({ root, home, targets: ['codex'] }), /未检测到|未知或未检测到/)
    assert.throws(() => installSkills({ root, home, targets: ['gemini'] }), /未检测到|未知或未检测到/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test('editing the plugin source is immediately visible through every linked target', () => {
  const root = tempRoot()
  const home = tempRoot()
  const source = tempRoot()
  try {
    mkdirSync(path.join(source, 'ptask-workflow'), { recursive: true })
    writeFileSync(path.join(source, 'ptask-workflow', 'SKILL.md'), 'version one', 'utf8')
    mkdirSync(path.join(home, '.claude'), { recursive: true })
    mkdirSync(path.join(home, '.qoder'), { recursive: true })
    const sourceSkill = path.join(source, 'ptask-workflow')

    const result = installSkills({ root, home, source: sourceSkill })
    assert.equal(result.complete, true)
    for (const target of result.results.map((entry) => entry.target)) {
      assert.equal(readTargetSkill(target), 'version one')
    }

    writeFileSync(path.join(sourceSkill, 'SKILL.md'), 'version two', 'utf8')
    writeFileSync(path.join(sourceSkill, 'extra.md'), 'new file', 'utf8')
    for (const [base, rel] of [
      [root, '.agents/skills/ptask-workflow'],
      [home, '.claude/skills/ptask-workflow'],
      [home, '.qoder/skills/ptask-workflow'],
    ]) {
      const target = path.join(base, rel)
      assertLinkToSource(target, sourceSkill)
      assert.equal(readTargetSkill(target), 'version two', 'source edits are visible without reinstalling')
      assert.equal(readFileSync(path.join(target, 'extra.md'), 'utf8'), 'new file')
    }
    assert.ok(skillStatus({ root, home, source: sourceSkill }).targets.every((target) => target.state === 'linked'))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(source, { recursive: true, force: true })
  }
})

test('skill groups use SKILL.md version comparison and only linked up-to-date targets count as installed', () => {
  const root = tempRoot()
  const home = tempRoot()
  try {
    mkdirSync(path.join(home, '.claude'), { recursive: true })
    mkdirSync(path.join(home, '.codex'), { recursive: true })
    mkdirSync(path.join(home, '.cursor'), { recursive: true })
    mkdirSync(path.join(home, '.qoder'), { recursive: true })
    linkTo(path.join(home, '.claude', 'skills', 'ptask-workflow'), SOURCE)
    writeSkillCopy(path.join(home, '.codex', 'skills', 'ptask-workflow'), SOURCE_TEXT.replace(/^version: .*$/m, 'version: 0.4.0'))
    // Same declared version but a different body still counts as version-consistent;
    // as a non-link copy it stays in the 未安装 group until converted to a link.
    writeSkillCopy(path.join(home, '.cursor', 'skills', 'ptask-workflow'), SOURCE_TEXT.replace(/# ptask 周期约束[\s\S]*$/, '# different body\n'))
    const other = tempRoot()
    try {
      writeSkillCopy(other, SOURCE_TEXT)
      linkTo(path.join(home, '.qoder', 'skills', 'ptask-workflow'), other)

      const status = skillStatus({ root, home })
      assert.equal(status.currentVersion, SKILL_VERSION)
      assert.ok(status.currentVersion)
      assert.deepEqual(status.groups.installed, ['claude'])
      assert.deepEqual(status.groups.uninstalled, ['project', 'codex', 'cursor', 'qoder'])
      assert.equal(status.targets.some((target) => target.id === 'trae'), false, 'uninstalled tools stay hidden')

      const byId = (id) => status.targets.find((target) => target.id === id)
      assert.deepEqual([byId('claude').state, byId('claude').installed, byId('claude').versionMatch, byId('claude').group, byId('claude').installedVersion], ['linked', true, true, 'installed', SKILL_VERSION])
      assert.deepEqual([byId('project').state, byId('project').installed, byId('project').versionMatch, byId('project').group, byId('project').installedVersion], ['missing', false, null, 'uninstalled', null])
      assert.deepEqual([byId('codex').state, byId('codex').installed, byId('codex').versionMatch, byId('codex').group, byId('codex').installedVersion], ['outdated', false, false, 'uninstalled', '0.4.0'])
      assert.equal(byId('codex').reason, 'version-mismatch')
      assert.deepEqual([byId('cursor').state, byId('cursor').installed, byId('cursor').versionMatch, byId('cursor').group, byId('cursor').installedVersion], ['copy', false, true, 'uninstalled', SKILL_VERSION])
      assert.equal(byId('cursor').reason, 'copy-not-link')
      assert.deepEqual([byId('qoder').state, byId('qoder').versionMatch, byId('qoder').group, byId('qoder').existingKind], ['relink', true, 'uninstalled', 'link-elsewhere'])

      const command = skillInstallCommand({ source: SOURCE })
      assert.equal(status.command, command)
      assert.equal(command.split('\n').length, 1, 'the copy prompt is one sentence')
      assert.match(command, /每个 skill 子目录/)
      assert.match(command, /你的用户级 skills 目录/)
      assert.match(command, /NTFS junction/)
      assert.match(command, /已有同名旧链接则替换/)
      assert.match(command, /同名非目录文件跳过并告知/)
      assert.match(command, /不改源目录、不删其他 skill/)
      assert.ok(command.includes(path.resolve(SOURCE, '..')), 'command names the skills directory')
      assert.equal(command.includes('插件目录：'), false, 'no multi-line headings')
      assert.equal(command.includes('Claude Code'), false, 'command does not enumerate this machine agent targets')
      assert.equal(command.includes('.trae'), false, 'undetected agent tools do not leak into the command')
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
