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

test('real browser: overview, outcome and delivery each show at most five milestones ordered doing → open → blocked → done, with More revealing every milestone in that order', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-milestone-order')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const fixtures = {}
    const codes = {}
    // Deliberately create in a non-sorted order so creation order cannot pass.
    for (const [status, slot] of [
      ['done', 'old'], ['blocked', 'old'], ['open', 'old'], ['doing', 'old'],
      ['done', 'new'], ['blocked', 'new'], ['open', 'new'], ['doing', 'new'],
    ]) {
      const name = `里程碑-${status}-${slot}`
      const milestone = run(['milestone', 'create', '--name', name, '--stages', '任务'], `create ${name}`).milestone
      const stage = run(['milestone', 'list'], 'milestone list').stages.find((item) => item.milestoneCode === milestone.code && item.name === '任务').code
      const task = run(['create', '--title', `${name} 的任务`, '--priority', 'P1', '--stage', stage], `create task ${name}`).task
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
    await page.waitFor("document.querySelectorAll('.mrow').length === 5 && document.querySelector('.view-panel .ms-more')", { label: 'five milestones rendered with a More button' })
    const expectedCodes = [
      codes['doing:new'], codes['doing:old'],
      codes['open:new'], codes['open:old'],
      codes['blocked:new'], codes['blocked:old'],
      codes['done:new'], codes['done:old'],
    ]
    const readList = (selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => ({ code: node.textContent.split(' ')[0], state: node.closest('[class*="--"]')?.className || node.className }))`)
    const moreButton = (selector) => page.evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      return node ? { text: node.textContent, expanded: node.getAttribute('aria-expanded'), controls: node.getAttribute('aria-controls'), type: node.getAttribute('type') } : null;
    })()`)
    const expand = async (buttonSelector, rowSelector, expectedRows, expectedControls) => {
      await page.click(buttonSelector)
      await page.waitFor(`document.querySelectorAll(${JSON.stringify(rowSelector)}).length === ${expectedRows} && document.querySelector(${JSON.stringify(buttonSelector)})?.getAttribute('aria-expanded') === 'true' && document.querySelector(${JSON.stringify(buttonSelector)})?.getAttribute('aria-controls') === ${JSON.stringify(expectedControls)}`, { label: `${buttonSelector} reveals all milestones` })
    }

    // Overview: largest states first, newest update within a state, capped at five.
    const overview = await readList('.mrow .mname')
    assert.deepEqual(overview.map((item) => item.code), expectedCodes.slice(0, 5), 'overview: first five follow doing → open → blocked → done, newest updated first within each status')
    assert.deepEqual(overview.map((item) => item.state.match(/mrow--(doing|open|blocked|done)/)?.[1]), ['doing', 'doing', 'open', 'open', 'blocked'], 'first five: doing → open → blocked; completed milestones are pushed below them')
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '更多里程碑（余 3 个）', expanded: 'false', controls: 'msList-overview', type: 'button' }, 'overview shows a More control for the remaining milestones')
    const frontier = await page.evaluate("document.querySelector('.mrow--frontier .mname')?.textContent.split(' ')[0]")
    assert.equal(frontier, codes['doing:new'], 'current marker follows the sorted order (newest doing milestone)')
    assert.equal(await page.evaluate("document.querySelector('.mrow .mstate')?.textContent"), '进行中')

    await expand('.view-panel .ms-more', '.mrow', 8, 'msList-overview')
    assert.deepEqual((await readList('.mrow .mname')).map((item) => item.code), expectedCodes, 'More milestones reveals all eight in the required order')
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '收起里程碑', expanded: 'true', controls: 'msList-overview', type: 'button' })

    // A silent poll refresh while expanded must not fall back to five.
    const liveProgress = '里程碑展开后经过轮询刷新仍保留全部'
    run(['note', 'progress', fixtures['doing:new'].taskId, liveProgress], 'progress update while milestones are expanded')
    await page.waitFor(`document.querySelector('.view-panel .sec-now')?.innerText.includes(${JSON.stringify(liveProgress)})`, { label: 'overview refreshed by polling', timeout: 9000 })
    assert.equal((await readList('.mrow .mname')).length, 8, 'expanded milestone list survives a silent refresh')
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '收起里程碑', expanded: 'true', controls: 'msList-overview', type: 'button' })

    await page.click('.view-panel .ms-more')
    await page.waitFor("document.querySelectorAll('.mrow').length === 5 && document.querySelector('.view-panel .ms-more')?.getAttribute('aria-expanded') === 'false'", { label: 'overview milestones collapse back to five' })
    assert.deepEqual((await readList('.mrow .mname')).map((item) => item.code), expectedCodes.slice(0, 5), 'collapsing returns to the top five')
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '更多里程碑（余 3 个）', expanded: 'false', controls: 'msList-overview', type: 'button' })

    // Outcome: same five-item cap and state order; expanding reveals all.
    await page.click('#viewTab-outcome')
    await page.waitFor("document.querySelector('#viewTab-outcome')?.getAttribute('aria-selected') === 'true'", { label: 'outcome rendered' })
    await page.waitFor("document.querySelectorAll('.omile').length === 5 && document.querySelector('.sec-outcome-milestones .ms-more')", { label: 'outcome shows five milestones with More' })
    assert.deepEqual((await readList('.omile .mname')).map((item) => item.code), expectedCodes.slice(0, 5), 'outcome: first five follow the same milestone order')
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.omile-state')].map((node) => node.textContent)"), ['进行中', '进行中', '待开始', '待开始', '阻塞'])
    assert.deepEqual(await moreButton('.sec-outcome-milestones .ms-more'), { text: '更多里程碑（余 3 个）', expanded: 'false', controls: 'msList-outcome', type: 'button' })
    assert.ok((await page.evaluate("document.querySelector('#viewTab-outcome')?.textContent")).includes('结果'), 'outcome tab remains active')
    assert.equal(await page.evaluate("document.querySelector('.sec-outcome-milestones .sec-hint')?.textContent"), '2/8 个里程碑已达成', 'attainment count still covers every milestone, not only the first five')
    await expand('.sec-outcome-milestones .ms-more', '.omile', 8, 'msList-outcome')
    assert.deepEqual((await readList('.omile .mname')).map((item) => item.code), expectedCodes, 'outcome: More reveals all milestones in order')
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.omile-state')].map((node) => node.textContent)"), ['进行中', '进行中', '待开始', '待开始', '阻塞', '阻塞', '已完成', '已完成'])
    assert.deepEqual(await moreButton('.sec-outcome-milestones .ms-more'), { text: '收起里程碑', expanded: 'true', controls: 'msList-outcome', type: 'button' })

    // Delivery starts from its own five-item page even though outcome is expanded.
    await page.click('#viewTab-delivery')
    await page.waitFor("document.querySelector('#viewTab-delivery')?.getAttribute('aria-selected') === 'true'", { label: 'delivery rendered' })
    await page.waitFor("document.querySelectorAll('.dmile').length === 5 && document.querySelector('.sec-delivery-milestones .ms-more')", { label: 'delivery shows five milestones with More' })
    const delivery = await readList('.dmile .mname')
    assert.deepEqual(delivery.map((item) => item.code), expectedCodes.slice(0, 5), 'delivery: first five follow the same milestone order')
    assert.deepEqual(await moreButton('.sec-delivery-milestones .ms-more'), { text: '更多里程碑（余 3 个）', expanded: 'false', controls: 'msList-delivery', type: 'button' }, 'each perspective keeps its own milestone expansion state')
    assert.equal(await page.evaluate("document.querySelector('.sec-delivery-milestones .sec-hint')?.textContent"), '2/8 个里程碑已达成', 'delivery attainment count also covers every milestone')
    await expand('.sec-delivery-milestones .ms-more', '.dmile', 8, 'msList-delivery')
    assert.deepEqual((await readList('.dmile .mname')).map((item) => item.code), expectedCodes, 'delivery: More reveals all milestones in order')
    assert.deepEqual(await moreButton('.sec-delivery-milestones .ms-more'), { text: '收起里程碑', expanded: 'true', controls: 'msList-delivery', type: 'button' })

    // Outcome remembered its own expanded state; collapsing it is independent of delivery.
    await page.click('#viewTab-outcome')
    await page.waitFor("document.querySelector('#viewTab-outcome')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('.omile').length === 8", { label: 'outcome still expanded after returning' })
    await page.click('.sec-outcome-milestones .ms-more')
    await page.waitFor("document.querySelectorAll('.omile').length === 5 && document.querySelector('.sec-outcome-milestones .ms-more')?.getAttribute('aria-expanded') === 'false'", { label: 'outcome collapses back to five' })
    await page.click('#viewTab-delivery')
    await page.waitFor("document.querySelector('#viewTab-delivery')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('.dmile').length === 8", { label: 'delivery expansion is independent from outcome' })
    assert.deepEqual(await moreButton('.sec-delivery-milestones .ms-more'), { text: '收起里程碑', expanded: 'true', controls: 'msList-delivery', type: 'button' })

    // The five-item page and its More control stay readable at narrow sidebar
    // widths as well as wide screens, in every perspective that lists milestones.
    for (const width of [360, 760, 1200]) {
      await page.setViewport(width, 900)
      for (const [key, rowSelector, expectedRows, expectedMore] of [
        ['overview', '.mrow', 5, '更多里程碑（余 3 个）'],
        ['outcome', '.omile', 5, '更多里程碑（余 3 个）'],
        ['delivery', '.dmile', 8, '收起里程碑'],
      ]) {
        await page.click(`#viewTab-${key}`)
        await page.waitFor(`document.querySelector('#viewTab-${key}')?.getAttribute('aria-selected') === 'true'`, { label: `${key} selected at ${width}px` })
        const layout = await page.evaluate(`(() => {
          const button = document.querySelector('.view-panel .ms-more');
          const box = button ? button.getBoundingClientRect() : null;
          const rows = [...document.querySelectorAll('.view-panel ${rowSelector}')];
          const overflow = document.documentElement.scrollWidth - window.innerWidth;
          const rowOut = rows.filter((row) => { const rect = row.getBoundingClientRect(); return rect.left < -1 || rect.right > window.innerWidth + 1; }).length;
          return {
            overflow,
            rowOut,
            rows: rows.length,
            more: box ? { text: button.textContent, visible: box.width > 0 && box.height > 0, left: box.left, right: box.right } : null,
          };
        })()`)
        const where = `${key} at ${width}px`
        assert.ok(layout.overflow <= 0, `${where}: no horizontal page scroll`)
        assert.equal(layout.rowOut, 0, `${where}: milestone rows stay inside the viewport`)
        assert.equal(layout.rows, expectedRows, `${where}: milestone page size is preserved`)
        assert.ok(layout.more && layout.more.visible && layout.more.left >= -0.5 && layout.more.right <= width + 0.5, `${where}: milestone More control is fully visible`)
        assert.equal(layout.more.text, expectedMore, `${where}: More control keeps its label`)
      }
    }
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
