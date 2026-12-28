import test from 'node:test'
import assert from 'node:assert/strict'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

// 里程碑展示状态由其下任务推导：全部完成→已完成；有阻塞→阻塞；有进行中→进行中；
// 部分完成且无进行中→部分完成；其余→待开始。总览的里程碑推进图用分段条按任务
// 状态着色，分段宽度对应实际任务数占比。
test('real browser: milestone status is derived from its tasks (partial without doing is not in-progress)', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'milestone-status')
    const run = (args, label) => {
      const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label || args.join(' ')}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    // org v2: the milestone hangs on a version and creation hard-gates on
    // --description (目标) + --deliverable (交付物); tasks attach directly
    // to the milestone (the stage layer is retired, 2026-12-28).
    run(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const ms = run(['milestone', 'create', '--name', '推导验收', '--description', '验证里程碑状态由其任务推导', '--deliverable', '可验收交付物'], 'milestone').milestone
    const t1 = run(['create', '--title', '任务一', '--milestone', ms.code], 't1').task.id
    const t2 = run(['create', '--title', '任务二', '--milestone', ms.code], 't2').task.id

    process.env.PTASK_DB_PATH = `${world.home}/.config/ptask/ptask.sqlite`
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 760, height: 900 })
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor(`document.querySelector('.sec-overview-dashboard .ov-msbar')`, { label: 'milestone progress bar rendered' })

    const readBar = () => page.evaluate(`(() => {
      const row = document.querySelector('.sec-overview-dashboard .ov-msbar');
      if (!row) return null;
      return {
        state: row.querySelector('.ov-msbar__state')?.textContent || '',
        cls: row.className || '',
        fig: row.querySelector('.ov-msbar__fig')?.textContent || '',
        segs: [...row.querySelectorAll('.ov-msbar__seg')].map((seg) => ({ title: seg.title, width: seg.style.width, bg: seg.style.background })),
      };
    })()`)

    // 全未开始 → 待开始
    await page.waitFor(`document.querySelector('.sec-overview-dashboard .ov-msbar__state')?.textContent === '待开始'`, { label: 'all-open is not started', timeout: 9000 })
    let bar = await readBar()
    assert.match(bar.cls, /ov-msbar--open/)
    assert.equal(bar.fig, '0/2 · 0%')
    assert.deepEqual(bar.segs.map((seg) => seg.title), ['待开始 2'])

    // 部分完成（t1 完成、t2 未开始）且无进行中 → 部分完成，不再误判进行中
    run(['start', t1], 'start t1')
    run(['done', t1, '--version', 'v-test', '--evidence', 'ok'], 'done t1')
    await page.waitFor(`document.querySelector('.sec-overview-dashboard .ov-msbar__state')?.textContent === '部分完成'`, { label: 'partial without doing reads partial', timeout: 9000 })
    bar = await readBar()
    assert.match(bar.cls, /ov-msbar--partial/)
    assert.equal(bar.fig, '1/2 · 50%')
    assert.deepEqual(
      bar.segs,
      [
        { title: '已完成 1', width: '50%', bg: 'var(--green)' },
        { title: '待开始 1', width: '50%', bg: 'var(--amber)' },
      ],
      'segments carry the real status proportions (1 open + 1 done)',
    )

    // 有进行中 → 进行中
    run(['start', t2], 'start t2')
    await page.waitFor(`document.querySelector('.sec-overview-dashboard .ov-msbar__state')?.textContent === '进行中'`, { label: 'doing is in-progress', timeout: 9000 })
    bar = await readBar()
    assert.match(bar.cls, /ov-msbar--doing/)
    assert.deepEqual(bar.segs.map((seg) => seg.title), ['已完成 1', '进行中 1'])

    // 全部完成 → 已完成
    run(['done', t2, '--version', 'v-test', '--evidence', 'ok'], 'done t2')
    await page.waitFor(`document.querySelector('.sec-overview-dashboard .ov-msbar__state')?.textContent === '已完成'`, { label: 'all-done is done', timeout: 9000 })
    bar = await readBar()
    assert.match(bar.cls, /ov-msbar--done/)
    assert.equal(bar.fig, '2/2 · 100%')
    assert.deepEqual(bar.segs, [{ title: '已完成 2', width: '100%', bg: 'var(--green)' }])
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
