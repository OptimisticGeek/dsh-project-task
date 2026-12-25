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
        line: section.querySelector('.inbox-line')?.textContent,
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
    assert.equal(phase2.title, '老板指令')
    assert.match(phase2.line, /共 3 条 · 未读 1 · 已读 1 · 完成 1/)
    assert.equal(phase2.warn, true, 'unread warning shown')
    // Newest first; statuses marked.
    assert.match(phase2.items[0].text, /补充安装文档/)
    assert.match(phase2.items[0].cls, /inbox-item--done/)
    // R3: the done instruction links to the task that handled it.
    assert.match(phase2.items[0].taskLink, new RegExp(`→ ${handled.task.id}`))
    assert.ok(phase2.items[0].taskHref, 'task link has an href')
    assert.match(phase2.items[2].text, /加急：检查导出功能/)
    assert.match(phase2.items[2].cls, /inbox-item--unread/)

    const api2 = await page.evaluate(`fetch('/api/progress?id=${encodeURIComponent(projectId)}', { headers: { Accept: 'application/json' } }).then((r) => r.json())`)
    assert.equal(api2.bossInbox.exists, true)
    assert.equal(api2.bossInbox.total, 3)
    assert.equal(api2.bossInbox.unread, 1)
    assert.equal(api2.bossInbox.acked, 1)
    assert.equal(api2.bossInbox.done, 1)
    assert.ok(Array.isArray(api2.bossInbox.items) && api2.bossInbox.items.length >= 1)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
