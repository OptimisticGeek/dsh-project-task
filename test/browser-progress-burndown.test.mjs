import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { storeFor } from '../lib/store.js'
import { orgStoreFor } from '../lib/org.js'
import { normalizeConfig } from '../lib/config.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}
const ORG_CONFIG = normalizeConfig(CONFIG)

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

// 总览图表调整验收：任务构成图移除；近期交付趋势改为当前版本燃尽图。
// 燃尽图口径：当前版本未取消的叶子任务；每个时间点剩余 = 当时已创建且未完成的任务
// （进行中、阻塞、待开始都算剩余），已完成的任务到达 doneAt 才从剩余扣除；
// 纵轴为剩余任务数；版本无截止日期，不画理想线；跨度 >2 天按日、否则按小时/15 分钟。
test('real browser: overview burndown tracks remaining current-version tasks over time (cancelled excluded, no ideal line) and the task mix card is gone', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-burndown')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    run(['version', 'create', 'v1.0.0', '--name', '燃尽图验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '燃尽图里程碑', '--description', '验证燃尽图口径', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const create = (title, priority = 'P1') => run(['create', '--title', title, '--priority', priority, '--milestone', milestone.code], `create ${title}`).task.id
    const ids = {
      doneEarly: create('较早完成的任务', 'P1'),
      doneLate: create('较晚完成的任务', 'P2'),
      doing: create('仍在进行中的任务', 'P1'),
      blocked: create('阻塞中的任务', 'P1'),
      open1: create('待开始任务一', 'P2'),
      open2: create('待开始任务二', 'P3'),
      cancelled: create('已取消任务', 'P3'),
    }
    run(['start', ids.doneEarly], 'start doneEarly')
    run(['done', ids.doneEarly, '--version', 'v1.0.0', '--evidence', '早期完成'], 'done doneEarly')
    run(['start', ids.doneLate], 'start doneLate')
    run(['done', ids.doneLate, '--version', 'v1.0.0', '--evidence', '较晚完成'], 'done doneLate')
    run(['start', ids.doing], 'start doing')
    run(['start', ids.blocked], 'start blocked')
    run(['block', ids.blocked, '--reason', '等待外部确认'], 'block blocked')
    run(['start', ids.cancelled], 'start cancelled')
    run(['admin', 'delete', ids.cancelled], 'cancel cancelled')

    const DAY = 24 * 60 * 60 * 1000
    const now = Date.now()
    const iso = (ms) => new Date(ms).toISOString()
    // Daily burndown across three days: scope = 6 non-cancelled tasks
    // (2 done + 1 doing + 1 blocked + 2 open); the cancelled task is excluded.
    await storeFor(root, CONFIG).mutate('burndown_done_times', 'tester', (board) => {
      const set = (key, doneAt) => {
        const task = board.tasks.find((item) => item.id === ids[key])
        task.doneAt = doneAt
        task.statusChangedAt = doneAt
        task.updatedAt = doneAt
      }
      // All seven tasks existed before the version window started (scope is constant 6 after excluding the cancelled one).
      for (const task of board.tasks) task.createdAt = iso(now - 4 * DAY)
      set('doneEarly', iso(now - 2 * DAY))
      set('doneLate', iso(now - 1 * DAY))
      return { changedTasks: board.tasks.map((task) => task.id) }
    })
    await orgStoreFor(root, ORG_CONFIG).mutate('burndown_version_start', 'tester', (org) => {
      const version = org.versions.find((entry) => entry.code === 'v1.0.0')
      version.createdAt = iso(now - 3 * DAY)
      version.activatedAt = iso(now - 3 * DAY)
      return { changed: ['v1.0.0'] }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 1000, height: 1100, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1000, 1100)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.sec-overview-dashboard .ov-card--burndown .ov-burn-svg')", { label: 'burndown chart rendered' })

    const view = await page.evaluate(`(() => {
      const dash = document.querySelector('.sec-overview-dashboard');
      const burn = dash?.querySelector('.ov-card--burndown');
      return {
        titles: [...(dash?.querySelectorAll('.ov-card__title') || [])].map((node) => node.textContent),
        cards: [...(dash?.querySelectorAll('.ov-card') || [])].map((card) => card.className),
        headerSub: dash?.querySelector('.ov-head__sub')?.textContent || '',
        statusCard: dash?.querySelectorAll('.ov-card--status, .ov-status, .g1, .g1-ring, .g1-legend').length || 0,
        oldTrend: document.querySelectorAll('.ov-card--trend, .ov-trend-chart').length,
        meta: burn?.querySelector('.ov-card__meta')?.textContent || '',
        q: burn?.querySelector('.ov-card__q')?.textContent || '',
        aria: burn?.querySelector('.ov-burn-chart')?.getAttribute('aria-label') || '',
        range: burn?.querySelector('.ov-burn-range')?.textContent || '',
        svg: Boolean(burn?.querySelector('.ov-burn-svg')),
        polyline: Boolean(burn?.querySelector('.ov-burn-line')),
        area: Boolean(burn?.querySelector('.ov-burn-area')),
        dots: [...(burn?.querySelectorAll('.ov-burn-dot') || [])].map((dot) => dot.querySelector('title')?.textContent || ''),
        yaxis: [...(burn?.querySelectorAll('.ov-burn-yaxis') || [])].map((node) => node.textContent),
        xaxis: [...(burn?.querySelectorAll('.ov-burn-xaxis') || [])].map((node) => node.textContent),
        axisTitle: burn?.querySelector('.ov-burn-axis-title')?.textContent || '',
        endLabel: burn?.querySelector('.ov-burn-endlabel')?.textContent || '',
        ideal: burn?.querySelectorAll('.ov-burn-ideal, .ov-burn-ideal-line').length || 0,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)

    // 任务构成图整张移除；驾驶舱只剩四张卡，标题/副标题不再提任务构成。
    assert.deepEqual(view.titles, ['发版就绪度', '燃尽图', '里程碑推进', '待处理与风险'])
    assert.equal(view.cards.length, 4)
    assert.equal(view.statusCard, 0, 'no task mix ring/legend remains in the cockpit')
    assert.equal(view.oldTrend, 0, 'the old delivery-trend line chart is gone')
    assert.match(view.headerSub, /燃尽图/)
    assert.equal(view.headerSub.includes('任务构成'), false, 'header copy no longer advertises the removed task mix card')

    // 燃尽图数值：当前版本 6 个未取消任务（已取消不计入），剩余 6→5→4→4。
    assert.equal(view.meta, '剩余 4/6', 'remaining counts exclude the cancelled task')
    assert.match(view.q, /当前版本未取消任务的剩余量随时间变化/)
    assert.match(view.q, /纵轴为剩余任务数（共 6 个）/)
    assert.match(view.aria, /当前版本燃尽图：共 6 个任务/)
    assert.match(view.aria, /当前剩余 4 个/)
    assert.match(view.range, /^统计区间：\d{2}-\d{2} \d{2}:\d{2} → \d{2}-\d{2} \d{2}:\d{2}$/)
    assert.equal(view.svg, true)
    assert.equal(view.polyline, true, 'burndown draws the remaining polyline')
    assert.equal(view.area, true, 'burndown fills the area under the line')
    assert.equal(view.axisTitle, '剩余任务数')
    assert.deepEqual(view.yaxis, ['0', '3', '6'], 'y axis shows integer task counts from 0 to the scope total')
    assert.equal(view.ideal, 0, 'no ideal line: versions have no due date')
    assert.equal(view.endLabel, '剩余 4')
    assert.ok(view.dots.length >= 4, `daily burndown has one point per day: ${view.dots.length}`)
    assert.ok(view.xaxis.length === 3 && view.xaxis.every((label) => /^\d{2}-\d{2}$/.test(label)), `daily x labels show dates: ${view.xaxis.join(', ')}`)
    const values = view.dots.map((text) => Number((text.match(/· 剩余 (\d+)$/) || [])[1]))
    assert.equal(values[0], 6, 'scope starts at 6 non-cancelled tasks')
    assert.equal(values[values.length - 1], 4, 'current remaining is 4')
    assert.ok(values.every((value, index) => index === 0 || value <= values[index - 1]), `remaining never increases: ${values.join(' → ')}`)
    assert.ok(values.includes(5), `the first completion lowers remaining to 5: ${values.join(' → ')}`)
    assert.ok(values.every((value) => value <= 6), 'the cancelled task never inflates remaining')
    assert.equal(view.overflow, 0, 'wide sidebar layout has no horizontal overflow')

    // Narrow viewport keeps the four cards and burndown readable without horizontal scroll.
    await page.setViewport(390, 1100)
    await new Promise((resolve) => setTimeout(resolve, 120))
    const narrow = await page.evaluate(`(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      cards: document.querySelectorAll('.ov-card').length,
      cardOverflow: [...document.querySelectorAll('.ov-card, .sec-overview-dashboard')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
      svgWidth: Math.round(document.querySelector('.ov-burn-svg')?.getBoundingClientRect().width || 0),
    }))()`)
    assert.equal(narrow.overflow, 0)
    assert.equal(narrow.cards, 4)
    assert.deepEqual(narrow.cardOverflow, [])
    assert.ok(narrow.svgWidth > 0)
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('real browser: burndown counts doing/blocked/open as remaining, burns only done, and rises when a task is added mid-window', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-burndown-accuracy')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    run(['version', 'create', 'v1.0.0', '--name', '燃尽口径验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '燃尽口径里程碑', '--description', '验证剩余与燃尽口径', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const create = (title) => run(['create', '--title', title, '--priority', 'P1', '--milestone', milestone.code], `create ${title}`).task.id
    const ids = { done: create('已完成任务'), doing: create('进行中任务'), blocked: create('阻塞任务'), open: create('待开始任务'), late: create('中途新增任务') }
    run(['start', ids.done], 'start done')
    run(['done', ids.done, '--version', 'v1.0.0', '--evidence', '完成'], 'done done')
    run(['start', ids.doing], 'start doing')
    run(['start', ids.blocked], 'start blocked')
    run(['block', ids.blocked, '--reason', '等待外部确认'], 'block blocked')
    const DAY = 24 * 60 * 60 * 1000
    const now = Date.now()
    const iso = (ms) => new Date(ms).toISOString()
    const d = new Date(now); d.setDate(d.getDate() - 1); d.setHours(23, 59, 59, 999)
    const prevSample = d.getTime()
    const lateMs = prevSample < now - 60000 ? Math.floor((prevSample + now) / 2) : now - 30000
    await storeFor(root, CONFIG).mutate('burndown_accuracy_times', 'tester', (board) => {
      for (const task of board.tasks) task.createdAt = iso(now - 4 * DAY)
      const done = board.tasks.find((item) => item.id === ids.done)
      done.doneAt = iso(now - 2 * DAY)
      done.statusChangedAt = iso(now - 2 * DAY)
      done.updatedAt = iso(now - 2 * DAY)
      // The late task is created after the previous daily sample and before "now".
      board.tasks.find((item) => item.id === ids.late).createdAt = iso(lateMs)
      return { changedTasks: board.tasks.map((task) => task.id) }
    })
    await orgStoreFor(root, ORG_CONFIG).mutate('burndown_accuracy_start', 'tester', (org) => {
      const version = org.versions.find((entry) => entry.code === 'v1.0.0')
      version.createdAt = iso(now - 3 * DAY)
      version.activatedAt = iso(now - 3 * DAY)
      return { changed: ['v1.0.0'] }
    })
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 1000, height: 1100, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1000, 1100)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.sec-overview-dashboard .ov-card--burndown .ov-burn-svg')", { label: 'burndown chart rendered' })
    const view = await page.evaluate(`(() => {
      const burn = document.querySelector('.sec-overview-dashboard .ov-card--burndown');
      return {
        meta: burn?.querySelector('.ov-card__meta')?.textContent || '',
        dots: [...(burn?.querySelectorAll('.ov-burn-dot') || [])].map((dot) => dot.querySelector('title')?.textContent || ''),
      };
    })()`)
    const values = view.dots.map((text) => Number((text.match(/· 剩余 (\d+)$/) || [])[1]))
    assert.ok(values.length >= 3, `daily samples: ${values.join(' → ')}`)
    // 5 non-cancelled tasks: 1 done + doing + blocked + open + late-created open. Remaining = 4 now.
    assert.equal(values[values.length - 1], 4, `doing/blocked/open stay in remaining; only done burns: ${values.join(' → ')}`)
    assert.ok(values.some((value, index) => index > 0 && value > values[index - 1]), `adding a task mid-window raises remaining: ${values.join(' → ')}`)
    assert.equal(view.meta, '剩余 4/5')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
