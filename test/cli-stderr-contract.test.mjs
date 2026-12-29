import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

test('--json errors keep stderr as exactly one JSON document on Node 22 (no SQLite ExperimentalWarning)', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-stderr-'))
  try {
    await mkdir(root, { recursive: true })
    const run = (args) =>
      spawnSync(process.execPath, [BIN, '--root', root, ...args], {
        cwd: root,
        env: testEnv({ PTASK_RECLAIM: '0' }),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
      })
    assert.equal(run(['init']).status, 0)
    const failed = run(['show', 'T-9999', '--json'])
    assert.notEqual(failed.status, 0)
    const lines = failed.stderr.split(/\r?\n/).filter((line) => line.trim())
    assert.equal(lines.length, 1, `stderr must be one JSON line, got: ${failed.stderr}`)
    assert.doesNotMatch(failed.stderr, /ExperimentalWarning|node:sqlite/)
    const parsed = JSON.parse(lines[0])
    assert.equal(parsed.ok, false)
    assert.equal(parsed.code, 'NOT_FOUND')
    assert.equal(failed.stdout.trim(), '', 'error output never leaks into stdout')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})