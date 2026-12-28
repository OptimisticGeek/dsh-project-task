import test from 'node:test'
import assert from 'node:assert/strict'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

// 总览的里程碑推进图：每个里程碑一行分段条，颜色按任务状态占比分段，行尾给出
// 完成数/状态/验收标记；不再展开任务清单（完整任务与文档在版本页）。
test('real browser: overview milestone progress renders one stacked bar per milestone with derived state and counts', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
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
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor(`document.querySelectorAll('.sec-overview-dashboard .ov-msbar').length === 2`, { label: 'two milestone bars' })

    const view = await page.evaluate(`(() => {
      const card = document.querySelector('.ov-card--milestones');
      return {
        rows: document.querySelectorAll('.sec-overview-dashboard .ov-msbar').length,
        states: [...document.querySelectorAll('.sec-overview-dashboard .ov-msbar')].map((row) => ({
          cls: row.className,
          name: row.querySelector('.ov-msbar__name')?.textContent || '',
          state: row.querySelector('.ov-msbar__state')?.textContent || '',
          fig: row.querySelector('.ov-msbar__fig')?.textContent || '',
          accept: row.querySelector('.ov-msbar__accept')?.textContent || '',
          segs: [...row.querySelectorAll('.ov-msbar__seg')].map((seg) => seg.title),
        })),
        legend: [...document.querySelectorAll('.ov-card--milestones .ov-legend__item')].map((item) => item.textContent),
        embeddedTasks: document.querySelectorAll('.sec-overview-dashboard .ver-task, .sec-overview-dashboard .trow, .sec-overview-dashboard .mbody').length,
        text: card ? card.innerText.replace(/\\s+/g, ' ') : '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    assert.equal(view.rows, 2, 'one bar per milestone in the current version')
    assert.deepEqual(view.states.map((row) => row.state), ['进行中', '进行中'], 'derived state comes from each milestone task')
    assert.ok(view.states.every((row) => /ov-msbar--doing/.test(row.cls)), 'bar tone follows the derived state')
    assert.ok(view.states.every((row) => row.fig === '0/1 · 0%'), 'each bar carries its completion figure')
    assert.ok(view.states.every((row) => row.accept === '未验收'), 'unaccepted milestones are marked as such')
    assert.deepEqual(view.states.flatMap((row) => row.segs), ['进行中 1', '进行中 1'], 'segments encode the doing task proportion')
    assert.ok(view.text.includes('阶段一') && view.text.includes('阶段二'), 'every milestone of the current version appears')
    assert.equal(view.legend.length, 5, 'legend explains the five status colours')
    assert.equal(view.embeddedTasks, 0, 'overview bars never embed full task lists (version page owns them)')
    assert.ok(view.overflow <= 0, 'narrow layout has no horizontal overflow')

    const empty = await browser.newPage()
    await empty.setViewport(760, 900)
    await empty.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(emptyProjectId)}`)
    await empty.waitFor(`document.body.innerText.includes('这个项目还没有任务')`, { label: 'empty project state' })
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
