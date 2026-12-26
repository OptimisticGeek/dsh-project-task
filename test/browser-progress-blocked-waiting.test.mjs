/**
 * T-0327 UI projection: the progress page's blocker list (卡点) shows the
 * structured waiting info — who/what is waited on (waiting-on chip), the
 * review date with overdue emphasis, and the owner in the row tooltip — so
 * the boss view shows the blocker's shape instead of only free text. Legacy
 * blocked tasks (no blockMeta) render exactly as before (no chip).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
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

test('real browser: blocker rows show structured waiting info; legacy rows unchanged', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-blocked-waiting')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const past = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)

    const clientTask = run(['create', '--title', '等客户确认口径', '--priority', 'P1']).task.id
    run(['start', clientTask])
    run(['block', clientTask, '--reason', '等客户确认交付口径', '--waiting-on', 'client', '--owner', '小王', '--review-on', past])

    const bossTask = run(['create', '--title', '等老板拍板预算', '--priority', 'P1']).task.id
    run(['start', bossTask])
    run(['block', bossTask, '--reason', '等老板拍板预算', '--waiting-on', 'boss', '--review-on', future])

    const legacyTask = run(['create', '--title', '旧式阻塞无结构', '--priority', 'P2']).task.id
    run(['start', legacyTask])
    run(['block', legacyTask, '--reason', '等环境恢复'])

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const url = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 880, height: 886, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 886)
    await page.goto(url)
    await page.waitFor("document.querySelector('.view-panel') && document.querySelector('.counts')", { label: 'progress page rendered' })
    // Expand the blocker list (default shows only the first row).
    const hasMore = await page.evaluate("Boolean(document.querySelector('.block-more'))")
    if (hasMore) {
      await page.click('.block-more')
      await page.waitFor("document.querySelector('#blockList')?.querySelectorAll('.block-row').length >= 3", { label: 'blocker list expanded' })
    }

    const rows = await page.evaluate(`(() => {
      const section = [...document.querySelectorAll('.sec')].find((node) => node.querySelector('.sec-title')?.textContent === '卡点');
      if (!section) return null;
      return [...section.querySelectorAll('.block-row')].map((row) => ({
        id: row.querySelector('.block-id')?.textContent,
        text: row.querySelector('.block-text')?.textContent,
        waiting: row.querySelector('.block-waiting')?.textContent || null,
        review: row.querySelector('.block-review')?.textContent || null,
        overdue: Boolean(row.querySelector('.block-review--overdue')),
        title: row.getAttribute('title') || '',
      }));
    })()`)
    assert.ok(Array.isArray(rows), 'blocker section rendered')
    const hint = await page.evaluate("(() => { const s = document.querySelector('#blockList')?.closest('section'); return s?.querySelector('.sec-hint')?.textContent || '' })()")
    assert.match(hint, /等您拍板/, 'blockers section explains the 拍板 subset (T-0402)')
    const goLinks = await page.evaluate("document.querySelectorAll('.block-go-decision').length")
    assert.ok(goLinks >= 1, 'boss-waiting blocker rows carry a jump to the 拍板 tab')
    // T-0404: triage order puts the boss's own queue first; every blocked row
    // keeps its actions inside one right-slot cluster (never a full-width bar).
    assert.equal(rows[0].id, bossTask, 'boss-waiting rows sort to the top (T-0404 triage order)')
    const clustered = await page.evaluate("[...document.querySelectorAll('.block-approve-wrap')].every((w) => w.querySelector('.block-actions'))")
    assert.ok(clustered, 'every blocked row keeps its action inside one right-slot cluster (T-0404)')
    const actionsOf = (id) => page.evaluate(`(() => {
      const wrap = [...document.querySelectorAll('.block-approve-wrap')].find((w) => w.querySelector('.block-id')?.textContent === ${JSON.stringify(id)});
      return { go: Boolean(wrap && wrap.querySelector('.block-go-decision')), approve: Boolean(wrap && wrap.querySelector('.block-approve')) };
    })()`)
    const bossActions = await actionsOf(bossTask)
    assert.ok(bossActions.go && bossActions.approve, 'boss-waiting row offers 去拍板 plus a quiet 授权解除 (T-0404)')
    const clientActions = await actionsOf(clientTask)
    assert.ok(clientActions.approve && !clientActions.go, 'external-wait row carries only the 授权解除 override (T-0404)')
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))

    // Structured rows: waiting chip + review date; the past review is overdue.
    assert.equal(byId[clientTask].waiting, '等待：客户')
    assert.match(byId[clientTask].review, new RegExp(`复核 ${past}`))
    assert.equal(byId[clientTask].overdue, true)
    assert.match(byId[clientTask].title, /小王/, 'owner lives in the row tooltip')
    assert.match(byId[clientTask].text, /等客户确认交付口径/)

    assert.equal(byId[bossTask].waiting, '等待：老板/决策')
    assert.match(byId[bossTask].review, new RegExp(`复核 ${future}`))
    assert.equal(byId[bossTask].overdue, false)

    // Legacy blocked task: no chip, reason text still shown (compatibility).
    assert.equal(byId[legacyTask].waiting, null)
    assert.equal(byId[legacyTask].review, null)
    assert.match(byId[legacyTask].text, /等环境恢复/)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})