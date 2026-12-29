/**
 * R11 (continuous loop): `admin export --format xlsx|html` were exposed by the
 * CLI but had no test coverage (json/md were covered by transfer-json-schema /
 * state tests). These pin the two untested formats:
 *
 * - xlsx must be a valid spreadsheet (zip container) that reads back to the
 *   same tasks — a real round-trip through xlsx-reader, not just a magic check.
 * - html must be a real, complete document carrying the task data.
 *
 * Read-only with respect to the ledger: these only assert export output.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readXlsxRows } from '../lib/xlsx-reader.js'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-export-'))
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
    env: { ...testEnv(), PTASK_SESSION: 'export-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('R11: admin export xlsx produces a valid spreadsheet that reads back to the same tasks', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    assert.equal(json(root, ['create', '--title', '导出往返任务甲']).status, 0)
    assert.equal(json(root, ['create', '--title', '导出往返任务乙']).status, 0)

    const exported = json(root, ['admin', 'export', '--format', 'xlsx'])
    assert.equal(exported.status, 0, exported.stderr)
    assert.equal(exported.data.format, 'xlsx')
    assert.match(exported.data.contentType, /spreadsheetml\.sheet/)
    assert.ok(exported.data.path.endsWith('.xlsx'), 'writes an .xlsx file')

    const buffer = await readFile(exported.data.path)
    // xlsx is a ZIP container: PK\x03\x04 magic. A corrupt/empty export fails here.
    assert.equal(buffer.slice(0, 4).toString('hex'), '504b0304', 'xlsx must be a valid zip container')
    assert.ok(buffer.length > 1000, 'xlsx carries real content, not a stub')

    // Round-trip: the exported spreadsheet reads back to the same tasks.
    const rows = readXlsxRows(buffer)
    assert.equal(rows.length, 2, 'both active tasks exported')
    const titles = rows.map((row) => row['标题'])
    assert.ok(titles.includes('导出往返任务甲'), `task 甲 present (got: ${titles.join(', ')})`)
    assert.ok(titles.includes('导出往返任务乙'), 'task 乙 present')
    const rowA = rows.find((row) => row['标题'] === '导出往返任务甲')
    assert.equal(rowA['ID'], 'T-0001', 'task id round-trips')
    assert.equal(rowA['状态'], '未开始', 'open status round-trips')
  })
})

test('R11: admin export html produces a complete document carrying the task data', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    assert.equal(json(root, ['create', '--title', 'HTML 导出验收任务']).status, 0)

    const exported = json(root, ['admin', 'export', '--format', 'html'])
    assert.equal(exported.status, 0, exported.stderr)
    assert.equal(exported.data.format, 'html')
    assert.match(exported.data.contentType, /text\/html/)

    const html = await readFile(exported.data.path, 'utf8')
    assert.match(html, /^<!doctype html>/i, 'starts with a doctype')
    assert.match(html, /<\/html>\s*$/i, 'is a complete document (closing html tag)')
    assert.ok(html.includes('HTML 导出验收任务'), 'carries the task title')
    assert.ok(html.includes('T-0001'), 'carries the task id')
  })
})