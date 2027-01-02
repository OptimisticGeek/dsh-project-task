/**
 * v0.5.3 (T-0579/T-0581) real-browser coverage for the read-only 分支 tab.
 * The tab was restored with on-demand /api/branches rendering (status bar,
 * independent branch cards, unlanded tasks, unmapped commits) and had not been
 * verified in a real browser; this scenario covers rendering, interactions and
 * the non-git fallback.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startDetailServer } from '../../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../browser.mjs'
import { cleanupWorld, freePort, makeWorld, readRegistry, runCli } from '../detail-helpers.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')

function git(dir, args, extraEnv = {}) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, ...extraEnv },
  })
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr || result.stdout}`)
  return result.stdout.trim()
}

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: read-only branches tab renders push status, independent branches, unlanded tasks and unmapped commits', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const origin = path.join(world.base, 'origin.git')
    await mkdir(origin, { recursive: true })
    git(origin, ['init', '--bare', '-b', 'main', '.'])

    const root = path.join(world.projects, 'browser-progress-branches')
    await mkdir(root, { recursive: true })
    git(root, ['init', '-b', 'main', '.'])
    for (const [key, value] of [['user.email', 'tester@example.com'], ['user.name', 'tester'], ['commit.gpgsign', 'false'], ['advice.detachedHead', 'false']]) {
      git(root, ['config', key, value])
    }
    git(root, ['remote', 'add', 'origin', origin])
    const commitFile = (name, text, message) => {
      // create a file then commit; done through fs would need async import, use git hash-object is overkill — caller writes file first
      void name; void text; void message
    }
    void commitFile
    const writeAndCommit = async (file, message) => {
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path.join(root, file), message + '\n', 'utf8')
      git(root, ['add', '-A'])
      git(root, ['commit', '-m', message, '--no-verify'])
      return git(root, ['rev-parse', 'HEAD']).slice(0, 7)
    }

    // Project setup (legacy test CLI adapter keeps the historical short verbs).
    assert.equal(runCli(world, root, ['init']).status, 0)
    json(runCli(world, root, ['version', 'create', 'v1.0.0', '--name', '分支视图', '--description', '目标/范围/验收口径', '--activate', '--by', 'tester', '--json']), 'create version')
    const milestone = json(runCli(world, root, ['milestone', 'create', '--name', '分支验收', '--description', '分支视图渲染验收', '--deliverable', '可验收交付物', '--by', 'tester', '--json']), 'create milestone').milestone
    const t1 = json(runCli(world, root, ['create', '--title', '已落地任务', '--milestone', milestone.code, '--by', 'tester', '--json']), 'create t1').task.id
    const t2 = json(runCli(world, root, ['create', '--title', '未落地任务', '--milestone', milestone.code, '--by', 'tester', '--json']), 'create t2').task.id

    // Base + landed commit on main; push so origin/main exists and T-0001 is landed.
    await writeAndCommit('base.txt', 'chore: initial base')
    const h1 = await writeAndCommit('landed.txt', 'feat: landed work (T-0001)')
    json(runCli(world, root, ['start', t1, '--by', 'tester', '--json']), 'start t1')
    json(runCli(world, root, ['done', t1, '--evidence', 'landed commit evidence', '--version', h1, '--by', 'tester', '--json']), 'done t1')
    git(root, ['push', '-u', 'origin', 'main'])
    // One unpushed commit on main => main.ahead = 1 and visible in the disclosure.
    await writeAndCommit('unpushed.txt', 'chore: unpushed follow-up')

    // Unmerged branch carrying T-0002's anchor commit => independent branch + unlanded task.
    git(root, ['checkout', '-b', 'feat/open'])
    const h2 = await writeAndCommit('open.txt', 'feat: open work (T-0002)')
    git(root, ['checkout', 'main'])
    json(runCli(world, root, ['start', t2, '--by', 'tester', '--json']), 'start t2')
    json(runCli(world, root, ['done', t2, '--evidence', 'open branch evidence', '--version', h2, '--by', 'tester', '--json']), 'done t2')

    // Orphan branch with an unmapped commit => 无法对应的提交 disclosure.
    git(root, ['checkout', '-b', 'feat/orphan'])
    await writeAndCommit('orphan.txt', 'chore: random cleanup')
    git(root, ['checkout', 'main'])

    // Non-git project for the graceful unavailable state.
    const noGit = path.join(world.projects, 'browser-progress-branches-nogit')
    await mkdir(noGit, { recursive: true })
    assert.equal(runCli(world, noGit, ['init']).status, 0)
    json(runCli(world, noGit, ['version', 'create', 'v1.0.0', '--name', '非仓库', '--description', '目标/范围/验收口径', '--activate', '--by', 'tester', '--json']), 'create no-git version')
    const noGitMilestone = json(runCli(world, noGit, ['milestone', 'create', '--name', '非仓库里程碑', '--description', '非仓库退化验收', '--deliverable', '可验收交付物', '--by', 'tester', '--json']), 'create no-git milestone').milestone
    json(runCli(world, noGit, ['create', '--title', '非仓库任务', '--milestone', noGitMilestone.code, '--by', 'tester', '--json']), 'create no-git task')
    assert.equal(runCli(world, noGit, ['status', '--by', 'tester', '--json']).status, 0)

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const registry = await readRegistry(world)
    const projectId = Object.entries(registry.projects).find(([, entry]) => path.resolve(entry.root).toLowerCase() === path.resolve(root).toLowerCase())?.[0]
    const noGitId = Object.entries(registry.projects).find(([, entry]) => path.resolve(entry.root).toLowerCase() === path.resolve(noGit).toLowerCase())?.[0]
    assert.ok(projectId && noGitId, 'both projects are registered')
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const originUrl = `http://127.0.0.1:${port}`
    const url = `${originUrl}/progress?id=${encodeURIComponent(projectId)}`

    browser = await launchBrowser({ width: 880, height: 1000, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(880, 1000)
    await page.goto(url)
    await page.waitFor("document.querySelector('.counts') && document.querySelector('#viewTab-branches')", { label: 'progress page with branches tab rendered' })
    await page.click('#viewTab-branches')
    await page.waitFor("document.querySelector('#viewTab-branches')?.getAttribute('aria-selected') === 'true' && document.querySelector('.branches-view .branch-status-row')", { label: 'branch view data rendered', timeout: 25000 })

    const view = await page.evaluate(`(() => {
      const panel = document.querySelector('.branches-view');
      const status = panel?.querySelector('.branch-status-row');
      return {
        selected: document.querySelector('#viewTab-branches')?.getAttribute('aria-selected'),
        url: location.pathname + location.search,
        headTitle: panel?.querySelector('.sec-head .sec-title')?.textContent || '',
        headNote: panel?.querySelector('.sec-head .branches-note')?.textContent || '',
        statusText: status?.innerText.replace(/\\s+/g, ' ').trim() || '',
        pushRoute: panel?.querySelector('.branch-push-route')?.textContent || '',
        statusChips: [...(panel?.querySelectorAll('.branch-status-row .chip') || [])].map((node) => node.textContent),
        cards: [...(panel?.querySelectorAll('.branch-card') || [])].map((card) => ({
          name: card.querySelector('.branch-name')?.textContent || '',
          chip: card.querySelector('.chip')?.textContent || '',
          tip: card.querySelector('.branch-tip')?.textContent || '',
          hint: card.querySelector('.branch-hint code')?.textContent || '',
          tasks: [...card.querySelectorAll('.branch-tasklist .branch-task-chip')].map((a) => ({ id: a.textContent, href: a.getAttribute('href'), target: a.getAttribute('target') })),
        })),
        unlandedTitle: panel?.querySelector('.branches-section .sec-title')?.textContent || '',
        unlandedRows: [...(panel?.querySelectorAll('.branches-section .branch-um-row') || [])].map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
        disclosures: [...(panel?.querySelectorAll('details.branch-disclosure') || [])].map((d) => d.querySelector('summary')?.textContent || ''),
        unmappedText: [...(panel?.querySelectorAll('details.branch-disclosure') || [])].map((d) => d.textContent).join(' '),
        taskChipLinks: [...(panel?.querySelectorAll('a.branch-task-chip') || [])].map((a) => a.getAttribute('href') || ''),
        skeletonLeft: Boolean(panel?.querySelector('.branch-skel')),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    assert.equal(view.selected, 'true')
    assert.equal(view.url, `/progress?id=${encodeURIComponent(projectId)}&view=branches`)
    assert.equal(view.headTitle, '分支')
    assert.match(view.headNote, /只读视图/)
    assert.match(view.statusText, /未推送 1/, 'main shows one unpushed commit')
    assert.equal(view.pushRoute, 'main → origin/main')
    assert.ok(view.statusChips.some((text) => text.includes('独立分支 2') && text.includes('未落地任务 1') && text.includes('未推送 1')), 'attention chip counts independent branches, unlanded tasks and unpushed commits')
    const open = view.cards.find((card) => card.name === 'feat/open')
    assert.ok(open, 'independent branch card rendered')
    assert.equal(open.chip, '独立分支')
    assert.equal(open.hint, 'git merge feat/open')
    assert.ok(open.tasks.some((task) => task.id === t2 && task.href.includes(`#${t2}`) && task.target === '_blank'), 'linked task chip opens the detail page')
    assert.equal(view.unlandedTitle, '未落地任务')
    assert.ok(view.unlandedRows.some((row) => row.includes(t2) && row.includes('feat/open')), 'unlanded task row shows task id and branch')
    assert.ok(view.disclosures.some((text) => /无法对应的提交/.test(text)), 'unmapped commit disclosure rendered')
    assert.match(view.unmappedText, /chore: random cleanup/, 'unmapped commit subject is listed')
    assert.equal(view.skeletonLeft, false)
    assert.ok(view.overflow <= 0, 'branch view has no horizontal overflow')

    // Delivery text toggle: expand then collapse.
    const more = await page.evaluate(`(() => {
      const wrap = document.querySelector('.branches-section .branch-delivery-wrap');
      const btn = wrap?.querySelector('.branch-more-btn');
      if (!btn) return null;
      btn.click();
      const openText = btn.textContent;
      const isOpen = wrap.classList.contains('is-open');
      btn.click();
      return { openText, isOpen, closedText: btn.textContent, closed: !wrap.classList.contains('is-open') };
    })()`)
    assert.deepEqual(more, { openText: '收起', isOpen: true, closedText: '更多', closed: true })

    // Narrow viewport keeps the branch view inside the page width.
    await page.setViewport(420, 900)
    await new Promise((resolve) => setTimeout(resolve, 150))
    const narrow = await page.evaluate(`({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      tabsFit: (() => { const nav = document.querySelector('.views'); return nav.scrollWidth <= nav.clientWidth + 1; })(),
    })`)
    assert.ok(narrow.overflow <= 0, `narrow branch view has no horizontal overflow (${narrow.overflow})`)
    assert.equal(narrow.tabsFit, true, 'six perspective tabs fit in the narrow layout')

    // Non-git project degrades to the explicit unavailable note.
    const noGitPage = await browser.newPage()
    await noGitPage.setViewport(880, 700)
    await noGitPage.goto(`${originUrl}/progress?id=${encodeURIComponent(noGitId)}&view=branches`)
    await noGitPage.waitFor("document.querySelector('.branches-view .branches-note')?.textContent.includes('不是 git 仓库')", { label: 'non-git branches unavailable note', timeout: 15000 })
    const unavailable = await noGitPage.evaluate(`({
      note: document.querySelector('.branches-view .branches-note')?.textContent || '',
      errorLine: document.querySelector('.branches-view .branches-error')?.textContent || '',
      text: document.querySelector('.branches-view')?.innerText || '',
      cards: document.querySelectorAll('.branches-view .branch-card').length,
    })`)
    assert.match(unavailable.note, /不是 git 仓库/)
    assert.equal(unavailable.cards, 0)
    assert.equal(unavailable.errorLine, '', 'expected degradation shows no error line')
    assert.equal(unavailable.text.includes('NOT_A_REPOSITORY'), false, 'raw reason code never leaks into the page')
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
