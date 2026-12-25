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

test('real browser: a non-git project with nested Git repositories shows per-repository lonely and normal branch timelines in overview only, updates on poll, and stays within narrow layouts', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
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

    const created = runCli(world, root, ['create', '--title', '多仓分支状态验收', '--priority', 'P1', '--by', 'tester', '--json'])
    assert.equal(created.status, 0, created.stderr || created.stdout)
    const cli = (args, label) => {
      const result = runCli(world, root, [...args, '--by', 'tester', '--json'])
      assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
      return JSON.parse(result.stdout)
    }
    const apiTask = cli(['create', '--title', 'api 交付项', '--priority', 'P1'], 'create api delivery').task.id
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
            title: group.querySelector(':scope > summary .bt-group__title')?.textContent || '',
            sub: group.querySelector(':scope > summary .bt-group__sub')?.textContent || '',
            cls: group.className,
            lineClass: group.querySelector('.bt-line')?.className || '',
            visible: [...group.querySelectorAll('.bt-item')].filter(visible).map((item) => item.dataset.btBranch),
            all: [...group.querySelectorAll('.bt-item')].map((item) => item.dataset.btBranch),
          })),
          items: [...panel.querySelectorAll('.bt-group--lonely .bt-item')].map((item) => ({
            name: item.dataset.btBranch,
            state: item.dataset.btState,
            hasBadge: Boolean(item.querySelector('.bt-badge')),
            text: item.innerText.replace(/\\s+/g, ' ').trim(),
            facts: [...item.querySelectorAll('.bt-fact')].map((fact) => (fact.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (fact.querySelector('.bt-fact__value')?.textContent || '')),
            attribution: {
              labels: [...item.querySelectorAll('.bt-attrib__label')].map((label) => label.textContent),
              links: [...item.querySelectorAll('.bt-attrib__row--tasks a.bt-task')].map((link) => ({ text: link.textContent, href: link.getAttribute('href') || '' })),
              commits: [...item.querySelectorAll('.bt-commit')].map((line) => ({ sha: line.querySelector('.bt-commit__sha')?.textContent || '', shaTitle: line.querySelector('.bt-commit__sha')?.title || '', subject: line.querySelector('.bt-commit__subject')?.textContent || '' })),
              notes: [...item.querySelectorAll('.bt-attrib__none')].map((note) => note.textContent),
              text: item.querySelector('.bt-attrib')?.innerText.replace(/\\s+/g, ' ').trim() || '',
            },
          })),
          normalItems: [...panel.querySelectorAll('.bt-group--normal .bt-item')].map((item) => ({
            name: item.dataset.btBranch,
            state: item.dataset.btState,
            hasBadge: Boolean(item.querySelector('.bt-badge')),
            text: item.innerText.replace(/\\s+/g, ' ').trim(),
            facts: [...item.querySelectorAll('.bt-fact')].map((fact) => (fact.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (fact.querySelector('.bt-fact__value')?.textContent || '')).map((text) => text.trim()),
            hasAttribution: Boolean(item.querySelector('.bt-attrib')),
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
    assert.deepEqual(view.counts, ['孤独分支 2', '正常分支 1'], 'top chips aggregate lonely branches and normal merged branches across every nested repository')
    assert.deepEqual(view.panels.map((panel) => panel.repo), ['api', 'web'], 'one panel per directly nested primary repository, sorted by folder name')
    assert.deepEqual(view.panels.map((panel) => panel.heading), ['api', 'web'])
    assert.match(view.panels[0].meta, /^main 共 2 个分支 检测于 \d{4}-\d{2}-\d{2}/)
    assert.match(view.panels[1].meta, /^main 共 2 个分支 检测于 \d{4}-\d{2}-\d{2}/)
    assert.equal(view.hasTaskLink, true, 'the real scan attributes an explicit task delivery to its lonely branch and renders a task link')

    const api = view.panels[0]
    assert.equal(api.text.includes('feature/web-'), false, 'api panel never mixes in web branches')
    assert.equal(api.text.includes('feature/api-merged'), true, 'a branch verified as merged into main is shown as a normal branch')
    assert.deepEqual(api.groups.map((group) => group.key), ['lonely', 'normal'], 'api renders its lonely branch first, then its normal branch on the same timeline')
    assert.deepEqual(api.groups.map((group) => group.open), [true, true])
    assert.equal(api.groups[0].repo, 'api')
    assert.deepEqual(api.groups[0].visible, ['feature/api-open'])
    assert.match(api.groups[0].cls, /bt-group--lonely/)
    assert.equal(api.groups[0].title, '孤独分支')
    assert.equal(api.groups[0].sub, '未进入主分支，且无后续合并')
    assert.equal(api.groups[1].title, '正常分支')
    assert.equal(api.groups[1].sub, '已合并进主分支', 'normal status is stated once in the group header')
    assert.equal(api.groups[0].lineClass.trim(), 'bt-line', 'the single-direction timeline has no special alternating mode; one branch uses the same full-width rail layout')
    assert.deepEqual(api.items.map((item) => [item.name, item.state]), [
      ['feature/api-open', 'lonely'],
    ])
    assert.equal(api.items[0].hasBadge, false, 'lonely state is not repeated as a badge on the real-scan card')
    assert.equal(api.items[0].text.includes('孤独分支'), false)
    assert.equal(api.items[0].facts.some((fact) => fact.startsWith('合并去向')), false, 'the redundant generic merge destination is removed')
    assert.ok(api.items[0].facts.some((fact) => /^最新提交 [0-9a-f]{7}$/.test(fact)))
    assert.deepEqual(api.items[0].attribution.labels, ['分支内任务', '未知提交记录'])
    assert.deepEqual(api.items[0].attribution.links.map((link) => link.text), [apiTask], 'api card links the task whose delivered commit is the branch-only commit of this repository')
    assert.ok(api.items[0].attribution.links[0].href.startsWith('/detail?') && api.items[0].attribution.links[0].href.endsWith('#' + apiTask))
    assert.deepEqual(api.items[0].attribution.commits, [], 'the api task accounts for its branch commits, so no unknown commit is listed')
    assert.deepEqual(api.items[0].attribution.notes, ['无（1 个分支独有提交均已关联任务）'])
    assert.equal(api.items[0].attribution.text.includes('api 交付项'), false, 'task title stays out of branch card visible text; only the linked ID is shown')
    assert.equal(api.normalItems.length, 1)
    assert.equal(api.normalItems[0].name, 'feature/api-merged')
    assert.equal(api.normalItems[0].state, 'merged')
    assert.equal(api.normalItems[0].hasBadge, false, 'merged state is not repeated as a badge on the real-scan normal card')
    assert.equal(api.normalItems[0].text.includes('已合并进主分支'), false)
    assert.equal(api.normalItems[0].text.includes('合并去向'), false)
    assert.deepEqual(api.normalItems[0].facts, ['最新提交 ' + git(apiDir, ['rev-parse', '--short=7', 'feature/api-merged'])], 'normal card keeps only its branch-specific latest commit; destination is covered by group and repository meta')
    assert.equal(api.normalItems[0].hasAttribution, false, 'task attribution remains a lonely-only block')
    assert.equal(api.groups[1].lineClass.trim(), 'bt-line', 'normal group uses the same single-direction timeline class')
    assert.equal(api.groups[1].repo, 'api')

    const web = view.panels[1]
    assert.equal(web.text.includes('feature/api-'), false, 'web panel never mixes in api branches')
    assert.deepEqual(web.groups.map((group) => group.key), ['lonely'], 'web also renders only its lonely terminal')
    assert.deepEqual(web.normalItems, [], 'topic is only merged into another pending branch, not into main, so it is not displayed as a normal branch')
    assert.deepEqual(web.groups[0].visible, ['feature/web-integration'], 'topic is already merged into integration, so only the terminal integration is lonely')
    const webByName = Object.fromEntries(web.items.map((item) => [item.name, item]))
    assert.equal(web.items.length, 1)
    assert.equal(webByName['feature/web-integration'].hasBadge, false)
    assert.equal(webByName['feature/web-integration'].text.includes('孤独分支'), false)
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
    await page.waitFor("window.__oldWorkspaceBranchSec && window.__oldWorkspaceBranchSec !== document.querySelector('#viewPanel .bt-sec') && [...document.querySelectorAll('#viewPanel .bt-item')].some((item) => item.dataset.btBranch === 'feature/api-hotfix')", { label: 'polling redraws with the new nested-repo branch after rescan', timeout: 25000 })
    view = await inspect()
    const apiAfter = view.panels.find((panel) => panel.repo === 'api')
    assert.deepEqual(apiAfter.groups[0].all, ['feature/api-hotfix', 'feature/api-open'], 'new lonely branch appears first in api lonely group')
    assert.equal(apiAfter.groups[0].open, false, 'user-collapsed api group stays folded across polling redraw')
    assert.equal(apiAfter.groups[0].visible.length, 0)
    assert.match(apiAfter.meta, /^main 共 3 个分支/)
    const apiAfterOpen = apiAfter.items.find((item) => item.name === 'feature/api-open')
    assert.deepEqual(apiAfterOpen.attribution.links.map((link) => link.text), [apiTask], 'existing attribution survives a rescan after another branch is added')
    assert.deepEqual(apiAfter.items.find((item) => item.name === 'feature/api-hotfix').attribution.links, [])
    assert.deepEqual(apiAfter.items.find((item) => item.name === 'feature/api-hotfix').attribution.commits.map((line) => line.subject), ['api hotfix work'], 'a new lonely branch with no task delivery lists its unexplained commit')
    assert.equal(apiAfter.groups[0].lineClass.trim(), 'bt-line', 'adding a second lonely branch keeps the same single-direction stacked layout')
    assert.equal(apiAfter.groups[1].key, 'normal')
    assert.equal(apiAfter.groups[1].open, true, 'the normal group keeps its own open state while the lonely group is folded')
    assert.deepEqual(apiAfter.normalItems.map((item) => item.name), ['feature/api-merged'], 'normal branch stays visible and is not mistaken for the newly added lonely branch')
    assert.deepEqual(view.counts, ['孤独分支 3', '正常分支 1'], 'aggregate lonely count updates with the new nested branch while normal total stays unchanged')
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
