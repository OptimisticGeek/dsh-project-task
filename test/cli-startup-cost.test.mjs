import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'
import { COMMANDS } from '../lib/cli/catalog.mjs'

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

test('the task-mode leader-policy CLI is removed with its policy module', async () => {
  await withRoot(async (root) => {
    assert.equal(existsSync(path.join(ROOT, 'lib', 'leader-policy.js')), false, 'lib/leader-policy.js is deleted')
    assert.equal(existsSync(path.join(ROOT, 'lib', 'cli', 'policy.mjs')), false, 'lib/cli/policy.mjs is deleted')
    for (const argv of [['policy', 'show'], ['policy', 'show', '--brief'], ['policy', 'set', 'milestone-chooser'], ['policy', 'profiles']]) {
      const result = run(root, argv)
      assert.equal(result.status, 5, `${argv.join(' ')}: ${result.stdout}${result.stderr}`)
      assert.match(result.stderr, /policy/)
      assert.match(result.stderr, /已移除|未知命令/)
    }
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

test('legacy skills are gone and the new skill ships', () => {
  assert.equal(existsSync(path.join(ROOT, 'skill')), false, 'bundled skill directory is removed')
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.files.some((entry) => String(entry).startsWith('skill/')), false, 'package no longer ships old skill files')
  assert.ok(pkg.files.includes('skills'), 'package ships the new skills/ directory')
  assert.equal(Object.prototype.hasOwnProperty.call(pkg.dependencies || {}, 'smol-toml'), false, 'MCP-only dependency is removed')
})

test('MCP is removed from the shipped CLI and package, so no MCP prompt/schema startup cost remains', () => {
  assert.equal(existsSync(path.join(ROOT, 'lib', 'mcp')), false, 'lib/mcp is deleted')
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.files.some((entry) => String(entry).toLowerCase().includes('mcp')), false, 'package files no longer mention MCP')
  const names = COMMANDS.map((command) => command.name)
  assert.equal(names.includes('mcp'), false, 'mcp command is removed')
  assert.equal(names.includes('skills'), false, 'skills install moved to ptask-migrate')
  assert.ok(pkg.bin && pkg.bin['ptask-migrate'], 'ptask-migrate entry is shipped')
  assert.equal(Object.prototype.hasOwnProperty.call(pkg.dependencies || {}, 'smol-toml'), false, 'MCP-only dependency is removed')
})
