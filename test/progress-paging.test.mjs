import test from 'node:test'
import assert from 'node:assert/strict'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

test('real browser: task lists render without paging; the folded 更多 discloses all tasks', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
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
    // 82 tasks: above the 80-task limit, so the timeline pages at 60 rows.
    for (let index = 0; index < 82; index += 1) run(['create', '--title', `分页夹具任务 ${index}`, '--priority', 'P3'], `create ${index}`)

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

    const view = await page.evaluate(`(() => ({
      rows: document.querySelectorAll('a.trow').length,
      paging: Boolean(document.querySelector('.task-more')),
      moreToggle: Boolean(document.querySelector('.more-toggle')),
      tlMore: Boolean(document.querySelector('.tl-more')),
      counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '',
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }))()`)
    assert.equal(view.rows, 82, 'with no milestones the page falls back to a single-column list of every active task')
    assert.equal(view.paging, false, 'the old paging disclosure control is gone')
    assert.equal(view.moreToggle, false, 'the 更多 block is removed in the simplified page')
    assert.equal(view.tlMore, false, 'no timeline load-more control')
    assert.match(view.counts, /82/, 'the counts line reflects all tasks')
    assert.ok(view.overflow <= 0, 'narrow layout has no horizontal overflow')
    console.log(`PAGING rows=${view.rows} counts="${view.counts}"`)
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})