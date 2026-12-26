/**
 * CLI surface for the T-0386 milestone acceptance gates: the new flags parse,
 * the soft creation warning surfaces, and `milestone update --status done`
 * refuses without --evidence (and --sign-off for user/customer modes).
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

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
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

test('milestone create surfaces the criteria warning and stores acceptance fields', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    const warned = json(root, ['milestone', 'create', '--name', '无标准'])
    assert.equal(warned.status, 0, warned.stderr)
    assert.match(warned.data.warning, /未填验收标准/)
    assert.match(warned.data.message, /⚠/)

    const full = json(root, [
      'milestone', 'create', '--name', '结构化',
      '--criteria', '标准一,标准二', '--deliverable', '交付物X',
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

    const listed = json(root, ['milestone', 'list'])
    const row = listed.data.milestones.find((entry) => entry.code === full.data.milestone.code)
    assert.deepEqual(row.acceptanceCriteria, ['标准一', '标准二'])
  })
})

test('milestone update done is gated on evidence and sign-off', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['milestone', 'create', '--name', '需验收', '--criteria', '标准一'])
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
    const userMs = json(root, ['milestone', 'create', '--name', '用户签收', '--accept-mode', 'user'])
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

test('milestone update accepts the new acceptance fields', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const created = json(root, ['milestone', 'create', '--name', '待补标准'])
    const code = created.data.milestone.code
    const updated = json(root, ['milestone', 'update', code, '--criteria', '标准A、标准B', '--deliverable', '交付物Y', '--reason', '新阶段'])
    assert.equal(updated.status, 0, updated.stderr)
    assert.deepEqual(updated.data.milestone.acceptanceCriteria, ['标准A', '标准B'])
    assert.equal(updated.data.milestone.deliverable, '交付物Y')
    assert.equal(updated.data.milestone.reason, '新阶段')

    const badMode = json(root, ['milestone', 'update', code, '--accept-mode', 'boss'])
    assert.equal(badMode.status, 5)
    assert.match(messageOf(badMode), /验收方式非法/)
  })
})

test('task done surfaces the awaiting-acceptance hint instead of just an archive prompt', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const ms = json(root, ['milestone', 'create', '--name', '待验收里程碑', '--criteria', '标准一'])
    const milestoneCode = ms.data.milestone.code
    const stage = json(root, ['stage', 'create', '--name', '实现', '--milestone', milestoneCode])
    const stageCode = stage.data.stage.code
    const task = json(root, ['create', '--title', '唯一任务', '--stage', stageCode])
    const taskId = task.data.task.id

    assert.equal(run(root, ['start', taskId]).status, 0)
    const done = run(root, ['done', taskId, '--evidence', '交付物+验证', '--version', 'v1'])
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /进入待验收/)
    assert.match(done.stdout, /对照其 1 条验收标准/)
    assert.match(done.stdout, new RegExp(`milestone update ${milestoneCode} --status done --evidence`))
    assert.match(done.stdout, /admin archive-batch --milestone/)
  })
})