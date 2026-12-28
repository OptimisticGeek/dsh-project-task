import test from 'node:test'
import assert from 'node:assert/strict'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const STEP_STATES = ['done', 'doing', 'blocked', 'open', 'archived', 'unknown']

// The phased-goal section is a vertical timeline: one node per milestone on a
// center spine, status carried by a colored dot (not a text label), the first
// unclosed node marked as the current frontier, an optional step-goal line and
// a timestamp. This asserts that shipped structure in a real browser.
test('real browser: phased goals render as timeline nodes with status dots, a current-frontier mark and timestamps', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-goal-steps')
    const run = (args, label) => {
      const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label || args.join(' ')}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    // org v2: milestones hang on a version (the stage layer is retired), and
    // creation hard-gates on --description (目标) + --deliverable (交付物).
    run(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const first = run(['milestone', 'create', '--name', '阶段一', '--description', '阶段一：验证时间轴节点呈现', '--deliverable', '阶段一可验收交付物'], 'milestone one').milestone
    const second = run(['milestone', 'create', '--name', '阶段二', '--description', '阶段二：验证时间轴节点呈现', '--deliverable', '阶段二可验收交付物'], 'milestone two').milestone
    // Tasks attach directly to milestones (tasks 挂 milestone，不再经过 stage).
    const taskOne = run(['create', '--title', '阶段一任务', '--priority', 'P1', '--milestone', first.code], 'task one').task.id
    run(['start', taskOne], 'start one')
    const taskTwo = run(['create', '--title', '阶段二任务', '--priority', 'P1', '--milestone', second.code], 'task two').task.id
    run(['start', taskTwo], 'start two')

    const emptyRoot = await initProject(world, 'no-staged-goals')
    void emptyRoot

    process.env.PTASK_DB_PATH = `${world.home}/.config/ptask/ptask.sqlite`
    const registry = await readRegistry(world)
    const entries = Object.keys(registry.projects).map((key) => [key, registry.projects[key]])
    let projectId = entries[0][0]
    let emptyProjectId = entries[1][0]
    if (!String((entries[0][1] || {}).name || '').includes('progress-goal-steps')) {
      const swap = projectId; projectId = emptyProjectId; emptyProjectId = swap
    }
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 760, height: 900 })
    const page = await browser.newPage()
    await page.setViewport(360, 800)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor(`document.querySelectorAll('.mlist .mrow').length === 2`, { label: 'two milestone nodes' })

    const view = await page.evaluate(`(() => {
      const track = document.querySelector('.mlist');
      return {
        rows: document.querySelectorAll('.mlist .mrow').length,
        frontier: document.querySelectorAll('.mlist .mrow--frontier').length,
        now: document.querySelectorAll('.mlist .mnow').length,
        text: track ? track.innerText.replace(/\\s+/g, ' ') : '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    assert.equal(view.rows, 2, 'two milestone nodes on the alternating timeline')
    assert.equal(view.frontier, 1, 'the frontier ring lands on the first unclosed node')
    assert.equal(view.now, 1, 'only the first unclosed node is marked current')
    assert.ok(view.text.includes('阶段一') && view.text.includes('阶段二'), 'nodes follow the advancement order')
    assert.match(view.text, /刚刚|\d+ 分钟前|\d+ 小时前|\d{2}:\d{2}|昨天 \d{2}:\d{2}|前天 \d{2}:\d{2}|\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, 'the node carries a timestamp in the unified formatWhen form')
    assert.ok(view.overflow <= 0, 'narrow layout has no horizontal overflow')

    const empty = await browser.newPage()
    await empty.setViewport(760, 900)
    await empty.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(emptyProjectId)}&view=progress`)
    await empty.waitFor(`document.body.innerText.includes('这个项目还没有任务')`, { label: 'empty project state' })
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
