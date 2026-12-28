/**
 * Progress page information-architecture acceptance:
 * 1) 需求池 has its own tab and its entries never appear on the other tabs;
 * 2) progress versions pin the current version first (expanded) and group the
 *    others as not-started (createdAt desc) / started (releasedAt desc),
 *    collapsed by default;
 * 3) 进度 is merged into 总览 (no duplicate progress surface);
 * 4) the redesigned 总览 removes the duplicated conclusion/hero-version/feed
 *    blocks while keeping action queues, delivery progress and recent work.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { normalizeConfig } from '../lib/config.js'
import { orgStoreFor } from '../lib/org.js'
import { storeFor } from '../lib/store.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const CONFIG = normalizeConfig({
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
})

const CARD = JSON.stringify({
  question: '搁置需求是否现在启动？',
  options: [
    { label: '暂不启动', sendText: '暂不启动，继续留在需求池', recommended: true },
    { label: '纳入版本', sendText: '纳入当前版本并安排拆解' },
  ],
})

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: isolated 需求池 tab, ordered/collapsible version progress, and a deduplicated merged 总览', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-redesign')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const version = (code, name, activate = false) => run(['version', 'create', code, '--name', name, '--description', `${name}：目标/范围/验收口径`, ...(activate ? ['--activate'] : [])], `create ${code}`)
    const milestone = (code, name) => run(['milestone', 'create', '--name', name, '--version', code, '--description', `${name}验收目标`, '--deliverable', '可验收交付物'], `milestone ${code}`).milestone

    version('v0.3.0', '当前版本', true)
    version('v0.1.0', '已发布旧版一')
    version('v0.2.0', '已发布旧版二')
    version('v0.4.0', '未开始旧版')
    version('v0.5.0', '未开始新版')
    const ms = {
      current: milestone('v0.3.0', '当前版本里程碑'),
      old1: milestone('v0.1.0', '旧版一里程碑'),
      old2: milestone('v0.2.0', '旧版二里程碑'),
      plan4: milestone('v0.4.0', '未开始旧版里程碑'),
      plan5: milestone('v0.5.0', '未开始新版里程碑'),
    }

    // Current version (active release train): one doing, one blocked (with a
    // decision card), one open and one done task.
    const vDoing = run(['create', '--title', '版本交付·正在做', '--priority', 'P0', '--milestone', ms.current.code]).task.id
    run(['start', vDoing]); run(['note', 'progress', vDoing, '当前版本正在推进'])
    const vBlocked = run(['create', '--title', '版本交付·等待拍板', '--priority', 'P1', '--milestone', ms.current.code]).task.id
    run(['start', vBlocked])
    run(['block', vBlocked, '--reason', '当前版本阻塞项需要拍板', '--waiting-on', 'boss', '--decision', CARD])
    const vOpen = run(['create', '--title', '版本交付·待开始', '--priority', 'P2', '--milestone', ms.current.code]).task.id
    const vDone = run(['create', '--title', '版本交付·已完成', '--priority', 'P1', '--milestone', ms.current.code]).task.id
    run(['start', vDone]); run(['done', vDone, '--version', 'v0.3.0', '--evidence', '版本交付验证通过'])
    const vCancelled = run(['create', '--title', '版本交付·已取消', '--priority', 'P3', '--milestone', ms.current.code]).task.id
    run(['start', vCancelled]); run(['admin', 'delete', vCancelled], 'cancel task in current version')

    // Finished older versions (their tasks supply milestones/tasks in each
    // version body); both are marked released below with different timestamps.
    const doneOld = (code, msCode, title, tag) => {
      const id = run(['create', '--title', title, '--priority', 'P1', '--milestone', msCode]).task.id
      run(['start', id]); run(['done', id, '--version', tag, '--evidence', `${title}验收通过`])
      return id
    }
    const old1Done = doneOld('v0.1.0', ms.old1.code, '旧版一已交付任务', 'v0.1.0')
    const old2Done = doneOld('v0.2.0', ms.old2.code, '旧版二已交付任务', 'v0.2.0')
    // Not-started versions: open tasks and explicit creation timestamps.
    const plan4 = run(['create', '--title', '未开始旧版任务', '--priority', 'P2', '--milestone', ms.plan4.code]).task.id
    const plan5 = run(['create', '--title', '未开始新版任务', '--priority', 'P2', '--milestone', ms.plan5.code]).task.id

    // Demand-pool entries (default milestone): open, doing and blocked-with-decision.
    const poolOpen = run(['create', '--title', '需求池·临时想法', '--priority', 'P3']).task.id
    const poolDoing = run(['create', '--title', '需求池·探索中', '--priority', 'P2']).task.id
    run(['start', poolDoing]); run(['note', 'progress', poolDoing, '需求池探索中'])
    const poolBlocked = run(['create', '--title', '需求池·搁置需求', '--priority', 'P3']).task.id
    run(['start', poolBlocked])
    run(['block', poolBlocked, '--reason', '老板决定暂不处理，保留需求池', '--waiting-on', 'boss', '--decision', CARD])

    // Deterministic ordering metadata: planning versions by created time and
    // released versions by release time (intentionally opposite to creation order).
    await orgStoreFor(root, CONFIG).mutate('fixture_version_ordering', 'tester', (org) => {
      const set = (code, patch) => Object.assign(org.versions.find((entry) => entry.code === code), patch)
      set('v0.5.0', { createdAt: '2026-12-25T10:00:00.000Z', releasedAt: null })
      set('v0.4.0', { createdAt: '2026-12-20T10:00:00.000Z', releasedAt: null })
      set('v0.1.0', { status: 'released', createdAt: '2026-12-01T10:00:00.000Z', releasedAt: '2026-12-02T10:00:00.000Z' })
      set('v0.2.0', { status: 'released', createdAt: '2026-12-03T10:00:00.000Z', releasedAt: '2026-12-05T10:00:00.000Z' })
      return { changed: ['v0.1.0', 'v0.2.0', 'v0.4.0', 'v0.5.0'] }
    })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const base = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 1080, height: 1300, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1080, 1300)
    await page.goto(base)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('#viewPanel .sec-milestones')", { label: 'redesigned overview rendered' })

    const roots = await page.evaluate(`(() => {
      const tabs = [...document.querySelectorAll('.view-tab')].map((node) => ({ key: node.id.replace('viewTab-', ''), label: node.textContent, badge: node.querySelector('.tab-badge')?.textContent || null }));
      const blocks = [...document.querySelectorAll('.sec-milestones .vblock')].map((block) => ({
        code: block.dataset.versionCode,
        current: block.dataset.versionCurrent,
        currentBadge: block.querySelector('.vhead-current')?.textContent || '',
        expanded: block.querySelector('.vtoggle')?.getAttribute('aria-expanded'),
        bodyHidden: block.querySelector('.vbody')?.hidden,
        rows: [...block.querySelectorAll('.mrow .mname')].map((node) => node.textContent),
        headText: block.querySelector('.vhead')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      }));
      const groupLabels = [...document.querySelectorAll('.sec-milestones .vgroup-label')].map((node) => node.textContent);
      const groups = [...document.querySelectorAll('.sec-milestones .vgroup')].map((group) => ({
        label: group.querySelector('.vgroup-label')?.textContent || '',
        versions: [...group.querySelectorAll('.vblock')].map((block) => block.dataset.versionCode),
      }));
      return {
        tabs,
        blocks,
        groupLabels,
        groups,
        counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        pct: document.querySelector('.hero-fig .bignum')?.textContent || '',
        pbar: [...document.querySelectorAll('.hero .pbar .pseg')].map((seg) => ({ status: seg.dataset.status, width: seg.style.width, color: seg.style.background })),
        overviewSections: [...document.querySelectorAll('#viewPanel .sec-title')].map((node) => node.textContent),
        conclCards: document.querySelectorAll('#viewPanel .concl').length,
        heroVersionCards: document.querySelectorAll('.hero-ver').length,
        feedItems: document.querySelectorAll('.sec-progress-feed .pf-item').length,
        feedToggle: document.querySelector('.sec-progress-feed .pf-toggle')?.getAttribute('aria-expanded'),
        panelText: document.querySelector('#viewPanel')?.innerText || '',
        overviewLinks: [...document.querySelectorAll('#viewPanel a[href^="/detail?"]')].map((a) => a.getAttribute('href') || ''),
        milestonesText: document.querySelector('.sec-milestones')?.innerText || '',
        recentRows: [...document.querySelectorAll('.sec-recent a.done-row')].map((row) => ({ id: row.querySelector('.t-id')?.textContent || '', version: row.querySelector('.done-version')?.textContent || '', text: row.innerText.replace(/\\s+/g, ' ').trim() })),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)

    // 3/4: tabs, merged 总览, no duplicate blocks.
    assert.deepEqual(roots.tabs.map((tab) => tab.label), ['总览', '版本', '需求池', '协作', '拍板1', '分支'], '进度 is merged into 总览 and 需求池 is an independent tab')
    assert.equal(roots.tabs.some((tab) => tab.key === 'progress'), false, 'no standalone 进度 tab remains')
    assert.equal(roots.tabs.find((tab) => tab.key === 'decision').badge, '1', 'decision badge counts only the version blocked task, not the demand-pool blocked item')
    assert.deepEqual(roots.overviewSections, ['正在做', '接下来', '版本', '近期完成'], 'the merged overview labels the version section 版本; 我的拍板 is removed')
    assert.equal(roots.conclCards, 0, 'the duplicated conclusion summary is removed')
    assert.equal(roots.heroVersionCards, 0, 'the duplicated hero version card is removed (version details live on 版本)')
    assert.equal(roots.feedItems, 0, '最新进展 is collapsed by default instead of repeating the same write-backs')
    assert.equal(roots.feedToggle, 'false')
    assert.match(roots.counts, /1 进行中 3 待开始 1 阻塞 3 已完成 1 已取消/, 'project counts exclude the demand-pool tasks (otherwise 2 doing / 4 ready / 2 blocked would appear)')
    assert.equal(roots.counts.includes('2 阻塞'), false, 'demand-pool blocked items never inflate blocker counts')
    assert.equal(roots.pct, '38%', 'progress is done / unfinished-work total (3/8), never rounded up to 100% while work remains')
    assert.deepEqual(roots.pbar.map((seg) => seg.status), ['done', 'doing', 'blocked', 'open', 'cancelled'], 'the progress bar renders all five status colours')
    assert.equal(new Set(roots.pbar.map((seg) => seg.color)).size, 5, 'each status segment carries a distinct colour')
    assert.ok(roots.pbar.every((seg) => parseFloat(seg.width) > 0), 'every present status has a visible proportional segment')
    assert.equal(roots.panelText.includes('需求池·'), false, 'no demand-pool task title appears on 总览')
    assert.ok(roots.overviewLinks.every((href) => !href.includes(poolOpen) && !href.includes(poolDoing) && !href.includes(poolBlocked)), 'no demand-pool entry links appear on 总览')
    assert.equal(roots.overflow, 0)
    assert.equal(roots.milestonesText.includes('v0.1.0'), false, 'completed/released versions are not shown in the overview progress section')
    assert.equal(roots.milestonesText.includes('v0.2.0'), false, 'released versions stay on the 版本 tab only')
    assert.deepEqual(roots.recentRows.map((row) => row.id), [vDone], 'released-version completion records are hidden from recent completions')
    assert.equal(roots.recentRows[0].version, 'v0.3.0', 'recent completion shows its owning version number, not a raw done tag')
    assert.equal(roots.recentRows.some((row) => row.id === old1Done || row.id === old2Done), false, 'tasks of released versions are not repeated in recent completions')

    // 1: demand-pool entries are visible only on the 需求池 tab.
    await page.click('#viewTab-pool')
    await page.waitFor("document.querySelector('#viewTab-pool')?.getAttribute('aria-selected') === 'true' && document.querySelector('.sec-pool')", { label: '需求池 tab rendered' })
    const poolView = await page.evaluate(`(() => ({
      text: document.querySelector('.sec-pool')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      ids: [...document.querySelectorAll('.sec-pool a.pool-row .t-id')].map((node) => node.textContent),
      groups: [...document.querySelectorAll('.sec-pool .pool-group-title')].map((node) => node.textContent),
      panelText: document.querySelector('#viewPanel')?.innerText || '',
    }))()`)
    assert.match(poolView.panelText, /需求池/)
    assert.deepEqual(new Set(poolView.ids), new Set([poolOpen, poolDoing, poolBlocked]), 'all demand-pool entries are listed on their own tab')
    for (const title of ['需求池·临时想法', '需求池·探索中', '需求池·搁置需求']) assert.ok(poolView.text.includes(title), `需求池 tab shows ${title}`)
    assert.deepEqual(poolView.groups, ['进行中', '待开始', '阻塞'], 'demand-pool entries are grouped by status')

    for (const key of ['overview', 'versions', 'coordination', 'decision', 'branches']) {
      await page.click(`#viewTab-${key}`)
      await page.waitFor(`document.querySelector('#viewTab-${key}')?.getAttribute('aria-selected') === 'true'`, { label: `switch to ${key}` })
      const view = await page.evaluate(`(() => ({
        text: document.querySelector('#viewPanel')?.innerText || '',
        links: [...document.querySelectorAll('#viewPanel a[href^="/detail?"]')].map((a) => a.getAttribute('href') || ''),
      }))()`)
      for (const id of [poolOpen, poolDoing, poolBlocked]) {
        assert.equal(view.text.includes(id), false, `${key}: no demand-pool item id ${id}`)
        assert.equal(view.links.some((href) => href.includes(id)), false, `${key}: no demand-pool link ${id}`)
      }
      for (const title of ['需求池·临时想法', '需求池·探索中', '需求池·搁置需求']) {
        assert.equal(view.text.includes(title), false, `${key}: no demand-pool title ${title}`)
      }
    }
    // Decision tab carries the version blocker (and its card options) only.
    await page.click('#viewTab-decision')
    await page.waitFor("document.querySelector('#viewTab-decision')?.getAttribute('aria-selected') === 'true'", { label: 'decision tab for pool isolation' })
    const decisionText = await page.evaluate("document.querySelector('#viewPanel')?.innerText || ''")
    assert.ok(decisionText.includes(vBlocked), 'version blocked task remains on 拍板')
    assert.equal(decisionText.includes(poolBlocked), false, 'demand-pool blocked task is excluded from 拍板')

    // 2: version order + collapse state on the merged progress section.
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('.sec-milestones .vblock')", { label: 'overview progress for version ordering' })
    assert.equal(roots.blocks[0].code, 'v0.3.0', 'current version is pinned first')
    assert.equal(roots.blocks[0].current, 'true')
    assert.equal(roots.blocks[0].currentBadge, '当前版本')
    assert.equal(roots.blocks[0].expanded, 'true', 'current version is expanded by default')
    assert.equal(roots.blocks[0].bodyHidden, false)
    assert.match(roots.blocks[0].headText, /1\/4 完成 · 25%/, 'version percentage is derived from done/total instead of showing 0%')
    assert.deepEqual(roots.blocks.map((block) => block.code), ['v0.3.0', 'v0.5.0', 'v0.4.0'], 'current first, then not-started by createdAt desc; completed versions are hidden')
    assert.deepEqual(roots.groupLabels, ['未开始版本'])
    assert.deepEqual(roots.groups, [
      { label: '未开始版本', versions: ['v0.5.0', 'v0.4.0'] },
    ], 'not-started versions use creation time desc; released versions are hidden from 总览')
    assert.ok(roots.blocks.slice(1).every((block) => block.expanded === 'false' && block.bodyHidden === true && block.rows.length === 0), 'other versions are collapsed by default without hidden task rows')
    assert.equal(roots.blocks[0].rows.length, 1, 'the current version body lists its milestone summary')

    const versionToggle = (code) => page.evaluate(`(() => {
      const block = document.querySelector('.sec-milestones .vblock[data-version-code="${code}"]');
      return block ? { expanded: block.querySelector('.vtoggle')?.getAttribute('aria-expanded'), hidden: block.querySelector('.vbody')?.hidden, rows: block.querySelectorAll('.mrow').length, controls: block.querySelector('.vtoggle')?.getAttribute('aria-controls'), bodyId: block.querySelector('.vbody')?.id } : null;
    })()`)
    await page.click('.sec-milestones .vblock[data-version-code="v0.5.0"] .vtoggle')
    await page.waitFor("document.querySelector('.sec-milestones .vblock[data-version-code=\"v0.5.0\"] .vtoggle')?.getAttribute('aria-expanded') === 'true'", { label: 'planning version expands' })
    let expanded = await versionToggle('v0.5.0')
    assert.equal(expanded.hidden, false)
    assert.equal(expanded.rows, 1, 'expanding a collapsed version reveals its milestone rows')
    assert.equal(expanded.controls, expanded.bodyId)
    assert.equal(await page.evaluate("document.querySelector('.sec-milestones .vblock[data-version-code=\"v0.4.0\"] .vtoggle')?.getAttribute('aria-expanded')"), 'false', 'expanding one version keeps the others collapsed')
    // A poll refresh keeps the user's explicit expansion state and the current version expanded.
    run(['note', 'progress', vDoing, '轮询刷新后仍保留版本展开状态'])
    await page.waitFor("document.querySelector('.sec-now')?.innerText.includes('轮询刷新后仍保留版本展开状态')", { label: 'overview polled refresh', timeout: 9000 })
    assert.equal((await versionToggle('v0.5.0')).expanded, 'true', 'explicitly expanded version stays open across polling')
    assert.equal((await versionToggle('v0.3.0')).expanded, 'true', 'current version stays expanded across polling')
    await page.click('.sec-milestones .vblock[data-version-code="v0.5.0"] .vtoggle')
    await page.waitFor("document.querySelector('.sec-milestones .vblock[data-version-code=\"v0.5.0\"] .vtoggle')?.getAttribute('aria-expanded') === 'false'", { label: 'version collapses again' })
    assert.equal((await versionToggle('v0.5.0')).rows, 0)

    // The collapsed latest-progress feed remains available on demand.
    await page.click('.sec-progress-feed .pf-toggle')
    await page.waitFor("document.querySelectorAll('.sec-progress-feed .pf-item').length >= 1", { label: 'latest progress expands' })
    assert.equal(await page.evaluate("document.querySelector('.sec-progress-feed .pf-toggle')?.getAttribute('aria-expanded')"), 'true')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('real browser: progress never shows 100% while work remains, even when done/total would round up', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-rounding')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    run(['version', 'create', 'v0.1.0', '--name', '进度取整验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '进度取整', '--description', '进度取整验收', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const doneId = run(['create', '--title', '已完成基线任务', '--priority', 'P1', '--milestone', milestone.code]).task.id
    run(['start', doneId]); run(['done', doneId, '--version', 'v0.1.0', '--evidence', '基线任务验收通过'])
    const doingId = run(['create', '--title', '仍在进行中的任务', '--priority', 'P0', '--milestone', milestone.code]).task.id
    run(['start', doingId])
    // 199 done + 1 doing = 199/200 = 99.5%, which Math.round alone would show
    // as 100%; the progress display must stay at 99% while work remains.
    const store = storeFor(root, CONFIG)
    await store.mutate('fixture_bulk_done', 'tester', (board) => {
      const base = board.tasks.find((task) => task.id === doneId)
      let nextId = Number(board.nextId) || 1
      const changed = []
      for (let index = 0; index < 198; index += 1) {
        const copy = structuredClone(base)
        copy.id = `T-${String(nextId).padStart(4, '0')}`
        copy.title = `已完成批量任务 ${index + 1}`
        nextId += 1
        board.tasks.push(copy)
        changed.push(copy.id)
      }
      board.nextId = nextId
      return { changedTasks: changed }
    })
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const base = `http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 1000, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1000, 900)
    await page.goto(base)
    await page.waitFor("document.querySelector('.hero-fig .bignum') && document.querySelector('.vhead--current')", { label: 'rounding fixture rendered' })
    const view = await page.evaluate(`({
      heroPct: document.querySelector('.hero-fig .bignum')?.textContent || '',
      heroFig: document.querySelector('.hero-fig')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      versionHead: document.querySelector('.vhead--current .vhead-fig')?.textContent || '',
      segments: [...document.querySelectorAll('.hero .pbar .pseg')].map((seg) => seg.dataset.status),
      counts: document.querySelector('.counts')?.innerText.replace(/\\s+/g, ' ').trim() || '',
    })`)
    assert.equal(view.heroPct, '99%', 'a finishing project with an unfinished task shows 99%, never 100%')
    assert.match(view.heroFig, /99% 199\/200 已完成/)
    assert.equal(view.versionHead, '199/200 完成 · 99%', 'version progress uses the same rounding cap')
    assert.deepEqual(view.segments, ['done', 'doing'], 'the bar keeps separate done and doing segments')
    assert.match(view.counts, /1 进行中/)
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
