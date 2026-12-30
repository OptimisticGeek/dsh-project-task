/**
 * T-0519 / T-0523 / T-0524: final-state completion cleanup.
 *
 * - task complete never nudges milestone documents; only milestone acceptance does;
 * - evidence is the sole proof source (progress is never auto-copied from it);
 * - over-long evidence/progress only warn; --evidence-file stays the long channel;
 * - open loops close into an explicit leftover section, the body becomes the final
 *   result, and reopen archives the previous round instead of leaving stale text.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'completion-cleanup-test' }

function run(root, args, options = {}) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...ENV, ...(options.env || {}) },
    cwd: root,
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest, setup) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-completion-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    setup?.(root)
    await runTest(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function withVersion(root) {
  assert.equal(json(root, ['version', 'create', 'v0.1.0', '--name', '完成清理', '--description', '目标/范围/验收口径', '--activate']).status, 0)
  const ms = json(root, ['milestone', 'create', '--name', '完成清理里程碑', '--description', '目标', '--deliverable', '成果']).data.milestone
  return ms
}

function show(root, id) {
  return json(root, ['show', id, '--full']).data.task
}

test('complete keeps a caller final summary, closes openLoops into the body, and never copies evidence into progress', () =>
  withRoot(async (root) => {
    const ms = withVersion(root)
    const id = json(root, ['create', '--title', '最终结果任务', '--milestone', ms.code, '--notes', '做：实现 X；下一步：等待验证；验收：12/12 通过']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)
    assert.equal(json(root, ['note', 'decision', id, '沿用的方案']).status, 0)
    assert.equal(json(root, ['note', 'loop', id, '遗留风险 A：上线后观察']).status, 0)
    assert.equal(json(root, ['note', 'progress', id, '已完成 X；12/12 验证通过']).status, 0)
    const evidence = '验收证据：node --test 12/12 通过；交付文件已核对。'
    const done = json(root, ['done', id, '--evidence', evidence, '--version', 'v0.1.0'])
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.data.docHint, undefined, 'task complete emits no milestone-doc hint')

    const task = show(root, id)
    assert.equal(task.status, 'done')
    assert.equal(task.doneEvidence, evidence, 'evidence is stored once in doneEvidence')
    assert.equal(task.context.progress, '已完成 X；12/12 验证通过', 'caller final summary stays the progress')
    assert.equal(task.context.progress.includes(evidence), false, 'progress does not echo evidence')
    assert.deepEqual(task.context.openLoops, [], 'no unclosed loop remains on a done task')
    assert.ok(task.context.decisions.some((entry) => entry.text === '沿用的方案'), 'decisions stay as ledger history')
    assert.match(task.notes, /^## 最终结果\n\n已完成 X；12\/12 验证通过/)
    assert.match(task.notes, /## 遗留事项（完成时未关闭，已关闭并保留为遗留记录）/)
    assert.match(task.notes, /遗留风险 A：上线后观察/)
    assert.equal(task.notes.includes('下一步：等待验证'), false, 'stale planning prose is not kept as current body')
    assert.equal(task.notes.includes('做：实现 X'), false, 'old task brief is replaced by final state')

    // The Markdown task document carries the same final-state body for humans.
    const migrated = json(root, ['migrate', 'files'])
    assert.equal(migrated.status, 0, migrated.stderr)
    const file = path.join(root, 'docs', 'ptask', 'v0.1.0', ms.code, `${id}.md`)
    const doc = readFileSync(file, 'utf8')
    assert.match(doc, /## 最终结果/)
    assert.match(doc, /## 遗留事项/)
    assert.equal(doc.includes('下一步：等待验证'), false)
    const afterMigrate = show(root, id)
    assert.match(afterMigrate.notes, /^## 最终结果/, 'final body survives the Markdown round-trip')
    assert.deepEqual(afterMigrate.context.openLoops, [])
  }))

test('complete without progress keeps progress empty and clears legacy echo/stale progress', () =>
  withRoot(async (root) => {
    // 1) Plain completion: progress stays empty, evidence is not copied.
    const plain = json(root, ['create', '--title', '无进度任务']).data.task.id
    assert.equal(json(root, ['start', plain]).status, 0)
    const done = json(root, ['done', plain, '--evidence', '35/35 通过', '--version', 'v-plain'])
    assert.equal(done.status, 0, done.stderr)
    let task = show(root, plain)
    assert.equal(task.context.progress, null, 'progress is not auto-filled with 完成于 … evidence')
    assert.equal(task.doneEvidence, '35/35 通过')
    assert.match(task.notes, /^## 最终结果\n\n已完成交付；最终结果与验收记录见 doneEvidence。/)
    assert.equal(task.notes.includes('35/35 通过'), false, 'evidence stays single-source in doneEvidence')

    // 2) Legacy auto echo in progress is cleared while evidence remains authoritative.
    const echoed = json(root, ['create', '--title', '旧自动回显任务']).data.task.id
    assert.equal(json(root, ['start', echoed]).status, 0)
    assert.equal(json(root, ['note', 'progress', echoed, '完成于 2025-01-01T00:00:00.000Z：旧证据内容']).status, 0)
    const doneEcho = json(root, ['done', echoed, '--evidence', '旧证据内容', '--version', 'v-echo'])
    assert.equal(doneEcho.status, 0, doneEcho.stderr)
    assert.match(doneEcho.data.warning || '', /已清除 progress/)
    task = show(root, echoed)
    assert.equal(task.context.progress, null, 'legacy 完成于… evidence echo is removed')
    assert.equal(task.doneEvidence, '旧证据内容')

    // 3) Progress left over from an interrupted cycle is not presented as final result.
    const stale = json(root, ['create', '--title', '中断进度任务']).data.task.id
    assert.equal(json(root, ['start', stale]).status, 0)
    assert.equal(json(root, ['release', stale, '--note', '等客户确认']).status, 0)
    assert.equal(json(root, ['start', stale]).status, 0)
    const doneStale = json(root, ['done', stale, '--evidence', '最终验证通过', '--version', 'v-stale'])
    assert.equal(doneStale.status, 0, doneStale.stderr)
    task = show(root, stale)
    assert.equal(task.context.progress, null, '中断于… progress from the previous cycle is cleared')
    assert.match(task.notes, /最终结果与验收记录见 doneEvidence/)

    // Evidence gate still refuses an evidence-less completion.
    const refused = json(root, ['create', '--title', '无证据任务']).data.task.id
    assert.equal(json(root, ['start', refused]).status, 0)
    const blocked = json(root, ['done', refused, '--version', 'v-none'])
    assert.equal(blocked.status, 5)
    assert.match(blocked.stderr, /无交付证据/)
    assert.equal(show(root, refused).status, 'doing')
  }))

test('update --evidence clears an old automatic echo/duplicate but keeps a real final summary', () =>
  withRoot(async (root) => {
    const id = json(root, ['create', '--title', '补证据任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)
    assert.equal(json(root, ['done', id, '--evidence', '初版证据内容', '--version', 'v1']).status, 0)
    // Simulate a legacy done task whose progress still holds the auto echo.
    assert.equal(json(root, ['note', 'progress', id, '完成于 2025-01-01T00:00:00.000Z：初版证据内容']).status, 0)
    const updated = json(root, ['update', id, '--evidence', '补充验证：回归 266/266 通过。'])
    assert.equal(updated.status, 0, updated.stderr)
    assert.match(updated.data.warning || '', /已清除 progress/)
    let task = show(root, id)
    assert.equal(task.context.progress, null, 'stale echo is cleared when evidence is refreshed')
    assert.equal(task.doneEvidence, '补充验证：回归 266/266 通过。')

    // A genuine final-result summary is not evidence and survives an evidence refresh.
    const id2 = json(root, ['create', '--title', '摘要保留任务']).data.task.id
    assert.equal(json(root, ['start', id2]).status, 0)
    assert.equal(json(root, ['note', 'progress', id2, '已完成核心能力；测试全部通过']).status, 0)
    assert.equal(json(root, ['done', id2, '--evidence', '初版验证记录', '--version', 'v2']).status, 0)
    const refreshed = json(root, ['update', id2, '--evidence', '补充验证记录：全部通过'])
    assert.equal(refreshed.status, 0, refreshed.stderr)
    task = show(root, id2)
    assert.equal(task.context.progress, '已完成核心能力；测试全部通过', 'non-duplicate summary is kept')
    assert.equal(task.doneEvidence, '补充验证记录：全部通过')
  }))

test('long evidence and long progress only warn; --evidence-file remains the long channel', () =>
  withRoot(async (root) => {
    const id = json(root, ['create', '--title', '长内容任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)

    const longProgress = '进'.repeat(700)
    const progressText = run(root, ['note', 'progress', id, longProgress])
    assert.equal(progressText.status, 0, progressText.stderr)
    assert.match(progressText.stdout, /⚠/)
    assert.match(progressText.stdout, /600 字/)
    const progressJson = json(root, ['note', 'progress', id, longProgress])
    assert.equal(progressJson.status, 0)
    assert.match(progressJson.data.warning || '', /建议上限 600 字/)
    assert.equal(show(root, id).context.progress.length, 700, 'soft warning never truncates progress')

    const longEvidence = '证'.repeat(8_100)
    const done = json(root, ['done', id, '--evidence', longEvidence, '--version', 'v-long'])
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.data.warning || '', /建议上限 8000 字/)
    assert.match(done.data.warning || '', /--evidence-file/)
    assert.equal(show(root, id).doneEvidence, longEvidence, 'long evidence is stored intact')

    // The file channel accepts >8,000 chars (soft warning only, never a refusal).
    const id2 = json(root, ['create', '--title', '文件长证据任务']).data.task.id
    assert.equal(json(root, ['start', id2]).status, 0)
    const evidenceFile = path.join(root, 'long-evidence.txt')
    const fileContent = '文件证据：' + '长'.repeat(8_500)
    writeFileSync(evidenceFile, fileContent, 'utf8')
    const doneFile = json(root, ['done', id2, '--evidence-file', evidenceFile, '--version', 'v-file'])
    assert.equal(doneFile.status, 0, doneFile.stderr)
    assert.equal(show(root, id2).doneEvidence, fileContent)
    assert.match(doneFile.data.warning || '', /--evidence-file/)
  }))

test('reopen archives the previous round, clears final progress/body, and retains decisions', () =>
  withRoot(async (root) => {
    const ms = withVersion(root)
    const id = json(root, ['create', '--title', '重开清理任务', '--milestone', ms.code]).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)
    assert.equal(json(root, ['note', 'decision', id, '保持决策历史']).status, 0)
    assert.equal(json(root, ['note', 'loop', id, '旧未关闭项 B']).status, 0)
    assert.equal(json(root, ['note', 'progress', id, '上一轮最终摘要']).status, 0)
    assert.equal(json(root, ['done', id, '--evidence', '上一轮证据', '--version', 'v0.1.0']).status, 0)
    let task = show(root, id)
    assert.equal(task.context.progress, '上一轮最终摘要')
    assert.equal(task.notes.includes('旧未关闭项 B'), true)

    const reopened = json(root, ['reopen', id])
    assert.equal(reopened.status, 0, reopened.stderr)
    task = show(root, id)
    assert.equal(task.status, 'open')
    assert.equal(task.context.progress, null, 'old 完成于/最终摘要 progress does not linger')
    assert.equal(task.context.handoff, null)
    assert.equal(task.doneEvidence, null)
    assert.equal(task.notes.startsWith('## 最终结果'), false, 'previous final body is not shown as current')
    assert.match(task.notes, /重新打开/)
    assert.ok(task.context.decisions.some((entry) => entry.text === '保持决策历史'), 'earlier decisions are retained')
    const archived = task.context.decisions.find((entry) => entry.text.startsWith('[重新打开]'))
    assert.ok(archived, 'previous round is archived in decisions')
    assert.match(archived.text, /上一轮最终摘要/)
    assert.match(archived.text, /旧未关闭项 B/, 'leftover record from the previous final body is archived too')

    // The archived previous round survives the Markdown file round-trip too.
    assert.equal(json(root, ['migrate', 'files']).status, 0)
    task = show(root, id)
    assert.equal(task.status, 'open')
    assert.equal(task.context.progress, null)
    assert.ok(task.context.decisions.some((entry) => entry.text.startsWith('[重新打开]') && entry.text.includes('旧未关闭项 B')))
    assert.match(task.notes, /重新打开/)
  }))

test('parent auto-completion also closes openLoops and rewrites the body to final state', () =>
  withRoot(async (root) => {
    const parent = json(root, ['create', '--title', '父任务', '--notes', '等待子任务验证']).data.task.id
    const child = json(root, ['create', '--title', '子任务', '--parent', parent]).data.task.id
    assert.equal(json(root, ['note', 'loop', parent, '父任务遗留 C']).status, 0)
    assert.equal(json(root, ['start', child]).status, 0)
    const done = json(root, ['done', child, '--evidence', '子任务验收通过', '--version', 'v-child'])
    assert.equal(done.status, 0, done.stderr)
    const parentTask = show(root, parent)
    assert.equal(parentTask.status, 'done')
    assert.deepEqual(parentTask.context.openLoops, [], 'derived done parent keeps no open loops')
    assert.match(parentTask.notes, /^## 最终结果/)
    assert.match(parentTask.notes, /全部子任务已完成/)
    assert.match(parentTask.notes, /父任务遗留 C/)
    assert.equal(parentTask.notes.includes('等待子任务验证'), false, 'stale body is not left on a derived-done parent')
  }))
