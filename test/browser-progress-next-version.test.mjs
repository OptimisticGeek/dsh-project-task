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

// “接下来”始终只显示当前激活版本的任务，并在每行标明所属版本。
test('real browser: overview next-up lists only tasks of the active version and labels each row with its version', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-next-version')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    run(['version', 'create', 'v1.0.0', '--name', '当前激活版本', '--description', '目标/范围/验收口径', '--activate'], 'create active version')
    const m1 = run(['milestone', 'create', '--name', '当前里程碑', '--description', '目标', '--deliverable', '交付物'], 'create m1').milestone
    const activeTask = run(['create', '--title', '当前版本的待办任务', '--priority', 'P1', '--milestone', m1.code], 'create active task').task.id
    // Another existing but non-active version, plus a version-less pool task.
    run(['version', 'create', 'v2.0.0', '--name', '尚未激活的版本', '--description', '目标/范围/验收口径'], 'create planning version')
    const m2 = run(['milestone', 'create', '--name', '规划里程碑', '--version', 'v2.0.0', '--description', '目标', '--deliverable', '交付物'], 'create m2').milestone
    const otherTask = run(['create', '--title', '其他版本的待办任务', '--priority', 'P0', '--milestone', m2.code], 'create other-version task').task.id
    const poolTask = run(['create', '--title', '需求池里的待办想法', '--priority', 'P0'], 'create pool task').task.id

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 1000, height: 1100, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1000, 1100)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.view-panel .sec-next a.next-row')", { label: 'next-up rows rendered' })
    const view = await page.evaluate(`(() => {
      const sec = document.querySelector('.view-panel .sec-next');
      const rows = [...(sec?.querySelectorAll('a.next-row') || [])];
      return {
        title: sec?.querySelector('.sec-title')?.textContent || '',
        ids: rows.map((row) => row.querySelector('.t-id')?.textContent || ''),
        versions: rows.map((row) => row.querySelector('.next-version')?.textContent || ''),
        versionTitles: rows.map((row) => row.querySelector('.next-version')?.getAttribute('title') || ''),
      };
    })()`)
    assert.equal(view.title, '接下来')
    assert.deepEqual(view.ids, [activeTask], `only the active version's ready task is listed (other=${otherTask}, pool=${poolTask})`)
    assert.deepEqual(view.versions, ['v1.0.0'], 'each next-up row carries its version label')
    assert.match(view.versionTitles[0], /v1\.0\.0/)
    // The active version label also appears on the version dashboard side; the planning version never leaks in.
    const bodyText = await page.evaluate("document.querySelector('.view-panel')?.innerText || ''")
    assert.match(bodyText, /当前版本的待办任务/)
    assert.doesNotMatch(view.ids.join(','), new RegExp(otherTask))
    assert.doesNotMatch(view.ids.join(','), new RegExp(poolTask))
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
