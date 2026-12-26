/**
 * R16 route A frontend (boss-approved): the progress page's quick-write
 * controls. Verifies in a real browser that the floating ⚡ composer sends a
 * context-prefixed instruction to POST /api/boss-instruction (landing in
 * BOSS-INBOX.md), and that a blocked row's 授权解除 button runs the guarded
 * unblock via POST /api/task-action.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('real browser: progress page quick-write controls send instructions and approve blockers', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-write-controls')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    assert.equal(runCli(world, root, ['create', '--title', '种子任务']).status, 0)
    const blocked = JSON.parse(runCli(world, root, ['create', '--title', '待授权卡点', '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', blocked]).status, 0)
    assert.equal(runCli(world, root, ['block', blocked, '--reason', '等老板拍板']).status, 0)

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

    // The blocked row carries a quick-authorize button.
    const approveCount = await page.evaluate(`document.querySelectorAll('.block-approve').length`)
    assert.ok(approveCount >= 1, 'blocked row shows an approve button')

    // Open the composer; choose type=blocked, pick the blocked object, click a
    // preset (fills the EDITABLE textarea with the auto-concatenated key
    // variable — never submits), then send.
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
    const inbox = await readFile(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), 'utf8')
    assert.match(inbox, new RegExp(`阻塞项 ${blocked}：`), 'composer wrote the preset instruction')

    // Approve the blocker via the page button (guarded unblock).
    await page.click('.block-approve')
    await sleep(900)
    const shown = JSON.parse(runCli(world, root, ['show', blocked, '--json']).stdout)
    assert.notEqual(shown.task.status, 'blocked', 'page approve unblocked the task')
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})