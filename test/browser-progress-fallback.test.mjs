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

test('real browser: session links never hide project progress by default; manual 仅当前会话 filtering remains explicit', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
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
    runAs('Alice', ALICE_MAIN, ['version', 'create', 'v1.0.0', '--name', '全项目视图验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = runAs('Alice', ALICE_MAIN, ['milestone', 'create', '--name', '全项目视图', '--description', '全项目视图验收', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const mine = runAs('Alice', ALICE_MAIN, ['create', '--title', '当前会话正在做的任务', '--priority', 'P0', '--milestone', milestone.code], 'create mine').task
    runAs('Alice', ALICE_MAIN, ['start', mine.id], 'start mine')
    runAs('Alice', ALICE_MAIN, ['note', 'progress', mine.id, '已完成首轮验证。'], 'progress mine')
    const other = runAs('Bob', 'session-bbbbbbbb-3333-4333-8333-bbbbbbbbbbbb', ['create', '--title', '其他会话的可认领任务', '--priority', 'P1', '--milestone', milestone.code], 'create other').task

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
      notice: document.querySelector('#scopeNotice')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      executor: Boolean(document.querySelector('#onlyExecutor') || document.querySelector('#executorToggle')),
      bodyText: document.body.innerText,
      fig: document.querySelector('.hero-fig')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      doing: [...document.querySelectorAll('.view-panel a.now-row .t-id')].map(n => n.textContent),
      next: [...document.querySelectorAll('.view-panel a.next-row .t-id')].map(n => n.textContent),
      emptyNote: document.querySelector('.sec-overview-empty')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      links: [...document.querySelectorAll('#viewPanel a[target="_blank"]')].map(a => a.getAttribute('href')),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))()`)

    // 1. A session with no matching tasks still opens on the whole project:
    // onlySession is unchecked (not auto-filtered), and the shared progress is shown.
    await page.goto(`${base}&session=${encodeURIComponent(EMPTY_SESSION)}`)
    await page.waitFor("document.querySelector('.hero') && document.querySelector('#viewPanel')", { label: 'whole project rendering' })
    let s = await snapshot()
    assert.deepEqual(s.session, { checked: false, disabled: false })
    assert.equal(s.notice, '', 'no automatic fallback notice is needed because the default scope is already the whole project')
    assert.equal(s.executor, false, '仅看我的 is gone')
    assert.equal(s.doing.includes(mine.id), true, 'project doing task is visible for an unrelated session link')
    assert.match(s.counts, /1 待开始/, 'other-session ready task is counted in the default project scope')
    assert.equal(s.emptyNote, '')
    assert.equal(s.overflow, 0)
    assert.ok(s.links.length > 0 && s.links.every((href) => !href.includes('onlySession=') && !href.includes('onlyExecutor=')), 'detail links stay clean in the default whole-project view')

    // 2. Manually opting into 仅当前会话 applies the filter explicitly and keeps
    // the page shell (hero, tabs) visible; no automatic widening overrides it.
    await page.click('#onlySession')
    await page.waitFor("document.querySelector('#onlySession')?.checked === true", { label: 'manual session filter on' })
    s = await snapshot()
    assert.deepEqual(s.session, { checked: true, disabled: false })
    assert.equal(s.doing.includes(mine.id), false)
    assert.equal(s.next.includes(other.id), false)
    assert.match(s.fig, /当前范围暂无任务/)
    assert.match(s.emptyNote, /当前会话暂无推进记录/)
    assert.match(s.emptyNote, /取消勾选「仅当前会话」可查看整个项目/)
    assert.ok(s.links.length === 0, 'the manually empty session scope has no task links')
    await new Promise((resolve) => setTimeout(resolve, 3200))
    s = await snapshot()
    assert.deepEqual(s.session, { checked: true, disabled: false }, 'polling never overrides the explicit session filter')

    // 3. A session with actual work also opens on the whole project by default.
    await page.goto(`${base}&session=${encodeURIComponent(ALICE_MAIN)}`)
    await page.waitFor("document.querySelector('.hero') && document.querySelector('#viewPanel')", { label: 'active session rendering' })
    s = await snapshot()
    assert.deepEqual(s.session, { checked: false, disabled: false })
    assert.equal(s.doing.includes(mine.id), true)
    assert.equal(s.next.includes(other.id), true, 'the whole project includes other sessions\' ready work by default')
    assert.match(s.counts, /1 进行中 1 待开始/)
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
