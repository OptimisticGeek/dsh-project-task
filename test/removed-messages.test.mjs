/**
 * v0.6.0: old commands are deleted outright — no compatibility layer, no
 * migration-hint table. Anything outside the public catalog is simply unknown.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import * as catalog from '../lib/cli/catalog.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))

function run(args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'legacy-gone-session', PTASK_RECLAIM: '0' }),
  })
}

test('catalog exposes no legacy command/action mapping or removed-message helpers', () => {
  for (const name of ['LEGACY_COMMANDS', 'LEGACY_ACTIONS', 'isRemoved', 'removedMessage']) {
    assert.equal(name in catalog, false, `catalog must not export ${name}`)
  }
})

test('old top-level commands are plain unknown commands (no 已移除/请改用 hint)', () => {
  for (const args of [['show', 'T-0001'], ['start', 'T-0001'], ['done', 'T-0001'], ['whoami'], ['admin', 'backup-export'], ['skill', 'status'], ['policy', 'show'], ['detail', 'link']]) {
    const result = run(args)
    assert.equal(result.status, 5, `${args.join(' ')}: ${result.stdout}${result.stderr}`)
    assert.match(result.stderr, /未知命令/, `${args.join(' ')} should report an unknown command`)
    assert.doesNotMatch(result.stderr, /已移除|请改用/, `${args.join(' ')} must not keep compatibility hints`)
  }
})

test('removed actions inside retained commands are plain unknown actions', () => {
  for (const [args, pattern] of [
    [['task', 'done', 'T-0001'], /未知 task 子命令：done/],
    [['version', 'prompt'], /未知 version 子命令：prompt/],
    [['milestone', 'get'], /未知 milestone 子命令：get/],
  ]) {
    const result = run(args)
    assert.equal(result.status, 5, `${args.join(' ')}: ${result.stdout}${result.stderr}`)
    assert.match(result.stderr, pattern)
    assert.doesNotMatch(result.stderr, /已移除|请改用/)
  }
})
