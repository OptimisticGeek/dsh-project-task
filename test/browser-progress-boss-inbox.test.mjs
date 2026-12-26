/**
 * R1 (continuous loop): the progress page shows the boss instruction channel.
 * The boss writes instructions in BOSS-INBOX.md; their page now surfaces the
 * channel state (counts + newest instructions with read/done marks) so the
 * input channel is visible without running any command. No inbox → no section
 * (page stays clean). Read-only: the page never writes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('real browser: progress page surfaces boss instruction channel state; absent inbox stays clean', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-boss-inbox')
    // Point BOTH the spawned CLIs (worldEnv inherits process.env) and the
    // in-process detail server at the isolated global database, or the server
    // validates against the real user's sqlite and 404s the project.
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    // The global SQLite project row appears on the first write; the progress
    // API requires it (same as every other browser-progress fixture).
    assert.equal(runCli(world, root, ['create', '--title', '种子任务']).status, 0)
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const url = `${origin}/progress?id=${encodeURIComponent(projectId)}`
    browser = await launchBrowser({ width: 880, height: 886, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 886)

    // Phase 1: no inbox file → no section, API reports exists:false.
    await page.goto(url)
    await page.waitFor("document.querySelector('.view-panel') && document.querySelector('.counts')", { label: 'progress page rendered' })
    const phase1 = await page.evaluate(`(() => ({
      section: Boolean(document.querySelector('.sec-inbox')),
      api: null,
    }))()`)
    assert.equal(phase1.section, false, 'no inbox → no boss-instruction section')
    const api1 = await page.evaluate(`fetch('/api/progress?id=${encodeURIComponent(projectId)}', { headers: { Accept: 'application/json' } }).then((r) => r.json())`)
    assert.equal(api1.bossInbox.exists, false)

    // Phase 2: three instructions, one acked, one done → section with counts.
    const inboxFile = path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md')
    await mkdir(path.dirname(inboxFile), { recursive: true })
    await writeFile(inboxFile, ['- 加急：检查导出功能', '- 下周汇报进展', '- 补充安装文档'].join('\n'), 'utf8')
    // Mark states through the public CLI surface (the same path the agent uses).
    assert.equal(runCli(world, root, ['inbox', 'ack', '2']).status, 0)
    // R3: the done instruction is handled by a real task — link it.
    const handled = JSON.parse(runCli(world, root, ['create', '--title', '检查导出功能', '--json']).stdout)
    assert.equal(runCli(world, root, ['inbox', 'done', '3', '--task', handled.task.id]).status, 0)

    // The progress API caches for 4s; wait it out, then reload.
    await sleep(4300)
    await page.goto(url)
    await page.waitFor("document.querySelector('.view-panel') && document.querySelector('.counts')", { label: 'progress page re-rendered' })
    const phase2 = await page.evaluate(`(() => {
      const section = document.querySelector('.sec-inbox');
      if (!section) return { section: false };
      return {
        section: true,
        title: section.querySelector('.sec-title')?.textContent,
        counts: Array.from(section.querySelectorAll('.inbox-count')).map((node) => node.textContent),
        warn: Boolean(section.querySelector('.inbox-warn')),
        items: [...section.querySelectorAll('.inbox-item')].map((node) => ({
          text: node.textContent,
          cls: node.className,
          taskLink: node.querySelector('.inbox-task')?.textContent || null,
          taskHref: node.querySelector('.inbox-task')?.getAttribute('href') || null,
        })),
      };
    })()`)
    assert.equal(phase2.section, true, 'inbox section rendered')
    assert.equal(phase2.title, '我的指令')
    assert.deepEqual(phase2.counts, ['共 3 条', '未读 1 条', '已读 1 条', '完成 1 条'], 'count pills replace the dense comma-run (T-0395)')
    assert.equal(phase2.warn, true, 'unread warning shown')
    // R8: unread first (top priority), then newest read/completed; statuses marked.
    assert.match(phase2.items[0].text, /加急：检查导出功能/)
    assert.match(phase2.items[0].cls, /inbox-item--unread/)
    // R3: the done instruction links to the task that handled it.
    assert.match(phase2.items[1].text, /补充安装文档/)
    assert.match(phase2.items[1].cls, /inbox-item--done/)
    assert.match(phase2.items[1].taskLink, new RegExp(`→ ${handled.task.id}`))
    assert.match(phase2.items[1].taskLink, /检查导出功能/, 'task title shown beside the id (T-0396)')
    assert.match(phase2.items[1].text, /处理 /, 'handled timestamp shown on the handled item (T-0396)')
    assert.ok(phase2.items[1].taskHref, 'task link has an href')
    assert.match(phase2.items[2].text, /下周汇报进展/)

    const api2 = await page.evaluate(`fetch('/api/progress?id=${encodeURIComponent(projectId)}', { headers: { Accept: 'application/json' } }).then((r) => r.json())`)
    assert.equal(api2.bossInbox.exists, true)
    assert.equal(api2.bossInbox.total, 3)
    assert.equal(api2.bossInbox.unread, 1)
    assert.equal(api2.bossInbox.acked, 1)
    assert.equal(api2.bossInbox.done, 1)
    assert.ok(Array.isArray(api2.bossInbox.items) && api2.bossInbox.items.length >= 1)

    // Phase 3 (R8): the motivating bug — an OLD unread instruction must stay
    // visible even when newer read ones would push it past the 5-item cap.
    // 7 instructions: #1 (old) unread, #2-#7 (newer) acked. A plain "newest 5"
    // cap would show #3-#7 and hide #1; unread-first keeps #1 on top.
    await writeFile(inboxFile, ['- 旧未读指令', '- 二', '- 三', '- 四', '- 五', '- 六', '- 七'].join('\n'), 'utf8')
    for (const n of [2, 3, 4, 5, 6, 7]) {
      assert.equal(runCli(world, root, ['inbox', 'ack', String(n)]).status, 0, `ack ${n}`)
    }
    await sleep(4300) // wait out the 4s progress API cache
    const api3 = await page.evaluate(`fetch('/api/progress?id=${encodeURIComponent(projectId)}', { headers: { Accept: 'application/json' } }).then((r) => r.json())`)
    assert.equal(api3.bossInbox.total, 7)
    assert.equal(api3.bossInbox.unread, 1)
    assert.ok(api3.bossInbox.items.length <= 5, 'projection stays capped at 5')
    assert.equal(api3.bossInbox.items[0].n, 1, 'old unread instruction prioritized to the top')
    assert.equal(api3.bossInbox.items[0].status, 'unread')
    assert.ok(api3.bossInbox.items.some((item) => item.n === 1), 'old unread instruction is included, not hidden by newer read items')
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
