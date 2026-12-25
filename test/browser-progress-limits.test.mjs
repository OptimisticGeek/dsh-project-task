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

test('real browser: Doing now and milestone tasks cap at five per list; Up next stays only where milestones do not already carry the task list', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-limits')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const milestone = run(['milestone', 'create', '--name', '批量任务限量验收', '--stages', '任务'], 'create milestone').milestone
    const stage = run(['milestone', 'list'], 'list milestones').stages.find((item) => item.milestoneCode === milestone.code).code
    const create = (title, priority = 'P1') => run(['create', '--title', title, '--priority', priority, '--stage', stage], `create ${title}`).task.id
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
        unit: ids('.view-panel .mbody a.trow'),
        doingMore: button('.view-panel .sec-now .list-more'),
        nextMore: button('.view-panel .sec-next .list-more'),
        nextSection: !!document.querySelector('.view-panel .sec-next'),
        taskMore: button('.view-panel .mbody .list-more'),
        nowText: [...document.querySelectorAll('.view-panel .sec-now a.now-row')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    const clickMore = async (selector, expectedExpanded) => {
      await page.click(selector)
      await page.waitFor(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-expanded') === '${expectedExpanded}'`, { label: `${selector} expanded=${expectedExpanded}` })
    }

    let view = await state()
    assert.equal(view.view, 'overview')
    assert.equal(view.doing.length, 5, 'Doing now shows at most five rows by default')
    assert.ok(view.doing.every((id) => doing.includes(id)), 'Doing now only contains active tasks')
    assert.deepEqual(view.doingMore, { text: '更多正在做（余 2 条）', expanded: 'false', controls: 'nowList', type: 'button' })
    assert.equal(view.nextSection, false, 'overview relies on the milestone task list instead of repeating an Up next queue')
    assert.deepEqual(view.next, [], 'no Up next rows are rendered in overview')
    assert.equal(view.nextMore, null)
    assert.equal(view.unit.length, 5, 'the expanded milestone shows at most five tasks by default')
    assert.equal(view.taskMore.text, '更多任务（余 10 条）')
    assert.equal(view.taskMore.expanded, 'false')
    assert.equal(view.overflow, 0)

    // Expand the two task lists that overview still owns.
    await clickMore('.view-panel .sec-now .list-more', 'true')
    await clickMore('.view-panel .mbody .list-more', 'true')
    view = await state()
    assert.deepEqual(new Set(view.doing), new Set(doing), 'More in progress reveals all seven active tasks')
    assert.equal(view.doingMore.text, '收起正在做')
    assert.equal(view.nextSection, false, 'overview still has no duplicate Up next list after expanding')
    assert.ok([...doing, ...ready].every((id) => view.unit.includes(id)), 'the expanded milestone carries both active and ready tasks')
    assert.equal(view.unit.length, 15, 'More tasks reveals the full milestone list')
    assert.equal(view.taskMore.text, '收起任务')

    // Silent polling keeps every expanded list open and refreshes its content.
    const liveProgress = '轮询刷新后仍保留正在做与里程碑任务列表的展开状态'
    run(['note', 'progress', doing[0], liveProgress], 'progress update while lists are expanded')
    await page.waitFor(`[...document.querySelectorAll('.view-panel .sec-now a.now-row')].some((row) => row.innerText.includes(${JSON.stringify(liveProgress)}))`, { label: 'polling refreshes expanded Doing now', timeout: 9000 })
    view = await state()
    assert.equal(view.doing.length, 7)
    assert.equal(view.next.length, 0)
    assert.equal(view.unit.length, 15)
    assert.equal(view.doingMore.expanded, 'true')
    assert.equal(view.taskMore.expanded, 'true')

    // Delivery lens: Doing now and Up next each start from five again and can expand/collapse.
    await page.click('#viewTab-delivery')
    await page.waitFor("document.querySelector('#viewTab-delivery')?.getAttribute('aria-selected') === 'true'", { label: 'delivery lens selected' })
    view = await state()
    assert.equal(view.doing.length, 5, 'delivery Doing now starts from five')
    assert.equal(view.next.length, 5, 'delivery Up next starts from five')
    assert.equal(view.doingMore.text, '更多正在做（余 2 条）')
    assert.equal(view.nextMore.text, '更多接下来（余 3 条）')
    await clickMore('.view-panel .sec-now .list-more', 'true')
    await clickMore('.view-panel .sec-next .list-more', 'true')
    view = await state()
    assert.equal(view.doing.length, 7)
    assert.equal(view.next.length, 8)
    await clickMore('.view-panel .sec-now .list-more', 'false')
    await clickMore('.view-panel .sec-next .list-more', 'false')
    view = await state()
    assert.equal(view.doing.length, 5)
    assert.equal(view.next.length, 5)
    assert.equal(view.doingMore.text, '更多正在做（余 2 条）')

    // Execution lens also caps both at five (previously it showed up to twelve).
    await page.click('#viewTab-execution')
    await page.waitFor("document.querySelector('#viewTab-execution')?.getAttribute('aria-selected') === 'true'", { label: 'execution lens selected' })
    view = await state()
    assert.equal(view.doing.length, 5, 'execution Doing now starts from five')
    assert.equal(view.next.length, 5, 'execution Up next starts from five')
    assert.equal(view.doingMore.text, '更多正在做（余 2 条）')
    assert.equal(view.nextMore.text, '更多接下来（余 3 条）')
    await clickMore('.view-panel .sec-now .list-more', 'true')
    await clickMore('.view-panel .sec-next .list-more', 'true')
    view = await state()
    assert.equal(view.doing.length, 7)
    assert.equal(view.next.length, 8)
    assert.equal(view.doingMore.text, '收起正在做')
    assert.equal(view.nextMore.text, '收起接下来')

    // Coordination lens: its Up next / ready-to-pick-up section follows the same five-row rule.
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'coordination lens selected' })
    view = await state()
    assert.equal(view.doingMore, null, 'coordination uses owner cards rather than a Doing now list')
    assert.equal(view.next.length, 5, 'coordination Up next starts from five')
    assert.equal(view.nextMore.text, '更多接下来（余 3 条）')
    await clickMore('.view-panel .sec-next .list-more', 'true')
    view = await state()
    assert.equal(view.next.length, 8, 'coordination Up next can reveal all eight tasks')
    assert.equal(view.nextMore.text, '收起接下来')
    await clickMore('.view-panel .sec-next .list-more', 'false')
    view = await state()
    assert.equal(view.next.length, 5)

    // Returning to overview restores its own still-expanded lists; collapsing works per list.
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true'", { label: 'overview selected again' })
    view = await state()
    assert.equal(view.doing.length, 7, 'overview keeps its own expanded Doing now state')
    assert.equal(view.nextSection, false, 'overview never renders an Up next list')
    assert.equal(view.unit.length, 15, 'overview keeps its expanded milestone task list')
    await clickMore('.view-panel .sec-now .list-more', 'false')
    await clickMore('.view-panel .mbody .list-more', 'false')
    view = await state()
    assert.equal(view.doing.length, 5)
    assert.equal(view.unit.length, 5)
    assert.equal(view.doingMore.text, '更多正在做（余 2 条）')
    assert.equal(view.taskMore.text, '更多任务（余 10 条）')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
