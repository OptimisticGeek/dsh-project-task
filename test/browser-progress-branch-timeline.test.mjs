import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { saveGitRepoState, saveGitTaskState } from '../lib/database.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: project progress shows a foldable branch merge timeline in all five lenses, highlights unmerged branches, and keeps their colours distinct', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-branch-timeline')
    execFileSync('git', ['-C', root, 'init', '--quiet', '--initial-branch=main'], { windowsHide: true })
    const cli = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const milestone = cli(['milestone', 'create', '--name', '版本交付里程碑', '--stages', '交付'], 'create milestone').milestone
    const stage = cli(['milestone', 'list'], 'list stages').stages.find((item) => item.milestoneCode === milestone.code)
    const doneWith = (title, version) => {
      const id = cli(['create', '--title', title, '--priority', 'P1', '--stage', stage.code], `create ${title}`).task.id
      cli(['start', id], `start ${id}`)
      cli(['done', id, '--version', version, '--evidence', `${title}已验收。`], `done ${id}`)
      return id
    }
    const ids = {
      mainline: doneWith('主线已经合并的交付', 'v-main'),
      local: doneWith('只在本地主线的交付', 'v-local'),
      tracked: doneWith('仍在活跃分支的交付', 'v-tracked'),
      orphan: doneWith('孤立分支疑似遗漏的交付', 'v-orphan'),
      unknown: doneWith('手工标签待核验的交付', 'v-tag-1.2.3'),
    }
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const now = Date.now()
    const iso = new Date(now - 45000).toISOString()
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'repo-fp', branches: [] })
    const base = { localMainContains: null, remoteMainContains: null, mainRef: 'refs/heads/main', remoteRef: 'refs/remotes/origin/main', sourceTipSha: null, sourceTipAt: null, activeBranches: [], evidence: {}, fingerprint: 'x', checkedAt: iso, riskSince: null, alertTaskId: null }
    const commits = { mainline: 'a'.repeat(40), local: 'b'.repeat(40), tracked: 'c'.repeat(40), orphan: 'd'.repeat(40) }
    saveGitTaskState(root, ids.mainline, { ...base, state: 'mainline', deliveredCommit: commits.mainline, localMainContains: true, remoteMainContains: true, sourceBranch: 'feature/already-merged', reason: 'contained_in_main' })
    saveGitTaskState(root, ids.local, { ...base, state: 'local_main_only', deliveredCommit: commits.local, localMainContains: true, remoteMainContains: false, sourceBranch: 'feature/local-delivery', reason: 'not_in_remote_main' })
    saveGitTaskState(root, ids.tracked, { ...base, state: 'tracked', deliveredCommit: commits.tracked, localMainContains: false, remoteMainContains: false, sourceBranch: 'feature/active-delivery', activeBranches: ['feature/active-delivery'], reason: 'contained_in_active_branch' })
    const orphanState = { ...base, state: 'orphaned', deliveredCommit: commits.orphan, localMainContains: false, remoteMainContains: false, sourceBranch: 'feature/orphaned-delivery', activeBranches: [], reason: 'not_in_main_or_active_branch', riskSince: new Date(now - 26 * 3600000).toISOString(), alertTaskId: 'T-9999' }
    saveGitTaskState(root, ids.orphan, orphanState)
    saveGitTaskState(root, ids.unknown, { ...base, state: 'unknown', deliveredCommit: null, sourceBranch: 'main', reason: 'manual_version' })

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
      // Native <details> supplies the fold; an item inside a closed group is
      // not a visible timeline row even if the browser keeps its layout boxes.
      const visible = (el) => Boolean(el && el.getClientRects().length && el.closest('details')?.open !== false)
      const groups = [...sec.querySelectorAll(':scope > .bt-group')].map((group) => ({
        key: group.dataset.btGroup,
        open: group.open,
        cls: group.className,
        summary: group.querySelector(':scope > summary')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        all: [...group.querySelectorAll('.bt-item')].map((item) => item.dataset.btTask),
        visible: [...group.querySelectorAll('.bt-item')].filter(visible).map((item) => item.dataset.btTask),
      }))
      const items = [...sec.querySelectorAll('.bt-item')].map((item) => {
        const badge = item.querySelector('.bt-badge')
        const marker = item.querySelector('.bt-marker')
        const card = item.querySelector('.bt-card')
        const cs = getComputedStyle(badge)
        const ms = getComputedStyle(marker)
        const cds = getComputedStyle(card)
        return {
          id: item.dataset.btTask,
          state: item.dataset.btState,
          cls: item.className,
          text: item.innerText.replace(/\\s+/g, ' ').trim(),
          badge: badge?.textContent.trim() || '',
          badgeClass: badge?.className || '',
          badgeColor: cs.color,
          markerColor: ms.backgroundColor,
          cardColor: cds.backgroundColor,
          cardBorder: cds.borderLeftColor,
          href: item.querySelector('.bt-title')?.getAttribute('href') || '',
          target: item.querySelector('.bt-title')?.getAttribute('target') || '',
          facts: [...item.querySelectorAll('.bt-fact')].map((f) => {
            const label = f.querySelector('.bt-fact__label')?.textContent || ''
            const value = f.querySelector('.bt-fact__value')?.textContent || ''
            return (label + ' ' + value).trim()
          }),
          risk: [...(item.querySelector('.bt-risk')?.children || [])].map((part) => part.textContent.trim()).join(' '),
        }
      })
      return {
        exists: true,
        view: sec.dataset.btView,
        title: sec.querySelector('.bt-head .sec-title')?.textContent || '',
        hint: sec.querySelector('.bt-head .sec-hint')?.textContent || '',
        counts: [...sec.querySelectorAll('.bt-count')].map((chip) => ({ cls: chip.className, text: chip.innerText.replace(/\\s+/g, ' ').trim(), color: getComputedStyle(chip).color })),
        meta: sec.querySelector('.bt-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        groups,
        items,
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
      await page.waitFor(`document.querySelector('#viewPanel .bt-sec[data-bt-view="${view}"]') && document.querySelector('.counts')`, { label: `${view} branch timeline`, timeout: 9000 })
      await sleep(120)
    }

    // 1. Overview: risk-first full timeline. Pending is open and strong; the
    //    other groups start folded so their items are not visible yet.
    await page.setViewport(1000, 1000)
    await openView('overview')
    let view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.equal(view.view, 'overview')
    assert.equal(view.title, '分支合并时间轴')
    assert.equal(view.timelineIndex, 1, 'overview places the timeline directly after its conclusion card')
    assert.match(view.childClasses[0], /concl/)
    assert.match(view.hint, /未合并分支优先显示/)
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown', 'merged'])
    assert.deepEqual(view.groups.map((group) => group.open), [true, false, false], 'pending/unmerged is open by default; verified and merged groups fold')
    assert.deepEqual(view.groups[0].visible, [ids.orphan, ids.tracked, ids.local], 'unmerged risk items are visible above the fold in severity order')
    assert.deepEqual(view.groups[1].visible, [], 'unverified deliveries stay folded')
    assert.deepEqual(view.groups[2].visible, [], 'routine merged deliveries stay folded')
    assert.match(view.groups[0].cls, /bt-group--critical/)
    assert.match(view.groups[0].summary, /^▸?.*待跟进与未合并 3 含 1 项疑似遗漏/)
    assert.match(view.timelineText, /孤立分支疑似遗漏的交付/)
    assert.equal(view.timelineText.includes('手工标签待核验的交付'), false, 'folded unknown rows are not visible timeline content')
    assert.equal(view.timelineText.includes('主线已经合并的交付'), false, 'folded merged rows are not visible timeline content')
    assert.ok(view.counts.some((chip) => /疑似遗漏 1/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /活跃分支 1/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /仅本地主分支 1/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /待核验 1/.test(chip.text)))
    assert.ok(view.counts.some((chip) => /已合并主分支 1/.test(chip.text)))
    assert.match(view.meta, /main · origin\/main/)
    assert.match(view.meta, /检测于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    assert.equal(view.meta.includes('数据可能已过期'), false)
    const byState = Object.fromEntries(view.items.map((item) => [item.state, item]))
    assert.equal(byState.orphaned.badge, '疑似遗漏')
    assert.match(byState.orphaned.badgeClass, /bt-badge--orphaned/)
    assert.match(byState.orphaned.risk, /待处理/)
    assert.match(byState.orphaned.risk, /提醒任务 T-9999/)
    assert.ok(byState.orphaned.text.includes('分支 feature/orphaned-delivery'))
    assert.equal(byState.orphaned.href, `/detail?id=${encodeURIComponent(projectId)}#${ids.orphan}`)
    assert.equal(byState.orphaned.target, '_blank')
    assert.equal(byState.tracked.badge, '活跃分支')
    assert.match(byState.tracked.badgeClass, /bt-badge--tracked/)
    assert.ok(byState.tracked.text.includes('分支 feature/active-delivery'))
    assert.equal(byState.local_main_only.badge, '仅本地主分支')
    assert.ok(byState.local_main_only.text.includes('分支 main'), 'main is preferred once the delivery is contained locally')
    assert.equal(byState.local_main_only.text.includes('feature/local-delivery'), false)
    assert.equal(byState.unknown.badge, '待核验')
    assert.equal(byState.mainline.badge, '已合并主分支')
    assert.ok(byState.mainline.facts.includes('分支 main'), 'merged delivery prefers main over original feature branch')
    assert.equal(byState.mainline.facts.some((fact) => fact.includes('feature/already-merged')), false)
    assert.notEqual(byState.orphaned.badgeColor, byState.tracked.badgeColor)
    assert.notEqual(byState.tracked.badgeColor, byState.local_main_only.badgeColor)
    assert.notEqual(byState.local_main_only.badgeColor, byState.unknown.badgeColor)
    assert.notEqual(byState.unknown.badgeColor, byState.mainline.badgeColor)
    assert.equal(new Set(view.items.map((item) => item.badgeColor)).size, 5, 'five states use five distinct badge colours')
    assert.equal(new Set(view.items.map((item) => item.markerColor)).size, 5, 'timeline nodes carry the same five distinct colours')
    assert.notEqual(byState.orphaned.cardColor, byState.tracked.cardColor)
    assert.notEqual(byState.tracked.cardColor, byState.local_main_only.cardColor)
    assert.equal(view.overflow, 0)

    // 2. Groups can be folded/unfolded. Opening merged reveals green facts;
    //    reopening pending keeps unmerged visible. User choices survive a poll
    //    re-render triggered by a snapshot change without losing timeline DOM.
    await page.click('#viewPanel .bt-group--merged > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--merged')?.open === true", { label: 'merged group expands' })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups.map((group) => group.open), [true, false, true])
    assert.deepEqual(view.groups[2].visible, [ids.mainline])
    assert.ok(view.timelineText.includes('主线已经合并的交付'))
    assert.match(view.timelineText, /提交 aaaaaaa/)

    await page.click('#viewPanel .bt-group--unknown > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--unknown')?.open === true", { label: 'unknown group expands' })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups[1].visible, [ids.unknown])
    assert.ok(view.timelineText.includes('手工标签待核验的交付'))

    await page.evaluate("window.__oldBtSec = document.querySelector('#viewPanel .bt-sec')")
    saveGitTaskState(root, ids.orphan, { ...orphanState, checkedAt: new Date(now + 2000).toISOString() })
    await page.waitFor("window.__oldBtSec && window.__oldBtSec !== document.querySelector('#viewPanel .bt-sec')", { label: 'poll rerender includes changed git snapshot', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups.map((group) => group.open), [true, true, true], 'user-expanded merged and unknown groups stay open across polling re-render')
    assert.deepEqual(view.groups[0].visible, [ids.orphan, ids.tracked, ids.local], 'actionable pending group remains open')
    await page.click('#viewPanel .bt-group--pending > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--pending')?.open === false", { label: 'pending group can be folded' })
    view = await page.evaluate(inspect)
    assert.equal(view.groups[0].visible.length, 0, 'even unmerged group can be collapsed when the reader wants')
    await page.click('#viewPanel .bt-group--pending > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--pending')?.open === true", { label: 'pending group reopens' })

    // 3. Outcome lens: boss-facing branch merge risks only. Routine merged
    //    work is a compact positive line instead of another long list.
    await openView('outcome')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'outcome')
    assert.equal(view.title, '分支合并风险')
    assert.equal(view.timelineIndex, 1, 'outcome places branch risk directly after the outcome focus')
    assert.match(view.childClasses[0], /outcome-focus/)
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown'], 'outcome omits routine merged/unknown detail except compact status')
    assert.deepEqual(view.groups.map((group) => group.open), [true, false])
    assert.equal(view.resolved, '已合并主分支 1 项')
    assert.notEqual(view.resolvedColor, byState.orphaned.badgeColor, 'merged reassurance uses green, distinct from risk red')
    assert.match(view.resolvedColor, /rgb\(10, 122, 85\)|rgb\(66, 211, 165\)/, 'resolved note uses theme green')
    assert.equal(view.timelineText.includes('主线已经合并的交付'), false)
    assert.match(view.timelineText, /孤立分支疑似遗漏的交付/)

    // 4. Delivery lens: full timeline with milestone context for each branch.
    await openView('delivery')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'delivery')
    assert.equal(view.title, '分支合并时间轴')
    assert.equal(view.timelineIndex, 0, 'delivery opens with the branch timeline')
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown', 'merged'])
    assert.deepEqual(view.groups.map((group) => group.open), [true, false, false])
    assert.ok(view.items.every((item) => item.facts.some((fact) => fact.includes('所属里程碑 版本交付里程碑'))), 'delivery view carries delivery milestone context')

    // 5. Execution lens: technical commit/version and detection time for each
    //    delivery, still risk-first and collapsible for merged routine work.
    await openView('execution')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'execution')
    assert.equal(view.title, '交付分支时间轴')
    assert.ok(view.timelineIndex > 0 && view.timelineIndex < view.childClasses.length - 1, 'execution puts branch delivery between current work and recent completions')
    assert.match(view.childClasses[view.timelineIndex - 1], /sec-now|sec-next/, 'execution timeline follows the doing/next work sections')
    const execOrphan = view.items.find((item) => item.id === ids.orphan)
    assert.ok(execOrphan.facts.some((fact) => /^提交 ddddddd$/.test(fact)))
    assert.ok(execOrphan.facts.some((fact) => /^检测于 \d{4}-\d{2}-\d{2}/.test(fact)))
    assert.ok(execOrphan.facts.some((fact) => fact.startsWith('分支 ')))
    const execMain = view.items.find((item) => item.id === ids.mainline)
    assert.ok(execMain.facts.some((fact) => fact === '版本 v-main'), 'non-hash release label stays visible next to the commit')
    assert.equal(view.groups[2].open, false)

    // 6. Coordination lens: pending branches identify their owner so someone
    //    can pick them up; merged work is only a green resolved count.
    await openView('coordination')
    view = await page.evaluate(inspect)
    assert.equal(view.view, 'coordination')
    assert.equal(view.title, '分支合并协作时间轴')
    assert.equal(view.timelineIndex, 1, 'coordination places branch ownership after its focus card and before owners')
    assert.match(view.childClasses[0], /concl/)
    assert.match(view.childClasses[2], /sec-owners/)
    assert.deepEqual(view.groups.map((group) => group.key), ['pending', 'unknown'])
    const ownerValues = view.items.map((item) => item.facts.find((fact) => fact.startsWith('负责人 ')))
    assert.equal(ownerValues.length, 4, 'every listed branch in the collaboration lens names an owner')
    assert.ok(ownerValues.every((value) => /^负责人 tester(?:@[0-9a-f]{8})?$/.test(String(value))), `listed deliveries show owner: ${JSON.stringify(ownerValues)}`)
    assert.equal(view.resolved, '已合并主分支 1 项')

    // 7. Narrow viewport: highlighted pending timeline still fits and remains
    //    readable, with no horizontal overflow.
    await page.setViewport(390, 900)
    await openView('overview')
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups[0].visible, [ids.orphan, ids.tracked, ids.local])
    assert.equal(view.overflow, 0, 'branch timeline never causes horizontal overflow at 390px')
    assert.ok(view.items.filter((item) => item.state !== 'unknown').every((item) => item.href.startsWith('/detail?id=')))
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
