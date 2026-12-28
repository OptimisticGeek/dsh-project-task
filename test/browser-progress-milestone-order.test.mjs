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

test('real browser: overview alone shows at most five milestone summary rows ordered doing → open → blocked → done, with More revealing every milestone and surviving polling', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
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
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor("document.querySelectorAll('.mrow').length === 5 && document.querySelector('.view-panel .ms-more')", { label: 'five milestone summaries rendered with a More button' })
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
    assert.deepEqual(overview.map((item) => item.code), expectedCodes.slice(0, 5), 'first five follow doing → open → blocked → done, newest updated first within each status')
    assert.deepEqual(overview.map((item) => item.state.match(/mrow--(doing|open|blocked|done)/)?.[1]), ['doing', 'doing', 'open', 'open', 'blocked'], 'first five: doing → open → blocked; completed milestones are pushed below them')
    // org v2: the milestone list is grouped per version, so the More control
    // points at the version-scoped list id (msList-<view>-<versionCode>).
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '更多里程碑（余 3 个）', expanded: 'false', controls: 'msList-progress-v1.0.0', type: 'button' }, 'overview shows a More control for the remaining milestones')
    const frontier = await page.evaluate("document.querySelector('.mrow--frontier .mname')?.textContent.split(' ')[0]")
    assert.equal(frontier, codes['doing:new'], 'current marker follows the sorted order (newest doing milestone)')
    assert.equal(await page.evaluate("document.querySelector('.mrow .mstate')?.textContent"), '进行中')
    assert.equal(await page.evaluate("document.querySelectorAll('.sec-milestones .mbody').length"), 3, 'within the five visible rows the doing pair and the blocked one expand by default; open and done stay collapsed (T-0367)')
    assert.equal(await page.evaluate("document.querySelectorAll('.sec-milestones .mtoggle').length"), 5, 'every visible milestone row carries a collapse toggle')
    assert.equal(await page.evaluate("/T-\\d{4}/.test(document.querySelector('.sec-milestones').innerText)"), true, 'expanded bodies list their task ids')
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.sec-next')", { label: 'overview ready queue' })
    assert.equal(await page.evaluate("document.querySelector('.sec-next')?.innerText.includes('里程碑-open-new 的任务')"), true, 'the ready task is carried by the Up next queue, not by the milestone card')
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor("document.querySelector('.sec-milestones .mrow')", { label: 'back on progress' })

    await expand('.view-panel .ms-more', '.mrow', 8, 'msList-progress-v1.0.0')
    assert.deepEqual((await readList('.mrow .mname')).map((item) => item.code), expectedCodes, 'More milestones reveals all eight in the required order')
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '收起里程碑', expanded: 'true', controls: 'msList-progress-v1.0.0', type: 'button' })
    assert.equal(await page.evaluate("document.querySelectorAll('.sec-milestones .mbody').length"), 4, 'revealing the remaining milestones expands the other doing/blocked bodies too')

    // A silent poll refresh while expanded must not fall back to five.
    const liveProgress = '里程碑展开后经过轮询刷新仍保留全部'
    run(['note', 'progress', fixtures['doing:new'].taskId, liveProgress], 'progress update while milestones are expanded')
    await page.click('#viewTab-overview')
    await page.waitFor(`document.querySelector('.view-panel .sec-now')?.innerText.includes(${JSON.stringify(liveProgress)})`, { label: 'overview refreshed by polling', timeout: 9000 })
    await page.click('#viewTab-progress')
    await page.waitFor("document.querySelectorAll('.view-panel .sec-milestones .mrow').length === 8", { label: 'expanded milestone list survives the refresh' })
    assert.equal((await readList('.mrow .mname')).length, 8, 'expanded milestone list survives a silent refresh')
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '收起里程碑', expanded: 'true', controls: 'msList-progress-v1.0.0', type: 'button' })

    await page.click('.view-panel .ms-more')
    await page.waitFor("document.querySelectorAll('.mrow').length === 5 && document.querySelector('.view-panel .ms-more')?.getAttribute('aria-expanded') === 'false'", { label: 'milestones collapse back to five' })
    assert.deepEqual((await readList('.mrow .mname')).map((item) => item.code), expectedCodes.slice(0, 5), 'collapsing returns to the top five')
    assert.deepEqual(await moreButton('.view-panel .ms-more'), { text: '更多里程碑（余 3 个）', expanded: 'false', controls: 'msList-progress-v1.0.0', type: 'button' })

    // Coordination shows no milestone panel at all.
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'coordination rendered' })
    assert.equal(await page.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.textContent"), '协作')
    assert.equal(await page.evaluate("Boolean(document.querySelector('#viewPanel .mrow, #viewPanel .sec-milestones'))"), false, 'coordination does not repeat milestone summaries')

    // The five-item page and its More control stay readable at narrow sidebar widths as well as wide screens.
    for (const width of [360, 760, 1200]) {
      await page.setViewport(width, 900)
      await page.click('#viewTab-progress')
      await page.waitFor("document.querySelector('#viewTab-progress')?.getAttribute('aria-selected') === 'true'", { label: `progress selected at ${width}px` })
      const layout = await page.evaluate(`(() => {
        const button = document.querySelector('.view-panel .ms-more');
        const box = button ? button.getBoundingClientRect() : null;
        const rows = [...document.querySelectorAll('.view-panel .mrow')];
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        const rowOut = rows.filter((row) => { const rect = row.getBoundingClientRect(); return rect.left < -1 || rect.right > window.innerWidth + 1; }).length;
        return { overflow, rowOut, rows: rows.length, more: box ? { text: button.textContent, visible: box.width > 0 && box.height > 0, left: box.left, right: box.right } : null };
      })()`)
      const where = `progress at ${width}px`
      assert.ok(layout.overflow <= 0, `${where}: no horizontal page scroll`)
      assert.equal(layout.rowOut, 0, `${where}: milestone rows stay inside the viewport`)
      assert.equal(layout.rows, 5, `${where}: milestone page size is preserved`)
      assert.ok(layout.more && layout.more.visible && layout.more.left >= -0.5 && layout.more.right <= width + 0.5, `${where}: milestone More control is fully visible`)
      assert.equal(layout.more.text, '更多里程碑（余 3 个）', `${where}: More control keeps its label`)
    }
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
