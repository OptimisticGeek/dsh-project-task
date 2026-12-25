import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { normalizeConfig } from '../lib/config.js'
import { startDetailServer } from '../lib/detail-server.js'
import { syncGitDelivery } from '../lib/git-monitor.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const CONFIG = normalizeConfig({ version: { auto: false, require: false }, git: {}, reclaim: { enabled: false } })

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function initRepo(root) {
  git(root, ['init', '--quiet', '--initial-branch=main'])
  git(root, ['config', 'user.email', 'workspace-ui@example.com'])
  git(root, ['config', 'user.name', 'Workspace UI'])
  git(root, ['commit', '--allow-empty', '--quiet', '-m', 'base'])
}

function commit(root, message) {
  git(root, ['commit', '--allow-empty', '--quiet', '-m', message])
}

test('real browser: a non-git project with nested Git repositories shows per-repository branch status in overview only, updates on poll, and stays within narrow layouts', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'workspace-branch-status-ui')
    const apiDir = path.join(root, 'api')
    const webDir = path.join(root, 'web')
    await mkdir(apiDir, { recursive: true })
    await mkdir(webDir, { recursive: true })

    initRepo(apiDir)
    git(apiDir, ['checkout', '--quiet', '-b', 'feature/api-merged'])
    commit(apiDir, 'api merged work')
    git(apiDir, ['checkout', '--quiet', 'main'])
    git(apiDir, ['merge', '--quiet', '--no-ff', '--no-edit', '-m', 'merge api feature', 'feature/api-merged'])
    git(apiDir, ['checkout', '--quiet', '-b', 'feature/api-open'])
    commit(apiDir, 'api open work')
    git(apiDir, ['checkout', '--quiet', 'main'])

    initRepo(webDir)
    git(webDir, ['checkout', '--quiet', '-b', 'feature/web-integration'])
    commit(webDir, 'web integration work')
    git(webDir, ['checkout', '--quiet', '-b', 'feature/web-topic'])
    commit(webDir, 'web topic work')
    git(webDir, ['checkout', '--quiet', 'feature/web-integration'])
    git(webDir, ['merge', '--quiet', '--no-ff', '--no-edit', '-m', 'merge web topic', 'feature/web-topic'])
    git(webDir, ['checkout', '--quiet', 'main'])

    const created = runCli(world, root, ['create', '--title', '多仓分支状态验收', '--priority', 'P1', '--by', 'tester', '--json'])
    assert.equal(created.status, 0, created.stderr || created.stdout)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const synced = await syncGitDelivery(root, CONFIG, { fetch: false, nowMs: Date.now() })
    assert.equal(synced.workspace, true, JSON.stringify(synced))
    assert.equal(synced.ok, true, JSON.stringify(synced))

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 1000, height: 1000, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1000, 1000)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelectorAll('#viewPanel .bt-repo-panel').length === 2 && document.querySelector('.counts')", { label: 'workspace branch panels rendered', timeout: 9000 })
    await sleep(100)

    const inspect = () => page.evaluate(`(() => {
      const sec = document.querySelector('#viewPanel .bt-sec')
      if (!sec) return { exists: false }
      const visible = (el) => Boolean(el && el.getClientRects().length && el.closest('details')?.open !== false)
      return {
        exists: true,
        title: sec.querySelector('.bt-head .sec-title')?.textContent || '',
        aria: sec.getAttribute('aria-label') || '',
        tabs: [...document.querySelectorAll('.view-tab')].map((node) => node.textContent),
        sections: [...document.querySelectorAll('#viewPanel > .sec .sec-title')].map((node) => node.textContent),
        childClasses: [...document.querySelector('#viewPanel').children].map((node) => node.className),
        branchIndex: [...document.querySelector('#viewPanel').children].indexOf(sec),
        counts: [...sec.querySelectorAll(':scope > .bt-counts .bt-count')].map((chip) => chip.innerText.replace(/\\s+/g, ' ').trim()),
        panels: [...sec.querySelectorAll(':scope > .bt-repo-panel')].map((panel) => ({
          repo: panel.dataset.btRepo,
          heading: panel.querySelector(':scope > .bt-repo-head .bt-repo-name')?.textContent || '',
          meta: panel.querySelector(':scope > .bt-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          text: panel.innerText.replace(/\\s+/g, ' ').trim(),
          groups: [...panel.querySelectorAll(':scope > .bt-group')].map((group) => ({
            key: group.dataset.btGroup,
            repo: group.dataset.btRepo || '',
            open: group.open,
            summary: group.querySelector(':scope > summary')?.innerText.replace(/\\s+/g, ' ').trim() || '',
            cls: group.className,
            lineClass: group.querySelector('.bt-line')?.className || '',
            visible: [...group.querySelectorAll('.bt-item')].filter(visible).map((item) => item.dataset.btBranch),
            all: [...group.querySelectorAll('.bt-item')].map((item) => item.dataset.btBranch),
          })),
          items: [...panel.querySelectorAll('.bt-item')].map((item) => ({
            name: item.dataset.btBranch,
            state: item.dataset.btState,
            badge: item.querySelector('.bt-badge')?.textContent.trim() || '',
            facts: [...item.querySelectorAll('.bt-fact')].map((fact) => (fact.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (fact.querySelector('.bt-fact__value')?.textContent || '')),
          })),
        })),
        hasTaskLink: Boolean(sec.querySelector('a')),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })()`)

    let view = await inspect()
    assert.equal(view.exists, true)
    assert.equal(view.title, '分支状态')
    assert.equal(view.aria, '分支状态')
    assert.deepEqual(view.tabs, ['总览', '协作'])
    assert.equal(view.sections[view.sections.length - 2], '近期完成', 'branch status sits directly below recent completions')
    assert.equal(view.sections[view.sections.length - 1], '分支状态')
    assert.equal(view.branchIndex, view.childClasses.length - 1, 'branch status is the last overview section')
    assert.deepEqual(view.counts, ['孤独分支 2'], 'top chips aggregate only lonely branches across every nested repository')
    assert.deepEqual(view.panels.map((panel) => panel.repo), ['api', 'web'], 'one panel per directly nested primary repository, sorted by folder name')
    assert.deepEqual(view.panels.map((panel) => panel.heading), ['api', 'web'])
    assert.match(view.panels[0].meta, /^main 共 2 个分支 检测于 \d{4}-\d{2}-\d{2}/)
    assert.match(view.panels[1].meta, /^main 共 2 个分支 检测于 \d{4}-\d{2}-\d{2}/)
    assert.equal(view.hasTaskLink, false)

    const api = view.panels[0]
    assert.equal(api.text.includes('feature/web-'), false, 'api panel never mixes in web branches')
    assert.equal(api.text.includes('feature/api-merged'), false, 'a branch already merged into main is not shown')
    assert.deepEqual(api.groups.map((group) => group.key), ['lonely'], 'only the lonely group is rendered')
    assert.deepEqual(api.groups.map((group) => group.open), [true])
    assert.equal(api.groups[0].repo, 'api')
    assert.deepEqual(api.groups[0].visible, ['feature/api-open'])
    assert.match(api.groups[0].cls, /bt-group--lonely/)
    assert.match(api.groups[0].lineClass, /bt-line--single/, 'a repository with one lonely branch keeps the full-width single card')
    assert.deepEqual(api.items.map((item) => [item.name, item.state, item.badge]), [
      ['feature/api-open', 'lonely', '孤独分支'],
    ])
    assert.ok(api.items[0].facts.includes('合并去向 无后续合并，未进入主分支'))

    const web = view.panels[1]
    assert.equal(web.text.includes('feature/api-'), false, 'web panel never mixes in api branches')
    assert.deepEqual(web.groups.map((group) => group.key), ['lonely'], 'web also renders only its lonely terminal')
    assert.deepEqual(web.groups[0].visible, ['feature/web-integration'], 'topic is already merged into integration, so only the terminal integration is lonely')
    const webByName = Object.fromEntries(web.items.map((item) => [item.name, item]))
    assert.equal(web.items.length, 1)
    assert.equal(webByName['feature/web-integration'].badge, '孤独分支')
    assert.ok(webByName['feature/web-integration'].facts.includes('已并入的分支 feature/web-topic'))
    assert.equal(webByName['feature/web-topic'], undefined, 'a branch merged into another branch never gets its own card')
    assert.equal(view.overflow, 0)

    // Collapse api's pending group, then add an unmerged branch to api and
    // rescan. Polling must redraw with the new branch while preserving the
    // user's collapsed choice for that repository only.
    await page.click('#viewPanel .bt-repo-panel[data-bt-repo="api"] .bt-group--lonely > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-repo-panel[data-bt-repo=\"api\"] .bt-group--lonely')?.open === false", { label: 'api lonely group folds' })
    await page.evaluate("window.__oldWorkspaceBranchSec = document.querySelector('#viewPanel .bt-sec')")
    git(apiDir, ['checkout', '--quiet', '-b', 'feature/api-hotfix'])
    commit(apiDir, 'api hotfix work')
    git(apiDir, ['checkout', '--quiet', 'main'])
    const resynced = await syncGitDelivery(root, CONFIG, { fetch: false, nowMs: Date.now() + 1000 })
    assert.equal(resynced.ok, true)
    await page.waitFor("window.__oldWorkspaceBranchSec && window.__oldWorkspaceBranchSec !== document.querySelector('#viewPanel .bt-sec')", { label: 'polling redraws after nested repo rescan', timeout: 20000 })
    view = await inspect()
    const apiAfter = view.panels.find((panel) => panel.repo === 'api')
    assert.deepEqual(apiAfter.groups[0].all, ['feature/api-hotfix', 'feature/api-open'], 'new lonely branch appears first in api lonely group')
    assert.equal(apiAfter.groups[0].open, false, 'user-collapsed api group stays folded across polling redraw')
    assert.equal(apiAfter.groups[0].visible.length, 0)
    assert.match(apiAfter.meta, /^main 共 3 个分支/)
    assert.equal(apiAfter.groups[0].lineClass.includes('bt-line--single'), false, 'a second lonely branch switches api to the alternating two-column timeline')
    assert.deepEqual(view.counts, ['孤独分支 3'], 'aggregate lonely count updates with the new nested branch')
    const webAfter = view.panels.find((panel) => panel.repo === 'web')
    assert.equal(webAfter.groups[0].open, true, 'other repository groups keep their own open state')
    assert.deepEqual(webAfter.groups[0].visible, ['feature/web-integration'])

    // Coordination never repeats the workspace branch panels.
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'coordination selected' })
    const coordination = await page.evaluate("({ branchPanels: document.querySelectorAll('#viewPanel .bt-repo-panel, #viewPanel .bt-sec').length, text: document.querySelector('#viewPanel').innerText })")
    assert.equal(coordination.branchPanels, 0)
    assert.equal(coordination.text.includes('feature/api-open'), false)
    assert.equal(coordination.text.includes('feature/web-topic'), false)

    // Narrow sidebar: repository headings, meta and branch groups fit without horizontal overflow.
    await page.setViewport(390, 900)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelectorAll('#viewPanel .bt-repo-panel').length === 2 && document.querySelector('.counts')", { label: 'narrow workspace branch panels rendered', timeout: 9000 })
    await sleep(120)
    view = await inspect()
    assert.equal(view.overflow, 0, 'workspace branch status never causes horizontal overflow at 390px')
    const narrowLayout = await page.evaluate(`(() => {
      const sec = document.querySelector('#viewPanel .bt-sec')
      return [...sec.querySelectorAll('.bt-repo-panel, .bt-repo-head, .bt-repo-name, .bt-group, .bt-item, .bt-card')].filter((node) => node.getBoundingClientRect().right > innerWidth + 0.5).map((node) => ({ cls: node.className, right: Math.round(node.getBoundingClientRect().right) }))
    })()`)
    assert.deepEqual(narrowLayout, [], 'every nested repository panel and branch card stays inside the 390px viewport')
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
