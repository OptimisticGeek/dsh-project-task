import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return result.stdout
}

function json(result, label) {
  return JSON.parse(ok(result, label))
}

const quoted = (value) => JSON.stringify(value)

/** Visible view plus the navigation state users can actually observe. */
function detailState(page) {
  return page.evaluate(`(() => {
    const scope = document.getElementById('scope-view');
    const detail = document.getElementById('detail');
    const nav = document.getElementById('context-nav');
    const error = document.getElementById('error');
    return {
      title: document.title,
      hash: location.hash,
      path: location.pathname,
      view: scope && !scope.hidden ? document.querySelector('.scope-page')?.dataset.view : (detail && !detail.hidden ? 'task' : 'none'),
      scopeTitle: scope && !scope.hidden ? document.getElementById('scope-title')?.textContent : null,
      taskTitle: detail && !detail.hidden ? document.getElementById('task-title')?.textContent : null,
      crumbs: [...document.querySelectorAll('.context-crumb')].map((element) => element.textContent),
      crumbTargets: [...document.querySelectorAll('.context-crumb--link')].map((element) => element.getAttribute('data-nav-target')),
      back: Boolean(document.querySelector('[data-nav=back]')),
      forward: Boolean(document.querySelector('[data-nav=forward]')),
      navHidden: nav ? nav.hidden : null,
      error: error && !error.hidden ? document.getElementById('error-title')?.textContent : null,
      errorMessage: error && !error.hidden ? document.getElementById('error-message')?.textContent : null,
      scrollY: window.scrollY,
    };
  })()`)
}

function waitDetail(page, view, hash, titlePart) {
  return page.waitFor(`(() => {
    const loading = document.getElementById('loading');
    if (!loading || !loading.hidden) return false;
    const scope = document.getElementById('scope-view');
    const detail = document.getElementById('detail');
    const visible = scope && !scope.hidden ? document.querySelector('.scope-page')?.dataset.view : (detail && !detail.hidden ? 'task' : 'none');
    return visible === ${quoted(view)} && location.hash === ${quoted(hash)} && document.title.includes(${quoted(titlePart)});
  })()`, { label: `${view} ${hash}` })
}

test('real browser: task, milestone and overview views render, navigate, go back/forward and recover from errors', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  try {
    const root = await initProject(world, 'browser-alpha')
    // org v2 fixture (阶段层已退役, 2026-12-28): one active version carries
    // two named milestones; tasks attach directly via --milestone.
    const version = json(runCli(world, root, ['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate', '--by', 'tester', '--json']), 'version create')
    assert.equal(version.version.code, 'v1.0.0')
    assert.equal(version.activated, true)
    const created = json(runCli(world, root, ['milestone', 'create', '--name', '交付导航', '--description', '让每个层级都能直达与返回', '--deliverable', '可验收的详情页', '--criteria', '页面可直达可返回', '--by', 'tester', '--json']), 'milestone create')
    const milestoneCode = created.milestone.code
    assert.equal(created.milestone.versionCode, 'v1.0.0')
    assert.equal(created.milestone.versionSeq, 2, 'the version auto-creates its 默认里程碑 as seq 1')
    const second = json(runCli(world, root, ['milestone', 'create', '--name', '界面验收', '--description', '界面层验收范围与边界', '--deliverable', '界面验收记录', '--by', 'tester', '--json']), 'milestone create 2')
    const secondCode = second.milestone.code
    const create = (title, extra = []) => json(runCli(world, root, ['create', '--title', title, '--priority', 'P1', '--by', 'tester', '--json', ...extra]), `create ${title}`).task
    const archived = create('已归档的数据任务', ['--milestone', milestoneCode])
    const doing = create('正在推进的数据任务', ['--milestone', milestoneCode])
    const queued = create('待开始的界面任务', ['--milestone', secondCode])
    for (const args of [
      ['start', archived.id, '--by', 'tester'],
      ['done', archived.id, '--version', 'v1.0.0', '--evidence', '归档前已验证', '--by', 'tester'],
      ['admin', 'archive', archived.id],
      ['start', doing.id, '--by', 'tester'],
      ['note', 'progress', doing.id, '投影已完成，等待界面验证', '--by', 'tester'],
      ['note', 'decision', doing.id, '决策：采用双载体路由方案。原因是需要同时兼容两种载体。', '--by', 'tester'],
    ]) ok(runCli(world, root, args), args.join(' '))

    const config = await readRegistry(world)
    const [projectId] = Object.keys(config.projects)
    const port = await freePort()
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const base = `${origin}/detail?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 760, height: 900 })
    assert.ok(browser, 'browser instance should launch when a browser binary exists')
    const shots = process.env.PTASK_SCREENSHOT_DIR
    if (shots) await mkdir(shots, { recursive: true })
    const capture = async (page, name) => { if (shots) await page.screenshot(path.join(shots, name)) }

    /* -------- a task flows into its milestone and the project overview -------- */
    const page = await browser.newPage()
    await page.goto(`${base}#${doing.id}`)
    let state = await detailState(page)
    assert.equal(state.view, 'task')
    assert.equal(state.hash, `#${doing.id}`)
    assert.match(state.title, new RegExp(`^${doing.id} · 正在推进的数据任务 — ptask$`))
    assert.equal(state.taskTitle, '正在推进的数据任务')
    // org v2: the breadcrumb shows the milestone display label (v1.0.0-M2); the
    // version itself has no page of its own.
    assert.deepEqual(state.crumbs, ['browser-alpha', 'v1.0.0-M2', doing.id])
    assert.deepEqual(state.crumbTargets, ['overview', milestoneCode])
    assert.equal(state.back, false, 'a directly opened deep link has no earlier in-page entry')
    assert.equal(state.forward, false)
    assert.equal(state.error, null)
    assert.match(await page.evaluate("document.getElementById('detail').innerText"), /投影已完成，等待界面验证/)
    // P1：关键决策改为 L4 折叠（默认关、计数 pill）；展开后全文可读。
    const decisionBlock = await page.evaluate(`(() => {
      const section = document.getElementById('decision-section');
      if (!section) return null;
      const fold = section.querySelector('details');
      return {
        hidden: section.hidden,
        open: Boolean(fold && fold.open),
        summary: fold ? fold.querySelector('summary').innerText.replace(/\\s+/g, ' ').trim() : '',
        text: fold ? fold.innerText.replace(/\\s+/g, ' ').trim() : '',
      };
    })()`)
    assert.ok(decisionBlock, 'the task page renders the key-decision fold')
    assert.equal(decisionBlock.hidden, false)
    assert.equal(decisionBlock.open, false, 'key decisions start folded with a count pill')
    assert.match(decisionBlock.summary, /关键决策/)
    assert.match(decisionBlock.summary, /1 条/)
    await page.click('#decision-section details > summary')
    await page.waitFor("document.getElementById('decision-section').querySelector('details').open === true", { label: 'decision fold expands' })
    const decisionText = await page.evaluate(`document.getElementById('decision-key-list').innerText.replace(/\\s+/g, ' ').trim()`)
    assert.match(decisionText, /决策：采用双载体路由方案/)
    assert.match(decisionText, /原因是需要同时兼容两种载体/, 'the full decision reads after one expand')
    assert.equal(decisionText.includes('交付物'), false, 'deliverables are no longer duplicated under key decisions')
    const decisionOverflow = await page.evaluate(`(() => {
      const items = [...document.querySelectorAll('#decision-section .decision-key-item')];
      return {
        page: document.documentElement.scrollWidth <= window.innerWidth + 1,
        items: items.every((item) => item.scrollWidth <= item.clientWidth + 1),
      };
    })()`)
    assert.equal(decisionOverflow.page, true, 'the task page has no horizontal scroll')
    assert.equal(decisionOverflow.items, true, 'decision text never overflows its card')
    const doingBrief = await page.evaluate(`({
      heading: document.getElementById('conclusion-heading').textContent,
      answer: document.getElementById('conclusion').textContent,
      questionDataset: document.getElementById('detail').dataset.conclusionQuestion,
      basis: document.getElementById('detail').dataset.conclusionBasis,
    })`)
    assert.equal(doingBrief.heading, '现在在做什么？')
    assert.equal(doingBrief.questionDataset, '现在在做什么？')
    assert.equal(doingBrief.basis, 'progress')
    assert.equal(doingBrief.answer, '投影已完成，等待界面验证', 'the lead shows real progress without repeating the H1 title')
    // P2：SVG 关联图谱已删除（D4/T9），「归属与依赖」改为折叠行列表；纯组织
    // 归属不挣得折叠（§3.3「仅存在依赖时」），且无 .relation-graph SVG 残留。
    const relationsState = await page.evaluate(`({
      hidden: document.getElementById('relations-section').hidden,
      rows: document.querySelectorAll('#relations-rows .relation-row').length,
      summary: document.getElementById('relations-count').textContent,
      svg: document.querySelectorAll('#relations-section svg').length,
      legacyGraph: document.querySelectorAll('.relation-graph').length,
    })`)
    assert.equal(relationsState.hidden, true, 'a task with only milestone/self affiliation earns no relations fold')
    assert.equal(relationsState.rows, 0)
    assert.equal(relationsState.summary, '', 'no empty-fold placeholder or relation count is shown')
    assert.equal(relationsState.svg, 0, 'no SVG graph remains in the fold')
    assert.equal(relationsState.legacyGraph, 0, 'the old .relation-graph container is gone')
    await capture(page, 'detail-task.png')

    await page.click(`.context-crumb[data-nav-target="${milestoneCode}"]`)
    await waitDetail(page, 'milestone', `#${milestoneCode}`, `里程碑 · 交付导航`)
    state = await detailState(page)
    assert.equal(state.scopeTitle, '交付导航')
    assert.equal(state.taskTitle, null)
    assert.deepEqual(state.crumbs, ['browser-alpha', 'v1.0.0-M2'])
    assert.deepEqual(state.crumbTargets, ['overview'])
    assert.equal(state.back, true)
    assert.equal(state.forward, false)
    assert.equal(state.error, null)
    let block = await page.evaluate(`(() => {
      const hero = document.querySelector('.scope-head');
      const meter = hero.querySelector('.pbar');
      return {
        label: meter.getAttribute('aria-label'),
        text: hero.innerText.replace(/\\s+/g, ' ').trim(),
        siblings: [...document.querySelectorAll('.scope-sibling-list .scope-sibling-row')].map((row) => [row.dataset.milestone, row.classList.contains('scope-sibling-row--current'), row.getAttribute('aria-current')]),
        tasks: [...document.querySelectorAll('#scope-view .scope-task')].map((item) => [item.dataset.task, item.classList.contains('scope-task--archived')]),
      };
    })()`)
    // P1：结构页 hero 改为基线 pbar（role=img＋aria-label 全量计数）＋counts 行。
    assert.match(block.label, /已完成 1/)
    assert.match(block.label, /已取消 0/)
    for (const pattern of [/1\/2/, /1 已完成/, /1 进行中/, /0 待开始/, /0 阻塞/, /0 已取消/]) assert.match(block.text, pattern)
    assert.deepEqual(new Map(block.tasks), new Map([[doing.id, false], [archived.id, true]]))
    // org v2 L3：同版本里程碑兄弟列表——当前行高亮＋aria-current，其余行按序。
    assert.deepEqual(block.siblings, [[milestoneCode, true, 'page'], ['M-0001', false, null], [secondCode, false, null]])
    const versionBox = await page.evaluate(`(() => {
      const box = document.querySelector('.scope-version-box');
      if (!box) return null;
      return {
        title: box.querySelector('.scope-section__title')?.textContent || '',
        count: box.querySelector('.count-pill')?.textContent || '',
        badges: [...box.querySelectorAll('.scope-version-box__meta .status-badge')].map((item) => item.textContent),
        desc: box.querySelector('.scope-version-box__desc')?.textContent || '',
        rows: [...box.querySelectorAll('.scope-version-box__row')].map((row) => [row.querySelector('.scope-version-box__label')?.textContent || '', (row.querySelector('.scope-version-box__text')?.textContent || row.querySelector('ul.scope-criteria')?.textContent || '').trim()]),
      };
    })()`)
    assert.ok(versionBox, 'the milestone page renders the version membership box')
    assert.equal(versionBox.title, '所属版本')
    assert.equal(versionBox.count, 'v1.0.0 · 测试版本')
    assert.deepEqual(versionBox.badges, ['进行中'])
    assert.ok(versionBox.desc.includes('目标/范围/验收口径'))
    assert.ok(versionBox.rows.some(([label, text]) => label === '交付物' && text.includes('可验收的详情页')))
    assert.ok(versionBox.rows.some(([label, text]) => label === '验收口径' && text.includes('页面可直达可返回')))
    await capture(page, 'detail-milestone.png')

    // Archived completed work uses the same readable delivery layout: short
    // lead, scannable result points, completion metadata, no duplicate list.
    await page.click(`.scope-task[data-task="${archived.id}"]`)
    await waitDetail(page, 'task', `#${archived.id}`, '已归档的数据任务')
    const archivedBrief = await page.evaluate(`({
      heading: document.getElementById('conclusion-heading').textContent,
      lead: document.getElementById('conclusion').textContent,
      points: [...document.querySelectorAll('#delivery-points li')].map((item) => item.textContent),
      listHidden: document.getElementById('delivery-points').hidden,
      // P2：验收并入结论卡脚；无剩余验收项时脚整体隐藏（不再独立验收卡）。
      acceptanceFootHidden: document.getElementById('acceptance-foot').hidden,
      evidenceCardExists: Boolean(document.getElementById('evidence-section')),
      stripHidden: document.getElementById('completion-strip').hidden,
      version: document.getElementById('done-version').textContent,
    })`)
    assert.equal(archivedBrief.heading, '这项任务交付了什么？')
    assert.equal(archivedBrief.lead, '已完成并归档。', 'archived delivery lead is concise and does not repeat the title')
    assert.deepEqual(archivedBrief.points, ['归档前已验证'])
    assert.equal(archivedBrief.listHidden, false)
    assert.equal(archivedBrief.acceptanceFootHidden, true, 'evidence already shown as card points leaves no acceptance foot')
    assert.equal(archivedBrief.evidenceCardExists, false, 'the standalone acceptance card no longer exists in the DOM')
    assert.equal(archivedBrief.stripHidden, false)
    assert.equal(archivedBrief.version, 'v1.0.0')
    await page.evaluate('history.back()')
    await waitDetail(page, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')

    await page.click('.context-crumb[data-nav-target="overview"]')
    await waitDetail(page, 'overview', '#overview', '项目总览 · browser-alpha')
    state = await detailState(page)
    assert.equal(state.scopeTitle, '项目总览')
    assert.equal(state.taskTitle, null)
    assert.deepEqual(state.crumbs, ['browser-alpha'])
    assert.deepEqual(state.crumbTargets, [])
    assert.equal(state.back, true)
    assert.equal(state.forward, false)
    block = await page.evaluate(`(() => {
      const hero = document.querySelector('.scope-head');
      const ring = hero.querySelector('.g1');
      return {
        ringRole: ring ? ring.getAttribute('role') : null,
        ringLabel: ring ? ring.getAttribute('aria-label') : null,
        legend: [...hero.querySelectorAll('.g1-legend__item')].map((item) => [item.querySelector('.g1-legend__label').textContent, item.querySelector('.g1-legend__count').textContent]),
        hasPbar: Boolean(hero.querySelector('.pbar')),
        hasCounts: Boolean(hero.querySelector('.counts')),
        text: hero.innerText.replace(/\\s+/g, ' ').trim(),
        stats: [...document.querySelectorAll('.scope-stat')].map((item) => item.innerText.replace(/\\s+/g, ' ').trim()),
        versionHeads: [...document.querySelectorAll('.scope-version-head')].map((item) => ({
          code: item.querySelector('.scope-version-code')?.textContent || null,
          name: item.querySelector('.scope-version-name')?.textContent || '',
          active: item.classList.contains('scope-version-head--active'),
        })),
        rows: [...document.querySelectorAll('.g2-row')].map((item) => ({
          milestone: item.dataset.milestone,
          value: item.querySelector('.g2-value')?.textContent || '',
          title: item.querySelector('.scope-card__title')?.textContent || '',
        })),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    // P2：总览 hero 的 pbar＋counts 行由 G1 状态分布环圈＋只读图例替代（§6.8）；
    // 大 % 保留，环圈空心不载数字。
    assert.equal(block.ringRole, 'img')
    assert.match(block.ringLabel, /已完成 1/)
    assert.match(block.ringLabel, /进行中 1/)
    assert.match(block.ringLabel, /待开始 1/)
    assert.deepEqual(block.legend, [['已完成', '1'], ['进行中', '1'], ['阻塞', '0'], ['待开始', '1'], ['已取消', '0']])
    assert.equal(block.hasPbar, false, 'the overview hero no longer renders the segmented bar')
    assert.equal(block.hasCounts, false, 'counts moved into the read-only G1 legend')
    assert.match(block.text, /1\/3 已完成/)
    // org v2 L3 指标行：里程碑（不含需求池 default）/版本/未归档任务/已归档。
    assert.deepEqual(block.stats, ['3 里程碑', '1 版本', '2 未归档任务', '1 已归档'])
    // org v2 L2：版本分组头＋每个版本一组 G2 里程碑行（含版本自带的默认里程碑）。
    assert.equal(block.versionHeads.length, 1)
    assert.equal(block.versionHeads[0].code, 'v1.0.0')
    assert.equal(block.versionHeads[0].name, '测试版本')
    assert.equal(block.versionHeads[0].active, true)
    assert.deepEqual(block.rows.map((row) => row.milestone), ['M-0001', milestoneCode, secondCode])
    assert.equal(block.rows[0].value, '0/0 · 0%')
    assert.equal(block.rows[0].title, '默认里程碑')
    assert.equal(block.rows[1].value, '1/2 · 50%')
    assert.equal(block.rows[1].title, '交付导航')
    assert.equal(block.rows[2].value, '0/1 · 0%')
    assert.equal(block.rows[2].title, '界面验收')
    assert.ok(block.overflow <= 0, 'overview fits a narrow sidebar without horizontal scrolling')
    await capture(page, 'detail-overview.png')

    await page.click(`.scope-milestone-card[data-milestone="${secondCode}"] .scope-card__title`)
    await waitDetail(page, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    state = await detailState(page)
    assert.equal(state.scopeTitle, '界面验收')
    assert.equal(state.back, true)
    assert.equal(state.forward, false)
    block = await page.evaluate(`({
      label: document.querySelector('.scope-head .pbar').getAttribute('aria-label'),
      badge: document.querySelector('.scope-head .status-badge').textContent,
      active: [...document.querySelectorAll('.scope-task-list:not(.scope-task-list--archived) .scope-task')].map((item) => item.dataset.task),
      archived: document.querySelectorAll('.scope-archived .scope-task').length,
    })`)
    assert.match(block.label, /已完成 0/)
    assert.match(block.label, /待开始 1/)
    assert.equal(block.badge, '待开始')
    assert.deepEqual(block.active, [queued.id])
    assert.equal(block.archived, 0)
    await page.click('.context-crumb[data-nav-target="overview"]')
    await waitDetail(page, 'overview', '#overview', '项目总览')
    await page.click(`.scope-milestone-card[data-milestone="${milestoneCode}"] .scope-card__title`)
    await waitDetail(page, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')
    state = await detailState(page)
    assert.equal(state.scopeTitle, '交付导航')
    assert.equal(state.error, null)

    /* -------- native history, explicit back/forward, duplicates and scroll restore -------- */
    const historyPage = await browser.newPage()
    await historyPage.setViewport(760, 360)
    await historyPage.goto(`${base}#overview`)
    await waitDetail(historyPage, 'overview', '#overview', '项目总览')
    state = await detailState(historyPage)
    assert.equal(state.back, false)
    assert.equal(state.forward, false)
    await historyPage.click(`.scope-milestone-card[data-milestone="${milestoneCode}"] .scope-card__title`)
    await waitDetail(historyPage, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')
    await historyPage.click(`.scope-sibling-row[data-milestone="${secondCode}"]`)
    await waitDetail(historyPage, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    await historyPage.click('.context-crumb[data-nav-target="overview"]')
    await waitDetail(historyPage, 'overview', '#overview', '项目总览')
    state = await detailState(historyPage)
    assert.equal(state.back, true)
    assert.equal(state.forward, false)

    const scrolled = await historyPage.evaluate('(() => { window.scrollTo(0, 240); return window.scrollY })()')
    assert.ok(scrolled > 50, `fixture overview should be scrollable at this viewport, got ${scrolled}`)
    await new Promise((resolve) => setTimeout(resolve, 80))
    await historyPage.evaluate('history.back()')
    await waitDetail(historyPage, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    state = await detailState(historyPage)
    assert.equal(state.back, true)
    assert.equal(state.forward, true, 'native back reveals the forward control')
    await historyPage.evaluate('history.forward()')
    await waitDetail(historyPage, 'overview', '#overview', '项目总览')
    await new Promise((resolve) => setTimeout(resolve, 120))
    state = await detailState(historyPage)
    assert.ok(Math.abs(state.scrollY - scrolled) <= 1, `forward should restore the overview scroll position: expected ${scrolled}, got ${state.scrollY}`)
    assert.equal(state.forward, false)

    await historyPage.click('[data-nav=back]')
    await waitDetail(historyPage, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    state = await detailState(historyPage)
    assert.equal(state.back, true)
    assert.equal(state.forward, true)
    await historyPage.click('[data-nav=forward]')
    await waitDetail(historyPage, 'overview', '#overview', '项目总览')
    state = await detailState(historyPage)
    assert.equal(state.forward, false)

    await historyPage.evaluate('history.back()')
    await waitDetail(historyPage, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    await historyPage.evaluate('history.back()')
    await waitDetail(historyPage, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')
    state = await detailState(historyPage)
    assert.equal(state.back, true)
    assert.equal(state.forward, true)
    // A new branch truncates forward history.
    await historyPage.click(`.scope-sibling-row[data-milestone="${secondCode}"]`)
    await waitDetail(historyPage, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    state = await detailState(historyPage)
    assert.equal(state.back, true)
    assert.equal(state.forward, false, 'navigating to a new branch drops forward entries')
    // Visit the same milestone twice in one trail, then walk back and forward
    // across the duplicate to ensure controls follow real history entries.
    await historyPage.click(`.scope-sibling-row[data-milestone="${milestoneCode}"]`)
    await waitDetail(historyPage, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')
    await historyPage.evaluate('history.back()')
    await waitDetail(historyPage, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    await historyPage.evaluate('history.back()')
    await waitDetail(historyPage, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')
    state = await detailState(historyPage)
    assert.equal(state.back, true)
    assert.equal(state.forward, true)
    await historyPage.click('[data-nav=forward]')
    await waitDetail(historyPage, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    await historyPage.click('[data-nav=forward]')
    await waitDetail(historyPage, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')
    state = await detailState(historyPage)
    assert.equal(state.back, true)
    assert.equal(state.forward, false, 'the second visit to the milestone is the last entry, not the first')

    /* -------- narrow viewport and explicit error states -------- */
    const narrow = await browser.newPage()
    await narrow.setViewport(390, 860)
    await narrow.goto(`${base}#overview`)
    await waitDetail(narrow, 'overview', '#overview', '项目总览')
    assert.ok(await narrow.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'narrow overview has no horizontal overflow')
    await capture(narrow, 'detail-overview-narrow.png')
    await narrow.click(`.scope-milestone-card[data-milestone="${milestoneCode}"] .scope-card__title`)
    await waitDetail(narrow, 'milestone', `#${milestoneCode}`, '里程碑 · 交付导航')
    assert.ok(await narrow.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'narrow milestone has no horizontal overflow')
    await narrow.click(`.scope-sibling-row[data-milestone="${secondCode}"]`)
    await waitDetail(narrow, 'milestone', `#${secondCode}`, '里程碑 · 界面验收')
    assert.ok(await narrow.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'narrow milestone has no horizontal overflow')
    await capture(narrow, 'detail-milestone-narrow.png')

    const errors = await browser.newPage()
    await errors.goto(`${base}#M-9999`)
    state = await detailState(errors)
    assert.equal(state.view, 'none')
    // P1：错误卡接管内容层（骨架/内容隐藏），但 ctxbar 保留且「最近写回」显示读取失败态。
    assert.equal(state.navHidden, false)
    assert.match(await errors.evaluate("document.querySelector('.ctx-last--failed')?.textContent || ''"), /读取失败/)
    assert.equal(state.error, '没有找到这个里程碑')
    assert.match(state.errorMessage, /没有找到里程碑/)
    for (const [hash, expectedTitle, expectedMessage] of [
      ['#bogus', '页面标识格式不正确', /不是可识别的页面标识/],
      // 阶段页已随 org v2 退役：小写 M- 编号同样不被识别、不自动纠正大小写。
      ['#m-0001', '页面标识格式不正确', /不是可识别的页面标识/],
      ['#T-9999', '没有找到这个任务', /没有找到任务 T-9999/],
    ]) {
      await errors.evaluate(`location.hash = ${quoted(hash)}`)
      await errors.waitFor(`document.getElementById('error')?.hidden === false && document.getElementById('error-title')?.textContent === ${quoted(expectedTitle)}`, { label: `error ${hash}` })
      state = await detailState(errors)
      assert.equal(state.view, 'none')
      assert.equal(state.navHidden, false, 'the ctxbar survives error states')
      assert.equal(state.error, expectedTitle)
      assert.match(state.errorMessage, expectedMessage)
    }

    /* -------- the existing live progress page opens the same detail views -------- */
    const progress = await browser.newPage()
    await progress.setViewport(620, 900)
    await progress.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await progress.waitFor("document.querySelectorAll('.mlist .mrow').length >= 1 && document.querySelectorAll('a[href*=\"#M-\"], a[href*=\"#T-\"]').length >= 2", { label: 'progress links' })
    const progressChrome = await progress.evaluate(`({
      statusNodes: Boolean(document.getElementById('syncText') || document.getElementById('syncDot') || document.getElementById('updatedText')),
      visibleText: document.querySelector('.proj-name')?.parentElement.innerText.replace(/\\s+/g, ' ').trim(),
    })`)
    assert.equal(progressChrome.statusNodes, false, 'the progress header shows data only, no sync-status wording or indicator')
    for (const forbidden of ['已同步', '定时刷新', '正在连接', '上次同步', '连接中断']) assert.equal(progressChrome.visibleText.includes(forbidden), false, `no status copy: ${forbidden}`)
    const progressLinks = await progress.evaluate(`({
      overview: document.querySelector('a.ctx-link')?.getAttribute('href'),
      milestone: document.querySelector('a.mname')?.getAttribute('href'),
      milestoneText: document.querySelector('.mlist .mcard')?.innerText.replace(/\\s+/g, ' ').trim(),
      tasks: [...document.querySelectorAll('a.trow')].map((item) => item.getAttribute('href')),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    })`)
    assert.equal(progressLinks.overview, `/detail?id=${encodeURIComponent(projectId)}&view=progress#overview`)
    assert.equal(progressLinks.milestone, `/detail?id=${encodeURIComponent(projectId)}&view=progress#${milestoneCode}`)
    assert.match(progressLinks.milestoneText, /交付导航/)
    assert.ok(progressLinks.tasks.includes(`/detail?id=${encodeURIComponent(projectId)}&view=progress#${doing.id}`), 'progress page links the active task to detail')
    assert.ok(progressLinks.overflow <= 0)

    // 详情链接在新标签打开（不遮挡、较完整展示），不再是同页跳转或弹框
    const tabAttrs = await progress.evaluate(`(() => ({
      milestone: document.querySelector('a.mname')?.getAttribute('target'),
      task: document.querySelector('a.trow[href$="#${doing.id}"]')?.getAttribute('target'),
    }))()`)
    assert.equal(tabAttrs.milestone, '_blank', 'milestone detail opens in a new tab')
    assert.equal(tabAttrs.task, '_blank', 'task detail opens in a new tab')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    delete process.env.PTASK_DB_PATH
    await cleanupWorld(world)
  }
})
