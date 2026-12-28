import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: Doing now and the ready queue each cap at five in overview, coordination offers its own five-item pick-up queue, milestones never carry tasks, and expanded lists survive polling', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-limits')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    // org v2: milestones hang on a version (creation hard-gates on
    // --description 目标 + --deliverable 交付物); tasks attach directly to
    // milestones — the stage layer is retired (2026-12-28).
    run(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '批量任务限量验收', '--description', '验证批量任务的队列限量', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const create = (title, priority = 'P1') => run(['create', '--title', title, '--priority', priority, '--milestone', milestone.code], `create ${title}`).task.id
    const doing = []
    for (let index = 1; index <= 7; index += 1) {
      const id = create(`正在做任务 ${index}`, 'P1')
      doing.push(id)
      run(['start', id], `start doing ${index}`)
    }
    const ready = []
    for (let index = 1; index <= 8; index += 1) {
      ready.push(create(`接下来任务 ${index}`, index <= 2 ? 'P0' : 'P1'))
    }
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 880, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 900)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: 'limited lists rendered' }).catch(async (error) => {
      const text = await page.evaluate("document.getElementById('errorTitle')?.textContent + ' ' + document.getElementById('errorText')?.textContent + ' | ' + document.body.innerText.slice(0, 500)")
      throw new Error(`${error.message}; page=${text}`)
    })

    const state = () => page.evaluate(`(() => {
      const ids = (selector) => [...document.querySelectorAll(selector)].map((row) => row.querySelector('.t-id')?.textContent || '');
      const button = (selector) => {
        const node = document.querySelector(selector);
        return node ? { text: node.textContent, expanded: node.getAttribute('aria-expanded'), controls: node.getAttribute('aria-controls'), type: node.getAttribute('type') } : null;
      };
      return {
        view: document.querySelector('.view-tab[aria-selected="true"]')?.id.replace('viewTab-', ''),
        doing: ids('.view-panel .sec-now a.now-row'),
        next: ids('.view-panel .sec-next a.next-row'),
        nextTitle: document.querySelector('.view-panel .sec-next .sec-title')?.textContent || '',
        unit: ids('.view-panel .mbody a.trow'),
        milestoneRows: document.querySelectorAll('.view-panel .sec-milestones .mrow').length,
        milestoneTaskUi: document.querySelectorAll('.view-panel .sec-milestones .mbody, .view-panel .sec-milestones .mtoggle, .view-panel .sec-milestones .mtask-list, .view-panel .mtask-list').length,
        doingMore: button('.view-panel .sec-now .list-more'),
        nextMore: button('.view-panel .sec-next .list-more'),
        nextSection: !!document.querySelector('.view-panel .sec-next'),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    const clickMore = async (selector, expectedExpanded) => {
      await page.click(selector)
      await page.waitFor(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-expanded') === '${expectedExpanded}'`, { label: `${selector} expanded=${expectedExpanded}` })
    }

    // Overview: action queues each start from five; milestone is one summary row.
    let view = await state()
    assert.equal(view.view, 'overview')
    assert.equal(view.doing.length, 5, 'Doing now shows at most five rows by default')
    assert.ok(view.doing.every((id) => doing.includes(id)), 'Doing now only contains active tasks')
    assert.deepEqual(view.doingMore, { text: '更多正在做（余 2 条）', expanded: 'false', controls: 'nowList', type: 'button' })
    assert.equal(view.nextSection, true, 'overview owns the ready queue now that milestones are summaries only')
    assert.equal(view.nextTitle, '接下来')
    assert.equal(view.next.length, 5, 'Up next shows at most five rows by default')
    assert.ok(view.next.every((id) => ready.includes(id)), 'Up next only contains ready tasks')
    assert.deepEqual(view.nextMore, { text: '更多接下来（余 3 条）', expanded: 'false', controls: 'nextList', type: 'button' })
    assert.equal(view.milestoneRows, 0, 'overview carries no milestone rows since T-0397')
    assert.equal(view.overflow, 0)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor("document.querySelector('.sec-milestones .mrow')", { label: 'milestone on progress view' })
    view = await state()
    assert.deepEqual(view.unit, doing.slice().reverse().slice(0, 5), 'the expanded milestone body lists tasks by status then last-update desc, capped at five')
    assert.equal(view.milestoneRows, 1)
    assert.ok(view.milestoneTaskUi > 0, 'the expanded milestone body exists (T-0367)')
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.view-panel .sec-now')", { label: 'back on overview' })
    view = await state()

    await clickMore('.view-panel .sec-now .list-more', 'true')
    await clickMore('.view-panel .sec-next .list-more', 'true')
    view = await state()
    assert.deepEqual(new Set(view.doing), new Set(doing), 'More in progress reveals all seven active tasks')
    assert.equal(view.doingMore.text, '收起正在做')
    assert.deepEqual(new Set(view.next), new Set(ready), 'More up next reveals all eight ready tasks')
    assert.equal(view.nextMore.text, '收起接下来')
    assert.equal(view.milestoneRows, 0, 'queue expansion never touches the milestone area on overview (T-0397)')

    // Silent polling keeps both expanded lists open and refreshes their content.
    const liveProgress = '轮询刷新后仍保留正在做与接下来列表的展开状态'
    run(['note', 'progress', doing[0], liveProgress], 'progress update while lists are expanded')
    await page.waitFor(`[...document.querySelectorAll('.view-panel .sec-now a.now-row')].some((row) => row.innerText.includes(${JSON.stringify(liveProgress)}))`, { label: 'polling refreshes expanded Doing now', timeout: 9000 })
    view = await state()
    assert.equal(view.doing.length, 7)
    assert.equal(view.next.length, 8)
    assert.equal(view.doingMore.expanded, 'true')
    assert.equal(view.nextMore.expanded, 'true')
    // T-0397: the milestone body lives on 进度; reloading there would drop the
    // overview expansion state asserted later in this test, so the polling
    // milestone-body check is covered by the 进度 block above instead.

    // Coordination: owner cards replace Doing now; handoff queue follows its own five-item page and wording.
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'coordination lens selected' })
    view = await state()
    assert.equal(view.doingMore, null, 'coordination uses owner cards rather than a Doing now list')
    assert.equal(view.doing.length, 0)
    assert.equal(view.nextTitle, '待接手')
    assert.equal(view.next.length, 5, 'coordination pick-up queue starts from five')
    assert.deepEqual(view.nextMore, { text: '更多待接手（余 3 条）', expanded: 'false', controls: 'nextList', type: 'button' })
    assert.deepEqual(view.milestoneRows, 0, 'coordination does not repeat milestones')
    await clickMore('.view-panel .sec-next .list-more', 'true')
    view = await state()
    assert.equal(view.next.length, 8, 'coordination pick-up queue can reveal all eight tasks')
    assert.equal(view.nextMore.text, '收起待接手')
    await clickMore('.view-panel .sec-next .list-more', 'false')
    view = await state()
    assert.equal(view.next.length, 5)

    // Returning to overview restores its own still-expanded queues; collapsing works per list.
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true'", { label: 'overview selected again' })
    view = await state()
    assert.equal(view.doing.length, 7, 'overview keeps its own expanded Doing now state')
    assert.equal(view.next.length, 8, 'overview keeps its own expanded Up next state')
    assert.equal(view.doingMore.expanded, 'true')
    assert.equal(view.nextMore.expanded, 'true')
    await clickMore('.view-panel .sec-now .list-more', 'false')
    await clickMore('.view-panel .sec-next .list-more', 'false')
    view = await state()
    assert.equal(view.doing.length, 5)
    assert.equal(view.next.length, 5)
    assert.equal(view.doingMore.text, '更多正在做（余 2 条）')
    assert.equal(view.nextMore.text, '更多接下来（余 3 条）')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
