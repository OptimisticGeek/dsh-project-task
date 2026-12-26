/**
 * T-0380 (R19): the progress page's decision card + "待你拍板" aggregation.
 * Verifies in a real browser that a blocked task with a structured decision
 * card renders task-dedicated reply chips (option labels win over the R18
 * reason markers), that the 待你拍板 section aggregates boss-waiting items
 * with the fab badge, and that a section chip opens the composer pre-filled
 * (editable, never auto-submitted — the R17 principle).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const CARD = JSON.stringify({
  question: '接口改动走哪个方案？',
  options: [
    { label: '加字段', sendText: '同意按方案二（加字段）推进', recommended: true, why: '改动面小' },
    { label: '新端点', sendText: '用方案三（新端点），注意补审计边界' },
  ],
})

test('real browser: decision card chips and the awaiting-decision aggregation', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-decision-card')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    // D1: blocked WITH a structured decision card (and marker-laden reason —
    // the card must win over the markers).
    const withCard = JSON.parse(runCli(world, root, ['create', '--title', '接口方案待拍板', '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', withCard]).status, 0)
    assert.equal(runCli(world, root, [
      'block', withCard,
      '--reason', '等老板拍板接口方案【决策点：接口改动走哪个方案】【候选：甲｜乙】【推荐：甲】',
      '--waiting-on', 'boss',
      '--decision', CARD,
    ]).status, 0)

    // D2: blocked waiting on the boss WITHOUT a card — aggregates with a
    // waiting label but no chips.
    const noCard = JSON.parse(runCli(world, root, ['create', '--title', '范围待确认', '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', noCard]).status, 0)
    assert.equal(runCli(world, root, ['block', noCard, '--reason', '范围口径需老板确认', '--waiting-on', 'boss']).status, 0)

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const url = `http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 900, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(900, 900)
    await page.goto(`${url}&view=decision`)
    await page.waitFor("document.querySelector('.boss-write-fab')", { label: 'write fab rendered' })

    // The 待你拍板 section aggregates both boss-waiting items.
    await page.waitFor("document.querySelector('.sec-awaiting')", { label: 'awaiting-decision section' })
    const collapsedByDefault = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-opts')).length > 0 && Array.from(document.querySelectorAll('.sec-awaiting .adec-opts')).every((el) => el.hidden)`)
    assert.equal(collapsedByDefault, true, 'options collapsed by default (T-0394)')
    await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-toggle')).forEach((el) => el.click())`)
    const decisionBadge = await page.evaluate("document.querySelector('#viewTab-decision .tab-badge')?.textContent || null")
    assert.equal(decisionBadge, '2', 'the 待拍板 tab carries a count badge for non-healthy items (T-0398)')
    assert.equal(await page.evaluate("document.querySelector('#viewTab-decision .tab-badge')?.className.includes('tab-badge--amber')"), true, 'decision badge is amber')
    assert.equal(await page.evaluate("document.querySelector('#viewTab-branches .tab-badge')?.textContent || null"), null, 'no branch badge without branch risk (T-0398)')
    const title = await page.evaluate(`document.querySelector('.sec-awaiting .sec-title').textContent`)
    assert.match(title, /待你拍板 \(2\)/, 'section title counts both items')
    const sectionRows = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-row')).map((row) => row.textContent)`)
    assert.equal(sectionRows.length, 2)
    assert.ok(sectionRows.some((text) => text.includes(withCard) && text.includes('接口改动走哪个方案？')), 'card row shows the question')
    assert.ok(sectionRows.some((text) => text.includes(noCard) && text.includes('范围口径需老板确认') && text.includes('等待：老板/决策')), 'cardless row shows the waiting label')
    const sectionChips = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-opt .adec-opt-label')).map((el) => el.textContent)`)
    // T-0391/T-0393: card row options first, then the card-less row's generic
    // fallback options, rendered as full-width rows with complete labels.
    assert.deepEqual(sectionChips, ['加字段', '新端点', '按理由收口', '再议', '暂缓'], 'card options then generic fallback options')
    const whyLines = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-opt-why')).map((el) => el.textContent)`)
    assert.ok(whyLines.includes('改动面小'), 'card option why renders inline, not only in a tooltip')

    // The fab badge counts the awaiting items; the blocked row carries 待拍板.
    const badge = await page.evaluate(`(() => {
      const el = document.querySelector('.boss-write-badge');
      return el && !el.hidden ? el.textContent : null;
    })()`)
    assert.equal(badge, '2', 'fab badge shows the awaiting count')
    // The blockers list collapses to the first row; expand so the card row
    // (and its 待拍板 chip) is in the DOM.
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('.block-list')", { label: 'overview blockers rendered' })
    const earlyMore = await page.evaluate(`!!document.querySelector('.block-more')`)
    if (earlyMore) await page.click('.block-more')
    const decisionChips = await page.evaluate(`document.querySelectorAll('.block-decision').length`)
    assert.ok(decisionChips >= 1, 'blocked row with a card shows the 待拍板 chip')
    await page.click('#viewTab-decision')
    await page.waitFor("document.querySelector('#viewTab-decision')?.getAttribute('aria-selected') === 'true'", { label: 'back on decision view' })

    // Composer: blocked type + the card task — chips come from the decision
    // card (option labels), NOT the reason markers (方案 A/B would be the
    // marker fallback). Clicking the recommended chip fills the editable
    // textarea; sending lands in BOSS-INBOX.md.
    await page.click('.boss-write-fab')
    await page.waitFor("document.querySelector('.boss-write-panel:not([hidden])')", { label: 'composer open' })
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[0].value = 'blocked';
      sels[0].dispatchEvent(new Event('change'));
    })()`)
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[1].value = ${JSON.stringify(withCard)};
      sels[1].dispatchEvent(new Event('change'));
    })()`)
    await page.waitFor("document.querySelector('.boss-write-decision')", { label: 'question line rendered' })
    const questionLine = await page.evaluate(`document.querySelector('.boss-write-decision').textContent`)
    assert.match(questionLine, /接口改动走哪个方案？/, 'the card question renders above the chips')
    const composerChips = await page.evaluate(`Array.from(document.querySelectorAll('.boss-write-panel .boss-write-preset')).map((el) => el.textContent)`)
    assert.deepEqual(composerChips, ['加字段', '新端点'], 'card option labels win over reason markers')
    const recChip = await page.evaluate(`(() => {
      const el = document.querySelector('.boss-write-preset--rec');
      return el ? el.textContent : null;
    })()`)
    assert.equal(recChip, '加字段', 'the recommended option is highlighted')
    // Scope to the composer panel: the 待你拍板 section also carries a
    // recommended chip and comes first in DOM order (the overlay appends to
    // documentElement, after body).
    await page.evaluate(`(() => {
      const chip = document.querySelector('.boss-write-panel .boss-write-preset--rec');
      chip.click();
    })()`)
    const filled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(filled, new RegExp(`^阻塞项 ${withCard}：同意按方案二（加字段）推进`), 'chip fills the id-prefixed instruction (editable)')
    await page.click('.boss-write-send')
    await sleep(700)
    const inbox = await readFile(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), 'utf8')
    assert.match(inbox, new RegExp(`阻塞项 ${withCard}：同意按方案二（加字段）推进`), 'composer wrote the card reply')

    // A chip inside the 待你拍板 section opens the composer pre-filled with
    // the OTHER option (the section stays usable after sending).
    await page.evaluate(`(() => {
      const opts = Array.from(document.querySelectorAll('.sec-awaiting .adec-opt'));
      const target = opts.find((el) => el.querySelector('.adec-opt-label').textContent === '新端点');
      target.click();
    })()`)
    await page.waitFor("document.querySelector('.boss-write-panel:not([hidden])')", { label: 'composer reopened by section chip' })
    const sectionFilled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(sectionFilled, new RegExp(`^阻塞项 ${withCard}：用方案三（新端点），注意补审计边界`), 'section chip opens the composer pre-filled')
    const selected = await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      return { type: sels[0].value, object: sels[1].value };
    })()`)
    assert.deepEqual(selected, { type: 'blocked', object: withCard }, 'section chip selects type+object')

    // Approving the card task's blocker removes it from the aggregation.
    await page.evaluate(`(() => { document.querySelector('.boss-write-cancel').click(); })()`)
    await page.click('#viewTab-overview')
    await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true'", { label: 'overview for approve' })
    // The list may already be expanded (early expansion above); only toggle
    // when the target row is not in the DOM.
    const wrapPresent = await page.evaluate(`(() => {
      const wraps = Array.from(document.querySelectorAll('.block-approve-wrap'));
      return wraps.some((wrap) => {
        const idEl = wrap.querySelector('.block-id');
        return idEl && idEl.textContent === ${JSON.stringify(withCard)};
      });
    })()`)
    if (!wrapPresent) {
      const hasMore = await page.evaluate(`!!document.querySelector('.block-more')`)
      if (hasMore) await page.click('.block-more')
    }
    await page.evaluate(`(() => {
      const wraps = Array.from(document.querySelectorAll('.block-approve-wrap'));
      const target = wraps.find((wrap) => {
        const idEl = wrap.querySelector('.block-id');
        return idEl && idEl.textContent === ${JSON.stringify(withCard)};
      });
      if (target) target.querySelector('.block-approve').click();
    })()`)
    await sleep(900)
    // The page refreshes on its poll cycle (≤3s); the write endpoint drops the
    // projection cache, so the next poll sees the unblock right away. Wait
    // deterministically instead of racing one fixed sleep.
    let badgeAfter = null
    for (let i = 0; i < 16; i += 1) {
      await sleep(500)
      badgeAfter = await page.evaluate(`(() => {
        const el = document.querySelector('.boss-write-badge');
        return el && !el.hidden ? el.textContent : null;
      })()`)
      if (badgeAfter === '1') break
    }
    assert.equal(badgeAfter, '1', 'badge drops after the card task unblocks')
    const shown = JSON.parse(runCli(world, root, ['show', withCard, '--json']).stdout)
    assert.notEqual(shown.task.status, 'blocked', 'page approve unblocked the card task')
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('real browser: card-less blocked tasks render derived or generic action chips', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-decision-derived')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')

    // Lettered options inside the reason → parsed derived chips.
    const lettered = JSON.parse(runCli(world, root, ['create', '--title', '收口方式待拍板', '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', lettered]).status, 0)
    assert.equal(runCli(world, root, ['block', lettered, '--reason', '待老板拍板收口方式：A) 按证据关闭；B) 跑验收 smoke 后关闭', '--waiting-on', 'boss']).status, 0)
    // Unparseable reason → generic fallback chips.
    const plain = JSON.parse(runCli(world, root, ['create', '--title', '等客户确认', '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', plain]).status, 0)
    assert.equal(runCli(world, root, ['block', plain, '--reason', '待老板拍板：等客户书面确认口径', '--waiting-on', 'boss']).status, 0)

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 900, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(900, 900)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=decision`)
    await page.waitFor("document.querySelector('.sec-awaiting .adec-opt .adec-opt-label')", { label: 'option rows render for card-less items' })
    const rows = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-row')).map((row) => ({
      text: row.textContent,
      chips: Array.from(row.querySelectorAll('.adec-opt .adec-opt-label')).map((el) => el.textContent),
    }))`)
    assert.equal(rows.length, 2)
    const letteredRow = rows.find((row) => row.text.includes(lettered))
    const plainRow = rows.find((row) => row.text.includes(plain))
    assert.ok(letteredRow && plainRow, 'both card-less rows present')
    assert.deepEqual(letteredRow.chips, ['A) 按证据关闭', 'B) 跑验收 smoke 后关闭'], 'reason-derived options render as full-label rows (no truncation)')
    assert.deepEqual(plainRow.chips, ['按理由收口', '再议', '暂缓'], 'unparseable reason falls back to generic options')

    // T-0395: options start collapsed; clicking the card body toggles them.
    const collapsedNow = await page.evaluate(`Array.from(document.querySelectorAll('.sec-awaiting .adec-opts')).every((el) => el.hidden)`)
    assert.equal(collapsedNow, true, 'derived rows start collapsed')
    await page.evaluate(`(() => {
      const target = Array.from(document.querySelectorAll('.sec-awaiting .adec-row')).find((row) => row.textContent.includes(${JSON.stringify(lettered)}));
      target.click();
    })()`)
    const expandedNow = await page.evaluate(`(() => {
      const target = Array.from(document.querySelectorAll('.sec-awaiting .adec-row')).find((row) => row.textContent.includes(${JSON.stringify(lettered)}));
      return !target.querySelector('.adec-opts').hidden;
    })()`)
    assert.equal(expandedNow, true, 'clicking the card body expands the options (T-0395)')
    // A derived option row opens the composer pre-filled (editable, never auto-sent).
    await page.evaluate(`(() => {
      const target = Array.from(document.querySelectorAll('.sec-awaiting .adec-row')).find((row) => row.textContent.includes(${JSON.stringify(lettered)}));
      target.querySelector('.adec-opt').click();
    })()`)
    await page.waitFor("document.querySelector('.boss-write-panel:not([hidden])')", { label: 'composer reopened by derived chip' })
    const filled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(filled, new RegExp(`^阻塞项 ${lettered}：按证据关闭`), 'derived chip opens the composer pre-filled (editable)')
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})