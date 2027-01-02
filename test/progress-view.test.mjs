import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { storeFor } from '../lib/store.js'
import { buildProgressView, isHistoricalDone, progressGroupOf } from '../lib/progress-data.js'
import { execFileSync } from 'node:child_process'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

test('live projection expands only doing tasks and exposes deliberate updates, never raw history', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-progress-'))
  try {
    execFileSync('git', ['init', '--quiet', '--initial-branch=feat/live', root], { windowsHide: true })
    await act(root, CONFIG, { action: 'create', title: '正在交付的能力', priority: 'P1', by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'create', title: '等待开工的任务', priority: 'P2', by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'start', id: 'T-0001', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_progress', id: 'T-0001', text: '接口已实现，正在验证断线状态', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_decision', id: 'T-0001', text: '进度页采用只读轮询', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_loop', id: 'T-0001', text: '需要确认右栏窄屏布局', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    const state = await getState(root, CONFIG, { cwd: root })
    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_test' })
    assert.equal(view.project.id, 'prj_test')
    assert.equal(view.tasks.length, 2)
    assert.equal(view.summary.doing, 1)
    const active = view.tasks.find((task) => task.id === 'T-0001')
    const parked = view.tasks.find((task) => task.id === 'T-0002')
    assert.equal(view.tasks[0].id, 'T-0001')
    assert.equal(active.expanded, true)
    assert.equal(parked.expanded, false)
    assert.deepEqual(parked.updates, [])
    assert.deepEqual(active.updates.map((item) => item.label), ['待决', '决策', '进展', '开工'])
    assert.equal(active.updates.find((item) => item.label === '进展').text, '接口已实现，正在验证断线状态')
    assert.equal('branch' in active, false, 'Git branch metadata is removed from the progress projection')
    assert.equal('branch' in view, false)
    assert.equal('branchGraph' in view, false, 'Git branch graph projection is removed')
    assert.equal(JSON.stringify(view).includes(root), false, 'must not leak host project path')
    assert.equal(JSON.stringify(view).includes('before'), false, 'must not leak raw history snapshots')
    assert.equal(state.board.tasks.find((task) => task.id === 'T-0002').status, 'open')
    const staleView = await buildProgressView(root, CONFIG, { staleAfterMs: -1 })
    const stale = staleView.tasks.find((task) => task.id === 'T-0001')
    assert.equal(stale.stale, true, 'old doing without recent deliberate writeback is flagged')
    assert.equal(stale.expanded, false, 'stale doing is not advertised as live')
    assert.equal(staleView.summary.staleDoing, 1)
    assert.equal(stale.status, 'doing', 'projection never auto-closes the manual status')
    assert.ok(stale.updates.length >= 1, 'evidence remains available if user opens the warning')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('progress page assets are self-contained, read-mostly (two restricted write endpoints) and render data as text', async () => {
  const html = await readFile(new URL('../templates/progress.html', import.meta.url), 'utf8')
  const js = await readFile(new URL('../templates/progress.js', import.meta.url), 'utf8')
  const css = await readFile(new URL('../templates/progress.css', import.meta.url), 'utf8')
  assert.match(html, /\/assets\/progress\.js/); assert.match(html, /\/assets\/progress\.css/)
  assert.doesNotMatch(html, /https?:\/\//, 'no external resources')
  assert.match(js, /POLL_VISIBLE = 3000/); assert.match(js, /POLL_HIDDEN = 10000/)
  assert.doesNotMatch(html, /syncText|syncDot|updatedText|正在连接|上次同步/, 'no sync status wording or status indicators in the progress page')
  assert.doesNotMatch(js, /已同步|定时刷新|实时 ·|连接中断|正在连接|上次同步/, 'script never renders sync status copy')
  assert.match(js, /visibilitychange/); assert.match(js, /暂时读不到最新进度/); assert.match(js, /不会把旧数据当作最新进度/)
  assert.match(js, /本机进度服务暂时不可用，请点「重试」/, 'progress read errors use a friendly message')
  assert.doesNotMatch(js, /showError\(t\('暂时读不到最新进度'\), \(error && error\.message/, 'raw fetch error text is not shown to the user')
  assert.match(js, /textContent/); assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
  assert.match(js, /\/api\/branches/, 'v0.5.3 branch tab is backed by the read-only branches API')
  assert.doesNotMatch(js, /错分支写入会被 ptask 拒绝|未绑定分支/, 'legacy branch warnings stay removed from the progress page')
  assert.doesNotMatch(html + js + css, /branch-warn/)
  // 总览是当前版本驾驶舱：四张图形卡（发版就绪度、燃尽图、里程碑推进、待处理与风险）；
  // 「任务构成」图已移除，燃尽图使用页面内 SVG 绘制；旧版里程碑折叠列表已移除，
  // 完整任务与文档只在版本页里程碑卡片展开。
  assert.match(js, /sec-overview-dashboard/); assert.match(js, /renderOverviewDashboard/)
  assert.match(js, /ov-card--ready|ov-card--burndown|ov-card--milestones|ov-card--attention/)
  assert.match(js, /function renderOvBurndown/); assert.match(js, /ov-burn-svg/); assert.match(js, /ov-burn-line/)
  assert.match(js, /function ovBurndownModel/); assert.match(js, /剩余任务数/)
  assert.doesNotMatch(js, /renderOvStatus|renderOvTrend|ov-card--status|ov-card--trend|ov-status|ov-trend/, 'task mix and old delivery trend cards are removed')
  assert.equal(/window\.PtaskCharts/.test(js), false, 'progress overview no longer depends on shared chart primitives')
  assert.doesNotMatch(html, /charts\.shared/, 'progress page no longer loads shared chart assets')
  assert.match(js, /function versionTaskRow\(task\)/); assert.match(js, /make\('div', 'ver-ms__body'\)/)
  assert.doesNotMatch(js, /renderMilestones|mTaskRow|statusPie|orderedMilestoneTasks|class="mtoggle"|'mtoggle'|'mbody'/, 'legacy overview milestone list renderer is removed')
  assert.doesNotMatch(js, /function render(?:Outcome|Delivery|Execution)\(/, 'overlapping perspective renderers stay removed')
  assert.doesNotMatch(html + js + css, /mrow--l|mrow--r|mtrack|stage-head/, 'no alternating timeline and no stage layer')
  assert.doesNotMatch(js, /renderAttn|renderMore|attn-item|more-toggle|tlrow/, 'simplified page drops the attention section and the 更多 block')
  assert.match(js, /target = '_blank'/, 'detail links open in a new tab, never a modal')
  assert.doesNotMatch(html + js + css, /drawer|role="dialog"|modal/, 'no modal/drawer detail surface')
  assert.doesNotMatch(html, /只读窗口/, 'low-value footer copy removed')
  assert.doesNotMatch(js, /historyExpanded|历史已完成/, 'history fold is not part of the replacement page')
  // R16 route A (boss-approved): the page is read-mostly — it may POST only to
  // the two restricted localhost write endpoints (boss instruction / guarded
  // unblock); browser storage stays forbidden and there are no other writes.
  assert.doesNotMatch(js, /localStorage|sessionStorage/)
  assert.equal((js.match(/method:\s*['"]POST/g) || []).length, 2, 'only the restricted write endpoints POST (boss instruction + in-panel guarded unblock; row-level unblock removed at T-0405)')
  assert.match(js, /fetch\('\/api\/boss-instruction'/)
  assert.match(js, /fetch\('\/api\/task-action'/)
  assert.match(css, /prefers-color-scheme: dark/); assert.match(css, /prefers-reduced-motion/)
  assert.match(css, /\.ov-card/); assert.match(css, /\.ov-grid/); assert.match(css, /\.ov-burn-line/); assert.doesNotMatch(css, /\.bt-|\.ctx-branch/, 'Git branch panel styles are removed')
  assert.doesNotMatch(css, /\.ov-status|\.ov-trend-chart|\.ov-fallback-list/, 'removed task mix/trend styles are cleaned up')
})

test('progress groups map dependency-blocked work to blocked and history is strictly before the latest start', () => {
  const baseline = Date.parse('2026-12-23T10:00:00.000Z')
  assert.equal(progressGroupOf({ status: 'doing', effectiveStatus: 'doing' }), 'doing')
  assert.equal(progressGroupOf({ status: 'doing', effectiveStatus: 'blocked' }), 'doing', 'claimed active work is not demoted by a derived blocker')
  assert.equal(progressGroupOf({ status: 'open', effectiveStatus: 'open' }), 'open')
  assert.equal(progressGroupOf({ status: 'open', effectiveStatus: 'blocked' }), 'blocked', 'dependency-blocked work is shown with blockers')
  assert.equal(progressGroupOf({ status: 'blocked', effectiveStatus: 'blocked' }), 'blocked')
  assert.equal(progressGroupOf({ status: 'done', effectiveStatus: 'done' }), 'done')
  assert.equal(progressGroupOf({ status: 'cancelled', effectiveStatus: 'cancelled' }), 'cancelled')

  assert.equal(isHistoricalDone({ status: 'done', doneAt: '2026-12-23T09:59:59.999Z' }, baseline), true, 'strictly earlier is history')
  assert.equal(isHistoricalDone({ status: 'done', doneAt: '2026-12-23T10:00:00.000Z' }, baseline), false, 'completion at the same instant is not before the start')
  assert.equal(isHistoricalDone({ status: 'done', doneAt: '2026-12-23T10:00:00.001Z' }, baseline), false, 'completed after the start stays visible')
  assert.equal(isHistoricalDone({ status: 'done', doneAt: null }, baseline), true, 'missing completion time cannot prove it is current')
  assert.equal(isHistoricalDone({ status: 'done', doneAt: '2099-01-01T00:00:00.000Z' }, null), true, 'without any real task start all completed work is historical')
  assert.equal(isHistoricalDone({ status: 'open', doneAt: '2026-12-23T09:00:00.000Z' }, baseline), false)
})

test('live projection orders doing → open → blocked → done and folds only completions before the latest start', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-progress-order-'))
  try {
    const call = (payload) => act(root, CONFIG, { by: 'Tester', person: 'Tester', ...payload }, 'Tester', { cwd: root })
    const ids = {}
    for (const [key, title, priority] of [
      ['active', '当前正在交付', 'P1'],
      ['recentDone', '本轮并行完成', 'P1'],
      ['tieDone', '与开始同一时刻完成', 'P2'],
      ['oldDoneNew', '较早完成较新', 'P2'],
      ['oldDoneOld', '更早完成较旧', 'P2'],
      ['plannedOpen', '下一步待开始', 'P0'],
      ['depBlocker', '依赖目标尚未完成', 'P2'],
      ['blockedByDep', '依赖未满足被阻塞', 'P0'],
      ['blockedActual', '等待外部确认被阻塞', 'P0'],
    ]) {
      ids[key] = (await call({ action: 'create', title, priority })).task.id
    }
    await call({ action: 'dep_add', id: ids.blockedByDep, dependsOn: ids.depBlocker, type: 'hard' })
    await call({ action: 'start', id: ids.active })
    await call({ action: 'context_progress', id: ids.active, text: '正在按新顺序刷新右侧看板' })
    for (const key of ['recentDone', 'tieDone', 'oldDoneNew', 'oldDoneOld']) {
      await call({ action: 'start', id: ids[key] })
      await call({ action: 'done', id: ids[key], evidence: `${key} 已完成` })
    }
    await call({ action: 'start', id: ids.blockedActual })
    await call({ action: 'block', id: ids.blockedActual, reason: '等待外部确认' })

    const now = Date.now()
    const iso = (ms) => new Date(ms).toISOString()
    const baseline = now - 10 * 60 * 1000
    await storeFor(root, CONFIG).mutate('fixture_times', 'tester', (board) => {
      const set = (key, patch) => Object.assign(board.tasks.find((task) => task.id === ids[key]), patch)
      set('active', { claimedAt: iso(baseline), statusChangedAt: iso(baseline), updatedAt: iso(now - 60 * 1000) })
      set('recentDone', { claimedAt: iso(now - 20 * 60 * 1000), doneAt: iso(now - 8 * 60 * 1000), statusChangedAt: iso(now - 8 * 60 * 1000), updatedAt: iso(now - 8 * 60 * 1000) })
      set('tieDone', { claimedAt: iso(now - 25 * 60 * 1000), doneAt: iso(baseline), statusChangedAt: iso(baseline), updatedAt: iso(baseline) })
      set('oldDoneNew', { claimedAt: iso(now - 90 * 60 * 1000), doneAt: iso(now - 40 * 60 * 1000), statusChangedAt: iso(now - 40 * 60 * 1000), updatedAt: iso(now - 40 * 60 * 1000) })
      set('oldDoneOld', { claimedAt: iso(now - 100 * 60 * 1000), doneAt: iso(now - 70 * 60 * 1000), statusChangedAt: iso(now - 70 * 60 * 1000), updatedAt: iso(now - 70 * 60 * 1000) })
      set('blockedActual', { claimedAt: iso(now - 15 * 60 * 1000), statusChangedAt: iso(now - 14 * 60 * 1000), updatedAt: iso(now - 14 * 60 * 1000) })
      return { changedTasks: Object.values(ids) }
    })

    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_order', reclaim: { enabled: false } })
    const byId = Object.fromEntries(view.tasks.map((task) => [task.id, task]))
    assert.equal(view.tasks.length, 9)
    assert.equal(view.workStartedAt, iso(baseline), 'baseline is the latest real task start (claimedAt)')
    assert.deepEqual(view.tasks.map((task) => task.group), ['doing', 'open', 'open', 'blocked', 'blocked', 'done', 'done', 'done', 'done'])
    assert.equal(view.tasks[0].id, ids.active, 'the P0 open task never jumps ahead of active work')
    assert.equal(byId[ids.blockedActual].status, 'blocked')
    assert.equal(byId[ids.blockedByDep].status, 'open', 'ledger status stays open; only its visual group and label reflect the dependency blocker')
    assert.equal(byId[ids.blockedByDep].group, 'blocked')
    assert.equal(byId[ids.blockedByDep].statusLabel, '阻塞')
    assert.equal(byId[ids.active].statusLabel, '进行中')
    assert.equal(byId[ids.plannedOpen].statusLabel, '待开始')
    const enView = await buildProgressView(root, CONFIG, { projectId: 'prj_order', reclaim: { enabled: false }, lang: 'en' })
    const enById = Object.fromEntries(enView.tasks.map((task) => [task.id, task]))
    assert.equal(enById[ids.plannedOpen].statusLabel, 'Not started', 'English progress uses the same open-work term as task detail')
    assert.equal(enById[ids.active].statusLabel, 'In progress')
    assert.deepEqual(
      view.tasks.filter((task) => task.group === 'done').map((task) => [task.id, task.historicalDone]),
      [[ids.recentDone, false], [ids.tieDone, false], [ids.oldDoneNew, true], [ids.oldDoneOld, true]],
      'current completions stay visible newest-first; strictly earlier completions are flagged in newest-first order',
    )
    assert.equal(byId[ids.tieDone].historicalDone, false, 'doneAt equal to the start is not before it')
    assert.equal(byId[ids.recentDone].doneEvidence, 'recentDone 已完成')
    assert.equal(view.summary.doing, 1)
    assert.equal(view.summary.staleDoing, 0)
    assert.equal(view.summary.recentDone, 2)
    assert.equal(view.summary.historicalDone, 2)
    assert.equal(view.tasks.filter((task) => task.historicalDone).every((task) => task.group === 'done'), true, 'only completed history is folded')

    // With no task ever started, every completed task is historical; nothing
    // is folded just for being open/blocked or for having no completion time.
    const noStarts = {
      board: { tasks: [
        { id: 'T-1', status: 'done', doneAt: '2026-01-01T00:00:00.000Z', claimedAt: null },
        { id: 'T-2', status: 'blocked', claimedAt: null },
        { id: 'T-3', status: 'open', effectiveStatus: 'blocked', claimedAt: null },
      ] },
    }
    assert.equal(isHistoricalDone(noStarts.board.tasks[0], null), true)
    assert.equal(isHistoricalDone(noStarts.board.tasks[1], null), false)
    assert.equal(isHistoricalDone(noStarts.board.tasks[2], null), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the projection aggregates task decisions newest-first with their task identity', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-decisions-'))
  try {
    const a = await act(root, CONFIG, { action: 'create', title: '决策任务甲', priority: 'P1', by: 't' }, 't')
    const b = await act(root, CONFIG, { action: 'create', title: '决策任务乙', priority: 'P2', by: 't' }, 't')
    await act(root, CONFIG, { action: 'context_decision', id: a.task.id, text: '决策一', by: 't' }, 't')
    await act(root, CONFIG, { action: 'context_decision', id: b.task.id, text: '决策二', by: 'u' }, 't')
    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_test' })
    assert.equal(view.decisions.length, 2)
    assert.ok(view.decisions[0].at >= view.decisions[1].at, 'newest decision first')
    assert.deepEqual(view.decisions.map((entry) => entry.taskId).sort(), [a.task.id, b.task.id].sort())
    const first = view.decisions.find((entry) => entry.taskId === a.task.id)
    assert.equal(first.text, '决策一')
    assert.equal(first.by, 't')
    assert.equal(first.taskTitle, '决策任务甲')
    assert.equal(first.summary, '决策一', 'the collapsed line carries the first-sentence summary')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('milestone projection exposes planned/acceptanceCount/awaitingAcceptance for the timeline split', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-progress-ms-'))
  try {
    execFileSync('git', ['init', '--quiet', '--initial-branch=feat/ms', root], { windowsHide: true })
    // org v2: milestones hang on a version, and creation hard-gates on
    // --description (目标) + --deliverable (交付物); tasks attach directly to
    // milestones (the stage layer is retired, 2026-12-28).
    await act(root, CONFIG, { action: 'version_create', code: 'v1.0.0', name: '测试版本', description: '目标/范围/验收口径', activate: true, by: 'Tester' }, 'Tester', { cwd: root })
    const planned = await act(root, CONFIG, { action: 'milestone_create', name: '计划里程碑', description: '目标与范围', deliverable: '可验收交付物', acceptanceCriteria: ['标准一'], by: 'Tester' }, 'Tester', { cwd: root })
    const plannedCode = planned.milestone.code
    const plain = await act(root, CONFIG, { action: 'milestone_create', name: '工作分组', description: '目标', deliverable: '占位交付物', by: 'Tester' }, 'Tester', { cwd: root })
    const plainCode = plain.milestone.code
    // The work-group case (planned=false) now needs an explicit update: the
    // creation gate always supplies a deliverable, so clearing it is the only
    // way to land on 「无标准/交付物/依赖 → 工作分组」 under org v2.
    await act(root, CONFIG, { action: 'milestone_update', code: plainCode, deliverable: '', by: 'Tester' }, 'Tester', { cwd: root })

    const taskCreated = await act(root, CONFIG, { action: 'create', title: '唯一任务', milestoneCode: plannedCode, by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'start', id: taskCreated.task.id, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'done', id: taskCreated.task.id, evidence: '交付了', version: 'v1', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })

    await act(root, CONFIG, { action: 'create', title: '随手任务', milestoneCode: plainCode, by: 'Tester' }, 'Tester', { cwd: root })

    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_ms' })
    const plannedEntry = view.milestones.find((entry) => entry.code === plannedCode)
    const plainEntry = view.milestones.find((entry) => entry.code === plainCode)
    assert.equal(plannedEntry.planned, true, 'criteria make it a planned checkpoint')
    assert.equal(plannedEntry.acceptanceCount, 1)
    assert.equal(plannedEntry.awaitingAcceptance, true, 'all tasks done but still active')
    assert.equal(plainEntry.planned, false, 'no criteria/deliverable/dependencies → work group')
    assert.equal(plainEntry.acceptanceCount, 0)
    assert.equal(plainEntry.awaitingAcceptance, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('awaitingDecision derives clickable options for card-less blocked tasks', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-progress-dd-'))
  try {
    execFileSync('git', ['init', '--quiet', '--initial-branch=feat/dd', root], { windowsHide: true })
    const blockTask = async (title, reason) => {
      const created = await act(root, CONFIG, { action: 'create', title, by: 'Tester' }, 'Tester', { cwd: root })
      const id = created.task.id
      await act(root, CONFIG, { action: 'start', id, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
      await act(root, CONFIG, { action: 'block', id, reason, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
      return id
    }
    const lettered = await blockTask('甲乙方案待拍板', '待老板拍板收口方式：A) 执行验收 smoke 后关闭；B) 按现有证据关闭【推荐：B】')
    const vsList = await blockTask('模型来源待拍板', '待老板拍板视觉模型来源（通义X vs 本地Y vs 降级Z）并批准生产变更')
    const plain = await blockTask('等客户确认', '待老板拍板：等客户书面确认口径')
    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_dd' })
    const byId = Object.fromEntries(view.awaitingDecision.map((item) => [item.id, item]))
    assert.equal(byId[lettered].derivedOptions.length, 2)
    assert.match(byId[lettered].derivedOptions[0].sendText, /执行验收 smoke 后关闭/)
    assert.equal(byId[lettered].derivedOptions[0].label.startsWith('A)'), true)
    assert.equal(byId[lettered].derivedOptions[1].recommended, true, '【推荐：B】marks the second option')
    assert.equal(byId[lettered].derivedOptions[0].recommended, false)
    assert.equal(byId[vsList].derivedOptions.length, 3, 'parenthesized vs-list yields three options')
    assert.match(byId[vsList].derivedOptions[1].sendText, /本地Y/)
    assert.deepEqual(byId[plain].derivedOptions, [], 'unparseable reason yields no derived options; page falls back to generic chips')
    assert.deepEqual(byId[lettered].options, [], 'card options stay empty when no decision card was written')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
