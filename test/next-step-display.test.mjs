/**
 * T-0544: close-line wording + next-step display improvements.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { progressNextStep } from '../lib/model.js'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const NL = String.fromCharCode(10)

function run(root, args, extraEnv = {}) {
  return spawnSync(process.execPath, [pickBin(args), "--root", root, ...args], {
    cwd: root, encoding: "utf8", windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: "t0544-session", PTASK_RECLAIM: "0", ...extraEnv },
  })
}

function json(root, args, extraEnv = {}) {
  const result = run(root, [...args, "--json"], extraEnv)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ptask-t0544-"))
  try { await run(root, ["init"]); await runTest(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('progressNextStep unit: explicit marker wins, otherwise null', () => {
  assert.equal(progressNextStep('做完了 A。下一步：验证 B 并部署 C。'), '下一步：验证 B 并部署 C。')
  assert.equal(progressNextStep(['进度：一半', '下一步: 收尾', '备注'].join(NL)), '下一步：收尾')
  assert.equal(progressNextStep('普通进度，没有标记'), null)
  assert.equal(progressNextStep('下一步：'), null)
  const long = 'A'.repeat(120)
  const clipped = progressNextStep('下一步：' + long)
  assert.ok(clipped.length <= 84, `clipped length ${clipped.length}`)
})

test('start brief and show brief surface the explicit next-step section', async () => {
  await withRoot(async (root) => {
    json(root, ['task', 'create', '--title', 'T0544 任务', '--priority', 'P1'])
    const noted = json(root, ['task', 'note', 'T-0001', '--kind', 'progress', '核心开发完成，测试全绿。下一步：READY 验证→视频部署→URL 暴露。'])
    assert.equal(noted.status, 0, noted.stderr)
    const started = json(root, ['task', 'start', 'T-0001'])
    assert.equal(started.status, 0, started.stderr)
    assert.equal(started.data.brief.nextStep, '下一步：READY 验证→视频部署→URL 暴露。')
    const shown = run(root, ['task', 'show', 'T-0001'])
    assert.equal(shown.status, 0, shown.stderr)
    assert.ok(shown.stdout.indexOf('下一步：READY 验证→视频部署→URL 暴露。') >= 0, shown.stdout)
  })
})

test('next-step fallback shows the progress tail, not the head', async () => {
  await withRoot(async (root) => {
    json(root, ['task', 'create', '--title', 'T0544 回退任务', '--priority', 'P2'])
    const progress = '头部内容HEADMARKER' + 'X'.repeat(80) + '尾部内容TAILMARKER'
    json(root, ['task', 'note', 'T-0001', '--kind', 'progress', progress])
    const started = json(root, ['task', 'start', 'T-0001'])
    assert.equal(started.status, 0, started.stderr)
    assert.ok(started.data.brief.nextStep.indexOf('从已有进度继续') >= 0, 'no-marker progress keeps the fallback phrasing')
    const shown = run(root, ['task', 'show', 'T-0001'])
    const nextLine = shown.stdout.split(NL).find((l) => l.indexOf('下一步：') >= 0) || ''
    assert.ok(nextLine.indexOf('尾部内容TAILMARKER') >= 0, 'tail expected in: ' + nextLine)
    assert.ok(nextLine.indexOf('HEADMARKER') < 0, 'head must not appear in the fallback')
  })
})

test('status close line points at blocked items and overdue reviews', async () => {
  await withRoot(async (root) => {
    json(root, ['task', 'create', '--title', 'T0544 拍板任务', '--priority', 'P1'])
    json(root, ['task', 'start', 'T-0001'])
    json(root, ['task', 'block', 'T-0001', '--reason', '待老板拍板范围', '--waiting-on', 'boss', '--review-on', '2020-01-01'])
    const status = run(root, ['status'])
    assert.equal(status.status, 0, status.stderr)
    assert.ok(status.stdout.indexOf('条 blocked 待拍板') >= 0, status.stdout)
    assert.ok(status.stdout.indexOf('复核已逾期') >= 0, status.stdout)
  })
})

test('status close line stays plain when nothing is blocked', async () => {
  await withRoot(async (root) => {
    const status = run(root, ['status'])
    assert.equal(status.status, 0, status.stderr)
    assert.ok(status.stdout.indexOf('收口：台账已清零') >= 0, status.stdout)
    assert.ok(status.stdout.indexOf('待拍板') < 0, 'no blocked pointer on a clean board')
  })
})
