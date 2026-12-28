import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const ALICE_MAIN = 'session-aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const ALICE_OTHER = 'session-aaaa0002-2222-4222-8222-aaaa0002aaaa'
const BOB_SESSION = 'session-bbbbbbbb-3333-4333-8333-bbbbbbbbbbbb'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: session links resolve the current executor, default to my claimed/completed/claimable work, hide my own name and support session/executor toggles', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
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
    // org v2: milestones hang on a version (creation hard-gates on
    // --description 目标 + --deliverable 交付物); tasks attach directly to
    // milestones — the stage layer is retired (2026-12-28).
    runAs('Alice', ALICE_MAIN, ['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = runAs('Alice', ALICE_MAIN, ['milestone', 'create', '--name', '个人视角验收', '--description', '验证个人视角的任务筛选', '--deliverable', '可验收交付物'], 'create milestone').milestone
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
    // Completion order: Bob finishes last, but Alice's own completed work must
    // still be prioritised for Alice when she views everyone's tasks.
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
    assert.equal(byId[ids.aliceDoing].createdBy, 'Alice')
    assert.equal(byId[ids.aliceDoing].holder, 'Alice')
    assert.equal(byId[ids.aliceDoing].holderSession, ALICE_MAIN)
    assert.equal(byId[ids.aliceDoneMain].doneBy, 'Alice')
    assert.equal(byId[ids.aliceDoneMain].holderSession, ALICE_MAIN)
    assert.equal(byId[ids.aliceOtherDoing].holderSession, ALICE_OTHER)
    assert.equal(byId[ids.bobDoing].holder, 'Bob')
    assert.equal(byId[ids.claimZero].holder, 'Alice', 'new tasks default to their creator as owner')
    assert.equal(byId[ids.claimOne].holder, 'Bob', 'even another person\'s unstarted task keeps its default owner')
    assert.equal(byId[ids.claimOne].createdBy, 'Bob')

    browser = await launchBrowser({ width: 880, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 900)
    await page.goto(`${base}&session=${encodeURIComponent(ALICE_MAIN)}`)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: 'session-aware overview rendered' })

    const snapshot = () => page.evaluate(`(() => {
      const session = document.querySelector('#onlySession');
      const executor = document.querySelector('#onlyExecutor');
      const ids = (selector) => [...document.querySelectorAll(selector)].map((row) => row.querySelector('.t-id')?.textContent || '');
      const text = (selector) => [...document.querySelectorAll(selector)].map((node) => node.innerText.replace(/\\s+/g, ' ').trim());
      return {
        view: document.querySelector('.view-tab[aria-selected="true"]')?.id.replace('viewTab-', ''),
        url: location.pathname + location.search,
        panelText: document.querySelector('#viewPanel')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        bodyText: document.body.innerText,
        counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ') || '',
        session: { checked: session?.checked, disabled: session?.disabled, text: document.querySelector('#onlySessionText')?.textContent, title: document.querySelector('#scopeToggle')?.title, exists: !!session },
        executor: { checked: executor?.checked, disabled: executor?.disabled, text: document.querySelector('#onlyExecutorText')?.textContent, title: document.querySelector('#executorToggle')?.title, exists: !!executor },
        adjacent: document.querySelector('#scopeToggle')?.nextElementSibling?.id === 'executorToggle',
        doing: ids('.view-panel .sec-now a.now-row'),
        next: ids('.view-panel .sec-next a.next-row'),
        nextText: text('.view-panel .sec-next a.next-row'),
        nextSection: !!document.querySelector('.view-panel .sec-next'),
        recent: ids('.view-panel .sec-recent a.done-row'),
        recentText: text('.view-panel .sec-recent a.done-row'),
        verifyRecent: ids('.view-panel .sec-coordination-recent a.done-row'),
        outcomeTitles: text('.view-panel .outcome-title'),
        unit: ids('.view-panel .mbody a.trow'),
        owners: text('.view-panel .owner-name'),
        ownerTitle: text('.view-panel .owner-name').length ? [...document.querySelectorAll('.view-panel .owner-name')].map((node) => node.title) : [],
        nowText: text('.view-panel .sec-now a.now-row'),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    const clickView = async (key) => {
      const current = await page.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.id")
      if (current === `viewTab-${key}`) return
      await page.click(`#viewTab-${key}`)
      await page.waitFor(`document.querySelector('#viewTab-${key}')?.getAttribute('aria-selected') === 'true'`, { label: `switch to ${key}` })
    }
    // T-0397: recent completions live on the 进度 tab; capture them without
    // leaving the caller's view in a different state.
    const progressSnapshot = async () => {
      await clickView('progress')
      const snap = await snapshot()
      await clickView('overview')
      return snap
    }
    const clickCheckbox = async (selector, expectedChecked) => {
      await page.click(selector)
      await page.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checked === ${expectedChecked}`, { label: `${selector} checked=${expectedChecked}` })
    }
    // Overview owns the ready queue now that milestones are summary-only.
    const readQueue = async () => page.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.view-panel .sec-next a.next-row')];
      return {
        ids: rows.map((row) => row.querySelector('.t-id')?.textContent || ''),
        text: rows.map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
        section: !!document.querySelector('.view-panel .sec-next'),
        milestoneRows: document.querySelectorAll('.view-panel .sec-milestones .mbody').length,
      };
    })()`)

    // --- Default with a session link: executor-only checked, session-only unchecked ---
    let view = await snapshot()
    assert.equal(view.session.exists, true)
    assert.equal(view.executor.exists, true)
    assert.equal(view.adjacent, true, 'executor checkbox sits next to the session checkbox')
    assert.equal(view.session.text, '仅当前会话')
    assert.equal(view.executor.text, '仅看我的')
    assert.deepEqual({ checked: view.session.checked, disabled: view.session.disabled }, { checked: true, disabled: false }, 'session-only is checked by default in a session link')
    assert.deepEqual({ checked: view.executor.checked, disabled: view.executor.disabled }, { checked: true, disabled: false }, 'My work only is checked by default once the session identifies the user')
    assert.match(view.executor.title, /我负责或完成的任务.*可认领/)
    assert.equal(view.nextSection, true, 'overview lists ready tasks outside milestones')
    assert.deepEqual(view.next, [ids.claimZero, ids.claimTwo], 'overview Up next is filtered to this session\'s claimable tasks by priority')

    // Default = current session only AND My work only. Alice's main-session
    // claimed/completed tasks and claimable tasks she created are visible;
    // her other-session work, Bob's work and Bob-created claimables are not.
    assert.deepEqual(view.doing, [ids.aliceDoing], 'default session view shows only my claimed work in this session')
    let queue = await readQueue()
    assert.equal(queue.section, true)
    assert.deepEqual(queue.ids, [ids.claimZero, ids.claimTwo], 'overview queue keeps remaining claimable tasks created in this session, in priority order')
    await clickView('progress')
    const progressQueue = await readQueue()
    assert.equal(progressQueue.milestoneRows, 1, 'the active milestone expands with its filtered task body on 进度 (T-0397)')
    const progressView = await snapshot()
    assert.deepEqual(progressView.recent, [ids.aliceDoneMain], 'default recent completions contain only my work in this session (on 进度)')
    await clickView('overview')
    assert.match(view.counts, /1 进行中/)
    assert.match(view.counts, /2 待开始/)
    assert.match(view.counts, /1 已完成/)
    assert.equal(view.bodyText.includes('Alice'), false, 'my own author/owner name is hidden in the page text')
    assert.equal(view.panelText.includes('Bob'), false, 'other people\'s tasks are excluded by the default filters')
    assert.equal(view.nowText.every((row) => !row.includes('负责人')), true, 'own owner badge is hidden on Doing now cards')
    assert.equal(queue.text.every((row) => !row.includes('负责人')), true, 'unowned claimable rows have no author badge; my name does not appear')
    assert.deepEqual(progressView.unit, [ids.aliceDoing, ids.claimTwo, ids.claimZero, ids.aliceDoneMain], 'the milestone body lists only the session-filtered tasks, by status then last-update desc (on 进度)')
    assert.ok(progressView.unit.length > 0, 'the expanded body exists under the default filters (on 进度)')

    // Coordination respects both default filters and names my group without exposing my real name.
    for (const key of ['coordination']) {
      await clickView(key)
      view = await snapshot()
      assert.equal(view.panelText.includes('他人已完成交付'), false, `${key}: other people's completed tasks are filtered out`)
      assert.equal(view.panelText.includes('他人正在处理的任务'), false, `${key}: other people's claimed tasks are filtered out`)
      assert.equal(view.panelText.includes('另一会话已完成交付'), false, `${key}: my other-session work is filtered out by default`)
      assert.equal(view.panelText.includes('剩余可认领·一号任务'), false, `${key}: other-session claimable work is filtered out by default`)
      assert.equal(view.bodyText.includes('Alice'), false, `${key}: my own name stays hidden`)
      if (key === 'coordination') {
        assert.deepEqual(new Set(view.owners), new Set(['我 · aaaaaaaa']), 'coordination shows only my current-session group as Me without my author name')
        assert.equal(view.ownerTitle.includes('Alice'), false, 'owner tooltip also hides my name')
        assert.deepEqual(view.verifyRecent, [ids.aliceDoneMain], 'coordination verification list respects the same personal filter')
      }
    }
    await clickView('overview')

    // --- Uncheck session-only: My work only still spans all my sessions + every remaining claimable task ---
    await clickCheckbox('#onlySession', false)
    view = await snapshot()
    assert.deepEqual({ checked: view.session.checked, disabled: view.session.disabled }, { checked: false, disabled: false })
    assert.deepEqual({ checked: view.executor.checked, disabled: view.executor.disabled }, { checked: true, disabled: false })
    assert.deepEqual(new Set(view.doing), new Set([ids.aliceDoing, ids.aliceOtherDoing]), 'My work only shows my claimed work across my sessions, not Bob doing work')
    queue = await readQueue()
    assert.deepEqual(queue.ids, [ids.claimZero, ids.claimTwo, ids.claimOne], 'my own default-owned tasks stay ahead of another person\'s claimable task, then priority decides within each group')
    assert.deepEqual((await progressSnapshot()).recent, [ids.aliceDoneOther, ids.aliceDoneMain], 'recent completions contain only my completed work (on 进度)')
    assert.match(view.counts, /2 进行中/)
    assert.match(view.counts, /3 待开始/)
    assert.match(view.counts, /2 已完成/)
    assert.equal(view.bodyText.includes('Alice'), false)
    assert.equal(view.panelText.includes('他人正在处理的任务'), false, 'other people\'s started work is still excluded while My work only is checked')
    assert.match(queue.text.find((row) => row.includes(ids.claimOne)) || '', /负责人 Bob@bbbbbbbb/, 'an unstarted task assigned by default to Bob stays claimable and shows its default owner')
    assert.equal(view.nowText.every((row) => !row.includes('负责人')), true)
    assert.deepEqual(queue.ids, [ids.claimZero, ids.claimTwo, ids.claimOne], 'the handoff/ready queue contains my claimable tasks and Bob\'s default-owned claimable task, with no milestones mixed in')
    await clickView('progress')
    const unitCross = await snapshot()
    assert.deepEqual(unitCross.unit, [ids.aliceOtherDoing, ids.aliceDoing, ids.claimTwo, ids.claimOne, ids.claimZero], 'the body lists my cross-session tasks, capped at five (on 进度)')
    await clickView('overview')

    // --- Uncheck executor-only: everyone's tasks return, my work stays first and my name stays hidden ---
    await clickCheckbox('#onlyExecutor', false)
    view = await snapshot()
    assert.deepEqual({ checked: view.session.checked, disabled: view.session.disabled }, { checked: false, disabled: false })
    assert.deepEqual({ checked: view.executor.checked, disabled: view.executor.disabled }, { checked: false, disabled: false })
    assert.equal(view.doing.length, 3, 'unchecking executor-only reveals Bob\'s claimed task')
    assert.equal(view.doing[2], ids.bobDoing, 'my claimed tasks are prioritised before other people\'s, even for Doing now')
    queue = await readQueue()
    assert.deepEqual(queue.ids, [ids.claimZero, ids.claimTwo, ids.claimOne], 'own tasks lead; Bob\'s default-owned unstarted task remains claimable after them')
    assert.deepEqual((await progressSnapshot()).recent, [ids.aliceDoneOther, ids.aliceDoneMain, ids.bobDone], 'my completed work leads; Bob\'s newer completion follows (on 进度)')
    assert.equal(view.bodyText.includes('Alice'), false, 'my own name remains hidden when viewing everyone')
    const bobRows = view.nowText.filter((row) => row.includes(ids.bobDoing))
    assert.equal(bobRows.length, 1)
    assert.match(bobRows[0], /负责人 Bob@bbbbbbbb/, 'another person\'s owner label is still shown to distinguish their work')
    const recentEveryone = await progressSnapshot()
    assert.deepEqual(recentEveryone.recentText.map((row) => row.split(' ').slice(0, 2).join(' ')), [ids.aliceDoneOther + ' 另一会话已完成交付', ids.aliceDoneMain + ' 主会话已完成交付', ids.bobDone + ' 他人已完成交付'])
    assert.equal(recentEveryone.recentText.some((row) => /完成人|负责人|Alice|Bob/.test(row)), false, 'completed rows keep completer names hidden for everyone by design')
    await clickView('coordination')
    view = await snapshot()
    assert.equal(view.owners.includes('Bob@bbbbbbbb'), true, 'coordination shows another owner group with their name')
    assert.deepEqual(view.owners.filter((name) => name.startsWith('我 · ')).sort(), ['我 · aaaaaaaa', '我 · aaaa0002'].sort(), 'my own groups stay anonymised while Bob is shown')
    assert.equal(view.bodyText.includes('Alice'), false)
    await clickView('overview')
    view = await snapshot()
    await clickView('progress')
    const unitTeam = await snapshot()
    assert.deepEqual(unitTeam.unit, [ids.bobDoing, ids.aliceOtherDoing, ids.aliceDoing, ids.claimTwo, ids.claimOne], 'the team view body leads with doing work across people, capped at five (on 进度)')
    await clickView('overview')
    assert.deepEqual(new Set(view.next), new Set([ids.claimZero, ids.claimOne, ids.claimTwo]), 'team view Up next holds every claimable task and no doing/completed work')
    const recentTeamOrder = await progressSnapshot()
    assert.equal(recentTeamOrder.recent.indexOf(ids.aliceDoneOther) < recentTeamOrder.recent.indexOf(ids.bobDone), true, 'my completions precede Bob\'s in the recent list (on 进度)')

    // --- Check session-only as well: only Alice's main session's claimed/created tasks remain ---
    await clickView('overview')
    await clickCheckbox('#onlySession', true)
    view = await snapshot()
    assert.deepEqual({ checked: view.session.checked, disabled: view.session.disabled }, { checked: true, disabled: false })
    assert.deepEqual(view.doing, [ids.aliceDoing], 'session-only removes Alice\'s other-session doing task and Bob\'s task')
    queue = await readQueue()
    assert.deepEqual(queue.ids, [ids.claimZero, ids.claimTwo], 'claimable tasks created by this session remain; Bob-created claimable task is excluded')
    assert.deepEqual((await progressSnapshot()).recent, [ids.aliceDoneMain], 'only this session\'s completed task remains (on 进度)')
    assert.match(view.counts, /1 进行中/)
    assert.match(view.counts, /2 待开始/)
    assert.match(view.counts, /1 已完成/)
    assert.equal(view.bodyText.includes('Alice'), false)

    // Check executor-only again while session-only is active: still only personal/claimable scoped rows.
    await clickCheckbox('#onlyExecutor', true)
    view = await snapshot()
    assert.deepEqual({ checked: view.executor.checked, disabled: view.executor.disabled }, { checked: true, disabled: false })
    assert.deepEqual(view.doing, [ids.aliceDoing])
    queue = await readQueue()
    assert.deepEqual(queue.ids, [ids.claimZero, ids.claimTwo])
    assert.deepEqual((await progressSnapshot()).recent, [ids.aliceDoneMain], 'session-only recent completions (on 进度)')

    // Uncheck session-only: executor-only restores the default personal view; both toggles remain usable.
    await clickCheckbox('#onlySession', false)
    view = await snapshot()
    assert.deepEqual(new Set(view.doing), new Set([ids.aliceDoing, ids.aliceOtherDoing]))
    queue = await readQueue()
    assert.deepEqual(queue.ids, [ids.claimZero, ids.claimTwo, ids.claimOne], 'own default-owned tasks lead; another person\'s unstarted task stays claimable')
    assert.deepEqual((await progressSnapshot()).recent, [ids.aliceDoneOther, ids.aliceDoneMain], 'executor-only recent completions (on 进度)')
    assert.equal(view.overflow, 0)

    // --- Short session code in the URL resolves the same executor; default stays checked ---
    const shortPage = await browser.newPage()
    await shortPage.setViewport(880, 900)
    await shortPage.goto(`${base}&session=aaaaaaaa`)
    await shortPage.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: 'short session link rendered' })
    const shortState = await shortPage.evaluate(`({
      session: document.querySelector('#onlySession')?.checked,
      executor: document.querySelector('#onlyExecutor')?.checked,
      executorDisabled: document.querySelector('#onlyExecutor')?.disabled,
      doing: [...document.querySelectorAll('.view-panel .sec-now a.now-row .t-id')].map((n) => n.textContent),
      recent: [...document.querySelectorAll('.view-panel .sec-recent a.done-row .t-id')].map((n) => n.textContent),
      hasSelfName: document.body.innerText.includes('Alice'),
    })`)
    assert.equal(shortState.session, true, 'short session link defaults to current session only')
    assert.equal(shortState.executor, true, 'a short session code also identifies the current executor')
    assert.equal(shortState.executorDisabled, false)
    assert.deepEqual(new Set(shortState.doing), new Set([ids.aliceDoing]))
    await shortPage.goto(`${base}&session=aaaaaaaa&view=progress`)
    await shortPage.waitFor("document.querySelector('.view-panel .sec-recent')", { label: 'recent on 进度' })
    const shortRecent = await shortPage.evaluate(`[...document.querySelectorAll('.view-panel .sec-recent a.done-row .t-id')].map((n) => n.textContent)`)
    assert.deepEqual(shortRecent, [ids.aliceDoneMain])
    assert.equal(shortState.hasSelfName, false)

    // --- Plain link without a session id: both checkboxes are unavailable and no personal filtering is invented ---
    const plain = await browser.newPage()
    await plain.setViewport(880, 900)
    await plain.goto(base)
    await plain.waitFor("document.querySelector('.counts') && document.querySelector('.view-panel')", { label: 'plain overview rendered' })
    const plainState = await plain.evaluate(`({
      session: { checked: document.querySelector('#onlySession')?.checked, disabled: document.querySelector('#onlySession')?.disabled },
      executor: { checked: document.querySelector('#onlyExecutor')?.checked, disabled: document.querySelector('#onlyExecutor')?.disabled },
      doing: [...document.querySelectorAll('.view-panel .sec-now a.now-row .t-id')].map((n) => n.textContent),
      recent: [...document.querySelectorAll('.view-panel .sec-recent a.done-row .t-id')].map((n) => n.textContent),
      sessionTitle: document.querySelector('#scopeToggle')?.title,
      executorTitle: document.querySelector('#executorToggle')?.title,
    })`)
    assert.deepEqual(plainState.session, { checked: false, disabled: true })
    assert.deepEqual(plainState.executor, { checked: false, disabled: true })
    assert.equal(plainState.doing.length, 3)
    await plain.goto(`${base}&view=progress`)
    await plain.waitFor("document.querySelector('.view-panel .sec-recent')", { label: 'recent on 进度 (plain)' })
    const plainRecentCount = await plain.evaluate(`document.querySelectorAll('.view-panel .sec-recent a.done-row').length`)
    assert.equal(plainRecentCount, 3)
    assert.match(plainState.sessionTitle, /session/)
    assert.match(plainState.executorTitle, /当前用户/)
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
