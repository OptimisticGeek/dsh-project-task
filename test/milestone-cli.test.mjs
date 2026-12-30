/**
 * CLI surface for the org v2 milestone acceptance gates: version creation,
 * the hard creation gates (--description 目标 + --deliverable 交付物), the
 * soft criteria warning, and `milestone update --status done` refusing
 * without --evidence (and --sign-off for user/customer modes).
 * Runs against a temporary ledger only.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'milestone-cli-test' }

function run(root, args, extra = {}) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...ENV, ...extra.env },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr }
}

const messageOf = (result) => `${result.stderr || ''}${result.data ? JSON.stringify(result.data) : ''}`

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-milestone-cli-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** org v2: milestones hang on a version; seed one active release train. */
function seedVersion(root) {
  const created = json(root, ['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'])
  assert.equal(created.status, 0, created.stderr)
  assert.equal(created.data.version.code, 'v1.0.0')
  assert.equal(created.data.activated, true)
  return created
}

test('milestone create enforces the goal/deliverable gates and surfaces the criteria warning', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    seedVersion(root)

    // Hard gate: missing --description (明确目标) is INVALID.
    const noGoal = json(root, ['milestone', 'create', '--name', '缺目标', '--deliverable', '交付物'])
    assert.equal(noGoal.status, 5)
    assert.match(messageOf(noGoal), /明确目标/)
    // Hard gate: missing --deliverable is INVALID.
    const noDeliverable = json(root, ['milestone', 'create', '--name', '缺交付物', '--description', '目标'])
    assert.equal(noDeliverable.status, 5)
    assert.match(messageOf(noDeliverable), /交付物/)

    // Soft gate: missing --criteria warns but never blocks.
    const warned = json(root, ['milestone', 'create', '--name', '无标准', '--description', '目标与范围', '--deliverable', '交付物Y'])
    assert.equal(warned.status, 0, warned.stderr)
    assert.match(warned.data.warning, /未填验收标准/)
    assert.match(warned.data.message, /⚠/)
    assert.equal(warned.data.milestone.versionCode, 'v1.0.0', 'the single active version owns the milestone')

    const full = json(root, [
      'milestone', 'create', '--name', '结构化',
      '--description', '目标与范围', '--criteria', '标准一,标准二', '--deliverable', '交付物X',
      '--accept-mode', 'user', '--reason', '合同阶段',
    ])
    assert.equal(full.status, 0, full.stderr)
    assert.equal(full.data.warning, '')
    assert.deepEqual(full.data.milestone.acceptanceCriteria, ['标准一', '标准二'])
    assert.equal(full.data.milestone.deliverable, '交付物X')
    assert.equal(full.data.milestone.acceptMode, 'user')
    assert.equal(full.data.milestone.reason, '合同阶段')

    const text = run(root, ['milestone', 'get', full.data.milestone.code])
    assert.match(text.stdout, /验收标准：标准一；标准二/)
    assert.match(text.stdout, /交付物：交付物X/)
    assert.match(text.stdout, /验收方式：用户签收/)
    assert.match(text.stdout, /创建理由：合同阶段/)
    assert.match(text.stdout, /版本：v1.0.0/, 'the version membership shows on the milestone page')

    const listed = json(root, ['milestone', 'list'])
    const row = listed.data.milestones.find((entry) => entry.code === full.data.milestone.code)
    assert.deepEqual(row.acceptanceCriteria, ['标准一', '标准二'])
    assert.equal(row.versionCode, 'v1.0.0')
  })
})

test('milestone update done is gated on evidence and sign-off', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    seedVersion(root)
    const created = json(root, ['milestone', 'create', '--name', '需验收', '--description', '目标', '--deliverable', '交付物', '--criteria', '标准一'])
    const code = created.data.milestone.code

    const noEvidence = json(root, ['milestone', 'update', code, '--status', 'done'])
    assert.equal(noEvidence.status, 5, `expected INVALID, got ${noEvidence.status}: ${noEvidence.stderr}`)
    assert.match(messageOf(noEvidence), /验收证据/)

    const closed = json(root, ['milestone', 'update', code, '--status', 'done', '--evidence', '真实交付物+验证方式'])
    assert.equal(closed.status, 0, closed.stderr)
    assert.equal(closed.data.milestone.status, 'done')
    assert.equal(closed.data.milestone.doneEvidence, '真实交付物+验证方式')
    assert.ok(closed.data.milestone.acceptedAt)

    // accept-mode user requires the sign-off record too.
    const userMs = json(root, ['milestone', 'create', '--name', '用户签收', '--description', '目标', '--deliverable', '交付物', '--accept-mode', 'user'])
    const userCode = userMs.data.milestone.code
    const noSign = json(root, ['milestone', 'update', userCode, '--status', 'done', '--evidence', '交付了'])
    assert.equal(noSign.status, 5)
    assert.match(messageOf(noSign), /签收凭证/)
    const signed = json(root, ['milestone', 'update', userCode, '--status', 'done', '--evidence', '交付了', '--sign-off', '老板 2026-12-26 确认通过'])
    assert.equal(signed.status, 0, signed.stderr)
    assert.equal(signed.data.milestone.status, 'done')
    assert.equal(signed.data.milestone.signOff, '老板 2026-12-26 确认通过')
  })
})

test('milestone update accepts the acceptance fields and version moves', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    seedVersion(root)
    const second = json(root, ['version', 'create', 'v1.1.0', '--name', '下一列', '--description', '目标/范围/验收口径'])
    assert.equal(second.status, 0, second.stderr)
    const created = json(root, ['milestone', 'create', '--name', '待补标准', '--description', '目标', '--deliverable', '交付物'])
    const code = created.data.milestone.code
    const updated = json(root, ['milestone', 'update', code, '--criteria', '标准A、标准B', '--deliverable', '交付物Y', '--reason', '新范围', '--version', 'v1.1.0'])
    assert.equal(updated.status, 0, updated.stderr)
    assert.deepEqual(updated.data.milestone.acceptanceCriteria, ['标准A', '标准B'])
    assert.equal(updated.data.milestone.deliverable, '交付物Y')
    assert.equal(updated.data.milestone.reason, '新范围')
    assert.equal(updated.data.milestone.versionCode, 'v1.1.0', 'moving between versions renumbers the label')

    const badMode = json(root, ['milestone', 'update', code, '--accept-mode', 'boss'])
    assert.equal(badMode.status, 5)
    assert.match(messageOf(badMode), /验收方式非法/)
  })
})

test('task done surfaces the awaiting-acceptance hint instead of just an archive prompt', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    seedVersion(root)
    const ms = json(root, ['milestone', 'create', '--name', '待验收里程碑', '--description', '目标', '--deliverable', '交付物', '--criteria', '标准一'])
    const milestoneCode = ms.data.milestone.code
    // org v2: tasks hang on the milestone directly — no stage layer.
    const task = json(root, ['create', '--title', '唯一任务', '--milestone', milestoneCode])
    const taskId = task.data.task.id
    assert.equal(task.data.task.milestoneCode, milestoneCode)

    assert.equal(run(root, ['start', taskId]).status, 0)
    const done = run(root, ['done', taskId, '--evidence', '交付物+验证', '--version', 'v1'])
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /进入待验收/)
    assert.match(done.stdout, /对照其 1 条验收标准/)
    assert.match(done.stdout, new RegExp(`milestone update ${milestoneCode} --status done --evidence`))
    // T-0539 retired the admin archive surface: the hint must point at the live
    // per-task archival form and must not name the removed admin command again.
    assert.match(done.stdout, /ptask task update <id> --archived/)
    assert.doesNotMatch(done.stdout, /admin archive-batch/)
  })
})