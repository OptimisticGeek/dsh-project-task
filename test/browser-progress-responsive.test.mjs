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

const VIEWPORTS = [
  { name: 'portrait-320', width: 320, height: 568, orientation: 'portrait' },
  { name: 'portrait-360', width: 360, height: 740, orientation: 'portrait' },
  { name: 'portrait-390', width: 390, height: 844, orientation: 'portrait' },
  { name: 'portrait-414', width: 414, height: 896, orientation: 'portrait' },
  { name: 'landscape-568', width: 568, height: 320, orientation: 'landscape' },
  { name: 'landscape-589', width: 589, height: 400, orientation: 'landscape' },
  { name: 'landscape-667', width: 667, height: 375, orientation: 'landscape' },
  { name: 'landscape-768', width: 768, height: 500, orientation: 'landscape' },
  { name: 'landscape-880', width: 880, height: 500, orientation: 'landscape' },
  { name: 'landscape-1024', width: 1024, height: 640, orientation: 'landscape' },
  { name: 'landscape-1280', width: 1280, height: 720, orientation: 'landscape' },
]

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: long text is truncated with ellipsis and a full hover title, and all five perspectives fit portrait and landscape viewports', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-responsive')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const token = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'.repeat(2)
    const longMilestone = '多视角响应式与超长文本截断里程碑_' + '超长里程碑名称'.repeat(10) + '_' + token
    const longStage = '实现超长阶段名称展示与多断点布局验收_' + '超长阶段名称'.repeat(10) + '_' + token
    const longActiveTitle = '修复超长文本溢出：正在做卡片标题不应挤成竖排或遮挡相邻信息_' + '多断点响应式验收'.repeat(8) + '_' + token
    const longReadyTitle = '补齐优先队列的超长标题省略号与悬浮全文验收_' + '接下来任务标题'.repeat(12) + '_' + token
    const longDoneTitle = '完成后仍需完整记录的超长交付标题_' + '已交付成果验收'.repeat(12) + '_' + token
    const longProgress = '当前进展：' + '正在逐项修复长文本溢出并验证窄屏与宽屏布局，标签单独成行、正文限制三行。'.repeat(8) + ' https://example.com/' + 'unbroken-path-segment'.repeat(3) + '。'
    const longEvidence = '验收证据：' + '已完成多种屏幕尺寸下的截断、悬浮全文、换行与无横向滚动检查；'.repeat(6) + ' https://example.com/' + 'evidence-segment'.repeat(4) + '。'
    const longReason = '待老板拍板：是否将超长阻塞原因完整展示并在任务完成后主动询问推进方式；' + '原因详情需要保留以便悬浮查看'.repeat(8) + ' https://example.com/' + 'blocked-reason'.repeat(3)
    const longOwner = '超长负责人名称_' + '超长负责人及会话'.repeat(10)

    const activeMilestone = run(['milestone', 'create', '--name', longMilestone, '--stages', longStage], 'create active milestone').milestone
    const doneMilestone = run(['milestone', 'create', '--name', '已交付里程碑_' + '历史成果'.repeat(8), '--stages', '已交付阶段_' + '归档验证'.repeat(6)], 'create done milestone').milestone
    const listed = run(['milestone', 'list'], 'list milestones')
    const stageOf = (milestone) => listed.stages.find((item) => item.milestoneCode === milestone.code).code
    const create = (milestone, title, priority = 'P1') => run(['create', '--title', title, '--priority', priority, '--stage', stageOf(milestone)], `create ${title.slice(0, 16)}`).task.id
    const ids = {
      active: create(activeMilestone, longActiveTitle, 'P0'),
      ready: create(activeMilestone, longReadyTitle, 'P1'),
      blocked: create(activeMilestone, '等待外部验收环境确认', 'P1'),
      done: create(doneMilestone, longDoneTitle, 'P1'),
    }
    run(['start', ids.active], 'start active')
    run(['note', 'progress', ids.active, longProgress], 'long progress')
    run(['start', ids.blocked], 'start blocked')
    run(['block', ids.blocked, '--reason', longReason], 'long blocker reason')
    run(['start', ids.done], 'start done')
    run(['done', ids.done, '--version', 'v-long-responsive', '--evidence', longEvidence], 'done with long evidence')

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    await storeFor(root, CONFIG).mutate('responsive_fixture_long_owner', 'tester', (board) => {
      for (const id of [ids.active, ids.ready]) board.tasks.find((task) => task.id === id).holder = longOwner
      return { changedTasks: [ids.active, ids.ready] }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const url = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    const api = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    const byId = Object.fromEntries(api.tasks.map((task) => [task.id, task]))
    const active = byId[ids.active]
    const ready = byId[ids.ready]
    const blocked = byId[ids.blocked]
    const done = byId[ids.done]
    assert.ok(active.holder.startsWith('超长负责人名称_'), 'fixture owner is the long holder name')
    assert.ok(active.holder.length >= 78, 'fixture holder reaches the projection text limit while remaining wide enough to overflow narrow layouts')
    assert.equal(active.progressText, active.progressText.slice(0, 240), 'fixture progress is exposed up to the projection limit')
    assert.ok(active.progressText.length >= 180, 'fixture progress is long enough to exceed three lines')
    assert.ok(ready.title.length >= 120 && done.title.length >= 120, 'fixture titles are genuinely long')

    browser = await launchBrowser({ width: 880, height: 886, language: 'zh-CN' })
    const page = await browser.newPage()
    const shots = process.env.PTASK_SCREENSHOT_DIR
    if (shots) await mkdir(shots, { recursive: true })
    await page.setViewport(VIEWPORTS[0].width, VIEWPORTS[0].height)
    await page.goto(url)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: 'responsive fixture rendered' })

    const clickView = async (key) => {
      const selected = await page.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.id")
      if (selected === `viewTab-${key}`) return
      await page.click(`#viewTab-${key}`)
      await page.waitFor(`document.querySelector('#viewTab-${key}')?.getAttribute('aria-selected') === 'true' && document.querySelector('#viewPanel')?.getAttribute('aria-labelledby') === 'viewTab-${key}'`, { label: `switch to ${key}` })
    }
    const geometry = () => page.evaluate(`(() => {
      const visible = (el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
      };
      const offenders = [];
      for (const el of document.querySelectorAll('#body, #body *')) {
        if (!visible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.right > window.innerWidth + 1 || rect.left < -1) {
          offenders.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 60), left: Math.round(rect.left), right: Math.round(rect.right) });
        }
      }
      const tabs = [...document.querySelectorAll('.view-tab')].map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, text: el.textContent }; });
      const tabsOverlap = tabs.some((tab, index) => index > 0 && tab.left < tabs[index - 1].right - 0.5);
      const tabsFit = tabs.every((tab) => tab.left >= -0.5 && tab.right <= window.innerWidth + 0.5) && tabsOverlap === false;
      const boxInfo = (el) => {
        if (!el) return null;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return {
          title: el.getAttribute('title') || '',
          text: (el.textContent || '').trim(),
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
          top: Math.round(rect.top * 10) / 10,
          bottom: Math.round(rect.bottom * 10) / 10,
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          lineHeight: parseFloat(style.lineHeight) || 0,
          whiteSpace: style.whiteSpace,
          overflow: style.overflow,
          textOverflow: style.textOverflow,
          webkitLineClamp: style.webkitLineClamp || style.getPropertyValue('-webkit-line-clamp') || 'none',
          display: style.display,
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
        };
      };
      const cardFits = (selector) => [...document.querySelectorAll(selector)].map((el) => ({ cls: el.className, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight }));
      return {
        view: document.querySelector('.view-tab[aria-selected="true"]')?.id.replace('viewTab-', ''),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        offenders,
        tabs,
        tabsOverlap,
        tabsFit,
        cards: cardFits('a.now-row, a.next-row, a.done-row, a.outcome-row, .omile, .dmile, .owner-card'),
        nextTitle: boxInfo(document.querySelector('a.next-row .next-title')),
        nextOwner: boxInfo(document.querySelector('a.next-row .now-owner')),
        nextRow: boxInfo(document.querySelector('a.next-row')),
        nowTitle: boxInfo(document.querySelector('a.now-row .now-title')),
        nowOwner: boxInfo(document.querySelector('a.now-row .now-owner')),
        nowProgress: boxInfo(document.querySelector('a.now-row .now-progress-text')),
        nowRow: boxInfo(document.querySelector('a.now-row')),
        doneTitle: boxInfo(document.querySelector('a.done-row .done-title')),
        doneEvidence: boxInfo(document.querySelector('a.done-row .done-evidence')),
        doneRow: boxInfo(document.querySelector('a.done-row')),
        unitTitle: boxInfo(document.querySelector('a.trow .t-title')),
        conclBad: boxInfo(document.querySelector('.concl-list .v-bad')),
        outcomeTitle: boxInfo(document.querySelector('.outcome-title')),
        outcomeEvidence: boxInfo(document.querySelector('.outcome-evidence')),
        milestoneName: boxInfo(document.querySelector('.mname')),
        deliveryMilestone: boxInfo(document.querySelector('.dmile .mname')),
        stageName: boxInfo(document.querySelector('.dstage-name')),
        groupTitle: boxInfo(document.querySelector('.dgroup-title')),
        ownerName: boxInfo(document.querySelector('.owner-name')),
        ownerTask: boxInfo(document.querySelector('.owner-task-title')),
        blockText: boxInfo(document.querySelector('.block-text')),
      };
    })()`)

    for (const viewport of VIEWPORTS) {
      await page.setViewport(viewport.width, viewport.height)
      for (const key of ['overview', 'outcome', 'delivery', 'execution', 'coordination']) {
        await clickView(key)
        const g = await geometry()
        const where = `${viewport.name} ${key}`
        assert.equal(g.view, key)
        assert.equal(g.docOverflow, 0, `${where}: document has no horizontal scroll`)
        assert.deepEqual(g.offenders, [], `${where}: no visible element extends beyond the viewport`)
        assert.equal(g.tabsOverlap, false, `${where}: perspective tabs do not overlap`)
        assert.equal(g.tabsFit, true, `${where}: perspective tabs all fit without clipping`)
        for (const card of g.cards) {
          assert.ok(card.scrollWidth <= card.clientWidth + 1, `${where}: card ${card.cls} must not scroll horizontally (${card.scrollWidth}/${card.clientWidth})`)
          assert.ok(card.scrollHeight <= card.clientHeight + 1, `${where}: card ${card.cls} must not overflow vertically (${card.scrollHeight}/${card.clientHeight})`)
        }
        if (key === 'overview') {
          // Overview no longer repeats Up next: ready tasks live inside the
          // expanded milestone with the same ellipsis contract as other task rows.
          assert.equal(g.nextRow, null, `${where}: overview renders no duplicate Up next rows`)
          // Current work: bounded title (2 lines), label row separated from the
          // body, body clamped to 3 lines with full text available on hover.
          assert.equal(g.nowTitle.title, active.title)
          assert.ok(g.nowTitle.height <= g.nowTitle.lineHeight * 2 + 1, `${where}: now title is capped at two lines`)
          assert.equal(g.nowProgress.title, active.progressText, `${where}: progress tooltip holds the full projected text`)
          assert.equal(g.nowProgress.webkitLineClamp, '3')
          assert.equal(g.nowProgress.overflow, 'hidden')
          assert.ok(g.nowProgress.height <= g.nowProgress.lineHeight * 3 + 1, `${where}: progress body is capped at three lines (${g.nowProgress.height}/${g.nowProgress.lineHeight})`)
          assert.ok(g.nowProgress.scrollHeight > g.nowProgress.clientHeight, `${where}: long progress is actually clamped with ellipsis`)
          assert.equal(g.nowOwner.title, `负责人 ${active.holderLabel}`)
          // Recently completed: title 2-line clamp, evidence 1-line ellipsis;
          // both keep complete tooltip text.
          assert.equal(g.doneTitle.title, done.title, `${where}: completed title tooltip has the full title`)
          assert.equal(g.doneTitle.webkitLineClamp, '2')
          assert.ok(g.doneTitle.height <= g.doneTitle.lineHeight * 2 + 1, `${where}: completed title is capped at two lines`)
          assert.ok(g.doneTitle.scrollHeight > g.doneTitle.clientHeight, `${where}: long completed title is actually clamped`)
          assert.equal(g.doneEvidence.title, done.doneEvidence, `${where}: evidence tooltip has the full recorded evidence`)
          assert.equal(g.doneEvidence.whiteSpace, 'nowrap')
          assert.equal(g.doneEvidence.textOverflow, 'ellipsis')
          assert.ok(g.doneEvidence.scrollWidth > g.doneEvidence.clientWidth, `${where}: long evidence is ellipsized`)
          // Expanded milestone: completed/pending/active task titles stay on one line with ellipsis and full title.
          assert.equal(g.unitTitle.title, active.title, `${where}: milestone task tooltip has the full title`)
          assert.equal(g.unitTitle.whiteSpace, 'nowrap')
          assert.equal(g.unitTitle.textOverflow, 'ellipsis')
          assert.ok(g.unitTitle.scrollWidth > g.unitTitle.clientWidth, `${where}: long milestone task title is ellipsized`)
          assert.equal(g.blockText.title, blocked.reason, `${where}: blocked reason tooltip has the full projected reason`)
          assert.equal(g.blockText.whiteSpace, 'nowrap')
          assert.equal(g.blockText.textOverflow, 'ellipsis')
          assert.equal(g.conclBad.title, blocked.reason, `${where}: conclusion reason tooltip keeps the complete reason`)
        }
        if (key === 'outcome') {
          assert.equal(g.outcomeTitle.title, done.title, `${where}: outcome title tooltip has the full title`)
          assert.equal(g.outcomeTitle.webkitLineClamp, '2')
          assert.ok(g.outcomeTitle.height <= g.outcomeTitle.lineHeight * 2 + 1, `${where}: outcome title capped at two lines`)
          assert.ok(g.outcomeTitle.scrollHeight > g.outcomeTitle.clientHeight, `${where}: long outcome title is clamped`)
          assert.equal(g.outcomeEvidence.title, done.doneEvidence, `${where}: outcome evidence tooltip holds full evidence`)
          assert.ok(g.milestoneName.title.includes(longMilestone), `${where}: milestone tooltip keeps its full name`)
        }
        if (key === 'delivery') {
          // Up-next rows are kept only where they carry distinct information;
          // delivery's milestone cards do not list tasks, so its queue keeps the
          // single-line ellipsis title and responsive owner placement.
          assert.ok(g.nextTitle.width >= 150, `${where}: next title width ${g.nextTitle.width} is not squeezed`)
          assert.equal(g.nextTitle.whiteSpace, 'nowrap')
          assert.equal(g.nextTitle.textOverflow, 'ellipsis')
          assert.equal(g.nextTitle.overflow, 'hidden')
          assert.ok(g.nextTitle.height <= g.nextTitle.lineHeight + 1, `${where}: next title stays on one line`)
          assert.ok(g.nextTitle.scrollWidth > g.nextTitle.clientWidth, `${where}: long next title is actually truncated`)
          assert.equal(g.nextTitle.title, ready.title, `${where}: hovering next title reveals the full title`)
          assert.equal(g.nextOwner.title, `负责人 ${ready.holderLabel}`, `${where}: owner tooltip keeps the full projected owner label`)
          if (viewport.width <= 620) {
            assert.ok(g.nextOwner.top >= g.nextTitle.bottom - 1, `${where}: owner metadata moves below the title instead of squeezing it`)
          } else {
            assert.ok(g.nextOwner.top < g.nextTitle.bottom, `${where}: owner sits on the title row on wider screens`)
            assert.ok(g.nextOwner.left >= g.nextTitle.right - 1, `${where}: owner is laid out after the title without overlap`)
          }
          assert.ok(g.deliveryMilestone.title.includes(longMilestone), `${where}: delivery milestone tooltip keeps its full name`)
          assert.equal(g.stageName.title, active.stageName)
          assert.equal(g.stageName.whiteSpace, 'nowrap')
          assert.equal(g.stageName.textOverflow, 'ellipsis')
          assert.ok(g.stageName.scrollWidth > g.stageName.clientWidth, `${where}: long stage name is ellipsized`)
          assert.equal(g.groupTitle.title, api.tasks.find((task) => task.id === ids.done).milestoneName, `${where}: group title tooltip keeps the full milestone name`)
          assert.equal(g.doneTitle.title, done.title)
          assert.equal(g.doneEvidence.title, done.doneEvidence)
        }
        if (key === 'execution') {
          assert.equal(g.nextTitle.title, ready.title)
          assert.equal(g.nowProgress.title, active.progressText)
          assert.equal(g.doneTitle.title, done.title)
          assert.equal(g.unitTitle, null, 'execution lens remains task-level without the milestone aggregate')
        }
        if (key === 'coordination') {
          assert.equal(g.ownerName.title, active.holderLabel, `${where}: owner tooltip keeps the full owner@session label`)
          assert.equal(g.ownerName.whiteSpace, 'nowrap')
          assert.equal(g.ownerName.textOverflow, 'ellipsis')
          assert.ok(g.ownerName.scrollWidth > g.ownerName.clientWidth, `${where}: long owner label is ellipsized`)
          assert.equal(g.ownerTask.title, active.title, `${where}: owner task tooltip holds full title`)
          assert.equal(g.ownerTask.webkitLineClamp, '2')
          assert.ok(g.ownerTask.height <= g.ownerTask.lineHeight * 2 + 1, `${where}: owner task title caps at two lines`)
          assert.ok(g.ownerTask.scrollHeight > g.ownerTask.clientHeight, `${where}: long owner task title is clamped`)
          assert.equal(g.doneTitle.title, done.title)
          assert.equal(g.doneEvidence.title, done.doneEvidence)
          assert.equal(g.outcomeTitle, null)
        }
        if (shots && (viewport.name === 'portrait-320' || viewport.name === 'landscape-880' || viewport.name === 'landscape-1280')) {
          await page.screenshot(path.join(shots, `${viewport.name}-${key}.png`))
        }
      }
    }
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
