/**
 * T-0439 / T-0443: real-browser acceptance for the version-first progress page —
 * the 版本 tab (version list, active marker, notes, release checklist,
 * milestones, version tasks, milestone version documents + archive copies),
 * safe Markdown rendering (a literal <script> stays text), URL state, empty
 * states and narrow layouts. Also covers loading / fatal-error /
 * polling-failure states through a tiny local proxy so the read-only page can
 * be held in each state.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const TEMPLATES = fileURLToPath(new URL('../templates/', import.meta.url))

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

function shotDir() {
  // T-0551: default to a system temp dir — full-suite runs must not rewrite the
  // committed docs/assets/v0.1.0-progress evidence screenshots with the current
  // UI. Refreshing the doc screenshots is an explicit opt-in:
  //   PTASK_SCREENSHOT_DIR=docs/assets/v0.1.0-progress node --test <this file>
  return process.env.PTASK_SCREENSHOT_DIR || path.join(os.tmpdir(), 'ptask-progress-shots')
}

const LONG_NOTES = [
  '# v1.0.0 版本说明',
  '',
  '这一版把进度页改成**版本优先**的信息层级，打开页面就能看到当前激活版本与发版就绪度。',
  '',
  '## 本版内容',
  '',
  '- 六标签页：总览、版本、进度、协作、拍板、分支',
  '- 版本说明与 `releaseCheck` 核对清单',
  '- 安全渲染：<script>window.__ptaskXss = true</script> 会原样显示为文字',
  '',
  '> 说明：任何标签都不会被当成页面元素执行。',
  '',
  '1. 默认激活版本置顶',
  '2. 里程碑版本文档可展开全文',
].join('\n')

// Milestone version documents: docs/versions/<version>_M-xxxx.md, one per
// milestone. The H1 carries the milestone code or version-scoped label; the
// backend strips that prefix for the displayed title.
const MS_DOC_A = [
  '# __CODE__ 版本页交付',
  '',
  '## 关键变更',
  '',
  '- 新增**版本**标签页与 `progress.js` 安全渲染',
  '- 保留原有进度、协作、拍板与分支能力',
  '',
  '## 验证',
  '',
  '真实浏览器测试通过。',
].join('\n')

const MS_DOC_B = [
  '# __CODE__ 发版说明',
  '',
  '## 关键变更',
  '',
  '发布核对与里程碑版本文档投影已经接入。',
].join('\n')

const MS_DOC_MISSING = [
  '# M-9999 已删除里程碑的旧版本文档',
  '',
  '这条版本文档指向的里程碑不在当前台账里。',
].join('\n')

test('real browser: 版本 tab lists versions, marks the active one, renders notes safely and shows checklist, milestones, tasks and milestone version documents', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-versions')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const projectId = Object.keys((await readRegistry(world)).projects)[0]

    // v1.0.0 is the active release train; an explicitly created empty milestone
    // covers the empty-task/empty-document states (versions no longer auto-create one).
    const structuredDescription = '背景：旧进度页信息分散。现状：版本、任务与文档需要来回切换。痛点：长段落难扫读，里程碑文档找不到。目标：交付版本优先的进度页与版本说明体系。范围：进度页模板、样式与数据投影。验收口径：版本页可用；安全渲染；里程碑折叠展示任务与文档。'
    run(['version', 'create', 'v1.0.0', '--name', '首个正式版本', '--description', structuredDescription, '--activate'], 'create v1.0.0')
    const defaultMilestone = run(['milestone', 'create', '--name', '空里程碑', '--description', '预留的空里程碑', '--deliverable', '待补充交付物'], 'create empty milestone').milestone
    const msA = run(['milestone', 'create', '--name', '版本页交付', '--description', '版本优先的六标签页与版本页', '--deliverable', '可验收的版本标签页', '--criteria', '版本页可用,安全渲染'], 'create msA').milestone
    const msB = run(['milestone', 'create', '--name', '发版说明', '--description', '完成发版核对与版本说明', '--deliverable', '完整的版本说明与里程碑版本文档清单'], 'create msB').milestone
    const create = (title, milestone, priority = 'P1') => run(['create', '--title', title, '--priority', priority, '--milestone', milestone.code], `create ${title}`).task.id
    const ids = {
      doneA: create('完成版本数据投影', msA, 'P1'),
      doneB: create('完成安全 Markdown 渲染', msA, 'P2'),
      doing: create('实现版本标签页', msB, 'P0'),
      open: create('补充里程碑版本文档', msB, 'P1'),
      blocked: create('等待发版环境确认', msB, 'P1'),
      extra1: create('回归：协作与拍板面板', msB, 'P2'),
      extra2: create('回归：分支与响应式布局', msB, 'P2'),
      extra3: create('补齐键盘与无障碍验证', msB, 'P2'),
    }
    for (const key of ['doneA', 'doneB']) {
      run(['start', ids[key]], `start ${key}`)
      run(['done', ids[key], '--version', 'v1.0.0', '--evidence', `${key} 的交付与验证已记录`], `done ${key}`)
    }
    run(['start', ids.doing], 'start doing')
    run(['note', 'progress', ids.doing, '版本列表与说明区已实现，正在联调'], 'progress doing')
    run(['start', ids.blocked], 'start blocked')
    run(['block', ids.blocked, '--reason', '等待发版环境确认'], 'block blocked')
    // A second, planning-only version (no tasks, no docs yet).
    run(['version', 'create', 'v1.1.0', '--name', '后续计划', '--description', '下一轮的版本说明与验收能力'], 'create v1.1.0')

    assert.ok(defaultMilestone && defaultMilestone.versionCode === 'v1.0.0', 'the explicit empty milestone belongs to v1.0.0')

    // Real-format documents under docs/versions: milestone version documents
    // (docs/versions/<version>_M-xxxx.md) for found milestones, one for a
    // missing milestone (M-9999), one without any body, an ignored legacy
    // task-level file and the version notes document.
    const versionsDir = path.join(root, 'docs', 'versions')
    await mkdir(versionsDir, { recursive: true })
    await writeFile(path.join(versionsDir, `v1.0.0_${msA.code}.md`), MS_DOC_A.replace('__CODE__', msA.code), 'utf8')
    await writeFile(path.join(versionsDir, `v1.0.0_${msB.code}.md`), MS_DOC_B.replace('__CODE__', msB.code), 'utf8')
    await writeFile(path.join(versionsDir, `v1.0.0_${defaultMilestone.code}.md`), '', 'utf8')
    await writeFile(path.join(versionsDir, 'v1.0.0_M-9999.md'), MS_DOC_MISSING, 'utf8')
    await writeFile(path.join(versionsDir, 'v1.0.0_T-9998.md'), '# T-9998 旧任务级文档\n\n不应出现在里程碑文档列表。\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v1.0.0.md'), LONG_NOTES, 'utf8')

    // Start the read-only server only after the fixtures are on disk so the
    // first /api/progress response is not served from the short progress cache.
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const api = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    const labelOf = (code) => (api.milestones.find((entry) => entry.code === code) || {}).milestoneLabel || ''
    assert.match(labelOf(msA.code), /^v1\.0\.0-M\d+$/, 'milestones carry a version-scoped label')
    assert.match(labelOf(msB.code), /^v1\.0\.0-M\d+$/)
    const projected = api.versions.find((version) => version.code === 'v1.0.0')
    assert.ok(projected && projected.releaseCheck && projected.docs, 'backend projection exposes releaseCheck + docs')
    assert.equal('smallVersions' in projected.docs, false, 'legacy task-level smallVersions is no longer projected')
    assert.equal('smallVersions' in projected.docs.archived, false)
    assert.equal(projected.docs.notes.content.includes('<script>window.__ptaskXss = true</script>'), true)
    assert.equal(projected.docs.notes.draft, false, 'human-written notes are not marked as an auto draft')
    assert.equal(projected.docs.milestoneDocs.length, 4)
    assert.deepEqual(projected.docs.milestoneDocs.map((doc) => doc.milestoneCode), [defaultMilestone.code, msA.code, msB.code, 'M-9999'].sort(), 'active milestone documents are ordered by milestone code')
    const docByCode = Object.fromEntries(projected.docs.milestoneDocs.map((doc) => [doc.milestoneCode, doc]))
    assert.equal(docByCode[msA.code].fileName, `v1.0.0_${msA.code}.md`)
    assert.equal(docByCode[msA.code].title, '版本页交付')
    assert.equal(docByCode[msA.code].milestoneFound, true)
    assert.equal(docByCode[msA.code].milestoneName, msA.name)
    assert.equal(docByCode[msA.code].milestoneLabel, labelOf(msA.code))
    assert.equal(docByCode[msA.code].milestoneStatus, 'active')
    assert.equal(docByCode[msA.code].truncated, false)
    assert.ok(docByCode[msA.code].content.includes('安全渲染'))
    assert.equal(docByCode[msA.code].updatedAt !== null, true)
    assert.equal(docByCode[msA.code].archivedAt, undefined, 'active documents do not carry archivedAt')
    const missingDoc = docByCode['M-9999']
    assert.equal(missingDoc.fileName, 'v1.0.0_M-9999.md')
    assert.equal(missingDoc.milestoneFound, false)
    assert.equal(missingDoc.milestoneName, null)
    assert.equal(missingDoc.milestoneLabel, null)
    assert.equal(missingDoc.milestoneStatus, null)
    assert.equal(docByCode[defaultMilestone.code].content.trim(), '', 'an empty document is still projected with empty content')
    assert.equal(projected.docs.milestoneDocs.some((doc) => doc.milestoneCode === 'T-9998'), false, 'legacy task-level files are ignored')
    assert.equal(api.currentVersion.code, 'v1.0.0')
    assert.equal(JSON.stringify(api).includes(root.replace(/\\/g, '\\\\')), false, 'no host absolute path leaks into the payload')

    const base = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    const shots = shotDir()
    await mkdir(shots, { recursive: true })
    browser = await launchBrowser({ width: 1024, height: 1200, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1024, 1200)
    await page.goto(base)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel') && document.querySelector('.sec-overview-dashboard .ov-msbar')", { label: 'overview with current version cockpit rendered' })
    await page.evaluate("window.__sameDocument = 'kept'")
    await page.screenshot(path.join(shots, 'overview-default.png'))
    // Light-theme evidence: the same page under prefers-color-scheme: light.
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    await new Promise((resolve) => setTimeout(resolve, 160))
    await page.screenshot(path.join(shots, 'overview-light.png'))
    await page.send('Emulation.setEmulatedMedia', { features: [] })

    const overview = await page.evaluate(`(() => ({
      tabs: [...document.querySelectorAll('.view-tab')].map((node) => node.textContent),
      tabsFit: (() => { const nav = document.querySelector('.views'); return nav.scrollWidth <= nav.clientWidth + 1; })(),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      ctxProject: document.getElementById('ctxProjName')?.textContent || '',
      ctxVersion: document.getElementById('ctxVersion')?.textContent || '',
      url: location.pathname + location.search,
    }))()`)
    assert.deepEqual(overview.tabs, ['总览', '版本', '需求池', '协作', '拍板1'], 'five tabs in the approved order; Git 分支 view is removed; the decision badge counts blocked work')
    assert.equal(overview.tabsFit, true)
    assert.ok(overview.overflow <= 0)
    assert.equal(overview.ctxProject, 'browser-progress-versions', 'context bar carries the project name')
    assert.match(overview.ctxVersion, /当前版本.*v1\.0\.0/, 'context bar carries the active version badge')
    assert.equal(overview.url, `/progress?id=${encodeURIComponent(projectId)}`, 'default overview keeps a clean shareable URL')
    // The 版本 tab owns version details; the overview is a current-version
    // cockpit with four graphic cards and a jump to the version page.
    const cockpit = await page.evaluate(`(() => {
      const dash = document.querySelector('.sec-overview-dashboard');
      if (!dash) return null;
      return {
        versionCode: dash.dataset.versionCode || '',
        text: dash.querySelector('.ov-head')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        cards: dash.querySelectorAll('.ov-card').length,
        titles: [...dash.querySelectorAll('.ov-card__title')].map((node) => node.textContent),
        statusCard: dash.querySelectorAll('.ov-card--status, .ov-status, .g1-ring, .g1-legend').length,
        burnMeta: dash.querySelector('.ov-card--burndown .ov-card__meta')?.textContent || '',
        burnSvg: Boolean(dash.querySelector('.ov-card--burndown .ov-burn-svg')),
        bars: dash.querySelectorAll('.ov-msbar').length,
        openVersion: dash.querySelector('.ov-head__actions .ov-link')?.textContent || '',
        oldList: document.querySelectorAll('.sec-milestones, .vblock').length,
      };
    })()`)
    assert.ok(cockpit && cockpit.versionCode === 'v1.0.0', 'cockpit is scoped to the current version')
    assert.ok(cockpit.text.includes('v1.0.0') && cockpit.text.includes('当前版本驾驶舱'), 'cockpit header names the current version')
    assert.equal(cockpit.cards, 4, 'all four graphic cards render')
    assert.deepEqual(cockpit.titles, ['发版就绪度', '燃尽图', '里程碑推进', '待处理与风险'])
    assert.equal(cockpit.statusCard, 0, 'the task mix chart is removed')
    assert.equal(cockpit.burnMeta, '剩余 6/8', 'burndown starts from the current version task scope (8 tasks, 2 done)')
    assert.equal(cockpit.burnSvg, true, 'burndown chart renders')
    assert.equal(cockpit.bars, 3, 'each current-version milestone renders one progress bar')
    assert.equal(cockpit.openVersion, '进入版本页')
    assert.equal(cockpit.oldList, 0, 'the duplicated version milestone list is gone from 总览')
    await page.click('#viewTab-versions')
    await page.waitFor("document.querySelector('#viewTab-versions')?.getAttribute('aria-selected') === 'true' && document.querySelector('#versionDetail')", { label: 'versions tab opened' })
    await page.evaluate("document.getElementById('viewTab-versions')?.focus()")
    const opened = await page.evaluate(`({
      url: location.pathname + location.search,
      focus: document.activeElement?.id || '',
      marker: window.__sameDocument || null,
      code: document.getElementById('versionDetailCode')?.textContent || '',
    })`)
    assert.equal(opened.marker, 'kept', 'switching to the versions tab never reloads the document')
    assert.equal(opened.code, 'v1.0.0')
    assert.equal(opened.url, `/progress?id=${encodeURIComponent(projectId)}&view=versions&version=v1.0.0`, 'versions view writes view + version into the URL')
    assert.equal(opened.focus, 'viewTab-versions', 'the active tab receives focus')

    const snapshot = () => page.evaluate(`(() => {
      const detail = document.querySelector('#versionDetail');
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      return {
        url: location.pathname + location.search,
        selectedTab: document.querySelector('.view-tab[aria-selected="true"]')?.id || '',
        labelledBy: document.querySelector('#viewPanel')?.getAttribute('aria-labelledby') || '',
        list: [...document.querySelectorAll('.ver-item')].map((item) => ({
          code: item.dataset.versionCode || '',
          cls: item.className,
          pressed: item.getAttribute('aria-pressed'),
          text: item.innerText.replace(/\\s+/g, ' ').trim(),
          date: item.querySelector('.ver-item__date')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        })),
        code: document.getElementById('versionDetailCode')?.textContent || '',
        head: document.querySelector('.ver-head')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        outcomeBlocks: [...document.querySelectorAll('.ver-head__expected .ver-outcome__block')].map((block) => ({
          label: block.dataset.outcomeLabel || '',
          title: block.querySelector('.ver-outcome__title')?.textContent || '',
          tag: block.querySelector('.ver-outcome__list')?.tagName || '',
          items: [...block.querySelectorAll('.ver-outcome__item')].map((item) => item.textContent),
        })),
        notes: document.querySelector('.ver-notes')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        mdStrong: text('#versionDetail .ver-notes .md-strong'),
        mdCode: text('#versionDetail .ver-notes .md-code'),
        mdHeadings: text('#versionDetail .ver-notes .md-h'),
        scriptTags: document.querySelectorAll('#viewPanel script, #versionDetail script, .hero-ver script').length,
        imgTags: document.querySelectorAll('#viewPanel img').length,
        xssFlag: window.__ptaskXss === true,
        verdict: document.querySelector('.ver-verdict')?.textContent || '',
        checkItems: [...document.querySelectorAll('.ver-check__item')].map((item) => ({
          cls: item.className,
          text: item.innerText.replace(/\\s+/g, ' ').trim(),
          state: item.querySelector('.ver-check__state')?.textContent || '',
          help: item.querySelector('.ver-check__help')?.textContent || '',
        })),
        reasons: text('.ver-reasons__list li'),
        reasonsLabel: document.querySelector('.ver-reasons__label')?.textContent || '',
        ms: [...document.querySelectorAll('.ver-ms')].map((item) => ({
          cls: item.className,
          name: item.querySelector('.ver-ms__name')?.textContent || '',
          href: item.querySelector('.ver-ms__name')?.getAttribute('href') || '',
          target: item.querySelector('.ver-ms__name')?.getAttribute('target') || '',
          state: item.querySelector('.ver-ms__state')?.textContent || '',
          tags: [...item.querySelectorAll('.ver-ms__tag')].map((tag) => tag.textContent),
          evidence: item.querySelector('.ver-ms__evidence')?.textContent || '',
          evidenceCls: item.querySelector('.ver-ms__evidence')?.className || '',
          facts: item.querySelector('.ver-ms__facts')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          toggleText: item.querySelector('.ver-ms__toggle')?.textContent || '',
          toggleTitle: item.querySelector('.ver-ms__toggle')?.getAttribute('title') || '',
          toggleAria: item.querySelector('.ver-ms__toggle')?.getAttribute('aria-label') || '',
          toggleExpanded: item.querySelector('.ver-ms__toggle')?.getAttribute('aria-expanded') || '',
          toggleControls: item.querySelector('.ver-ms__toggle')?.getAttribute('aria-controls') || '',
          bodyHidden: item.querySelector('.ver-ms__body')?.hidden,
          docBtn: item.querySelector('.ver-ms__doc-btn')?.textContent || '',
          docTitle: item.querySelector('.ver-ms__doc-btn')?.getAttribute('title') || '',
          docAria: item.querySelector('.ver-ms__doc-btn')?.getAttribute('aria-label') || '',
          actionsClass: item.querySelector('.ver-ms__actions')?.className || '',
          actionsLast: item.querySelector('.ver-ms__name-row')?.lastElementChild?.className || '',
          goal: (() => {
            const box = item.querySelector('.ver-ms__goal');
            if (!box) return null;
            return {
              head: box.querySelector('.ver-ms__subt')?.textContent || '',
              outcomeLabels: [...box.querySelectorAll('.ver-outcome__block')].map((block) => block.dataset.outcomeLabel || ''),
              outcomeItems: [...box.querySelectorAll('.ver-outcome__item')].map((node) => node.textContent),
              deliverable: [...box.querySelectorAll('.ver-ms__goal-row')].map((row) => ({
                label: row.querySelector('.ver-ms__goal-label')?.textContent || '',
                text: row.querySelector('.ver-ms__goal-text')?.textContent || '',
                criteria: [...row.querySelectorAll('.ver-ms__criteria-list li')].map((li) => li.textContent),
              })),
            };
          })(),
          taskIds: [...item.querySelectorAll('.ver-ms__body .ver-task .t-id')].map((node) => node.textContent),
          taskStatuses: [...item.querySelectorAll('.ver-ms__body .ver-task__status')].map((node) => node.textContent),
          bodyDocs: [...item.querySelectorAll('.ver-ms__body .sv-item')].map((doc) => ({
            code: doc.dataset.milestoneCode || '',
            title: doc.querySelector('.sv-title')?.textContent || '',
            file: doc.querySelector('.sv-file')?.textContent || '',
            archived: doc.classList.contains('sv-item--archived'),
            inline: doc.classList.contains('sv-item--inline'),
            hasMsLink: Boolean(doc.querySelector('.sv-ms')),
            meta: doc.querySelector('.sv-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
            toggle: doc.querySelector('.sv-toggle')?.textContent || '',
            hasToggle: Boolean(doc.querySelector('.sv-toggle')),
            expanded: doc.querySelector('.sv-toggle')?.getAttribute('aria-expanded') || '',
            bodyHidden: doc.querySelector('.sv-body')?.hidden,
            body: doc.querySelector('.sv-body')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          })),
          emptyNotes: [...item.querySelectorAll('.ver-ms__empty')].map((node) => node.textContent),
        })),
        msEmpty: text('.ver-milestones .ver-empty'),
        tasks: [...document.querySelectorAll('.ver-task')].map((row) => ({
          id: row.querySelector('.t-id')?.textContent || '',
          status: row.querySelector('.ver-task__status')?.textContent || '',
          statusCls: row.querySelector('.ver-task__status')?.className || '',
          text: row.innerText.replace(/\\s+/g, ' ').trim(),
          href: row.getAttribute('href') || '',
          target: row.getAttribute('target') || '',
          rel: row.getAttribute('rel') || '',
        })),
        taskMore: (() => { const node = document.querySelector('.ver-task-more'); return node ? { text: node.textContent, expanded: node.getAttribute('aria-expanded'), controls: node.getAttribute('aria-controls') } : null })(),
        tasksEmpty: text('.ver-tasks .ver-empty'),
        docs: [...document.querySelectorAll('.sv-item')].map((item) => ({
          code: item.querySelector('.sv-ms')?.textContent || item.dataset.milestoneCode || '',
          tag: item.querySelector('.sv-ms')?.tagName || '',
          href: item.querySelector('.sv-ms')?.getAttribute('href') || '',
          target: item.querySelector('.sv-ms')?.getAttribute('target') || '',
          rel: item.querySelector('.sv-ms')?.getAttribute('rel') || '',
          title: item.querySelector('.sv-title')?.textContent || '',
          file: item.querySelector('.sv-file')?.textContent || '',
          meta: item.querySelector('.sv-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          toggle: item.querySelector('.sv-toggle')?.textContent || '',
          expanded: item.querySelector('.sv-toggle')?.getAttribute('aria-expanded') || '',
          bodyHidden: item.querySelector('.sv-body')?.hidden,
          body: item.querySelector('.sv-body')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          inline: item.classList.contains('sv-item--inline'),
          archived: item.classList.contains('sv-item--archived'),
        })),
        docsSectionCount: document.querySelectorAll('.ver-docs').length,
        tasksSectionCount: document.querySelectorAll('.ver-tasks').length,
        unmatched: (() => {
          const box = document.querySelector('.ver-ms__unmatched');
          if (!box) return null;
          return {
            title: box.querySelector('.ver-ms__unmatched-title')?.textContent || '',
            items: [...box.querySelectorAll('.sv-item')].map((item) => ({
              code: item.querySelector('.sv-ms')?.textContent || '',
              tag: item.querySelector('.sv-ms')?.tagName || '',
              meta: item.querySelector('.sv-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
            })),
          };
        })(),
        promptBlocks: document.querySelectorAll('.ver-notes .ver-prompt').length,
        sourceNote: document.querySelector('.ver-notes__source')?.textContent || '',
        legend: document.querySelector('.ver-ms__legend')?.textContent || '',
        plannedTagStyle: (() => {
          const tag = document.querySelector('.ver-ms__tag--planned');
          if (!tag) return null;
          const cs = getComputedStyle(tag);
          return { color: cs.color, background: cs.backgroundColor, border: cs.borderColor };
        })(),
        accentColor: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        archived: (() => {
          const box = document.querySelector('.sv-archived');
          if (!box) return null;
          return {
            label: box.querySelector('.sv-archived__label')?.textContent || '',
            toggle: box.querySelector('.sv-archived__toggle')?.textContent || '',
            expanded: box.querySelector('.sv-archived__toggle')?.getAttribute('aria-expanded') || '',
            when: box.querySelector('.sv-archived__when')?.textContent || '',
            items: box.querySelectorAll('.sv-list--archived .sv-item').length,
          };
        })(),
        inlineEmpties: text('#versionDetail .ver-empty--inline'),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)

    let view = await snapshot()
    assert.equal(view.selectedTab, 'viewTab-versions')
    assert.equal(view.labelledBy, 'viewTab-versions')
    assert.equal(view.code, 'v1.0.0')
    assert.deepEqual(view.list.map((item) => item.code), ['v1.0.0', 'v1.1.0'], 'the active version is pinned first, then planning versions by order')
    assert.match(view.list[0].date, /^发版日期：\s*未发版$/, 'unreleased active version shows 未发版 as its release date')
    assert.match(view.list[1].date, /^发版日期：\s*未发版$/, 'planning version shows 未发版 as its release date')
    assert.equal(await page.evaluate("document.querySelectorAll('.ver-list--scroll, .ver-scroll-nav, .ver-layout--many').length"), 0, 'below three versions the compact list layout stays')
    assert.match(view.list[0].cls, /ver-item--active/)
    assert.match(view.list[0].cls, /is-selected/)
    assert.equal(view.list[0].pressed, 'true')
    assert.match(view.list[0].text, /当前版本/)
    assert.match(view.list[0].text, /进行中/)
    assert.match(view.list[0].text, /首个正式版本/)
    assert.match(view.list[0].text, /2\/8 任务 · 0\/3 里程碑/, 'the compact version switcher shows one-line progress facts')
    assert.equal(view.list[1].pressed, 'false')
    assert.match(view.list[1].text, /规划中/)
    assert.match(view.list[1].text, /还没有任务/)
    assert.match(view.list[1].text, /还没有任务 · 还没有里程碑/)
    assert.equal(await page.evaluate("document.querySelectorAll('.ver-item__rows').length"), 0, 'the version list no longer repeats the detail rows')
    assert.equal(await page.evaluate("document.querySelectorAll('.ver-item .minibar').length"), 0, 'the compact switcher omits duplicate progress bars')
    // Layout: landscape/wide keeps a compact version rail beside the detail;
    // portrait/narrow wraps the switcher into compact cards above the detail
    // so the current version head is visible without scrolling past a wall of
    // version cards.
    const layoutAt = () => page.evaluate(`(() => {
      const layout = document.querySelector('.ver-layout');
      const list = document.querySelector('.ver-list');
      const head = document.querySelector('.ver-head');
      const items = [...document.querySelectorAll('.ver-item')];
      const rectOf = (node) => node ? node.getBoundingClientRect() : null;
      const listRect = rectOf(list);
      const headRect = rectOf(head);
      return {
        columns: getComputedStyle(layout).gridTemplateColumns.split(' ').filter(Boolean).length,
        listHeight: Math.round(listRect?.height || 0),
        listTop: Math.round(listRect?.top || 0),
        headTop: Math.round(headRect?.top || 0),
        rowCount: new Set(items.map((item) => Math.round(item.getBoundingClientRect().top))).size,
        headVisible: Boolean(headRect && headRect.top < window.innerHeight && headRect.bottom > 0),
      };
    })()`)
    const wideLayout = await layoutAt()
    assert.equal(wideLayout.columns, 2, 'wide/landscape uses a compact version rail + detail layout')
    assert.equal(wideLayout.rowCount, 2, 'wide rail stacks the compact version selectors')
    assert.ok(wideLayout.listHeight <= 250, `wide compact rail stays short while showing release dates (${wideLayout.listHeight}px)`)
    await page.setViewport(688, 865)
    await new Promise((resolve) => setTimeout(resolve, 140))
    const portraitLayout = await layoutAt()
    assert.equal(portraitLayout.columns, 1, 'portrait/narrow stacks the compact switcher above the detail')
    assert.ok(portraitLayout.listHeight <= 130, `portrait compact switcher stays short (${portraitLayout.listHeight}px)`)
    assert.equal(portraitLayout.rowCount, 1, 'portrait 688px fits all compact version cards on one row')
    assert.ok(portraitLayout.headTop < 600, `current version head is near the top in portrait (top ${portraitLayout.headTop}px)`)
    assert.equal(portraitLayout.headVisible, true)
    await page.setViewport(1024, 1200)
    await new Promise((resolve) => setTimeout(resolve, 140))
    assert.match(view.head, /v1\.0\.0/)
    assert.match(view.head, /首个正式版本/)
    assert.match(view.head, /未发版/)
    assert.match(view.head, /预期目标（版本说明对照）/, 'version header labels the expected outcome')
    assert.match(view.head, /交付版本优先的进度页与版本说明体系/, 'expected outcome comes from version description')
    assert.match(view.head, /任务 2\/8 完成/)
    assert.match(view.head, /里程碑 0\/3 已验收/)
    assert.deepEqual(view.outcomeBlocks, [
      { label: '背景', title: '背景', tag: 'UL', items: ['旧进度页信息分散'] },
      { label: '现状', title: '现状', tag: 'UL', items: ['版本、任务与文档需要来回切换'] },
      { label: '痛点', title: '痛点', tag: 'UL', items: ['长段落难扫读，里程碑文档找不到'] },
      { label: '目标', title: '目标', tag: 'UL', items: ['交付版本优先的进度页与版本说明体系'] },
      { label: '范围', title: '范围', tag: 'UL', items: ['进度页模板、样式与数据投影'] },
      { label: '验收口径', title: '验收口径', tag: 'OL', items: ['版本页可用', '安全渲染', '里程碑折叠展示任务与文档'] },
    ], 'expected outcome renders labelled blocks with list items; acceptance criteria uses an ordered list')

    // Safe Markdown: headings / bold / inline code / list text render as
    // elements built from text nodes, and a literal <script> stays text.
    assert.ok(view.notes.includes('版本优先'))
    assert.ok(view.notes.includes('六标签页：总览、版本、进度、协作、拍板、分支'))
    assert.ok(view.notes.includes('<script>window.__ptaskXss = true</script>'), 'a literal script tag is displayed as text')
    assert.ok(view.notes.includes('任何标签都不会被当成页面元素执行'))
    assert.deepEqual(view.mdStrong, ['版本优先'])
    assert.deepEqual(view.mdCode, ['releaseCheck'])
    assert.equal(view.mdHeadings.length, 2)
    assert.equal(view.scriptTags, 0, 'no script element is ever created from document text')
    assert.equal(view.imgTags, 0)
    assert.equal(view.xssFlag, false, 'the text inside the script tag never executes')

    // Release checklist: four distinct, self-explanatory rows with per-row
    // help and 通过/待处理 states; the overall verdict stays at the top and is
    // not duplicated as a checklist row.
    assert.equal(view.verdict, '综合结论：未就绪')
    assert.equal(view.checkItems.length, 4)
    assert.deepEqual(view.checkItems.map((item) => item.state), ['待处理', '待处理', '待处理', '通过'])
    assert.match(view.checkItems[0].cls, /is-wait/)
    assert.match(view.checkItems[0].text, /任务已全部完成.*待处理.*已完成 2\/8/)
    assert.match(view.checkItems[0].help, /所有任务都已完成/)
    assert.match(view.checkItems[1].text, /里程碑已全部验收.*待处理.*已验收 0\/3/)
    assert.match(view.checkItems[1].help, /每个里程碑都已验收关闭/)
    assert.match(view.checkItems[2].text, /没有待验收的里程碑.*待处理.*还有 1 个里程碑待验收确认/)
    assert.match(view.checkItems[2].help, /还没有验收确认的里程碑数量应为 0/)
    assert.match(view.checkItems[3].cls, /is-ok/)
    assert.match(view.checkItems[3].text, /版本说明已就绪.*通过.*版本说明已存在/)
    assert.match(view.checkItems[3].help, /docs\/versions\/v1\.0\.0\.md/)
    assert.equal(view.checkItems.some((item) => /综合结论/.test(item.text)), false, 'the redundant overall-verdict checklist row is gone')
    assert.equal(view.reasonsLabel, '未就绪原因')
    assert.ok(view.reasons.some((reason) => /任务尚未全部完成（2\/8）/.test(reason)), 'reasons come from releaseCheck')
    assert.ok(view.reasons.some((reason) => /里程碑待验收/.test(reason)))
    assert.equal(view.reasons.some((reason) => /版本说明/.test(reason)), false, 'ready notes produce no notes reason')

    // Prompt config moved to DSH plugin settings: the progress page no longer
    // shows any prompt region/content or prompt-file hint.
    assert.equal(view.promptBlocks, 0, 'prompt content/region is removed from the progress page')
    assert.equal(view.notes.includes('生成提示词'), false)
    assert.equal(view.notes.includes('version-notes-prompt'), false, 'the page no longer points at a prompt file')
    assert.match(view.sourceNote, /不读取 Git 提交记录/)

    // Milestones: fixed order (doing → partial → blocked → open → done). This
    // fixture has blocked msB, open default, done msA, so they render in that
    // order; each has an icon toggle and an icon update-doc button in a
    // dedicated actions group with concise hover titles.
    assert.equal(view.ms.length, 3)
    assert.equal(view.tasksSectionCount, 0, 'the standalone 版本任务 block is removed')
    assert.equal(view.docsSectionCount, 0, 'the standalone milestone-document block is removed')
    assert.equal(await page.evaluate("document.querySelector('#versionDetail')?.innerText.includes('版本任务')"), false, '版本任务 is no longer rendered')
    assert.deepEqual(view.ms.map((row) => row.name.split(' ')[0]), [msB.code, defaultMilestone.code, msA.code], 'milestones sort blocked → open → done regardless of creation order')
    assert.match(view.legend, /计划检查点：有交付物或验收标准、需要正式验收的里程碑/, 'legend explains planned checkpoints')
    assert.match(view.legend, /工作分组：仅归类任务、无需验收证据/)
    assert.ok(view.plannedTagStyle, 'planned checkpoint tag exists')
    assert.equal(view.plannedTagStyle.color, 'rgb(171, 157, 242)', 'planned checkpoint uses the violet semantic tag colour in dark theme')
    assert.equal(view.plannedTagStyle.background, 'rgb(42, 36, 71)')
    assert.notEqual(view.plannedTagStyle.color, 'rgb(121, 168, 255)', 'planned tag is distinct from the accent/doing colour')
    const msArow = view.ms.find((item) => item.name.includes(msA.name))
    const msBrow = view.ms.find((item) => item.name.includes(msB.name))
    const msDefaultRow = view.ms.find((item) => item.name.includes(defaultMilestone.code))
    assert.ok(msArow && msBrow && msDefaultRow, 'planned milestones and the auto default are listed')
    for (const row of view.ms) {
      assert.equal(row.toggleExpanded, 'false', 'milestones start collapsed')
      assert.equal(row.bodyHidden, true, 'related tasks and documents are folded initially')
      assert.equal(row.toggleText, '▸', 'toggle is an icon button')
      assert.equal(row.toggleTitle, '展开任务与文档', 'toggle hover title is concise')
      assert.equal(row.toggleAria, '展开任务与文档')
      assert.equal(row.docBtn, '✎', 'update-doc button uses an edit icon')
      assert.equal(row.docTitle, '更新文档（在 ⚡ 预填指令）')
      assert.equal(row.docAria, '更新文档')
      assert.match(row.actionsClass, /ver-ms__actions/)
      assert.match(row.actionsLast, /ver-ms__actions/, 'both action buttons share the right-aligned actions group')
      assert.ok(row.toggleControls.startsWith('verMsBody-'), 'toggle points at its foldable body')
    }
    assert.ok(msArow.name.startsWith(msA.code), 'milestone rows show code + name')
    assert.ok(msArow.tags.includes(labelOf(msA.code)), 'milestone label tag is visible')
    assert.equal(msArow.state, '已完成')
    assert.ok(msArow.tags.includes('待验收'), 'all-done unaccepted milestone is flagged 待验收')
    assert.equal(msArow.evidence, '任务已完成，等待验收确认')
    assert.match(msArow.evidenceCls, /is-wait/)
    assert.equal(msArow.target, '_blank', 'milestone details open in a new tab')
    assert.ok(msArow.href.includes(`#${msA.code}`))
    assert.equal(msBrow.state, '阻塞中')
    assert.ok(msBrow.href.includes(`#${msB.code}`))
    assert.equal(msBrow.evidence, '尚未达成，暂无验收证据')
    assert.ok(view.ms.some((item) => item.evidence === '尚未达成，暂无验收证据'), 'auto default milestone without tasks stays visible with its empty evidence state')

    // Milestone goal (description/deliverable/criteria) is shown in the
    // foldable body and formatted into scannable blocks.
    assert.ok(msArow.goal, 'milestone goal is rendered under its milestone')
    assert.equal(msArow.goal.head, '里程碑目标')
    assert.deepEqual(msArow.goal.outcomeLabels, ['预期目标'])
    assert.deepEqual(msArow.goal.outcomeItems, ['版本优先的六标签页与版本页'])
    assert.deepEqual(msArow.goal.deliverable, [
      { label: '交付物', text: '可验收的版本标签页', criteria: [] },
      { label: '验收标准', text: '', criteria: ['版本页可用', '安全渲染'] },
    ])

    // Documents attach to their milestone inside the foldable body; a doc whose
    // milestone is missing is kept in a clearly labelled unmatched area.
    assert.equal(view.docs.length, 4)
    assert.deepEqual(msArow.bodyDocs.map((doc) => ({ code: doc.code, title: doc.title, file: doc.file, inline: doc.inline, hasMsLink: doc.hasMsLink, hasToggle: doc.hasToggle, bodyHidden: doc.bodyHidden })), [
      { code: msA.code, title: '版本页交付', file: `v1.0.0_${msA.code}.md`, inline: true, hasMsLink: false, hasToggle: false, bodyHidden: false },
    ], 'the milestone document lives inline under its milestone and opens with it (no second toggle)')
    assert.match(msArow.bodyDocs[0].meta, /更新 /)
    assert.equal(msArow.bodyDocs[0].meta.includes('对应里程碑'), false, 'inline documents omit the repeated milestone identity line')
    assert.deepEqual(msBrow.bodyDocs.map((doc) => ({ code: doc.code, title: doc.title })), [{ code: msB.code, title: '发版说明' }])
    assert.deepEqual(msDefaultRow.bodyDocs.map((doc) => ({ code: doc.code, title: doc.title, file: doc.file })), [{ code: defaultMilestone.code, title: defaultMilestone.code, file: `v1.0.0_${defaultMilestone.code}.md` }], 'a document without H1 falls back to its milestone code')
    assert.ok(view.unmatched, 'documents that cannot be matched to a milestone stay visible')
    assert.equal(view.unmatched.title, '未匹配到里程碑的文档')
    assert.equal(view.unmatched.items.length, 1)
    assert.equal(view.unmatched.items[0].code, 'M-9999')
    assert.equal(view.unmatched.items[0].tag, 'SPAN', 'a missing milestone is not turned into a link')
    assert.match(view.unmatched.items[0].meta, /对应里程碑 M-9999 未在当前台账找到/)

    const toggleMilestone = async (code) => {
      await page.evaluate(`(() => {
        const row = [...document.querySelectorAll('.ver-ms')].find((item) => item.querySelector('.ver-ms__name')?.getAttribute('href')?.endsWith('#${code}'));
        row.querySelector('.ver-ms__toggle').click();
      })()`)
      await page.waitFor(`(() => {
        const row = [...document.querySelectorAll('.ver-ms')].find((item) => item.querySelector('.ver-ms__name')?.getAttribute('href')?.endsWith('#${code}'));
        return row && row.querySelector('.ver-ms__toggle').getAttribute('aria-expanded') === 'true' && row.querySelector('.ver-ms__body').hidden === false;
      })()`, { label: `milestone ${code} expanded` })
    }

    // Expand msA: its two done tasks and full inline document appear at once —
    // no second expansion button for tasks or documents.
    await toggleMilestone(msA.code)
    view = await snapshot()
    const msAOpen = view.ms.find((item) => item.name.includes(msA.name))
    assert.equal(msAOpen.toggleExpanded, 'true')
    assert.equal(msAOpen.bodyHidden, false)
    assert.equal(msAOpen.toggleText, '▾')
    assert.equal(msAOpen.toggleTitle, '收起任务与文档')
    assert.deepEqual(msAOpen.taskIds.slice().sort(), [ids.doneA, ids.doneB].sort(), 'msA shows only its own tasks')
    assert.deepEqual(msAOpen.taskStatuses, ['已完成', '已完成'])
    const inlineDocA = msAOpen.bodyDocs[0]
    assert.equal(inlineDocA.code, msA.code)
    assert.equal(inlineDocA.hasToggle, false)
    assert.equal(inlineDocA.bodyHidden, false)
    assert.ok(inlineDocA.body.includes('新增版本标签页与'), 'full document text renders as soon as the milestone opens')
    assert.ok(inlineDocA.body.includes('保留原有进度、协作、拍板与分支能力'))

    // Expand msB: all six tasks are shown immediately (no pagination), doing →
    // open → blocked order; every task row opens its detail in a new tab.
    await toggleMilestone(msB.code)
    view = await snapshot()
    const msBOpen = view.ms.find((item) => item.name.includes(msB.name))
    assert.equal(msBOpen.taskIds.length, 6, 'all milestone tasks render without a second expand click')
    assert.equal(msBOpen.taskIds[0], ids.doing, 'doing work leads its milestone task list')
    assert.equal(msBOpen.taskStatuses[0], '进行中')
    assert.ok(msBOpen.taskStatuses.slice(1, 5).every((status) => status === '待开始'), 'open tasks follow doing work')
    assert.equal(msBOpen.taskStatuses[5], '阻塞', 'blocked work comes after open work')
    assert.equal(msBOpen.taskIds.includes(ids.doneA) || msBOpen.taskIds.includes(ids.doneB), false, 'tasks belong only to their own milestone')
    const doingRow = view.tasks.find((row) => row.id === ids.doing)
    assert.ok(doingRow, 'doing task row exists')
    assert.match(doingRow.text, /负责人 tester/, 'the version task row names its owner')
    assert.match(doingRow.text, new RegExp(labelOf(msB.code).replace(/\./g, '\\.')), 'the version task row carries its milestone label')
    assert.ok(view.tasks.every((row) => row.target === '_blank' && row.rel.includes('noopener') && row.href.includes('/detail?id=') && row.href.endsWith('#' + row.id)), 'every task opens its detail in a new tab')
    assert.equal(view.taskMore, null, 'milestone tasks no longer hide behind a second expand button')

    // Milestone goals stay editable after creation: update description,
    // deliverable and criteria via CLI; polling re-renders the open milestone.
    run(['milestone', 'update', msB.code, '--description', '背景：新背景。目标：新里程碑目标。', '--deliverable', '更新后的交付物', '--criteria', '新标准一,新标准二'], 'update milestone goal')
    await page.evaluate("window.dispatchEvent(new Event('online'))")
    await page.waitFor("([...document.querySelectorAll('.ver-ms__goal')].some((node) => node.innerText.includes('更新后的交付物')))", { label: 'updated milestone goal appears through polling', timeout: 12000 })
    view = await snapshot()
    const msBUpdated = view.ms.find((item) => item.name.includes(msB.name))
    assert.equal(msBUpdated.bodyHidden, false, 'silent poll keeps the open milestone state')
    assert.deepEqual(msBUpdated.goal.outcomeLabels, ['背景', '目标'])
    assert.deepEqual(msBUpdated.goal.outcomeItems, ['新背景', '新里程碑目标'])
    assert.deepEqual(msBUpdated.goal.deliverable, [
      { label: '交付物', text: '更新后的交付物', criteria: [] },
      { label: '验收标准', text: '', criteria: ['新标准一', '新标准二'] },
    ], 'milestone deliverable/criteria edits are reflected')

    // The update-doc button opens the existing ⚡ composer with the milestone
    // selected and an editable instruction pre-filled; it never auto-sends.
    await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.ver-ms')].find((item) => item.querySelector('.ver-ms__name')?.getAttribute('href')?.endsWith('#${msA.code}'));
      row.querySelector('.ver-ms__doc-btn').click();
    })()`)
    await page.waitFor("document.querySelector('.boss-write-panel')?.hidden === false", { label: 'composer opened by update-doc button' })
    const composer = await page.evaluate(`(() => ({
      type: document.querySelector('.boss-write-panel select')?.value || '',
      obj: document.querySelectorAll('.boss-write-panel select')[1]?.value || '',
      text: document.querySelector('.boss-write-text')?.value || '',
      focused: document.activeElement?.className || '',
    }))()`)
    assert.equal(composer.type, 'milestone')
    assert.equal(composer.obj, msA.code)
    assert.match(composer.text, new RegExp('^里程碑 ' + msA.code + '：'))
    assert.ok(composer.text.includes(`docs/versions/v1.0.0_${msA.code}.md`))
    assert.match(composer.text, /版本 v1\.0\.0/)
    assert.match(composer.text, /预期目标与验收证据/)
    assert.match(composer.focused, /boss-write-text/)
    await page.click('.boss-write-cancel')
    await page.waitFor("document.querySelector('.boss-write-panel')?.hidden === true", { label: 'composer closed without sending' })

    // Expand the auto default milestone: no tasks, empty document body copy is
    // visible immediately alongside the milestone (no second expand click).
    await toggleMilestone(defaultMilestone.code)
    view = await snapshot()
    const msDefaultOpen = view.ms.find((item) => item.name.includes(defaultMilestone.code))
    assert.deepEqual(msDefaultOpen.taskIds, [])
    assert.ok(msDefaultOpen.emptyNotes.some((line) => line.includes('这个里程碑下还没有任务')))
    const emptyDoc = msDefaultOpen.bodyDocs[0]
    assert.equal(emptyDoc.hasToggle, false)
    assert.equal(emptyDoc.bodyHidden, false)
    assert.ok(emptyDoc.body.includes('这份里程碑文档暂无正文'), 'a document with no body shows the empty-body copy')

    // The version expected outcome is editable too: update the description via
    // CLI and confirm the parsed blocks refresh through polling.
    run(['version', 'update', 'v1.0.0', '--description', '背景：更新后的背景。目标：更新后的目标。'], 'update version outcome')
    await page.evaluate("window.dispatchEvent(new Event('online'))")
    await page.waitFor("document.querySelector('.ver-head__expected .ver-outcome__block[data-outcome-label=\"目标\"]')?.innerText.includes('更新后的目标')", { label: 'updated version expected outcome appears through polling', timeout: 12000 })
    view = await snapshot()
    assert.deepEqual(view.outcomeBlocks.map((block) => ({ label: block.label, items: block.items })), [
      { label: '背景', items: ['更新后的背景'] },
      { label: '目标', items: ['更新后的目标'] },
    ], 'version expected outcome edits re-render as structured blocks')

    // Expanded state + selection survive tab switches and silent re-renders.
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true'", { label: 'back to overview' })
    let switched = await page.evaluate("location.pathname + location.search")
    assert.equal(switched, `/progress?id=${encodeURIComponent(projectId)}`, 'leaving the versions tab drops view + version from the URL')
    await page.click('#viewTab-versions')
    await page.waitFor("document.querySelector('#viewTab-versions')?.getAttribute('aria-selected') === 'true' && document.querySelector('.ver-ms__body:not([hidden])')", { label: 'versions tab restored with open milestones kept' })
    switched = await page.evaluate("location.pathname + location.search")
    assert.equal(switched, `/progress?id=${encodeURIComponent(projectId)}&view=versions&version=v1.0.0`)

    // Switch to the planning version: URL keeps the selection, every section
    // shows its empty state, and no fabricated numbers appear.
    await page.click('.ver-item[data-version-code="v1.1.0"]')
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v1.1.0'", { label: 'selected planning version' })
    view = await snapshot()
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=versions&version=v1.1.0`)
    assert.equal(view.list[0].pressed, 'false')
    assert.match(view.list[1].cls, /is-selected/)
    assert.equal(view.list[1].pressed, 'true')
    assert.equal(view.verdict, '综合结论：未就绪')
    assert.ok(view.reasons.some((reason) => /版本下还没有任务/.test(reason)))
    assert.ok(view.reasons.some((reason) => /版本下还没有里程碑/.test(reason)), 'a version without milestones reports the missing milestone scope')
    assert.ok(view.reasons.some((reason) => /版本说明尚未填写/.test(reason)))
    assert.equal(view.ms.length, 0, 'a new version starts without an empty placeholder milestone')
    assert.ok(view.notes.includes('本版本还没有版本说明'), 'no-notes empty state')
    assert.ok(view.notes.includes('交付后对照预期目标写实际结果'), 'no-notes hint points at the expected outcome')
    assert.equal(view.notes.includes('提示词'), false, 'no prompt hint or region is rendered on the page')
    assert.equal(view.notes.includes('version-notes-prompt'), false)
    assert.deepEqual(view.tasks, [])
    assert.equal(view.taskMore, null)
    assert.deepEqual(view.docs, [])
    assert.equal(view.unmatched, null)
    assert.equal(view.promptBlocks, 0)
    await page.screenshot(path.join(shots, 'versions-empty.png'))

    // A poll refresh updates version docs without dropping the selection or
    // the expanded milestone document body.
    await page.click('.ver-item[data-version-code="v1.0.0"]')
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v1.0.0' && document.querySelector('.ver-ms__body:not([hidden])')", { label: 'back on the active version with expanded state kept' })
    await writeFile(path.join(versionsDir, 'v1.0.0.md'), LONG_NOTES + '\n\n## 补充\n\n轮询后出现的新段落。\n', 'utf8')
    await page.evaluate("window.dispatchEvent(new Event('online'))")
    await page.waitFor("document.querySelector('.ver-notes')?.innerText.includes('轮询后出现的新段落')", { label: 'versions notes refresh through polling', timeout: 12000 })
    const afterPoll = await page.evaluate(`(() => {
      return {
        code: document.getElementById('versionDetailCode')?.textContent || '',
        selected: document.querySelector('.ver-item.is-selected')?.dataset.versionCode || '',
        openMilestones: [...document.querySelectorAll('.ver-ms__toggle[aria-expanded="true"]')].length,
      };
    })()`)
    assert.deepEqual(afterPoll, { code: 'v1.0.0', selected: 'v1.0.0', openMilestones: 3 }, 'silent refresh keeps selection and open milestone state')

    // Deep link restore: a shared URL with version brings the same selection.
    const deep = await browser.newPage()
    await deep.setViewport(1024, 900)
    await deep.goto(`${base}&view=versions&version=v1.0.0`)
    await deep.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v1.0.0' && document.querySelector('.ver-item.is-selected')", { label: 'deep link restores the selected version' })
    const restored = await deep.evaluate(`({
      selected: document.querySelector('.ver-item.is-selected')?.dataset.versionCode || '',
      notes: document.querySelector('.ver-notes')?.innerText.includes('版本优先') || false,
    })`)
    assert.deepEqual(restored, { selected: 'v1.0.0', notes: true })
    await deep.close()

    // Keyboard roving across six tabs: from 总览 ArrowRight lands on 版本.
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true'", { label: 'overview for keyboard roving' })
    const roved = await page.evaluate(`(() => {
      const current = document.querySelector('#viewTab-overview');
      current.focus();
      current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      return { focus: document.activeElement?.id || '', selected: document.querySelector('.view-tab[aria-selected="true"]')?.id || '', url: location.pathname + location.search };
    })()`)
    assert.deepEqual(roved, { focus: 'viewTab-versions', selected: 'viewTab-versions', url: `/progress?id=${encodeURIComponent(projectId)}&view=versions&version=v1.0.0` }, 'ArrowRight moves from 总览 to 版本 and re-writes the version URL')

    // Wide screenshot of the complete versions tab.
    await page.setViewport(1024, 2800)
    await page.waitFor("document.querySelector('.ver-layout--has-detail')", { label: 'wide versions layout' })
    // Open milestones already show all their tasks and document text.
    await page.waitFor("document.querySelectorAll('.ver-ms__body:not([hidden]) .ver-task').length === 8", { label: 'all milestone tasks visible for screenshot' })
    await new Promise((resolve) => setTimeout(resolve, 120))
    await page.screenshot(path.join(shots, 'versions-tab.png'))
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    await new Promise((resolve) => setTimeout(resolve, 160))
    await page.screenshot(path.join(shots, 'versions-tab-light.png'))
    await page.send('Emulation.setEmulatedMedia', { features: [] })

    // Narrow screens: 390 and 320 have no horizontal overflow, tabs fit, and
    // every block of the versions tab stays inside the viewport.
    for (const width of [390, 320]) {
      await page.setViewport(width, 1200)
      await new Promise((resolve) => setTimeout(resolve, 160))
      const narrow = await page.evaluate(`(() => {
        const visible = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) !== 0 && r.width > 0 && r.height > 0; };
        const offenders = [];
        for (const el of document.querySelectorAll('#body, #body *')) {
          if (!visible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.right > window.innerWidth + 1 || r.left < -1) offenders.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 50), left: Math.round(r.left), right: Math.round(r.right) });
        }
        const tabs = [...document.querySelectorAll('.view-tab')].map((el) => el.getBoundingClientRect());
        const tabsFit = tabs.every((r) => r.left >= -0.5 && r.right <= window.innerWidth + 0.5) && tabs.every((r, i) => i === 0 || r.left >= tabs[i - 1].right - 0.5);
        const overflowing = [...document.querySelectorAll('.ver-block, .ver-head, .sv-item, .ver-task, .ver-ms, .md-body, .ver-check__item')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className);
        return { overflow: document.documentElement.scrollWidth - window.innerWidth, offenders, tabsFit, overflowing, layoutCols: getComputedStyle(document.querySelector('.ver-layout')).gridTemplateColumns };
      })()`)
      assert.ok(narrow.overflow <= 0, `${width}px: versions tab has no horizontal page scroll (${narrow.overflow})`)
      assert.deepEqual(narrow.offenders, [], `${width}px: no visible element extends past the viewport`)
      assert.equal(narrow.tabsFit, true, `${width}px: all six tabs fit without clipping or overlap`)
      assert.deepEqual(narrow.overflowing, [], `${width}px: version blocks never scroll horizontally`)
      assert.ok(narrow.layoutCols.split(' ').length === 1, `${width}px: version list and detail stack in one column`)
      if (width === 390) {
        await page.evaluate("window.scrollTo(0, 0)")
        await page.screenshot(path.join(shots, 'versions-narrow.png'))
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('real browser: a released version shows archived milestone version document copies with no active version, and a project without versions shows the create guidance', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-versions-release')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const projectId = Object.keys((await readRegistry(world)).projects)[0]

    run(['version', 'create', 'v2.0.0', '--name', '首个发布版本', '--description', '发版归档与里程碑版本文档副本验证', '--activate'], 'create v2.0.0')
    const listed = run(['milestone', 'list', '--version', 'v2.0.0'], 'milestone list v2.0.0')
    assert.equal(listed.milestones.length, 0, 'a fresh version has no auto-created placeholder milestone')
    const defaultMilestone = run(['milestone', 'create', '--name', '默认里程碑', '--description', '首版交付', '--deliverable', '首个版本交付物', '--criteria', '任务清空'], 'create released milestone').milestone
    const taskId = run(['create', '--title', '完成首个版本交付', '--priority', 'P1', '--milestone', defaultMilestone.code], 'create task').task.id
    run(['start', taskId], 'start task')
    run(['done', taskId, '--version', 'v2.0.0', '--evidence', '交付物与验证记录已写入'], 'done task')
    run(['milestone', 'update', defaultMilestone.code, '--status', 'done', '--evidence', '版本交付验收通过', '--sign-off', '老板'], 'accept milestone')

    const versionsDir = path.join(root, 'docs', 'versions')
    await mkdir(versionsDir, { recursive: true })
    await writeFile(path.join(versionsDir, `v2.0.0_${defaultMilestone.code}.md`), `# ${defaultMilestone.code} 完成首个版本交付\n\n## 关键变更\n\n- 首个版本交付并验证\n\n## 验证\n\n全部通过。\n`, 'utf8')
    await writeFile(path.join(versionsDir, 'v2.0.0.md'), '# v2.0.0 版本说明\n\n这是**人工定稿**的首个发布版本说明。\n\n## 交付\n\n- 版本页与归档副本\n', 'utf8')
    // Real release: finalises notes, copies milestone version documents into
    // the archive with a manifest, removes the active milestone files, and
    // flips the version status.
    run(['version', 'release', 'v2.0.0'], 'release v2.0.0')
    const activeDir = await readFile(path.join(versionsDir, 'v2.0.0.md'), 'utf8')
    assert.match(activeDir, /人工定稿/)
    const manifest = JSON.parse(await readFile(path.join(versionsDir, 'archive', 'v2.0.0', 'manifest.json'), 'utf8'))
    assert.equal(manifest.version, 'v2.0.0')
    assert.equal(manifest.notesFile, 'v2.0.0.md')
    assert.equal(manifest.files.length, 1)
    assert.equal(manifest.files[0].milestoneCode, defaultMilestone.code)
    assert.equal(manifest.files[0].fileName, `v2.0.0_${defaultMilestone.code}.md`)
    assert.equal(manifest.files[0].archivedAs, `v2.0.0_${defaultMilestone.code}.md`)
    assert.equal('taskId' in manifest.files[0], false, 'manifest records milestone codes, not task ids')
    const archivedCopy = await readFile(path.join(versionsDir, 'archive', 'v2.0.0', `v2.0.0_${defaultMilestone.code}.md`), 'utf8')
    assert.match(archivedCopy, /首个版本交付并验证/, 'a recoverable copy stays in the archive folder')
    await assert.rejects(readFile(path.join(versionsDir, `v2.0.0_${defaultMilestone.code}.md`), 'utf8'), 'active milestone document is archived away')

    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const api = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    const version = api.versions.find((entry) => entry.code === 'v2.0.0')
    assert.equal(version.status, 'released')
    assert.ok(version.releasedAt, 'releasedAt is recorded')
    assert.equal(api.currentVersion, null, 'no active version after release')
    assert.equal(version.releaseCheck.ready, true, 'all tasks done, milestone accepted, notes present')
    assert.equal(version.docs.notes.draft, false, 'human-final notes are not marked as an auto draft')
    assert.equal('smallVersions' in version.docs, false, 'legacy smallVersions is gone from the payload')
    assert.equal(version.docs.milestoneDocs.length, 0, 'active milestone documents are empty after release')
    assert.equal(version.docs.archived.exists, true)
    assert.equal(version.docs.archived.milestoneDocs.length, 1)
    const archivedEntry = version.docs.archived.milestoneDocs[0]
    assert.equal(archivedEntry.milestoneCode, defaultMilestone.code)
    assert.equal(archivedEntry.fileName, `v2.0.0_${defaultMilestone.code}.md`)
    assert.equal(archivedEntry.title, '完成首个版本交付')
    assert.equal(archivedEntry.milestoneFound, true)
    assert.equal(archivedEntry.milestoneName, defaultMilestone.name)
    assert.match(archivedEntry.milestoneLabel, /^v2\.0\.0-M\d+$/, 'archived entries carry the version-scoped milestone label')
    assert.equal(archivedEntry.milestoneStatus, 'done')
    assert.ok(archivedEntry.archivedAt || version.docs.archived.archivedAt, 'archived entries carry an archive time')
    assert.equal(version.docs.archived.dir, 'docs/versions/archive/v2.0.0')
    const payloadText = JSON.stringify(api)
    assert.equal(payloadText.includes(root.replace(/\\/g, '\\\\')), false, 'archived paths never expose the host absolute root')
    assert.equal(payloadText.includes('"docs\\\\versions\\\\archive'), false)

    const shots = shotDir()
    await mkdir(shots, { recursive: true })
    const base = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 1024, height: 1200, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1024, 1200)
    await page.goto(`${base}&view=versions`)
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v2.0.0' && document.querySelector('.ver-ms')", { label: 'released version detail rendered' })
    await page.evaluate("document.querySelector('.ver-ms__toggle').click()")
    await page.waitFor("document.querySelector('.ver-ms__toggle')?.getAttribute('aria-expanded') === 'true' && document.querySelector('.ver-ms__body')?.hidden === false", { label: 'released milestone expanded' })

    const released = await page.evaluate(`(() => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      const item = document.querySelector('.ver-item');
      const ms = document.querySelector('.ver-ms');
      const docs = [...document.querySelectorAll('.ver-ms__body .sv-item')];
      return {
        heroVersionCard: Boolean(document.querySelector('.hero-ver')),
        ctxVersionHidden: document.getElementById('ctxVersion')?.hidden,
        itemText: item?.innerText.replace(/\\s+/g, ' ').trim() || '',
        noActive: document.querySelector('.ver-noactive')?.textContent || '',
        head: document.querySelector('.ver-head')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        verdict: document.querySelector('.ver-verdict')?.textContent || '',
        checkStates: [...document.querySelectorAll('.ver-check__item')].map((row) => row.querySelector('.ver-check__state')?.textContent || ''),
        checkCls: [...document.querySelectorAll('.ver-check__item')].map((row) => row.className),
        notes: document.querySelector('.ver-notes')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        docsSectionCount: document.querySelectorAll('.ver-docs').length,
        msCount: document.querySelectorAll('.ver-ms').length,
        msState: ms?.querySelector('.ver-ms__state')?.textContent || '',
        msToggleText: ms?.querySelector('.ver-ms__toggle')?.textContent || '',
        msToggleTitle: ms?.querySelector('.ver-ms__toggle')?.getAttribute('title') || '',
        msDocBtn: ms?.querySelector('.ver-ms__doc-btn')?.textContent || '',
        msTaskCount: ms?.querySelectorAll('.ver-ms__tasks .ver-task').length || 0,
        msDocs: docs.map((doc) => ({
          archived: doc.classList.contains('sv-item--archived'),
          inline: doc.classList.contains('sv-item--inline'),
          title: doc.querySelector('.sv-title')?.textContent || '',
          file: doc.querySelector('.sv-file')?.textContent || '',
          tag: doc.querySelector('.sv-archived-tag')?.textContent || '',
          meta: doc.querySelector('.sv-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          toggle: doc.querySelector('.sv-toggle')?.textContent || '',
          hasToggle: Boolean(doc.querySelector('.sv-toggle')),
          expanded: doc.querySelector('.sv-toggle')?.getAttribute('aria-expanded') || '',
          bodyHidden: doc.querySelector('.sv-body')?.hidden,
          body: doc.querySelector('.sv-body')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          hasMsLink: Boolean(doc.querySelector('.sv-ms')),
        })),
        unmatched: document.querySelector('.ver-ms__unmatched')?.innerText || '',
        rawHtmlHasRoot: document.getElementById('viewPanel').innerHTML.includes(${JSON.stringify(root)}) || document.getElementById('viewPanel').innerHTML.includes(${JSON.stringify(root.replace(/\\/g, '\\\\'))}),
        bodyText: document.body.innerText,
      };
    })()`)
    assert.equal(released.heroVersionCard, false, 'hero card only shows an active version')
    assert.equal(released.ctxVersionHidden, true, 'context bar version badge disappears without an active version')
    assert.match(released.itemText, /v2\.0\.0/)
    assert.match(released.itemText, /已发版/)
    assert.match(released.itemText, /1\/1 任务 · 1\/1 里程碑/)
    assert.match(released.noActive, /当前没有激活版本/)
    assert.match(released.head, /已发版/)
    assert.equal(released.verdict, '综合结论：已发版')
    assert.deepEqual(released.checkStates, ['通过', '通过', '通过', '通过'])
    assert.ok(released.checkCls.every((cls) => cls.includes('is-ok')), 'every checklist row is satisfied after release')
    assert.ok(released.notes.includes('这是人工定稿的首个发布版本说明'))
    assert.equal(released.docsSectionCount, 0, 'no standalone milestone-document block after the redesign')
    assert.equal(released.msCount, 1)
    assert.match(released.msState, /已完成/)
    assert.equal(released.msToggleText, '▾')
    assert.equal(released.msToggleTitle, '收起任务与文档')
    assert.equal(released.msDocBtn, '✎')
    assert.equal(released.msTaskCount, 1, 'the accepted milestone shows its delivered task when expanded')
    assert.equal(released.msDocs.length, 1)
    const archivedDoc = released.msDocs[0]
    assert.equal(archivedDoc.archived, true, 'the archived copy keeps its visual archived marker')
    assert.equal(archivedDoc.inline, true, 'the archived copy is merged under its milestone')
    assert.equal(archivedDoc.hasMsLink, false, 'inline document omits the repeated milestone link')
    assert.equal(archivedDoc.title, '完成首个版本交付')
    assert.equal(archivedDoc.file, `v2.0.0_${defaultMilestone.code}.md`)
    assert.equal(archivedDoc.tag, '归档副本')
    assert.match(archivedDoc.meta, /归档于 /, 'archived copies show their archive time')
    assert.equal(archivedDoc.meta.includes('对应里程碑'), false)
    assert.equal(archivedDoc.meta.includes('对应任务'), false)
    assert.equal(archivedDoc.hasToggle, false, 'inline archived copies open with the milestone (no second toggle)')
    assert.equal(archivedDoc.toggle, '')
    assert.equal(archivedDoc.expanded, '')
    assert.equal(archivedDoc.bodyHidden, false)
    assert.ok(archivedDoc.body.includes('首个版本交付并验证'), 'archived copy full text is visible when the milestone opens')
    assert.equal(released.unmatched, '')
    assert.equal(released.rawHtmlHasRoot, false, 'no absolute workspace path is rendered into the page')
    assert.equal(released.bodyText.includes(root), false, 'no absolute workspace path in visible text')

    await page.setViewport(1024, 1500)
    await page.evaluate("window.scrollTo(0, 0)")
    await new Promise((resolve) => setTimeout(resolve, 120))
    await page.screenshot(path.join(shots, 'versions-archive.png'))

    // A project with tasks but no version at all shows the version-create
    // guidance and never fabricates a version list.
    const emptyRoot = await initProject(world, 'browser-progress-versions-noversion')
    assert.equal(runCli(world, emptyRoot, ['create', '--title', '收件箱里的任务', '--by', 'tester', '--json']).status, 0)
    const registry = JSON.parse(await readFile(path.join(world.home, '.config', 'ptask', 'config.json'), 'utf8'))
    const noVersionId = Object.keys(registry.projects).find((id) => id !== projectId)
    assert.ok(noVersionId, 'second project registered')
    const page2 = await browser.newPage()
    await page2.setViewport(880, 900)
    await page2.goto(`${origin}/progress?id=${encodeURIComponent(noVersionId)}&view=versions`)
    await page2.waitFor("document.querySelector('.sec-versions-empty')", { label: 'no-version empty state rendered' })
    const emptyView = await page2.evaluate(`({
      tabs: [...document.querySelectorAll('.view-tab')].map((node) => node.textContent),
      empty: document.querySelector('.sec-versions-empty')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      items: document.querySelectorAll('.ver-item').length,
      heroVersionCard: Boolean(document.querySelector('.hero-ver')),
      ctxVersionHidden: document.getElementById('ctxVersion')?.hidden,
    })`)
    assert.equal(emptyView.tabs[1], '版本')
    assert.match(emptyView.empty, /这个项目还没有版本/)
    assert.match(emptyView.empty, /ptask version create v0\.1\.0/)
    assert.equal(emptyView.items, 0, 'no fabricated version cards')
    assert.equal(emptyView.heroVersionCard, false)
    assert.equal(emptyView.ctxVersionHidden, true)
    await page2.screenshot(path.join(shots, 'versions-empty-no-version.png'))
    await page2.close()
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})


test('real browser: mechanical draft version notes are marked as an un-finalized draft and never count as release-ready; human-final notes render normally and are ready', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const setupProject = async (name, versionCode, milestoneName, taskTitle) => {
      const root = await initProject(world, name)
      const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
      run(['version', 'create', versionCode, '--name', `${versionCode} 版本`, '--description', '版本说明草稿与定稿的页面表达验收', '--activate'], `create ${versionCode}`)
      const milestone = run(['milestone', 'create', '--name', milestoneName, '--description', '版本交付验收', '--deliverable', '可验收的版本交付物'], `milestone ${versionCode}`).milestone
      const taskId = run(['create', '--title', taskTitle, '--priority', 'P1', '--milestone', milestone.code], `task ${versionCode}`).task.id
      run(['start', taskId], `start ${versionCode}`)
      run(['done', taskId, '--version', versionCode, '--evidence', '版本说明草稿与定稿验证通过'], `done ${versionCode}`)
      run(['milestone', 'update', milestone.code, '--status', 'done', '--evidence', '交付物与验证记录已核对', '--sign-off', '老板'], `accept ${versionCode}`)
      return { root, run }
    }

    // Project A: everything delivered except that the notes are the real
    // mechanical draft output (banner + machine marker + body).
    const draftProject = await setupProject('browser-progress-versions-draft', 'v3.0.0', '草稿版交付', '完成草稿版交付')
    const draftNotes = [
      '> ⚠ 机械草稿，禁止直接发布。本文件由 ptask version compile 自动生成（未经人工定稿）；请按 ptask-workflow skill 的 references/doc-writing.md 整篇重写后，用 --notes-file 定稿。',
      '',
      '<!-- ptask:version-notes v3.0.0 -->',
      '# v3.0.0 版本说明',
      '',
      '## 主要变更',
      '',
      '- 自动汇总的草稿要点：进度页区分草稿与定稿',
    ].join('\n')
    const draftVersionsDir = path.join(draftProject.root, 'docs', 'versions')
    await mkdir(draftVersionsDir, { recursive: true })
    await writeFile(path.join(draftVersionsDir, 'v3.0.0.md'), draftNotes, 'utf8')

    // Project B: the same delivered state with human-final notes.
    const finalProject = await setupProject('browser-progress-versions-final', 'v3.1.0', '定稿版交付', '完成定稿版交付')
    const finalNotes = [
      '# v3.1.0 版本说明',
      '',
      '这是**人工定稿**的版本说明。',
      '',
      '## 交付',
      '',
      '- 草稿与定稿在页面上清晰区分',
    ].join('\n')
    const finalVersionsDir = path.join(finalProject.root, 'docs', 'versions')
    await mkdir(finalVersionsDir, { recursive: true })
    await writeFile(path.join(finalVersionsDir, 'v3.1.0.md'), finalNotes, 'utf8')

    const registry = await readRegistry(world)
    const projectIdOf = (projectName) => {
      const entry = Object.entries(registry.projects).find(([, item]) => item.name === projectName)
      assert.ok(entry, `registry entry for ${projectName}`)
      return entry[0]
    }
    const draftId = projectIdOf('browser-progress-versions-draft')
    const finalId = projectIdOf('browser-progress-versions-final')

    // Start the read-only server only after the fixtures are on disk so the
    // first /api/progress responses are not served from the short cache.
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const draftApi = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(draftId)}`)).json()
    const draftVersion = draftApi.versions.find((entry) => entry.code === 'v3.0.0')
    assert.equal(draftVersion.docs.notes.draft, true, 'API marks the compiled notes as a draft')
    assert.equal(draftVersion.releaseCheck.ready, false, 'a draft must never make the version release-ready')
    assert.equal(draftVersion.releaseCheck.notesPresent, false, 'a draft is not finalized notes')
    assert.deepEqual(draftVersion.releaseCheck.reasons, ['版本说明还是机械草稿，尚未定稿'], 'API explains the draft gap')

    const finalApi = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(finalId)}`)).json()
    const finalVersion = finalApi.versions.find((entry) => entry.code === 'v3.1.0')
    assert.equal(finalVersion.docs.notes.draft, false, 'human-final notes are not a draft')
    assert.equal(finalVersion.releaseCheck.ready, true, 'human-final notes keep the delivered version ready')
    assert.equal(finalVersion.releaseCheck.notesPresent, true)

    const shots = shotDir()
    await mkdir(shots, { recursive: true })
    browser = await launchBrowser({ width: 1024, height: 1200, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1024, 1200)

    // --- Draft notes: versions tab ---
    await page.goto(`${origin}/progress?id=${encodeURIComponent(draftId)}&view=versions`)
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v3.0.0' && document.querySelector('.ver-notes')", { label: 'draft version detail rendered' })
    const draftView = await page.evaluate(`(() => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      const notes = document.querySelector('.ver-notes');
      return {
        pageText: document.body.innerText,
        panelHtml: document.getElementById('viewPanel')?.innerHTML || '',
        notesText: notes?.innerText.replace(/\\s+/g, ' ').trim() || '',
        notesHtml: notes?.innerHTML || '',
        draftBadge: document.querySelector('.ver-notes__draft-badge')?.textContent || '',
        draftHint: document.querySelector('.ver-notes__draft-hint')?.textContent || '',
        mdHeadings: text('.ver-notes .md-h'),
        mdItems: text('.ver-notes .md-li'),
        mdQuotes: document.querySelectorAll('.ver-notes .md-quote').length,
        verdict: document.querySelector('.ver-verdict')?.textContent || '',
        checkItems: [...document.querySelectorAll('.ver-check__item')].map((row) => ({
          text: row.innerText.replace(/\\s+/g, ' ').trim(),
          cls: row.className,
          state: row.querySelector('.ver-check__state')?.textContent || '',
          detail: row.querySelector('.ver-check__detail')?.textContent || '',
        })),
        reasons: text('.ver-reasons__list li'),
      };
    })()`)
    assert.equal(draftView.draftBadge, '自动草稿 · 未定稿（禁止发布）', 'draft notes carry a clear non-alarming draft badge')
    assert.match(draftView.draftHint, /当前为自动草稿，尚未定稿；请按文档写作规则整篇重写并用 --notes-file 定稿/, 'draft notes carry a finalization hint')
    assert.ok(draftView.mdHeadings.includes('v3.0.0 版本说明'), 'the draft body heading still renders')
    assert.ok(draftView.mdItems.some((line) => line.includes('自动汇总的草稿要点：进度页区分草稿与定稿')), 'the draft body renders below the notice')
    assert.equal(draftView.mdQuotes, 0, 'the draft banner blockquote is stripped, never rendered as body text')
    assert.equal(draftView.pageText.includes('机械草稿，禁止直接发布'), false, 'raw draft banner text never appears on the page')
    assert.equal(draftView.pageText.includes('ptask:version-notes'), false, 'the machine marker never appears as page text')
    assert.equal(draftView.notesHtml.includes('机械草稿'), false, 'the notes block never exposes the raw draft banner')
    assert.equal(draftView.notesHtml.includes('ptask:version-notes'), false, 'the notes block never exposes the machine marker')
    assert.equal(draftView.panelHtml.includes('机械草稿，禁止直接发布'), false, 'no draft banner text leaks into the rendered panel')
    assert.equal(draftView.panelHtml.includes('ptask:version-notes'), false, 'no machine marker leaks into the rendered panel')
    assert.equal(draftView.verdict, '综合结论：未就绪', 'a draft cannot produce a ready verdict')
    const draftNotesCheck = draftView.checkItems[3]
    assert.match(draftNotesCheck.text, /版本说明已就绪/, 'the notes checklist row stays visible')
    assert.equal(draftNotesCheck.state, '待处理', 'the notes checklist row is not marked passed for a draft')
    assert.equal(draftNotesCheck.cls.includes('is-ok'), false, 'the notes checklist row is not is-ok for a draft')
    assert.equal(draftNotesCheck.cls.includes('is-wait'), true)
    assert.match(draftNotesCheck.detail, /当前为自动草稿，尚未定稿；请按文档写作规则整篇重写并用 --notes-file 定稿/, 'the checklist explains the draft state')
    assert.equal(draftNotesCheck.text.includes('版本说明已存在'), false, 'a draft is not described as ready notes')
    assert.deepEqual(draftView.reasons, ['版本说明还是机械草稿，尚未定稿'], 'the draft reason is listed')
    await page.screenshot(path.join(shots, 'versions-draft-notes.png'))

    // --- Draft notes: overview cockpit ---
    await page.goto(`${origin}/progress?id=${encodeURIComponent(draftId)}&view=progress`)
    await page.waitFor("document.querySelector('.sec-overview-dashboard .ov-card--ready') && document.querySelector('.ov-risk-row--notes')", { label: 'draft overview with notes risk rendered' })
    const draftOverview = await page.evaluate(`(() => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      return {
        pageText: document.body.innerText,
        readyAria: document.querySelector('.ov-ready .ov-gauge')?.getAttribute('aria-label') || '',
        readyValue: document.querySelector('.ov-ready .ov-gauge__value')?.textContent || '',
        readyVerdict: document.querySelector('.ov-ready__verdict')?.textContent || '',
        checks: [...document.querySelectorAll('.ov-check__item')].map((node) => ({ cls: node.className, text: node.innerText.replace(/\\s+/g, ' ').trim() })),
        riskRows: [...document.querySelectorAll('.ov-risk-row--notes')].map((node) => node.innerText.replace(/\\s+/g, ' ').trim()),
        riskText: text('.ov-risk-row--notes .ov-risk__text'),
        riskAction: document.querySelector('.ov-risk-row--notes .ov-risk__action')?.textContent || '',
      };
    })()`)
    assert.equal(draftOverview.pageText.includes('机械草稿，禁止直接发布'), false, 'the overview never shows the raw draft banner')
    assert.equal(draftOverview.pageText.includes('ptask:version-notes'), false, 'the overview never shows the machine marker')
    assert.equal(draftOverview.checks.length, 4)
    assert.equal(draftOverview.checks[3].cls.includes('is-ok'), false, 'the readiness gauge does not count a draft as ready notes')
    assert.equal(draftOverview.checks[3].cls.includes('is-wait'), true)
    assert.equal(draftOverview.readyAria, '发版就绪 75%：3/4 项检查通过', 'the readiness gauge drops to 3/4 for a draft')
    assert.equal(draftOverview.readyValue, '75%')
    assert.match(draftOverview.readyVerdict, /还差 1 项检查/)
    assert.equal(draftOverview.riskRows.length, 1, 'the draft notes are listed as an attention item')
    assert.ok(draftOverview.riskText.some((line) => line.includes('版本说明还是机械草稿，尚未定稿')), 'the risk row says the notes are a draft, not missing')
    assert.equal(draftOverview.riskText.some((line) => line.includes('版本说明尚未填写')), false, 'a draft is not reported as missing notes')
    assert.equal(draftOverview.riskAction, '去版本页完善')

    // --- Human-final notes: versions tab and overview stay ready ---
    await page.goto(`${origin}/progress?id=${encodeURIComponent(finalId)}&view=versions`)
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v3.1.0' && document.querySelector('.ver-notes')", { label: 'final version detail rendered' })
    const finalView = await page.evaluate(`(() => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      const notes = document.querySelector('.ver-notes');
      return {
        notesText: notes?.innerText.replace(/\\s+/g, ' ').trim() || '',
        draftBadge: document.querySelector('.ver-notes__draft-badge')?.textContent || '',
        draftHint: document.querySelector('.ver-notes__draft-hint')?.textContent || '',
        mdStrong: text('.ver-notes .md-strong'),
        mdItems: text('.ver-notes .md-li'),
        verdict: document.querySelector('.ver-verdict')?.textContent || '',
        checkItems: [...document.querySelectorAll('.ver-check__item')].map((row) => ({
          text: row.innerText.replace(/\\s+/g, ' ').trim(),
          cls: row.className,
          state: row.querySelector('.ver-check__state')?.textContent || '',
          detail: row.querySelector('.ver-check__detail')?.textContent || '',
        })),
        reasons: text('.ver-reasons__list li'),
      };
    })()`)
    assert.equal(finalView.draftBadge, '', 'human-final notes carry no draft badge')
    assert.equal(finalView.draftHint, '', 'human-final notes carry no draft hint')
    assert.ok(finalView.notesText.includes('人工定稿的版本说明'), 'human-final notes render their body normally')
    assert.ok(finalView.mdStrong.includes('人工定稿'), 'inline Markdown still renders for final notes')
    assert.ok(finalView.mdItems.some((line) => line.includes('草稿与定稿在页面上清晰区分')), 'final notes lists render')
    assert.equal(finalView.verdict, '综合结论：可发版', 'human-final notes keep the version release-ready')
    assert.deepEqual(finalView.checkItems.map((item) => item.state), ['通过', '通过', '通过', '通过'])
    assert.ok(finalView.checkItems.every((item) => item.cls.includes('is-ok')), 'every checklist row passes for final notes')
    assert.match(finalView.checkItems[3].text, /版本说明已就绪.*通过.*版本说明已存在/, 'final notes read as ready notes')
    assert.deepEqual(finalView.reasons, [], 'no reasons remain for human-final notes')

    await page.goto(`${origin}/progress?id=${encodeURIComponent(finalId)}&view=progress`)
    await page.waitFor("document.querySelector('.sec-overview-dashboard .ov-card--ready') && document.querySelector('.ov-card--attention .ov-empty-note')", { label: 'final overview all clear' })
    const finalOverview = await page.evaluate(`(() => ({
      readyAria: document.querySelector('.ov-ready .ov-gauge')?.getAttribute('aria-label') || '',
      readyValue: document.querySelector('.ov-ready .ov-gauge__value')?.textContent || '',
      readyVerdict: document.querySelector('.ov-ready__verdict')?.textContent || '',
      checks: [...document.querySelectorAll('.ov-check__item')].map((node) => ({ cls: node.className, text: node.innerText.replace(/\\s+/g, ' ').trim() })),
      attentionMeta: document.querySelector('.ov-card--attention .ov-card__meta')?.textContent || '',
      empty: document.querySelector('.ov-card--attention .ov-empty-note')?.textContent || '',
      notesRiskRows: document.querySelectorAll('.ov-risk-row--notes').length,
    }))()`)
    assert.equal(finalOverview.readyAria, '发版就绪 100%：4/4 项检查通过', 'human-final notes restore the full readiness gauge')
    assert.equal(finalOverview.readyValue, '100%')
    assert.match(finalOverview.readyVerdict, /全部检查通过，可以发版/)
    assert.ok(finalOverview.checks.every((item) => item.cls.includes('is-ok')), 'all four readiness checks pass for final notes')
    assert.equal(finalOverview.attentionMeta, '全部正常')
    assert.equal(finalOverview.notesRiskRows, 0, 'final notes are not listed as an attention risk')
    assert.match(finalOverview.empty, /全部就绪，可以发版/)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('real browser: loading skeleton, fatal error card, and polling failure keeping old data', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  let proxy = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-versions-states')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const projectId = Object.keys((await readRegistry(world)).projects)[0]
    run(['version', 'create', 'v3.0.0', '--name', '状态与反馈验证', '--description', '验证加载、错误与轮询失败状态', '--activate'], 'create v3.0.0')
    const milestone = run(['milestone', 'create', '--name', '状态反馈', '--description', '加载与错误状态', '--deliverable', '稳定的状态反馈'], 'create milestone').milestone
    const taskId = run(['create', '--title', '验证轮询失败保留旧数据', '--priority', 'P1', '--milestone', milestone.code], 'create task').task.id
    run(['start', taskId], 'start task')
    run(['note', 'progress', taskId, '旧数据在轮询失败时必须保留'], 'progress task')

    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const staticFiles = {
      '/progress': { file: path.join(TEMPLATES, 'progress.html'), type: 'text/html; charset=utf-8' },
      '/assets/progress.js': { file: path.join(TEMPLATES, 'progress.js'), type: 'application/javascript; charset=utf-8' },
      '/assets/progress.css': { file: path.join(TEMPLATES, 'progress.css'), type: 'text/css; charset=utf-8' },
    }
    // mode: 'slow' (delayed real payload) | 'ok' | 'fail' (503, service down)
    const mode = { value: 'slow', delayMs: 1400 }
    const proxyPort = await freePort()
    proxy = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://127.0.0.1:${proxyPort}`)
        if (url.pathname === '/api/progress') {
          const current = mode.value
          if (current === 'slow') await new Promise((resolve) => setTimeout(resolve, mode.delayMs))
          if (current === 'fail') {
            res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: '模拟：本机进度服务暂时不可用' }))
            return
          }
          const upstream = await fetch(`${origin}/api/progress?id=${encodeURIComponent(url.searchParams.get('id') || '')}`)
          const body = await upstream.text()
          res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(body)
          return
        }
        const asset = staticFiles[url.pathname]
        if (!asset) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return }
        const content = await readFile(asset.file)
        res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' })
        res.end(content)
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(String(error && error.message ? error.message : error))
      }
    })
    await new Promise((resolve) => proxy.listen(proxyPort, '127.0.0.1', resolve))
    const pageUrl = `http://127.0.0.1:${proxyPort}/progress?id=${encodeURIComponent(projectId)}`
    const shots = shotDir()
    await mkdir(shots, { recursive: true })
    browser = await launchBrowser({ width: 880, height: 1000, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 1000)

    // 1. Loading: skeleton placeholders only, never fake numbers.
    await page.goto(pageUrl)
    const loading = await page.evaluate(`(() => ({
      skeletons: document.querySelectorAll('#body .skel').length,
      counts: Boolean(document.querySelector('.counts')),
      fakeNumbers: document.querySelectorAll('#body .bignum, #body .ver-item, #body .chip').length,
      loadingText: document.querySelector('#body .sr-only')?.textContent || '',
      errorHidden: document.getElementById('error')?.hidden,
    }))()`)
    assert.ok(loading.skeletons >= 8, 'the first paint shows skeleton placeholders')
    assert.equal(loading.counts, false, 'no count chips before real data arrives')
    assert.equal(loading.fakeNumbers, 0, 'skeleton never renders fake numbers or version cards')
    assert.equal(loading.loadingText, '正在加载项目进度…')
    assert.equal(loading.errorHidden, true)
    await page.screenshot(path.join(shots, 'progress-loading.png'))

    // 2. Real data arrives; polling then fails → top error card + old data kept.
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel') && document.querySelector('.sec-now')?.innerText.includes('旧数据在轮询失败时必须保留')", { label: 'slow real payload rendered', timeout: 12000 })
    mode.value = 'fail'
    await page.evaluate("window.dispatchEvent(new Event('online'))")
    await page.waitFor("document.getElementById('error')?.hidden === false && document.getElementById('errorTitle')?.textContent === '暂时读不到最新进度'", { label: 'poll failure error card shown', timeout: 8000 })
    const afterPollFail = await page.evaluate(`(() => ({
      title: document.getElementById('errorTitle')?.textContent || '',
      text: document.getElementById('errorText')?.textContent || '',
      fatal: document.getElementById('error')?.classList.contains('error-card--fatal'),
      role: document.getElementById('error')?.getAttribute('role') || '',
      retry: document.getElementById('retry')?.textContent || '',
      countsStillThere: Boolean(document.querySelector('.counts')),
      nowText: document.querySelector('.sec-now')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      ctxVersion: document.getElementById('ctxVersion')?.textContent || '',
    }))()`)
    assert.equal(afterPollFail.title, '暂时读不到最新进度')
    // the page's current error-card wording (progress.js showError)
    assert.match(afterPollFail.text, /本机进度服务暂时不可用/)
    assert.match(afterPollFail.text, /不会把旧数据当作最新进度/)
    assert.equal(afterPollFail.fatal, false, 'poll failure keeps the old data and uses the compact top error card')
    assert.equal(afterPollFail.role, 'alert')
    assert.equal(afterPollFail.retry, '重试')
    assert.equal(afterPollFail.countsStillThere, true, 'old data stays visible while the poll is failing')
    assert.match(afterPollFail.nowText, /旧数据在轮询失败时必须保留/)
    assert.match(afterPollFail.ctxVersion, /v3\.0\.0/)
    await page.evaluate("window.scrollTo(0, 0)")
    await page.screenshot(path.join(shots, 'progress-poll-error.png'))

    // Retry succeeds → the error card clears and the page stays intact.
    mode.value = 'ok'
    await page.click('#retry')
    await page.waitFor("document.getElementById('error')?.hidden === true && Boolean(document.querySelector('.counts'))", { label: 'retry clears the poll error', timeout: 8000 })
    const recovered = await page.evaluate("({ counts: Boolean(document.querySelector('.counts')), hero: document.getElementById('ctxVersion')?.textContent || '', errorHidden: document.getElementById('error')?.hidden })")
    assert.equal(recovered.counts, true)
    assert.match(recovered.hero, /v3\.0\.0/)
    assert.equal(recovered.errorHidden, true)

    // 3. Initial load fails: a prominent full-page error card with retry, then
    // retry recovers into the normal page.
    const fatal = await browser.newPage()
    await fatal.setViewport(880, 1000)
    mode.value = 'fail'
    await fatal.goto(pageUrl)
    await fatal.waitFor("document.getElementById('error')?.hidden === false && document.getElementById('errorTitle')?.textContent === '暂时读不到最新进度'", { label: 'fatal error card shown', timeout: 8000 })
    const fatalState = await fatal.evaluate(`(() => ({
      title: document.getElementById('errorTitle')?.textContent || '',
      text: document.getElementById('errorText')?.textContent || '',
      fatal: document.getElementById('error')?.classList.contains('error-card--fatal'),
      retry: document.getElementById('retry')?.textContent || '',
      counts: Boolean(document.querySelector('.counts')),
      skeletons: document.querySelectorAll('#body .skel').length,
      role: document.getElementById('error')?.getAttribute('role') || '',
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }))()`)
    assert.equal(fatalState.title, '暂时读不到最新进度')
    // the fatal card renders the page's own i18n text (progress.js showError),
    // not the service's message field
    assert.match(fatalState.text, /本机进度服务暂时不可用.*不会把旧数据当作最新进度/)
    assert.equal(fatalState.fatal, true, 'a first-load failure renders the full-width error card')
    assert.equal(fatalState.retry, '重试')
    assert.equal(fatalState.counts, false, 'no fake numbers while the first load is failing')
    assert.ok(fatalState.skeletons >= 8, 'skeleton placeholders stay behind the fatal card')
    assert.equal(fatalState.role, 'alert')
    assert.ok(fatalState.overflow <= 0)
    await fatal.screenshot(path.join(shots, 'progress-fatal-error.png'))
    mode.value = 'ok'
    await fatal.click('#retry')
    await fatal.waitFor("document.getElementById('error')?.hidden === true && Boolean(document.querySelector('.counts')) && Boolean(document.querySelector('.view-panel'))", { label: 'fatal error recovers via retry', timeout: 8000 })
    const fatalRecovered = await fatal.evaluate("({ err: document.getElementById('error')?.hidden, hero: document.getElementById('ctxVersion')?.textContent || '', now: document.querySelector('.sec-now')?.innerText.includes('旧数据在轮询失败时必须保留') || false })")
    assert.equal(fatalRecovered.err, true)
    assert.match(fatalRecovered.hero, /v3\.0\.0/)
    assert.equal(fatalRecovered.now, true)
    await fatal.close()
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (proxy) await new Promise((resolve) => proxy.close(resolve))
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
