import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], { encoding: 'utf8', windowsHide: true, env: testEnv() })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr }
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-erg-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** `decision` appends, `progress` replaces — `--append` closes the gap. */

test('retired tag commands and urgency/tag options are rejected rather than ignored', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    for (const argv of [['tag'], ['tag', 'list'], ['tag', 'add', '--name', 'x']]) {
      const result = run(root, argv)
      assert.equal(result.status, 5, argv.join(' '))
      assert.match(result.stderr, /未知命令：tag/)
    }
    const schema = json(root, ['schema', '--json'])
    assert.equal(schema.data.commands.some((command) => command.name === 'tag'), false)
    const schemaText = JSON.stringify(schema.data)
    // The retired task-tag domain must not resurface. The bare word 标签 is no
    // longer a valid marker: org v2 uses it legitimately for the milestone
    // version label (版本内标签, e.g. v4.10.0-M1), so the ban targets task-tag
    // wording specifically.
    for (const retired of ['--urgency', '--tags', '"name":"tag"', 'tag_done', '紧急度', '任务标签', '标签注册']) assert.equal(schemaText.includes(retired), false, `schema still exposes ${retired}`)
    for (const argv of [
      ['task', 'create', '--title', 'A', '--tags', 'OLD'],
      ['task', 'create', '--title', 'A', '--urgency', '5'],
      ['task', 'update', 'T-0001', '--tags', 'OLD'],
      ['task', 'update', 'T-0001', '--urgency', '4'],
      ['task', 'list', '--tag', 'OLD'],
      ['admin', 'claim-batch', '--tag', 'OLD'],
      ['admin', 'release-batch', '--tag', 'OLD'],
      ['pre', 'add', 'T-0001', '--type', 'tag_done', '--tag', 'OLD'],
    ]) {
      const result = run(root, argv)
      assert.equal(result.status, 5, argv.join(' '))
      assert.match(result.stderr, /不再支持|已随标签功能移除/)
    }
    // Legacy stored fields are stripped from every CLI JSON projection, including --full.
    const created = json(root, ['task', 'create', '--title', '干净输出', '--priority', 'P0'])
    assert.equal(created.status, 0, created.stderr)
    assert.equal('urgency' in created.data.task, false)
    assert.equal('tags' in created.data.task, false)
    for (const argv of [['task', 'list', '--json', '--all'], ['task', 'show', 'T-0001', '--json', '--full'], ['get', 'T-0001', '--json', '--full'], ['whoami', '--json'], ['doctor', '--json']]) {
      const shown = json(root, argv)
      assert.equal(shown.status, 0, `${argv.join(' ')}: ${shown.stderr}`)
      assert.doesNotMatch(JSON.stringify(shown.data), /"urgency"|"tags"|"urgencyLabel"|"tagsCreated"|"tagsFile"/, `${argv.join(' ')} leaked a retired field`)
    }
  })
})
