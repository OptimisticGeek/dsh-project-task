/**
 * T-0327 UI projection: the progress page's blocker list (卡点) shows the
 * structured waiting info — who/what is waited on (waiting-on chip), the
 * review date with overdue emphasis, and the owner in the row tooltip — so
 * the boss view shows the blocker's shape instead of only free text. Legacy
 * blocked tasks (no blockMeta) render exactly as before (no chip).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: blocker rows show structured waiting info; legacy rows unchanged', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-blocked-waiting')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const past = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
    run(['version', 'create', 'v1.0.0', '--name', '阻塞等待验收', '--description', '目标/范围/验收口径', '--activate'])
    const milestone = run(['milestone', 'create', '--name', '阻塞等待', '--description', '阻塞等待验收', '--deliverable', '可验收交付物']).milestone

    const clientTask = run(['create', '--title', '等客户确认口径', '--priority', 'P1', '--milestone', milestone.code]).task.id
    run(['start', clientTask])
    run(['block', clientTask, '--reason', '等客户确认交付口径', '--waiting-on', 'client', '--owner', '小王', '--review-on', past])

    const bossTask = run(['create', '--title', '等老板拍板预算', '--priority', 'P1', '--milestone', milestone.code]).task.id
    run(['start', bossTask])
    run(['block', bossTask, '--reason', '等老板拍板预算', '--waiting-on', 'boss', '--review-on', future])

    const legacyTask = run(['create', '--title', '旧式阻塞无结构', '--priority', 'P2', '--milestone', milestone.code]).task.id
    run(['start', legacyTask])
    run(['block', legacyTask, '--reason', '等环境恢复'])

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const url = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 880, height: 886, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 886)
    await page.goto(url)
    await page.waitFor("document.querySelector('.view-panel') && document.querySelector('.counts')", { label: 'progress page rendered' })
    // T-0406: the overview no longer carries the blockers list — every stuck
    // item lives on the 拍板 tab as a decision card (信息只出现一次).
    const overviewHasBlockers = await page.evaluate("[...document.querySelectorAll('.sec-title')].some((n) => n.textContent === '卡点')")
    assert.equal(overviewHasBlockers, false, 'overview drops the 卡点 section (T-0406)')
    await page.click('#viewTab-decision')
    await page.waitFor("document.querySelector('#viewTab-decision')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('.sec-awaiting .adec-row').length >= 3", { label: 'decision cards rendered' })

    const rows = await page.evaluate(`(() => {
      const cards = [...document.querySelectorAll('.sec-awaiting .adec-row')];
      return cards.map((row) => ({
        id: row.querySelector('.adec-id')?.textContent,
        text: row.textContent,
        waiting: row.querySelector('.adec-waiting')?.textContent || null,
        review: row.querySelector('.adec-review')?.textContent || null,
        reviewOverdue: Boolean(row.querySelector('.adec-review--overdue')),
        hasOptions: Boolean(row.querySelector('.adec-opt')),
        defaultFirst: Boolean(row.querySelector('.adec-opt--def')),
      }));
    })()`)
    assert.equal(rows.length, 3, 'all three blocked tasks surface on the 拍板 tab (T-0405/0406)')
    assert.equal(rows[0].id, bossTask, 'boss-waiting items sort to the top (T-0405)')
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))

    // Structured rows: waiting chip + review date; the past review is overdue.
    assert.equal(byId[clientTask].waiting, '等待：客户')
    assert.match(byId[clientTask].review, new RegExp(`复核 ${past}`))
    assert.equal(byId[clientTask].reviewOverdue, true)
    assert.match(byId[clientTask].text, /等客户确认交付口径/)

    assert.equal(byId[bossTask].waiting, '等待：老板/决策')
    assert.match(byId[bossTask].review, new RegExp(`复核 ${future}`))
    assert.equal(byId[bossTask].reviewOverdue, false)

    // Legacy blocked task: no chip, reason text still shown (compatibility).
    assert.equal(byId[legacyTask].waiting, null)
    assert.equal(byId[legacyTask].review, null)
    assert.match(byId[legacyTask].text, /等环境恢复/)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
