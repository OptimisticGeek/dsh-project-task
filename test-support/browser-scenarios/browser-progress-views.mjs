import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { startDetailServer } from '../../lib/detail-server.js'
import { storeFor } from '../../lib/store.js'
import { findBrowser, launchBrowser } from '../browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../detail-helpers.mjs'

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

test('real browser: project progress exposes six perspectives — overview cockpit for the current version, versions for delivery detail, coordination for people/handoff — with no duplicated milestone list', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-views')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    // org v2: milestones hang on a version (creation hard-gates on
    // --description 目标 + --deliverable 交付物); tasks attach directly to
    // milestones — the stage layer is retired (2026-12-28), so the old
    // stage dimension collapses into the milestone itself.
    run(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const activeMilestone = run(['milestone', 'create', '--name', '多视角面板', '--description', '多视角面板的目标与范围', '--deliverable', '可验收交付物'], 'create active milestone').milestone
    const doneMilestone = run(['milestone', 'create', '--name', '观测基线', '--description', '观测基线的目标与范围', '--deliverable', '可验收交付物'], 'create done milestone').milestone
    const create = (milestone, title, priority = 'P2') => run(['create', '--title', title, '--priority', priority, '--milestone', milestone.code], `create ${title}`).task.id
    const ids = {
      designDone: create(activeMilestone, '完成视角交互设计评审', 'P1'),
      designReady: create(activeMilestone, '补充交互设计验收清单', 'P1'),
      active: create(activeMilestone, '实现视角切换与差异化面板', 'P0'),
      implDone: create(activeMilestone, '接入里程碑分组与阶段进度', 'P1'),
      readyP0: create(activeMilestone, '验证视角切换的键盘可达性', 'P0'),
      blocked: create(activeMilestone, '等待验收环境确认', 'P1'),
      evidenceMissing: create(activeMilestone, '完成核验但未记录版本', 'P2'),
      baseDone: create(doneMilestone, '交付当前进展与近期完成观测基线', 'P1'),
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
    // coordination flags it for reconciliation.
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
    await page.waitFor("document.querySelector('.view-panel') && document.querySelector('.counts')", { label: 'progress page rendered' })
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
        missingVersion: [...document.querySelectorAll('.view-panel .done-version-missing')].map((node) => node.textContent),
        unitRows: [...document.querySelectorAll('.view-panel a.trow .t-id')].map((node) => node.textContent),
        nextSection: !!document.querySelector('.view-panel .sec-next'),
        nextRows: [...document.querySelectorAll('.view-panel .sec-next a.next-row .t-id')].map((node) => node.textContent),
        hasBranchPanel: Boolean(panel?.querySelector('.bt-sec')),
        branches: Boolean(panel?.querySelector('.bt-sec')),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    const clickView = async (key) => {
      await page.click(`#viewTab-${key}`)
      await page.waitFor(`document.querySelector('#viewTab-${key}')?.getAttribute('aria-selected') === 'true' && document.querySelector('#viewPanel')?.getAttribute('aria-labelledby') === 'viewTab-${key}'`, { label: `switch to ${key}` })
    }

    // --- Overview: project state and delivery; milestones are summaries only ---
    let view = await snapshot()
    assert.equal(view.title, 'browser-progress-views')
    // T-0405: the 拍板 tab widens to ALL blocked items, so its badge counts them.
    assert.deepEqual(view.tabs.map((tab) => tab.label), ['总览', '版本', '需求池', '协作', '拍板1', '分支'], 'six non-overlapping perspectives are offered (进度 merged into 总览, 需求池 isolated, 分支 read-only)')
    assert.deepEqual(view.tabs.map((tab) => tab.key), ['overview', 'versions', 'pool', 'coordination', 'decision', 'branches'])
    assert.equal(view.tablistRole, 'tablist')
    assert.equal(view.tablistLabel, '观测视角')
    assert.ok(view.tabs.every((tab) => tab.role === 'tab' && tab.controls === 'viewPanel'))
    assert.deepEqual(view.tabs.filter((tab) => tab.selected === 'true').map((tab) => tab.key), ['overview'])
    assert.deepEqual(view.tabs.map((tab) => tab.tabIndex), ['0', '-1', '-1', '-1', '-1', '-1'])
    assert.equal(view.panelRole, 'tabpanel')
    assert.equal(view.panelLabelledBy, 'viewTab-overview')
    assert.equal(view.view, 'overview')
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}`, 'default overview keeps a clean shareable URL')
    assert.deepEqual(view.sections, ['当前版本驾驶舱', '正在做', '接下来', '近期完成'], 'overview leads with the current-version cockpit, then action queues and recent completions')
    const jumpCount = await page.evaluate("document.querySelectorAll('.counts .count-jump').length")
    assert.ok(jumpCount >= 4, 'header count chips are clickable jump entries (T-0401)')
    assert.equal(view.hasBranchPanel, false, 'no repository snapshot means no fabricated branch panel')
    assert.deepEqual(view.concl, [], 'the duplicate conclusion card is removed from the overview')
    assert.ok(view.text.includes(progressText), 'overview shows the active task latest progress')
    assert.equal(view.nextSection, true, 'overview owns the ready-task queue now that milestones carry no tasks')
    assert.deepEqual(view.nextRows, [ids.readyP0, ids.designReady], 'ready tasks are listed by priority outside milestones')
    assert.deepEqual(view.unitRows, [], 'the overview never renders a flat task table')
    assert.deepEqual(view.doneIds, [ids.evidenceMissing, ids.implDone, ids.designDone, ids.baseDone], 'overview recent completions are newest-first')
    assert.deepEqual(view.versions, ['v1.0.0', 'v1.0.0', 'v1.0.0', 'v1.0.0'], 'recent completions show the owning version number, not raw done tags')
    const cockpit = await page.evaluate(`(() => {
      const dash = document.querySelector('.view-panel .sec-overview-dashboard');
      const ready = dash?.querySelector('.ov-card--ready');
      const burn = dash?.querySelector('.ov-card--burndown');
      const attention = dash?.querySelector('.ov-card--attention');
      return {
        versionCode: dash?.dataset.versionCode || '',
        cards: dash?.querySelectorAll('.ov-card').length || 0,
        readyPct: ready?.querySelector('.ov-gauge__value')?.textContent || '',
        readyVerdict: ready?.querySelector('.ov-card__verdict')?.textContent || '',
        readyChecks: [...(ready?.querySelectorAll('.ov-check__item') || [])].map((item) => item.classList.contains('is-ok')),
        cardTitles: [...(dash?.querySelectorAll('.ov-card__title') || [])].map((node) => node.textContent),
        statusCard: dash?.querySelectorAll('.ov-card--status, .ov-status, .g1-ring, .g1-legend').length || 0,
        burndownMeta: burn?.querySelector('.ov-card__meta')?.textContent || '',
        burndownAria: burn?.querySelector('.ov-burn-chart')?.getAttribute('aria-label') || '',
        burndownSvg: Boolean(burn?.querySelector('.ov-burn-svg')),
        burndownLine: Boolean(burn?.querySelector('.ov-burn-line')),
        burndownIdeal: burn?.querySelectorAll('.ov-burn-ideal, .ov-burn-ideal-line').length || 0,
        bars: [...(dash?.querySelectorAll('.ov-msbar') || [])].map((row) => ({
          cls: row.className,
          code: row.dataset.milestone || '',
          name: row.querySelector('.ov-msbar__name')?.textContent,
          state: row.querySelector('.ov-msbar__state')?.textContent,
          fig: row.querySelector('.ov-msbar__fig')?.textContent,
          accept: row.querySelector('.ov-msbar__accept')?.textContent,
          segs: [...row.querySelectorAll('.ov-msbar__seg')].map((seg) => seg.title),
          href: row.querySelector('.ov-msbar__name')?.getAttribute('href') || '',
          target: row.querySelector('.ov-msbar__name')?.getAttribute('target') || '',
        })),
        attentionTags: [...(attention?.querySelectorAll('.ov-risk__tag') || [])].map((tag) => tag.textContent),
        embedded: document.querySelectorAll('.view-panel .mbody, .view-panel .mtoggle, .view-panel .mtask-list, .view-panel .sec-milestones, .view-panel .sec-milestones a.trow, .view-panel .ver-task').length,
      };
    })()`)
    assert.equal(cockpit.versionCode, 'v1.0.0', 'cockpit is scoped to the active version')
    assert.equal(cockpit.cards, 4, 'four graphic cards explain the current version')
    assert.deepEqual(cockpit.cardTitles, ['发版就绪度', '燃尽图', '里程碑推进', '待处理与风险'])
    assert.equal(cockpit.statusCard, 0, 'the task mix chart is removed')
    assert.equal(cockpit.readyVerdict, '未就绪')
    assert.equal(cockpit.readyPct, '0%', 'no release check passes while tasks, acceptance and notes are open')
    assert.deepEqual(cockpit.readyChecks, [false, false, false, false])
    // 燃尽图：当前版本 8 个任务，已完成 4 个 → 剩余 4 个（不含已取消）。
    assert.equal(cockpit.burndownMeta, '剩余 4/8')
    assert.match(cockpit.burndownAria, /当前版本燃尽图：共 8 个任务/)
    assert.match(cockpit.burndownAria, /当前剩余 4 个/)
    assert.equal(cockpit.burndownSvg, true, 'burndown renders as an SVG chart')
    assert.equal(cockpit.burndownLine, true)
    assert.equal(cockpit.burndownIdeal, 0, 'no ideal line without a version due date')
    assert.equal(cockpit.bars.length, 2, 'one stacked progress bar per milestone')
    assert.deepEqual(cockpit.bars.map((row) => row.code), [activeMilestone.code, doneMilestone.code], 'blocked milestone precedes the completed one')
    assert.match(cockpit.bars[0].cls, /ov-msbar--blocked/)
    assert.equal(cockpit.bars[0].state, '阻塞')
    assert.equal(cockpit.bars[0].fig, '3/7 · 43%')
    assert.equal(cockpit.bars[0].accept, '未验收')
    assert.deepEqual(cockpit.bars[0].segs, ['已完成 3', '进行中 1', '阻塞 1', '待开始 2'])
    assert.equal(cockpit.bars[0].target, '_blank')
    assert.ok(cockpit.bars[0].href.includes('#' + activeMilestone.code), 'milestone bar title opens its own detail')
    assert.match(cockpit.bars[1].cls, /ov-msbar--done/)
    assert.equal(cockpit.bars[1].state, '已完成')
    assert.equal(cockpit.bars[1].fig, '1/1 · 100%')
    assert.match(cockpit.bars[1].accept, /待验收|已验收/, 'a fully done milestone shows its acceptance state')
    assert.deepEqual(cockpit.attentionTags, ['阻塞', '待验收', '版本说明'], 'risk card lists the blocked task, the milestone awaiting acceptance and missing notes')
    assert.equal(cockpit.embedded, 0, 'no legacy milestone rows, toggles or embedded task lists remain in the overview')
    assert.equal(view.overflow, 0)
    await capture('view-overview.png')

    // --- Coordination: people/handoff/freshness/reconciliation; no milestone or branch duplication ---
    await clickView('coordination')
    view = await snapshot()
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=coordination`)
    assert.equal(view.marker, 'same-document', 'switching perspectives never reloads the page')
    assert.equal(view.view, 'coordination')
    // T-0406: 需要协调 retired — blocked on 拍板 tab, stale in 近期完成 · 待核验.
    assert.deepEqual(view.sections, ['活跃持有者', '待接手', '近期完成 · 待核验'])
    assert.equal(view.nextSection, true, 'coordination frames the ready queue as work to pick up')
    assert.deepEqual(view.nextRows, [ids.readyP0, ids.designReady])
    assert.deepEqual(view.unitRows, [])
    assert.equal(view.hasBranchPanel, false, 'branch status is not repeated in coordination')
    assert.equal(view.text.includes('feature/'), false)
    assert.ok(view.sections.indexOf('待接手') < view.sections.indexOf('近期完成 · 待核验'), 'handoff queue is read before completed work')
    assert.equal(view.concl.length, 1)
    assert.match(view.concl[0], /协作观察/)
    assert.match(view.concl[0], /1 个负责人 \/ 会话正在推进/)
    assert.match(view.concl[0], /近 24 小时 4 项，其中 1 项证据或版本待补/)
    const coordination = await page.evaluate(`(() => ({
      owners: [...document.querySelectorAll('.view-panel .owner-card')].map((card) => ({
        name: card.querySelector('.owner-name')?.textContent,
        count: card.querySelector('.owner-count')?.textContent,
        tasks: [...card.querySelectorAll('a.owner-task')].map((row) => ({ id: row.querySelector('.t-id')?.textContent, title: row.querySelector('.owner-task-title')?.textContent, when: row.querySelector('.owner-when')?.innerText.replace(/\\s+/g, ' ').trim() })),
      })),
      readyTitle: document.querySelector('.view-panel .sec-next .sec-title')?.textContent,
      ready: [...document.querySelectorAll('.view-panel a.next-row .t-id')].map((node) => node.textContent),
      recentIds: [...document.querySelectorAll('.view-panel .sec-coordination-recent a.done-row .t-id')].map((node) => node.textContent),
    }))()`)
    assert.equal(coordination.owners.length, 1)
    assert.match(coordination.owners[0].name, /^tester(@[0-9a-f]{8})?$/)
    assert.equal(coordination.owners[0].count, '1 项进行中')
    assert.deepEqual(coordination.owners[0].tasks.map((task) => task.id), [ids.active])
    assert.match(coordination.owners[0].tasks[0].when, /刚刚|\d+ 分钟前|\d+ 小时前|\d+ 天前|\d{2}:\d{2}|昨天|前天/)
    assert.equal(coordination.readyTitle, '待接手')
    assert.deepEqual(coordination.ready, [ids.readyP0, ids.designReady])
    assert.deepEqual(coordination.recentIds, [ids.evidenceMissing, ids.implDone, ids.designDone, ids.baseDone])
    assert.deepEqual(view.versions, ['v1.0.0', 'v1.0.0', 'v1.0.0', 'v1.0.0'], 'coordination recent rows show the owning version number')
    assert.deepEqual(view.missingVersion, ['未记录版本'])
    // T-0406: blocked work needing coordination now lives on the 拍板 tab —
    // verify visibility there, then return to coordination for the roving test.
    await page.click('#viewTab-decision')
    await page.waitFor("document.querySelector('#viewTab-decision')?.getAttribute('aria-selected') === 'true'", { label: 'decision for visibility check' })
    assert.equal(await page.evaluate("document.body.innerText.includes('等待验收环境确认')"), true, 'blocked work needing a decision remains visible on the 拍板 tab')
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'back to coordination' })
    assert.equal(view.overflow, 0)
    await capture('view-coordination.png')

    // Keyboard roving tabs wrap across the two perspectives.
    const afterArrowRight = await page.evaluate(`(() => {
      const current = document.querySelector('#viewTab-coordination');
      current.focus();
      current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      return { focus: document.activeElement?.id, selected: document.querySelector('.view-tab[aria-selected="true"]')?.id, url: location.pathname + location.search };
    })()`)
    assert.deepEqual(afterArrowRight, { focus: 'viewTab-decision', selected: 'viewTab-decision', url: `/progress?id=${encodeURIComponent(projectId)}&view=decision` }, 'ArrowRight moves to 待拍板 and moves focus')
    const afterArrowLeft = await page.evaluate(`(() => {
      const current = document.querySelector('#viewTab-overview');
      current.focus();
      current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      return { focus: document.activeElement?.id, selected: document.querySelector('.view-tab[aria-selected="true"]')?.id, url: location.pathname + location.search };
    })()`)
    assert.deepEqual(afterArrowLeft, { focus: 'viewTab-branches', selected: 'viewTab-branches', url: `/progress?id=${encodeURIComponent(projectId)}&view=branches` }, 'ArrowLeft wraps to the last perspective (分支)')

    // A silent poll refresh keeps the selected perspective and updates live facts.
    await clickView('overview')
    const liveProgress = '实时写回：总览保持选中并自动刷新进展'
    run(['note', 'progress', ids.active, liveProgress], 'live progress while viewing overview')
    await page.waitFor(`document.querySelector('#viewPanel')?.innerText.includes(${JSON.stringify(liveProgress)})`, { label: 'overview refreshes live progress', timeout: 9000 })
    view = await snapshot()
    assert.equal(view.view, 'overview', 'polling refresh does not reset the perspective')
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}`)
    assert.equal(view.marker, 'same-document')

    // A shared deep link restores the coordination lens; unknown and retired lenses fall back to overview.
    const deep = await browser.newPage()
    await deep.setViewport(880, 886)
    await deep.goto(`${url}&view=coordination`)
    await deep.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true' && document.querySelector('.counts')", { label: 'coordination deep link restored' })
    const restored = await deep.evaluate(`({
      selected: document.querySelector('.view-tab[aria-selected="true"]')?.id,
      sections: [...document.querySelectorAll('.view-panel .sec-title')].map((node) => node.textContent),
      labelledBy: document.querySelector('#viewPanel')?.getAttribute('aria-labelledby'),
    })`)
    assert.deepEqual(restored, { selected: 'viewTab-coordination', sections: ['活跃持有者', '待接手', '近期完成 · 待核验'], labelledBy: 'viewTab-coordination' })
    for (const retired of ['not-a-real-view', 'progress', 'outcome', 'delivery', 'execution']) {
      await deep.goto(`${url}&view=${retired}`)
      await deep.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('.counts')", { label: `${retired} falls back to overview` })
      assert.equal(await deep.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.textContent"), '总览')
      assert.deepEqual(await deep.evaluate("[...document.querySelectorAll('.view-tab')].map((node) => node.textContent)"), ['总览', '版本', '需求池', '协作', '拍板1', '分支'])
    }

    // Both perspectives stay within a narrow right-sidebar width without horizontal scrolling.
    await page.setViewport(420, 900)
    await page.goto(url)
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('.view-panel')", { label: 'narrow overview rendered' })
    for (const key of ['overview', 'coordination']) {
      await clickView(key)
      const narrow = await page.evaluate(`({ overflow: document.documentElement.scrollWidth - window.innerWidth, tabsFit: (() => { const nav = document.querySelector('.views'); return nav.scrollWidth <= nav.clientWidth + 1; })() })`)
      assert.ok(narrow.overflow <= 0, `${key}: narrow layout has no horizontal overflow`)
      assert.equal(narrow.tabsFit, true, `${key}: both perspective tabs fit in the narrow layout`)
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
