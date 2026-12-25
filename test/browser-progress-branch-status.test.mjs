import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { saveGitRepoState } from '../lib/database.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: project progress renders branches as the subjects with merged/unmerged verdicts and destinations in all five lenses', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-branch-status')
    execFileSync('git', ['-C', root, 'init', '--quiet', '--initial-branch=main'], { windowsHide: true })
    const cli = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const doneWith = (title, version) => {
      const id = cli(['create', '--title', title, '--priority', 'P1'], `create ${title}`).task.id
      cli(['start', id], `start ${id}`)
      cli(['done', id, '--version', version, '--evidence', `${title}已验收。`], `done ${id}`)
      return id
    }
    doneWith('任务流水线中的一项交付', 'v-one')
    doneWith('任务流水线中的另一项交付', 'v-two')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const now = Date.now()
    const iso = new Date(now - 45000).toISOString()
    const at = (offsetMs) => new Date(now - offsetMs).toISOString()
    const sha = (ch) => ch.repeat(40)
    const branch = (name, state, tip, tipAt, extra = {}) => ({ name, state, tip, tipAt, active: true, local: true, remoteTracked: false, remote: false, mergedInto: [], contains: [], ...extra })
    const branches = [
      { name: 'main', isDefault: true, state: 'default', tip: sha('a'), tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: ['feature/local-wip', 'feature/merged', 'feature/shipped'] },
      branch('feature/merged', 'merged', sha('b'), at(500000), { mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }] }),
      branch('feature/shipped', 'merged', sha('2'), at(600000), { local: false, remoteTracked: true, remote: true, mergedInto: [{ name: 'origin/main', kind: 'remote' }] }),
      branch('feature/local-wip', 'local_only', sha('c'), at(400000), { mergedInto: [{ name: 'main', kind: 'default' }] }),
      branch('feature/integration', 'unmerged', sha('1'), at(250000), { contains: ['feature/refactor'] }),
      branch('feature/refactor', 'merged_elsewhere', sha('e'), at(200000), { mergedInto: [{ name: 'feature/integration', kind: 'branch' }] }),
      branch('feature/parallel', 'unmerged', sha('f'), at(100000), { local: false, remoteTracked: true, remote: true }),
      branch('feature/release-hotfix', 'unmerged', sha('d'), at(300000)),
      branch('feature/unverified', 'unknown', sha('3'), at(900000), { active: false }),
    ]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'repo-fp', branches })

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 1000, height: 1000, language: 'zh-CN' })
    const page = await browser.newPage()
    const inspect = `(() => {
      const panel = document.getElementById('viewPanel')
      const sec = panel?.querySelector('.bt-sec')
      if (!sec) return { exists: false }
      const visible = (el) => Boolean(el && el.getClientRects().length && el.closest('details')?.open !== false)
      const groups = [...sec.querySelectorAll(':scope > .bt-group')].map((group) => ({
        key: group.dataset.btGroup,
        open: group.open,
        cls: group.className,
        summary: group.querySelector(':scope > summary')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        all: [...group.querySelectorAll('.bt-item')].map((item) => item.dataset.btBranch),
        visible: [...group.querySelectorAll('.bt-item')].filter(visible).map((item) => item.dataset.btBranch),
      }))
      const items = [...sec.querySelectorAll('.bt-item')].map((item) => {
        const badge = item.querySelector('.bt-badge')
        const marker = item.querySelector('.bt-marker')
        const card = item.querySelector('.bt-card')
        const branchEl = item.querySelector('.bt-branch')
        const cs = getComputedStyle(badge)
        const ms = getComputedStyle(marker)
        const cds = getComputedStyle(card)
        const bs = getComputedStyle(branchEl)
        return {
          name: item.dataset.btBranch,
          state: item.dataset.btState,
          cls: item.className,
          text: item.innerText.replace(/\\s+/g, ' ').trim(),
          badge: badge?.textContent.trim() || '',
          badgeClass: badge?.className || '',
          badgeColor: cs.color,
          markerColor: ms.backgroundColor,
          cardColor: cds.backgroundColor,
          cardBorder: cds.borderLeftColor,
          branchText: branchEl?.textContent || '',
          branchColor: bs.color,
          scope: item.querySelector('.bt-scope')?.textContent || '',
          timeText: item.querySelector('.bt-when')?.textContent || '',
          timeTitle: item.querySelector('.bt-when')?.getAttribute('title') || '',
          hasLink: Boolean(item.querySelector('a')),
          facts: [...item.querySelectorAll('.bt-fact')].map((f) => {
            const label = f.querySelector('.bt-fact__label')?.textContent || ''
            const value = f.querySelector('.bt-fact__value')?.textContent || ''
            return (label + ' ' + value).trim()
          }),
        }
      })
      return {
        exists: true,
        view: sec.dataset.btView,
        aria: sec.getAttribute('aria-label') || '',
        title: sec.querySelector('.bt-head .sec-title')?.textContent || '',
        hint: sec.querySelector('.bt-head .sec-hint')?.textContent || '',
        counts: [...sec.querySelectorAll('.bt-count')].map((chip) => ({ cls: chip.className, text: chip.innerText.replace(/\\s+/g, ' ').trim(), color: getComputedStyle(chip).color })),
        meta: sec.querySelector('.bt-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        groups,
        items,
        empty: sec.querySelector('.bt-empty')?.textContent || '',
        resolved: sec.querySelector('.bt-resolved')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        resolvedColor: sec.querySelector('.bt-resolved') ? getComputedStyle(sec.querySelector('.bt-resolved')).color : '',
        timelineText: [...sec.querySelectorAll('.bt-item')].filter(visible).map((item) => item.innerText.replace(/\\s+/g, ' ').trim()).join(' '),
        panelText: panel.innerText.replace(/\\s+/g, ' ').trim(),
        childClasses: [...panel.children].map((child) => child.className),
        timelineIndex: [...panel.children].indexOf(sec),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        viewport: innerWidth,
      }
    })()`
    const openView = async (view) => {
      const suffix = view === 'overview' ? '' : `&view=${view}`
      await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}${suffix}`)
      await page.waitFor(`document.querySelector('#viewPanel .bt-sec[data-bt-view="${view}"]') && document.querySelector('.counts')`, { label: `${view} branch panel`, timeout: 9000 })
      await sleep(120)
    }
    const pendingVisible = ['feature/parallel', 'feature/integration', 'feature/release-hotfix', 'feature/refactor', 'feature/local-wip']
    const mergedVisible = ['feature/merged', 'feature/shipped']

    // 1. Overview: branches are the subjects, risk-first, merged folded.
    await page.setViewport(1000, 1000)
    await openView('overview')
    let view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.equal(view.view, 'overview')
    assert.equal(view.aria, '分支合并状态')
    assert.equal(view.title, '分支合并状态')
    assert.equal(view.timelineIndex, 1, 'overview places branch status directly after its conclusion card')
    assert.match(view.childClasses[0], /concl/)
    assert.match(view.hint, /以分支为主体/)
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown', 'merged'])
    assert.deepEqual(view.groups.map((group) => group.open), [true, false, false], 'pending/unmerged is open by default; unverified and merged groups fold')
    assert.deepEqual(view.groups[0].visible, pendingVisible, 'unmerged branches first, then merged only elsewhere, then local-only; newest tip first inside a state')
    assert.deepEqual(view.groups[1].visible, [])
    assert.deepEqual(view.groups[2].visible, [])
    assert.match(view.groups[0].cls, /bt-group--critical/)
    assert.match(view.groups[0].summary, /未合并与待跟进/)
    assert.match(view.groups[0].summary, /含 3 个未合并分支/)
    assert.ok(view.counts.some((chip) => /未合并 3/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /已合并进其他分支 1/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /仅本地已合并 1/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /待核验 1/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /已合并进主分支 2/.test(chip.text)))
    assert.match(view.meta, /main · origin\/main/)
    assert.match(view.meta, /共 8 个分支/)
    assert.match(view.meta, /检测于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    assert.equal(view.meta.includes('数据可能已过期'), false)
    assert.equal(view.resolved, '')
    assert.equal(view.items.length, 8)
    assert.ok(view.items.every((item) => item.name.startsWith('feature/')), 'every row is named by a repository branch')
    assert.equal(view.items.some((item) => item.hasLink), false, 'branch rows are not task links')
    assert.equal(view.timelineText.includes('任务流水线'), false, 'completed task titles are not branch subjects')
    assert.equal(view.timelineText.includes('feature/unverified'), false)
    assert.equal(view.timelineText.includes('feature/merged'), false)
    const byName = Object.fromEntries(view.items.map((item) => [item.name, item]))
    assert.equal(byName['feature/parallel'].badge, '未合并')
    assert.equal(byName['feature/parallel'].badgeClass, 'bt-badge bt-badge--unmerged')
    assert.equal(byName['feature/parallel'].scope, '仅远端')
    assert.ok(byName['feature/parallel'].facts.includes('合并去向 未合并进任何分支'))
    assert.ok(byName['feature/parallel'].facts.includes('最新提交 fffffff'))
    assert.match(byName['feature/parallel'].timeTitle, /^最新提交于 \d{4}-\d{2}-\d{2}/)
    assert.ok(byName['feature/integration'].facts.includes('合并去向 未合并进任何分支'))
    assert.ok(byName['feature/integration'].facts.includes('已并入的分支 feature/refactor'), 'an integration branch lists the pending branch merged into it')
    assert.equal(byName['feature/integration'].badge, '未合并')
    assert.equal(byName['feature/refactor'].badge, '已合并进其他分支')
    assert.ok(byName['feature/refactor'].facts.includes('合并去向 feature/integration'))
    assert.equal(byName['feature/local-wip'].badge, '仅本地已合并')
    assert.ok(byName['feature/local-wip'].facts.includes('合并去向 main'))
    assert.equal(byName['feature/merged'].badge, '已合并进主分支')
    assert.ok(byName['feature/merged'].facts.includes('合并去向 main · origin/main'))
    assert.equal(byName['feature/shipped'].badge, '已合并进主分支')
    assert.equal(byName['feature/shipped'].scope, '仅远端')
    assert.ok(byName['feature/shipped'].facts.includes('合并去向 origin/main'))
    assert.equal(byName['feature/unverified'].badge, '待核验')
    assert.ok(byName['feature/unverified'].facts.includes('合并去向 待核验'))
    assert.equal(new Set(view.items.map((item) => item.badgeColor)).size, 5, 'five branch states use five distinct badge colours')
    assert.equal(new Set(view.items.map((item) => item.markerColor)).size, 5, 'branch nodes carry the same five distinct colours')
    assert.equal(byName['feature/parallel'].branchColor, byName['feature/parallel'].badgeColor)
    assert.equal(byName['feature/merged'].branchColor, byName['feature/merged'].badgeColor)
    assert.notEqual(byName['feature/parallel'].cardColor, byName['feature/refactor'].cardColor)
    assert.notEqual(byName['feature/refactor'].cardColor, byName['feature/local-wip'].cardColor)
    assert.equal(view.overflow, 0)

    // 2. Groups fold/unfold; choices survive a polling re-render; state change redraws.
    await page.click('#viewPanel .bt-group--merged > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--merged')?.open === true", { label: 'merged group expands' })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups.map((group) => group.open), [true, false, true])
    assert.deepEqual(view.groups[2].visible, mergedVisible)
    assert.match(view.timelineText, /已合并进主分支/)
    assert.match(view.timelineText, /最新提交 bbbbbbb/)
    await page.click('#viewPanel .bt-group--unknown > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--unknown')?.open === true", { label: 'unknown group expands' })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups[1].visible, ['feature/unverified'])
    assert.match(view.timelineText, /feature\/unverified/)

    await page.evaluate("window.__oldBtSec = document.querySelector('#viewPanel .bt-sec')")
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 2000).toISOString(), error: null, fingerprint: 'repo-fp', branches })
    await page.waitFor("window.__oldBtSec && window.__oldBtSec !== document.querySelector('#viewPanel .bt-sec')", { label: 'poll rerender includes changed branch snapshot', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups.map((group) => group.open), [true, true, true], 'user-expanded groups stay open across polling re-render')
    assert.deepEqual(view.groups[0].visible, pendingVisible)
    await page.click('#viewPanel .bt-group--pending > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--pending')?.open === false", { label: 'pending group can be folded' })
    view = await page.evaluate(inspect)
    assert.equal(view.groups[0].visible.length, 0)
    await page.click('#viewPanel .bt-group--pending > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--pending')?.open === true", { label: 'pending group reopens' })

    // 3. Outcome lens: only unmerged/pending and unverified branches, routine merged is a compact green line.
    await openView('outcome')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'outcome')
    assert.equal(view.title, '分支合并风险')
    assert.match(view.hint, /只列未合并与待核验分支/)
    assert.equal(view.timelineIndex, 1, 'outcome places branch risk directly after the outcome focus')
    assert.match(view.childClasses[0], /outcome-focus/)
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown'])
    assert.deepEqual(view.groups.map((group) => group.open), [true, false])
    assert.equal(view.items.length, 6)
    assert.equal(view.items.some((item) => item.name === 'feature/merged' || item.name === 'feature/shipped'), false)
    assert.equal(view.resolved, '已合并进主分支 2 个分支')
    assert.match(view.resolvedColor, /rgb\(10, 122, 85\)|rgb\(66, 211, 165\)/, 'merged reassurance uses theme green')

    // 4. Delivery lens: opens with branches and their merge destinations.
    await openView('delivery')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'delivery')
    assert.equal(view.title, '分支合并状态')
    assert.match(view.hint, /逐个分支查看合并去向/)
    assert.equal(view.timelineIndex, 0, 'delivery opens with branch merge destinations')
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown', 'merged'])
    assert.deepEqual(view.groups.map((group) => group.open), [true, false, false])
    assert.equal(view.items.length, 8)
    assert.ok(view.items.every((item) => item.facts.some((fact) => fact.startsWith('合并去向 '))))

    // 5. Execution lens: adds verification time and the latest commit per branch.
    await openView('execution')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'execution')
    assert.equal(view.title, '分支合并状态')
    assert.match(view.hint, /附最新提交与核验时间/)
    assert.ok(view.timelineIndex > 0 && view.timelineIndex < view.childClasses.length - 1, 'execution keeps branch status between current work and recent completions')
    assert.match(view.childClasses[view.timelineIndex - 1], /sec-now|sec-next/)
    const execParallel = view.items.find((item) => item.name === 'feature/parallel')
    assert.ok(execParallel.facts.some((fact) => /^最新提交 fffffff$/.test(fact)))
    assert.ok(execParallel.facts.some((fact) => /^检测于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(fact)))
    assert.ok(view.items.every((item) => item.facts.some((fact) => fact.startsWith('检测于 '))))
    assert.equal(view.groups[2].open, false, 'routine merged branches stay folded in execution')

    // 6. Coordination lens: pending branches stay in view with merge facts for handoff.
    await openView('coordination')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'coordination')
    assert.equal(view.title, '分支合并协作')
    assert.match(view.hint, /便于接手/)
    assert.equal(view.timelineIndex, 1, 'coordination places branch handoff after its focus card and before owners')
    assert.match(view.childClasses[0], /concl/)
    assert.match(view.childClasses[2], /sec-owners/)
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown'])
    assert.equal(view.resolved, '已合并进主分支 2 个分支')
    assert.equal(view.items.length, 6)
    assert.equal(view.items.some((item) => item.facts.some((fact) => fact.startsWith('负责人 '))), false, 'branch rows stay branch facts, not task ownership rows')
    const coordRefactor = view.items.find((item) => item.name === 'feature/refactor')
    assert.ok(coordRefactor.facts.includes('合并去向 feature/integration'))

    // 7. Narrow viewport: pending branches remain readable with no horizontal overflow.
    await page.setViewport(390, 900)
    await openView('overview')
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups[0].visible, pendingVisible)
    assert.equal(view.overflow, 0, 'branch panel never causes horizontal overflow at 390px')
    assert.equal(view.items.some((item) => item.hasLink), false)
    assert.match(view.timelineText, /feature\/parallel/)
    assert.match(view.timelineText, /feature\/refactor/)

    // 8. A repository that only has its default branch says so explicitly.
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 4000).toISOString(), error: null, fingerprint: 'main-only', branches: [branches[0]] })
    await sleep(4200) // the read-only service caches /api/progress for 4 seconds
    await openView('overview')
    view = await page.evaluate(inspect)
    assert.equal(view.items.length, 0)
    assert.equal(view.counts.length, 0)
    assert.equal(view.groups.length, 0)
    assert.equal(view.empty, '仓库当前只有 main，暂无其他分支')
    assert.match(view.meta, /main · origin\/main/)
    assert.match(view.meta, /共 0 个分支/)
    assert.match(view.meta, /检测于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
