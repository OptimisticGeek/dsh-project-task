import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const ALICE_MAIN = 'session-aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const EMPTY_SESSION = 'session-eeeeeeee-5555-4555-8555-eeeeeeeeeeee'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('real browser: an empty session link widens scope once, explains why, and honours later manual filters', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  const previousSession = process.env.DSH_SESSION_ID
  try {
    const root = await initProject(world, 'browser-progress-fallback')
    const runAs = (actor, session, args, label) => {
      if (session === undefined) delete process.env.DSH_SESSION_ID
      else process.env.DSH_SESSION_ID = session
      try {
        return json(runCli(world, root, [...args, '--by', actor, '--json']), label || args.join(' '))
      } finally {
        if (previousSession === undefined) delete process.env.DSH_SESSION_ID
        else process.env.DSH_SESSION_ID = previousSession
      }
    }
    const mine = runAs('Alice', ALICE_MAIN, ['create', '--title', '当前会话正在做的任务', '--priority', 'P0'], 'create mine').task
    runAs('Alice', ALICE_MAIN, ['start', mine.id], 'start mine')
    runAs('Alice', ALICE_MAIN, ['note', 'progress', mine.id, '已完成首轮验证。'], 'progress mine')
    const other = runAs('Bob', 'session-bbbbbbbb-3333-4333-8333-bbbbbbbbbbbb', ['create', '--title', '其他会话的可认领任务', '--priority', 'P1'], 'create other').task

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const base = `http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 880, height: 1000, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 1000)

    const snapshot = () => page.evaluate(`(() => ({
      session: { checked: document.querySelector('#onlySession').checked, disabled: document.querySelector('#onlySession').disabled },
      executor: { checked: document.querySelector('#onlyExecutor').checked, disabled: document.querySelector('#onlyExecutor').disabled },
      notice: document.querySelector('#scopeNotice')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      noticeRole: document.querySelector('#scopeNotice')?.getAttribute('role') || null,
      noticeLive: document.querySelector('#scopeNotice')?.getAttribute('aria-live') || null,
      empty: document.querySelector('.empty')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      fig: document.querySelector('.hero-fig')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      doing: [...document.querySelectorAll('.view-panel a.now-row .t-id')].map(n => n.textContent),
      next: [...document.querySelectorAll('.view-panel a.next-row .t-id')].map(n => n.textContent),
      bodyText: document.body.innerText,
      links: [...document.querySelectorAll('#viewPanel a[target="_blank"]')].map(a => a.getAttribute('href')),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))()`)

    // 1. A session with no created/owned tasks: onlySession is turned off
    // automatically, the full project appears, and the notice explains both.
    await page.goto(`${base}&session=${encodeURIComponent(EMPTY_SESSION)}`)
    await page.waitFor("document.querySelector('.hero') && document.querySelector('#viewPanel')", { label: 'fallback rendering' })
    let s = await snapshot()
    assert.deepEqual(s.session, { checked: false, disabled: false })
    assert.deepEqual(s.executor, { checked: false, disabled: true })
    assert.equal(s.doing.includes(mine.id), true, 'full project doing task visible after fallback')
    assert.match(s.counts, /1 待开始/, 'other session claimable task is counted in the widened project scope')
    assert.match(s.notice, /当前会话暂无任务/)
    assert.match(s.notice, /已显示全项目/)
    assert.match(s.notice, /当前显示：全项目/)
    assert.equal(s.noticeRole, 'status')
    assert.equal(s.noticeLive, 'polite')
    assert.equal(s.empty, '')
    assert.equal(s.overflow, 0)
    assert.ok(s.links.length > 0 && s.links.every((href) => href.includes('onlySession=0')), 'detail links keep the widened scope')
    assert.equal(s.bodyText.includes('当前范围暂无任务'), false, 'non-empty fallback does not say empty')

    // Polling keeps the fallback decision and its explanation.
    await sleep(3400)
    const later = await snapshot()
    assert.deepEqual(later.session, { checked: false, disabled: false })
    assert.equal(later.notice, s.notice, 'silent refresh keeps the fallback notice')
    assert.equal(later.doing.includes(mine.id), true)

    // 2. A manual re-check is respected: no second auto fallback, ordered guidance shown.
    await page.click('#onlySession')
    await page.waitFor("document.querySelector('.empty')", { label: 'manual empty scope' })
    s = await snapshot()
    assert.deepEqual(s.session, { checked: true, disabled: false })
    assert.equal(s.notice, '', 'manual filter change clears the automatic notice')
    assert.match(s.empty, /当前会话暂无推进记录/)
    assert.match(s.empty, /取消勾选「仅当前会话」可查看整个项目/)
    assert.match(s.fig, /当前范围暂无任务/)
    assert.equal(s.fig.includes('尚无任务'), false, 'filtered empty state is not presented as a project without tasks')
    await sleep(3400)
    s = await snapshot()
    assert.deepEqual(s.session, { checked: true, disabled: false }, 'polling never overrides a manual filter')
    assert.match(s.empty, /取消勾选「仅当前会话」/)

    // 3. A session with actual work opens unchanged and shows no fallback notice.
    await page.goto(`${base}&session=${encodeURIComponent(ALICE_MAIN)}`)
    await page.waitFor("document.querySelector('.hero') && document.querySelector('#viewPanel')", { label: 'active session rendering' })
    s = await snapshot()
    assert.deepEqual(s.session, { checked: true, disabled: false })
    assert.deepEqual(s.executor, { checked: true, disabled: false })
    assert.equal(s.notice, '')
    assert.equal(s.doing.includes(mine.id), true)
    assert.match(s.counts, /1 进行中 0 待开始/, 'other-session task stays outside the default current-session view')
    assert.match(s.fig, /已完成/)
    assert.equal(s.overflow, 0)
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    if (previousSession === undefined) delete process.env.DSH_SESSION_ID
    else process.env.DSH_SESSION_ID = previousSession
    await cleanupWorld(world)
  }
})
