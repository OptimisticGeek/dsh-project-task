import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  SKILL_NAMES,
  SKILL_SOURCE,
  SKILL_TARGETS,
  SKILLS,
  installSkill,
  installSkills,
  isFirstRun,
  removeSkills,
  skillState,
  skillStatus,
  skillTargets,
} from '../lib/skills.js'

const SOURCE_BY_NAME = Object.fromEntries(SKILLS.map((skill) => [skill.name, skill.source]))
const sourceOf = (name) => SOURCE_BY_NAME[name]
const skillDefs = SKILLS

async function withDirs(runTest) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'ptask-skills-'))
  const root = path.join(base, 'project')
  const home = path.join(base, 'home')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  try {
    await runTest({ root, home })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

function copySkill(skill, target) {
  mkdirSync(path.dirname(target), { recursive: true })
  cpSync(skill.source, target, { recursive: true })
}

function assertLinkedTo(target, skill) {
  assert.equal(lstatSync(target).isSymbolicLink(), true, `${target} must be a directory link`)
  assert.equal(path.resolve(realpathSync(target)), path.resolve(realpathSync(skill.source)), `${target} must resolve to ${skill.name}`)
  assert.ok(existsSync(path.join(target, 'SKILL.md')), target)
}

test('installing one skill links only it, is idempotent, and both end first run', async () => {
  await withDirs(async ({ root, home }) => {
    mkdirSync(path.join(home, '.claude'), { recursive: true })
    const map = skillTargets(root, home)
    const project = skillDefs.find((skill) => skill.name === 'project-task-board')
    const boss = skillDefs.find((skill) => skill.name === 'boss-communication')
    assert.equal(isFirstRun(skillStatus(root, home)), true, 'a detected tool with nothing installed is first run')

    assert.equal(installSkill(map.claude['project-task-board'], 'project-task-board'), 'linked')
    assert.equal(installSkill(map.claude['project-task-board']), 'linked', 'target basename infers the skill')
    assertLinkedTo(map.claude['project-task-board'], project)
    assert.equal(existsSync(map.claude['boss-communication']), false, 'the sibling skill is untouched')
    let claude = skillStatus(root, home).find((row) => row.name === 'claude')
    assert.deepEqual(claude.skills.map((item) => item.state), ['linked', 'missing'])
    assert.equal(isFirstRun(skillStatus(root, home)), false, 'one installed skill ends first run')

    assert.equal(installSkill(map.claude['boss-communication'], boss), 'linked')
    assert.equal(installSkill(map.claude['boss-communication'], boss), 'linked')
    for (const skill of SKILLS) {
      assertLinkedTo(map.claude[skill.name], skill)
      assert.match(readFileSync(path.join(map.claude[skill.name], 'SKILL.md'), 'utf8'), new RegExp(`^---\\nname: ${skill.name}`))
    }
    claude = skillStatus(root, home).find((row) => row.name === 'claude')
    assert.deepEqual(claude.skills.map((item) => item.name), SKILL_NAMES)
    assert.deepEqual(claude.skills.map((item) => item.state), ['linked', 'linked'])
    assert.equal(claude.skills[1].path, map.claude['boss-communication'])
    assert.equal(isFirstRun(skillStatus(root, home)), false)
  })
})

test('legacy copies and drifted copies are recognized and migrated per skill', async () => {
  await withDirs(async ({ root, home }) => {
    const map = skillTargets(root, home)
    for (const skill of SKILLS) {
      const copyTarget = map.codex[skill.name]
      copySkill(skill, copyTarget)
      assert.equal(skillState(copyTarget, skill.name).state, 'copy', `${skill.name} copy`)
      assert.equal(installSkill(copyTarget, skill.name), 'linked')
      assertLinkedTo(copyTarget, skill)

      const driftTarget = map.dsh[skill.name]
      copySkill(skill, driftTarget)
      appendFileSync(path.join(driftTarget, 'SKILL.md'), '\nlegacy copy edit\n', 'utf8')
      assert.equal(skillState(driftTarget, skill.name).state, 'drift', `${skill.name} drift`)
      assert.equal(installSkill(driftTarget, skill.name), 'linked')
      assertLinkedTo(driftTarget, skill)
    }

    // A legacy copy of the other skill in this folder is not this skill's copy.
    const mismatched = map.claude['boss-communication']
    copySkill(SKILLS[0], mismatched)
    assert.equal(skillState(mismatched, 'boss-communication').state, 'foreign')
    assert.throws(() => installSkill(mismatched, 'boss-communication'), (error) => error.code === 'CONFLICT')
    assert.equal(lstatSync(mismatched).isDirectory(), true, 'the mismatched legacy directory was not removed')
  })
})

test('a foreign same-name directory is refused without force and replaced with it, independently per skill', async () => {
  await withDirs(async ({ root, home }) => {
    const map = skillTargets(root, home)
    const foreign = map.claude['boss-communication']
    mkdirSync(foreign, { recursive: true })
    writeFileSync(path.join(foreign, 'SKILL.md'), '# someone else\n', 'utf8')
    assert.equal(skillState(foreign, 'boss-communication').state, 'foreign')
    assert.throws(() => installSkill(foreign, 'boss-communication'), (error) => error.code === 'CONFLICT')
    assert.equal(readFileSync(path.join(foreign, 'SKILL.md'), 'utf8'), '# someone else\n')
    assert.equal(skillState(foreign, 'boss-communication').state, 'foreign')

    assert.equal(installSkill(map.claude['project-task-board'], 'project-task-board'), 'linked')
    assert.equal(skillState(foreign, 'boss-communication').state, 'foreign', 'installing the sibling must not replace it')
    assert.equal(installSkill(foreign, 'boss-communication', { force: true }), 'linked')
    assertLinkedTo(foreign, SKILLS[1])
    assert.equal(skillState(map.claude['project-task-board'], 'project-task-board').state, 'linked')
  })
})

test('removing one skill link leaves its sibling and every non-owned entry intact', async () => {
  await withDirs(async ({ root, home }) => {
    const map = skillTargets(root, home)
    const installed = installSkills(root, home, ['claude'])
    assert.deepEqual(installed.map((item) => item.state), ['linked', 'linked'])

    const removedBoss = removeSkills(root, home, ['claude'], { skills: ['boss-communication'] })
    assert.deepEqual(removedBoss.map((item) => [item.target, item.skill, item.removed]), [['claude', 'boss-communication', true]])
    assert.equal(existsSync(map.claude['boss-communication']), false)
    assertLinkedTo(map.claude['project-task-board'], SKILLS[0])
    const claude = skillStatus(root, home).find((row) => row.name === 'claude')
    assert.deepEqual(claude.skills.map((item) => item.state), ['linked', 'missing'])

    // Copies, drift, foreign directories and a link to the other skill are not ours to delete.
    copySkill(SKILLS[0], map.codex['project-task-board'])
    copySkill(SKILLS[1], map.codex['boss-communication'])
    appendFileSync(path.join(map.codex['boss-communication'], 'SKILL.md'), '\nlegacy edit\n', 'utf8')
    mkdirSync(map.dsh['boss-communication'], { recursive: true })
    writeFileSync(path.join(map.dsh['boss-communication'], 'SKILL.md'), '# dissimilar\n', 'utf8')
    mkdirSync(path.dirname(map.dsh['project-task-board']), { recursive: true })
    symlinkSync(SKILLS[1].source, map.dsh['project-task-board'], process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(skillState(map.dsh['project-task-board'], 'project-task-board').state, 'foreign')

    const refused = removeSkills(root, home, ['codex', 'dsh'])
    assert.deepEqual(refused.map((item) => [item.target, item.skill, item.removed, item.state]), [
      ['codex', 'project-task-board', false, 'copy'],
      ['codex', 'boss-communication', false, 'drift'],
      ['dsh', 'project-task-board', false, 'foreign'],
      ['dsh', 'boss-communication', false, 'foreign'],
    ])
    assert.ok(existsSync(path.join(map.codex['project-task-board'], 'SKILL.md')))
    assert.ok(existsSync(path.join(map.codex['boss-communication'], 'SKILL.md')))
    assert.equal(readFileSync(path.join(map.dsh['boss-communication'], 'SKILL.md'), 'utf8'), '# dissimilar\n')
    assert.equal(lstatSync(map.dsh['project-task-board']).isSymbolicLink(), true, 'wrong-skill link is left in place')

    const removedProject = removeSkills(root, home, ['claude'], { skills: ['project-task-board'] })
    assert.equal(removedProject[0].removed, true)
    assert.equal(existsSync(map.claude['project-task-board']), false)
  })
})
