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

test('real browser: project progress renders branches as subjects with merged/unmerged verdicts and destinations only in overview, directly below recent completions', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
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
    const openOverview = async () => {
      await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
      await page.waitFor("document.querySelector('#viewPanel .bt-sec[data-bt-view=\"overview\"]') && document.querySelector('.counts')", { label: 'overview branch panel', timeout: 9000 })
      await sleep(120)
    }
    const pendingVisible = ['feature/parallel', 'feature/integration', 'feature/release-hotfix', 'feature/refactor', 'feature/local-wip']
    const mergedVisible = ['feature/merged', 'feature/shipped']
    const pendingGeometry = () => page.evaluate(`(() => {
      const line = document.querySelector('#viewPanel .bt-group--pending .bt-line')
      const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
      const lr = rect(line)
      const items = [...line.querySelectorAll(':scope > .bt-item')].map((item) => {
        const marker = rect(item.querySelector('.bt-marker'))
        return { name: item.dataset.btBranch, card: rect(item.querySelector('.bt-card')), marker: { x: marker.left + marker.width / 2, y: marker.top + marker.height / 2 } }
      })
      return {
        display: getComputedStyle(line).display,
        line: lr,
        items,
        totalCardHeight: items.reduce((sum, item) => sum + item.card.height, 0),
        singleLineClass: document.querySelector('#viewPanel .bt-group--unknown .bt-line')?.className || '',
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })()`)

    // 1. Overview: branches are the subjects, risk-first, merged folded.
    await page.setViewport(1000, 1000)
    await openOverview()
    let view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.equal(view.view, 'overview')
    assert.equal(view.aria, '分支状态')
    assert.equal(view.title, '分支状态')
    assert.equal(view.timelineIndex, view.childClasses.length - 1, 'overview places branch status last, after recent completions')
    assert.match(view.childClasses[view.timelineIndex - 1], /sec-recent/, 'branch status sits directly below 近期完成')
    assert.ok(view.timelineIndex > 1)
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
    assert.equal(view.items.every((item) => item.facts.every((fact) => !fact.startsWith('检测于 '))), true, 'overview keeps detection time in the panel meta instead of repeating it on each branch')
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

    // 1b. Alternating timeline: branches pair left/right around the central
    //     rail, so five pending branches occupy three rows instead of five.
    let geometry = await pendingGeometry()
    assert.equal(geometry.display, 'grid')
    assert.equal(geometry.items.length, 5)
    assert.match(geometry.singleLineClass, /bt-line--single/, 'a one-branch group keeps a full-width single-column card')
    const axisX = geometry.line.left + geometry.line.width / 2
    const [first, second, third, fourth, fifth] = geometry.items
    assert.ok(first.card.right < second.card.left, 'odd and even branches sit on opposite sides of the timeline')
    assert.ok(second.card.left > axisX && first.card.right < axisX, 'the central rail runs between the two columns')
    assert.ok(Math.abs(first.marker.x - axisX) <= 1 && Math.abs(second.marker.x - axisX) <= 1, 'both markers sit on the central rail')
    assert.ok(second.marker.y > first.marker.y + 10, 'the right-hand marker is nudged down to form a zigzag timeline')
    assert.ok(Math.abs((second.card.top - first.card.top) - (second.marker.y - first.marker.y)) <= 1, 'the marker offset follows its card')
    assert.ok(Math.min(first.card.bottom, second.card.bottom) > Math.max(first.card.top, second.card.top) + 20, 'the first two branches share one visual row')
    assert.ok(Math.abs(third.card.left - first.card.left) <= 1, 'the third branch returns to the left column')
    assert.ok(third.card.top >= Math.max(first.card.bottom, second.card.bottom) - 1, 'the third branch starts on the next row')
    assert.ok(Math.abs(fourth.card.left - second.card.left) <= 1 && fourth.card.top > third.card.top, 'the fourth branch is on the right in the second row')
    assert.ok(Math.abs(fifth.card.left - first.card.left) <= 1 && fifth.card.top >= Math.max(third.card.bottom, fourth.card.bottom) - 1, 'the fifth branch starts a third row on the left')
    assert.ok(geometry.line.height < geometry.totalCardHeight - 30, `paired rows are denser than stacking all cards (${geometry.line.height} vs ${geometry.totalCardHeight})`)
    assert.equal(geometry.overflow, 0)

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
    await page.waitFor("window.__oldBtSec && window.__oldBtSec !== document.querySelector('#viewPanel .bt-sec')", { label: 'poll rerender includes changed branch snapshot', timeout: 20000 })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups.map((group) => group.open), [true, true, true], 'user-expanded groups stay open across polling re-render')
    assert.deepEqual(view.groups[0].visible, pendingVisible)
    await page.click('#viewPanel .bt-group--pending > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--pending')?.open === false", { label: 'pending group can be folded' })
    view = await page.evaluate(inspect)
    assert.equal(view.groups[0].visible.length, 0)
    await page.click('#viewPanel .bt-group--pending > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--pending')?.open === true", { label: 'pending group reopens' })

    // 3. Only two perspectives exist, and branch status is shown once — in overview.
    const tabs = await page.evaluate("[...document.querySelectorAll('.view-tab')].map((node) => node.textContent)")
    assert.deepEqual(tabs, ['总览', '协作'], 'the five overlapping lenses are collapsed to two distinct questions')
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true' && document.querySelector('#viewPanel')?.getAttribute('aria-labelledby') === 'viewTab-coordination'", { label: 'switch to coordination' })
    await sleep(100)
    const cooperation = await page.evaluate(`(() => {
      const panel = document.querySelector('#viewPanel')
      return {
        selected: document.querySelector('.view-tab[aria-selected="true"]')?.textContent,
        hasBranch: Boolean(panel.querySelector('.bt-sec')),
        hasBranchTitle: [...panel.querySelectorAll('.sec-title')].some((node) => node.textContent === '分支状态'),
        text: panel.innerText,
        sections: [...panel.querySelectorAll('.sec-title')].map((node) => node.textContent),
      }
    })()`)
    assert.equal(cooperation.selected, '协作')
    assert.equal(cooperation.hasBranch, false, 'coordination does not repeat the branch status panel')
    assert.equal(cooperation.hasBranchTitle, false)
    assert.equal(cooperation.text.includes('feature/parallel'), false)
    assert.equal(cooperation.text.includes('未合并与待跟进'), false)
    assert.equal(cooperation.text.includes('合并去向'), false)
    assert.deepEqual(cooperation.sections, ['活跃持有者', '近期完成 · 待核验'])
    for (const legacy of ['outcome', 'delivery', 'execution']) {
      await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=${legacy}`)
      await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('#viewPanel .bt-sec')", { label: `${legacy} falls back to overview`, timeout: 9000 })
      assert.equal(await page.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.textContent"), '总览', `removed perspective "${legacy}" falls back to overview`)
    }

    // 4. At the common 548px sidebar width the alternating timeline still fits.
    await page.setViewport(548, 900)
    await openOverview()
    geometry = await pendingGeometry()
    assert.equal(geometry.display, 'grid', '548px keeps the two-sided timeline')
    assert.ok(geometry.items.every((item) => item.card.width >= 200), 'each side keeps a readable card width')
    assert.ok(geometry.items[0].card.right < geometry.items[1].card.left, 'both columns are used at 548px')
    assert.ok(Math.abs(geometry.items[1].card.top - geometry.items[0].card.top) >= 12, 'zigzag offset survives at 548px')
    assert.ok(geometry.line.height < geometry.totalCardHeight - 30, 'alternating layout still saves vertical space at 548px')
    assert.equal(geometry.overflow, 0, '548px timeline has no horizontal overflow')

    // 5. Narrow phone viewports fall back to one column on the left rail.
    await page.setViewport(390, 900)
    await openOverview()
    view = await page.evaluate(inspect)
    geometry = await pendingGeometry()
    assert.equal(geometry.display, 'block', '390px falls back to a single-column timeline')
    assert.equal(geometry.items.length, 5)
    assert.ok(geometry.items.every((item) => Math.abs(item.card.left - geometry.items[0].card.left) <= 1), 'all cards share the same left edge on phones')
    assert.ok(geometry.items.every((item, index) => index === 0 || item.card.top >= geometry.items[index - 1].card.bottom - 1), 'cards stack vertically without overlap')
    assert.ok(geometry.items.every((item) => item.marker.x < item.card.left), 'markers sit on the left rail beside each card')
    assert.ok(geometry.items.every((item) => item.card.width >= 280), 'phone cards keep the full available width')
    assert.ok(geometry.line.height >= geometry.totalCardHeight, 'phone fallback stacks every card vertically')
    assert.deepEqual(view.groups[0].visible, pendingVisible)
    assert.equal(view.overflow, 0, 'branch panel never causes horizontal overflow at 390px')
    assert.equal(view.items.some((item) => item.hasLink), false)
    assert.match(view.timelineText, /feature\/parallel/)
    assert.match(view.timelineText, /feature\/refactor/)

    // 6. A repository that only has its default branch says so explicitly.
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 4000).toISOString(), error: null, fingerprint: 'main-only', branches: [branches[0]] })
    await sleep(4200) // the read-only service caches /api/progress for 4 seconds
    await openOverview()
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
