import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { storeFor } from '../lib/store.js'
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

test('real browser: overview milestone progress shows every current-version milestone as a stacked bar ordered doing → open → blocked → done, with no More/collapse controls and surviving polling', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-milestone-order')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const fixtures = {}
    const codes = {}
    // org v2: milestones hang on a version (creation hard-gates on
    // --description 目标 + --deliverable 交付物); tasks attach directly to
    // milestones — the stage layer is retired (2026-12-28). All eight
    // milestones share one version so they render in a single grouped list.
    run(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    // Deliberately create in a non-sorted order so creation order cannot pass.
    for (const [status, slot] of [
      ['done', 'old'], ['blocked', 'old'], ['open', 'old'], ['doing', 'old'],
      ['done', 'new'], ['blocked', 'new'], ['open', 'new'], ['doing', 'new'],
    ]) {
      const name = `里程碑-${status}-${slot}`
      const milestone = run(['milestone', 'create', '--name', name, '--description', `${name}：验证排序口径`, '--deliverable', '可验收交付物'], `create ${name}`).milestone
      const task = run(['create', '--title', `${name} 的任务`, '--priority', 'P1', '--milestone', milestone.code], `create task ${name}`).task
      fixtures[`${status}:${slot}`] = { code: milestone.code, name, taskId: task.id }
      codes[`${status}:${slot}`] = milestone.code
    }
    for (const slot of ['old', 'new']) {
      for (const status of ['doing', 'blocked', 'done']) run(['start', fixtures[`${status}:${slot}`].taskId], `start ${status} ${slot}`)
    }
    for (const slot of ['old', 'new']) run(['block', fixtures[`blocked:${slot}`].taskId, '--reason', `等待确认 ${slot}`], `block ${slot}`)
    for (const slot of ['old', 'new']) run(['done', fixtures[`done:${slot}`].taskId, '--version', `v-${slot}`, '--evidence', `完成验证 ${slot}`], `done ${slot}`)

    // Older updates are intentionally interleaved across statuses; within each
    // status the `new` milestone must come first even though it was created later.
    const times = {
      'doing:new': '2026-12-25T10:00:00.000Z',
      'doing:old': '2026-12-25T03:00:00.000Z',
      'open:new': '2026-12-25T09:00:00.000Z',
      'open:old': '2026-12-25T04:00:00.000Z',
      'blocked:new': '2026-12-25T08:00:00.000Z',
      'blocked:old': '2026-12-25T05:00:00.000Z',
      'done:new': '2026-12-25T07:00:00.000Z',
      'done:old': '2026-12-25T06:00:00.000Z',
    }
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    await storeFor(root, CONFIG).mutate('milestone_order_fixture', 'tester', (board) => {
      for (const [key, at] of Object.entries(times)) {
        const fixture = fixtures[key]
        const task = board.tasks.find((item) => item.id === fixture.taskId)
        task.statusChangedAt = at
        task.updatedAt = at
        if (task.status === 'done' || task.doneAt) task.doneAt = at
      }
      return { changedTasks: Object.values(fixtures).map((item) => item.taskId) }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 880, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 900)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelectorAll('.sec-overview-dashboard .ov-msbar').length === 8 && document.querySelector('.view-panel .sec-next')", { label: 'all eight milestone progress bars rendered' })
    const expectedCodes = [
      codes['doing:new'], codes['doing:old'],
      codes['open:new'], codes['open:old'],
      codes['blocked:new'], codes['blocked:old'],
      codes['done:new'], codes['done:old'],
    ]
    const readList = (selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => ({
      code: node.dataset.milestone || '',
      state: (node.className.match(/ov-msbar--(doing|open|blocked|done)/) || [])[1] || '',
      stateText: node.querySelector('.ov-msbar__state')?.textContent || '',
      fig: node.querySelector('.ov-msbar__fig')?.textContent || '',
      accept: node.querySelector('.ov-msbar__accept')?.textContent || '',
    }))`)

    // 总览驾驶舱：全部 8 个里程碑直接以推进条形图呈现，不截断、无 More/折叠控件。
    const overview = await readList('.sec-overview-dashboard .ov-msbar')
    assert.deepEqual(overview.map((item) => item.code), expectedCodes, 'all eight bars follow doing → open → blocked → done, newest updated first within each status')
    assert.deepEqual(overview.map((item) => item.state), ['doing', 'doing', 'open', 'open', 'blocked', 'blocked', 'done', 'done'], 'bar tone follows the derived state order')
    assert.equal(overview[0].stateText, '进行中')
    assert.equal(overview[0].fig, '0/1 · 0%')
    assert.equal(overview[0].accept, '未验收')
    assert.equal(overview[7].stateText, '已完成')
    assert.equal(overview[7].fig, '1/1 · 100%')
    assert.equal(overview[7].accept, '待验收')
    assert.equal(await page.evaluate("document.querySelector('.ov-card--milestones .ov-card__meta')?.textContent"), '8 个里程碑')
    assert.equal(await page.evaluate("document.querySelectorAll('.ov-card--milestones .ov-legend__item').length"), 5)
    assert.equal(await page.evaluate("document.querySelectorAll('.view-panel .ms-more, .view-panel .mtoggle, .view-panel .mbody, .view-panel .mrow, .view-panel .sec-milestones').length"), 0, 'no More/collapse controls or legacy milestone rows remain')
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.sec-next') && document.querySelectorAll('.sec-overview-dashboard .ov-msbar').length === 8", { label: 'overview ready queue and bars' })
    assert.equal(await page.evaluate("document.querySelector('.sec-next')?.innerText.includes('里程碑-open-new 的任务')"), true, 'the ready task is carried by the Up next queue, not by the milestone card')

    // A silent poll refresh keeps all eight bars in the same order.
    const liveProgress = '里程碑推进图经过轮询刷新仍保留全部'
    run(['note', 'progress', fixtures['doing:new'].taskId, liveProgress], 'progress update while milestones are expanded')
    await page.waitFor(`document.querySelector('.view-panel .sec-now')?.innerText.includes(${JSON.stringify(liveProgress)})`, { label: 'overview refreshed by polling', timeout: 9000 })
    const polled = await readList('.sec-overview-dashboard .ov-msbar')
    assert.equal(polled.length, 8, 'all eight bars survive a silent refresh')
    assert.deepEqual(polled.map((item) => item.code), expectedCodes, 'polling keeps the bar order')

    // Coordination shows no cockpit at all.
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'coordination rendered' })
    assert.equal(await page.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.textContent"), '协作')
    assert.equal(await page.evaluate("Boolean(document.querySelector('#viewPanel .sec-overview-dashboard, #viewPanel .ov-card, #viewPanel .sec-milestones'))"), false, 'coordination does not repeat the overview cockpit')

    // The eight-bar progress card stays readable at narrow sidebar widths as well as wide screens.
    for (const width of [360, 760, 1200]) {
      await page.setViewport(width, 900)
      await page.click('#viewTab-overview')
      await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true'", { label: `overview selected at ${width}px` })
      const layout = await page.evaluate(`(() => {
        const rows = [...document.querySelectorAll('.sec-overview-dashboard .ov-msbar')];
        const card = document.querySelector('.ov-card--milestones');
        const dash = document.querySelector('.sec-overview-dashboard');
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        const rowOut = rows.filter((row) => { const rect = row.getBoundingClientRect(); return rect.left < -1 || rect.right > window.innerWidth + 1; }).length;
        return {
          overflow, rowOut, rows: rows.length,
          cardOverflow: card ? card.scrollWidth - card.clientWidth : null,
          dashOut: dash ? [...dash.querySelectorAll('.ov-card')].filter((el) => el.scrollWidth > el.clientWidth + 1).length : null,
          moreControls: document.querySelectorAll('.view-panel .ms-more, .view-panel .ov-msbar button').length,
        };
      })()`)
      const where = `progress at ${width}px`
      assert.ok(layout.overflow <= 0, `${where}: no horizontal page scroll`)
      assert.equal(layout.rowOut, 0, `${where}: milestone bars stay inside the viewport`)
      assert.equal(layout.rows, 8, `${where}: every milestone bar stays visible`)
      assert.ok(layout.cardOverflow <= 0, `${where}: milestone progress card never scrolls horizontally`)
      assert.equal(layout.dashOut, 0, `${where}: no cockpit card overflows`)
      assert.equal(layout.moreControls, 0, `${where}: no More/collapse control is needed`)
    }
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
