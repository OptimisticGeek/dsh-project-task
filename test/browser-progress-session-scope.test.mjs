import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const ALICE_MAIN = 'session-aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const ALICE_OTHER = 'session-aaaa0002-2222-4222-8222-aaaa0002aaaa'
const BOB_SESSION = 'session-bbbbbbbb-3333-4333-8333-bbbbbbbbbbbb'
const UNKNOWN_SESSION = 'session-eeeeeeee-5555-4555-8555-eeeeeeeeeeee'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: project progress is always shown; 仅当前会话 defaults off and 仅看我的 is removed', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  const previousSession = process.env.DSH_SESSION_ID
  try {
    const root = await initProject(world, 'browser-progress-session-scope')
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
    runAs('Alice', ALICE_MAIN, ['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = runAs('Alice', ALICE_MAIN, ['milestone', 'create', '--name', '个人视角验收', '--description', '验证会话筛选与全项目进度', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const create = (actor, session, title, priority = 'P1') => runAs(actor, session, ['create', '--title', title, '--priority', priority, '--milestone', milestone.code], `create ${title}`).task.id
    const start = (actor, session, id) => runAs(actor, session, ['start', id], `start ${id}`)
    const ids = {
      aliceDoing: create('Alice', ALICE_MAIN, '主会话正在推进的交付', 'P0'),
      aliceOtherDoing: create('Alice', ALICE_OTHER, '另一会话正在推进的交付', 'P1'),
      bobDoing: create('Bob', BOB_SESSION, '他人正在处理的任务', 'P1'),
      claimZero: create('Alice', ALICE_MAIN, '剩余可认领·零号任务', 'P0'),
      claimOne: create('Bob', BOB_SESSION, '剩余可认领·一号任务', 'P1'),
      claimTwo: create('Alice', ALICE_MAIN, '剩余可认领·二号任务', 'P2'),
      aliceDoneMain: create('Alice', ALICE_MAIN, '主会话已完成交付', 'P1'),
      aliceDoneOther: create('Alice', ALICE_OTHER, '另一会话已完成交付', 'P1'),
      bobDone: create('Bob', BOB_SESSION, '他人已完成交付', 'P1'),
    }
    for (const [actor, session, key] of [
      ['Alice', ALICE_MAIN, 'aliceDoing'],
      ['Alice', ALICE_OTHER, 'aliceOtherDoing'],
      ['Bob', BOB_SESSION, 'bobDoing'],
    ]) {
      start(actor, session, ids[key])
      runAs(actor, session, ['note', 'progress', ids[key], `${key} 的当前进展`], `progress ${key}`)
    }
    for (const [actor, session, key, version, evidence] of [
      ['Alice', ALICE_MAIN, 'aliceDoneMain', 'v-am', '主会话交付验证通过。'],
      ['Alice', ALICE_OTHER, 'aliceDoneOther', 'v-ao', '另一会话交付验证通过。'],
      ['Bob', BOB_SESSION, 'bobDone', 'v-bd', '他人交付验证通过。'],
    ]) {
      start(actor, session, ids[key])
      runAs(actor, session, ['done', ids[key], '--version', version, '--evidence', evidence], `done ${key}`)
    }

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const base = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    const api = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    const byId = Object.fromEntries(api.tasks.map((task) => [task.id, task]))
    assert.equal(byId[ids.aliceDoing].holderSession, ALICE_MAIN)
    assert.equal(byId[ids.aliceOtherDoing].holderSession, ALICE_OTHER)
    assert.equal(byId[ids.bobDoing].holder, 'Bob')

    browser = await launchBrowser({ width: 880, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 900)
    await page.goto(`${base}&session=${encodeURIComponent(ALICE_MAIN)}`)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: 'session-aware overview rendered' })

    const snapshot = () => page.evaluate(`(() => {
      const ids = (selector) => [...document.querySelectorAll(selector)].map((row) => row.querySelector('.t-id')?.textContent || '');
      const session = document.querySelector('#onlySession');
      const links = [...document.querySelectorAll('a[href^="/detail?"]')].map((a) => a.getAttribute('href') || '');
      const readLink = (id) => {
        const href = links.find((value) => value.endsWith('#' + id)) || '';
        if (!href) return null;
        const url = new URL(href, location.origin);
        return { session: url.searchParams.get('session'), view: url.searchParams.get('view'), onlySession: url.searchParams.get('onlySession'), onlyExecutor: url.searchParams.get('onlyExecutor'), keys: [...url.searchParams.keys()] };
      };
      return {
        view: document.querySelector('.view-tab[aria-selected="true"]')?.id.replace('viewTab-', ''),
        url: location.pathname + location.search,
        bodyText: document.body.innerText,
        panelText: document.querySelector('#viewPanel')?.innerText || '',
        counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '',
        session: { exists: !!session, checked: session?.checked, disabled: session?.disabled, text: document.querySelector('#onlySessionText')?.textContent || '' },
        executor: { exists: !!document.querySelector('#onlyExecutor') || !!document.querySelector('#executorToggle'), text: document.querySelector('#onlyExecutorText')?.textContent || '' },
        doing: ids('.view-panel .sec-now a.now-row'),
        next: ids('.view-panel .sec-next a.next-row'),
        recent: ids('.view-panel .sec-recent a.done-row'),
        linkAlice: readLink(${JSON.stringify(ids.aliceDoing)}),
        linkRecent: readLink(${JSON.stringify(ids.aliceDoneMain)}),
      };
    })()`)
    const clickView = async (key) => {
      const current = await page.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.id")
      if (current === `viewTab-${key}`) return
      await page.click(`#viewTab-${key}`)
      await page.waitFor(`document.querySelector('#viewTab-${key}')?.getAttribute('aria-selected') === 'true'`, { label: `switch to ${key}` })
    }

    // Default session link: whole project progress is shown, 仅当前会话 is unchecked.
    let view = await snapshot()
    assert.equal(view.session.exists, true)
    assert.equal(view.session.text, '仅当前会话')
    assert.deepEqual({ checked: view.session.checked, disabled: view.session.disabled }, { checked: false, disabled: false }, '仅当前会话 is unchecked by default on a session link')
    assert.equal(view.executor.exists, false, '仅看我的 checkbox is removed from the UI')
    assert.equal(view.bodyText.includes('仅看我的'), false, 'the removed control leaves no wording behind')
    assert.deepEqual(new Set(view.doing), new Set([ids.aliceDoing, ids.aliceOtherDoing, ids.bobDoing]), 'default view always shows the whole project regardless of sessionId')
    assert.deepEqual(new Set(view.next), new Set([ids.claimZero, ids.claimOne, ids.claimTwo]))
    assert.deepEqual(new Set(view.recent), new Set([ids.aliceDoneMain, ids.aliceDoneOther, ids.bobDone]))
    assert.match(view.counts, /3 进行中/)
    assert.match(view.counts, /3 待开始/)
    assert.match(view.counts, /3 已完成/)
    assert.equal(view.linkAlice.session, ALICE_MAIN, 'detail links still carry the session identity')
    assert.equal(view.linkAlice.onlySession, null, 'default-off filter stays clean in detail links')
    assert.equal(view.linkAlice.onlyExecutor, null, 'removed executor flag is never emitted')
    assert.equal(view.bodyText.includes('Alice'), false, 'my own author/owner name is hidden while my tasks remain visible')

    // Opting into 仅当前会话 narrows the task lists explicitly and remembers the flag in detail links.
    await page.click('#onlySession')
    await page.waitFor("document.querySelector('#onlySession')?.checked === true", { label: 'session filter checked' })
    view = await snapshot()
    assert.deepEqual(new Set(view.doing), new Set([ids.aliceDoing]), 'session-only shows only work in the current session')
    assert.deepEqual(new Set(view.next), new Set([ids.claimZero, ids.claimTwo]), 'session-only keeps claimable tasks created in this session')
    assert.deepEqual(new Set(view.recent), new Set([ids.aliceDoneMain]), 'session-only recent completions stay in this session')
    assert.equal(view.linkAlice.onlySession, '1')
    assert.equal(view.linkAlice.onlyExecutor, null)
    await page.click('#onlySession')
    await page.waitFor("document.querySelector('#onlySession')?.checked === false", { label: 'session filter unchecked' })
    view = await snapshot()
    assert.equal(view.doing.length, 3, 'unchecking restores the whole project')

    // A different known session and an unknown session both open on the whole project.
    for (const sessionId of [BOB_SESSION, UNKNOWN_SESSION]) {
      const other = await browser.newPage()
      await other.setViewport(880, 900)
      await other.goto(`${base}&session=${encodeURIComponent(sessionId)}`)
      await other.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: `whole project for ${sessionId}` })
      const state = await other.evaluate(`({
        checked: document.querySelector('#onlySession')?.checked,
        disabled: document.querySelector('#onlySession')?.disabled,
        doing: [...document.querySelectorAll('.view-panel .sec-now a.now-row .t-id')].map((node) => node.textContent),
        recent: [...document.querySelectorAll('.view-panel .sec-recent a.done-row .t-id')].map((node) => node.textContent),
        counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '',
        title: document.querySelector('.proj-name')?.textContent || '',
      })`)
      assert.deepEqual({ checked: state.checked, disabled: state.disabled }, { checked: false, disabled: false }, `${sessionId}: 仅当前会话 stays off`)
      assert.deepEqual(new Set(state.doing), new Set([ids.aliceDoing, ids.aliceOtherDoing, ids.bobDoing]), `${sessionId}: project progress is always visible`)
      assert.deepEqual(new Set(state.recent), new Set([ids.aliceDoneMain, ids.aliceDoneOther, ids.bobDone]), `${sessionId}: recent completions cover the whole project`)
      assert.match(state.counts, /3 进行中/)
      assert.equal(state.title, 'browser-progress-session-scope')
      await other.close()
    }

    // Deep links to the retired 进度 lens fall back to the merged 总览 while keeping the whole project visible.
    const legacy = await browser.newPage()
    await legacy.setViewport(880, 900)
    await legacy.goto(`${base}&session=${encodeURIComponent(UNKNOWN_SESSION)}&view=progress`)
    await legacy.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('.view-panel .sec-now')", { label: 'legacy progress view maps to merged overview' })
    const legacyState = await legacy.evaluate(`({
      doing: [...document.querySelectorAll('.view-panel .sec-now a.now-row .t-id')].map((node) => node.textContent),
      checked: document.querySelector('#onlySession')?.checked,
      tabs: [...document.querySelectorAll('.view-tab')].map((node) => node.textContent),
    })`)
    assert.equal(legacyState.checked, false)
    assert.deepEqual(new Set(legacyState.doing), new Set([ids.aliceDoing, ids.aliceOtherDoing, ids.bobDoing]))
    assert.deepEqual(legacyState.tabs, ['总览', '版本', '需求池', '协作', '拍板', '分支'])
    await legacy.close()

    // A plain link without a session id: the checkbox is unavailable and no personal filtering is invented.
    const plain = await browser.newPage()
    await plain.setViewport(880, 900)
    await plain.goto(base)
    await plain.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: 'plain overview rendered' })
    const plainState = await plain.evaluate(`({
      session: { checked: document.querySelector('#onlySession')?.checked, disabled: document.querySelector('#onlySession')?.disabled },
      doing: [...document.querySelectorAll('.view-panel .sec-now a.now-row .t-id')].map((node) => node.textContent),
      recent: [...document.querySelectorAll('.view-panel .sec-recent a.done-row .t-id')].map((node) => node.textContent),
    })`)
    assert.deepEqual(plainState.session, { checked: false, disabled: true })
    assert.equal(plainState.doing.length, 3)
    assert.equal(plainState.recent.length, 3)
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
