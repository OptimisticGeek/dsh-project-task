/**
 * R12 (continuous loop): the symmetric complement to R11's export coverage.
 * `admin import-file` had an end-to-end test only for JSON
 * (transfer-json-schema.test.mjs); the markdown and xlsx import paths were
 * untested even though the CLI exposes them (format auto-detected from the
 * extension). These round-trip a real export back into a fresh project, verify
 * the tasks land, and — for xlsx — confirm a re-import dedupes.
 *
 * Everything runs in throwaway temp ledgers; nothing else is touched.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'import-test-session' }

const created = []
async function makeProject(prefix) {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix))
  created.push(root)
  const r = spawnSync(process.execPath, [BIN, '--root', root, 'init'], { cwd: root, encoding: 'utf8', windowsHide: true, env: ENV })
  assert.equal(r.status, 0, r.stderr)
  return root
}

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env: ENV })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr }
}

function titles(root) {
  const listed = json(root, ['task', 'list', '--all', '--json'])
  assert.equal(listed.status, 0, listed.stderr)
  return (listed.data.tasks || []).map((task) => task.title)
}

test.afterEach(async () => {
  while (created.length) await rm(created.pop(), { recursive: true, force: true })
})

test('R12: admin import-file round-trips a markdown export back into tasks', async () => {
  const source = await makeProject('ptask-import-md-src-')
  assert.equal(json(source, ['create', '--title', 'MD 导入往返甲']).status, 0)
  assert.equal(json(source, ['create', '--title', 'MD 导入往返乙']).status, 0)
  const exported = json(source, ['admin', 'export', '--format', 'md'])
  assert.equal(exported.status, 0, exported.stderr)

  const target = await makeProject('ptask-import-md-dst-')
  await writeFile(path.join(target, 'in.md'), await readFile(exported.data.path))
  const imported = json(target, ['admin', 'import-file', 'in.md'])
  assert.equal(imported.status, 0, imported.stderr)
  assert.equal(imported.data.ok, true, 'markdown import succeeds')
  assert.equal(imported.data.imported, 2, 'both rows imported')

  const landed = titles(target)
  assert.ok(landed.includes('MD 导入往返甲'), `md import lands task 甲 (got: ${landed.join(', ')})`)
  assert.ok(landed.includes('MD 导入往返乙'), 'md import lands task 乙')
})

test('R12: admin import-file round-trips an xlsx export and dedupes a re-import', async () => {
  const source = await makeProject('ptask-import-xl-src-')
  assert.equal(json(source, ['create', '--title', 'XLSX 导入往返甲']).status, 0)
  assert.equal(json(source, ['create', '--title', 'XLSX 导入往返乙']).status, 0)
  const exported = json(source, ['admin', 'export', '--format', 'xlsx'])
  assert.equal(exported.status, 0, exported.stderr)

  const target = await makeProject('ptask-import-xl-dst-')
  await writeFile(path.join(target, 'in.xlsx'), await readFile(exported.data.path))
  const imported = json(target, ['admin', 'import-file', 'in.xlsx'])
  assert.equal(imported.status, 0, imported.stderr)
  assert.equal(imported.data.ok, true, 'xlsx import succeeds')
  assert.equal(imported.data.imported, 2, 'both rows imported')

  const landed = titles(target)
  assert.ok(landed.includes('XLSX 导入往返甲'), 'xlsx import lands task 甲')
  assert.ok(landed.includes('XLSX 导入往返乙'), 'xlsx import lands task 乙')

  // Re-importing the same file must not duplicate tasks (match by id/title).
  const again = json(target, ['admin', 'import-file', 'in.xlsx'])
  assert.equal(again.status, 0, again.stderr)
  assert.equal(titles(target).length, 2, 're-import dedupes — still exactly 2 tasks')
})