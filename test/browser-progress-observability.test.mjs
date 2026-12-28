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

test('real browser: live progress shows current write-back and recently completed tasks even when a newer start folds them as history', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-observability')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    run(['version', 'create', 'v1.0.0', '--name', '可观测性验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '可观测性验收', '--description', '进度可观测性验收', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const create = (title, priority = 'P2') => run(['create', '--title', title, '--priority', priority, '--milestone', milestone.code]).task.id
    const ids = {
      active: create('正在交付可观测性', 'P1'),
      doneA: create('刚完成：当前进展卡片'),
      doneB: create('本轮并行完成的收尾'),
      doneC: create('继续完成的观测接线'),
      oldHistorical: create('新任务开工前完成但刚刚仍在窗口内'),
      doneD: create('较早完成的交付检查'),
      doneE: create('窗口内第六项近期完成'),
      staleOld: create('超过观察窗口的历史完成'),
      noTime: create('缺少完成时间的记录'),
      ready: create('下一步待开始的验收', 'P0'),
    }
    const progress = '已接入当前进展与近期完成，正在等待实时刷新验证'
    run(['start', ids.active], 'start active')
    run(['note', 'progress', ids.active, progress], 'progress active')
    const doneTasks = [
      ['doneA', 'v-obs-a', '近期完成证据甲：页面展示当前进展'],
      ['doneB', 'v-obs-b', '近期完成证据乙：新开工不隐藏刚完成'],
      ['doneC', 'v-obs-c', '近期完成证据丙：完成时间倒序'],
      ['oldHistorical', 'v-obs-old', '近期完成证据丁：已被折叠为历史但在近 24 小时内'],
      ['doneD', 'v-obs-d', '近期完成证据戊：完成版本与证据可见'],
      ['doneE', 'v-obs-e', '近期完成证据己：默认收在其余条目中'],
      ['staleOld', 'v-obs-stale', '超出 24 小时窗口的证据'],
      ['noTime', 'v-obs-notime', '没有完成时间的证据'],
    ]
    for (const [key, version, evidence] of doneTasks) {
      run(['start', ids[key]], `start ${key}`)
      run(['done', ids[key], '--version', version, '--evidence', evidence], `done ${key}`)
    }

    const now = Date.now()
    const iso = (ms) => new Date(ms).toISOString()
    const minutesAgo = (minutes) => iso(now - minutes * 60 * 1000)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    await storeFor(root, CONFIG).mutate('observability_fixture_times', 'tester', (board) => {
      const set = (key, patch) => Object.assign(board.tasks.find((task) => task.id === ids[key]), patch)
      const completed = (key, claimedMinutesAgo, doneMinutesAgo) => set(key, {
        claimedAt: minutesAgo(claimedMinutesAgo),
        doneAt: minutesAgo(doneMinutesAgo),
        statusChangedAt: minutesAgo(doneMinutesAgo),
        updatedAt: minutesAgo(doneMinutesAgo),
      })
      set('active', { claimedAt: minutesAgo(15), statusChangedAt: minutesAgo(15), updatedAt: minutesAgo(1) })
      completed('doneA', 40, 2)
      completed('doneB', 35, 8)
      completed('doneC', 30, 14)
      completed('oldHistorical', 45, 17)
      completed('doneD', 50, 22)
      completed('doneE', 80, 60)
      completed('staleOld', 26 * 60, 25 * 60)
      // The store merges patches, so model an unusable timestamp explicitly:
      // the recent list must neither guess a time nor include it.
      set('noTime', { claimedAt: minutesAgo(70), doneAt: 'invalid-timestamp', statusChangedAt: minutesAgo(70), updatedAt: minutesAgo(70) })
      return { changedTasks: Object.values(ids) }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`

    // The projection keeps its existing historicalDone flag; the new recent
    // list is what restores just-finished work to the visible observation surface.
    const projected = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    const byId = Object.fromEntries(projected.tasks.map((task) => [task.id, task]))
    assert.equal(byId[ids.oldHistorical].historicalDone, true, 'fixture: completed before the latest start')
    assert.equal(byId[ids.doneE].historicalDone, true, 'fixture: older completion stays historical in the legacy classification')
    assert.equal(byId[ids.doneA].historicalDone, false)
    assert.ok(projected.summary.recentDone < 6, 'legacy summary folds some completions that the wall-clock recent list keeps visible')

    browser = await launchBrowser({ width: 880, height: 886, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 886)
    const shots = process.env.PTASK_SCREENSHOT_DIR
    if (shots) await mkdir(shots, { recursive: true })
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.sec-now')", { label: 'progress overview rendered' })

    const snapshot = () => page.evaluate(`(() => {
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      const done = [...document.querySelectorAll('a.done-row')].map((node) => ({
        id: node.querySelector('.t-id')?.textContent || '',
        title: node.querySelector('.done-title')?.textContent || '',
        when: node.querySelector('.done-when')?.textContent || '',
        version: node.querySelector('.done-version')?.textContent || '',
        evidence: node.querySelector('.done-evidence')?.textContent || '',
        href: node.getAttribute('href') || '',
        target: node.getAttribute('target') || '',
      }));
      return {
        sections: text('.sec-title'),
        concl: text('.concl-list li'),
        ctx: document.querySelector('#ctxMeta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        now: text('a.now-row'),
        done,
        more: document.querySelector('.sec-recent .done-more') ? {
          text: document.querySelector('.sec-recent .done-more').innerText.trim(),
          expanded: document.querySelector('.sec-recent .done-more').getAttribute('aria-expanded'),
        } : null,
        hint: document.querySelector('.sec-recent .sec-hint')?.textContent || '',
        nextSection: !!document.querySelector('.view-panel .sec-next'),
        nextIds: [...document.querySelectorAll('.view-panel .sec-next a.next-row .t-id')].map((node) => node.textContent),
        feedSection: !!document.querySelector('.sec-progress-feed'),
        feedItems: document.querySelectorAll('.sec-progress-feed .pf-item').length,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)

    let view = await snapshot()
    const sectionOrder = ['当前版本驾驶舱', '正在做', '接下来', '近期完成']
    for (const name of sectionOrder) assert.ok(view.sections.includes(name), `overview contains ${name}`)
    const sectionIndexes = sectionOrder.map((name) => view.sections.indexOf(name))
    assert.ok(sectionIndexes.every((value, index) => index === 0 || sectionIndexes[index - 1] < value), 'overview order is current-version cockpit → current work → ready queue → recent completions')
    assert.equal(view.nextSection, true, 'overview owns the ready-task queue now that milestones are summary-only')
    assert.equal(view.sections.includes('接下来'), true, 'Up next appears in overview')
    assert.deepEqual(view.nextIds, [ids.ready], 'the ready task is listed in Up next, not inside a milestone card')
    assert.deepEqual(view.concl, [], 'the duplicate conclusion card is removed; recent completions appear once in 近期完成')
    assert.match(view.ctx, /最近写回 (刚刚|\d+ 分钟前|\d+ 小时前|\d{2}:\d{2})/, 'observation surface shows when the project last wrote back')
    assert.equal(view.now.length, 1)
    assert.match(view.now[0], new RegExp(ids.active))
    assert.ok(view.now[0].includes(progress), 'the active card shows the latest deliberate progress text')
    assert.match(view.now[0], /最新写回/, 'per-task label renamed so 最新进展 names only the timeline module (T-0409)')
    assert.match(view.now[0], /负责人 tester/)
    assert.match(view.now[0], /更新|刚刚|分钟前|小时前|天前|\d{2}:\d{2}/, 'the active card shows freshness for its latest write-back')
    assert.ok(view.feedSection, 'the 最新进展 timeline header exists')
    assert.equal(view.feedItems, 0, '最新进展 is collapsed by default to avoid duplicating the action cards')
    await page.click('.pf-toggle')
    await page.waitFor("document.querySelectorAll('.sec-progress-feed .pf-item').length >= 1", { label: 'latest progress expands on demand' })
    view = await snapshot()
    assert.ok(view.feedItems >= 1, 'the 最新进展 timeline renders writebacks when expanded')

    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.sec-recent .done-list')", { label: 'recent completions in the merged overview' })
    view = await snapshot()
    assert.equal(view.hint, '近 24 小时 · 6 项', 'six completions fall inside the wall-clock window')
    assert.equal(view.done.length, 5, 'first five recent completions are visible without interaction')
    assert.deepEqual(view.done.map((item) => item.id), [ids.doneA, ids.doneB, ids.doneC, ids.oldHistorical, ids.doneD], 'newest completion first, independent of the legacy historical fold')
    assert.equal(view.done[0].title, '刚完成：当前进展卡片')
    assert.equal(view.done[0].version, 'v1.0.0', 'recent completion shows its owning version number')
    assert.equal(view.done[0].evidence, '近期完成证据甲：页面展示当前进展')
    assert.match(view.done[0].when, /刚刚|分钟前/, 'completion time is shown as recency')
    assert.ok(view.done.every((item) => item.target === '_blank' && item.href.includes('/detail?id=') && item.href.endsWith('#' + item.id)), 'each completed row is a detail deep link')
    assert.ok(view.done.some((item) => item.id === ids.oldHistorical), 'a completion folded as history still appears when it is recent in wall-clock time')
    assert.equal(view.done.some((item) => item.id === ids.staleOld), false, 'completion older than the observation window is excluded')
    assert.equal(view.done.some((item) => item.id === ids.noTime), false, 'a missing completion timestamp is not guessed into the recent list')
    assert.equal(view.done.some((item) => item.id === ids.active), false, 'active work is never listed as completed')
    assert.deepEqual(view.more, { text: '其余 1 条', expanded: 'false' })
    assert.ok(view.overflow <= 0, 'wide right-sidebar layout has no horizontal overflow')
    if (shots) await page.screenshot(path.join(shots, 'progress-observability-880.png'))

    await page.click('.sec-recent .done-more')
    await page.waitFor("document.querySelectorAll('.sec-recent a.done-row').length === 6 && document.querySelector('.sec-recent .done-more')?.getAttribute('aria-expanded') === 'true'", { label: 'expand remaining recent completions' })
    view = await snapshot()
    assert.deepEqual(view.done.map((item) => item.id), [ids.doneA, ids.doneB, ids.doneC, ids.oldHistorical, ids.doneD, ids.doneE], 'expanded list keeps completion-time order')
    assert.deepEqual(view.more, { text: '收起', expanded: 'true' })
    await page.click('.sec-recent .done-more')
    await page.waitFor("document.querySelectorAll('.sec-recent a.done-row').length === 5 && document.querySelector('.sec-recent .done-more')?.getAttribute('aria-expanded') === 'false'", { label: 'collapse recent completions' })

    // The page must stay observant while it is open: a new progress note and
    // a newly completed task appear through polling, without a reload.
    const liveProgress = '实时写回：当前进展无需刷新即可看到'
    run(['note', 'progress', ids.active, liveProgress], 'live progress update')
    await page.click('#viewTab-overview')
    await page.waitFor(`document.querySelector('a.now-row')?.innerText.includes(${JSON.stringify(liveProgress)})`, { label: 'live progress refresh', timeout: 9000 })
    run(['start', ids.ready], 'start ready')
    run(['done', ids.ready, '--version', 'v-live', '--evidence', '实时完成证据：观测列表自动刷新'], 'done ready')
    await page.waitFor(`(() => { const first = document.querySelector('a.done-row'); return !!first && first.querySelector('.t-id')?.textContent === ${JSON.stringify(ids.ready)} && first.innerText.includes('实时完成证据') && first.innerText.includes('v1.0.0'); })()`, { label: 'newly completed task enters recent list', timeout: 9000 })
    view = await snapshot()
    assert.equal(view.done[0].id, ids.ready, 'a task completed while watching becomes the newest recent completion')
    assert.match(view.done[0].when, /刚刚|分钟前/)
    assert.equal(view.hint, '近 24 小时 · 7 项')
    if (shots) await page.screenshot(path.join(shots, 'progress-observability-live-880.png'))

    await page.setViewport(420, 900)
    await new Promise((resolve) => setTimeout(resolve, 120))
    view = await snapshot()
    assert.ok(view.overflow <= 0, 'narrow right-sidebar layout has no horizontal overflow')
    if (shots) await page.screenshot(path.join(shots, 'progress-observability-420.png'))
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
