/**
 * Standalone progress/detail pages default to the dark palette regardless of
 * the OS/browser prefers-color-scheme preference (external browsers often
 * report light even when the user expects the dark board look).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: progress and detail pages default to dark even when the browser prefers light', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-dark-default')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    run(['version', 'create', 'v0.1.0', '--name', '深色默认验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '深色默认', '--description', '深色默认验收', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const taskId = run(['create', '--title', '深色页面任务', '--priority', 'P1', '--milestone', milestone.code]).task.id
    run(['start', taskId])

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 900, height: 800, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(900, 800)
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })

    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('#viewPanel')", { label: 'progress page rendered under light preference' })
    const progress = await page.evaluate(`(() => {
      const body = getComputedStyle(document.body);
      const root = getComputedStyle(document.documentElement);
      const surface = getComputedStyle(document.querySelector('.hero-summary'));
      return {
        bg: body.backgroundColor,
        color: body.color,
        scheme: root.colorScheme,
        meta: document.querySelector('meta[name="color-scheme"]')?.content || '',
        surface: surface.backgroundColor,
      };
    })()`)
    assert.equal(progress.bg, 'rgb(17, 24, 39)', 'progress page background stays dark under prefers-color-scheme: light')
    assert.equal(progress.color, 'rgb(236, 242, 255)', 'progress text uses the light-on-dark palette')
    assert.equal(progress.surface, 'rgb(25, 34, 51)', 'cards use the dark surface colour')
    assert.equal(progress.scheme, 'dark')
    assert.equal(progress.meta, 'dark')

    // Every tab shares the dark palette (versions/pool/branches use tokens too).
    await page.click('#viewTab-versions')
    await page.waitFor("document.querySelector('#versionDetail')", { label: 'versions tab rendered' })
    const versionBg = await page.evaluate("getComputedStyle(document.querySelector('.ver-head')).backgroundColor")
    assert.equal(versionBg, 'rgb(25, 34, 51)', 'version detail card is dark too')

    await page.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}#${taskId}`)
    await page.waitFor("document.getElementById('detail')?.hidden === false && document.getElementById('task-title')?.textContent === '深色页面任务'", { label: 'detail page rendered under light preference' })
    const detail = await page.evaluate(`(() => {
      const body = getComputedStyle(document.body);
      const root = getComputedStyle(document.documentElement);
      return {
        bg: body.backgroundColor,
        color: body.color,
        scheme: root.colorScheme,
        meta: document.querySelector('meta[name="color-scheme"]')?.content || '',
      };
    })()`)
    assert.equal(detail.bg, 'rgb(17, 24, 39)', 'detail page background stays dark under prefers-color-scheme: light')
    assert.equal(detail.color, 'rgb(236, 242, 255)')
    assert.equal(detail.scheme, 'dark')
    assert.equal(detail.meta, 'dark')
    await page.screenshot(path.join(world.home, 'dark-default.png'))
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
