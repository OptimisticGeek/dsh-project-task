/**
 * T-0324: create-batch — plan-import batch registration.
 *
 * Batch planning used to mean N× create (or hand-written JSONL) with no way
 * to reference not-yet-created tasks. Now a JSON (or md-with-json-fence) list
 * validates as a whole — unique keys, resolvable milestones (org v2: the stage
 * field is retired), parent/blocked-by refs (keys or existing ids, forward
 * refs allowed), no in-batch cycle — and commits in ONE transaction. Any
 * failure refuses the entire batch.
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
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-batch-'))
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
    env: { ...testEnv(), PTASK_SESSION: 'batch-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function writePlan(root, name, content) {
  const file = path.join(root, name)
  await writeFile(file, content, 'utf8')
  return file
}

test('create-batch: dry-run previews; commit creates keys→ids with parents/deps in one transaction', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    // org v2: milestones hang on a version; the batch plan resolves the
    // `milestone` field by code or unique milestone name.
    const version = json(root, ['version', 'create', 'v1.0.0', '--name', '批量版本', '--description', '目标/范围/验收口径', '--activate'])
    assert.equal(version.status, 0, version.stderr)
    const research = json(root, ['milestone', 'create', '--name', '调研', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(research.status, 0, research.stderr)
    const researchCode = research.data.milestone.code

    const planFile = await writePlan(root, 'plan.json', JSON.stringify([
      { key: 'A', title: '容器任务', priority: 'P0', milestone: '调研' },
      { key: 'B', title: '子任务', parent: 'A', blockedBy: ['A'] },
      { key: 'C', title: '后向依赖', blockedBy: ['B', 'A'], milestone: researchCode },
    ]))

    // Dry-run: full validation, no writes.
    const dry = json(root, ['create-batch', planFile, '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.equal(dry.data.plan.length, 3)
    assert.equal(dry.data.plan[0].key, 'A')
    assert.equal(dry.data.plan[0].milestoneName, '调研', 'milestone name resolved to its milestone')
    assert.equal(json(root, ['list']).data.total, 0, 'dry-run writes nothing')

    // Commit: one transaction, keys map to fresh ids.
    const done = json(root, ['create-batch', planFile])
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.data.created.length, 3)
    const [a, b, c] = done.data.created
    assert.equal(done.data.keyMap.A, a.id)
    assert.equal(done.data.keyMap.B, b.id)
    assert.equal(done.data.keyMap.C, c.id)
    assert.equal(b.parentId, a.id, 'forward parent key resolved')
    assert.deepEqual([...c.dependsOn].sort(), [a.id, b.id].sort(), 'both deps resolved')
    assert.equal(a.milestoneCode, researchCode)
    assert.equal(c.milestoneCode, researchCode, 'milestone by code accepted')

    // Batch tasks are open + pre-assigned (leaf tasks). Containers are
    // derived from children and never held (existing deriveParents semantics).
    const open = json(root, ['list', '--status', 'open'])
    assert.equal(open.data.total, 3)
    const holderOf = (id) => open.data.tasks.find((task) => task.id === id)?.holder
    assert.ok(holderOf(b.id), 'leaf task B pre-assigned to the caller')
    assert.ok(holderOf(c.id), 'leaf task C pre-assigned to the caller')
    assert.equal(holderOf(a.id), null, 'container A is derived, not held')
    const ready = json(root, ['ready', '--all'])
    assert.equal(ready.data.total, 0, 'container + blocked tasks are not ready')
  })
})

test('create-batch: any invalid entry refuses the whole batch (no partial writes)', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    const cases = [
      ['missing ref', JSON.stringify([{ key: 'A', title: '合法' }, { key: 'B', title: '坏依赖', blockedBy: ['MISSING'] }]), 3, /引用不存在：MISSING/],
      ['bad milestone', JSON.stringify([{ key: 'A', title: '合法' }, { key: 'B', title: '坏里程碑', milestone: '不存在的里程碑' }]), 5, /里程碑不存在/],
      ['retired stage field', JSON.stringify([{ key: 'A', title: '合法' }, { key: 'B', title: '坏字段', stage: '调研' }]), 5, /阶段层已随 org v2 退役/],
      ['bad priority', JSON.stringify([{ key: 'A', title: '合法', priority: 'P9' }]), 5, /优先级非法/],
      ['duplicate key', JSON.stringify([{ key: 'A', title: '一' }, { key: 'A', title: '二' }]), 5, /重复的临时 key/],
      ['missing title', JSON.stringify([{ key: 'A', title: '  ' }]), 5, /缺少 title/],
      ['in-batch cycle', JSON.stringify([{ key: 'A', title: '甲', blockedBy: ['C'] }, { key: 'B', title: '乙', blockedBy: ['A'] }, { key: 'C', title: '丙', blockedBy: ['B'] }]), 8, /批内依赖成环/],
    ]
    for (const [label, plan, exitCode, pattern] of cases) {
      const file = await writePlan(root, `bad-${label.replace(/\W/g, '')}.json`, plan)
      const result = run(root, ['create-batch', file, '--json'])
      assert.equal(result.status, exitCode, `${label}: ${result.stderr}`)
      const parsed = JSON.parse(result.stderr)
      assert.equal(parsed.ok, false, `${label}: error shape`)
      assert.match(parsed.message, pattern, `${label}: message`)
      assert.equal(result.stdout, '', `${label}: no success JSON on failure`)
      assert.equal(json(root, ['list']).data.total, 0, `${label}: nothing written`)
    }
  })
})

test('create-batch: md fence, {tasks:[…]} shape, existing-id refs and parse errors', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    // Markdown with a json fence.
    const mdFile = await writePlan(root, 'plan.md', '# 计划\n\n说明文字。\n\n```json\n[{ "key": "M", "title": "md 任务" }]\n```\n\n尾巴。\n')
    const mdDone = json(root, ['create-batch', mdFile, '--format', 'md'])
    assert.equal(mdDone.status, 0, mdDone.stderr)
    assert.equal(mdDone.data.created.length, 1)
    assert.equal(mdDone.data.created[0].title, 'md 任务')

    // {tasks:[…]} wrapper shape.
    const wrappedFile = await writePlan(root, 'wrapped.json', JSON.stringify({ tasks: [{ title: '包装形态' }] }))
    const wrapped = json(root, ['create-batch', wrappedFile])
    assert.equal(wrapped.status, 0, wrapped.stderr)
    assert.equal(wrapped.data.created.length, 1)

    // Existing task ids are valid refs.
    const existing = json(root, ['create', '--title', '已存在任务']).data.task.id
    const refFile = await writePlan(root, 'ref.json', JSON.stringify([{ key: 'X', title: '引用现有', blockedBy: [existing] }]))
    const refDone = json(root, ['create-batch', refFile])
    assert.equal(refDone.status, 0, refDone.stderr)
    assert.deepEqual(refDone.data.created[0].dependsOn, [existing])

    // Parse/shape/file errors.
    const badJson = await writePlan(root, 'broken.json', '{ not json')
    const broken = run(root, ['create-batch', badJson, '--json'])
    assert.equal(broken.status, 6)
    assert.equal(JSON.parse(broken.stderr).code, 'PARSE_ERROR')

    const mdWithoutFence = await writePlan(root, 'nofence.md', '# 只有文字\n- 没有 json 块\n')
    const noFence = run(root, ['create-batch', mdWithoutFence, '--format', 'md', '--json'])
    assert.equal(noFence.status, 5)
    assert.match(JSON.parse(noFence.stderr).message, /json 围栏块/)

    const missing = run(root, ['create-batch', path.join(root, 'nope.json'), '--json'])
    assert.equal(missing.status, 3)
    assert.match(JSON.parse(missing.stderr).message, /清单读取失败/)
  })
})
