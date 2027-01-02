/**
 * `--params-file` contract: JSON-document parameters merge with CLI flags (CLI wins),
 * validate against the command catalog, and fail loudly with file + field (or line/
 * column for syntax errors) — never partially execute.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
function run(root, args, extraEnv = {}) {
  const rootArgs = root ? ['--project', root] : []
  return spawnSync(process.execPath, [pickBin([...rootArgs, ...args]), ...rootArgs, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'params-file-test-session', PTASK_ACTOR: 'params-tester', ...extraEnv }),
  })
}
function json(root, args) {
  const result = run(root, [...args, '--json'])
  // Success payloads land on stdout; error payloads land on stderr (CLI convention).
  const raw = result.stdout && result.stdout.trim() ? result.stdout : result.stderr
  return { status: result.status, data: raw && raw.trim().startsWith('{') ? JSON.parse(raw) : null, stderr: result.stderr, stdout: result.stdout }
}
async function withSpaceDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ptask params dir-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-params-root-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
test('long payloads and criteria arrays travel through a params file in a spaced path', async () => {
  await withRoot(async (root) => {
    await withSpaceDir(async (dir) => {
      const file = path.join(dir, 'my params.json')
      const longTitle = '长标题'.repeat(40) + '（验收轮 20270101）'
      const longNotes = '备注：' + '验证要点与步骤说明。'.repeat(60)
      await writeFile(file, JSON.stringify({ title: longTitle, notes: longNotes, priority: 'P1' }), 'utf8')
      const created = json(root, ['task', 'create', '--params-file', file])
      assert.equal(created.status, 0, created.stderr)
      assert.equal(created.data.task.title, longTitle)
      assert.equal(created.data.task.notes, longNotes)
      assert.equal(created.data.task.priority, 'P1')
      const shown = json(root, ['task', 'show', created.data.task.id, '--full'])
      assert.equal(shown.data.task.title, longTitle)
     const msFile = path.join(dir, 'milestone params.json')
      const verFile = path.join(dir, 'version params.json')
      await writeFile(verFile, JSON.stringify({ code: 'v0.9.0', name: '探针版本', description: '目标/范围/验收', activate: true }), 'utf8')
      const ver = json(root, ['version', 'create', '--params-file', verFile])
      assert.equal(ver.status, 0, ver.stderr)
     await writeFile(msFile, JSON.stringify({
        name: '文件入参里程碑',
        description: '目标：' + '交付物说明。'.repeat(50),
        deliverable: '交付物：' + '清单。'.repeat(50),
        criteria: ['标准一：逐项核验', '标准二：对账缺失=0'],
      }), 'utf8')
      const ms = json(root, ['milestone', 'create', '--params-file', msFile, '--version', 'v0.9.0'])
      assert.equal(ms.status, 0, ms.stderr)
      const listed = json(root, ['milestone', 'list', '--json'])
      const milestone = listed.data.milestones.find((entry) => entry.name === '文件入参里程碑')
      assert.ok(milestone, '文件入参里程碑 created from params file')
      assert.equal(milestone.acceptanceCriteria.length, 2)
      assert.match(milestone.description, /交付物说明。交付物说明。/)
    })
  })
})
test('command-line flags win over the params file', async () => {
  await withRoot(async (root) => {
    await withSpaceDir(async (dir) => {
      const file = path.join(dir, 'p.json')
      await writeFile(file, JSON.stringify({ title: '文件标题' }), 'utf8')
      const result = run(root, ['task', 'create', '--params-file', file, '--title', '命令行标题'])
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stderr, /命令行同名参数优先/)
      assert.match(result.stdout, /命令行标题/)
      assert.doesNotMatch(result.stdout, /文件标题/)
    })
  })
})
test('missing params file fails with NOT_FOUND naming the path', async () => {
  await withRoot(async (root) => {
    await withSpaceDir(async (dir) => {
      const missing = path.join(dir, 'nope.json')
      const result = json(root, ['task', 'create', '--params-file', missing, '--title', 'x'])
      assert.equal(result.data.code, 'NOT_FOUND')
      assert.match(result.data.message, /参数文件不存在/)
      assert.ok(result.data.message.includes(missing))
    })
  })
})
test('invalid JSON reports the file and line/column', async () => {
  await withRoot(async (root) => {
    await withSpaceDir(async (dir) => {
      const file = path.join(dir, 'broken.json')
      await writeFile(file, '{\n  "title": "x",\n  "notes": }\n', 'utf8')
      const result = json(root, ['task', 'create', '--params-file', file])
      assert.equal(result.data.code, 'INVALID')
      assert.match(result.data.message, /参数文件 JSON 解析失败/)
      assert.ok(result.data.message.includes(file))
      assert.match(result.data.message, /第 3 行/)
    })
  })
})
test('unknown field names the field and lists available ones', async () => {
  await withRoot(async (root) => {
    await withSpaceDir(async (dir) => {
      const file = path.join(dir, 'typo.json')
      await writeFile(file, JSON.stringify({ titel: 'x' }), 'utf8')
      const result = json(root, ['task', 'create', '--params-file', file])
      assert.equal(result.data.code, 'INVALID')
      assert.match(result.data.message, /未知字段 "titel"/)
      assert.match(result.data.message, /可用字段/)
    })
  })
})
test('type mismatches name the field: boolean flag as string, object as value flag', async () => {
  await withRoot(async (root) => {
    await withSpaceDir(async (dir) => {
      const file = path.join(dir, 'types.json')
      await writeFile(file, JSON.stringify({ container: 'yes' }), 'utf8')
      const first = json(root, ['task', 'create', '--params-file', file])
      assert.equal(first.data.code, 'INVALID')
      assert.match(first.data.message, /字段类型不符 "container"/)
      assert.match(first.data.message, /期望布尔值/)
      await writeFile(file, JSON.stringify({ title: { deep: true } }), 'utf8')
      const second = json(root, ['task', 'create', '--params-file', file])
      assert.equal(second.data.code, 'INVALID')
      assert.match(second.data.message, /字段类型不符 "title"/)
    })
  })
})
test('a file missing a required field errors and creates nothing (no partial execution)', async () => {
  await withRoot(async (root) => {
    await withSpaceDir(async (dir) => {
      const file = path.join(dir, 'partial.json')
      await writeFile(file, JSON.stringify({ notes: '仅备注' }), 'utf8')
      const result = json(root, ['task', 'create', '--params-file', file])
      assert.equal(result.data.code, 'INVALID')
      assert.match(result.data.message, /--title/)
      const listed = json(root, ['task', 'list', '--json'])
      assert.equal(listed.data.tasks.length, 0)
    })
  })
})
test('params-file without a path errors instead of silently ignoring', async () => {
  await withRoot(async (root) => {
    const result = json(root, ['task', 'create', '--params-file', '--title', 'x'])
    assert.equal(result.data.code, 'INVALID')
    assert.match(result.data.message, /需要文件路径/)
  })
})
