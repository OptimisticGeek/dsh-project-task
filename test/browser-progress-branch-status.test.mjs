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

test('real browser: branch area lists the default branch and independent branches newest-first in one flat list with expand/collapse; no groups, timeline rail or markers; merged-into-default branches stay hidden', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-branch-flat-list')
    execFileSync('git', ['-C', root, 'init', '--quiet', '--initial-branch=main'], { windowsHide: true })
    // The overview (and thus the branch area) only renders when the project has
    // at least one task; seed a couple so the flat list is reachable.
    const cli = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    for (const [title, version] of [['分支列表验收用交付', 'v-flat-one'], ['另一项分支列表验收交付', 'v-flat-two']]) {
      const id = cli(['create', '--title', title, '--priority', 'P1'], `create ${title}`).task.id
      cli(['start', id], `start ${id}`)
      cli(['done', id, '--version', version, '--evidence', `${title}已验收。`], `done ${id}`)
    }
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const now = Date.now()
    const iso = new Date(now - 45000).toISOString()
    const at = (offsetMs) => new Date(now - offsetMs).toISOString()
    const sha = (ch) => ch.repeat(Math.ceil(40 / ch.length)).slice(0, 40)
    const lonely = (name, tip, tipAt, extra = {}) => ({ name, state: 'unmerged', tip, tipAt, active: true, local: true, remoteTracked: false, remote: false, mergedInto: [], contains: [], ...extra })
    // main is the newest commit, then six independent branches from newest to
    // oldest: seven cards total, so the list pages at five.
    const branches = [
      { name: 'main', isDefault: true, state: 'default', tip: sha('a'), tipAt: at(1000), active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: [], push: { hasRemoteTwin: true, ahead: 2, behind: 0 } },
      lonely('feature/lonely-a', sha('1'), at(2000), {
        push: { hasRemoteTwin: true, ahead: 1, behind: 0 },
        pushDetail: { linkedTasks: [{ id: 'T-0101', title: '独立分支交付', commit: sha('1') }], unpushedCommits: [{ sha: sha('8'), subject: 'docs(release): 归档 V0.2.0 里程碑文档并记录发版' }], unpushedCommitCount: 1, uniqueCommitCount: 2, truncated: false },
        attribution: { linkedTasks: [{ id: 'T-0102', title: '已确认任务', commit: sha('1') }], pendingTasks: [{ id: 'T-0103', title: '待核对任务', version: 'v9', commit: sha('a'), reason: 'already_in_main' }], unattributedCommits: [{ sha: sha('7'), subject: '无任务对应提交' }], unattributedCommitCount: 1, uniqueCommitCount: 1, truncated: false },
      }),
      lonely('feature/lonely-b', sha('2'), at(3000)),
      lonely('feature/lonely-c', sha('3'), at(4000)),
      lonely('feature/lonely-d', sha('4'), at(5000)),
      lonely('feature/lonely-e', sha('5'), at(6000)),
      lonely('feature/lonely-f', sha('6'), at(7000)),
      // Merged-into-default and other verdicts stay in the snapshot but are
      // never rendered.
      { name: 'feature/merged-hidden', state: 'merged', tip: sha('b'), tipAt: at(1500), active: true, local: true, remoteTracked: true, remote: true, mergedInto: [{ name: 'main', kind: 'default' }], contains: [] },
      { name: 'feature/local-wip', state: 'local_only', tip: sha('c'), tipAt: at(8000), active: true, local: true, remoteTracked: false, remote: false, mergedInto: [{ name: 'main', kind: 'default' }], contains: [] },
    ]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'flat-v1', branches })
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
      const items = [...sec.querySelectorAll('.bt-list .bt-item')].map((item) => {
        const card = item.querySelector('.bt-card')
        return {
          name: item.dataset.btBranch,
          state: item.dataset.btState,
          cls: item.className,
          branchColor: getComputedStyle(item.querySelector('.bt-branch')).color,
          cardColor: getComputedStyle(card).backgroundColor,
          text: item.innerText.replace(/\\s+/g, ' ').trim(),
          facts: [...item.querySelectorAll('.bt-fact')].map((f) => (f.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (f.querySelector('.bt-fact__value')?.textContent || '')).map((t) => t.trim()),
          hasAttribution: Boolean(item.querySelector('.bt-attrib:not(.bt-push)')),
          attributionWaiting: item.querySelector('.bt-attrib:not(.bt-push) .bt-attrib__waiting')?.textContent || '',
          pushBlock: (() => { const box = item.querySelector('.bt-push'); if (!box) return null; return { taskLinks: [...box.querySelectorAll('.bt-attrib__row--tasks a.bt-task')].map((a) => a.textContent), timeline: [...box.querySelectorAll('.bt-task-timeline .bt-timeline-group')].map((g) => ({ version: g.dataset.version || '', versionLabels: [...g.querySelectorAll('.bt-timeline-head .bt-task-version')].map((n) => n.textContent), count: g.querySelector('.bt-timeline-count')?.textContent || '', tasks: [...g.querySelectorAll('.bt-timeline-task a.bt-task')].map((a) => a.textContent), rowVersionLabels: g.querySelectorAll('.bt-timeline-task .bt-task-version').length })), commits: [...box.querySelectorAll('.bt-commit')].map((l) => ({ version: l.querySelector('.bt-commit__version')?.textContent || '', versionTitle: l.querySelector('.bt-commit__version')?.title || '', sha: l.querySelector('.bt-commit__sha')?.textContent || '', shaTitle: l.querySelector('.bt-commit__sha')?.title || '', subject: l.querySelector('.bt-commit__subject')?.textContent || '' })), commitNote: box.querySelector('.bt-attrib__row--unknown .bt-attrib__none')?.textContent || '', hint: box.querySelector('.bt-commit-hint')?.textContent || '' } })(),
          attributionLabels: [...item.querySelectorAll('.bt-attrib:not(.bt-push) .bt-attrib__label')].map((l) => l.textContent),
        }
      })
      const more = sec.querySelector('.bt-more')
      return {
        exists: true,
        title: sec.querySelector('.bt-head .sec-title')?.textContent || '',
        aria: sec.getAttribute('aria-label') || '',
        counts: [...sec.querySelectorAll(':scope > .bt-counts .bt-count')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim()),
        meta: sec.querySelector('.bt-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        items,
        more: more ? { text: more.textContent, expanded: more.getAttribute('aria-expanded') } : null,
        groupCount: sec.querySelectorAll('.bt-group').length,
        lineCount: sec.querySelectorAll('.bt-line').length,
        markerCount: sec.querySelectorAll('.bt-marker').length,
        defaultBlockCount: sec.querySelectorAll('.bt-default').length,
        listCount: sec.querySelectorAll('.bt-list').length,
        panelText: panel.innerText.replace(/\\s+/g, ' ').trim(),
        timelineIndex: [...panel.children].indexOf(sec),
        childClasses: [...panel.children].map((c) => c.className),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })()`

    const openOverview = async () => {
      await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=branches`)
      await page.waitFor("document.querySelector('#viewPanel .bt-sec') && document.querySelector('.counts')", { label: 'overview branch list', timeout: 9000 })
      await sleep(120)
    }

    // 1. Flat list, newest first, five at a time.
    await openOverview()
    let view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.equal(view.title, '分支')
    assert.equal(view.aria, '分支')
    assert.equal(view.timelineIndex, view.childClasses.length - 1, 'branch area is the only section on its own tab (T-0398)')
    assert.equal(view.childClasses.length, 1, 'branch status is alone on its tab since T-0398')
    assert.deepEqual(view.counts, ['独立分支 6'], 'the only top chip counts the six independent branches')
    assert.match(view.meta, /main · origin\/main/)
    assert.match(view.meta, /共 8 个分支/, 'meta counts every non-default branch in the snapshot, including hidden ones')
    assert.equal(view.groupCount, 0, 'no collapsible groups are rendered')
    assert.equal(view.lineCount, 0, 'the timeline rail/list is gone')
    assert.equal(view.markerCount, 0, 'timeline markers are gone')
    assert.equal(view.defaultBlockCount, 0, 'the separate default-branch block is gone')
    assert.equal(view.listCount, 1, 'exactly one flat list per repository')
    assert.equal(view.items.length, 5, 'only the five newest branches are shown initially')
    assert.deepEqual(view.items.map((i) => i.name), ['main', 'feature/lonely-a', 'feature/lonely-b', 'feature/lonely-c', 'feature/lonely-d'], 'newest-first by commit time, default branch interleaved by time')
    assert.deepEqual(view.more, { text: '展开查看全部（余 2 条）', expanded: 'false' })
    assert.equal(view.panelText.includes('分组'), false, 'no 分组 wording anywhere in the branch area')
    assert.equal(view.panelText.includes('feature/merged-hidden'), false, 'merged-into-default branches stay hidden')
    assert.equal(view.panelText.includes('feature/local-wip'), false, 'local-only branches stay hidden')
    assert.equal(view.overflow, 0)

    // 2. Card content: default branch is blue with push status; independent
    //    branches are violet; the richest card carries attribution + unpushed.
    const byName = Object.fromEntries(view.items.map((i) => [i.name, i]))
    assert.equal(byName.main.state, 'default')
    assert.match(byName.main.cls, /bt-item--default/)
    assert.ok(byName.main.facts.some((f) => f === '推送状态 本地 main 领先 2 个提交，尚未推送'), 'default branch shows its push status')
    assert.equal(byName.main.hasAttribution, false, 'the default branch carries no attribution block')
    assert.equal(byName['feature/lonely-a'].state, 'lonely')
    assert.match(byName['feature/lonely-a'].cls, /bt-item--lonely/)
    assert.notEqual(byName['feature/lonely-a'].branchColor, byName.main.branchColor, 'default and independent branches use different colours')
    assert.ok(byName['feature/lonely-a'].facts.some((f) => /^最新提交 [0-9a-f]{7}$/.test(f)), 'independent branch shows its short commit')
    assert.ok(byName['feature/lonely-a'].facts.some((f) => f === '推送状态 本地领先 1 个提交，尚未推送'), 'ahead independent branch shows its push status')
    assert.deepEqual(byName['feature/lonely-a'].attributionLabels, ['分支内任务', '归属待核对', '未知提交记录'])
    assert.equal(byName['feature/lonely-a'].hasAttribution, true)
    assert.deepEqual(byName['feature/lonely-a'].pushBlock.taskLinks, ['T-0101'])
    assert.deepEqual(byName['feature/lonely-a'].pushBlock.commits, [{ version: '未归属版本', versionTitle: '提交时间无法唯一判定版本，保留未归属', sha: '8888888', shaTitle: sha('8'), subject: 'docs(release): 归档 v0.2.0 里程碑文档并记录发版' }], 'unassociated commit subjects display version codes in lowercase, verbatim otherwise; commits without a timestamp stay unassigned')
    assert.match(byName['feature/lonely-a'].pushBlock.hint, /按提交时间.*保留未归属/, 'unassociated commit records explain the commit-time version window and that message numbers are not attribution')
    assert.deepEqual(byName['feature/lonely-a'].pushBlock.timeline, [{ version: '', versionLabels: ['未归属版本'], count: '1 个任务', tasks: ['T-0101'], rowVersionLabels: 0 }], 'unpushed tasks render as a vertical timeline grouped by version; one group header node, no repeated version prefix per task row')
    assert.deepEqual(byName['feature/lonely-b'].attributionLabels, [], 'a lonely branch without attribution data shows no attribution rows')
    assert.match(byName['feature/lonely-b'].attributionWaiting, /尚未分析/, 'a lonely branch without attribution data shows the not-yet-analyzed notice instead')

    // 3. Expand shows the rest; collapse returns to five.
    await page.click('#viewPanel .bt-more')
    await page.waitFor("document.querySelectorAll('#viewPanel .bt-list .bt-item').length === 7", { label: 'expand shows all seven', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.equal(view.items.length, 7)
    assert.deepEqual(view.items.map((i) => i.name), ['main', 'feature/lonely-a', 'feature/lonely-b', 'feature/lonely-c', 'feature/lonely-d', 'feature/lonely-e', 'feature/lonely-f'])
    assert.deepEqual(view.more, { text: '收起分支列表', expanded: 'true' })
    assert.deepEqual(view.counts, ['独立分支 6'], 'the chip stays the total, not the visible count')
    await page.click('#viewPanel .bt-more')
    await page.waitFor("document.querySelectorAll('#viewPanel .bt-list .bt-item').length === 5", { label: 'collapse returns to five', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.equal(view.items.length, 5)
    assert.deepEqual(view.more, { text: '展开查看全部（余 2 条）', expanded: 'false' })

    // 4. Responsive: the flat list never overflows and cards stay full width.
    for (const width of [548, 390]) {
      await page.setViewport(width, 900)
      await openOverview()
      view = await page.evaluate(inspect)
      assert.equal(view.overflow, 0, `${width}px never overflows horizontally`)
      assert.equal(view.items.length, 5)
    }

    // 5. Default-branch-only repository: the list holds just the default card.
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 5000).toISOString(), error: null, fingerprint: 'flat-default-only', branches: branches.filter((b) => b.isDefault) })
    await page.setViewport(1000, 1000)
    await page.waitFor("document.querySelector('#viewPanel .bt-meta')?.textContent.includes('仅默认分支') && document.querySelectorAll('#viewPanel .bt-list .bt-item').length === 1", { label: 'default-only flat list', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.equal(view.items.length, 1)
    assert.equal(view.items[0].name, 'main')
    assert.equal(view.items[0].state, 'default')
    assert.equal(view.more, null, 'no expand button when five or fewer branches')
    assert.match(view.meta, /仅默认分支，无其他分支/)
    assert.equal(view.panelText.includes('暂无独立分支'), false, 'no leftover empty-group wording')
    assert.equal(view.overflow, 0)

    // 6. Coordination never repeats the branch list.
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true'", { label: 'coordination selected' })
    const coordination = await page.evaluate("(() => { const panel = document.querySelector('#viewPanel'); return { hasBranch: Boolean(panel.querySelector('.bt-sec')), text: panel.innerText } })()")
    assert.equal(coordination.hasBranch, false)
    assert.equal(coordination.text.includes('独立分支'), false)
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
