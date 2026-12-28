import test from 'node:test'
import assert from 'node:assert/strict'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

test('real browser: 82 ready tasks are shown through the Up next queue (five by default, 更多 discloses all) while the cockpit summarizes the current version without flat task lists', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-paging')
    const run = (args, label) => {
      const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label || args.join(' ')}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    // 82 ready tasks assigned to a real version milestone so they live in the
    // project scope (the demand pool is isolated on its own tab).
    run(['version', 'create', 'v1.0.0', '--name', '分页验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '分页里程碑', '--description', '分页验收', '--deliverable', '可验收交付物'], 'create milestone').milestone
    for (let index = 0; index < 82; index += 1) run(['create', '--title', `分页夹具任务 ${index}`, '--priority', 'P3', '--milestone', milestone.code], `create ${index}`)

    process.env.PTASK_DB_PATH = `${world.home}/.config/ptask/ptask.sqlite`
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 760, height: 900 })
    const page = await browser.newPage()
    await page.setViewport(360, 800)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.counts')", { label: 'page rendered' })

    const read = () => page.evaluate(`(() => {
      const more = document.querySelector('.view-panel .sec-next .list-more');
      return {
        sections: [...document.querySelectorAll('#viewPanel .sec-title')].map((node) => node.textContent),
        dashboard: document.querySelectorAll('.view-panel .sec-overview-dashboard .ov-card').length,
        statusCard: document.querySelectorAll('.view-panel .ov-card--status, .view-panel .ov-status, .view-panel .g1-ring').length,
        burnMeta: document.querySelector('.view-panel .ov-card--burndown .ov-card__meta')?.textContent || '',
        burnSvg: Boolean(document.querySelector('.view-panel .ov-card--burndown .ov-burn-svg')),
        milestoneBars: document.querySelectorAll('.view-panel .sec-overview-dashboard .ov-msbar').length,
        milestoneState: document.querySelector('.view-panel .sec-overview-dashboard .ov-msbar__state')?.textContent || '',
        milestoneFig: document.querySelector('.view-panel .sec-overview-dashboard .ov-msbar__fig')?.textContent || '',
        oldMilestoneList: document.querySelectorAll('.view-panel .sec-milestones .mrow, .view-panel .mlist').length,
        flatRows: document.querySelectorAll('.view-panel a.trow').length,
        embeddedTaskUi: document.querySelectorAll('.view-panel .mbody, .view-panel .mtoggle, .view-panel .mtask-list, .view-panel .ver-task').length,
        nextRows: document.querySelectorAll('.view-panel .sec-next a.next-row').length,
        nextTitles: [...document.querySelectorAll('.view-panel .sec-next a.next-row .next-title')].map((node) => node.textContent),
        more: more ? { text: more.textContent, expanded: more.getAttribute('aria-expanded'), controls: more.getAttribute('aria-controls') } : null,
        paging: Boolean(document.querySelector('.task-more, .more-toggle, .tl-more')),
        counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    let view = await read()
    assert.deepEqual(view.sections, ['当前版本驾驶舱', '接下来', '近期完成'], 'overview leads with the current-version cockpit, then the ready queue and recent completions')
    assert.equal(view.dashboard, 4, 'the cockpit renders its four graphic cards')
    assert.equal(view.statusCard, 0, 'the task mix chart is removed')
    assert.equal(view.burnMeta, '剩余 82/82')
    assert.equal(view.burnSvg, true, 'the burndown renders for the 82-task current version')
    assert.equal(view.milestoneBars, 1, 'the cockpit summarizes the current version milestone as one bar')
    assert.equal(view.milestoneState, '待开始')
    assert.equal(view.milestoneFig, '0/82 · 0%')
    assert.equal(view.oldMilestoneList, 0, 'the duplicated version milestone list is gone')
    assert.equal(view.flatRows, 0, 'the overview never renders a flat task table')
    assert.equal(view.embeddedTaskUi, 0, 'full task lists stay on the version page')
    assert.equal(view.nextRows, 5, 'the ready queue starts with five rows')
    assert.equal(view.nextTitles.every((title) => title.startsWith('分页夹具任务 ')), true)
    assert.deepEqual(view.more, { text: '更多接下来（余 77 条）', expanded: 'false', controls: 'nextList' })
    assert.equal(view.paging, false, 'old paging/timeline controls are gone')
    assert.match(view.counts, /82/, 'the counts line reflects all tasks')
    assert.ok(view.overflow <= 0, 'narrow layout has no horizontal overflow')
    await page.click('.view-panel .sec-next .list-more')
    await page.waitFor("document.querySelectorAll('.view-panel .sec-next a.next-row').length === 82 && document.querySelector('.view-panel .sec-next .list-more')?.getAttribute('aria-expanded') === 'true'", { label: 'Up next reveals all 82 ready tasks' })
    view = await read()
    assert.equal(view.nextRows, 82, 'More discloses all ready tasks through the queue, not through milestones')
    assert.equal(view.more.text, '收起接下来')
    assert.deepEqual(view.sections, ['当前版本驾驶舱', '接下来', '近期完成'])
    assert.equal(view.flatRows, 0)
    assert.equal(view.embeddedTaskUi, 0)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor("document.querySelector('.counts')", { label: 'progress view rendered' })
    view = await read()
    assert.deepEqual(view.sections, ['当前版本驾驶舱', '接下来', '近期完成'], 'legacy view=progress maps to the overview cockpit')
    assert.equal(view.milestoneBars, 1)
    assert.equal(view.flatRows, 0)
    assert.equal(view.embeddedTaskUi, 0)
    assert.ok(view.overflow <= 0, 'expanded queue still has no horizontal overflow')
    console.log(`PAGING rows=${view.nextRows} counts="${view.counts}"`)
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
