/**
 * T-0427: the additive 「图表」 view on /progress. Verifies the charts view
 * renders its minimal card set with aligned bar rows, that the shared chart
 * primitive also powers the detail overview donut (same-source rendering), and
 * that existing views keep working (additive-only constraint).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return result.stdout
}

test('real browser: progress charts view renders the minimal set with aligned rows and shared donut', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-charts-view')
    const created = JSON.parse(ok(runCli(world, root, ['milestone', 'create', '--name', '图表验收', '--stages', '开发', '--by', 'tester', '--json']), 'milestone create')).milestone
    const stage = JSON.parse(ok(runCli(world, root, ['milestone', 'list', '--json']), 'milestone list')).stages.find((item) => item.milestoneCode === created.code).code
    const task = (title) => JSON.parse(ok(runCli(world, root, ['create', '--title', title, '--priority', 'P1', '--stage', stage, '--by', 'tester', '--json']), `create ${title}`)).task.id
    const done = task('已交付')
    const doing = task('推进中')
    const blocked = task('阻塞待拍板')
    ok(runCli(world, root, ['start', done, '--by', 'tester']), 'start done')
    ok(runCli(world, root, ['done', done, '--version', 'v1.0.0', '--evidence', '已验证', '--by', 'tester']), 'done')
    ok(runCli(world, root, ['start', doing, '--by', 'tester']), 'start doing')
    ok(runCli(world, root, ['start', blocked, '--by', 'tester']), 'start blocked')
    ok(runCli(world, root, ['block', blocked, '--reason', '等上游收口', '--waiting-on', 'boss', '--by', 'tester']), 'block')

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const [projectId] = Object.keys((await readRegistry(world)).projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 1280, height: 1200, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1280, 1200)

    // --- charts view ---
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=charts`)
    await page.waitFor("document.querySelector('.chart-card')", { label: 'charts view cards' })
    const charts = await page.evaluate(`(() => ({
      tabs: document.querySelectorAll('.view-tab').length,
      cards: document.querySelectorAll('.chart-card').length,
      burnupLines: document.querySelectorAll('.chart-card:nth-child(1) svg polyline').length,
      commitRows: document.querySelectorAll('.chart-card:nth-child(2) .chart-rowline').length,
      moduleRows: document.querySelectorAll('.chart-card:nth-child(3) .chart-row').length,
      labelTrack: (() => {
        const row = document.querySelector('.chart-card:nth-child(3) .chart-row')
        if (!row) return null
        return getComputedStyle(row).gridTemplateColumns.split(' ')[0]
      })(),
      msOptions: document.querySelectorAll('.chart-card:nth-child(4) select option').length,
      msLines: document.querySelectorAll('.chart-card:nth-child(4) svg polyline').length,
    }))()`)
    assert.equal(charts.tabs, 6, 'existing five views plus the additive charts view')
    assert.equal(charts.cards, 4, 'minimal set: burn-up, commitment window, module residual, milestone burn-down')
    assert.equal(charts.burnupLines, 3, 'burn-up draws committed/done/remaining')
    assert.equal(charts.commitRows, 3, 'commitment summary covers 7/14/30-day windows')
    assert.ok(charts.moduleRows >= 1, 'module residual rows render for residual work')
    assert.ok(charts.labelTrack && charts.labelTrack.endsWith('px'), `label column is fixed width, got ${charts.labelTrack}`)
    assert.ok(charts.msOptions >= 1 && charts.msLines === 3, 'milestone burn-down selector + three lines')

    // --- payload carries createdAt for the committed line ---
    const payload = await page.evaluate(`fetch('/api/progress?id=${encodeURIComponent(projectId)}').then((r) => r.json()).then((d) => ({
      hasCreatedAt: (d.tasks || []).every((t) => 'createdAt' in t),
    }))`)
    assert.equal(payload.hasCreatedAt, true, 'progress API projects createdAt (additive field)')

    // --- existing views untouched ---
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.view-panel')", { label: 'overview panel' })
    const overview = await page.evaluate(`(() => ({
      hero: Boolean(document.querySelector('.hero')),
      tabs: document.querySelectorAll('.view-tab').length,
    }))()`)
    assert.equal(overview.hero, true, 'overview hero still renders')
    assert.equal(overview.tabs, 6, 'tab bar intact with the additive view')

    // --- shared donut primitive powers the detail overview ---
    await page.goto(`http://127.0.0.1:${port}/detail?id=${encodeURIComponent(projectId)}#overview`)
    await page.waitFor("document.querySelector('.g1-ring')", { label: 'shared donut on overview' })
    const donut = await page.evaluate(`(() => ({
      ring: Boolean(document.querySelector('.g1-ring')),
      legend: document.querySelectorAll('.g1-legend__item').length,
    }))()`)
    assert.equal(donut.ring, true, 'overview donut renders from charts.shared.js')
    assert.equal(donut.legend, 5, 'donut legend keeps five entries')

    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=charts`)
    await page.waitFor("document.querySelector('.chart-card')", { label: 'charts view again' })
    await page.screenshot('docs/assets/charts-demo/progress-charts-view.png')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})