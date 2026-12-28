import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { testEnv } from '../test-support/home.mjs'
import { act } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { buildProgressView } from '../lib/progress-data.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false }, reclaim: { enabled: false } })
const SESSION_A = 'session-aaaaaaaa6666-6666-6666-6666-666666666666'

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-now-next-'))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('progress projection exposes holder@session, latest progress and ready tasks for default-milestone inbox', async () => {
  await withRoot(async (root) => {
    const doing = await act(root, CONFIG, { action: 'create', title: '正在做的进度页优化', priority: 'P1', by: 'alice', holder: 'alice', session: SESSION_A }, 'alice')
    await act(root, CONFIG, { action: 'start', id: doing.task.id, by: 'alice', session: SESSION_A }, 'alice')
    await act(root, CONFIG, { action: 'context_progress', id: doing.task.id, text: '已在改进度页：正在做/接下来两段', by: 'alice', session: SESSION_A }, 'alice')
    const openLow = await act(root, CONFIG, { action: 'create', title: '后续低优先级任务', priority: 'P2', by: 'alice' }, 'alice')
    const openHigh = await act(root, CONFIG, { action: 'create', title: '后续高优先级任务', priority: 'P0', by: 'alice' }, 'alice')

    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_test' })
    const doingView = view.tasks.find((task) => task.id === doing.task.id)
    assert.equal(doingView.group, 'doing')
    assert.equal(doingView.holderSession, SESSION_A)
    assert.equal(doingView.holderSessionShort, 'aaaaaaaa')
    assert.equal(doingView.holderLabel, 'alice@aaaaaaaa')
    assert.match(doingView.progressText, /正在做\/接下来/)
    assert.ok(doingView.latestUpdate && doingView.latestUpdate.text, 'latest deliberate update is projected')
    assert.equal(doingView.milestoneCode, 'default', 'inbox tasks stay in default milestone')

    const ready = view.tasks.filter((task) => task.group === 'open' && task.effectiveStatus === 'open')
    assert.deepEqual(new Set(ready.map((task) => task.id)), new Set([openLow.task.id, openHigh.task.id]))
    assert.equal(ready.find((task) => task.id === openHigh.task.id).priority, 'P0')
  })
})

test('progress page merges 进度 into 总览 and isolates 需求池: action queues and delivery progress live once, with overview/versions/pool/coordination/decision/branches perspectives', () => {
  const js = readFileSync(new URL('../templates/progress.js', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../templates/progress.css', import.meta.url), 'utf8')
  const detailJs = readFileSync(new URL('../templates/detail.js', import.meta.url), 'utf8')
  assert.match(js, /function renderOverview\(c\)/)
  const overviewBody = js.match(/function renderOverview\(c\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.ok(overviewBody.includes('renderDoing(c)'), 'overview still renders Doing now')
  assert.ok(overviewBody.includes('renderNext(c)'), 'overview owns the ready queue now that milestones no longer embed tasks')
  assert.ok(overviewBody.includes('renderOverviewDashboard(c)'), 'the current-version cockpit leads the overview')
  assert.equal(overviewBody.includes('renderMilestones(c)'), false, 'the duplicated version milestone list is gone from 总览 (版本页 owns it)')
  assert.ok(overviewBody.includes('renderRecentDone(c)'), 'recent completions are merged into 总览')
  assert.ok(overviewBody.includes('renderProgressFeed(c)'), 'latest progress is still available as a collapsed section')
  assert.ok(!overviewBody.includes('renderConcl(c)'), 'the duplicate conclusion card is removed')
  assert.ok(!overviewBody.includes('renderBranchPanel(c)'), 'branch panel stays in its own 分支 tab')
  assert.equal(/function renderProgress\(c\)/.test(js), false, 'the standalone 进度 renderer is removed after the merge')
  const poolBody = js.match(/function renderPool\(c\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.ok(poolBody.includes('c.poolTasks'), '需求池 tab renders only demand-pool tasks')
  const branchesBody = js.match(/function renderBranches\(c\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.ok(branchesBody.includes('renderBranchPanel(c)'), 'branches view owns the branch panel')
  const decisionBody = js.match(/function renderDecision\(c\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.ok(decisionBody.includes('renderAwaitingDecision(c)'), 'decision view owns the awaiting-decision panel')
  assert.equal(overviewBody.includes("'handoff'"), false, 'overview keeps the Up next wording')
  const coordinationBody = js.match(/function renderCoordination\(c\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.ok(coordinationBody.includes("renderNext(c, 'handoff')"), 'coordination frames ready tasks as work to pick up')
  assert.equal(coordinationBody.includes('renderBranchPanel'), false, 'branch status is not repeated in coordination')
  const viewsBody = js.match(/var VIEWS = \[([\s\S]*?)\n  \]/)?.[1] || ''
  assert.deepEqual([...viewsBody.matchAll(/key: '([^']+)'/g)].map((match) => match[1]), ['overview', 'versions', 'pool', 'coordination', 'decision', 'branches'])
  assert.equal(/function render(?:Outcome|Delivery|Execution)\(/.test(js), false, 'overlapping perspective renderers were removed')
  // 总览驾驶舱：四张图形卡（发版就绪度、燃尽图、里程碑推进、待处理与风险），数据来自当前版本；不含重复的版本里程碑折叠列表。
  const dashboardBody = js.match(/function renderOverviewDashboard\(c\) \{([\s\S]*?)\n  \}/)?.[1] || ''
  assert.ok(dashboardBody.includes('renderOvReady(c, v)') && dashboardBody.includes('renderOvBurndown(c, v, versionLeaves)'), 'cockpit carries release readiness and the burndown chart')
  assert.ok(dashboardBody.includes('renderOvMilestones(c, v, msItems)') && dashboardBody.includes('renderOvAttention(c, v, versionLeaves, msItems)'), 'cockpit carries milestone progress and risk cards')
  assert.equal(/renderOvStatus|renderOvTrend/.test(js), false, 'task mix and old delivery trend renderers are removed')
  assert.ok(/function overviewCurrentVersion\(c\)/.test(js), 'cockpit data is scoped to the current version')
  assert.equal(/window\.PtaskCharts/.test(js), false, 'overview charts use in-page SVG (shared primitives remain for the detail page)')
  assert.equal(/function renderMilestones\(c\)/.test(js), false, 'legacy milestone list renderer is removed from the overview page')
  // 完整任务与文档只在版本页的里程碑折叠卡片里展开。
  assert.ok(/function versionTaskRow\(task\)/.test(js) && /make\('div', 'ver-ms__body'\)/.test(js), 'version page milestone cards expand into tasks and documents')
  assert.match(js, /'正在做': 'Doing now'/)
  assert.match(js, /'接下来': 'Up next'/)
  assert.match(js, /ownerBadge\(task\)/)
  assert.match(js, /c\.ready\[0\]/)
  assert.match(js, /var ready = leaves\.filter/)
  assert.match(css, /a\.now-row/)
  assert.match(css, /a\.next-row/)
  assert.match(detailJs, /task\.holderLabel \|\| task\.holder/)
  assert.match(detailJs, /scope-task__owner', task\.holderLabel \|\| task\.holder/)
})
