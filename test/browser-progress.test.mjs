import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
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

test('real browser: live overview renders the current-version cockpit (readiness, burndown, milestone progress, risks), keeps action queues separate and refreshes live facts', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    // org v2: milestones hang on a version (creation hard-gates on
    // --description 目标 + --deliverable 交付物); tasks attach directly to
    // milestones — the stage layer is retired (2026-12-28).
    run(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const milestone = run(['milestone', 'create', '--name', '实时看板验收', '--description', '验证实时看板里程碑摘要口径', '--deliverable', '可验收交付物'], 'milestone create').milestone
    const ids = {}
    for (const [key, title, priority] of [
      ['active', '正在交付实时看板', 'P1'],
      ['recentDone', '本轮并行完成的收尾任务', 'P1'],
      ['oldDoneNew', '较早完成的交付检查', 'P2'],
      ['oldDoneOld', '更早完成的归档准备', 'P2'],
      ['plannedOpen', '下一步待开始的界面验证', 'P0'],
      ['depBlocker', '尚未完成的前置目标', 'P2'],
      ['blockedByDep', '等待依赖的联调准备', 'P0'],
      ['blockedActual', '等待外部确认的阻塞任务', 'P0'],
    ]) {
      ids[key] = run(['create', '--title', title, '--priority', priority, '--milestone', milestone.code]).task.id
    }
    run(['task', 'dep', 'add', ids.blockedByDep, '--blocked-by', ids.depBlocker], 'dep add')
    run(['start', ids.active], 'start active')
    run(['note', 'progress', ids.active, '正在验证状态顺序与里程碑摘要口径'])
    for (const key of ['recentDone', 'oldDoneNew', 'oldDoneOld']) {
      run(['start', ids[key]], `start ${key}`)
      run(['done', ids[key], '--version', 'v-fixture', '--evidence', `${key} 的交付与验证已记录`], `done ${key}`)
    }
    run(['start', ids.blockedActual], 'start blockedActual')
    run(['block', ids.blockedActual, '--reason', '等待外部环境确认'], 'block blockedActual')

    const now = Date.now()
    const iso = (ms) => new Date(ms).toISOString()
    const baseline = now - 10 * 60 * 1000
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    await storeFor(root, CONFIG).mutate('fixture_times', 'tester', (board) => {
      const set = (key, patch) => Object.assign(board.tasks.find((task) => task.id === ids[key]), patch)
      set('active', { claimedAt: iso(baseline), statusChangedAt: iso(baseline), updatedAt: iso(now - 60 * 1000) })
      set('recentDone', { claimedAt: iso(now - 20 * 60 * 1000), doneAt: iso(now - 8 * 60 * 1000), statusChangedAt: iso(now - 8 * 60 * 1000), updatedAt: iso(now - 8 * 60 * 1000) })
      set('oldDoneNew', { claimedAt: iso(now - 90 * 60 * 1000), doneAt: iso(now - 40 * 60 * 1000), statusChangedAt: iso(now - 40 * 60 * 1000), updatedAt: iso(now - 40 * 60 * 1000) })
      set('oldDoneOld', { claimedAt: iso(now - 100 * 60 * 1000), doneAt: iso(now - 70 * 60 * 1000), statusChangedAt: iso(now - 70 * 60 * 1000), updatedAt: iso(now - 70 * 60 * 1000) })
      set('blockedActual', { claimedAt: iso(now - 15 * 60 * 1000), statusChangedAt: iso(now - 14 * 60 * 1000), updatedAt: iso(now - 14 * 60 * 1000) })
      // The fixture is created "now" by the CLI; place its creation before the
      // version start so the burndown begins at the full scope and later drops
      // only as the backdated completions land.
      for (const task of board.tasks) {
        if (Object.values(ids).includes(task.id)) task.createdAt = iso(now - 5 * 3600 * 1000)
      }
      return { changedTasks: Object.values(ids) }
    })
    // Put the version start four hours back so the burndown covers the three
    // backdated completions with hourly points instead of a single dot.
    await orgStoreFor(root, ORG_CONFIG).mutate('fixture_version_start', 'tester', (org) => {
      const version = org.versions.find((entry) => entry.code === 'v1.0.0')
      version.createdAt = iso(now - 4 * 3600 * 1000)
      version.activatedAt = iso(now - 4 * 3600 * 1000)
      return { changed: ['v1.0.0'] }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 760, height: 900 })
    const page = await browser.newPage()
    await page.setViewport(420, 900)
    const shots = process.env.PTASK_SCREENSHOT_DIR
    if (shots) await mkdir(shots, { recursive: true })
    const capture = async (name) => { if (shots) await page.screenshot(path.join(shots, name)) }
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.sec-now')", { label: 'progress rendered' })

    const snapshot = () => page.evaluate(`(() => {
      const counts = document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '';
      const dash = document.querySelector('.sec-overview-dashboard');
      const ready = dash?.querySelector('.ov-card--ready');
      const burn = dash?.querySelector('.ov-card--burndown');
      const msCard = dash?.querySelector('.ov-card--milestones');
      const attention = dash?.querySelector('.ov-card--attention');
      const bar = msCard?.querySelector('.ov-msbar');
      return {
        counts,
        tabs: [...document.querySelectorAll('.view-tab')].map((node) => node.textContent),
        sections: [...document.querySelectorAll('#viewPanel > .sec .sec-title')].map((node) => node.textContent),
        dashboard: {
          versionCode: dash?.dataset.versionCode || '',
          cards: dash?.querySelectorAll('.ov-card').length || 0,
          cardTitles: [...(dash?.querySelectorAll('.ov-card__title') || [])].map((node) => node.textContent),
          code: dash?.querySelector('.ov-head__code')?.textContent || '',
          name: dash?.querySelector('.ov-head__name')?.textContent || '',
          status: dash?.querySelector('.ov-head__title-row .vbadge')?.textContent || '',
          openVersion: dash?.querySelector('.ov-head__actions .ov-link')?.textContent || '',
        },
        ready: {
          verdict: ready?.querySelector('.ov-card__verdict')?.textContent || '',
          pct: ready?.querySelector('.ov-gauge__value')?.textContent || '',
          gauge: Boolean(ready?.querySelector('.ov-gauge svg circle')),
          checks: [...(ready?.querySelectorAll('.ov-check__item') || [])].map((item) => ({ ok: item.classList.contains('is-ok'), text: item.textContent })),
        },
        statusCard: dash?.querySelectorAll('.ov-card--status, .ov-status, .g1-ring, .g1-legend').length || 0,
        burndown: {
          meta: burn?.querySelector('.ov-card__meta')?.textContent || '',
          q: burn?.querySelector('.ov-card__q')?.textContent || '',
          range: burn?.querySelector('.ov-burn-range')?.textContent || '',
          aria: burn?.querySelector('.ov-burn-chart')?.getAttribute('aria-label') || '',
          svg: Boolean(burn?.querySelector('.ov-burn-svg')),
          linePoints: (burn?.querySelector('.ov-burn-line')?.getAttribute('points') || '').trim().split(/\\s+/).filter(Boolean).length,
          dots: [...(burn?.querySelectorAll('.ov-burn-dot') || [])].map((dot) => dot.querySelector('title')?.textContent || ''),
          axis: [...(burn?.querySelectorAll('.ov-burn-axis') || [])].map((node) => node.textContent),
          endLabel: burn?.querySelector('.ov-burn-endlabel')?.textContent || '',
          ideal: burn?.querySelectorAll('.ov-burn-ideal, .ov-burn-ideal-line').length || 0,
        },
        milestones: {
          meta: msCard?.querySelector('.ov-card__meta')?.textContent || '',
          legend: [...(msCard?.querySelectorAll('.ov-legend__item') || [])].map((item) => item.textContent),
          rows: [...(msCard?.querySelectorAll('.ov-msbar') || [])].map((row) => ({
            cls: row.className,
            code: row.dataset.milestone || '',
            name: row.querySelector('.ov-msbar__name')?.textContent || '',
            state: row.querySelector('.ov-msbar__state')?.textContent || '',
            fig: row.querySelector('.ov-msbar__fig')?.textContent || '',
            accept: row.querySelector('.ov-msbar__accept')?.textContent || '',
            segs: [...row.querySelectorAll('.ov-msbar__seg')].map((seg) => seg.title),
          })),
        },
        attention: {
          meta: attention?.querySelector('.ov-card__meta')?.textContent || '',
          rows: [...(attention?.querySelectorAll('.ov-risk-row') || [])].map((row) => ({
            cls: row.className,
            tag: row.querySelector('.ov-risk__tag')?.textContent || '',
            link: row.querySelector('.ov-risk__link')?.textContent || '',
            text: row.querySelector('.ov-risk__text')?.textContent || '',
            why: row.querySelector('.ov-risk__why')?.textContent || '',
          })),
          action: attention?.querySelector('.ov-risk__action')?.textContent || '',
        },
        oldMilestoneList: document.querySelectorAll('.sec-milestones, .sec-milestones .mrow, .mlist .mrow').length,
        embeddedTaskUi: document.querySelectorAll('#viewPanel .mbody, #viewPanel .mtoggle, #viewPanel .mtask-list, #viewPanel .ver-task').length,
        flatTaskRows: document.querySelectorAll('#viewPanel a.trow').length,
        doingIds: [...document.querySelectorAll('#viewPanel .sec-now a.now-row .t-id')].map((node) => node.textContent),
        nextIds: [...document.querySelectorAll('#viewPanel .sec-next a.next-row .t-id')].map((node) => node.textContent),
        recentIds: [...document.querySelectorAll('#viewPanel .sec-recent a.done-row .t-id')].map((node) => node.textContent),
        concl: document.body.innerText.includes('卡在哪'),
        progress: document.querySelector('#viewPanel .sec-now .now-progress-text')?.textContent || '',
        forbiddenCopy: /绑定分支|错分支|未绑定分支|branchMismatch/.test(document.body.innerText),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)

    let view = await snapshot()
    // T-0405: 拍板 tab badge counts all blocked items (widened aggregation).
    assert.deepEqual(view.tabs, ['总览', '版本', '需求池', '协作', '拍板2'])
    assert.deepEqual(view.sections, ['当前版本驾驶舱', '正在做', '接下来', '近期完成'])
    assert.match(view.counts, /1 进行中/, 'the doing group is counted first')
    assert.match(view.counts, /2 待开始/)
    assert.match(view.counts, /2 阻塞/, 'dependency-blocked work reads as blocked')
    assert.match(view.counts, /3 已完成/)
    assert.equal(view.concl, false, 'the duplicate conclusion card is removed from the redesigned overview')
    assert.deepEqual(view.doingIds, [ids.active], 'doing work belongs to its own queue')
    assert.deepEqual(view.nextIds, [ids.plannedOpen, ids.depBlocker], 'ready work is listed by priority in Up next, independent of milestones')
    assert.match(view.progress, /正在验证状态顺序与里程碑摘要口径/)
    assert.ok(view.overflow <= 0, 'narrow right-sidebar layout has no horizontal overflow')
    assert.equal(view.forbiddenCopy, false, 'no branch-binding warning or unbound-branch noise appears')
    await capture('progress-overview-420.png')

    // 当前版本驾驶舱：四张图形卡（任务构成图已移除），只讲当前版本；不重复版本页的里程碑列表/任务清单。
    assert.equal(view.dashboard.versionCode, 'v1.0.0')
    assert.equal(view.dashboard.cards, 4)
    assert.deepEqual(view.dashboard.cardTitles, ['发版就绪度', '燃尽图', '里程碑推进', '待处理与风险'])
    assert.equal(view.statusCard, 0, 'the task mix card is removed entirely')
    assert.equal(view.dashboard.code, 'v1.0.0')
    assert.equal(view.dashboard.name, '测试版本')
    assert.equal(view.dashboard.status, '进行中')
    assert.equal(view.dashboard.openVersion, '进入版本页')
    assert.equal(view.oldMilestoneList, 0, 'legacy version milestone list is gone from the overview')
    assert.equal(view.embeddedTaskUi, 0, 'full task lists stay on the version page')
    assert.equal(view.flatTaskRows, 0, 'overview never becomes a flat task table')

    // 发版就绪度：4 项检查中只有“没有待验收的里程碑”通过（无待验收里程碑、剩余不清空）。
    assert.equal(view.ready.verdict, '未就绪')
    assert.equal(view.ready.pct, '25%')
    assert.equal(view.ready.gauge, true, 'readiness renders as an SVG ring gauge')
    assert.deepEqual(view.ready.checks.map((item) => item.ok), [false, false, true, false])
    assert.deepEqual(view.ready.checks.map((item) => item.text), [
      '○任务已全部完成',
      '○里程碑已全部验收',
      '✓没有待验收的里程碑',
      '○版本说明已就绪',
    ])

    // 里程碑推进：1 个里程碑，一条按状态着色的分段条，派生状态为阻塞。
    assert.equal(view.milestones.meta, '1 个里程碑')
    assert.equal(view.milestones.legend.length, 5)
    assert.equal(view.milestones.rows.length, 1)
    assert.match(view.milestones.rows[0].cls, /ov-msbar--blocked/)
    assert.equal(view.milestones.rows[0].code, milestone.code)
    assert.equal(view.milestones.rows[0].name, `${milestone.code} 实时看板验收`)
    assert.equal(view.milestones.rows[0].state, '阻塞')
    assert.match(view.milestones.rows[0].fig, /^3\/8 · 38%$/)
    assert.equal(view.milestones.rows[0].accept, '未验收')
    assert.deepEqual(view.milestones.rows[0].segs, ['已完成 3', '进行中 1', '阻塞 2', '待开始 2'])

    // 燃尽图：当前版本 8 个任务（不含已取消），从 8 剩余降到 5（3 个已完成）；小时粒度按完成时间阶梯下降。
    assert.equal(view.burndown.meta, '剩余 5/8')
    assert.match(view.burndown.q, /当前版本未取消任务的剩余量随时间变化/)
    assert.match(view.burndown.q, /纵轴为剩余任务数（共 8 个）/)
    assert.match(view.burndown.range, /^统计区间：\d{2}-\d{2} \d{2}:\d{2} → \d{2}-\d{2} \d{2}:\d{2}$/)
    assert.match(view.burndown.aria, /当前版本燃尽图：共 8 个任务/)
    assert.match(view.burndown.aria, /当前剩余 5 个/)
    assert.equal(view.burndown.svg, true, 'burndown renders as an SVG chart')
    assert.ok(view.burndown.linePoints >= 3, `hourly burndown has multiple points: ${view.burndown.linePoints}`)
    assert.equal(view.burndown.dots.length, view.burndown.linePoints)
    assert.match(view.burndown.dots[0], /· 剩余 8$/, 'burndown starts at the full scope')
    assert.match(view.burndown.dots[view.burndown.dots.length - 1], /· 剩余 5$/, 'burndown ends at the current remaining count')
    const burnValues = view.burndown.dots.map((text) => Number((text.match(/剩余 (\d+)$/) || [])[1]))
    assert.ok(burnValues.every((value, index) => index === 0 || value <= burnValues[index - 1]), `remaining never increases: ${burnValues.join(' → ')}`)
    assert.ok(burnValues.includes(8) && burnValues.includes(5))
    assert.ok(view.burndown.axis.includes('0') && view.burndown.axis.includes('8'), 'y axis covers 0 to total scope')
    assert.equal(view.burndown.endLabel, '剩余 5')
    assert.equal(view.burndown.ideal, 0, 'no ideal line is drawn because versions carry no due date')

    // 待处理与风险：2 个阻塞任务 + 版本说明未填写。
    assert.equal(view.attention.meta, '3 项待处理')
    assert.deepEqual(view.attention.rows.map((row) => row.tag), ['阻塞', '阻塞', '版本说明'])
    assert.deepEqual(new Set(view.attention.rows.slice(0, 2).map((row) => row.link.split(' ')[0])), new Set([ids.blockedByDep, ids.blockedActual]))
    assert.ok(view.attention.rows.slice(0, 2).some((row) => row.why.includes('等待外部环境确认')), 'blocked rows carry their block reason')
    assert.equal(view.attention.rows[2].text, '版本说明尚未填写')
    assert.equal(view.attention.action, '去版本页完善')
    assert.deepEqual(view.recentIds, [ids.recentDone, ids.oldDoneNew, ids.oldDoneOld], 'recent completions stay in their own section on 总览')

    // A committed progress update refreshes in place without producing any
    // milestone task list or collapsing the milestone summary.
    run(['note', 'progress', ids.active, '轮询刷新后仍只有里程碑摘要'], 'new progress for active task')
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('#viewPanel .sec-now .now-progress-text')?.textContent.includes('轮询刷新后仍只有里程碑摘要')", { label: 'live progress refresh', timeout: 9000 })
    view = await snapshot()
    assert.equal(view.progress, '轮询刷新后仍只有里程碑摘要')
    await page.waitFor("document.querySelector('.sec-overview-dashboard .ov-msbar')", { label: 'milestone bar after polling' })
    view = await snapshot()
    assert.equal(view.milestones.rows.length, 1)
    assert.equal(view.dashboard.cards, 4)
    assert.equal(view.dashboard.cardTitles.length, 4)
    assert.equal(view.burndown.svg, true)
    assert.equal(view.oldMilestoneList, 0)
    assert.equal(view.embeddedTaskUi, 0)
    assert.equal(view.flatTaskRows, 0, 'polling never duplicates task rows on the overview')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('real browser: an empty project (no version, no task) degrades the progress page with neutral copy and no stage residue', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    // org v2 empty state: a fresh project has no versions and no tasks — the
    // page must degrade neutrally (task/milestone wording), never stage wording.
    const root = await initProject(world, 'browser-progress-empty')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 760, height: 900 })
    const page = await browser.newPage()

    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.body.innerText.includes('这个项目还没有任务')", { label: 'empty project narrative', timeout: 9000 })
    const overview = await page.evaluate(`(() => {
      const text = document.body.innerText;
      return {
        neutral: text.includes('这个项目还没有任务') && text.includes('告诉 Agent 想做什么'),
        stageResidue: text.includes('阶段'),
        skeletonGone: !document.querySelector('#loading:not([hidden]) .skel'),
      };
    })()`)
    assert.equal(overview.neutral, true, 'the empty project uses the neutral guidance copy')
    assert.equal(overview.stageResidue, false, 'no stage-layer wording survives in the empty state (org v2)')
    assert.equal(overview.skeletonGone, true, 'the loading skeleton clears once data renders')

    // The 进度 view degrades the same way: the empty project renders the
    // page-level empty state (no sections, no milestone rows, no stage wording).
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor("document.body.innerText.includes('这个项目还没有任务')", { label: 'empty narrative on 进度 view', timeout: 9000 })
    const progressView = await page.evaluate(`(() => {
      const text = document.body.innerText;
      return {
        neutral: text.includes('这个项目还没有任务'),
        milestoneRows: document.querySelectorAll('.sec-milestones .mrow, .sec-overview-dashboard').length,
        stageResidue: text.includes('阶段'),
      };
    })()`)
    assert.equal(progressView.neutral, true, 'the delivery view uses the same neutral empty narrative')
    assert.equal(progressView.milestoneRows, 0, 'no milestone rows without milestones')
    assert.equal(progressView.stageResidue, false, 'the delivery view carries no stage wording either')

    // The API side agrees: empty projections, no stage keys.
    const api = await (await fetch(`http://127.0.0.1:${port}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    assert.equal(api.ok, true)
    assert.deepEqual(api.versions, [], 'no versions in a fresh project')
    assert.equal(api.currentVersion, null, 'no active version in a fresh project')
    assert.equal(JSON.stringify(api).includes('stage'), false, 'the progress projection carries no stage keys')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
