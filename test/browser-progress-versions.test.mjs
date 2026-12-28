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
import { fileURLToPath } from 'node:url'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const TEMPLATES = fileURLToPath(new URL('../templates/', import.meta.url))
const DEFAULT_SHOTS = fileURLToPath(new URL('../docs/assets/v0.1.0-progress/', import.meta.url))

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

function shotDir() {
  return process.env.PTASK_SCREENSHOT_DIR || DEFAULT_SHOTS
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

    // v1.0.0 is the active release train; it also gets a default milestone
    // automatically, which stays visible (unfinished, no tasks yet).
    run(['version', 'create', 'v1.0.0', '--name', '首个正式版本', '--description', '交付版本优先的进度页与版本说明体系', '--activate'], 'create v1.0.0')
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

    const listed = run(['milestone', 'list'], 'milestone list')
    const defaultMilestone = listed.milestones.find((entry) => entry.versionCode === 'v1.0.0' && entry.code !== msA.code && entry.code !== msB.code)
    assert.ok(defaultMilestone, 'the version carries its auto default milestone')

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
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel') && document.querySelector('.vhead--current')", { label: 'overview with current version progress rendered' })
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
    assert.deepEqual(overview.tabs, ['总览', '版本', '需求池', '协作', '拍板1', '分支'], 'six tabs in the approved order; the decision badge counts blocked work')
    assert.equal(overview.tabsFit, true)
    assert.ok(overview.overflow <= 0)
    assert.equal(overview.ctxProject, 'browser-progress-versions', 'context bar carries the project name')
    assert.match(overview.ctxVersion, /当前版本.*v1\.0\.0/, 'context bar carries the active version badge')
    assert.equal(overview.url, `/progress?id=${encodeURIComponent(projectId)}`, 'default overview keeps a clean shareable URL')
    // The 版本 tab owns version details; progress figures live once in the
    // current-version progress header rather than a duplicate hero card.
    const currentProgress = await page.evaluate(`(() => {
      const head = document.querySelector('.vhead--current');
      return head ? { text: head.innerText.replace(/\\s+/g, ' ').trim(), expanded: head.querySelector('.vtoggle')?.getAttribute('aria-expanded') } : null;
    })()`)
    assert.ok(currentProgress && currentProgress.text.includes('v1.0.0'), 'current version is promoted in the progress section')
    assert.equal(currentProgress.expanded, 'true', 'the current version is expanded by default')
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
        })),
        code: document.getElementById('versionDetailCode')?.textContent || '',
        head: document.querySelector('.ver-head')?.innerText.replace(/\\s+/g, ' ').trim() || '',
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
        docs: [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')].map((item) => ({
          code: item.querySelector('.sv-ms')?.textContent || '',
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
        })),
        docsMeta: document.querySelector('.ver-docs .ver-block__meta')?.textContent || '',
        docsEmpty: text('.ver-docs > .ver-empty'),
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
    assert.deepEqual(view.list.map((item) => item.code), ['v1.0.0', 'v1.1.0'], 'the active version is pinned first, then by order')
    assert.match(view.list[0].cls, /ver-item--active/)
    assert.match(view.list[0].cls, /is-selected/)
    assert.equal(view.list[0].pressed, 'true')
    assert.match(view.list[0].text, /当前激活/)
    assert.match(view.list[0].text, /进行中/)
    assert.match(view.list[0].text, /首个正式版本/)
    assert.match(view.list[0].text, /2\/8 任务 · 0\/3 里程碑/, 'the compact version switcher shows one-line progress facts')
    assert.equal(view.list[1].pressed, 'false')
    assert.match(view.list[1].text, /规划中/)
    assert.match(view.list[1].text, /还没有任务/)
    assert.match(view.list[1].text, /还没有任务 · 0\/1 里程碑/)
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
    assert.ok(wideLayout.listHeight <= 200, `wide compact rail stays short (${wideLayout.listHeight}px)`)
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

    // Release checklist: five rows, verdict and reasons from releaseCheck.
    assert.equal(view.verdict, '综合结论：未就绪')
    assert.equal(view.checkItems.length, 5)
    assert.deepEqual(view.checkItems.map((item) => item.state), ['未满足', '未满足', '未满足', '已满足', '未就绪'])
    assert.match(view.checkItems[0].cls, /is-wait/)
    assert.match(view.checkItems[0].text, /任务是否清空.*未满足.*已完成 2\/8/)
    assert.match(view.checkItems[1].text, /里程碑是否全部验收.*未满足.*已验收 0\/3/)
    assert.match(view.checkItems[2].text, /无待验收里程碑.*未满足.*还有 1 个里程碑待验收确认/)
    assert.match(view.checkItems[3].cls, /is-ok/)
    assert.match(view.checkItems[3].text, /版本说明是否就绪.*已满足.*版本说明已存在/)
    assert.match(view.checkItems[4].text, /综合结论.*未就绪.*暂未就绪，见下方原因/)
    assert.equal(view.reasonsLabel, '未就绪原因')
    assert.ok(view.reasons.some((reason) => /任务尚未全部完成（2\/8）/.test(reason)), 'reasons come from releaseCheck')
    assert.ok(view.reasons.some((reason) => /里程碑待验收/.test(reason)))
    assert.equal(view.reasons.some((reason) => /版本说明/.test(reason)), false, 'ready notes produce no notes reason')

    // Milestones: all three (auto default + two planned), with labels, state,
    // acceptance evidence and detail links.
    assert.equal(view.ms.length, 3)
    const msArow = view.ms.find((item) => item.name.includes(msA.name))
    const msBrow = view.ms.find((item) => item.name.includes(msB.name))
    assert.ok(msArow && msBrow, 'planned milestones are listed')
    assert.ok(msArow.name.startsWith(msA.code), 'milestone rows show code + name')
    assert.ok(msArow.tags.includes(labelOf(msA.code)), 'milestone label tag is visible')
    assert.equal(msArow.state, '已完成')
    assert.ok(msArow.tags.includes('待验收'), 'all-done unaccepted milestone is flagged 待验收')
    assert.equal(msArow.evidence, '任务已完成，等待验收确认')
    assert.match(msArow.evidenceCls, /is-wait/)
    assert.equal(msArow.target, '_blank', 'milestone details open in a new tab')
    assert.ok(msArow.href.includes(`#${msA.code}`))
    assert.equal(msBrow.state, '阻塞')
    assert.ok(msBrow.href.includes(`#${msB.code}`))
    assert.equal(msBrow.evidence, '尚未达成，暂无验收证据')
    assert.ok(view.ms.some((item) => item.evidence === '尚未达成，暂无验收证据'), 'auto default milestone without tasks stays visible with its empty evidence state')

    // Version tasks: filtered from the raw task list by versionCode, sorted
    // doing → open → blocked → done, capped at five until expanded.
    assert.equal(view.tasks.length, 5, 'version tasks start from five rows')
    assert.equal(view.tasks[0].id, ids.doing, 'doing work leads the version task list')
    assert.equal(view.tasks[0].status, '进行中')
    assert.ok(view.tasks.every((row) => row.target === '_blank' && row.rel.includes('noopener') && row.href.includes('/detail?id=') && row.href.endsWith('#' + row.id)), 'every version task opens its detail in a new tab')
    assert.equal(view.tasks.some((row) => row.id === ids.doneA || row.id === ids.doneB), false, 'completed work is folded behind the expand control while 5 rows are shown')
    assert.ok(view.tasks.slice(1).every((row) => row.status === '待开始'), 'open tasks follow doing work')
    assert.match(view.tasks[0].text, /负责人 tester/, 'the version task row names its owner')
    assert.match(view.tasks[0].text, new RegExp(labelOf(msB.code).replace(/\./g, '\\.')), 'the version task row carries its milestone label')
    assert.deepEqual(view.taskMore, { text: '展开其余 3 个任务', expanded: 'false', controls: `verTasks-v1.0.0` })
    await page.click('.ver-task-more')
    await page.waitFor("document.querySelectorAll('.ver-task').length === 8 && document.querySelector('.ver-task-more')?.getAttribute('aria-expanded') === 'true'", { label: 'all version tasks revealed' })
    view = await snapshot()
    assert.deepEqual(view.tasks.map((row) => row.id).slice(0, 1), [ids.doing])
    assert.deepEqual(view.tasks.slice(1, 4).map((row) => row.status), ['待开始', '待开始', '待开始'])
    const blockedIndex = view.tasks.findIndex((row) => row.id === ids.blocked)
    const firstDoneIndex = view.tasks.findIndex((row) => row.status === '已完成')
    assert.ok(blockedIndex > 0 && firstDoneIndex > blockedIndex, 'blocked work comes before completed work')
    assert.equal(view.tasks[blockedIndex].status, '阻塞')
    assert.deepEqual(view.tasks.slice(-2).map((row) => row.id).sort(), [ids.doneA, ids.doneB].sort(), 'completed tasks sort last')
    assert.deepEqual(view.tasks.slice(-2).map((row) => row.status), ['已完成', '已完成'])
    assert.equal(view.taskMore.text, '收起版本任务')

    // Milestone version documents: file names, milestone links (never task
    // links), labels/names/status, update time and expandable safe Markdown.
    assert.equal(view.docsMeta, '活动 4 条')
    assert.equal(view.docs.length, 4)
    const docA = view.docs.find((item) => item.code === msA.code)
    assert.ok(docA, 'milestone document for msA is listed')
    assert.equal(docA.file, `v1.0.0_${msA.code}.md`)
    assert.equal(docA.target, '_blank')
    assert.ok(docA.href.includes('/detail?id=') && docA.href.endsWith('#' + msA.code), 'the milestone document links to its milestone detail')
    assert.equal(docA.title, '版本页交付')
    assert.match(docA.meta, new RegExp('对应里程碑：' + labelOf(msA.code).replace(/\./g, '\\.') + ' · 版本页交付'), 'the linked milestone label and name are shown')
    assert.match(docA.meta, /里程碑状态：进行中/)
    assert.match(docA.meta, /更新 /)
    assert.equal(docA.meta.includes('对应任务'), false, 'documents no longer reference tasks')
    assert.equal(docA.toggle, '展开全文')
    assert.equal(docA.expanded, 'false')
    assert.equal(docA.bodyHidden, true, 'milestone document full text starts collapsed')
    const docB = view.docs.find((item) => item.code === msB.code)
    assert.ok(docB)
    assert.ok(docB.href.endsWith('#' + msB.code))
    assert.match(docB.meta, new RegExp(labelOf(msB.code).replace(/\./g, '\\.') + ' · 发版说明'))
    const missingDocView = view.docs.find((item) => item.code === 'M-9999')
    assert.ok(missingDocView, 'a document pointing at a missing milestone is still listed')
    assert.equal(missingDocView.tag, 'SPAN', 'a missing milestone is not turned into a link')
    assert.equal(missingDocView.href, '', 'a missing milestone has no detail link and never falls back to a task')
    assert.match(missingDocView.meta, /对应里程碑 M-9999 未在当前台账找到/)
    assert.equal(missingDocView.meta.includes('对应任务'), false)
    const emptyBodyView = view.docs.find((item) => item.code === defaultMilestone.code)
    assert.ok(emptyBodyView)
    assert.equal(emptyBodyView.title, defaultMilestone.code, 'a document without H1 falls back to its milestone code')
    assert.match(emptyBodyView.meta, new RegExp('对应里程碑：' + labelOf(defaultMilestone.code).replace(/\./g, '\\.')))

    await page.evaluate(`(() => {
      const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
      const target = items.find((item) => item.querySelector('.sv-ms')?.textContent === ${JSON.stringify(msA.code)});
      target.querySelector('.sv-toggle').click();
    })()`)
    await page.waitFor(`(() => {
      const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
      const target = items.find((item) => item.querySelector('.sv-ms')?.textContent === ${JSON.stringify(msA.code)});
      return Boolean(target) && target.querySelector('.sv-body').hidden === false && target.querySelector('.sv-toggle').getAttribute('aria-expanded') === 'true';
    })()`, { label: 'milestone document full text expanded' })
    view = await snapshot()
    const expandedDoc = view.docs.find((item) => item.bodyHidden === false)
    assert.ok(expandedDoc && expandedDoc.toggle === '收起全文')
    assert.equal(expandedDoc.code, msA.code, 'the expanded document is the one for milestone msA')
    assert.ok(expandedDoc.body.includes('新增版本标签页与'), 'expanded body renders the document text')
    assert.ok(expandedDoc.body.includes('保留原有进度、协作、拍板与分支能力'))

    // Empty body: the document without content shows the plain empty-body copy.
    await page.evaluate(`(() => {
      const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
      const target = items.find((item) => item.querySelector('.sv-ms')?.textContent === ${JSON.stringify(defaultMilestone.code)});
      target.querySelector('.sv-toggle').click();
    })()`)
    await page.waitFor(`(() => {
      const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
      const target = items.find((item) => item.querySelector('.sv-ms')?.textContent === ${JSON.stringify(defaultMilestone.code)});
      return Boolean(target) && target.querySelector('.sv-body').hidden === false;
    })()`, { label: 'empty-body milestone document expanded' })
    view = await snapshot()
    const emptyDoc = view.docs.find((item) => item.code === defaultMilestone.code)
    assert.equal(emptyDoc.bodyHidden, false)
    assert.ok(emptyDoc.body.includes('这份里程碑文档暂无正文'), 'a document with no body shows the empty-body copy')
    await page.evaluate(`(() => {
      const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
      const target = items.find((item) => item.querySelector('.sv-ms')?.textContent === ${JSON.stringify(defaultMilestone.code)});
      target.querySelector('.sv-toggle').click();
    })()`)
    await page.waitFor(`(() => {
      const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
      const target = items.find((item) => item.querySelector('.sv-ms')?.textContent === ${JSON.stringify(defaultMilestone.code)});
      return Boolean(target) && target.querySelector('.sv-body').hidden === true;
    })()`, { label: 'empty-body milestone document collapsed again' })

    // Expanded state + selection survive tab switches and silent re-renders.
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true'", { label: 'back to overview' })
    let switched = await page.evaluate("location.pathname + location.search")
    assert.equal(switched, `/progress?id=${encodeURIComponent(projectId)}`, 'leaving the versions tab drops view + version from the URL')
    await page.click('#viewTab-versions')
    await page.waitFor("document.querySelector('#viewTab-versions')?.getAttribute('aria-selected') === 'true' && document.querySelector('.sv-item .sv-body:not([hidden])')", { label: 'versions tab restored with milestone document still open' })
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
    assert.ok(view.reasons.some((reason) => /里程碑待验收/.test(reason)), 'the auto default milestone still needs acceptance')
    assert.ok(view.reasons.some((reason) => /版本说明尚未填写/.test(reason)))
    assert.equal(view.ms.length, 1, 'a new version shows its untouched default milestone')
    assert.equal(view.ms[0].state, '待开始')
    assert.equal(view.ms[0].evidence, '尚未达成，暂无验收证据')
    assert.ok(view.notes.includes('本版本还没有版本说明'), 'no-notes empty state')
    assert.ok(view.notes.includes('交付后对照预期目标写实际结果'), 'no-notes hint points to the expected outcome and prompt')
    assert.ok(view.tasksEmpty.some((line) => line.includes('这个版本下还没有任务')), 'no-tasks empty state')
    assert.deepEqual(view.tasks, [])
    assert.equal(view.taskMore, null)
    assert.ok(view.inlineEmpties.some((line) => line.includes('本版本还没有里程碑版本文档')), 'no-milestone-documents empty state')
    assert.deepEqual(view.docs, [])
    assert.equal(view.archived, null)
    await page.screenshot(path.join(shots, 'versions-empty.png'))

    // A poll refresh updates version docs without dropping the selection or
    // the expanded milestone document body.
    await page.click('.ver-item[data-version-code="v1.0.0"]')
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v1.0.0' && document.querySelector('.sv-item .sv-body:not([hidden])')", { label: 'back on the active version with expanded state kept' })
    await writeFile(path.join(versionsDir, 'v1.0.0.md'), LONG_NOTES + '\n\n## 补充\n\n轮询后出现的新段落。\n', 'utf8')
    await page.evaluate("window.dispatchEvent(new Event('online'))")
    await page.waitFor("document.querySelector('.ver-notes')?.innerText.includes('轮询后出现的新段落')", { label: 'versions notes refresh through polling', timeout: 12000 })
    const afterPoll = await page.evaluate(`(() => {
      const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
      return {
        code: document.getElementById('versionDetailCode')?.textContent || '',
        expandedIds: items.filter((item) => !item.querySelector('.sv-body').hidden).map((item) => item.querySelector('.sv-ms')?.textContent || ''),
        selected: document.querySelector('.ver-item.is-selected')?.dataset.versionCode || '',
      };
    })()`)
    assert.deepEqual(afterPoll, { code: 'v1.0.0', expandedIds: [msA.code], selected: 'v1.0.0' }, 'silent refresh keeps selection and expanded milestone document state')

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
    // Re-expand one milestone document and all tasks for the evidence screenshot.
    if (await page.evaluate("document.querySelectorAll('.ver-task').length") < 8) {
      await page.click('.ver-task-more')
      await page.waitFor("document.querySelectorAll('.ver-task').length === 8", { label: 'tasks expanded for screenshot' })
    }
    if (!(await page.evaluate("Boolean(document.querySelector('.sv-item .sv-body:not([hidden])'))"))) {
      await page.evaluate(`(() => {
        const items = [...document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item')];
        const target = items.find((item) => item.querySelector('.sv-ms')?.textContent === ${JSON.stringify(msA.code)});
        target.querySelector('.sv-toggle').click();
      })()`)
      await page.waitFor("document.querySelector('.sv-item .sv-body:not([hidden])')", { label: 'milestone document expanded for screenshot' })
    }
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
    const listed = run(['milestone', 'list'], 'milestone list')
    const defaultMilestone = listed.milestones.find((milestone) => milestone.versionCode === 'v2.0.0')
    assert.ok(defaultMilestone, 'a new version carries its auto default milestone')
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
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v2.0.0' && document.querySelector('.sv-archived')", { label: 'released version detail rendered' })

    const released = await page.evaluate(`(() => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      const item = document.querySelector('.ver-item');
      const archived = document.querySelector('.sv-archived');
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
        docsMeta: document.querySelector('.ver-docs .ver-block__meta')?.textContent || '',
        activeEmpty: text('.ver-docs > .ver-empty'),
        activeDocItems: document.querySelectorAll('.sv-list:not(.sv-list--archived) .sv-item').length,
        archivedLabel: archived?.querySelector('.sv-archived__label')?.textContent || '',
        archivedWhen: archived?.querySelector('.sv-archived__when')?.textContent || '',
        archivedToggle: archived?.querySelector('.sv-archived__toggle')?.textContent || '',
        archivedExpanded: archived?.querySelector('.sv-archived__toggle')?.getAttribute('aria-expanded') || '',
        archivedItemsBefore: archived?.querySelectorAll('.sv-list--archived .sv-item').length || 0,
        rawHtmlHasRoot: document.getElementById('viewPanel').innerHTML.includes(${JSON.stringify(root)}) || document.getElementById('viewPanel').innerHTML.includes(${JSON.stringify(root.replace(/\\/g, '\\\\'))}),
        bodyText: document.body.innerText,
      };
    })()`)
    assert.equal(released.heroVersionCard, false, 'hero card only shows an active version')
    assert.equal(released.ctxVersionHidden, true, 'context bar version badge disappears without an active version')
    assert.match(released.itemText, /v2\.0\.0/)
    assert.match(released.itemText, /已发版/)
    assert.match(released.itemText, /1\/1 任务 · 1\/1 里程碑/)
    assert.match(released.archivedLabel, /已归档里程碑文档 1 份（可恢复副本位于 docs\/versions\/archive\/v2\.0\.0\/）/, 'archive notice names the relative archive folder')
    assert.match(released.noActive, /当前没有激活版本/)
    assert.match(released.head, /已发版/)
    assert.equal(released.verdict, '综合结论：已发版')
    assert.deepEqual(released.checkStates, ['已满足', '已满足', '已满足', '已满足', '已发版'])
    assert.ok(released.checkCls.every((cls) => cls.includes('is-ok')), 'every checklist row is satisfied after release')
    assert.ok(released.notes.includes('这是人工定稿的首个发布版本说明'))
    assert.match(released.docsMeta, /活动 0 条 · 归档 1 条/)
    assert.ok(released.activeEmpty.some((line) => line.includes('本版本还没有里程碑版本文档')), 'active milestone documents are empty after release')
    assert.equal(released.activeDocItems, 0)
    assert.equal(released.archivedToggle, '查看归档副本')
    assert.equal(released.archivedExpanded, 'false')
    assert.equal(released.archivedItemsBefore, 0, 'archived copies stay collapsed until asked for')
    assert.match(released.archivedWhen, /归档于 /)
    assert.equal(released.rawHtmlHasRoot, false, 'no absolute workspace path is rendered into the page')
    assert.equal(released.bodyText.includes(root), false, 'no absolute workspace path in visible text')

    await page.click('.sv-archived__toggle')
    await page.waitFor("document.querySelector('.sv-archived__toggle')?.getAttribute('aria-expanded') === 'true' && document.querySelector('.sv-list--archived .sv-item')", { label: 'archived copies revealed' })
    const archivedView = await page.evaluate(`(() => {
      const box = document.querySelector('.sv-archived');
      const item = box.querySelector('.sv-list--archived .sv-item');
      const focus = document.activeElement?.className || '';
      return {
        toggle: box.querySelector('.sv-archived__toggle')?.textContent || '',
        focus,
        items: box.querySelectorAll('.sv-list--archived .sv-item').length,
        archivedClass: item?.className || '',
        code: item?.querySelector('.sv-ms')?.textContent || '',
        tag: item?.querySelector('.sv-ms')?.tagName || '',
        href: item?.querySelector('.sv-ms')?.getAttribute('href') || '',
        target: item?.querySelector('.sv-ms')?.getAttribute('target') || '',
        title: item?.querySelector('.sv-title')?.textContent || '',
        file: item?.querySelector('.sv-file')?.textContent || '',
        meta: item?.querySelector('.sv-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        toggleLabel: item?.querySelector('.sv-toggle')?.textContent || '',
        htmlHasRoot: document.getElementById('viewPanel').innerHTML.includes(${JSON.stringify(root)}),
      };
    })()`)
    assert.equal(archivedView.toggle, '收起归档副本')
    assert.equal(archivedView.focus.includes('sv-archived__toggle'), true, 'focus stays on the archive toggle after re-render')
    assert.equal(archivedView.items, 1)
    assert.match(archivedView.archivedClass, /sv-item--archived/)
    assert.equal(archivedView.code, defaultMilestone.code)
    assert.equal(archivedView.tag, 'A', 'an archived document with a found milestone links to it')
    assert.equal(archivedView.target, '_blank')
    assert.ok(archivedView.href.includes('/detail?id=') && archivedView.href.endsWith('#' + defaultMilestone.code), 'the archived milestone link opens the milestone detail, not a task')
    assert.equal(archivedView.title, '完成首个版本交付')
    assert.equal(archivedView.file, `v2.0.0_${defaultMilestone.code}.md`)
    assert.match(archivedView.meta, /归档于 /, 'archived entries show their archive time')
    assert.match(archivedView.meta, new RegExp('对应里程碑：' + archivedEntry.milestoneLabel.replace(/\./g, '\\.') + ' · ' + archivedEntry.milestoneName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'archived entries show their milestone label and name')
    assert.match(archivedView.meta, /里程碑状态：已完成/)
    assert.equal(archivedView.meta.includes('对应任务'), false)
    assert.equal(archivedView.toggleLabel, '展开全文')
    assert.equal(archivedView.htmlHasRoot, false)
    await page.click('.sv-list--archived .sv-item .sv-toggle')
    await page.waitFor("document.querySelector('.sv-list--archived .sv-body:not([hidden])')", { label: 'archived copy full text expanded' })
    const archivedBody = await page.evaluate("document.querySelector('.sv-list--archived .sv-body').innerText.replace(/\\s+/g, ' ').trim()")
    assert.ok(archivedBody.includes('首个版本交付并验证'))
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
            res.end(JSON.stringify({ ok: false, message: '模拟：本机只读服务暂时不可用' }))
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
    assert.match(afterPollFail.text, /模拟：本机只读服务暂时不可用/)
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
    assert.match(fatalState.text, /模拟：本机只读服务暂时不可用.*不会把旧数据当作最新进度/)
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
