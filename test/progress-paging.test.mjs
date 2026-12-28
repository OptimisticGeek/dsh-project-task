import test from 'node:test'
import assert from 'node:assert/strict'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

test('real browser: with no milestones the 82 ready tasks are shown through the Up next queue (five by default, 更多 discloses all) and never as a flat list under 里程碑', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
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
        milestoneRows: document.querySelectorAll('.view-panel .sec-milestones .mrow').length,
        milestoneNote: document.querySelector('.view-panel .sec-milestones .mnote')?.textContent || '',
        flatRows: document.querySelectorAll('.view-panel a.trow').length,
        embeddedTaskUi: document.querySelectorAll('.view-panel .sec-milestones a.trow, .view-panel .mbody, .view-panel .mtoggle, .view-panel .mtask-list').length,
        nextRows: document.querySelectorAll('.view-panel .sec-next a.next-row').length,
        nextTitles: [...document.querySelectorAll('.view-panel .sec-next a.next-row .next-title')].map((node) => node.textContent),
        more: more ? { text: more.textContent, expanded: more.getAttribute('aria-expanded'), controls: more.getAttribute('aria-controls') } : null,
        paging: Boolean(document.querySelector('.task-more, .more-toggle, .tl-more')),
        counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    let view = await read()
    assert.deepEqual(view.sections, ['接下来', '版本', '近期完成'], 'merged overview carries the ready queue plus delivery progress')
    assert.equal(view.milestoneRows, 1, 'the current version milestone is expanded in the merged overview')
    assert.equal(view.milestoneNote, '', 'there is a real milestone with tasks')
    assert.equal(view.flatRows, 5, 'the expanded milestone body pages at five task rows')
    assert.ok(view.embeddedTaskUi > 0)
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
    assert.deepEqual(view.sections, ['接下来', '版本', '近期完成'])
    assert.equal(view.flatRows, 5)
    assert.ok(view.embeddedTaskUi > 0)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor("document.querySelector('.counts')", { label: 'progress view rendered' })
    view = await read()
    assert.deepEqual(view.sections, ['接下来', '版本', '近期完成'], 'legacy view=progress maps to the merged overview')
    assert.equal(view.milestoneNote, '')
    assert.equal(view.milestoneRows, 1)
    assert.equal(view.flatRows, 5)
    assert.ok(view.embeddedTaskUi > 0)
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
