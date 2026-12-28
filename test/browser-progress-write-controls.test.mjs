/**
 * R16 route A frontend (boss-approved): the progress page's quick-write
 * controls. Verifies in a real browser that the floating ⚡ composer sends a
 * context-prefixed instruction to POST /api/boss-instruction (landing in
 * BOSS-INBOX.md), and that a blocked row's 授权解除 button runs the guarded
 * unblock via POST /api/task-action.
 * T-0379 (R18): task-level reply options — a blocked task whose reason carries
 * decision markers renders task-dedicated reply chips (decision point line +
 * recommended chip + fill-on-click); doing tasks get progress/keep-advancing/
 * nudge chips; tasks without markers fall back to the type-level static
 * presets (R17 behavior unchanged: clicking fills the editable textarea,
 * never submits).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('real browser: quick-write controls send task-dedicated instructions and approve blockers', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  const previousStaleMs = process.env.PTASK_DOING_STALE_MS
  try {
    const root = await initProject(world, 'browser-write-controls')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    assert.equal(runCli(world, root, ['version', 'create', 'v1.0.0', '--name', '写控件验收', '--description', '目标/范围/验收口径', '--activate', '--by', 'tester']).status, 0)
    const milestone = JSON.parse(runCli(world, root, ['milestone', 'create', '--name', '写控件', '--description', '写控件验收', '--deliverable', '可验收交付物', '--by', 'tester', '--json']).stdout).milestone
    assert.equal(runCli(world, root, ['create', '--title', '种子任务', '--milestone', milestone.code]).status, 0)
    const blocked = JSON.parse(runCli(world, root, ['create', '--title', '待授权卡点', '--milestone', milestone.code, '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', blocked]).status, 0)
    assert.equal(runCli(world, root, ['block', blocked, '--reason', '等老板拍板']).status, 0)

    // T-0379 (R18): a blocked task whose reason carries decision markers.
    const marked = JSON.parse(runCli(world, root, ['create', '--title', '接口方案待拍板', '--milestone', milestone.code, '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', marked]).status, 0)
    assert.equal(runCli(world, root, ['block', marked, '--reason', '等老板拍板接口方案【决策点：接口改动走哪个方案】【候选：加字段｜新端点】【推荐：A】']).status, 0)

    // T-0379 (R18): a doing task with written progress (H1 chips).
    const doing = JSON.parse(runCli(world, root, ['create', '--title', '实现中的任务', '--milestone', milestone.code, '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', doing]).status, 0)
    assert.equal(runCli(world, root, ['note', 'progress', doing, '进行中：构建方案对比']).status, 0)

    // T-0379 (R18): a quiet doing task (H3 nudge chip). PTASK_DOING_STALE_MS=1
    // makes the display stale immediately; lease reclaim uses the separate
    // PTASK_RECLAIM_AFTER_MS (default 360 min), so nothing is reclaimed here.
    const staleTask = JSON.parse(runCli(world, root, ['create', '--title', '静默中的任务', '--milestone', milestone.code, '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', staleTask]).status, 0)
    assert.equal(runCli(world, root, ['note', 'progress', staleTask, '进行中：等待联调']).status, 0)
    process.env.PTASK_DOING_STALE_MS = '1'
    await sleep(20)

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const url = `http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 900, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(900, 900)
    await page.goto(url)
    await page.waitFor("document.querySelector('.boss-write-fab')", { label: 'write fab rendered' })

    // T-0406: the 阻塞 count chip is the jump entry to the single stuck-item
    // board (the 拍板 tab); row-level buttons are gone.
    await page.evaluate("(() => { const b = [...document.querySelectorAll('.count-jump')].find((x) => x.textContent.includes('阻塞')); b.click(); })()")
    await page.waitFor("document.querySelector('#viewTab-decision')?.getAttribute('aria-selected') === 'true'", { label: 'blocked chip jumps to 拍板 tab' })

    // Open the composer; a blocked task WITHOUT markers keeps the static
    // fallback: clicking a preset fills the EDITABLE textarea with the
    // auto-concatenated key variable (never submits), then send.
    await page.click('.boss-write-fab')
    await page.waitFor("document.querySelector('.boss-write-panel:not([hidden])')", { label: 'composer open' })
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[0].value = 'blocked';
      sels[0].dispatchEvent(new Event('change'));
    })()`)
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[1].value = ${JSON.stringify(blocked)};
      sels[1].dispatchEvent(new Event('change'));
    })()`)
    assert.ok(
      await page.evaluate(`!document.querySelector('.boss-write-authorize').hidden`),
      'blocker type reveals the in-panel quick-authorize button',
    )
    await page.click('.boss-write-preset')
    const filled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(filled, new RegExp(`^阻塞项 ${blocked}：`), 'preset fills the editable textarea with the auto-concatenated key variable')
    await page.click('.boss-write-send')
    await sleep(700)
    let inbox = await readFile(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), 'utf8')
    assert.match(inbox, new RegExp(`阻塞项 ${blocked}：`), 'composer wrote the preset instruction')

    // T-0379 (R18): switch the object to the marked blocked task — the
    // task-dedicated decision chips replace the static set (decision point
    // line + one recommended chip). Clicking the recommended chip fills the
    // editable textarea; sending lands the reply in BOSS-INBOX.md.
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[1].value = ${JSON.stringify(marked)};
      sels[1].dispatchEvent(new Event('change'));
    })()`)
    await page.waitFor("document.querySelector('.boss-write-decision')", { label: 'decision point line rendered' })
    const decisionText = await page.evaluate(`document.querySelector('.boss-write-decision').textContent`)
    assert.match(decisionText, /决策点：接口改动走哪个方案/, 'decision markers render a decision-point line')
    const recChips = await page.evaluate(`Array.from(document.querySelectorAll('.boss-write-preset--rec')).map((el) => el.textContent)`)
    assert.equal(recChips.length, 1, 'exactly one recommended chip')
    assert.match(recChips[0], /按推荐 · 方案 A：加字段/, 'recommended chip marks the recommended candidate')
    await page.click('.boss-write-preset--rec')
    const markedFilled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(markedFilled, new RegExp(`^阻塞项 ${marked}：同意按推荐方案 A（加字段）推进`), 'recommended chip fills the task-dedicated reply')
    await page.click('.boss-write-send')
    await sleep(700)
    inbox = await readFile(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), 'utf8')
    assert.match(inbox, new RegExp(`阻塞项 ${marked}：同意按推荐方案 A（加字段）推进`), 'composer wrote the task-dedicated decision reply')

    // T-0379 (R18): task type on a doing task with written progress — the
    // task-dedicated chips (confirm progress + keep advancing); the
    // confirm chip previews the progress in its tooltip.
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[0].value = 'task';
      sels[0].dispatchEvent(new Event('change'));
    })()`)
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[1].value = ${JSON.stringify(doing)};
      sels[1].dispatchEvent(new Event('change'));
    })()`)
    const taskChipTexts = await page.evaluate(`Array.from(document.querySelectorAll('.boss-write-preset')).map((el) => el.textContent)`)
    assert.ok(taskChipTexts.some((text) => text === '确认进度并汇报'), 'doing task gets a confirm-progress chip')
    assert.ok(taskChipTexts.some((text) => text === '继续推进'), 'doing task gets a keep-advancing chip')
    const confirmChipTitle = await page.evaluate(`(() => {
      const chips = Array.from(document.querySelectorAll('.boss-write-preset'));
      const target = chips.find((el) => el.textContent === '确认进度并汇报');
      return target ? target.title : '';
    })()`)
    assert.match(confirmChipTitle, /构建方案对比/, 'confirm-progress chip previews the written progress')
    await page.evaluate(`(() => {
      const chips = Array.from(document.querySelectorAll('.boss-write-preset'));
      const target = chips.find((el) => el.textContent === '继续推进');
      target.click();
    })()`)
    const doingFilled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(doingFilled, new RegExp(`^任务 ${doing}：继续推进该任务`), 'keep-advancing chip fills the task instruction')

    // T-0379 (R18): a quiet doing task gets the nudge chip (H3), visually
    // distinct from the regular chips.
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[1].value = ${JSON.stringify(staleTask)};
      sels[1].dispatchEvent(new Event('change'));
    })()`)
    const staleChipTexts = await page.evaluate(`Array.from(document.querySelectorAll('.boss-write-preset')).map((el) => el.textContent)`)
    assert.ok(staleChipTexts.some((text) => text === '催办写回进度'), 'quiet doing task gets a nudge chip')
    const warnChips = await page.evaluate(`document.querySelectorAll('.boss-write-preset--warn').length`)
    assert.equal(warnChips, 1, 'nudge chip is visually distinct')

    // Approve the original blocker via the ⚡ panel's guarded unblock
    // (T-0405: the row-level 授权解除 was removed).
    const panelHidden = await page.evaluate("document.querySelector('.boss-write-panel')?.hidden !== false")
    if (panelHidden) await page.click('.boss-write-fab')
    await page.waitFor("document.querySelector('.boss-write-panel:not([hidden])')", { label: 'composer open for approve' })
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[0].value = 'blocked';
      sels[0].dispatchEvent(new Event('change'));
      sels[1].value = ${JSON.stringify(blocked)};
      sels[1].dispatchEvent(new Event('change'));
    })()`)
    await page.click('.boss-write-authorize')
    await sleep(900)
    const shown = JSON.parse(runCli(world, root, ['show', blocked, '--json']).stdout)
    assert.notEqual(shown.task.status, 'blocked', 'page approve unblocked the task')
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    if (previousStaleMs === undefined) delete process.env.PTASK_DOING_STALE_MS
    else process.env.PTASK_DOING_STALE_MS = previousStaleMs
    await cleanupWorld(world)
  }
})
