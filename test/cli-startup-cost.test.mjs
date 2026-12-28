import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'startup-cost-cli-test' }

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: ENV,
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-startup-cost-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('policy show --json --brief projects only the startup fields while preserving the full default output', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['policy', 'set', 'milestone-chooser']).status, 0)
    const full = json(root, ['policy', 'show'])
    assert.equal(full.status, 0, full.stderr)
    assert.ok(Array.isArray(full.data.profiles) && full.data.profiles.length >= 4)
    assert.ok(Array.isArray(full.data.groups) && full.data.groups.length > 0)
    assert.equal(typeof full.data.notice, 'string')
    assert.ok(full.data.projectRoot)
    assert.ok(full.data.path)

    const brief = json(root, ['policy', 'show', '--brief'])
    assert.equal(brief.status, 0, brief.stderr)
    assert.deepEqual(
      Object.keys(brief.data).sort(),
      ['configured', 'defaultProfile', 'fixedBoundaries', 'limits', 'ok', 'permissions', 'profile', 'superAgent'],
    )
    assert.equal(brief.data.ok, true)
    assert.equal(brief.data.configured, true)
    assert.equal(brief.data.defaultProfile, 'milestone-chooser')
    assert.deepEqual(brief.data.profile, { id: 'milestone-chooser', name: '自选里程碑推进' })
    assert.deepEqual(brief.data.permissions, full.data.permissions)
    assert.deepEqual(brief.data.limits, full.data.limits)
    assert.deepEqual(brief.data.superAgent, full.data.superAgent)
    assert.deepEqual(brief.data.fixedBoundaries, full.data.fixedBoundaries)
    for (const omitted of ['profiles', 'groups', 'permissionLabels', 'limitLabels', 'notice', 'projectRoot', 'path']) {
      assert.equal(omitted in brief.data, false, `brief omits ${omitted}`)
    }
    assert.ok(brief.stdout.trim().length < full.stdout.trim().length * 0.3, 'brief output is substantially smaller')
  })
})

test('milestone list --active filters to active milestones and keeps the default output unchanged', async () => {
  await withRoot(async (root) => {
    const version = json(root, ['version', 'create', 'v1.0.0', '--name', '当前迭代', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(version.status, 0, version.stderr)
    const active = json(root, ['milestone', 'create', '--name', '进行中的里程碑', '--description', '目标', '--deliverable', '交付物', '--criteria', '标准一'])
    assert.equal(active.status, 0, active.stderr)
    const finished = json(root, ['milestone', 'create', '--name', '已验收的里程碑', '--description', '目标', '--deliverable', '交付物', '--criteria', '标准一'])
    assert.equal(finished.status, 0, finished.stderr)
    const closed = json(root, ['milestone', 'update', finished.data.milestone.code, '--status', 'done', '--evidence', '真实交付与验证'])
    assert.equal(closed.status, 0, closed.stderr)

    const fullText = run(root, ['milestone', 'list'])
    assert.equal(fullText.status, 0, fullText.stderr)
    assert.match(fullText.stdout, /进行中的里程碑/)
    assert.match(fullText.stdout, /已验收的里程碑/)

    const activeText = run(root, ['milestone', 'list', '--active'])
    assert.equal(activeText.status, 0, activeText.stderr)
    assert.match(activeText.stdout, /进行中的里程碑/)
    assert.doesNotMatch(activeText.stdout, /已验收的里程碑/)
    assert.ok(activeText.stdout.length < fullText.stdout.length, 'active listing is smaller')

    const allJson = json(root, ['milestone', 'list'])
    assert.equal(allJson.data.milestones.some((entry) => entry.code === finished.data.milestone.code), true)
    const activeJson = json(root, ['milestone', 'list', '--active'])
    assert.equal(activeJson.status, 0, activeJson.stderr)
    assert.ok(activeJson.data.milestones.some((entry) => entry.code === active.data.milestone.code))
    assert.equal(activeJson.data.milestones.some((entry) => entry.code === finished.data.milestone.code), false)
    assert.ok(activeJson.data.milestones.every((entry) => entry.status === 'active'))
    assert.deepEqual(activeJson.data.versions.map((entry) => entry.code), ['v1.0.0'])

    const none = json(root, ['milestone', 'list', '--active', '--version', 'v9.9.9'])
    assert.equal(none.status, 3, 'unknown version still fails with NOT_FOUND')
  })
})

test('startup prompt material stays within the V0.2.0 slimmed budgets', () => {
  const patch = readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8')
  const marker = '              prefix: |\n'
  const start = patch.indexOf(marker)
  assert.ok(start >= 0, 'persona prefix present')
  const rest = patch.slice(start + marker.length)
  const end = rest.search(/^          - id:/m)
  assert.ok(end >= 0, 'persona prefix end present')
  const persona = rest
    .slice(0, end)
    .split(/\r?\n/)
    .map((line) => line.replace(/^                /, ''))
    .join('\n')
    .trim()
  const skill = readFileSync(path.join(ROOT, 'skill/project-task-board/SKILL.md'), 'utf8')
  const cliDoc = readFileSync(path.join(ROOT, 'skill/project-task-board/references/cli.md'), 'utf8')
  const boss = readFileSync(path.join(ROOT, 'skill/boss-communication/SKILL.md'), 'utf8')
  const description = boss.match(/^description: "(.*)"$/m)?.[1] || ''
  assert.ok(persona.length <= 4300, `persona stays slim (${persona.length} chars)`)
  assert.ok(skill.length <= 3400, `SKILL.md stays slim (${skill.length} chars)`)
  assert.ok(cliDoc.length <= 4550, `references/cli.md stays slim (${cliDoc.length} chars)`)
  assert.ok(boss.length <= 1500, `boss-communication stays slim (${boss.length} chars)`)
  assert.ok(description.length <= 40, `boss-communication description is short (${description.length} chars)`)
  assert.ok(persona.includes('ptask policy show --json --brief'))
  assert.ok(persona.includes('milestone list --active'))
})
