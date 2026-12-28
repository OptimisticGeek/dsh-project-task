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

test('real browser: a non-git project with nested Git repositories shows one flat newest-first branch list per repository (default branch plus independent branches, no groups or timeline), updates on poll, and stays within narrow layouts', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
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
    const apiOpenCommit = git(apiDir, ['rev-parse', 'HEAD'])
    git(apiDir, ['checkout', '--quiet', 'main'])

    initRepo(webDir)
    git(webDir, ['checkout', '--quiet', '-b', 'feature/web-integration'])
    commit(webDir, 'web integration work')
    git(webDir, ['checkout', '--quiet', '-b', 'feature/web-topic'])
    commit(webDir, 'web topic work')
    git(webDir, ['checkout', '--quiet', 'feature/web-integration'])
    git(webDir, ['merge', '--quiet', '--no-ff', '--no-edit', '-m', 'merge web topic', 'feature/web-topic'])
    git(webDir, ['checkout', '--quiet', 'main'])

    const cli = (args, label) => {
      const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    cli(['version', 'create', 'v1.0.0', '--name', '分支状态验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = cli(['milestone', 'create', '--name', '分支交付', '--description', '分支交付验收', '--deliverable', '可验收交付物'], 'create milestone').milestone
    cli(['create', '--title', '多仓分支状态验收', '--priority', 'P1', '--milestone', milestone.code], 'create seed task')
    const apiTask = cli(['create', '--title', 'api 交付项', '--priority', 'P1', '--milestone', milestone.code], 'create api delivery').task.id
    cli(['start', apiTask], `start ${apiTask}`)
    cli(['done', apiTask, '--version', apiOpenCommit.slice(0, 7), '--evidence', 'api 交付项已验证'], `done ${apiTask}`)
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
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=branches`)
    await page.waitFor("document.querySelectorAll('#viewPanel .bt-repo-panel').length === 2 && document.querySelector('.counts')", { label: 'workspace branch panels rendered', timeout: 9000 })
    await sleep(100)

    const inspect = () => page.evaluate(`(() => {
      const sec = document.querySelector('#viewPanel .bt-sec')
      if (!sec) return { exists: false }
      return {
        exists: true,
        title: sec.querySelector('.bt-head .sec-title')?.textContent || '',
        aria: sec.getAttribute('aria-label') || '',
        tabs: [...document.querySelectorAll('.view-tab')].map((node) => node.textContent),
        sections: [...document.querySelectorAll('#viewPanel > .sec .sec-title')].map((node) => node.textContent),
        childClasses: [...document.querySelector('#viewPanel').children].map((node) => node.className),
        branchIndex: [...document.querySelector('#viewPanel').children].indexOf(sec),
        counts: [...sec.querySelectorAll(':scope > .bt-counts .bt-count')].map((chip) => chip.innerText.replace(/\\s+/g, ' ').trim()),
        groupCount: sec.querySelectorAll('.bt-group').length,
        lineCount: sec.querySelectorAll('.bt-line').length,
        markerCount: sec.querySelectorAll('.bt-marker').length,
        panelText: sec.innerText.replace(/\\s+/g, ' ').trim(),
        panels: [...sec.querySelectorAll(':scope > .bt-repo-panel')].map((panel) => ({
          repo: panel.dataset.btRepo,
          heading: panel.querySelector(':scope > .bt-repo-head .bt-repo-name')?.textContent || '',
          meta: panel.querySelector(':scope > .bt-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          text: panel.innerText.replace(/\\s+/g, ' ').trim(),
          listCount: panel.querySelectorAll('.bt-list').length,
          moreCount: panel.querySelectorAll('.bt-more').length,
          items: [...panel.querySelectorAll('.bt-list .bt-item')].map((item) => ({
            name: item.dataset.btBranch,
            state: item.dataset.btState,
            hasBadge: Boolean(item.querySelector('.bt-badge')),
            text: item.innerText.replace(/\\s+/g, ' ').trim(),
            facts: [...item.querySelectorAll('.bt-fact')].map((fact) => ((fact.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (fact.querySelector('.bt-fact__value')?.textContent || ''))).map((text) => text.trim()),
            attribution: {
              labels: [...item.querySelectorAll('.bt-attrib:not(.bt-push) .bt-attrib__label')].map((label) => label.textContent),
              links: [...item.querySelectorAll('.bt-attrib__row--tasks a.bt-task')].map((link) => ({ text: link.textContent, href: link.getAttribute('href') || '' })),
              commits: [...item.querySelectorAll('.bt-commit')].map((line) => ({ sha: line.querySelector('.bt-commit__sha')?.textContent || '', shaTitle: line.querySelector('.bt-commit__sha')?.title || '', subject: line.querySelector('.bt-commit__subject')?.textContent || '' })),
              notes: [...item.querySelectorAll('.bt-attrib__none')].map((note) => note.textContent),
            },
          })),
        })),
        hasTaskLink: Boolean(sec.querySelector('a')),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })()`)

    let view = await inspect()
    assert.equal(view.exists, true)
    assert.equal(view.title, '分支')
    assert.equal(view.aria, '分支')
    assert.deepEqual(view.tabs, ['总览', '版本', '需求池', '协作', '拍板', '分支2'], 'branch tab carries the red risk badge (T-0398)')
    assert.deepEqual(view.sections, ['分支'], 'branch status is its own tab since T-0398')
    assert.equal(view.branchIndex, view.childClasses.length - 1, 'branch status is the only section on its tab')
    assert.deepEqual(view.counts, ['独立分支 2'], 'top chips aggregate independent branches across every nested repository; merged-into-default branches are no longer counted')
    assert.deepEqual(view.panels.map((panel) => panel.repo), ['api', 'web'], 'one panel per directly nested primary repository, sorted by folder name')
    assert.deepEqual(view.panels.map((panel) => panel.heading), ['api', 'web'])
    assert.match(view.panels[0].meta, /^main 共 2 个分支 检测于 (刚刚|\d+ 分钟前|\d+ 小时前|\d{2}:\d{2}|昨天|前天|\d{4}-\d{2}-\d{2})/)
    assert.match(view.panels[1].meta, /^main 共 2 个分支 检测于 (刚刚|\d+ 分钟前|\d+ 小时前|\d{2}:\d{2}|昨天|前天|\d{4}-\d{2}-\d{2})/)
    assert.equal(view.groupCount, 0, 'no collapsible groups remain anywhere in the branch area')
    assert.equal(view.lineCount, 0, 'no timeline rails remain')
    assert.equal(view.markerCount, 0, 'no timeline markers remain')
    assert.equal(view.panelText.includes('分组'), false, 'the branch area never mentions grouping')
    assert.equal(view.hasTaskLink, true, 'the real scan attributes an explicit task delivery to its independent branch and renders a task link')

    const api = view.panels[0]
    assert.equal(api.text.includes('feature/web-'), false, 'api panel never mixes in web branches')
    assert.equal(api.text.includes('feature/api-merged'), false, 'a branch verified as merged into main is no longer rendered')
    assert.equal(api.listCount, 1, 'each repository renders exactly one flat list')
    assert.equal(api.moreCount, 0, 'two branches fit within the five-row page, so no expand control appears')
    assert.deepEqual(api.items.map((item) => [item.name, item.state]), [
      ['feature/api-open', 'lonely'],
      ['main', 'default'],
    ], 'the flat list is newest-first: the independent branch tip is newer than the default-branch merge tip')
    assert.equal(api.items[0].hasBadge, false, 'independent state is not repeated as a badge on the real-scan card')
    assert.equal(api.items[0].text.includes('独立分支'), false)
    assert.equal(api.items[0].facts.some((fact) => fact.startsWith('合并去向')), false, 'the redundant generic merge destination is removed')
    assert.ok(api.items[0].facts.some((fact) => /^最新提交 [0-9a-f]{7}$/.test(fact)))
    assert.deepEqual(api.items[0].attribution.labels, ['分支内任务', '未知提交记录'])
    assert.deepEqual(api.items[0].attribution.links.map((link) => link.text), [apiTask], 'api card links the task whose delivered commit is the branch-only commit of this repository')
    assert.ok(api.items[0].attribution.links[0].href.startsWith('/detail?') && api.items[0].attribution.links[0].href.endsWith('#' + apiTask))
    assert.deepEqual(api.items[0].attribution.commits, [], 'the api task accounts for its branch commits, so no unknown commit is listed')
    assert.deepEqual(api.items[0].attribution.notes, ['无（1 个分支独有提交均已关联任务）'])
    assert.equal(api.items[0].text.includes('api 交付项'), true, 'branch task attribution names the task title alongside its version')
    assert.ok(api.items[0].text.includes('v1.0.0'), 'branch task attribution names the owning version')
    assert.equal(api.items[1].name, 'main', 'the default branch is rendered as its own card in the flat list')

    const web = view.panels[1]
    assert.equal(web.text.includes('feature/api-'), false, 'web panel never mixes in api branches')
    assert.equal(web.listCount, 1)
    assert.equal(web.moreCount, 0)
    assert.deepEqual(web.items.map((item) => [item.name, item.state]), [
      ['feature/web-integration', 'lonely'],
      ['main', 'default'],
    ], 'topic is already merged into integration, so only the terminal integration is independent')
    const webByName = Object.fromEntries(web.items.map((item) => [item.name, item]))
    assert.equal(webByName['feature/web-integration'].hasBadge, false)
    assert.equal(webByName['feature/web-integration'].text.includes('独立分支'), false)
    assert.equal(webByName['feature/web-integration'].facts.some((fact) => fact.startsWith('合并去向')), false)
    assert.ok(webByName['feature/web-integration'].facts.includes('已并入的分支 feature/web-topic'))
    const webAttribution = webByName['feature/web-integration'].attribution
    assert.deepEqual(webAttribution.links, [], 'an api task is never attributed to a branch in another nested repository')
    assert.deepEqual(webAttribution.notes, ['暂无已确认任务'])
    assert.equal(webAttribution.commits.length, 3, 'web integration lists its own three unrecorded branch-only commits')
    assert.deepEqual(webAttribution.commits.map((line) => line.subject).sort(), ['merge web topic', 'web integration work', 'web topic work'].sort())
    assert.ok(webAttribution.commits.every((line) => line.sha.length === 7 && line.shaTitle.length === 40 && line.shaTitle.startsWith(line.sha)), 'each unknown commit exposes a seven-character hash and the full SHA on hover')
    assert.equal(JSON.stringify(webAttribution).includes(apiOpenCommit), false, 'commits and tasks from another repository never leak into web attribution')
    assert.equal(webByName['feature/web-topic'], undefined, 'a branch merged into another branch never gets its own card')
    assert.equal(view.overflow, 0)

    // Add an unmerged branch to api and rescan. Polling must redraw the flat
    // list with the new branch newest-first, keeping existing attribution.
    await page.evaluate("window.__oldWorkspaceBranchSec = document.querySelector('#viewPanel .bt-sec')")
    git(apiDir, ['checkout', '--quiet', '-b', 'feature/api-hotfix'])
    commit(apiDir, 'api hotfix work')
    git(apiDir, ['checkout', '--quiet', 'main'])
    const resynced = await syncGitDelivery(root, CONFIG, { fetch: false, nowMs: Date.now() + 1000 })
    assert.equal(resynced.ok, true)
    await page.waitFor("window.__oldWorkspaceBranchSec && window.__oldWorkspaceBranchSec !== document.querySelector('#viewPanel .bt-sec') && [...document.querySelectorAll('#viewPanel .bt-item')].some((item) => item.dataset.btBranch === 'feature/api-hotfix')", { label: 'polling redraws with the new nested-repo branch after rescan', timeout: 25000 })
    view = await inspect()
    const apiAfter = view.panels.find((panel) => panel.repo === 'api')
    assert.deepEqual(apiAfter.items.map((item) => item.name), ['feature/api-hotfix', 'feature/api-open', 'main'], 'new independent branch appears first, then the older one, then the default branch')
    assert.match(apiAfter.meta, /^main 共 3 个分支/)
    assert.equal(apiAfter.moreCount, 0, 'three branches still fit within the five-row page')
    const apiAfterOpen = apiAfter.items.find((item) => item.name === 'feature/api-open')
    assert.deepEqual(apiAfterOpen.attribution.links.map((link) => link.text), [apiTask], 'existing attribution survives a rescan after another branch is added')
    assert.deepEqual(apiAfter.items.find((item) => item.name === 'feature/api-hotfix').attribution.links, [])
    assert.deepEqual(apiAfter.items.find((item) => item.name === 'feature/api-hotfix').attribution.commits.map((line) => line.subject), ['api hotfix work'], 'a new independent branch with no task delivery lists its unexplained commit')
    assert.deepEqual(view.counts, ['独立分支 3'], 'aggregate independent-branch count updates with the new nested branch')
    const webAfter = view.panels.find((panel) => panel.repo === 'web')
    assert.deepEqual(webAfter.items.map((item) => item.name), ['feature/web-integration', 'main'], 'other repository keeps its own flat list unchanged')

    // Coordination never repeats the workspace branch panels.
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'coordination selected' })
    const coordination = await page.evaluate("({ branchPanels: document.querySelectorAll('#viewPanel .bt-repo-panel, #viewPanel .bt-sec').length, text: document.querySelector('#viewPanel').innerText })")
    assert.equal(coordination.branchPanels, 0)
    assert.equal(coordination.text.includes('feature/api-open'), false)
    assert.equal(coordination.text.includes('feature/web-topic'), false)

    // Narrow sidebar: repository headings, meta, flat lists and branch cards
    // fit without horizontal overflow.
    await page.setViewport(390, 900)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=branches`)
    await page.waitFor("document.querySelectorAll('#viewPanel .bt-repo-panel').length === 2 && document.querySelector('.counts')", { label: 'narrow workspace branch panels rendered', timeout: 9000 })
    await sleep(120)
    view = await inspect()
    assert.equal(view.overflow, 0, 'workspace branch status never causes horizontal overflow at 390px')
    const narrowLayout = await page.evaluate(`(() => {
      const sec = document.querySelector('#viewPanel .bt-sec')
      return [...sec.querySelectorAll('.bt-repo-panel, .bt-repo-head, .bt-repo-name, .bt-list, .bt-item, .bt-card')].filter((node) => node.getBoundingClientRect().right > innerWidth + 0.5).map((node) => ({ cls: node.className, right: Math.round(node.getBoundingClientRect().right) }))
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
