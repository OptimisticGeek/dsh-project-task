/**
 * T-0404: the 待你拍板 board triages as 等您拍板 → 逾期 → 其余 (longest
 * waiting first inside each rank), and each row is a read-first single line
 * with a single right-side action cluster (the options toggle lives in the
 * head line, the question clamps to one line with a hover tooltip).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const CARD = JSON.stringify({
  question: '接口改动走哪个方案？',
  options: [
    { label: '加字段', sendText: '同意按方案二（加字段）推进', recommended: true },
    { label: '新端点', sendText: '用方案三（新端点），注意补审计边界' },
  ],
})

test('real browser: awaiting-decision triage order and read-first single-line rows', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'decision-triage')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    assert.equal(runCli(world, root, ['version', 'create', 'v1.0.0', '--name', '决策验收', '--description', '目标/范围/验收口径', '--activate']).status, 0)
    const milestone = JSON.parse(runCli(world, root, ['milestone', 'create', '--name', '决策分诊', '--description', '决策分诊验收', '--deliverable', '可验收交付物', '--json']).stdout).milestone
    const blocked = (title, extra = []) => {
      const id = JSON.parse(runCli(world, root, ['create', '--title', title, '--milestone', milestone.code, '--json']).stdout).task.id
      assert.equal(runCli(world, root, ['start', id]).status, 0)
      assert.equal(runCli(world, root, ['block', id, '--reason', '需要处置决策', ...extra]).status, 0)
      return id
    }
    // Created in an order that contradicts the expected triage ranks so the
    // assertions prove the sort, not the creation order.
    const plainOld = blocked('丙·无卡无逾期（先建）')
    const plainNew = blocked('丁·无卡无逾期（后建）')
    const overdue = blocked('乙·复核已逾期', ['--waiting-on', 'tech', '--review-on', '2020-01-01'])
    const boss = blocked('甲·等您拍板', ['--waiting-on', 'boss', '--decision', CARD])

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 900, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(900, 900)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=decision`)
    await page.waitFor("document.querySelector('.sec-awaiting')", { label: 'awaiting-decision section' })

    const order = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-row .adec-id')).map((el) => el.textContent)`)
    assert.deepEqual(order, [boss, overdue, plainOld, plainNew], 'triage: 等您拍板 → 逾期 → 其余, longest waiting first inside each rank (T-0404)')

    const structure = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-row')).map((row) => ({
      toggleInHead: Boolean(row.querySelector('.adec-head > .adec-toggle')),
      toggleDirectChild: Boolean(row.querySelector('.adec-row > .adec-toggle')),
      headNowrap: getComputedStyle(row.querySelector('.adec-head')).flexWrap === 'nowrap',
      questionClamped: row.querySelector('.adec-question') ? getComputedStyle(row.querySelector('.adec-question')).webkitLineClamp === '1' : false,
      questionTitle: row.querySelector('.adec-question') ? (row.querySelector('.adec-question').title || '') : '',
    }))`)
    assert.equal(structure.length, 4)
    assert.ok(structure.every((row) => row.toggleInHead), 'the options toggle sits in the head right cluster (T-0404)')
    assert.ok(structure.every((row) => !row.toggleDirectChild), 'no standalone toggle line below the question (T-0404)')
    assert.ok(structure.every((row) => row.headNowrap), 'read cluster stays on one line (T-0404)')
    assert.ok(structure.every((row) => row.questionClamped), 'question clamps to one line (T-0404)')
    assert.ok(structure.every((row) => row.questionTitle.length > 0), 'question keeps full text on hover (T-0404)')

    // Options still collapse by default and expand per row (T-0394 regression).
    const collapsed = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-opts')).every((el) => el.hidden)`)
    assert.equal(collapsed, true, 'options collapsed by default (T-0394 regression)')
    await page.evaluate(`document.querySelector('.sec-awaiting .adec-row .adec-toggle').click()`)
    const expanded = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-opts')).filter((el) => !el.hidden).length`)
    assert.equal(expanded, 1, 'the clicked row expands alone (T-0394 regression)')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
