import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0

function gitAt(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { windowsHide: true, encoding: 'ascii', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function initRepo(dir, branch) {
  gitAt(dir, 'init', '--quiet', '--initial-branch=main')
  gitAt(dir, 'config', 'user.email', 'test@example.com')
  gitAt(dir, 'config', 'user.name', 'Tester')
  gitAt(dir, 'commit', '--allow-empty', '--quiet', '-m', 'init')
  if (branch && branch !== 'main') gitAt(dir, 'checkout', '--quiet', '-b', branch)
}

test('real browser: a workspace without its own .git shows each nested primary repository branch and counts linked worktrees', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'multi-repo-workspace')
    const apiRepo = path.join(root, 'api')
    const workerRepo = path.join(root, 'worker')
    await mkdir(apiRepo, { recursive: true })
    await mkdir(workerRepo, { recursive: true })
    const apiBranch = 'feature/api-permissions'
    const workerBranch = 'feature/workspace-branch-display'
    initRepo(apiRepo, apiBranch)
    initRepo(workerRepo, workerBranch)
    gitAt(workerRepo, 'worktree', 'add', '--quiet', '-b', 'feature/worker-side', path.join(root, 'worker-side'), 'main')
    assert.equal(runCli(world, root, ['version', 'create', 'v1.0.0', '--name', '多仓工作区验收', '--description', '目标/范围/验收口径', '--activate', '--by', 'tester']).status, 0)
    const milestone = JSON.parse(runCli(world, root, ['milestone', 'create', '--name', '多仓工作区', '--description', '多仓工作区验收', '--deliverable', '可验收交付物', '--by', 'tester', '--json']).stdout).milestone
    const created = runCli(world, root, ['create', '--title', '多仓工作区进度验收', '--priority', 'P1', '--milestone', milestone.code, '--by', 'tester', '--json'])
    assert.equal(created.status, 0, created.stderr || created.stdout)

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const api = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    assert.equal(api.ok, true)
    assert.equal(api.branch, null)
    assert.deepEqual(api.repositories, [
      { name: 'api', branch: apiBranch, worktreeCount: 0 },
      { name: 'worker', branch: workerBranch, worktreeCount: 1 },
    ])
    assert.equal(JSON.stringify(api).includes(root.replace(/\\/g, '\\\\')), false, 'workspace absolute paths never enter the API payload')

    browser = await launchBrowser({ width: 1280, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.counts') && document.querySelectorAll('#ctxMeta .ctx-branch').length === 2", { label: 'workspace branches rendered', timeout: 9000 })
    const inspect = `(() => {
      const meta = document.getElementById('ctxMeta')
      const chips = [...document.querySelectorAll('#ctxMeta .ctx-branch')].map((chip) => {
        const name = chip.querySelector('.ctx-branch__name')
        const css = name ? getComputedStyle(name) : null
        const rect = chip.getBoundingClientRect()
        return { repo: chip.querySelector('.ctx-branch__repo')?.textContent || '', branch: name?.textContent || '', title: chip.title, overflow: css?.textOverflow || '', whiteSpace: css?.whiteSpace || '', right: Math.round(rect.right), width: Math.round(rect.width) }
      })
      return {
        text: (meta?.innerText || '').replace(/\\s+/g, ' ').trim(),
        groupTitle: meta?.querySelector('.ctx-branches')?.title || '',
        chips,
        worktrees: meta?.querySelector('.ctx-worktrees')?.textContent || '',
        worktreesTitle: meta?.querySelector('.ctx-worktrees')?.title || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        viewport: window.innerWidth,
        rawHtmlPath: meta?.innerHTML.includes(${JSON.stringify(root)}) || false,
        body: document.getElementById('body')?.innerText || '',
        fullLink: document.querySelector('#ctxMeta .ctx-link')?.getAttribute('href') || '',
      }
    })()`

    let view = await page.evaluate(inspect)
    assert.deepEqual(view.chips.map((chip) => [chip.repo, chip.branch]), [['api', apiBranch], ['worker', workerBranch]], 'one chip per primary checkout, deterministic folder-name order')
    assert.equal(view.chips[0].title, `api · 分支 ${apiBranch}`)
    assert.equal(view.chips[1].title, `worker · 分支 ${workerBranch}`)
    assert.match(view.groupTitle, /多仓库工作区/)
    assert.equal(view.worktrees, '另有 1 个工作树')
    assert.match(view.worktreesTitle, /主检出/)
    assert.ok(view.text.includes('api') && view.text.includes(apiBranch) && view.text.includes('worker') && view.text.includes(workerBranch))
    assert.ok(view.text.includes('完整进度页'))
    assert.equal(view.rawHtmlPath, false, 'absolute workspace paths never appear in the rendered header')
    assert.equal(view.body.includes('多仓工作区进度验收'), true, 'the rest of the progress page still renders the project')
    assert.equal(view.fullLink, `/detail?id=${encodeURIComponent(projectId)}#overview`)
    assert.ok(view.overflow <= 0)

    await page.setViewport(390, 900)
    await new Promise((resolve) => setTimeout(resolve, 180))
    view = await page.evaluate(inspect)
    assert.deepEqual(view.chips.map((chip) => chip.branch), [apiBranch, workerBranch], 'full branch names stay in the DOM and tooltip on narrow screens')
    assert.equal(view.chips.every((chip) => chip.whiteSpace === 'nowrap' && chip.overflow === 'ellipsis'), true, 'long branch names ellipsize in the chip instead of breaking or overflowing')
    assert.equal(view.chips.every((chip) => chip.right <= view.viewport), true, `every branch chip stays inside the phone viewport: ${JSON.stringify(view.chips)}`)
    assert.ok(view.overflow <= 0, `workspace branch header has no horizontal overflow at 390px: ${view.overflow}`)
    assert.equal(view.rawHtmlPath, false)

    // The project overview inside the read-only detail app shares the same
    // structured branch context instead of falling back to a blank header.
    const structure = await (await fetch(`${origin}/api/structure?id=${encodeURIComponent(projectId)}&target=overview`)).json()
    assert.equal(structure.branch, null)
    assert.deepEqual(structure.repositories, api.repositories)
    await page.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}#overview`)
    // P1：仓库·分支芯片从结构页 hero 移入 ctxbar（与进度页 #ctxMeta 同一形态）。
    await page.waitFor("document.querySelector('.scope-page')?.dataset.view === 'overview' && document.querySelectorAll('#context-nav .ctx-branch').length === 2", { label: 'overview workspace branches rendered', timeout: 9000 })
    const overview = await page.evaluate(`(() => {
      const nav = document.getElementById('context-nav')
      const chips = [...nav.querySelectorAll('.ctx-branch')].map((chip) => {
        const name = chip.querySelector('.ctx-branch__name')
        const css = name ? getComputedStyle(name) : null
        return { repo: chip.querySelector('.ctx-branch__repo')?.textContent || '', branch: name?.textContent || '', title: chip.title, overflow: css?.textOverflow || '', whiteSpace: css?.whiteSpace || '', right: Math.round(chip.getBoundingClientRect().right) }
      })
      return {
        chips,
        groupTitle: nav.querySelector('.ctx-branches')?.title || '',
        worktrees: nav.querySelector('.ctx-worktrees')?.textContent || '',
        worktreesTitle: nav.querySelector('.ctx-worktrees')?.title || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        viewport: window.innerWidth,
        rawPath: nav.innerHTML.includes(${JSON.stringify(root)}) || false,
      };
    })()`)
    assert.deepEqual(overview.chips.map((chip) => [chip.repo, chip.branch]), [['api', apiBranch], ['worker', workerBranch]], 'the detail ctxbar carries one chip per primary checkout')
    assert.match(overview.groupTitle, /多仓库工作区/)
    assert.equal(overview.worktrees, '另有 1 个工作树')
    assert.match(overview.worktreesTitle, /主检出/)
    assert.equal(overview.chips.every((chip) => chip.whiteSpace === 'nowrap' && chip.overflow === 'ellipsis'), true, 'long branch names ellipsize in the chip instead of breaking or overflowing')
    assert.equal(overview.rawPath, false)
    assert.equal(overview.chips.every((chip) => chip.right <= overview.viewport), true, 'overview branch chips fit the phone viewport')
    assert.ok(overview.overflow <= 0, `overview branch header has no horizontal overflow at 390px: ${overview.overflow}`)
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
