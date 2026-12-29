import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'
import { GUIDES } from '../lib/mcp/guides.mjs'
import { SERVER_INSTRUCTIONS, TOOLS } from '../lib/mcp/tools.mjs'
import { actionsOf } from '../lib/cli/catalog.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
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

test('task-mode persona stays slim and no bundled skill files are shipped', () => {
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
  assert.ok(persona.length <= 4300, `persona stays slim (${persona.length} chars)`)
  assert.equal(existsSync(path.join(ROOT, 'skill')), false, 'bundled skill directory is removed')
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.files.some((entry) => String(entry).startsWith('skill/')), false, 'package no longer ships skill files')
  assert.doesNotMatch(persona, /skill project-task-board|boss-communication|references\//, 'persona no longer points at deleted skill files')
})

test('MCP instructions, guides and tool schema stay within the agreed startup budgets', () => {
  assert.ok(Buffer.byteLength(SERVER_INSTRUCTIONS, 'utf8') <= 8 * 1024, 'MCP instructions ≤ 8KB')
  for (const [topic, guide] of Object.entries(GUIDES)) {
    assert.ok(Buffer.byteLength(guide.text, 'utf8') <= 6 * 1024, `guide ${topic} ≤ 6KB`)
  }
  assert.ok(Buffer.byteLength(JSON.stringify(TOOLS), 'utf8') <= 16 * 1024, 'tool schema ≤ 16KB')
  assert.deepEqual(TOOLS.map((tool) => tool.name).sort(), ['guide', 'inbox', 'milestone', 'status', 'task', 'version'])
  const task = TOOLS.find((tool) => tool.name === 'task')
  const actions = task.inputSchema.properties.action.enum
  assert.equal(actions.length, 13, 'MCP task exposes 13 actions (heartbeat stays CLI-only)')
  assert.deepEqual(actions, actionsOf('task').filter((action) => action !== 'heartbeat'), 'MCP task actions derive from the CLI catalog')
  for (const tool of ['version', 'milestone', 'inbox']) {
    assert.deepEqual(TOOLS.find((entry) => entry.name === tool).inputSchema.properties.action.enum, actionsOf(tool), `MCP ${tool} actions derive from the CLI catalog`)
  }
  const total = ['task', 'version', 'milestone', 'inbox'].reduce((sum, tool) => sum + TOOLS.find((entry) => entry.name === tool).inputSchema.properties.action.enum.length, 0) + 1
  assert.equal(total, 28, 'MCP exposes 28 business actions including status')
})
