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

test('real browser: live progress orders doing → open → blocked → done, folds historical completions by default, and keeps disclosure state across polling', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const milestone = run(['milestone', 'create', '--name', '实时看板验收', '--stages', '交付验证'], 'milestone create').milestone
    const listed = run(['milestone', 'list'], 'milestone list')
    const stage = listed.stages.find((item) => item.milestoneCode === milestone.code)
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
      ids[key] = run(['create', '--title', title, '--priority', priority, '--stage', stage.code]).task.id
    }
    run(['task', 'dep', 'add', ids.blockedByDep, '--blocked-by', ids.depBlocker], 'dep add')
    run(['start', ids.active], 'start active')
    run(['note', 'progress', ids.active, '正在验证状态顺序与历史收起'])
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
      return { changedTasks: Object.values(ids) }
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
    await page.waitFor("document.querySelector('.counts')", { label: 'progress rendered' })

    const snapshot = () => page.evaluate(`(() => {
      const counts = document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '';
      return {
        counts,
        milestoneClass: document.querySelector('.mrow')?.className || '',
        rows: [...document.querySelectorAll('a.trow')].map((n) => n.getAttribute('href')),
        moreText: document.querySelector('.mbody .list-more')?.textContent || '',
        moreExpanded: document.querySelector('.mbody .list-more')?.getAttribute('aria-expanded') || '',
        moreControls: document.querySelector('.mbody .list-more')?.getAttribute('aria-controls') || '',
        toggleAria: document.querySelector('.mtoggle')?.getAttribute('aria-expanded'),
        concl: document.body.innerText.includes('卡在哪'),
        forbiddenCopy: /绑定分支|错分支|未绑定分支|branchMismatch/.test(document.body.innerText),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)

    let view = await snapshot()
    assert.match(view.counts, /1 进行中/, 'the doing group is counted first')
    assert.match(view.counts, /2 待开始/)
    assert.match(view.counts, /2 阻塞/, 'dependency-blocked work reads as blocked')
    assert.match(view.counts, /3 已完成/)
    assert.match(view.milestoneClass, /mrow--blocked/, 'milestone status is derived from its tasks (has blocked)')
    assert.equal(view.concl, true, 'the conclusion answers 卡在哪')
    assert.equal(view.rows.length, 5, 'an expanded milestone shows at most five tasks before More')
    const firstFiveRanks = view.rows.map((href) => ({ [ids.active]: 0, [ids.depBlocker]: 1, [ids.plannedOpen]: 1, [ids.blockedByDep]: 2, [ids.blockedActual]: 2 })[href.split('#')[1]])
    assert.deepEqual(firstFiveRanks, [0, 1, 1, 2, 2], 'the first five milestone tasks are ordered doing → open → blocked; done comes last and is capped by five')
    assert.equal(view.moreText, '更多任务（余 3 条）')
    assert.equal(view.moreExpanded, 'false')
    assert.match(view.moreControls, /-tasks$/)
    assert.equal(view.toggleAria, 'true')
    assert.ok(view.rows[0].endsWith('#' + ids.active), 'the doing task leads the active list')
    assert.ok(view.overflow <= 0, 'narrow right-sidebar layout has no horizontal overflow')
    assert.equal(view.forbiddenCopy, false, 'no branch-binding warning or unbound-branch noise appears')

    await page.click('.mbody .list-more')
    await page.waitFor("document.querySelectorAll('a.trow').length === 8 && document.querySelector('.mbody .list-more')?.getAttribute('aria-expanded') === 'true'", { label: 'More tasks reveals the full list including completed work' })
    view = await snapshot()
    assert.equal(view.moreText, '收起任务')
    for (const key of ['active', 'recentDone', 'oldDoneNew', 'oldDoneOld', 'plannedOpen', 'depBlocker', 'blockedByDep', 'blockedActual']) {
      assert.ok(view.rows.some((href) => href.endsWith('#' + ids[key])), `fully expanded milestone keeps ${key} visible, including completed tasks`)
    }

    // A committed progress update must not reset the list back to five or collapse the milestone.
    run(['note', 'progress', ids.active, '轮询刷新后仍保留展开状态'], 'new progress for active task')
    await page.waitFor("document.querySelector('.mtoggle')?.getAttribute('aria-expanded') === 'true' && document.querySelectorAll('a.trow').length === 8 && document.querySelector('.mbody .list-more')?.getAttribute('aria-expanded') === 'true'", { label: 'expanded task list survives silent refresh', timeout: 9000 })

    await page.click('.mbody .list-more')
    await page.waitFor("document.querySelectorAll('a.trow').length === 5 && document.querySelector('.mbody .list-more')?.getAttribute('aria-expanded') === 'false' && document.querySelector('.mbody .list-more')?.textContent === '更多任务（余 3 条）'", { label: 'Show fewer tasks collapses back to five' })

    await page.click('.mtoggle')
    await page.waitFor("document.querySelectorAll('a.trow').length === 0 && document.querySelector('.mtoggle')?.getAttribute('aria-expanded') === 'false'", { label: 'collapse on demand' })

    await page.click('.mtoggle')
    await page.waitFor("document.querySelectorAll('a.trow').length === 5 && document.querySelector('.mtoggle')?.getAttribute('aria-expanded') === 'true'", { label: 're-expand starts from the first five tasks again' })
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
