import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

function cli(root, args, options = {}) {
  const { env, ...rest } = options
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    ...rest,
    env: testEnv(env || {}),
  })
}

async function withRoot(options, runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-root-'))
  try {
    await runTest(root, options)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * Regression: an explicit `--root` with a typo used to silently create a whole
 * second board instead of failing. A write with no store must be refused.
 */

test('explicit --root without a store fails instead of creating a new board', async () => {
  await withRoot(null, async (unused) => {
    const root = path.join(unused, 'typo')
    const result = cli(root, ['task', 'create', '--title', '不该被创建'])
    assert.equal(result.status, 7)
    assert.match(result.stderr, /NO_PROJECT/)
    assert.match(result.stderr, /路径写错请修正 --root/)
    assert.equal(existsSync(root), false, 'no stray docs/ptask was written')
  })
})
