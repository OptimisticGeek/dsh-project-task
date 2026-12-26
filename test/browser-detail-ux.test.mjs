import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

async function withDetailWorld(name, build, run) {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, name)
    const cli = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const fixture = await build({ world, root, cli })
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 1280, height: 900, language: 'zh-CN' })
    await run({ ...fixture, world, root, cli, projectId, port, origin, browser, page: await browser.newPage() })
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
}

async function openDetail(page, origin, projectId, target) {
  await page.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}#${target}`)
  await page.waitFor("document.getElementById('loading')?.hidden === true && document.getElementById('error')?.hidden !== false", { label: `detail ${target}` })
  await new Promise((resolve) => setTimeout(resolve, 180))
}

test('P0 detail views: milestone, stage and task-graph states are derived from real tasks instead of stale org status', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-derived-status', async ({ cli }) => {
    const makeGroup = (name, stageName) => {
      const milestone = cli(['milestone', 'create', '--name', name, '--stages', stageName], `milestone ${name}`).milestone
      const stage = cli(['milestone', 'list'], 'list stages').stages.find((item) => item.milestoneCode === milestone.code && item.name === stageName)
      return { milestone, stage }
    }
    const doneGroup = makeGroup('已经全部交付的里程碑', '全部完成阶段')
    const blockedGroup = makeGroup('被卡住的里程碑', '阻塞阶段')
    const doingGroup = makeGroup('仍在推进的里程碑', '进行阶段')
    const openGroup = makeGroup('尚未启动的里程碑', '待开始阶段')
    const task = (group, title) => cli(['create', '--title', title, '--stage', group.stage.code], `task ${title}`).task.id
    const ids = {
      done: task(doneGroup, '已完成交付任务'),
      blocked: task(blockedGroup, '正在等待外部条件的任务'),
      doing: task(doingGroup, '正在推进的任务'),
      open: task(openGroup, '尚待开始的任务'),
    }
    cli(['start', ids.done], 'start done')
    cli(['done', ids.done, '--version', 'v-done', '--evidence', '交付与验收完成。'], 'done')
    cli(['start', ids.blocked], 'start blocked')
    cli(['block', ids.blocked, '--reason', '等待外部环境确认'], 'block')
    cli(['start', ids.doing], 'start doing')
    // Give the finished task one real downstream relation so its
    // 「归属与依赖」fold still carries a real cross-task row.
    const downstream = cli(['create', '--title', '等待交付结果的下游任务'], 'downstream task').task.id
    cli(['task', 'dep', 'add', downstream, '--blocked-by', ids.done], 'downstream dependency')
    return { ...ids, groups: { done: doneGroup, blocked: blockedGroup, doing: doingGroup, open: openGroup } }
  }, async ({ origin, projectId, page, groups, done }) => {
    const structure = await (await fetch(`${origin}/api/structure?id=${encodeURIComponent(projectId)}&target=${groups.done.milestone.code}`)).json()
    const doneM = structure.milestones.find((item) => item.code === groups.done.milestone.code)
    assert.equal(doneM.status, 'active', 'org workflow status remains raw/secondary')
    assert.equal(doneM.displayStatus, 'done')
    assert.equal(doneM.displayStatusLabel, '已完成')
    assert.equal(doneM.orgStatusLabel, '进行中')
    const doneStage = doneM.stages.find((item) => item.code === groups.done.stage.code)
    assert.equal(doneStage.displayStatus, 'done')
    assert.equal(doneStage.displayStatusLabel, '已完成')

    await openDetail(page, origin, projectId, groups.done.milestone.code)
    const donePage = await page.evaluate(`({
      badge: document.querySelector('.scope-head .status-badge')?.textContent,
      tone: document.querySelector('.scope-head .status-badge')?.className,
      orgChip: document.querySelector('.scope-head .scope-org-chip')?.textContent || '',
      stageBadge: document.querySelector('.scope-stage-card .status-badge')?.textContent,
      doneNote: document.querySelector('.scope-done-note')?.textContent || '',
      // P1：结构页 hero 数字区改为基线 hero-fig（bignum＋of）。
      progress: document.querySelector('.scope-head .hero-fig')?.innerText.replace(/\\s+/g, ' '),
      stageCounts: document.querySelector('.scope-stage-card .scope-card__counts')?.textContent || '',
      taskCounts: [...document.querySelectorAll('.scope-page--milestone .scope-section__head .count-pill')].pop()?.textContent || '',
      body: document.body.innerText,
    })`)
    assert.equal(donePage.badge, '已完成')
    assert.match(donePage.tone, /status-done/)
    assert.match(donePage.orgChip, /组织记录：进行中/)
    assert.equal(donePage.stageBadge, '已完成')
    assert.match(donePage.doneNote, /全部完成.*收口或归档/)
    assert.match(donePage.progress, /100% 1\/1/)
    assert.equal(donePage.stageCounts, '共 1 项 · 全部完成')
    assert.equal(donePage.taskCounts, '共 1 项 · 全部完成')
    assert.equal(donePage.body.includes('项活跃'), false, 'completed tasks are never labelled as active')

    await openDetail(page, origin, projectId, groups.blocked.milestone.code)
    assert.equal(await page.evaluate("document.querySelector('.scope-head .status-badge')?.textContent"), '阻塞')
    assert.equal(await page.evaluate("document.querySelector('.scope-stage-card .status-badge')?.textContent"), '阻塞')
    await openDetail(page, origin, projectId, groups.doing.milestone.code)
    assert.equal(await page.evaluate("document.querySelector('.scope-head .status-badge')?.textContent"), '进行中')
    assert.equal(await page.evaluate("document.querySelector('.scope-head .scope-org-chip') ? 'has-org-chip' : 'clean'"), 'clean', 'matching org record adds no redundant chip')
    await openDetail(page, origin, projectId, groups.open.milestone.code)
    assert.equal(await page.evaluate("document.querySelector('.scope-head .status-badge')?.textContent"), '待开始')
    assert.equal(await page.evaluate("document.querySelector('.scope-stage-card .status-badge')?.textContent"), '待开始')
    await openDetail(page, origin, projectId, groups.done.stage.code)
    assert.equal(await page.evaluate("document.querySelector('.scope-head .status-badge')?.textContent"), '已完成')
    assert.match(await page.evaluate("document.querySelector('.scope-done-note')?.textContent || ''"), /全部完成.*归档/)

    await page.setViewport(880, 900)
    await openDetail(page, origin, projectId, 'overview')
    const overviewStats = await page.evaluate("document.querySelector('.scope-stats')?.innerText.replace(/\\s+/g, ' ') || ''")
    assert.match(overviewStats, /未归档任务/)
    assert.equal(overviewStats.includes('活跃任务'), false, 'overview stat uses factual unarchived wording')
    // P2：SVG 图谱已删除（D4/T9）；真实下游关系挣得「归属与依赖」折叠，
    // 折叠体是 dependencyLine 式行列表，默认收起、无 SVG 残留。
    await openDetail(page, origin, projectId, done)
    const relationsFold = await page.evaluate(`({
      hidden: document.getElementById('relations-section').hidden,
      open: document.getElementById('relations-section').open,
      summary: document.getElementById('relations-count').textContent,
      // 折叠未展开时 innerText 不可靠（跳过渲染子树），行内容用 textContent 读取。
      rows: [...document.querySelectorAll('#relations-rows .relation-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
      svg: document.querySelectorAll('#relations-section svg').length,
      legacy: document.querySelectorAll('.relation-graph').length,
    })`)
    assert.equal(relationsFold.hidden, false, 'a real downstream relation keeps the affiliation & dependencies fold available')
    assert.equal(relationsFold.open, false, 'the fold starts folded')
    assert.equal(relationsFold.summary, '1 项关联')
    assert.equal(relationsFold.svg, 0, 'no SVG graph is drawn')
    assert.equal(relationsFold.legacy, 0, 'the old .relation-graph container is gone')
    assert.ok(relationsFold.rows.some((row) => row.includes('下游') && row.includes('等待交付结果的下游任务')), `the downstream row names the blocked-by task: ${JSON.stringify(relationsFold.rows)}`)
    assert.ok(relationsFold.rows.some((row) => row.includes('归属') && row.includes('已经全部交付的里程碑')), `the affiliation row links the milestone: ${JSON.stringify(relationsFold.rows)}`)
    await page.click('#relations-section > summary')
    await page.waitFor("document.getElementById('relations-section').open === true", { label: 'relations fold expands' })
    const expandedRows = await page.evaluate(`[...document.querySelectorAll('#relations-rows .relation-row')].filter((row) => row.offsetParent !== null).map((row) => row.textContent.replace(/\\s+/g, ' ').trim())`)
    assert.ok(expandedRows.length >= 2, `expanding shows the affiliation and downstream rows: ${JSON.stringify(expandedRows)}`)
  })
})

test('P0 terminal task: a recorded cancellation/defer decision leads the conclusion and old open loops stop asking for a decision', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-terminal-decision', async ({ cli }) => {
    const id = cli(['create', '--title', '可选方向：人工写路径', '--priority', 'P4', '--notes', '评估可选方向，默认保持只读。'], 'create task').task.id
    cli(['note', 'loop', id, '待老板拍板：是否纳入排期。'], 'old open loop')
    cli(['note', 'decision', id, '用户拍板：保持纯只读，暂缓该方向，不新增写接口。'], 'final decision')
    cli(['admin', 'delete', id], 'cancel task')
    return { id }
  }, async ({ origin, projectId, page, id }) => {
    const api = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${id}`)).json()
    assert.equal(api.task.status, 'cancelled')
    assert.deepEqual(api.task.pending, [], 'terminal task has no active pending decisions')
    assert.equal(api.task.resolvedPending.length, 1, 'old open loops remain available as process history')
    assert.match(api.task.finalDecision.text, /保持纯只读，暂缓该方向/)
    assert.equal(api.task.brief.basis, 'decision')
    assert.match(api.task.conclusion, /最终决定：用户拍板：保持纯只读/)

    await page.setViewport(880, 1000)
    await openDetail(page, origin, projectId, id)
    const view = await page.evaluate(`({
      heading: document.getElementById('conclusion-heading')?.textContent,
      conclusion: document.getElementById('conclusion')?.textContent,
      basis: document.getElementById('detail')?.dataset.conclusionBasis,
      attentionHidden: document.getElementById('attention-section')?.hidden,
      attentionText: document.getElementById('attention-section')?.innerText || '',
      // P1：关键决策为 L4 折叠（默认关），全文用 textContent 读取。
      decisions: document.getElementById('decision-key-list')?.textContent || '',
      hasDuplicateDelivery: Boolean(document.getElementById('decision-delivery')),
      bodyText: document.body.innerText,
    })`)
    assert.equal(view.heading, '为什么取消或暂缓？')
    assert.match(view.conclusion, /最终决定：用户拍板：保持纯只读，暂缓该方向/)
    assert.equal(view.basis, 'decision')
    assert.equal(view.attentionHidden, true, 'old pending loops are no longer shown as active needs-attention items')
    assert.equal(view.attentionText.includes('待老板拍板'), false)
    assert.match(view.decisions, /保持纯只读，暂缓该方向/)
    assert.equal(view.hasDuplicateDelivery, false, 'deliverables are no longer nested under key decisions')
    assert.equal(view.bodyText.includes('完成后会记录'), false, 'cancelled tasks never promise future deliverables')
    assert.equal(view.bodyText.includes('尚未交付'), false, 'removed duplicate deliverable block leaves no misleading future tense')
  })
})

test('P1 task dedup: conclusion no longer repeats the H1 title, empty decisions disappear and decisions are not repeated in the aside', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-dedup', async ({ cli }) => {
    const id = cli(['create', '--title', '任务详情去重验收任务', '--priority', 'P1'], 'create task').task.id
    cli(['start', id], 'start')
    cli(['done', id, '--version', 'v-dedup', '--evidence', '结果：用户能先看到交付结论。验证：去除标题重复与重复交付物。'], 'done')
    const withDecision = cli(['create', '--title', '关键决策只出现一次', '--priority', 'P2'], 'create decision task').task.id
    cli(['note', 'decision', withDecision, '采用先结论后证据的阅读顺序，避免重复。'], 'decision')
    return { id, withDecision }
  }, async ({ origin, projectId, page, id, withDecision }) => {
    const api = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${id}`)).json()
    assert.equal(api.task.brief.lead, '已完成交付。', 'display lead is a short outcome, not the title sentence')
    assert.match(api.task.conclusion, /^已完成「任务详情去重验收任务」。/, 'full conclusion remains available for API/export compatibility')

    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, id)
    let view = await page.evaluate(`({
      title: document.getElementById('task-title')?.textContent,
      heading: document.getElementById('conclusion-heading')?.textContent,
      lead: document.getElementById('conclusion')?.textContent,
      points: [...document.querySelectorAll('#delivery-points li')].map((n) => n.textContent),
      decisionHidden: document.getElementById('decision-section')?.hidden,
      hasDecisionDelivery: Boolean(document.getElementById('decision-delivery')),
      // P1：侧栏「任务概览」已删除，事实行并入 hero meta 强调行；重复度用 textContent 判定。
      text: document.getElementById('detail')?.textContent || '',
      facts: document.querySelector('.hero-facts')?.innerText || '',
      chipRow: document.querySelector('.hero-meta')?.innerText || '',
      singleColumn: !document.querySelector('.side-column') && !document.querySelector('.layout-grid'),
      summaryLabels: [...document.querySelectorAll('.fold-stack details > summary')].map((n) => n.innerText.replace(/\\s+/g, ' ').trim()),
      bodyText: document.getElementById('detail')?.innerText || '',
      versionInLeadStrip: document.getElementById('done-version')?.textContent,
    })`)
    assert.equal(view.title, '任务详情去重验收任务')
    assert.equal(view.heading, '这项任务交付了什么？')
    assert.equal(view.lead, '已完成交付。')
    assert.equal(view.lead.includes(view.title), false, 'conclusion lead does not repeat the H1')
    assert.ok(view.points.length >= 1, 'scannable outcome points remain')
    assert.equal(view.decisionHidden, true, 'empty key-decisions fold is hidden')
    assert.equal(view.hasDecisionDelivery, false)
    assert.equal(view.text.includes('暂无决策记录'), false)
    assert.equal(view.text.includes('ptask note decision'), false, 'write-side CLI guidance is not shown to read-only users')
    assert.equal(view.facts.includes('优先级'), false, 'priority lives only in the hero chip row')
    assert.ok(view.facts.includes('负责人') && view.facts.includes('最后写回'), 'hero facts row carries owner and last write-back')
    assert.ok(view.chipRow.includes('已完成'), 'status stays in the hero chip row')
    assert.ok(view.singleColumn, 'the side column is gone: single-column layout')
    assert.equal(view.versionInLeadStrip, 'v-dedup')
    assert.equal(view.bodyText.split('v-dedup').length - 1, 1, 'delivered version is emphasized only once in completion strip')
    assert.equal(view.summaryLabels.some((label) => label.includes('历史决策')), false, 'the fold stack has no duplicate decisions panel')
    assert.ok(view.summaryLabels.some((label) => label.startsWith('补充备注')), 'notes fold stays available')

    await openDetail(page, origin, projectId, withDecision)
    view = await page.evaluate(`({
      decisionHidden: document.getElementById('decision-section')?.hidden,
      decisions: [...document.querySelectorAll('#decision-key-list .decision-key-text')].map((n) => n.textContent),
      pageText: document.getElementById('detail')?.textContent || '',
    })`)
    assert.equal(view.decisionHidden, false)
    assert.deepEqual(view.decisions, ['采用先结论后证据的阅读顺序，避免重复。'])
    assert.equal(view.pageText.split('采用先结论后证据的阅读顺序，避免重复。').length - 1, 1, 'the decision appears exactly once on the page')
  })
})

test('P1 evidence accounting: the conclusion remainder note and the remaining acceptance list use one partition', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-evidence-counts', async ({ cli }) => {
    const id = cli(['create', '--title', '验收数量口径核对任务', '--priority', 'P1'], 'create').task.id
    cli(['start', id], 'start')
    cli(['done', id, '--version', 'v-counts', '--evidence', '提交 abc1234。实现一交付结果：用户可以快速判断。验证一：真实浏览器检查通过。验证二：窄屏与宽屏无溢出。验证三：全量回归通过。文档：说明已同步。'], 'done')
    return { id }
  }, async ({ origin, projectId, page, id }) => {
    const api = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${id}`)).json()
    assert.equal(api.task.evidencePoints.length, 6, 'raw evidence has one metadata point plus five result points')
    assert.equal(api.task.brief.points.length, 5, 'the conclusion filters commit metadata and keeps five result points')
    // P2：验收并入结论卡脚（§3.7）——「剩余验收记录 N [展开]」＋L3 原地列表；
    // evidenceSplit 口径不变：卡内要点与剩余项出自同一分区。
    await openDetail(page, origin, projectId, id)
    const view = await page.evaluate(`({
      shown: [...document.querySelectorAll('#delivery-points li')].map((n) => n.textContent),
      footHidden: document.getElementById('acceptance-foot')?.hidden,
      footCount: document.getElementById('acceptance-count')?.textContent || '',
      toggleText: document.getElementById('acceptance-toggle')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      toggleExpanded: document.getElementById('acceptance-toggle')?.getAttribute('aria-expanded'),
      listHidden: document.getElementById('evidence-list')?.hidden,
      dataShown: document.getElementById('detail')?.dataset.deliveryShown,
      dataTotal: document.getElementById('detail')?.dataset.deliveryTotal,
      remaining: [...document.querySelectorAll('#evidence-list li')].map((n) => n.textContent),
      evidenceCardExists: Boolean(document.getElementById('evidence-section')),
      noteGone: Boolean(document.getElementById('delivery-more-note')),
    })`)
    assert.equal(view.shown.length, 4)
    assert.equal(view.footHidden, false)
    assert.equal(view.footCount, '2 项')
    assert.match(view.toggleText, /剩余验收记录/)
    assert.match(view.toggleText, /展开/)
    assert.equal(view.toggleExpanded, 'false', 'the remaining acceptance list starts folded')
    assert.equal(view.listHidden, true, 'the remaining list is hidden until expanded')
    assert.equal(view.dataShown, '4')
    assert.equal(view.dataTotal, '6', 'total unique points include metadata plus results')
    assert.equal(Number(view.dataShown) + Number(view.footCount.match(/\d+/)[0]), Number(view.dataTotal), 'shown + stated remainder equals total')
    assert.deepEqual(view.remaining, ['提交 abc1234', '文档：说明已同步'], 'remaining list is exactly the complement of the four points shown above')
    assert.equal(view.evidenceCardExists, false, 'the standalone acceptance card is gone')
    assert.equal(view.noteGone, false, 'the old remainder note is replaced by the fold toggle')
    await page.click('#acceptance-toggle')
    await page.waitFor("document.getElementById('evidence-list')?.hidden === false", { label: 'acceptance foot expands in place' })
    const expanded = await page.evaluate(`({
      listHidden: document.getElementById('evidence-list')?.hidden,
      toggleExpanded: document.getElementById('acceptance-toggle')?.getAttribute('aria-expanded'),
      action: document.getElementById('acceptance-action')?.textContent,
      visible: [...document.querySelectorAll('#evidence-list li')].filter((n) => n.offsetParent !== null).length,
    })`)
    assert.equal(expanded.listHidden, false)
    assert.equal(expanded.toggleExpanded, 'true')
    assert.equal(expanded.action, '收起')
    assert.equal(expanded.visible, 2, 'both remaining points render in place after one expand')
  })
})

test('P1 state-led first screen: active states put action before reference, finished work folds old progress into timestamped background', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-state-order', async ({ cli }) => {
    const done = cli(['create', '--title', '已完成任务首屏', '--priority', 'P1', '--notes', '完成标准：交付结果与验收记录一致。'], 'create done').task.id
    cli(['start', done], 'start done')
    cli(['note', 'progress', done, '实现阶段记录：先完成核心输出，旧进展不应占据首屏。'], 'done progress')
    cli(['note', 'decision', done, '最终方案：采用统一证据分区口径。'], 'done decision')
    cli(['done', done, '--version', 'v-order', '--evidence', '验证一：结果点可以直接阅读。验证二：验收剩余项与结论一致。验证三：窄屏没有横向溢出。验证四：宽屏布局仍然稳定。验证五：键盘可以展开背景。验证六：全量回归通过。'], 'done done')

    const cancelled = cli(['create', '--title', '已取消任务首屏', '--priority', 'P3', '--notes', '原定方向说明：探索可选写入能力。'], 'create cancelled').task.id
    cli(['start', cancelled], 'start cancelled')
    cli(['note', 'progress', cancelled, '早期探索记录：先做了只读原型，写入方向后来被暂缓。'], 'cancelled progress')
    cli(['note', 'decision', cancelled, '用户拍板：保持纯只读，暂缓写入方向。'], 'cancelled decision')
    cli(['admin', 'delete', cancelled], 'cancel cancelled')

    const blocked = cli(['create', '--title', '阻塞任务首屏', '--priority', 'P1', '--notes', '原定说明：接入供应商接口并完成联调。'], 'create blocked').task.id
    cli(['start', blocked], 'start blocked')
    cli(['note', 'progress', blocked, '接口对接已记录：本地适配完成，外部沙箱仍待开放。'], 'blocked progress')
    cli(['note', 'decision', blocked, '技术取舍：沿用当前适配层，不更换供应商。'], 'blocked decision')
    cli(['block', blocked, '--reason', '等待供应商开放沙箱环境'], 'block blocked')
    cli(['note', 'loop', blocked, '待确认：沙箱账号由谁申请。'], 'blocked pending')

    const doing = cli(['create', '--title', '进行中任务首屏', '--priority', 'P1', '--notes', '原始说明：保留完整上下文，但不要让它抢在下一步之前。'], 'create doing').task.id
    cli(['start', doing], 'start doing')
    cli(['note', 'progress', doing, '当前进展：界面结构已完成，正在核对状态切换。'], 'doing progress')
    cli(['note', 'decision', doing, '实现取舍：先按状态重排，再逐个收敛模块。'], 'doing decision')
    cli(['note', 'loop', doing, '待确认：终态是否默认折叠过程背景。'], 'doing pending')

    const pendingOpen = cli(['create', '--title', '待开始任务首屏', '--priority', 'P2', '--notes', '原定说明：先确认访问权限，再开始实现。'], 'create open').task.id
    cli(['note', 'loop', pendingOpen, '开工前置：等待确认只读访问权限。'], 'open pending')
    return { done, cancelled, blocked, doing, pendingOpen }
  }, async ({ origin, projectId, page, done, cancelled, blocked, doing, pendingOpen }) => {
    const inspect = `(() => {
      const detail = document.getElementById('detail');
      // P1：单列布局——主列不再嵌在 .layout-grid 双列里；折叠堆在主列底部。
      const main = document.querySelector('.main-column');
      const history = document.getElementById('context-history');
      const stack = document.getElementById('fold-stack');
      const visible = [...main.children].filter((el) => !el.hidden && el.offsetParent !== null).map((el) => el.id);
      return {
        state: detail?.dataset.taskState,
        heading: document.getElementById('conclusion-heading')?.textContent,
        visible,
        historyHidden: history?.hidden,
        historyOpen: history?.open,
        hint: document.getElementById('context-history-hint')?.textContent || '',
        hintTitle: document.getElementById('context-history-hint')?.title || '',
        // P2：SVG 图谱已删除；「归属与依赖」折叠取代（org-only 不挣得折叠）。
        relationsHidden: document.getElementById('relations-section')?.hidden,
        historyHasProgress: Boolean(history?.contains(document.getElementById('progress-section'))),
        historyHasGoal: Boolean(history?.contains(document.getElementById('goal-section'))),
        historyHasNotes: Boolean(history?.contains(document.getElementById('notes-section'))),
        progressHidden: document.getElementById('progress-section')?.hidden,
        mainTop: Math.round(main.getBoundingClientRect().top),
        stackTop: stack ? Math.round(stack.getBoundingClientRect().top) : null,
        sideColumnGone: !document.querySelector('.side-column') && !document.querySelector('.layout-grid'),
        text: detail?.innerText || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`

    // Finished: outcome receipts and final decisions precede a closed history fold.
    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, done)
    let view = await page.evaluate(inspect)
    assert.equal(view.state, 'done')
    // P2：验收卡并入结论卡脚后，终态任务主列只剩折叠堆。
    assert.deepEqual(view.visible, ['fold-stack'])
    assert.equal(view.relationsHidden, true, 'an org-only task earns no relations fold')
    assert.equal(view.historyHidden, false, 'old progress is available as background, not removed')
    assert.equal(view.historyOpen, false, 'history starts closed so it never competes with the outcome')
    assert.match(view.hint, /^历史记录 · 最后更新于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    assert.ok(view.hintTitle, 'hint keeps the machine-readable timestamp for verification')
    assert.equal(view.historyHasProgress, true)
    assert.equal(view.historyHasGoal, true, 'goal context moves with the background group')
    assert.equal(view.historyHasNotes, true)
    // P2：剩余验收项住在结论卡脚（L3 原地展开）；展开后全文可读。
    await page.click('#acceptance-toggle')
    await page.waitFor("document.getElementById('evidence-list')?.hidden === false", { label: 'done acceptance foot expands' })
    view = await page.evaluate(inspect)
    assert.match(view.text, /验证五：键盘可以展开背景/)
    assert.equal(view.text.includes('实现阶段记录：先完成核心输出'), false, 'stale progress is not part of the visible first screen')

    await page.click('#context-history > summary')
    await page.waitFor("document.getElementById('context-history')?.open === true", { label: 'history expands' })
    view = await page.evaluate(inspect)
    assert.match(view.text, /实现阶段记录：先完成核心输出，旧进展不应占据首屏/)
    assert.match(view.text, /过程背景/)
    assert.match(view.text, /最近进展/)

    // Cancelled: the final decision leads, and what was tried before is history.
    await openDetail(page, origin, projectId, cancelled)
    view = await page.evaluate(inspect)
    assert.equal(view.state, 'cancelled')
    assert.equal(view.heading, '为什么取消或暂缓？')
    assert.deepEqual(view.visible, ['fold-stack'])
    assert.equal(view.relationsHidden, true)
    assert.equal(view.historyHidden, false)
    assert.equal(view.historyOpen, false, 'a fresh terminal view never opens old progress by default')
    assert.equal(view.historyHasProgress, true)
    assert.match(view.text, /最终决定：用户拍板：保持纯只读，暂缓写入方向/)
    assert.equal(view.text.includes('早期探索记录：先做了只读原型'), false, 'stale progress no longer competes with the final decision')
    await page.click('#context-history > summary')
    await page.waitFor("document.getElementById('context-history')?.open === true", { label: 'cancelled history expands' })
    view = await page.evaluate(inspect)
    assert.match(view.text, /早期探索记录：先做了只读原型，写入方向后来被暂缓/)
    assert.match(view.text, /用户拍板：保持纯只读，暂缓写入方向/, 'the final decision remains visible while history is open')

    // Blocked: blocker and pending decision come directly after the conclusion,
    // then live progress, then the chosen approach and original brief.
    await openDetail(page, origin, projectId, blocked)
    view = await page.evaluate(inspect)
    assert.equal(view.state, 'blocked')
    assert.deepEqual(view.visible, ['attention-section', 'progress-section', 'notes-section', 'fold-stack'])
    assert.equal(view.relationsHidden, true)
    assert.equal(view.historyHidden, true, 'live blocked work never folds its current context away')
    assert.equal(view.historyHasProgress, false, 'progress is restored out of the history fold when work is not terminal')
    assert.ok(view.visible.indexOf('attention-section') < view.visible.indexOf('progress-section'))
    assert.match(view.text, /等待供应商开放沙箱环境/)
    assert.match(view.text, /待确认：沙箱账号由谁申请/)
    assert.match(view.text, /接口对接已记录：本地适配完成/)
    assert.match(view.text, /原定说明：接入供应商接口并完成联调/)

    // Narrow screens follow the same order: work modules before the bottom fold stack.
    await page.setViewport(880, 1000)
    const narrow = await page.evaluate(inspect)
    assert.ok(narrow.sideColumnGone, 'narrow screens stay single-column: the side column is gone')
    assert.ok(narrow.mainTop < narrow.stackTop, 'work modules render above the bottom fold stack')
    assert.ok(narrow.overflow <= 0, `no horizontal overflow at 880px: ${narrow.overflow}`)

    // Doing: a pending decision and current progress lead; raw notes follow, and
    // the progress card stays folded into the conclusion instead of duplicating it.
    await openDetail(page, origin, projectId, doing)
    view = await page.evaluate(inspect)
    assert.equal(view.state, 'doing')
    assert.deepEqual(view.visible, ['attention-section', 'notes-section', 'fold-stack'])
    assert.equal(view.relationsHidden, true)
    assert.equal(view.progressHidden, true, 'the conclusion already carries live progress; no duplicate progress card')
    assert.equal(view.historyHidden, true)
    assert.match(view.text, /当前进展：界面结构已完成，正在核对状态切换/)
    assert.match(view.text, /待确认：终态是否默认折叠过程背景/)
    assert.match(view.text, /原始说明：保留完整上下文/)
    assert.ok(view.overflow <= 0, 'doing layout fits 880px')

    // Open/not started: preconditions surface first and no history or fake progress appears.
    await openDetail(page, origin, projectId, pendingOpen)
    view = await page.evaluate(inspect)
    assert.equal(view.state, 'open')
    assert.equal(view.heading, '接下来要做什么？')
    assert.equal(view.visible[0], 'attention-section')
    assert.equal(view.historyHidden, true)
    assert.equal(view.progressHidden, true)
    assert.equal(view.text.includes('暂无进展'), false)
    assert.match(view.text, /开工前置：等待确认只读访问权限/)
    assert.ok(view.overflow <= 0, 'open layout fits 880px')
  })
})

test('P1 action relations: dependencies become direct task jumps ranked by urgency, while the full graph is secondary and absent when empty', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-action-relations', async ({ cli }) => {
    const up = cli(['create', '--title', '上游数据库迁移', '--priority', 'P2', '--notes', '完成迁移脚本与回滚验证。'], 'create upstream').task.id
    // Deliberately create the lower-priority downstream first so UI ordering,
    // not insertion order, decides what the reader sees first.
    const low = cli(['create', '--title', '下游报表接入', '--priority', 'P1'], 'create lower-priority downstream').task.id
    const high = cli(['create', '--title', '下游支付接口联调', '--priority', 'P0'], 'create urgent downstream').task.id
    cli(['start', up], 'start upstream')
    cli(['note', 'progress', up, '迁移脚本主体已完成，正在验证回滚步骤。'], 'upstream progress')
    cli(['start', high], 'start urgent downstream')
    cli(['note', 'progress', high, '支付接口骨架已就绪，等待上游数据库迁移完成。'], 'urgent downstream progress')
    cli(['task', 'dep', 'add', low, '--blocked-by', up], 'low depends on upstream')
    cli(['task', 'dep', 'add', high, '--blocked-by', up], 'high depends on upstream')
    return { up, low, high }
  }, async ({ origin, projectId, page, up, low, high }) => {
    const upstreamApi = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${up}`)).json()
    assert.equal(upstreamApi.task.status, 'doing')
    assert.deepEqual(upstreamApi.task.relations.blocking.map((item) => item.id), [low, high], 'projection keeps stored order; presentation ranks urgency')
    const blockedApi = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${high}`)).json()
    assert.equal(blockedApi.task.status, 'blocked')
    assert.equal(blockedApi.task.blockers[0].kind, 'dependency')
    assert.equal(blockedApi.task.blockers[0].ref, up)

    // P2：SVG 图谱删除后，「归属与依赖」折叠体＝行列表；真实上下游关系
    // 仍挣得折叠（默认收起），行内链接保持任务跳转能力。
    const inspect = `(() => {
      const detail = document.getElementById('detail');
      const relations = document.getElementById('relations-section');
      const links = [...document.querySelectorAll('#attention-list a.attention-link')];
      return {
        title: document.getElementById('task-title')?.textContent,
        state: detail?.dataset.taskState,
        attentionHidden: document.getElementById('attention-section')?.hidden,
        kinds: [...document.querySelectorAll('#attention-list .attention-kind')].map((n) => n.textContent),
        texts: [...document.querySelectorAll('#attention-list .attention-text')].map((n) => n.textContent),
        targets: links.map((a) => a.dataset.relationTarget),
        links: links.map((a) => ({ href: a.getAttribute('href'), text: a.innerText.replace(/\\s+/g, ' ').trim(), width: Math.round(a.getBoundingClientRect().width), right: Math.round(a.getBoundingClientRect().right) })),
        relationsHidden: relations?.hidden,
        relationsOpen: relations?.open,
        relationsSummary: document.getElementById('relations-count')?.textContent,
        relationRows: [...document.querySelectorAll('#relations-rows .relation-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
        relationLinks: [...document.querySelectorAll('#relations-rows a.relation-row__link')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent })),
        svgCount: document.querySelectorAll('#relations-section svg').length,
        text: detail?.innerText || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        viewport: window.innerWidth,
      };
    })()`

    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, up)
    let view = await page.evaluate(inspect)
    assert.equal(view.title, '上游数据库迁移')
    assert.equal(view.state, 'doing')
    assert.equal(view.attentionHidden, false, 'a task holding downstream work shows action links even without a blocker of its own')
    assert.deepEqual(view.targets, [high, low], 'P0 downstream comes before P1, regardless of creation order')
    assert.deepEqual(view.kinds, ['下游受阻', '下游受阻'])
    assert.ok(view.links[0].text.includes('下游支付接口联调') && view.links[0].text.includes(high) && view.links[0].text.includes('查看'))
    assert.ok(view.links[1].text.includes('下游报表接入') && view.links[1].text.includes(low))
    assert.equal(view.links[0].href, `#${high}`)
    assert.match(view.text, /迁移脚本主体已完成，正在验证回滚步骤。/)
    assert.match(view.text, /当前状态：阻塞/)

    assert.equal(view.relationsHidden, false, 'real cross-task relations keep the affiliation & dependencies fold available')
    assert.equal(view.relationsOpen, false, 'the fold starts folded and does not dominate the action layer')
    assert.equal(view.relationsSummary, '2 项关联')
    assert.equal(view.svgCount, 0, 'no SVG canvas is drawn')
    const downRow = view.relationRows.find((row) => row.includes('下游'))
    assert.ok(downRow && downRow.indexOf('下游支付接口联调') < downRow.indexOf('下游报表接入'), `downstream rows stay ranked by urgency: ${JSON.stringify(view.relationRows)}`)
    assert.ok(view.relationLinks.some((link) => link.href === `#${high}` && link.text.includes('下游支付接口联调')))

    await page.click('#relations-section > summary')
    await page.waitFor("document.getElementById('relations-section')?.open === true", { label: 'relations fold expands', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.equal(view.relationsOpen, true)
    assert.match(view.text, /下游支付接口联调/)
    assert.ok(view.overflow <= 0, 'the opened relation rows fit desktop width')

    // Jump directly from the attention list to the urgent blocked downstream task.
    await page.click(`#attention-list a.attention-link[data-relation-target="${high}"]`)
    await page.waitFor(`document.getElementById('task-title')?.textContent === '下游支付接口联调' && document.getElementById('detail')?.dataset.taskState === 'blocked'`, { label: 'action link opens downstream task', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.equal(view.state, 'blocked')
    assert.deepEqual(view.kinds, ['阻塞'])
    assert.deepEqual(view.targets, [up])
    assert.match(view.texts[0], new RegExp(`等待依赖 ${up} 完成`))
    assert.equal(view.links[0].href, `#${up}`)
    assert.ok(view.links[0].text.includes('上游任务') && view.links[0].text.includes('上游数据库迁移'))
    assert.equal(view.relationsHidden, false, 'a real upstream relation keeps the fold available')
    assert.equal(view.relationsOpen, false, 'switching tasks returns the fold to its compact closed state')
    assert.equal(view.relationsSummary, '1 项关联')
    assert.ok(view.relationRows.some((row) => row.includes('上游依赖') && row.includes('上游数据库迁移')), `the upstream row links the blocking task: ${JSON.stringify(view.relationRows)}`)
    assert.match(view.text, /支付接口骨架已就绪，等待上游数据库迁移完成/)

    // Jump back via the upstream link. This is same-document navigation, so it
    // also verifies task sections move cleanly between state-led layouts.
    await page.click(`#attention-list a.attention-link[data-relation-target="${up}"]`)
    await page.waitFor(`document.getElementById('task-title')?.textContent === '上游数据库迁移' && document.getElementById('detail')?.dataset.taskState === 'doing'`, { label: 'upstream link returns to upstream task', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.targets, [high, low])
    assert.match(view.text, /迁移脚本主体已完成/)

    await page.setViewport(390, 900)
    await new Promise((resolve) => setTimeout(resolve, 180))
    view = await page.evaluate(inspect)
    assert.equal(view.targets.length, 2)
    assert.ok(view.overflow <= 0, `action links never cause horizontal overflow: ${view.overflow}`)
    assert.ok(view.links.every((link) => link.right <= view.viewport), `each action link stays within the viewport: ${JSON.stringify(view.links)}`)
  })
})

test('P1 scope headers: milestone and stage show one factual summary sentence, linkify URLs safely, and keep the full raw description folded', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const url = 'https://example.test/detail/spec?tab=read#acceptance'
  const firstSentence = `先交付可读的结果：完整规范见 ${url}。`
  const milestoneDescription = `${firstSentence}第二句补充范围与边界：只调整只读详情页，不改写台账数据。\n\n详细取舍与原始背景保留在这里，供需要核对的人展开查看。`
  const stageFirst = `先完成头部减负，避免长说明在首屏铺满整页，规范见 ${url}。`
  const stageDescription = `${stageFirst}\n\n验收步骤：第一步看摘要；第二步展开原文；第三步确认链接可以打开。原始标记 <b>不是可执行 HTML</b> 只作为文本保留。`
  const rawLong = '这是一段没有句号而且需要按长度压缩的原始说明'.repeat(8)

  await withDetailWorld('detail-scope-summary', async ({ cli }) => {
    const milestone = cli(['milestone', 'create', '--name', '头部摘要验收', '--description', milestoneDescription, '--stages', '摘要阶段'], 'long-description milestone').milestone
    const stage = cli(['milestone', 'list'], 'list stages').stages.find((item) => item.milestoneCode === milestone.code && item.name === '摘要阶段')
    cli(['stage', 'update', stage.code, '--description', stageDescription], 'long-description stage')
    const short = cli(['milestone', 'create', '--name', '短说明里程碑', '--description', '一句短说明。'], 'short-description milestone').milestone
    const long = cli(['milestone', 'create', '--name', '长段落里程碑', '--description', rawLong], 'truncated milestone').milestone
    return { milestone, stage, short, long, firstSentence, url, rawLong, stageFirst }
  }, async ({ origin, projectId, page, milestone, stage, short, long, firstSentence, url, rawLong, stageFirst }) => {
    const inspect = `(() => {
      const head = document.querySelector('.scope-head');
      const summary = head?.querySelector('.scope-desc--summary');
      const more = head?.querySelector('.scope-desc-more');
      const full = head?.querySelector('.scope-desc--full');
      const anchors = [...(head?.querySelectorAll('.scope-desc a') || [])];
      const links = anchors.map((a) => ({ text: a.textContent, href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel'), inSummary: Boolean(summary?.contains(a)), inFull: Boolean(full?.contains(a)) }));
      return {
        title: document.getElementById('scope-title')?.textContent,
        summary: summary?.textContent || '',
        summaryInner: summary?.innerText || '',
        moreExists: Boolean(more),
        moreOpen: Boolean(more?.open),
        moreLabel: more?.querySelector('summary')?.textContent || '',
        fullRaw: full?.textContent || '',
        links,
        injectedMarkup: head?.querySelectorAll('.scope-desc b').length || 0,
        visible: document.getElementById('scope-view')?.innerText || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`

    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, milestone.code)
    let view = await page.evaluate(inspect)
    assert.equal(view.title, '头部摘要验收')
    assert.equal(view.summary, firstSentence, 'the header shows only the first factual sentence')
    assert.equal(view.summary.includes('第二句补充范围'), false)
    assert.equal(view.moreExists, true, 'long descriptions get an explicit way to read the original')
    assert.equal(view.moreOpen, false, 'raw background starts folded')
    assert.equal(view.moreLabel, '查看完整说明')
    assert.equal(view.fullRaw, `${firstSentence}第二句补充范围与边界：只调整只读详情页，不改写台账数据。\n\n详细取舍与原始背景保留在这里，供需要核对的人展开查看。`, 'the fold preserves the entire original text and paragraph breaks')
    assert.equal(view.visible.includes('第二句补充范围'), false, 'folded raw background is not part of the visible first screen')
    assert.equal(view.visible.includes('保留在这里，供需要核对的人'), false)
    assert.equal(view.links.length, 2, 'the URL is a real link once in the summary and once in the raw full description')
    assert.ok(view.links.every((link) => link.text === url && link.href === url && link.target === '_blank' && link.rel.includes('noopener')), `safe clickable URL: ${JSON.stringify(view.links)}`)
    assert.ok(view.links.some((link) => link.inSummary) && view.links.some((link) => link.inFull))
    assert.equal(view.injectedMarkup, 0)
    assert.ok(view.overflow <= 0)

    await page.click('.scope-head .scope-desc-more > summary')
    await page.waitFor("document.querySelector('.scope-head .scope-desc-more')?.open === true", { label: 'full milestone description expands' })
    view = await page.evaluate(inspect)
    assert.equal(view.moreOpen, true)
    assert.ok(view.visible.includes('第二句补充范围与边界：只调整只读详情页，不改写台账数据。'))
    assert.ok(view.visible.includes('详细取舍与原始背景保留在这里，供需要核对的人展开查看。'))
    assert.equal(view.summary, firstSentence, 'the concise summary remains above the expanded original')

    // Same digest and fold behavior for stage headers.
    await openDetail(page, origin, projectId, stage.code)
    view = await page.evaluate(inspect)
    assert.equal(view.title, '摘要阶段')
    assert.equal(view.summary, stageFirst)
    assert.equal(view.moreExists, true)
    assert.equal(view.moreOpen, false)
    assert.ok(view.fullRaw.includes('验收步骤：第一步看摘要；第二步展开原文；第三步确认链接可以打开。'))
    assert.ok(view.fullRaw.includes('原始标记 <b>不是可执行 HTML</b> 只作为文本保留。'), 'raw markup stays literal text')
    assert.equal(view.injectedMarkup, 0, 'description text is never interpreted as HTML')
    assert.equal(view.visible.includes('验收步骤：第一步看摘要'), false)
    assert.equal(view.links.length, 2, 'stage URL is clickable in both summary and full raw text')
    assert.ok(view.links.every((link) => link.href === url && link.target === '_blank'))
    await page.click('.scope-head .scope-desc-more > summary')
    await page.waitFor("document.querySelector('.scope-head .scope-desc-more')?.open === true", { label: 'full stage description expands' })
    view = await page.evaluate(inspect)
    assert.ok(view.visible.includes('验收步骤：第一步看摘要；第二步展开原文；第三步确认链接可以打开。'))
    assert.ok(view.visible.includes('<b>不是可执行 HTML</b>'))

    // A short description equal to its summary is not duplicated into a fold.
    await openDetail(page, origin, projectId, short.code)
    view = await page.evaluate(inspect)
    assert.equal(view.summary, '一句短说明。')
    assert.equal(view.moreExists, false, 'a fully shown short description creates no redundant fold')
    assert.deepEqual(view.links, [])

    // An unpunctuated long opening is cut at a visible character boundary;
    // the complete original remains available in the fold.
    await openDetail(page, origin, projectId, long.code)
    view = await page.evaluate(inspect)
    assert.equal(view.summary.length, 108)
    assert.match(view.summary, /…$/)
    assert.equal(view.fullRaw, rawLong)
    assert.equal(view.moreExists, true)
    assert.equal(view.moreOpen, false)

    // Long URLs and wrapped summaries fit a narrow phone viewport too.
    await openDetail(page, origin, projectId, milestone.code)
    await page.setViewport(390, 900)
    await new Promise((resolve) => setTimeout(resolve, 180))
    view = await page.evaluate(inspect)
    assert.equal(view.summary, firstSentence)
    assert.ok(view.overflow <= 0, `summary and URL fit narrow screens: ${view.overflow}`)
  })
})

test('P1 compact stage cards: active stages keep state, factual progress, one bar and one entrance; finished stages fold into linked summary rows', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const stageFirst = '先完成阶段摘要和单一入口，让读者不用在重复控件之间选择。'
  const stageFull = `${stageFirst}第二句是更详细的验收背景，不应直接铺在阶段卡上。`
  await withDetailWorld('detail-compact-stages', async ({ cli }) => {
    const milestone = cli(['milestone', 'create', '--name', '阶段紧凑验收', '--description', '检查阶段卡减负与完成阶段折叠。', '--stages', '已完成甲,已完成乙,进行中丙,阻塞丁,待开始戊'], 'stages milestone').milestone
    const allStages = cli(['milestone', 'list'], 'list stages').stages.filter((item) => item.milestoneCode === milestone.code)
    const byName = Object.fromEntries(allStages.map((item) => [item.name, item.code]))
    const codes = { doneA: byName['已完成甲'], doneB: byName['已完成乙'], doing: byName['进行中丙'], blocked: byName['阻塞丁'], open: byName['待开始戊'] }
    const task = (title, stageCode) => cli(['create', '--title', title, '--stage', stageCode], `create ${title}`).task.id
    const doneTaskA = task('甲阶段交付任务', codes.doneA)
    const doneTaskB = task('乙阶段交付任务', codes.doneB)
    const doingDone = task('丙阶段已完成的前置任务', codes.doing)
    const doingLive = task('丙阶段仍在推进的任务', codes.doing)
    const blockedTask = task('丁阶段等待外部条件的任务', codes.blocked)
    task('戊阶段尚未开始的任务', codes.open)
    cli(['start', doneTaskA], 'start done A')
    cli(['done', doneTaskA, '--version', 'v-a', '--evidence', '甲阶段验收通过。'], 'done A')
    cli(['start', doneTaskB], 'start done B')
    cli(['done', doneTaskB, '--version', 'v-b', '--evidence', '乙阶段验收通过。'], 'done B')
    cli(['start', doingDone], 'start doing done')
    cli(['done', doingDone, '--version', 'v-pre', '--evidence', '前置任务已完成。'], 'done pre')
    cli(['start', doingLive], 'start doing live')
    cli(['note', 'progress', doingLive, '正在完成本阶段剩余验收。'], 'doing progress')
    cli(['start', blockedTask], 'start blocked')
    cli(['block', blockedTask, '--reason', '等待外部确认阶段输入'], 'block')
    cli(['stage', 'update', codes.doing, '--description', stageFull], 'describe doing stage')
    cli(['stage', 'create', '--name', '未分类', '--milestone', milestone.code], 'empty auto-placeholder stage')
    return { milestone, codes, stageFirst }
  }, async ({ origin, projectId, page, milestone, codes, stageFirst }) => {
    const inspect = `(() => {
      const cards = [...document.querySelectorAll('.scope-stage-list:not(.scope-stage-list--done) .scope-stage-card')];
      const doneFold = document.querySelector('.scope-done-stages');
      const rows = [...document.querySelectorAll('.scope-stage-list--done .scope-stage-row')];
      const describe = (card) => ({
        stage: card.dataset.stage,
        tag: card.tagName,
        badge: card.querySelector('.status-badge')?.textContent || '',
        counts: card.querySelector('.scope-card__counts')?.textContent || '',
        percent: card.querySelector('.scope-stage-metrics__percent')?.textContent || card.querySelector('.scope-stage-row__percent')?.textContent || '',
        desc: card.querySelector('.scope-card__desc')?.textContent || '',
        links: [...(card.tagName === 'A' ? [card] : []), ...card.querySelectorAll('a')].map((a) => ({ href: a.getAttribute('href'), className: a.className, text: a.textContent })),
        bars: card.querySelectorAll('.scope-progress').length,
        barText: card.querySelector('.scope-progress')?.getAttribute('aria-valuetext') || '',
        oldBlocks: card.querySelectorAll('.scope-progress-block').length,
        legends: card.querySelectorAll('.scope-legend').length,
        ctas: card.querySelectorAll('.scope-card__cta').length,
        nestedLinks: card.querySelectorAll('a a').length,
        text: card.textContent.replace(/\\s+/g, ' ').trim(),
      });
      return {
        title: document.getElementById('scope-title')?.textContent,
        cards: cards.map(describe),
        doneExists: Boolean(doneFold),
        doneOpen: Boolean(doneFold?.open),
        doneSummary: doneFold?.querySelector('summary')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        rows: rows.map(describe),
        stageHeadingCount: document.querySelector('.scope-page--milestone .scope-stage-list:not(.scope-stage-list--done)')?.closest('.scope-section')?.querySelector('.scope-section__head .count-pill')?.textContent || '',
        visible: document.getElementById('scope-view')?.innerText || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`

    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, milestone.code)
    const rawStructure = await (await fetch(`${origin}/api/structure?id=${encodeURIComponent(projectId)}&target=${milestone.code}`)).json()
    const rawMilestone = rawStructure.milestones.find((item) => item.code === milestone.code)
    assert.equal(rawMilestone.stages.length, 6, 'fixture contains the real five stages plus one empty unclassified placeholder')
    assert.ok(rawMilestone.stages.some((stage) => stage.name === '未分类' && stage.progress.total === 0))
    let view = await page.evaluate(inspect)
    assert.equal(view.title, '阶段紧凑验收')
    assert.equal(view.stageHeadingCount, '5 个', 'the empty unclassified placeholder is omitted from the stage count')
    assert.deepEqual(view.cards.map((card) => card.stage), [codes.doing, codes.blocked, codes.open], 'active stages keep their order; finished stages move to the collapsed group')
    assert.deepEqual(view.cards.map((card) => card.badge), ['进行中', '阻塞', '待开始'])
    for (const card of view.cards) {
      assert.equal(card.bars, 1, `${card.stage} keeps exactly one progress bar`)
      assert.equal(card.oldBlocks, 0, 'old labelled progress block with five legend counts is gone from cards')
      assert.equal(card.legends, 0)
      assert.equal(card.ctas, 0, 'duplicate footer call-to-action is gone')
      assert.equal(card.links.length, 1, 'each active stage card has one primary entrance')
      assert.match(card.links[0].className, /scope-card__title/)
      assert.equal(card.links[0].href, `#${card.stage}`)
      assert.equal(card.nestedLinks, 0)
    }
    const doingCard = view.cards[0]
    assert.equal(doingCard.counts, '共 2 项 · 1 项已完成')
    assert.equal(doingCard.percent, '50%')
    assert.equal(doingCard.barText, '1 / 2 已完成')
    assert.equal(doingCard.desc, stageFirst, 'card description is reduced to the first factual sentence')
    assert.equal(doingCard.desc.includes('第二句是更详细的验收背景'), false)
    assert.equal(view.cards[1].counts, '共 1 项 · 0 项已完成')
    assert.equal(view.cards[1].percent, '0%')
    assert.equal(view.cards[1].barText, '0 / 1 已完成')
    assert.equal(view.cards[2].counts, '共 1 项 · 0 项已完成')
    assert.equal(view.cards[2].percent, '0%')
    assert.equal(view.cards[2].barText, '0 / 1 已完成')

    assert.equal(view.doneExists, true)
    assert.equal(view.doneOpen, false, 'finished stages start folded')
    assert.match(view.doneSummary, /^已完成阶段\s*2$/)
    assert.deepEqual(view.rows.map((row) => row.stage), [codes.doneA, codes.doneB], 'finished stages remain reachable in their original order')
    assert.equal(view.rows.every((row) => row.tag === 'A' && row.links.length === 1 && row.links[0].href === `#${row.stage}` && row.nestedLinks === 0), true, 'each finished row is itself one link, with no nested controls')
    assert.deepEqual(view.rows.map((row) => row.badge), ['已完成', '已完成'])
    assert.deepEqual(view.rows.map((row) => row.counts), ['共 1 项 · 全部完成', '共 1 项 · 全部完成'])
    assert.deepEqual(view.rows.map((row) => row.percent), ['100%', '100%'])
    assert.equal(view.rows.every((row) => row.oldBlocks === 0 && row.legends === 0), true)
    assert.match(view.rows[0].text, /已完成甲.*查看/)
    assert.match(view.rows[1].text, /已完成乙.*查看/)
    assert.equal(view.visible.includes('已完成甲'), false, 'closed summary does not show finished stage names')
    assert.equal(view.visible.includes('已完成乙'), false)
    assert.ok(view.visible.includes('已完成阶段'), 'the collapsed group is still discoverable')

    await page.click('.scope-done-stages > summary')
    await page.waitFor("document.querySelector('.scope-done-stages')?.open === true", { label: 'finished stages expand' })
    view = await page.evaluate(inspect)
    assert.equal(view.doneOpen, true)
    assert.ok(view.visible.includes('已完成甲') && view.visible.includes('已完成乙'), 'expanding reveals both compact finished rows')
    assert.ok(view.visible.includes('共 1 项 · 全部完成'))

    await page.click(`.scope-stage-list--done .scope-stage-row[data-stage="${codes.doneA}"]`)
    await page.waitFor(`document.getElementById('scope-title')?.textContent === '已完成甲' && document.querySelector('.scope-page')?.dataset.view === 'stage'`, { label: 'finished row opens stage detail', timeout: 9000 })
    const rich = await page.evaluate(`({
      badge: document.querySelector('.scope-hero-card')?.parentElement?.querySelector('.scope-head .status-badge')?.textContent || document.querySelector('.scope-head .status-badge')?.textContent,
      // P1：结构页 hero 统一为 bignum＋pbar＋counts（含阶段页），不再有 lg 进度块与图例。
      bignum: Boolean(document.querySelector('.scope-head .bignum')),
      bar: Boolean(document.querySelector('.scope-head .pbar')),
      countItems: document.querySelectorAll('.scope-head .counts > *').length,
    })`)
    assert.equal(rich.badge, '已完成')
    assert.equal(rich.bignum, true, 'the stage page hero carries the single big number')
    assert.equal(rich.bar, true, 'the stage page hero keeps the segmented bar')
    assert.equal(rich.countItems, 5, 'the stage page hero keeps the full five-state count row')

    // Overview uses the same filter: no empty placeholder chip or extra stage count.
    await openDetail(page, origin, projectId, 'overview')
    const overview = await page.evaluate(`(() => {
      const card = document.querySelector('.scope-milestone-card[data-milestone="${milestone.code}"]')
      return {
        chips: [...(card?.querySelectorAll('.scope-stage-chip') || [])].map((chip) => chip.textContent.replace(/\\s+/g, ' ').trim()),
        // P2：G2 子弹条行取代「N/M＋%」文本与 mdot 环；末端值标常显。
        barValue: card?.querySelector('.g2-value')?.textContent || '',
        barAria: card?.querySelector('.g2-bar')?.getAttribute('aria-label') || '',
        hasMdot: Boolean(card?.closest('.mrow')?.querySelector('.mdot')),
        stats: document.querySelector('.scope-stats')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      }
    })()`)
    assert.equal(overview.chips.length, 5, 'milestone overview keeps real stage chips and drops only the empty placeholder')
    assert.equal(overview.chips.some((chip) => chip.includes('未分类')), false)
    assert.equal(overview.barValue, '3/6 · 50%', 'the bullet bar carries the always-visible N/M · % value label')
    assert.match(overview.barAria, /阶段紧凑验收：3\/6 完成，50%/)
    assert.equal(overview.hasMdot, false, 'the mdot conic ring is replaced by the bullet bar')
    assert.match(overview.stats, /5 阶段/)

    await page.setViewport(390, 900)
    await openDetail(page, origin, projectId, milestone.code)
    view = await page.evaluate(inspect)
    assert.equal(view.cards.length, 3)
    assert.equal(view.doneOpen, false)
    assert.ok(view.overflow <= 0, `compact stage cards and collapsed rows fit mobile width: ${view.overflow}`)
  })
})

test('P1 milestone task list: actionable tasks sort by state then priority, extra rows and finished/archived work fold, and row noise is removed', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-task-list-order', async ({ cli }) => {
    const milestone = cli(['milestone', 'create', '--name', '任务排序验收', '--stages', '排序阶段'], 'ordering milestone').milestone
    const stage = cli(['milestone', 'list'], 'list stages').stages.find((item) => item.milestoneCode === milestone.code)
    const make = (title, priority) => cli(['create', '--title', title, '--stage', stage.code, '--priority', priority], `create ${title}`).task.id
    // Scramble creation order on purpose; sorting must be driven by state and priority.
    const ids = {}
    ids.openLow = make('待开始普通', 'P3')
    ids.doingLow = make('进行中常规', 'P2')
    ids.blockedHigh = make('阻塞高优先', 'P0')
    ids.doneHead = make('已完成带头部版本', 'P1')
    ids.openMid = make('待开始优先', 'P1')
    ids.blockedLow = make('阻塞待协调', 'P2')
    ids.doingHigh = make('进行中最高优先', 'P0')
    ids.doneVersioned = make('已完成有版本', 'P2')
    ids.openHigh = make('待开始高优先', 'P0')
    ids.doingLowPriority = make('进行中低优先', 'P3')
    ids.openMidLow = make('待开始中优先', 'P2')
    ids.archived = make('旧版本归档任务', 'P1')
    for (const key of ['doingLow', 'blockedHigh', 'blockedLow', 'doingHigh', 'doingLowPriority']) cli(['start', ids[key]], `start ${key}`)
    cli(['block', ids.blockedHigh, '--reason', '等待高优外部确认'], 'block high')
    cli(['block', ids.blockedLow, '--reason', '等待低优外部确认'], 'block low')
    for (const key of ['doneHead', 'doneVersioned', 'archived']) cli(['start', ids[key]], `start ${key}`)
    cli(['done', ids.doneHead, '--version', 'HEAD', '--evidence', '验证旧交付：头部版本对应的结果已经通过验收。'], 'done head')
    cli(['done', ids.doneVersioned, '--version', 'v1.2.0', '--evidence', '验证交付：带版本号的发布结果已验收。'], 'done versioned')
    cli(['done', ids.archived, '--version', 'v0.9.0', '--evidence', '旧版本已交付并归档。'], 'done archived')
    cli(['admin', 'archive', ids.archived], 'archive old task')
    return { milestone, stage, ids }
  }, async ({ origin, projectId, page, milestone, stage, ids }) => {
    const expectedActionable = [ids.blockedHigh, ids.blockedLow, ids.doingHigh, ids.doingLow, ids.doingLowPriority, ids.openHigh, ids.openMid, ids.openMidLow, ids.openLow]
    const inspect = `(() => {
      const detail = (el) => ({
        id: el.dataset.task,
        title: el.querySelector('.scope-task__title')?.textContent || '',
        href: el.getAttribute('href'),
        badge: el.querySelector('.scope-task__meta .status-badge')?.textContent || '',
        priority: el.querySelector('.scope-task__pill--priority')?.textContent || '',
        owner: el.querySelector('.scope-task__owner')?.textContent || '',
        flags: [...el.querySelectorAll('.scope-task__flag')].map((n) => n.textContent),
        archivedRow: el.classList.contains('scope-task--archived'),
        text: el.textContent.replace(/\\s+/g, ' ').trim(),
      });
      const more = document.querySelector('.scope-task-more');
      const done = document.querySelector('.scope-done-tasks');
      const archived = document.querySelector('.scope-archived');
      return {
        title: document.getElementById('scope-title')?.textContent,
        primary: [...document.querySelectorAll('.scope-task-list--action .scope-task')].map(detail),
        moreExists: Boolean(more),
        moreOpen: Boolean(more?.open),
        moreSummary: more?.querySelector('summary')?.textContent || '',
        moreTasks: [...document.querySelectorAll('.scope-task-list--more .scope-task')].map(detail),
        doneExists: Boolean(done),
        doneOpen: Boolean(done?.open),
        doneSummary: done?.querySelector('summary')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        finished: [...document.querySelectorAll('.scope-task-list--finished .scope-task')].map(detail),
        archivedExists: Boolean(archived),
        archivedOpen: Boolean(archived?.open),
        archivedSummary: archived?.querySelector('summary')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        archivedTasks: [...document.querySelectorAll('.scope-archived .scope-task')].map(detail),
        totalRows: document.querySelectorAll('#scope-view .scope-task').length,
        visible: document.getElementById('scope-view')?.innerText || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`

    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, milestone.code)
    let view = await page.evaluate(inspect)
    assert.equal(view.title, '任务排序验收')
    assert.deepEqual(view.primary.map((row) => row.id), expectedActionable.slice(0, 5), 'blocked first, then doing, then open; priority breaks ties inside each state')
    assert.deepEqual(view.primary.map((row) => row.title), ['阻塞高优先', '阻塞待协调', '进行中最高优先', '进行中常规', '进行中低优先'])
    assert.deepEqual(view.primary.map((row) => row.badge), ['阻塞', '阻塞', '进行中', '进行中', '进行中'])
    assert.deepEqual(view.primary.map((row) => row.priority), ['P0', 'P2', 'P0', 'P2', 'P3'])
    assert.ok(view.primary.every((row) => row.owner.includes('tester')), `live work keeps its owner for action: ${JSON.stringify(view.primary.map((row) => row.owner))}`)
    assert.ok(view.primary.every((row) => row.href === `#${row.id}` && row.flags.length === 0))
    assert.equal(view.moreExists, true)
    assert.equal(view.moreOpen, false, 'only five actionable rows show before the rest is requested')
    assert.equal(view.moreSummary, '展开其余 4 项任务')
    assert.deepEqual(view.moreTasks.map((row) => row.id), expectedActionable.slice(5), 'remaining open tasks stay ordered by priority')
    assert.deepEqual(view.moreTasks.map((row) => row.title), ['待开始高优先', '待开始优先', '待开始中优先', '待开始普通'])
    assert.ok(view.moreTasks.every((row) => row.badge === '待开始' && row.href === `#${row.id}`), `remaining open tasks keep a clear state and link: ${JSON.stringify(view.moreTasks)}`)

    assert.equal(view.doneExists, true)
    assert.equal(view.doneOpen, false, 'unarchived finished work is folded by default')
    assert.equal(view.doneSummary, '已结束任务 2')
    assert.deepEqual(view.finished.map((row) => row.id).sort(), [ids.doneHead, ids.doneVersioned].sort())
    for (const row of view.finished) {
      assert.equal(row.badge, '已完成')
      assert.equal(row.priority, '', 'finished rows no longer spend space on priority')
      assert.equal(row.owner, '', 'finished rows no longer repeat the owner')
      assert.deepEqual(row.flags, [], 'low-information version badges are removed from list rows')
      assert.equal(row.archivedRow, false)
      assert.equal(row.href, `#${row.id}`)
    }
    const finishedText = view.finished.map((row) => row.text).join(' ')
    for (const noise of ['HEAD', 'v1.2.0', '版本 HEAD', '版本 v', 'tester']) assert.equal(finishedText.includes(noise), false, `finished rows omit ${noise}`)

    assert.equal(view.archivedExists, true)
    assert.equal(view.archivedOpen, false, 'archived work stays folded')
    assert.equal(view.archivedSummary, '已归档任务 1')
    assert.deepEqual(view.archivedTasks.map((row) => row.id), [ids.archived])
    const archivedRow = view.archivedTasks[0]
    assert.equal(archivedRow.badge, '已归档')
    assert.equal(archivedRow.priority, '')
    assert.equal(archivedRow.owner, '')
    assert.deepEqual(archivedRow.flags, [])
    assert.equal(archivedRow.archivedRow, true)
    assert.equal(archivedRow.href, `#${ids.archived}`)
    for (const noise of ['v0.9.0', '版本 v', 'tester']) assert.equal(archivedRow.text.includes(noise), false, `archived row omits ${noise}`)
    assert.equal(archivedRow.text.split('已归档').length - 1, 1, 'the archived state is not repeated as both badge and flag')
    assert.equal(view.totalRows, 12, 'all tasks remain reachable in the DOM: 9 actionable + 2 finished + 1 archived')

    assert.ok(view.visible.includes('阻塞高优先') && view.visible.includes('进行中最高优先'))
    assert.equal(view.visible.includes('待开始高优先'), false, 'rows beyond the first five are not shown until expanded')
    assert.equal(view.visible.includes('已完成带头部版本'), false, 'finished tasks stay out of the first screen')
    assert.equal(view.visible.includes('旧版本归档任务'), false)
    assert.ok(view.visible.includes('展开其余 4 项任务') && view.visible.includes('已结束任务'))

    await page.click('.scope-task-more > summary')
    await page.waitFor("document.querySelector('.scope-task-more')?.open === true", { label: 'more tasks expand' })
    view = await page.evaluate(inspect)
    assert.equal(view.moreOpen, true)
    assert.ok(view.visible.includes('待开始高优先') && view.visible.includes('待开始普通'))
    assert.equal(view.visible.includes('已完成带头部版本'), false, 'expanding more tasks does not expand finished work')
    assert.equal(view.primary.length, 5, 'expanded remainder is additive; the primary five stay in place')

    await page.click('.scope-done-tasks > summary')
    await page.waitFor("document.querySelector('.scope-done-tasks')?.open === true", { label: 'finished tasks expand' })
    view = await page.evaluate(inspect)
    assert.equal(view.doneOpen, true)
    assert.ok(view.visible.includes('已完成带头部版本') && view.visible.includes('已完成有版本'))
    assert.equal(view.visible.includes('旧版本归档任务'), false, 'finished and archived groups stay independent')

    // Stage detail uses the same action ordering and folding rules.
    await openDetail(page, origin, projectId, stage.code)
    view = await page.evaluate(inspect)
    assert.equal(view.title, '排序阶段')
    assert.deepEqual(view.primary.map((row) => row.id), expectedActionable.slice(0, 5))
    assert.deepEqual(view.moreTasks.map((row) => row.id), expectedActionable.slice(5))
    assert.equal(view.moreOpen, false)
    assert.equal(view.doneExists, true)
    assert.equal(view.doneOpen, false)
    assert.equal(view.archivedExists, true)
    assert.equal(view.archivedOpen, false)

    // Long titles and grouped rows remain usable at phone width.
    await page.setViewport(390, 900)
    await openDetail(page, origin, projectId, milestone.code)
    view = await page.evaluate(inspect)
    assert.equal(view.primary.length, 5)
    assert.ok(view.overflow <= 0, `task list and folds fit mobile width: ${view.overflow}`)
  })
})

test('P2 personal context: progress links carry session/view/filter state, detail returns to it, hides my own name, and keeps other people\'s name and session unbroken', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const ALICE_MAIN = 'session-aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
  const BOB_SESSION = 'session-bbbbbbbb-3333-4333-8333-bbbbbbbbbbbb'
  const ALICE_NAME = 'Alice-Long-Personal-Name'
  const BOB_NAME = 'Bartholomew-Maximilien-Alexandria-LongOwner-Name'
  await withDetailWorld('detail-personal-context', async ({ world, root, projectId }) => {
    const previousSession = process.env.DSH_SESSION_ID
    const invoke = (actor, session, args, label) => {
      if (session === undefined) delete process.env.DSH_SESSION_ID
      else process.env.DSH_SESSION_ID = session
      try {
        return json(runCli(world, root, [...args, '--by', actor, '--json']), label || args.join(' '))
      } finally {
        if (previousSession === undefined) delete process.env.DSH_SESSION_ID
        else process.env.DSH_SESSION_ID = previousSession
      }
    }
    const milestone = invoke(ALICE_NAME, ALICE_MAIN, ['milestone', 'create', '--name', '个人上下文验收', '--stages', '执行'], 'context milestone').milestone
    const stage = invoke(ALICE_NAME, ALICE_MAIN, ['milestone', 'list'], 'context stages').stages.find((item) => item.milestoneCode === milestone.code)
    const aliceDoing = invoke(ALICE_NAME, ALICE_MAIN, ['create', '--title', '我负责的交付任务', '--priority', 'P1', '--stage', stage.code, '--notes', '验证个人视角与返回路径。'], 'alice task').task.id
    const bobDoing = invoke(BOB_NAME, BOB_SESSION, ['create', '--title', '他人负责的进行中任务', '--priority', 'P1', '--stage', stage.code], 'bob task').task.id
    invoke(ALICE_NAME, ALICE_MAIN, ['start', aliceDoing], 'start alice task')
    invoke(ALICE_NAME, ALICE_MAIN, ['note', 'progress', aliceDoing, '正在验证个人视角与返回路径。'], 'alice progress')
    invoke(ALICE_NAME, ALICE_MAIN, ['note', 'decision', aliceDoing, '采用 session 参数携带个人上下文。'], 'alice decision')
    invoke(ALICE_NAME, ALICE_MAIN, ['note', 'loop', aliceDoing, '待确认：返回链接是否保留筛选状态。'], 'alice loop')
    invoke(BOB_NAME, BOB_SESSION, ['start', bobDoing], 'start bob task')
    invoke(BOB_NAME, BOB_SESSION, ['note', 'progress', bobDoing, '他人正在处理自己的任务。'], 'bob progress')
    return { aliceDoing, bobDoing, stageCode: stage.code, milestoneCode: milestone.code }
  }, async ({ origin, projectId, page, aliceDoing, bobDoing, stageCode, milestoneCode }) => {
    const expectedProgress = `/progress?id=${encodeURIComponent(projectId)}&session=${encodeURIComponent(ALICE_MAIN)}&view=coordination&onlySession=0&onlyExecutor=0`
    const progressStart = `/progress?id=${encodeURIComponent(projectId)}&session=${encodeURIComponent(ALICE_MAIN)}&view=coordination`
    await page.setViewport(1280, 1100)
    await page.goto(origin + progressStart)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true' && document.querySelector('#onlyExecutor')?.checked === true && document.querySelector('#onlySession')?.checked === true", { label: 'progress session coordination view loaded', timeout: 9000 })

    const linkState = () => page.evaluate(`(() => {
      const links = [...document.querySelectorAll('a[href^="/detail?"]')].map((a) => a.getAttribute('href'))
      const selected = (id) => links.find((href) => href.endsWith('#' + id)) || ''
      const read = (href) => {
        if (!href) return null
        const url = new URL(href, location.origin)
        return { path: url.pathname, id: url.searchParams.get('id'), session: url.searchParams.get('session'), view: url.searchParams.get('view'), onlySession: url.searchParams.get('onlySession'), onlyExecutor: url.searchParams.get('onlyExecutor'), keys: [...url.searchParams.keys()] }
      }
      return {
        total: links.length,
        aliceHref: selected(${JSON.stringify(aliceDoing)}),
        bobHref: selected(${JSON.stringify(bobDoing)}),
        alice: read(selected(${JSON.stringify(aliceDoing)})),
        bob: read(selected(${JSON.stringify(bobDoing)})),
        sessionChecked: document.querySelector('#onlySession')?.checked,
        executorChecked: document.querySelector('#onlyExecutor')?.checked,
        url: location.pathname + location.search,
      }
    })()`)

    let links = await linkState()
    assert.equal(links.alice.path, '/detail')
    assert.equal(links.alice.id, projectId)
    assert.equal(links.alice.session, ALICE_MAIN, 'progress detail links carry the session identity')
    assert.equal(links.alice.view, 'coordination', 'the active perspective travels with the detail link')
    assert.equal(links.alice.onlySession, null, 'default checked filters stay clean in the URL')
    assert.equal(links.alice.onlyExecutor, null)
    assert.equal(links.bobHref, '', 'Bob\'s task is outside Alice\'s default session/mine filters')
    assert.equal(links.aliceHref.includes('&onlySession='), false)

    // Turn both personal filters off; the generated detail link must capture
    // those non-default flags, including whole-project tasks such as Bob's.
    await page.click('#onlyExecutor')
    await page.waitFor("document.querySelector('#onlyExecutor')?.checked === false", { label: 'executor filter off' })
    await page.click('#onlySession')
    await page.waitFor("document.querySelector('#onlySession')?.checked === false", { label: 'session filter off' })
    links = await linkState()
    assert.equal(links.sessionChecked, false)
    assert.equal(links.executorChecked, false)
    assert.equal(links.alice.onlySession, '0')
    assert.equal(links.alice.onlyExecutor, '0')
    assert.equal(links.alice.view, 'coordination')
    assert.deepEqual(links.alice.keys, ['id', 'session', 'view', 'onlySession', 'onlyExecutor'])
    assert.equal(links.bob.session, ALICE_MAIN)
    assert.equal(links.bob.view, 'coordination')
    assert.equal(links.bob.onlySession, '0')
    assert.equal(links.bob.onlyExecutor, '0')
    assert.ok(links.bobHref.endsWith('#' + bobDoing))

    // Open my own task from that contextual link.
    await page.goto(origin + links.aliceHref)
    await page.waitFor("document.getElementById('detail')?.hidden === false && document.getElementById('task-title')?.textContent === '我负责的交付任务'", { label: 'personal task detail loaded', timeout: 9000 })
    await page.evaluate(`(() => { for (const fold of document.querySelectorAll('.fold-stack details')) { const label = fold.querySelector('summary')?.textContent || ''; if (label.includes('关键决策') || label.includes('历史记录') || label.includes('技术与归档信息')) fold.open = true } })()`)
    await new Promise((resolve) => setTimeout(resolve, 120))
    let view = await page.evaluate(`(() => {
      const owner = document.getElementById('hero-owner')
      const tag = owner?.querySelector('.person-tag')
      const back = document.querySelector('.context-progress-link')
      const text = (el) => (el?.innerText || '').replace(/\\s+/g, ' ').trim()
      return {
        ownerText: (owner?.textContent || '').replace(/\\s+/g, ' ').trim(),
        tagSelf: Boolean(tag?.classList.contains('person-tag--self')),
        name: tag?.querySelector('.person-tag__name')?.textContent || '',
        suffix: (tag?.querySelector('.person-tag__session')?.textContent || '').trim(),
        ownerTitle: owner?.getAttribute('title') || '',
        decisionMeta: text(document.querySelector('.decision-key-item .log-meta')),
        attentionMeta: text(document.querySelector('.attention-item .attention-meta')),
        historyMetas: [...document.querySelectorAll('#history-list .log-meta')].map((n) => text(n)),
        technical: text(document.getElementById('technical-list')),
        technicalRaw: document.getElementById('technical-list')?.innerText || '',
        // P1：品牌头已删除；只读徽章成为 ctxbar 上的恒定页面 chrome。
        ctxBadge: document.querySelector('#context-nav .ctx-badge')?.textContent || '',
        backHref: back?.getAttribute('href') || '',
        backText: text(back),
        backTitle: back?.getAttribute('title') || '',
        pageText: document.getElementById('detail')?.innerText || '',
        rawNameInTitles: [...document.querySelectorAll('#detail [title]')].filter((el) => (el.getAttribute('title') || '').includes(${JSON.stringify(ALICE_NAME)})).length,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })()`)
    assert.equal(view.ownerText, '负责人 · 我 · aaaaaaaa', 'own name is replaced by the same Me + short-session label used by progress')
    assert.equal(view.tagSelf, true)
    assert.equal(view.name, '我')
    assert.equal(view.suffix, '· aaaaaaaa')
    assert.equal(view.ownerTitle, '我 · aaaaaaaa', 'even the hover title does not reveal my own name')
    assert.match(view.decisionMeta, /^我 · \d{4}-\d{2}-\d{2}/, 'my own decision author is labelled Me')
    assert.match(view.attentionMeta, /^我 · \d{4}-\d{2}-\d{2}/, 'my own pending-loop author is labelled Me')
    assert.ok(view.historyMetas.length > 0)
    assert.ok(view.historyMetas.every((meta) => meta.startsWith('我') && !meta.includes(ALICE_NAME)), `history authors use Me for my own actions: ${JSON.stringify(view.historyMetas)}`)
    assert.ok(view.technical.includes('创建人') && view.technical.includes('认领人'))
    assert.ok(view.technical.includes('我'), 'technical audit rows use the same self label when opened')
    assert.equal(view.technical.includes(ALICE_NAME), false)
    assert.equal(view.technicalRaw.includes(ALICE_NAME), false)
    assert.equal(view.pageText.includes(ALICE_NAME), false, 'my real name does not appear in the visible task detail')
    assert.equal(view.rawNameInTitles, 0, 'no task-detail title attribute leaks my real name')
    assert.equal(view.ctxBadge, '仅本机 · 只读', 'the read-only badge is persistent ctxbar chrome across views')
    assert.equal(view.backText, '← 项目进度')
    assert.equal(view.backTitle, '返回项目进度并保留当前会话与视角')
    assert.equal(view.backHref, expectedProgress, 'back link preserves session, perspective and both filter states')
    assert.ok(view.overflow <= 0)

    // Following the fixed return link restores the progress page in the same
    // personal context, with both non-default filters still off.
    await page.click('.context-progress-link')
    await page.waitFor("location.pathname === '/progress' && document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true' && document.querySelector('#onlyExecutor')?.disabled === false && document.querySelector('#onlySession')?.checked === false && document.body.innerText.includes('他人负责的进行中任务')", { label: 'progress restores personal view and filters', timeout: 9000 })
    const restored = await page.evaluate(`({
      url: location.pathname + location.search,
      selected: document.querySelector('.view-tab[aria-selected="true"]')?.id,
      sessionChecked: document.querySelector('#onlySession')?.checked,
      executorChecked: document.querySelector('#onlyExecutor')?.checked,
      sessionLabel: document.querySelector('#onlySessionText')?.textContent,
      executorLabel: document.querySelector('#onlyExecutorText')?.textContent,
      wholeProjectVisible: document.body.innerText.includes('他人负责的进行中任务') && document.body.innerText.includes('我负责的交付任务'),
    })`)
    assert.equal(restored.url, expectedProgress)
    assert.equal(restored.selected, 'viewTab-coordination')
    assert.equal(restored.sessionChecked, false)
    assert.equal(restored.executorChecked, false)
    assert.equal(restored.wholeProjectVisible, true, 'returned filters show both my task and the other owner\'s task')
    links = await linkState()
    assert.deepEqual(links.alice.keys, ['id', 'session', 'view', 'onlySession', 'onlyExecutor'], 'a second detail visit keeps the restored context')
    assert.equal(links.alice.onlySession, '0')
    assert.equal(links.alice.onlyExecutor, '0')
    assert.equal(links.bob.session, ALICE_MAIN)

    // Another person's long owner label in a narrow task view: name and
    // session suffix stay intact, with ellipsis and a complete tooltip if needed.
    await page.setViewport(390, 900)
    await page.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}&session=${encodeURIComponent(ALICE_MAIN)}#${bobDoing}`)
    await page.waitFor("document.getElementById('detail')?.hidden === false && document.getElementById('task-title')?.textContent === '他人负责的进行中任务'", { label: 'other owner task detail loaded', timeout: 9000 })
    view = await page.evaluate(`(() => {
      const owner = document.getElementById('hero-owner')
      const tag = owner?.querySelector('.person-tag')
      const name = tag?.querySelector('.person-tag__name')
      const suffix = tag?.querySelector('.person-tag__session')
      const cssName = name ? getComputedStyle(name) : null
      const cssSuffix = suffix ? getComputedStyle(suffix) : null
      return {
        ownerText: (owner?.textContent || '').replace(/\\s+/g, ' ').trim(),
        self: Boolean(tag?.classList.contains('person-tag--self')),
        name: name?.textContent || '',
        suffix: suffix?.textContent || '',
        title: owner?.getAttribute('title') || '',
        nameWhiteSpace: cssName?.whiteSpace || '',
        nameOverflow: cssName?.overflow || '',
        nameTextOverflow: cssName?.textOverflow || '',
        suffixWhiteSpace: cssSuffix?.whiteSpace || '',
        nameRects: name?.getClientRects().length || 0,
        suffixRects: suffix?.getClientRects().length || 0,
        ownerRight: Math.round(owner?.getBoundingClientRect().right || 0),
        viewport: window.innerWidth,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        backHref: document.querySelector('.context-progress-link')?.getAttribute('href') || '',
      }
    })()`)
    assert.equal(view.self, false, 'another person is never anonymized')
    assert.equal(view.name, BOB_NAME)
    assert.equal(view.suffix, '@bbbbbbbb', 'the session suffix travels as one unbroken piece')
    assert.equal(view.ownerText, `负责人 · ${BOB_NAME}@bbbbbbbb`)
    assert.equal(view.title, `${BOB_NAME}@bbbbbbbb`, 'hover tooltip keeps the complete label')
    assert.equal(view.nameWhiteSpace, 'nowrap', 'the name never breaks mid-word')
    assert.equal(view.nameOverflow, 'hidden')
    assert.equal(view.nameTextOverflow, 'ellipsis', 'an overlong name truncates cleanly with an ellipsis instead of wrapping through itself')
    assert.equal(view.suffixWhiteSpace, 'nowrap')
    assert.equal(view.nameRects, 1, 'the name is laid out on one line')
    assert.equal(view.suffixRects, 1)
    assert.ok(view.ownerRight <= view.viewport, `owner chip stays inside the narrow viewport: ${view.ownerRight} / ${view.viewport}`)
    assert.ok(view.overflow <= 0, `long owner label causes no horizontal overflow: ${view.overflow}`)
    assert.equal(view.backHref, `/progress?id=${encodeURIComponent(projectId)}&session=${encodeURIComponent(ALICE_MAIN)}`, 'the return link still carries the session even without view/filter flags')

    // Scope task rows use the same identity treatment for me and for others.
    await page.setViewport(1280, 1000)
    await page.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}&session=${encodeURIComponent(ALICE_MAIN)}#${milestoneCode}`)
    await page.waitFor("document.querySelector('.scope-page')?.dataset.view === 'milestone' && document.getElementById('scope-title')?.textContent === '个人上下文验收' && document.querySelectorAll('.scope-task-list--action .scope-task').length === 2", { label: 'personal milestone rows rendered', timeout: 9000 })
    const inspectRows = `(() => {
      const rows = [...document.querySelectorAll('.scope-task-list--action .scope-task')].map((row) => {
        const owner = row.querySelector('.scope-task__owner')
        const tag = owner?.querySelector('.person-tag')
        return {
          id: row.dataset.task,
          title: row.querySelector('.scope-task__title')?.textContent || '',
          ownerText: (owner?.textContent || '').replace(/\\s+/g, ' ').trim(),
          ownerTitle: owner?.getAttribute('title') || '',
          self: Boolean(owner?.classList.contains('person-tag--self')),
          name: owner?.querySelector('.person-tag__name')?.textContent || '',
          suffix: owner?.querySelector('.person-tag__session')?.textContent || '',
        }
      })
      const back = document.querySelector('.context-progress-link')
      return {
        rows,
        visible: document.getElementById('scope-view')?.innerText || '',
        rawNameTitles: [...document.querySelectorAll('#scope-view [title]')].filter((el) => (el.getAttribute('title') || '').includes(${JSON.stringify(ALICE_NAME)})).length,
        backHref: back?.getAttribute('href') || '',
        backText: (back?.innerText || '').trim(),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })()`
    let scope = await page.evaluate(inspectRows)
    const myRow = scope.rows.find((row) => row.id === aliceDoing)
    const otherRow = scope.rows.find((row) => row.id === bobDoing)
    assert.ok(myRow && otherRow)
    assert.equal(myRow.ownerText, '我 · aaaaaaaa', 'my own milestone row hides my real name')
    assert.equal(myRow.ownerTitle, '我 · aaaaaaaa')
    assert.equal(myRow.self, true)
    assert.equal(myRow.name, '我')
    assert.equal(myRow.suffix.trim(), '· aaaaaaaa')
    assert.equal(otherRow.ownerText, `${BOB_NAME}@bbbbbbbb`, 'other owners remain identifiable with their session')
    assert.equal(otherRow.ownerTitle, `${BOB_NAME}@bbbbbbbb`)
    assert.equal(otherRow.self, false)
    assert.equal(otherRow.name, BOB_NAME)
    assert.equal(otherRow.suffix, '@bbbbbbbb')
    assert.equal(scope.visible.includes(ALICE_NAME), false, 'my real name is absent from the visible milestone task list')
    assert.equal(scope.rawNameTitles, 0, 'no tooltip on the milestone page leaks my real name')
    assert.equal(scope.backText, '← 项目进度')
    assert.equal(scope.backHref, `/progress?id=${encodeURIComponent(projectId)}&session=${encodeURIComponent(ALICE_MAIN)}`, 'milestone pages also offer the fixed contextual return')
    assert.ok(scope.overflow <= 0)

    await page.setViewport(390, 900)
    await new Promise((resolve) => setTimeout(resolve, 160))
    scope = await page.evaluate(inspectRows)
    const narrowOther = scope.rows.find((row) => row.id === bobDoing)
    const narrowOwner = await page.evaluate(`(() => {
      const row = document.querySelector('.scope-task[data-task="${bobDoing}"]')
      const owner = row?.querySelector('.scope-task__owner')
      const name = owner?.querySelector('.person-tag__name')
      const suffix = owner?.querySelector('.person-tag__session')
      return {
        nameWhiteSpace: name ? getComputedStyle(name).whiteSpace : '',
        nameTextOverflow: name ? getComputedStyle(name).textOverflow : '',
        suffixWhiteSpace: suffix ? getComputedStyle(suffix).whiteSpace : '',
        nameRects: name?.getClientRects().length || 0,
        suffixRects: suffix?.getClientRects().length || 0,
        right: Math.round(owner?.getBoundingClientRect().right || 0),
        viewport: innerWidth,
        overflow: document.documentElement.scrollWidth - innerWidth,
      }
    })()`)
    assert.equal(narrowOther.ownerText, `${BOB_NAME}@bbbbbbbb`, 'narrow rows keep the full owner text in the DOM')
    assert.equal(narrowOwner.nameWhiteSpace, 'nowrap')
    assert.equal(narrowOwner.nameTextOverflow, 'ellipsis')
    assert.equal(narrowOwner.suffixWhiteSpace, 'nowrap')
    assert.equal(narrowOwner.nameRects, 1, 'long owner name stays one unbroken unit in narrow milestone rows')
    assert.equal(narrowOwner.suffixRects, 1)
    assert.ok(narrowOwner.right <= narrowOwner.viewport, `owner stays inside the row: ${narrowOwner.right} / ${narrowOwner.viewport}`)
    assert.ok(narrowOwner.overflow <= 0, `milestone rows cause no horizontal overflow with long owner labels: ${narrowOwner.overflow}`)
    assert.equal(scope.backHref, `/progress?id=${encodeURIComponent(projectId)}&session=${encodeURIComponent(ALICE_MAIN)}`)
  })
})

test('P2 delivery evidence: human outcomes lead the conclusion, raw technical notes stay in acceptance records, and placeholder versions disappear from completion chrome', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const outcome = '用户现在打开已完成任务时，先看到交付结果，不必翻找技术日志'
  const docs = '文档：使用说明已同步'
  const command = 'node --test test/browser-detail-ux.test.mjs：20/20 通过'
  const libNote = 'lib/detail.js：重构内部状态归并函数'
  const cssNote = 'templates/detail.css：调整选择器层级'
  const evidence = `提交 deadbeef。${libNote}。${cssNote}。${outcome}。${command}。${docs}。`
  const headEvidence = '用户可以一眼看到交付结果，不再被占位版本干扰。真实浏览器验收通过。'
  await withDetailWorld('detail-evidence-human', async ({ cli }) => {
    const human = cli(['create', '--title', '人话摘要优先验收任务', '--priority', 'P1', '--notes', '先讲用户结果，再列验收记录。'], 'create human-first task').task.id
    cli(['start', human], 'start human-first task')
    cli(['done', human, '--version', 'v-human-first', '--evidence', evidence], 'done with meaningful version')
    const placeholder = cli(['create', '--title', '低信息版本降噪任务', '--priority', 'P2', '--notes', '没有真实发布版本时不要显示 HEAD。'], 'create placeholder-version task').task.id
    cli(['start', placeholder], 'start placeholder task')
    cli(['done', placeholder, '--version', 'HEAD', '--evidence', headEvidence], 'done with HEAD placeholder')
    return { human, placeholder }
  }, async ({ origin, projectId, page, human, placeholder }) => {
    const humanApi = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${human}`)).json()
    assert.equal(humanApi.task.doneVersion, 'v-human-first')
    assert.equal(humanApi.task.doneVersionLabel, 'v-human-first')
    assert.deepEqual(humanApi.task.brief.points, [outcome, docs, command], 'conclusion points lead with human outcomes, then the raw verification command')
    assert.deepEqual(humanApi.task.evidencePoints, ['提交 deadbeef', libNote, cssNote, outcome, command, docs], 'raw evidence projection keeps the complete original order and facts')
    assert.match(humanApi.task.conclusion, new RegExp(`^已完成「人话摘要优先验收任务」。${outcome}；${docs}；${command}。$`))

    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, human)
    let view = await page.evaluate(`(() => {
      const text = (el) => (el?.innerText || '').replace(/\\s+/g, ' ').trim()
      const strip = document.getElementById('completion-strip')
      return {
        heading: text(document.getElementById('conclusion-heading')),
        lead: text(document.getElementById('conclusion')),
        points: [...document.querySelectorAll('#delivery-points li')].map((n) => n.textContent),
        // P2：验收并入结论卡脚——计数进 toggle，剩余项原地收起（L3）。
        headlineText: text(document.getElementById('conclusion')) + ' ' + [...document.querySelectorAll('#delivery-points li')].map((n) => n.textContent).join(' '),
        footCount: text(document.getElementById('acceptance-count')),
        footHidden: document.getElementById('acceptance-foot')?.hidden,
        listHidden: document.getElementById('evidence-list')?.hidden,
        shown: document.getElementById('detail')?.dataset.deliveryShown,
        total: document.getElementById('detail')?.dataset.deliveryTotal,
        remaining: [...document.querySelectorAll('#evidence-list li')].map((n) => n.textContent),
        evidenceCardExists: Boolean(document.getElementById('evidence-section')),
        versionItemHidden: document.getElementById('completion-version-item')?.hidden,
        timeItemHidden: document.getElementById('completion-done-at-item')?.hidden,
        version: text(document.getElementById('done-version')),
        doneAt: text(document.getElementById('done-at')),
        stripText: text(strip),
        stripHidden: strip?.hidden,
        pageText: document.getElementById('detail')?.innerText || '',
      }
    })()`)
    assert.equal(view.heading, '这项任务交付了什么？')
    assert.equal(view.lead, '已完成交付。')
    assert.deepEqual(view.points, [outcome, docs, command], 'the conclusion card starts with what changed for the reader')
    assert.equal(view.headlineText.includes(libNote), false, 'source-file details do not compete with the headline')
    assert.equal(view.headlineText.includes('deadbeef'), false)
    assert.equal(view.footHidden, false)
    assert.equal(view.footCount, '3 项')
    assert.equal(view.listHidden, true, 'the remaining acceptance list stays folded until opened')
    assert.equal(view.shown, '3')
    assert.equal(view.total, '6', 'raw total still includes one commit reference plus five written points')
    assert.equal(Number(view.shown) + Number(view.footCount.match(/\d+/)[0]), Number(view.total), 'the displayed headline plus the stated remainder equals the raw total')
    assert.deepEqual(view.remaining, ['提交 deadbeef', libNote, cssNote], 'technical notes and hashes remain available as traceable acceptance records')
    assert.equal(view.evidenceCardExists, false, 'the standalone acceptance card is gone')
    assert.equal(view.stripHidden, false)
    assert.equal(view.versionItemHidden, false)
    assert.equal(view.timeItemHidden, false)
    assert.equal(view.version, 'v-human-first')
    assert.match(view.doneAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    assert.ok(view.stripText.includes('完成版本 v-human-first') && view.stripText.includes('完成时间'))

    const placeholderApi = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${placeholder}`)).json()
    assert.equal(placeholderApi.task.doneVersion, 'HEAD', 'the ledger value remains available to API/export consumers')
    assert.equal(placeholderApi.task.doneVersionLabel, null, 'display metadata marks HEAD as a low-information placeholder')
    assert.deepEqual(placeholderApi.task.brief.points, ['用户可以一眼看到交付结果，不再被占位版本干扰', '真实浏览器验收通过'])
    assert.equal(placeholderApi.task.conclusion.includes('HEAD'), false)
    assert.equal(placeholderApi.task.conclusion.includes('（版本'), false, 'no placeholder version parenthetical is appended to the conclusion')

    await openDetail(page, origin, projectId, placeholder)
    view = await page.evaluate(`(() => {
      const text = (el) => (el?.innerText || '').replace(/\\s+/g, ' ').trim()
      for (const fold of document.querySelectorAll('.fold-stack details')) {
        if ((fold.querySelector('summary')?.textContent || '').includes('技术与归档信息')) fold.open = true
      }
      return {
        points: [...document.querySelectorAll('#delivery-points li')].map((n) => n.textContent),
        // P2：全部要点已在结论卡内时，验收脚整体隐藏（无剩余项）。
        acceptanceFootHidden: document.getElementById('acceptance-foot')?.hidden,
        stripHidden: document.getElementById('completion-strip')?.hidden,
        versionItemHidden: document.getElementById('completion-version-item')?.hidden,
        timeItemHidden: document.getElementById('completion-done-at-item')?.hidden,
        version: document.getElementById('done-version')?.textContent || '',
        doneAt: text(document.getElementById('done-at')),
        stripText: text(document.getElementById('completion-strip')),
        technical: text(document.getElementById('technical-list')),
        pageText: document.getElementById('detail')?.innerText || '',
        rawTitles: [...document.querySelectorAll('#detail [title]')].filter((el) => (el.getAttribute('title') || '').includes('HEAD')).length,
      }
    })()`)
    assert.deepEqual(view.points, ['用户可以一眼看到交付结果，不再被占位版本干扰', '真实浏览器验收通过'])
    assert.equal(view.acceptanceFootHidden, true, 'all readable points are already shown in the conclusion, so no duplicate acceptance foot')
    assert.equal(view.stripHidden, false, 'completion time still gives the finished task its receipt even without a meaningful version')
    assert.equal(view.versionItemHidden, true, 'the version slot is removed rather than printing HEAD')
    assert.equal(view.timeItemHidden, false)
    assert.equal(view.version, '')
    assert.match(view.doneAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, 'completion time is populated even when no meaningful version exists')
    assert.ok(view.stripText.includes('完成时间'))
    assert.equal(view.stripText.includes('完成版本'), false)
    assert.equal(view.stripText.includes('HEAD'), false)
    assert.match(view.technical, /完成信息 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/, 'technical audit row keeps the timestamp')
    assert.equal(view.technical.includes('HEAD'), false, 'low-information placeholder is omitted from completion info')
    assert.equal(view.technical.includes('版本'), false, 'no empty or placeholder version label is shown')
    assert.equal(view.pageText.includes('HEAD'), false, 'the visible detail page never calls HEAD a delivered version')
    assert.equal(view.rawTitles, 0, 'no tooltip reintroduces the placeholder')

    // The live progress page uses the same projected label: it keeps the real
    // release version and does not print HEAD as a delivered version chip.
    const progressApi = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    const projectedHead = progressApi.tasks.find((task) => task.id === placeholder)
    const projectedHuman = progressApi.tasks.find((task) => task.id === human)
    assert.equal(projectedHead.doneVersion, 'HEAD')
    assert.equal(projectedHead.doneVersionLabel, null)
    assert.equal(projectedHuman.doneVersionLabel, 'v-human-first')

    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await page.waitFor("document.querySelector('.view-panel') && document.querySelectorAll('.done-row').length > 0", { label: 'progress recent completions rendered', timeout: 9000 })
    const progressView = await page.evaluate(`({
      versions: [...document.querySelectorAll('.done-version')].map((node) => node.textContent),
      recent: [...document.querySelectorAll('.done-row')].map((node) => node.innerText.replace(/\\s+/g, ' ').trim()),
      visibleHead: document.body.innerText.includes('HEAD'),
    })`)
    assert.ok(progressView.versions.includes('v-human-first'), 'meaningful delivery versions remain visible on progress rows')
    assert.equal(progressView.versions.includes('HEAD'), false, 'HEAD never appears as a delivered version on progress rows')
    assert.equal(progressView.visibleHead, false)
    assert.ok(progressView.recent.some((row) => row.includes('低信息版本降噪任务') && row.includes('用户可以一眼看到交付结果')))
  })
})
