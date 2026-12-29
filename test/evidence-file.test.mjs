/**
 * T-0326: done/update --evidence-file.
 *
 * Real doneEvidence ran to ~1000 chars inline; shell quoting and encoding
 * mangled long/multiline evidence. Now long evidence goes in a UTF-8 file
 * (BOM stripped, content verbatim including newlines), mutually exclusive
 * with --evidence, oversized content refused, unreadable file an error —
 * all validated before any ledger write.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-evidence-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: 'evidence-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('done --evidence-file stores file content verbatim (BOM stripped, newlines kept)', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '文件证据任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)
    const evidenceFile = path.join(root, 'evidence.txt')
    const content = '\uFEFF' + '改动：实现 X 并验证。\r\n验证：node --test 266/266 exit 0\r\n版本：v-test\r\n限制：无'
    await writeFile(evidenceFile, content, 'utf8')
    const done = json(root, ['done', id, '--evidence-file', evidenceFile, '--version', 'v-test'])
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.data.evidence, content.slice(1), 'BOM stripped, content (incl. CRLF) verbatim')
    const shown = json(root, ['show', id, '--full'])
    assert.equal(shown.data.task.doneEvidence, content.slice(1))
  })
})

test('mutual exclusion, unreadable file and oversized content refuse before any write', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '门禁任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)
    const evidenceFile = path.join(root, 'evidence.txt')
    await writeFile(evidenceFile, 'ok evidence', 'utf8')

    // Both flags → INVALID, task untouched.
    const both = run(root, ['done', id, '--evidence', 'inline', '--evidence-file', evidenceFile, '--version', 'v1', '--json'])
    assert.equal(both.status, 5)
    assert.match(JSON.parse(both.stderr).message, /互斥/)
    assert.equal(json(root, ['show', id]).data.task.status, 'doing')

    // Unreadable file → NOT_FOUND, task untouched.
    const missing = run(root, ['done', id, '--evidence-file', path.join(root, 'nope.txt'), '--version', 'v1', '--json'])
    assert.equal(missing.status, 3)
    assert.match(JSON.parse(missing.stderr).message, /读取失败/)
    assert.equal(json(root, ['show', id]).data.task.status, 'doing')

    // Oversized → INVALID, task untouched.
    const bigFile = path.join(root, 'big.txt')
    await writeFile(bigFile, 'x'.repeat(50_001), 'utf8')
    const big = run(root, ['done', id, '--evidence-file', bigFile, '--version', 'v1', '--json'])
    assert.equal(big.status, 5)
    assert.match(JSON.parse(big.stderr).message, /超过/)
    assert.equal(json(root, ['show', id]).data.task.status, 'doing')

    // Empty file = no evidence → the done gate applies (not a silent pass).
    const emptyFile = path.join(root, 'empty.txt')
    await writeFile(emptyFile, '', 'utf8')
    const empty = run(root, ['done', id, '--evidence-file', emptyFile, '--version', 'v1', '--json'])
    assert.equal(empty.status, 5)
    assert.match(JSON.parse(empty.stderr).message, /无交付证据/)
    assert.equal(json(root, ['show', id]).data.task.status, 'doing')
  })
})

test('update --evidence-file refreshes a done task evidence', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '补证据任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)
    assert.equal(json(root, ['done', id, '--evidence', '初版证据', '--version', 'v1']).status, 0)
    const evidenceFile = path.join(root, 'evidence2.txt')
    await writeFile(evidenceFile, '补充验证：回归 266/266 通过。', 'utf8')
    const updated = json(root, ['update', id, '--evidence-file', evidenceFile])
    assert.equal(updated.status, 0, updated.stderr)
    assert.equal(json(root, ['show', id, '--full']).data.task.doneEvidence, '补充验证：回归 266/266 通过。')

    // Mutual exclusion on update too.
    const both = run(root, ['update', id, '--evidence', 'x', '--evidence-file', evidenceFile])
    assert.equal(both.status, 5)
    assert.match(both.stderr, /互斥/)
  })
})