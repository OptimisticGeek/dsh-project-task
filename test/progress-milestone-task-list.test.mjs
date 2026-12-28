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

// T-0367：总览里程碑区恢复任务清单。固定排序=状态组（进行中→未开始→阻塞→已完成），
// 同组内按最后更新时间倒序；默认 5 条 + “更多任务”展开；有进行中/阻塞或前沿的里程碑
// 默认展开，其余（如全完成）默认收起。创建顺序刻意与期望展示顺序不同，id 顺序不能蒙混过关。
test('real browser: milestone bodies list tasks by status then last-update desc with five-row cap, More and collapse controls', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-milestone-task-list')
    const run = (args, label) => {
      const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label || args.join(' ')}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    // org v2: milestones hang on a version (creation hard-gates on
    // --description 目标 + --deliverable 交付物); tasks attach directly to
    // milestones — the stage layer is retired (2026-12-28).
    run(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const first = run(['milestone', 'create', '--name', '任务清单验收', '--description', '验证里程碑任务清单排序与限量', '--deliverable', '可验收交付物'], 'milestone 1').milestone
    const ids = {}
    for (const [key, title] of [
      ['openOld', '较早的未开始任务'],
      ['openNew', '较新的未开始任务'],
      ['doing', '正在进行中的任务'],
      ['blocked', '被阻塞的任务'],
      ['doneOld', '最早完成的任务'],
      ['doneMid', '中间完成的任务'],
      ['doneNew', '最近完成的任务'],
    ]) {
      ids[key] = run(['create', '--title', title, '--milestone', first.code], `create ${key}`).task.id
    }
    // 第二个里程碑全完成：排序垫底且默认收起，用来验证“非前沿非活跃不展开”。
    const second = run(['milestone', 'create', '--name', '收起里程碑', '--description', '验证非活跃里程碑默认收起', '--deliverable', '可验收交付物'], 'milestone 2').milestone
    const collapseTask = run(['create', '--title', '收起里程碑里的任务', '--milestone', second.code], 'create collapseOnly').task.id

    run(['start', ids.doing], 'start doing')
    run(['start', ids.blocked], 'start blocked')
    run(['block', ids.blocked, '--reason', '等待外部确认'], 'block')
    for (const key of ['doneOld', 'doneMid', 'doneNew']) {
      run(['start', ids[key]], `start ${key}`)
      run(['done', ids[key], '--version', 'v-list', '--evidence', `${key} 已完成`], `done ${key}`)
    }
    run(['start', collapseTask], 'start collapseTask')
    run(['done', collapseTask, '--version', 'v-list', '--evidence', '收起里程碑已完成'], 'done collapseTask')

    // 同状态组内的更新时间与创建顺序刻意交错。
    const times = {
      openOld: '2026-12-25T01:00:00.000Z',
      openNew: '2026-12-25T02:00:00.000Z',
      blocked: '2026-12-25T02:30:00.000Z',
      doneOld: '2026-12-25T03:00:00.000Z',
      doneMid: '2026-12-25T04:00:00.000Z',
      doneNew: '2026-12-25T05:00:00.000Z',
    }
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    await storeFor(root, CONFIG).mutate('milestone_task_times', 'tester', (board) => {
      for (const [key, at] of Object.entries(times)) {
        const task = board.tasks.find((item) => item.id === ids[key])
        task.updatedAt = at
        task.statusChangedAt = at
        if (task.status === 'done') task.doneAt = at
      }
      return { changedTasks: Object.values(ids) }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 900, height: 1200, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor(`document.querySelectorAll('.mlist .mrow').length === 2`, { label: 'two milestone rows' })

    // 行与展开体按里程碑名字对齐，避免依赖排序位置。
    const readRows = () => page.evaluate(`[...document.querySelectorAll('.mlist .mrow')].map(row => {
      const sibling = row.nextElementSibling
      const body = sibling && sibling.classList && sibling.classList.contains('mbody') ? sibling : null
      return {
        name: row.querySelector('.mname')?.textContent || '',
        state: row.querySelector('.mstate')?.textContent || '',
        expanded: row.querySelector('.mtoggle')?.getAttribute('aria-expanded') === 'true',
        ids: body ? [...body.querySelectorAll('.t-id')].map(n => n.textContent) : null,
      }
    })`)
    const moreLabel = () => page.evaluate(`document.querySelector('.mlist > .mbody button')?.textContent || ''`)

    await page.waitFor(`document.querySelectorAll('.mlist > .mbody').length === 1`, { label: 'active milestone expanded, done milestone collapsed', timeout: 9000 })
    let rows = await readRows()
    const active = rows.find((item) => item.name.includes('任务清单验收'))
    const doneRow = rows.find((item) => item.name.includes('收起里程碑'))
    assert.equal(active?.expanded, true, 'the milestone with active work expands by default')
    assert.equal(doneRow?.expanded, false, 'a fully done milestone stays collapsed by default')
    assert.equal(doneRow?.ids, null, 'collapsed milestones render no task body')
    assert.deepEqual([active?.state, doneRow?.state], ['阻塞', '已完成'], 'states still derive from tasks')
    assert.deepEqual(
      active?.ids,
      [ids.doing, ids.openNew, ids.openOld, ids.blocked, ids.doneNew],
      'body orders by status group then last-update desc and caps at five rows',
    )
    assert.match(await moreLabel(), /更多任务（余 2 条）/, 'remaining two tasks stay behind a More button')

    await page.click('.mlist > .mbody button')
    await page.waitFor(`[...document.querySelectorAll('.mlist > .mrow')][0]?.nextElementSibling?.querySelectorAll('.t-id').length === 7`, { label: 'More reveals every task', timeout: 9000 })
    rows = await readRows()
    assert.deepEqual(
      rows.find((item) => item.name.includes('任务清单验收'))?.ids,
      [ids.doing, ids.openNew, ids.openOld, ids.blocked, ids.doneNew, ids.doneMid, ids.doneOld],
      'expanded body keeps the same order through the done group',
    )

    // 收起/展开开关：收起后清单消失，再展开恢复且保持“更多”已展开状态。
    await page.click('.mlist .mrow .mtoggle')
    await page.waitFor(`document.querySelectorAll('.mlist .mrow')[0]?.querySelector('.mtoggle')?.getAttribute('aria-expanded') === 'false' && document.querySelectorAll('.mlist > .mbody').length === 0`, { label: 'collapse hides the body', timeout: 9000 })
    rows = await readRows()
    assert.equal(rows.find((item) => item.name.includes('任务清单验收'))?.expanded, false)
    await page.click('.mlist .mrow .mtoggle')
    await page.waitFor(`document.querySelectorAll('.mlist > .mbody')[0]?.querySelectorAll('.t-id').length === 7`, { label: 'expand shows the body again', timeout: 9000 })
    rows = await readRows()
    assert.equal(rows.find((item) => item.name.includes('任务清单验收'))?.ids?.length, 7, 're-expand keeps the More-expanded list')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
