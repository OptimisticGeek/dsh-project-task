import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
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

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: one live project can be read through five distinct perspective panels without reloading', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-views')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const activeMilestone = run(['milestone', 'create', '--name', '多视角面板', '--stages', '设计,实现,验证'], 'create active milestone').milestone
    const doneMilestone = run(['milestone', 'create', '--name', '观测基线', '--stages', '交付'], 'create done milestone').milestone
    const listed = run(['milestone', 'list'], 'list milestones')
    const stage = (milestone, name) => listed.stages.find((item) => item.milestoneCode === milestone.code && item.name === name).code
    const create = (milestoneName, stageName, title, priority = 'P2') => run(['create', '--title', title, '--priority', priority, '--stage', stage(stageName === '交付' ? doneMilestone : activeMilestone, stageName)], `create ${title}`).task.id
    const ids = {
      designDone: create('多视角面板', '设计', '完成视角交互设计评审', 'P1'),
      designReady: create('多视角面板', '设计', '补充交互设计验收清单', 'P1'),
      active: create('多视角面板', '实现', '实现视角切换与差异化面板', 'P0'),
      implDone: create('多视角面板', '实现', '接入里程碑分组与阶段进度', 'P1'),
      readyP0: create('多视角面板', '验证', '验证视角切换的键盘可达性', 'P0'),
      blocked: create('多视角面板', '验证', '等待验收环境确认', 'P1'),
      evidenceMissing: create('多视角面板', '验证', '完成核验但未记录版本', 'P2'),
      baseDone: create('观测基线', '交付', '交付当前进展与近期完成观测基线', 'P1'),
    }
    const progressText = '正在接入视角切换与差异化面板，已完成总览顺序调整'
    run(['start', ids.active], 'start active')
    run(['note', 'progress', ids.active, progressText], 'progress active')
    run(['start', ids.blocked], 'start blocked')
    run(['block', ids.blocked, '--reason', '等待验收环境确认'], 'block blocked')

    // Completion order matters: the last call is the newest delivered outcome.
    const delivered = [
      ['baseDone', 'v-base', '结果证据乙：观测基线交付并通过浏览器验证。'],
      ['designDone', 'v-design', '结果证据甲：完成交互设计并评审通过。'],
      ['implDone', 'v-impl', '结果证据丙：接入里程碑分组与阶段进度。'],
      ['evidenceMissing', 'v-temp', '结果证据丁：核验完成但尚未记录交付版本。'],
    ]
    for (const [key, version, evidence] of delivered) {
      run(['start', ids[key]], `start ${key}`)
      run(['done', ids[key], '--evidence', evidence, '--version', version], `done ${key}`)
    }
    // A legacy/integration completion can arrive without a recorded version;
    // project it through the real store so the coordination lens can flag it.
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    await storeFor(root, CONFIG).mutate('views_fixture_missing_version', 'tester', (board) => {
      board.tasks.find((task) => task.id === ids.evidenceMissing).doneVersion = ''
      return { changedTasks: [ids.evidenceMissing] }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const url = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 880, height: 886, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 886)
    const shots = process.env.PTASK_SCREENSHOT_DIR
    if (shots) await mkdir(shots, { recursive: true })
    const capture = async (name) => { if (shots) await page.screenshot(path.join(shots, name)) }
    await page.goto(url)
    await page.waitFor("document.querySelector('.view-panel') && document.querySelector('.counts')", { label: 'perspective page rendered' })
    await page.evaluate("window.__viewSwitchMarker = 'same-document'")

    const snapshot = () => page.evaluate(`(() => {
      const panel = document.querySelector('#viewPanel');
      const activeTab = document.querySelector('.view-tab[aria-selected="true"]');
      return {
        title: document.querySelector('.proj-name')?.textContent,
        tabs: [...document.querySelectorAll('.view-tab')].map((node) => ({ label: node.textContent, key: node.id.replace('viewTab-', ''), selected: node.getAttribute('aria-selected'), tabIndex: node.getAttribute('tabindex'), controls: node.getAttribute('aria-controls'), role: node.getAttribute('role') })),
        tablistRole: document.querySelector('.views')?.getAttribute('role'),
        tablistLabel: document.querySelector('.views')?.getAttribute('aria-label'),
        panelRole: panel?.getAttribute('role'),
        panelLabelledBy: panel?.getAttribute('aria-labelledby'),
        view: activeTab?.id.replace('viewTab-', ''),
        url: location.pathname + location.search,
        marker: window.__viewSwitchMarker || null,
        sections: [...document.querySelectorAll('.view-panel .sec-title')].map((node) => node.textContent),
        concl: [...document.querySelectorAll('.view-panel .concl')].map((node) => node.innerText.replace(/\\s+/g, ' ').trim()),
        text: panel ? panel.innerText.replace(/\\s+/g, ' ').trim() : '',
        doneIds: [...document.querySelectorAll('.view-panel a.done-row .t-id')].map((node) => node.textContent),
        versions: [...document.querySelectorAll('.view-panel .done-version')].map((node) => node.textContent),
        missingVersion: [...document.querySelectorAll('.view-panel .done-version--missing')].map((node) => node.textContent),
        outcomeTitles: [...document.querySelectorAll('.view-panel .outcome-title')].map((node) => node.textContent),
        outcomeEvidence: [...document.querySelectorAll('.view-panel .outcome-evidence')].map((node) => node.textContent),
        unitRows: [...document.querySelectorAll('.view-panel a.trow .t-id')].map((node) => node.textContent),
        nextSection: !!document.querySelector('.view-panel .sec-next'),
        nextRows: [...document.querySelectorAll('.view-panel .sec-next a.next-row .t-id')].map((node) => node.textContent),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    const clickView = async (key) => {
      await page.click(`#viewTab-${key}`)
      await page.waitFor(`document.querySelector('#viewTab-${key}')?.getAttribute('aria-selected') === 'true' && document.querySelector('#viewPanel')?.getAttribute('aria-labelledby') === 'viewTab-${key}'`, { label: `switch to ${key}` })
    }

    // --- Default overview: same live facts, now future-facing before completed ---
    let view = await snapshot()
    assert.equal(view.title, 'browser-progress-views')
    assert.deepEqual(view.tabs.map((tab) => tab.label), ['总览', '结果', '交付', '执行', '协作'])
    assert.deepEqual(view.tabs.map((tab) => tab.key), ['overview', 'outcome', 'delivery', 'execution', 'coordination'])
    assert.equal(view.tablistRole, 'tablist')
    assert.equal(view.tablistLabel, '观测视角')
    assert.ok(view.tabs.every((tab) => tab.role === 'tab' && tab.controls === 'viewPanel'))
    assert.deepEqual(view.tabs.filter((tab) => tab.selected === 'true').map((tab) => tab.key), ['overview'])
    assert.deepEqual(view.tabs.map((tab) => tab.tabIndex), ['0', '-1', '-1', '-1', '-1'])
    assert.equal(view.panelRole, 'tabpanel')
    assert.equal(view.panelLabelledBy, 'viewTab-overview')
    assert.equal(view.view, 'overview')
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}`, 'default overview keeps a clean shareable URL')
    assert.deepEqual(view.sections, ['正在做', '里程碑', '近期完成', '卡点'], 'overview lets milestones carry upcoming tasks instead of repeating an Up next list')
    assert.equal(view.nextSection, false, 'overview has no Up next section')
    assert.deepEqual(view.nextRows, [], 'overview duplicates no ready-task queue outside milestones')
    assert.match(view.concl[0], /现在怎么样/)
    assert.match(view.concl[0], /刚完成/)
    assert.ok(view.concl[0].includes(ids.evidenceMissing))
    assert.ok(view.text.includes(progressText), 'overview shows the active task latest progress')
    assert.ok(view.unitRows.includes(ids.designReady) && view.unitRows.includes(ids.readyP0), 'overview still shows ready tasks through the expanded milestone')
    assert.ok(view.text.includes('多视角面板') && view.text.includes('观测基线'), 'overview shows milestone status')
    assert.deepEqual(view.doneIds, [ids.evidenceMissing, ids.implDone, ids.designDone, ids.baseDone], 'overview recent completions are newest-first')
    assert.deepEqual(view.versions, ['v-impl', 'v-design', 'v-base'], 'overview shows delivery version badges where recorded')
    assert.equal(view.unitRows.length, 5, 'the expanded in-progress milestone shows at most five tasks before More')
    assert.equal(view.unitRows[0], ids.active, 'active work still leads inside the expanded milestone')
    assert.ok(view.unitRows.includes(ids.evidenceMissing), 'the first five already include a completed task because non-done work is fewer than five')
    assert.equal(await page.evaluate("document.querySelector('.mbody .list-more')?.textContent"), '更多任务（余 2 条）')
    await page.click('.mbody .list-more')
    await page.waitFor("document.querySelectorAll('.mbody a.trow').length === 7 && document.querySelector('.mbody .list-more')?.getAttribute('aria-expanded') === 'true'", { label: 'More tasks shows every task of the in-progress milestone' })
    const allMilestoneTasks = await page.evaluate("[...document.querySelectorAll('.mbody a.trow .t-id')].map((node) => node.textContent)")
    assert.deepEqual(new Set(allMilestoneTasks), new Set([ids.active, ids.implDone, ids.designReady, ids.readyP0, ids.blocked, ids.designDone, ids.evidenceMissing]), 'More tasks includes completed tasks as well as active ones')
    assert.deepEqual(allMilestoneTasks.slice(0, 4).sort(), [ids.active, ids.blocked, ids.designReady, ids.readyP0].sort(), 'doing and open tasks lead, blocked follows')
    assert.deepEqual(allMilestoneTasks.slice(4).sort(), [ids.designDone, ids.evidenceMissing, ids.implDone].sort(), 'completed tasks are shown last in the full list')
    assert.equal(await page.evaluate("document.querySelector('.mbody .list-more')?.textContent"), '收起任务')
    await page.click('.mbody .list-more')
    await page.waitFor("document.querySelectorAll('.mbody a.trow').length === 5 && document.querySelector('.mbody .list-more')?.getAttribute('aria-expanded') === 'false'", { label: 'Show fewer tasks collapses back to five' })
    assert.equal(view.overflow, 0)
    await capture('view-overview.png')

    // An attained milestone defaults to collapsed with a real boolean ARIA
    // state; expanding it must also reveal its completed tasks.
    const attainedToggle = await page.evaluate(`(() => {
      const find = () => [...document.querySelectorAll('.mrow')].find((row) => row.querySelector('.mname')?.textContent.startsWith(${JSON.stringify(doneMilestone.code + ' ')}));
      const row = find();
      const button = row?.querySelector('.mtoggle');
      const before = button?.getAttribute('aria-expanded');
      button?.click();
      const next = find()?.querySelector('.mtoggle');
      const body = document.getElementById(next?.getAttribute('aria-controls') || '');
      return { before, after: next?.getAttribute('aria-expanded'), tasks: body ? [...body.querySelectorAll('a.trow .t-id')].map((node) => node.textContent) : [] };
    })()`)
    assert.deepEqual(attainedToggle, { before: 'false', after: 'true', tasks: [ids.baseDone] }, 'an attained milestone has a boolean collapsed state and expands to its completed task')
    await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.mrow')].find((item) => item.querySelector('.mname')?.textContent.startsWith(${JSON.stringify(doneMilestone.code + ' ')}));
      if (row?.querySelector('.mtoggle')?.getAttribute('aria-expanded') === 'true') row.querySelector('.mtoggle').click();
    })()`)

    // --- Outcomes: results, milestone attainment and attention, no owner/session or queue noise ---
    await clickView('outcome')
    view = await snapshot()
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=outcome`)
    assert.equal(view.marker, 'same-document', 'switching perspectives never reloads the page')
    assert.deepEqual(view.sections, ['里程碑达成', '近期交付成果', '需要关注与拍板'])
    assert.match(view.concl[0], /结果怎么样/)
    assert.ok(view.text.includes('1/2 个里程碑已达成'))
    assert.ok(view.text.includes('M-') && view.text.includes('多视角面板') && view.text.includes('观测基线'))
    assert.ok(view.text.includes('还差') && view.text.includes('已达成'))
    assert.deepEqual(view.outcomeTitles, ['完成核验但未记录版本', '接入里程碑分组与阶段进度', '完成视角交互设计评审'], 'outcomes surface the newest three delivered results first')
    assert.equal(view.outcomeEvidence[1], '结果证据丙：接入里程碑分组与阶段进度。')
    assert.ok(view.text.includes('另有 1 项近期完成'))
    assert.ok(view.text.includes('需要关注与拍板') && view.text.includes(ids.blocked))
    assert.ok(!view.text.includes('负责人 tester'), 'outcome lens hides owner/session detail')
    assert.ok(!view.text.includes('补充交互设计验收清单'), 'outcome lens does not duplicate the ready-task queue')
    assert.equal(view.nextSection, false, 'outcome lens has no Up next queue')
    assert.equal(view.overflow, 0)
    await capture('view-outcome.png')

    // --- Delivery: milestone/stage progress, next before completed, recent completions grouped by milestone ---
    await clickView('delivery')
    view = await snapshot()
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=delivery`)
    assert.equal(view.marker, 'same-document')
    assert.deepEqual(view.sections, ['里程碑与阶段', '正在做', '接下来', '近期完成 · 按里程碑', '风险与待决'])
    assert.equal(view.nextSection, true, 'delivery keeps Up next as a cross-milestone priority queue')
    assert.deepEqual(view.unitRows, [], 'delivery milestones are progress summaries without task rows, so the queue is not duplicated')
    assert.ok(view.sections.indexOf('接下来') < view.sections.indexOf('近期完成 · 按里程碑'))
    const delivery = await page.evaluate(`(() => ({
      miles: [...document.querySelectorAll('.view-panel .dmile')].map((card) => ({
        className: card.className,
        title: card.querySelector('.dmile-name')?.textContent,
        state: card.querySelector('.dstate')?.textContent,
        fig: card.querySelector('.dmile-fig')?.textContent,
        meta: card.querySelector('.dmile-meta')?.textContent,
        stages: [...card.querySelectorAll('.dstage')].map((row) => ({ name: row.querySelector('.dstage-name')?.textContent, fig: row.querySelector('.dstage-fig')?.textContent })),
      })),
      groups: [...document.querySelectorAll('.view-panel .dgroup')].map((group) => ({ name: group.querySelector('.dgroup-title')?.textContent, ids: [...group.querySelectorAll('.done-row .t-id')].map((node) => node.textContent) })),
      ready: [...document.querySelectorAll('.view-panel a.next-row')].map((node) => node.innerText.replace(/\\s+/g, ' ').trim()),
    }))()`)
    assert.equal(delivery.miles.length, 2)
    assert.ok(delivery.miles[0].className.includes('dmile--blocked'), 'unfinished milestone is listed before the attained one')
    assert.deepEqual(delivery.miles[0].stages, [{ name: '设计', fig: '1/2' }, { name: '实现', fig: '1/2' }, { name: '验证', fig: '1/3' }], 'delivery shows per-stage progress')
    assert.match(delivery.miles[0].meta, /还差 4 项/)
    assert.ok(delivery.miles[1].className.includes('dmile--done'))
    assert.equal(delivery.miles[1].state, '已完成')
    assert.equal(delivery.miles[1].fig, '1/1')
    assert.equal(delivery.miles[1].stages.length, 0, 'attained milestone is kept compact')
    assert.deepEqual(delivery.groups.map((group) => group.name), ['多视角面板', '观测基线'], 'recent completions are grouped by milestone')
    assert.deepEqual(delivery.groups[0].ids, [ids.evidenceMissing, ids.implDone, ids.designDone])
    assert.deepEqual(delivery.groups[1].ids, [ids.baseDone])
    assert.match(delivery.ready[0], new RegExp(ids.readyP0), 'P0 ready work leads the next queue')
    assert.ok(view.text.includes(ids.blocked) && view.text.includes('等待验收环境确认'))
    assert.equal(view.overflow, 0)
    await capture('view-delivery.png')

    // --- Execution: task-level density, versions/evidence, queue and blockers, no milestone aggregate ---
    await clickView('execution')
    view = await snapshot()
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=execution`)
    assert.equal(view.marker, 'same-document')
    assert.deepEqual(view.sections, ['正在做', '接下来', '近期完成', '卡点'])
    assert.equal(view.nextSection, true, 'execution keeps the actionable queue because it shows no milestones')
    assert.deepEqual(view.unitRows, [], 'execution shows no expanded milestone task rows')
    assert.ok(view.text.includes(progressText))
    assert.match(view.text, /负责人 tester/)
    assert.ok(view.text.includes(ids.readyP0) && view.text.includes('补充交互设计验收清单'))
    assert.deepEqual(view.doneIds, [ids.evidenceMissing, ids.implDone, ids.designDone, ids.baseDone])
    assert.ok(view.text.includes('v-impl') && view.text.includes('结果证据丙：接入里程碑分组与阶段进度'))
    assert.ok(view.text.includes('结果证据丁：核验完成但尚未记录交付版本'))
    assert.ok(view.text.includes(ids.blocked) && view.text.includes('等待验收环境确认'))
    assert.equal(view.concl.length, 0, 'execution lens starts directly with task-level work rather than a summary card')
    assert.equal(view.overflow, 0)
    await capture('view-execution.png')

    // --- Coordination: owner/session load, freshness, handoff queue, reconciliation needs ---
    await clickView('coordination')
    view = await snapshot()
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=coordination`)
    assert.equal(view.marker, 'same-document')
    assert.deepEqual(view.sections, ['活跃持有者', '接下来', '需要协调', '近期完成 · 待核验'])
    assert.equal(view.nextSection, true, 'coordination keeps the handoff queue because it shows no milestones')
    assert.deepEqual(view.unitRows, [], 'coordination shows no expanded milestone task rows')
    assert.ok(view.sections.indexOf('接下来') < view.sections.indexOf('近期完成 · 待核验'), 'handoff queue is read before completed work')
    assert.match(view.concl[0], /协作观察/)
    assert.match(view.concl[0], /1 个负责人 \/ 会话正在推进/)
    assert.match(view.concl[0], /近 24 小时 4 项，其中 1 项证据或版本待补/)
    const coordination = await page.evaluate(`(() => ({
      owners: [...document.querySelectorAll('.view-panel .owner-card')].map((card) => ({
        name: card.querySelector('.owner-name')?.textContent,
        count: card.querySelector('.owner-count')?.textContent,
        tasks: [...card.querySelectorAll('a.owner-task')].map((row) => ({ id: row.querySelector('.t-id')?.textContent, title: row.querySelector('.owner-task-title')?.textContent, when: row.querySelector('.owner-when')?.innerText.replace(/\\s+/g, ' ').trim() })),
      })),
      ready: [...document.querySelectorAll('.view-panel a.next-row .t-id')].map((node) => node.textContent),
      recentIds: [...document.querySelectorAll('.view-panel .sec-coordination-recent a.done-row .t-id')].map((node) => node.textContent),
    }))()`)
    assert.equal(coordination.owners.length, 1)
    assert.match(coordination.owners[0].name, /^tester(@[0-9a-f]{8})?$/)
    assert.equal(coordination.owners[0].count, '1 项进行中')
    assert.deepEqual(coordination.owners[0].tasks.map((task) => task.id), [ids.active])
    assert.match(coordination.owners[0].tasks[0].when, /更新/)
    assert.deepEqual(coordination.ready, [ids.readyP0, ids.designReady])
    assert.deepEqual(coordination.recentIds, [ids.evidenceMissing, ids.implDone, ids.designDone, ids.baseDone])
    assert.deepEqual(view.versions, ['未记录版本', 'v-impl', 'v-design', 'v-base'], 'coordination marks the missing delivery version instead of hiding it')
    assert.deepEqual(view.missingVersion, ['未记录版本'])
    assert.equal(view.overflow, 0)
    await capture('view-coordination.png')

    // Keyboard roving tabs wrap across the same five lenses.
    const afterArrowRight = await page.evaluate(`(() => {
      const current = document.querySelector('#viewTab-coordination');
      current.focus();
      current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      return { focus: document.activeElement?.id, selected: document.querySelector('.view-tab[aria-selected="true"]')?.id, url: location.pathname + location.search };
    })()`)
    assert.deepEqual(afterArrowRight, { focus: 'viewTab-overview', selected: 'viewTab-overview', url: `/progress?id=${encodeURIComponent(projectId)}` }, 'ArrowRight wraps to overview and moves focus')
    const afterArrowLeft = await page.evaluate(`(() => {
      const current = document.querySelector('#viewTab-overview');
      current.focus();
      current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      return { focus: document.activeElement?.id, selected: document.querySelector('.view-tab[aria-selected="true"]')?.id };
    })()`)
    assert.deepEqual(afterArrowLeft, { focus: 'viewTab-coordination', selected: 'viewTab-coordination' }, 'ArrowLeft wraps back to coordination')

    // A silent poll refresh keeps the selected lens and updates its live facts.
    await clickView('execution')
    const liveProgress = '实时写回：执行视角保持选中并自动刷新进展'
    run(['note', 'progress', ids.active, liveProgress], 'live progress while viewing execution')
    await page.waitFor(`document.querySelector('#viewPanel')?.innerText.includes(${JSON.stringify(liveProgress)})`, { label: 'execution view refreshes live progress', timeout: 9000 })
    view = await snapshot()
    assert.equal(view.view, 'execution', 'polling refresh does not reset the perspective')
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=execution`)
    assert.equal(view.marker, 'same-document')

    // A shared deep link restores each lens directly; an unknown lens falls back to overview.
    const deep = await browser.newPage()
    await deep.setViewport(880, 886)
    await deep.goto(`${url}&view=delivery`)
    await deep.waitFor("document.querySelector('#viewTab-delivery')?.getAttribute('aria-selected') === 'true' && document.querySelector('.counts')", { label: 'delivery deep link restored' })
    const restored = await deep.evaluate(`({
      selected: document.querySelector('.view-tab[aria-selected="true"]')?.id,
      sections: [...document.querySelectorAll('.view-panel .sec-title')].map((node) => node.textContent),
      miles: document.querySelectorAll('.view-panel .dmile').length,
      labelledBy: document.querySelector('#viewPanel')?.getAttribute('aria-labelledby'),
    })`)
    assert.deepEqual(restored, { selected: 'viewTab-delivery', sections: ['里程碑与阶段', '正在做', '接下来', '近期完成 · 按里程碑', '风险与待决'], miles: 2, labelledBy: 'viewTab-delivery' })
    await deep.goto(`${url}&view=not-a-real-view`)
    await deep.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('.counts')", { label: 'unknown lens falls back to overview' })
    assert.equal(await deep.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.textContent"), '总览')

    // All lenses stay within a narrow right-sidebar width without horizontal scrolling.
    await page.setViewport(420, 900)
    await page.goto(url)
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('.view-panel')", { label: 'narrow overview rendered' })
    for (const key of ['overview', 'outcome', 'delivery', 'execution', 'coordination']) {
      await clickView(key)
      const narrow = await page.evaluate(`({ overflow: document.documentElement.scrollWidth - window.innerWidth, tabsFit: (() => { const nav = document.querySelector('.views'); return nav.scrollWidth <= nav.clientWidth + 1; })() })`)
      assert.ok(narrow.overflow <= 0, `${key}: narrow layout has no horizontal overflow`)
      assert.equal(narrow.tabsFit, true, `${key}: all five perspective tabs fit in the narrow layout`)
      await capture(`view-${key}-420.png`)
    }
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
