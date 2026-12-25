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

test('real browser: branch status shows every lonely terminal and recent normal branches on a single-direction left rail, with recent-five pagination, attribution and live updates', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-lonely-branches')
    execFileSync('git', ['-C', root, 'init', '--quiet', '--initial-branch=main'], { windowsHide: true })
    const cli = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    for (const [title, version] of [['任务流水线中的一项交付', 'v-one'], ['任务流水线中的另一项交付', 'v-two']]) {
      const id = cli(['create', '--title', title, '--priority', 'P1'], `create ${title}`).task.id
      cli(['start', id], `start ${id}`)
      cli(['done', id, '--version', version, '--evidence', `${title}已验收。`], `done ${id}`)
    }
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const now = Date.now()
    const iso = new Date(now - 45000).toISOString()
    const at = (offsetMs) => new Date(now - offsetMs).toISOString()
    const sha = (ch) => ch.repeat(Math.ceil(40 / ch.length)).slice(0, 40)
    const branch = (name, state, tip, tipAt, extra = {}) => ({ name, state, tip, tipAt, active: true, local: true, remoteTracked: false, remote: false, mergedInto: [], contains: [], lonely: false, ...extra })
    // Five lonely endpoints plus five hidden branches whose verdicts are
    // merged-into-main, merged-elsewhere, local-only or unknown. Only the
    // lonely endpoints may reach the DOM.
    const branches = [
      { name: 'main', isDefault: true, state: 'default', lonely: false, tip: sha('a'), tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: ['feature/local-wip', 'feature/merged', 'feature/shipped'] },
      branch('feature/t-0288-delete-route', 'unmerged', sha('6'), at(100000), {
        lonely: true, patchEquivalent: true, patchEquivalentIn: 'origin/main',
        attribution: {
          linkedTasks: [{ id: 'T-0101', title: '集成菜单交付', commit: sha('6') }, { id: 'T-0102', title: '同一交付提交上的第二项任务', commit: sha('6') }],
          pendingTasks: [{ id: 'T-0104', title: '记录版本在主分支的完成项', version: '3d5192b', commit: sha('a'), reason: 'already_in_main' }, { id: 'T-0105', title: '仅有人工版本的完成项', version: 'v-manual', commit: null, reason: 'no_commit_hash' }],
          unattributedCommits: [{ sha: sha('8'), subject: 'follow-up commit without a task record' }, { sha: sha('7'), subject: '旧提交：未记录对应任务' }],
          unattributedCommitCount: 2, uniqueCommitCount: 3, truncated: false,
        },
      }),
      branch('feature/t-0326-ssh-keys', 'unmerged', sha('3'), at(200000), {
        lonely: true, dirty: { tracked: 0, untracked: 0, total: 0 },
        attribution: { linkedTasks: [], pendingTasks: [], unattributedCommits: [{ sha: sha('9'), subject: 'clean branch commit with no recorded task' }], unattributedCommitCount: 1, uniqueCommitCount: 1, truncated: false },
      }),
      branch('feature/training-llm-mock-ui', 'unmerged', sha('0'), at(300000), { lonely: true }),
      branch('feature/integration', 'unmerged', sha('1'), at(400000), {
        lonely: true, contains: ['feature/closed-child'], dirty: { tracked: 2, untracked: 1, total: 3 },
        attribution: { linkedTasks: [{ id: 'T-0107', title: '集成分支交付项', commit: sha('1') }], pendingTasks: [], unattributedCommits: [], unattributedCommitCount: 0, uniqueCommitCount: 2, truncated: false },
      }),
      branch('feature/long-lived-experiment', 'unmerged', sha('4'), at(500000), { lonely: true }),
      branch('feature/closed-child', 'merged_elsewhere', sha('e'), at(150000), { mergedInto: [{ name: 'feature/integration', kind: 'branch' }] }),
      branch('feature/local-wip', 'local_only', sha('c'), at(600000), { mergedInto: [{ name: 'main', kind: 'default' }] }),
      branch('feature/merged', 'merged', sha('b'), at(700000), { mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }] }),
      branch('feature/shipped', 'merged', sha('2'), at(800000), { local: false, remoteTracked: true, remote: true, mergedInto: [{ name: 'origin/main', kind: 'remote' }] }),
      branch('feature/normal-recent-a', 'merged', sha('a1'), at(5000), { mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }] }),
      branch('feature/normal-recent-b', 'merged', sha('b2'), at(10000), { mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }] }),
      branch('feature/normal-recent-c', 'merged', sha('c3'), at(20000), { mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }] }),
      branch('feature/normal-recent-d', 'merged', sha('d4'), at(30000), { mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }] }),
      branch('feature/normal-recent-e', 'merged', sha('e5'), at(40000), { mergedInto: [{ name: 'main', kind: 'default' }, { name: 'origin/main', kind: 'remote' }] }),
      branch('feature/unverified', 'unknown', sha('9'), at(900000), { active: false }),
    ]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'repo-fp', branches })
    const hidden = ['feature/closed-child', 'feature/local-wip', 'feature/unverified']
    const normalRecent = ['feature/normal-recent-a', 'feature/normal-recent-b', 'feature/normal-recent-c', 'feature/normal-recent-d', 'feature/normal-recent-e']
    const normalAll = [...normalRecent, 'feature/merged', 'feature/shipped']
    const lonelyVisible = ['feature/t-0288-delete-route', 'feature/t-0326-ssh-keys', 'feature/training-llm-mock-ui', 'feature/integration', 'feature/long-lived-experiment']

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
        title: group.querySelector(':scope > summary .bt-group__title')?.textContent || '',
        sub: group.querySelector(':scope > summary .bt-group__sub')?.textContent || '',
        titleColor: getComputedStyle(group.querySelector(':scope > summary .bt-group__title')).color,
        dotColor: getComputedStyle(group.querySelector(':scope > summary .bt-group__dot')).backgroundColor,
        all: [...group.querySelectorAll('.bt-item')].map((item) => item.dataset.btBranch),
        visible: [...group.querySelectorAll('.bt-item')].filter(visible).map((item) => item.dataset.btBranch),
      }))
      const items = [...sec.querySelectorAll('.bt-group--lonely .bt-item')].map((item) => {
        const marker = item.querySelector('.bt-marker')
        const card = item.querySelector('.bt-card')
        const branchEl = item.querySelector('.bt-branch')
        return {
          name: item.dataset.btBranch,
          state: item.dataset.btState,
          lonely: item.dataset.btLonely,
          cls: item.className,
          text: item.innerText.replace(/\\s+/g, ' ').trim(),
          hasBadge: Boolean(item.querySelector('.bt-badge')),
          markerColor: getComputedStyle(marker).backgroundColor,
          cardColor: getComputedStyle(card).backgroundColor,
          branchColor: getComputedStyle(branchEl).color,
          scope: item.querySelector('.bt-scope')?.textContent || '',
          timeTitle: item.querySelector('.bt-when')?.getAttribute('title') || '',
          hasLink: Boolean(item.querySelector('a')),
          facts: [...item.querySelectorAll('.bt-fact')].map((fact) => (fact.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (fact.querySelector('.bt-fact__value')?.textContent || '')).map((text) => text.trim()),
          attribution: {
            labels: [...item.querySelectorAll('.bt-attrib__label')].map((label) => label.textContent),
            links: [...item.querySelectorAll('.bt-attrib__row--tasks a.bt-task')].map((link) => ({ text: link.textContent, href: link.getAttribute('href') || '', target: link.target, title: link.title, cls: link.className })),
            pendingLinks: [...item.querySelectorAll('.bt-attrib__row--pending a.bt-task')].map((link) => ({ text: link.textContent, href: link.getAttribute('href') || '', target: link.target, title: link.title, cls: link.className })),
            pending: [...item.querySelectorAll('.bt-pending')].map((entry) => ({ id: entry.querySelector('a')?.textContent || '', why: entry.querySelector('.bt-pending__why')?.textContent || '' })),
            commits: [...item.querySelectorAll('.bt-commit')].map((line) => ({ sha: line.querySelector('.bt-commit__sha')?.textContent || '', shaTitle: line.querySelector('.bt-commit__sha')?.title || '', subject: line.querySelector('.bt-commit__subject')?.textContent || '', title: line.title })),
            notes: [...item.querySelectorAll('.bt-attrib__none')].map((note) => note.textContent),
            waiting: item.querySelector('.bt-attrib__waiting')?.textContent || '',
            text: item.querySelector('.bt-attrib')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          },
          factLayouts: Object.fromEntries([...item.querySelectorAll('.bt-fact')].map((fact) => {
            const label = fact.querySelector('.bt-fact__label')
            const value = fact.querySelector('.bt-fact__value')
            const lr = label.getBoundingClientRect()
            const vr = value.getBoundingClientRect()
            return [label.textContent, {
              display: getComputedStyle(fact).display,
              columns: getComputedStyle(fact).gridTemplateColumns.split(' ').length,
              valueBesideLabel: vr.left >= lr.right,
              sameFirstLine: Math.abs(vr.top - lr.top) < 4,
              overflowsCard: vr.right > card.getBoundingClientRect().right + 1,
            }]
          })),
        }
      })
      const normalItems = [...sec.querySelectorAll('.bt-group--normal .bt-item')].map((item) => {
        const marker = item.querySelector('.bt-marker')
        return {
          name: item.dataset.btBranch,
          state: item.dataset.btState,
          lonely: item.dataset.btLonely,
          cls: item.className,
          text: item.innerText.replace(/\\s+/g, ' ').trim(),
          hasBadge: Boolean(item.querySelector('.bt-badge')),
          markerColor: getComputedStyle(marker).backgroundColor,
          branchColor: getComputedStyle(item.querySelector('.bt-branch')).color,
          hasLink: Boolean(item.querySelector('a')),
          hasAttribution: Boolean(item.querySelector('.bt-attrib')),
          facts: [...item.querySelectorAll('.bt-fact')].map((fact) => (fact.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (fact.querySelector('.bt-fact__value')?.textContent || '')).map((text) => text.trim()),
          pushBlock: (() => { const box = item.querySelector('.bt-push'); if (!box) return null; return { taskLinks: [...box.querySelectorAll('.bt-attrib__row--tasks a.bt-task')].map((a) => ({ text: a.textContent, href: a.getAttribute('href') || '' })), taskNote: box.querySelector('.bt-attrib__row--tasks .bt-attrib__none')?.textContent || '', commits: [...box.querySelectorAll('.bt-commit')].map((line) => ({ sha: line.querySelector('.bt-commit__sha')?.textContent || '', shaTitle: line.querySelector('.bt-commit__sha')?.title || '', subject: line.querySelector('.bt-commit__subject')?.textContent || '' })), commitNote: box.querySelector('.bt-attrib__row--unknown .bt-attrib__none')?.textContent || '' } })(),
        }
      })
      const more = sec.querySelector('.bt-group--normal .bt-more')
      const defaultBox = sec.querySelector('.bt-default')
      const defaultItem = defaultBox?.querySelector('.bt-item')
      const defaultBranch = defaultBox ? {
        name: defaultBox.dataset.btDefault || '',
        state: defaultItem?.dataset.btState || '',
        lonely: defaultItem?.dataset.btLonely || '',
        title: defaultBox.querySelector('.bt-default__head .bt-group__title')?.textContent || '',
        sub: defaultBox.querySelector('.bt-default__head .bt-group__sub')?.textContent || '',
        text: defaultBox.innerText.replace(/\\s+/g, ' ').trim(),
        facts: [...defaultBox.querySelectorAll('.bt-fact')].map((fact) => (fact.querySelector('.bt-fact__label')?.textContent || '') + ' ' + (fact.querySelector('.bt-fact__value')?.textContent || '')).map((text) => text.trim()),
        hasAttribution: Boolean(defaultBox.querySelector('.bt-attrib')),
        pushBlock: (() => { const box = defaultBox.querySelector('.bt-push'); if (!box) return null; return { taskLinks: [...box.querySelectorAll('.bt-attrib__row--tasks a.bt-task')].map((a) => ({ text: a.textContent, href: a.getAttribute('href') || '' })), taskNote: box.querySelector('.bt-attrib__row--tasks .bt-attrib__none')?.textContent || '', commits: [...box.querySelectorAll('.bt-commit')].map((line) => ({ sha: line.querySelector('.bt-commit__sha')?.textContent || '', shaTitle: line.querySelector('.bt-commit__sha')?.title || '', subject: line.querySelector('.bt-commit__subject')?.textContent || '' })), commitNote: box.querySelector('.bt-attrib__row--unknown .bt-attrib__none')?.textContent || '' } })(),
      } : null
      return {
        exists: true,
        view: sec.dataset.btView,
        aria: sec.getAttribute('aria-label') || '',
        title: sec.querySelector('.bt-head .sec-title')?.textContent || '',
        hint: sec.querySelector('.bt-head .sec-hint')?.textContent || '',
        counts: [...sec.querySelectorAll(':scope > .bt-counts .bt-count')].map((chip) => chip.innerText.replace(/\\s+/g, ' ').trim()),
        meta: sec.querySelector('.bt-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
        groups,
        items,
        normalItems,
        defaultBranch,
        normalMore: more ? { text: more.textContent, expanded: more.getAttribute('aria-expanded'), controls: more.getAttribute('aria-controls'), controlsExists: Boolean(document.getElementById(more.getAttribute('aria-controls'))) } : null,
        empty: sec.querySelector('.bt-empty')?.textContent || '',
        timelineText: [...sec.querySelectorAll('.bt-item')].filter(visible).map((item) => item.innerText.replace(/\\s+/g, ' ').trim()).join(' '),
        panelText: panel.innerText.replace(/\\s+/g, ' ').trim(),
        childClasses: [...panel.children].map((child) => child.className),
        timelineIndex: [...panel.children].indexOf(sec),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })()`
    const pendingGeometry = (group) => page.evaluate(`(() => {
      const line = document.querySelector('#viewPanel .bt-group--${group || 'lonely'} .bt-line')
      const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
      const lr = rect(line)
      const rail = getComputedStyle(line, '::before')
      const items = [...line.querySelectorAll(':scope > .bt-item')].map((item) => {
        const cardEl = item.querySelector('.bt-card')
        const marker = rect(item.querySelector('.bt-marker'))
        const card = rect(cardEl)
        const offenders = [...cardEl.querySelectorAll('*')].map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.width > 0 && r.right > card.right + 0.5).map(({ el, r }) => el.tagName + '.' + el.className + '@' + Math.round(r.left) + '-' + Math.round(r.right))
        return { name: item.dataset.btBranch, card: { ...card, overflow: cardEl.scrollWidth - cardEl.clientWidth, offenders }, marker: { x: marker.left + marker.width / 2, y: marker.top + marker.height / 2 } }
      })
      const styles = getComputedStyle(line)
      return { display: styles.display, direction: styles.flexDirection, railX: lr.left + parseFloat(rail.left) + parseFloat(rail.width) / 2, line: lr, items, totalCardHeight: items.reduce((sum, item) => sum + item.card.height, 0), overflow: document.documentElement.scrollWidth - window.innerWidth }
    })()`)
    const openOverview = async () => {
      await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
      await page.waitFor("document.querySelector('#viewPanel .bt-sec[data-bt-view=\"overview\"]') && document.querySelector('.counts')", { label: 'overview branch panel', timeout: 9000 })
      await sleep(120)
    }

    // 1. Lonely endpoints are always rendered in full; normal branches show the
    //    five most recent members of the verified merged-into-default state.
    await page.setViewport(1000, 1000)
    await openOverview()
    let view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.equal(view.view, 'overview')
    assert.equal(view.aria, '分支')
    assert.equal(view.title, '分支')
    assert.equal(view.hint, '', 'the section hint was removed; the title is just 分支')
    assert.equal(view.timelineIndex, view.childClasses.length - 1, 'branch status stays last in overview')
    assert.match(view.childClasses[view.timelineIndex - 1], /sec-recent/, 'branch status stays directly below recent completions')
    assert.deepEqual(view.counts, ['孤立分支 5', '正常分支 7'], 'top chips count all orphan branches and all normal branches, not just the five visible normal cards')
    assert.match(view.meta, /main · origin\/main/)
    assert.match(view.meta, /共 15 个分支/, 'meta still reports the repository total for context')
    assert.match(view.meta, /检测于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    assert.ok(view.defaultBranch, 'the default branch is rendered as its own card at the top of the section')
    assert.equal(view.defaultBranch.name, 'main')
    assert.equal(view.defaultBranch.state, 'default')
    assert.equal(view.defaultBranch.lonely, 'false')
    assert.equal(view.defaultBranch.title, '默认分支')
    assert.equal(view.defaultBranch.sub, '合并去向的目标主干')
    assert.equal(view.defaultBranch.hasAttribution, false, 'the default branch card carries no task-attribution block')
    assert.ok(view.defaultBranch.facts.some((fact) => /^最新提交 [0-9a-f]{7}$/.test(fact)), 'the default branch card shows its latest short commit hash')
    assert.deepEqual(view.groups.map((group) => group.key), ['lonely', 'normal'], 'lonely cards come first, followed by one normal group')
    assert.deepEqual(view.groups.map((group) => group.open), [true, true], 'both groups are visible by default')
    assert.match(view.groups[1].cls, /bt-group--normal/)
    assert.match(view.groups[1].summary, /正常分支/)
    assert.match(view.groups[1].summary, /7/)
    assert.deepEqual(view.groups[1].all, normalRecent, 'only the five most recent normal branches are initially in the normal timeline')
    assert.deepEqual(view.groups[0].all, lonelyVisible)
    assert.deepEqual(view.groups[0].visible, lonelyVisible, 'lonely branches are expanded by default')
    assert.match(view.groups[0].cls, /bt-group--lonely/)
    assert.match(view.groups[0].summary, /孤立分支/)
    assert.equal(view.groups[0].summary.includes('未合并与待跟进'), false)
    assert.equal(view.groups[0].title, '孤立分支')
    assert.equal(view.groups[0].sub, '未进入主分支，且无后续合并', 'lonely semantics are explained once in the group header')
    assert.equal(view.groups[1].title, '正常分支')
    assert.equal(view.groups[1].sub, '已合并进主分支', 'normal semantics are explained once in the group header')
    assert.equal(view.items.length, 5)
    assert.deepEqual(view.items.map((item) => item.name), lonelyVisible)
    assert.equal(view.normalItems.length, 5)
    assert.deepEqual(view.normalItems.map((item) => item.name), normalRecent)
    assert.deepEqual(view.normalMore, { text: '更多正常分支（余 2 条）', expanded: 'false', controls: view.normalMore.controls, controlsExists: true }, 'normal pagination offers the two older branches and points at the timeline it controls')
    for (const item of view.items) {
      assert.equal(item.state, 'lonely')
      assert.equal(item.lonely, 'true')
      assert.equal(item.hasBadge, false, 'lonely state is not repeated as a badge on each card')
      assert.match(item.cls, /bt-item--lonely/)
      assert.equal(item.branchColor, view.groups[0].titleColor, 'branch name uses the lonely group colour')
      assert.equal(item.markerColor, view.groups[0].titleColor)
      assert.equal(item.text.includes('孤立分支'), false, 'the group heading carries the state; the card itself does not repeat it')
      assert.equal(item.facts.some((fact) => fact.startsWith('合并去向 ')), false, 'generic merge destination is redundant with the lonely group meaning and is not repeated per card')
      assert.equal(item.hasLink, ['feature/t-0288-delete-route', 'feature/integration'].includes(item.name), 'only cards with confirmed or pending task links contain anchors')
      assert.match(item.timeTitle, /^最新提交于 \d{4}-\d{2}-\d{2}/)
      assert.equal(item.facts.some((fact) => fact.startsWith('最新提交 ')), true)
    }
    for (const item of view.normalItems) {
      assert.equal(item.state, 'merged')
      assert.equal(item.lonely, 'false')
      assert.equal(item.hasBadge, false, 'merged state is not repeated as a badge on every normal card')
      assert.equal(item.cls, 'bt-item bt-item--merged')
      assert.equal(item.branchColor, view.groups[1].titleColor, 'normal branch names use the green normal-group colour')
      assert.equal(item.markerColor, view.groups[1].titleColor)
      assert.equal(item.text.includes('已合并进主分支'), false, 'the normal group subtitle states the merged status once; cards do not repeat it')
      assert.equal(item.text.includes('正常分支'), false)
      assert.equal(item.text.includes('合并去向'), false, 'destination redundant with repository meta and group meaning is removed from normal cards')
      assert.equal(item.hasLink, false, 'normal branches do not show task-attribution links')
      assert.equal(item.hasAttribution, false, 'task attribution remains a lonely-branch-only section')
      assert.ok(item.facts.some((fact) => /^最新提交 [0-9a-f]{7}$/.test(fact)), 'each normal branch exposes its short commit hash')
      assert.equal(item.facts.length, 1, 'a normal card only keeps the branch-specific latest commit fact')
    }
    const recentNormal = Object.fromEntries(view.normalItems.map((item) => [item.name, item]))
    assert.deepEqual(recentNormal['feature/normal-recent-a'].facts, ['最新提交 a1a1a1a'], 'a normal card carries only its branch-specific commit trace')
    assert.match(view.normalItems[0].text, /^feature\/normal-recent-a/)
    assert.equal((view.panelText.match(/已合并进主分支/g) || []).length, 1, 'the merged-into-main status appears once at group level despite seven normal branches')
    assert.equal(view.normalItems.some((item) => ['feature/merged', 'feature/shipped', 'feature/closed-child', 'feature/local-wip', 'feature/unverified'].includes(item.name)), false, 'older normal branches wait behind More; merged-elsewhere, local-only and unknown branches are never counted as normal')
    const byName = Object.fromEntries(view.items.map((item) => [item.name, item]))
    assert.ok(byName['feature/t-0288-delete-route'].facts.includes('最新提交 6666666'))
    assert.ok(byName['feature/t-0288-delete-route'].facts.includes('内容状态 内容已在 origin/main（补丁等价）'), 'a cherry-picked/squash-equivalent tip is disclosed on the lonely branch card')
    assert.ok(byName['feature/integration'].facts.includes('工作区 3 处未提交改动（已跟踪 2，未跟踪 1）'), 'uncommitted tracked and untracked work is disclosed')
    assert.deepEqual(byName['feature/t-0288-delete-route'].facts, ['最新提交 6666666', '内容状态 内容已在 origin/main（补丁等价）'], 'lonely card keeps latest commit plus branch-specific supplemental content, with no repeated status or generic destination')
    for (const name of ['feature/t-0288-delete-route', 'feature/integration']) {
      const item = byName[name]
      for (const label of ['内容状态', '工作区'].filter((key) => item.factLayouts[key])) {
        const layout = item.factLayouts[label]
        assert.equal(layout.display, 'grid', `${name} ${label} is a dedicated label/value row`)
        assert.equal(layout.columns, 2, `${name} ${label} keeps the label column and the wrapping value column separate`)
        assert.equal(layout.valueBesideLabel, true, `${name} ${label} value starts to the right of its label instead of orphaning it`)
        assert.equal(layout.sameFirstLine, true, `${name} ${label} label shares the value's first line`)
        assert.equal(layout.overflowsCard, false, `${name} ${label} stays inside the card`)
      }
    }
    assert.equal(byName['feature/t-0326-ssh-keys'].facts.some((fact) => fact.startsWith('工作区 ')), false, 'a clean worktree does not add warning noise')
    assert.equal(byName['feature/training-llm-mock-ui'].facts.some((fact) => fact.startsWith('内容状态 ')), false)
    assert.ok(byName['feature/integration'].facts.includes('已并入的分支 feature/closed-child'), 'a lonely terminal still lists older branches already merged into it')
    assert.equal(byName['feature/integration'].facts.some((fact) => fact === '已并入的分支 feature/training-llm-mock-ui'), false)
    const delivered = byName['feature/t-0288-delete-route'].attribution
    assert.deepEqual(delivered.labels, ['分支内任务', '归属待核对', '未知提交记录'], 'each lonely card separates confirmed tasks, pending ownership and unknown commit records')
    assert.deepEqual(delivered.links.map((link) => link.text), ['T-0101', 'T-0102'], 'every task explicitly delivering the carried commit is listed, including several tasks on one commit')
    assert.ok(delivered.links.every((link) => link.href.startsWith('/detail?') && link.href.endsWith('#T-0101') === (link.text === 'T-0101') && link.target === '_blank'), 'task chips open that task detail rather than acting as inert labels')
    assert.match(delivered.links[0].title, /^打开任务 T-0101 详情：集成菜单交付$/)
    assert.deepEqual(delivered.pending.map((entry) => [entry.id, entry.why]), [
      ['T-0104', '版本 3d5192b 在主分支，不在本分支'],
      ['T-0105', '完成版本“v-manual”不是可解析的提交 hash'],
    ], 'branch-recorded completions whose recorded hash does not confirm branch delivery are shown with the concrete reason')
    assert.deepEqual(delivered.pendingLinks.map((link) => [link.text, link.href.startsWith('/detail?') && link.href.endsWith('#' + link.text), link.cls]), [
      ['T-0104', true, 'bt-task bt-task--pending'],
      ['T-0105', true, 'bt-task bt-task--pending'],
    ], 'pending tasks link to their detail and use a distinct amber chip style')
    assert.deepEqual(delivered.commits, [
      { sha: '8888888', shaTitle: sha('8'), subject: 'follow-up commit without a task record', title: `${sha('8')} · follow-up commit without a task record` },
      { sha: '7777777', shaTitle: sha('7'), subject: '旧提交：未记录对应任务', title: `${sha('7')} · 旧提交：未记录对应任务` },
    ], 'unknown commits list short hashes and subjects with full values on hover')
    assert.equal(delivered.text.includes('集成菜单交付'), false, 'only task IDs are shown on the branch card; task titles stay in link titles')
    const clean = byName['feature/t-0326-ssh-keys'].attribution
    assert.deepEqual(clean.labels, ['分支内任务', '未知提交记录'], 'no pending row is rendered when nothing needs ownership verification')
    assert.deepEqual(clean.links, [])
    assert.deepEqual(clean.notes, ['暂无已确认任务'], 'an empty confirmed list says so explicitly rather than looking analyzed-but-blank')
    assert.deepEqual(clean.commits.map((line) => [line.sha, line.subject]), [['9999999', 'clean branch commit with no recorded task']])
    const integrated = byName['feature/integration'].attribution
    assert.deepEqual(integrated.links.map((link) => link.text), ['T-0107'])
    assert.deepEqual(integrated.commits, [])
    assert.deepEqual(integrated.notes, ['无（2 个分支独有提交均已关联任务）'], 'zero unknown commits is stated explicitly')
    assert.equal(byName['feature/long-lived-experiment'].attribution.waiting, '任务归属尚未分析，等待下次 Git 同步', 'snapshots written before attribution existed do not claim there are no tasks')
    assert.equal(view.timelineText.includes('任务流水线'), false, 'completed tasks are not branch subjects')
    for (const name of hidden) {
      assert.equal(view.items.some((item) => item.name === name), false, `${name} is hidden from branch status`)
      if (name !== 'feature/closed-child') assert.equal(view.panelText.includes(name), false, `${name} never appears in the overview panel`)
    }
    assert.equal(view.panelText.split('feature/closed-child').length - 1, 1, 'the hidden child is mentioned only as an already-merged-in fact of the lonely integration branch, never as its own card')
    for (const mixedLabel of ['未合并与待跟进', '已合并进其他分支', '仅本地已合并', '待核验']) {
      assert.equal(view.panelText.includes(mixedLabel), false, `non-normal state label ${mixedLabel} is not shown as a normal branch`)
    }
    assert.equal(view.overflow, 0)

    // 1b. One-direction timeline geometry: every branch runs top-to-bottom on
    // the same left rail and receives a full-width card, even for five branches.
    let geometry = await pendingGeometry()
    assert.equal(geometry.display, 'flex')
    assert.equal(geometry.direction, 'column', 'all branches flow in one vertical direction')
    assert.equal(geometry.items.length, 5)
    assert.deepEqual(geometry.items.map((item) => item.name), lonelyVisible)
    const [first, second, third, fourth, fifth] = geometry.items
    for (const card of [first, second, third, fourth, fifth]) {
      assert.ok(Math.abs(card.card.left - first.card.left) <= 1, 'every card starts at the same left edge')
      assert.ok(Math.abs(card.card.right - first.card.right) <= 1, 'every card spans the same full width')
      assert.ok(card.card.width > geometry.line.width * 0.8, `cards use nearly all available width (${card.card.width} of ${geometry.line.width})`)
      assert.ok(card.card.right <= geometry.line.right + 1, 'no card extends beyond the timeline')
      assert.equal(card.card.overflow, 0, 'card content is never horizontally clipped')
      assert.ok(Math.abs(card.marker.x - geometry.railX) <= 1, 'every node sits on the same left rail')
      assert.ok(card.marker.x < card.card.left, 'the rail stays left of every card')
      assert.ok(card.marker.y >= card.card.top && card.marker.y <= card.card.top + 26, 'each node aligns with the top of its own card')
    }
    for (let index = 1; index < geometry.items.length; index += 1) {
      const previous = geometry.items[index - 1]
      const current = geometry.items[index]
      assert.ok(current.card.top >= previous.card.bottom + 5, 'each branch starts below the previous card; none shares a row or is offset to the right')
      assert.ok(current.marker.y > previous.marker.y + 20, 'nodes descend in one direction only')
    }
    assert.ok(geometry.line.height >= geometry.totalCardHeight, `cards are stacked at full density, never squeezed side by side (${geometry.line.height} vs ${geometry.totalCardHeight})`)
    assert.equal(geometry.overflow, 0)
    const normalGeometry = await pendingGeometry('normal')
    assert.equal(normalGeometry.display, 'flex')
    assert.equal(normalGeometry.direction, 'column', 'normal branches use the same single-direction timeline')
    assert.deepEqual(normalGeometry.items.map((item) => item.name), normalRecent)
    for (const item of normalGeometry.items) {
      assert.ok(Math.abs(item.card.left - normalGeometry.items[0].card.left) <= 1 && Math.abs(item.card.right - normalGeometry.items[0].card.right) <= 1, 'normal cards share the same full-width column')
      assert.ok(item.card.width > normalGeometry.line.width * 0.8 && item.card.right <= normalGeometry.line.right + 1)
      assert.equal(item.card.overflow, 0)
      assert.ok(Math.abs(item.marker.x - normalGeometry.railX) <= 1 && item.marker.x < item.card.left, 'normal nodes also sit on the left rail')
      assert.ok(item.marker.y >= item.card.top && item.marker.y <= item.card.top + 26)
    }
    for (let index = 1; index < normalGeometry.items.length; index += 1) {
      assert.ok(normalGeometry.items[index].card.top >= normalGeometry.items[index - 1].card.bottom + 5, 'normal branches stack top-to-bottom, never side by side')
    }
    assert.ok(normalGeometry.line.height >= normalGeometry.totalCardHeight)
    assert.equal(normalGeometry.overflow, 0)

    // 1c. Normal branches show five most recent by default; More expands all
    // remaining branches in the same timeline and the button can collapse back.
    await page.click('#viewPanel .bt-group--normal .bt-more')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--normal .bt-more')?.getAttribute('aria-expanded') === 'true' && document.querySelectorAll('#viewPanel .bt-group--normal .bt-item').length === 7", { label: 'normal branches expand to all seven' })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.normalItems.map((item) => item.name), normalAll, 'More reveals every remaining normal branch in most-recent-first order')
    assert.equal(view.normalMore.text, '收起正常分支')
    assert.equal(view.normalMore.expanded, 'true')
    assert.equal(view.normalMore.controlsExists, true)
    assert.deepEqual(view.counts, ['孤立分支 5', '正常分支 7'], 'top counts stay totals while cards expand')
    assert.equal(view.groups[1].open, true)
    assert.equal(view.normalItems.some((item) => item.hasAttribution || item.hasLink), false)
    geometry = await pendingGeometry('normal')
    assert.equal(geometry.items.length, 7)
    assert.equal(geometry.direction, 'column')
    assert.ok(geometry.items.every((item) => item.card.overflow === 0 && item.card.right <= geometry.line.right + 1), 'the expanded normal list remains one full-width column with no clipped content')
    for (let index = 1; index < geometry.items.length; index += 1) assert.ok(geometry.items[index].card.top >= geometry.items[index - 1].card.bottom + 5)

    // 2. Collapsing survives a live refresh; a lonely branch that gains a
    //    downstream merge leaves the panel and a newly lonely branch enters.
    await page.click('#viewPanel .bt-group--lonely > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--lonely')?.open === false", { label: 'lonely group folds' })
    await page.evaluate("window.__oldBtSec = document.querySelector('#viewPanel .bt-sec')")
    const updated = JSON.parse(JSON.stringify(branches))
    const training = updated.find((item) => item.name === 'feature/training-llm-mock-ui')
    training.state = 'merged_elsewhere'
    training.lonely = false
    training.mergedInto = [{ name: 'feature/t-0288-delete-route', kind: 'branch' }]
    updated.find((item) => item.name === 'feature/t-0288-delete-route').contains = ['feature/training-llm-mock-ui']
    updated.push(branch('feature/fresh-lonely', 'unmerged', sha('7'), at(50000), { lonely: true }))
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 2000).toISOString(), error: null, fingerprint: 'repo-fp-2', branches: updated })
    await page.waitFor("window.__oldBtSec && window.__oldBtSec !== document.querySelector('#viewPanel .bt-sec') && [...document.querySelectorAll('#viewPanel .bt-item')].some((item) => item.dataset.btBranch === 'feature/fresh-lonely') && ![...document.querySelectorAll('#viewPanel .bt-item')].some((item) => item.dataset.btBranch === 'feature/training-llm-mock-ui')", { label: 'poll rerender includes changed lonely snapshot', timeout: 20000 })
    view = await page.evaluate(inspect)
    const afterPoll = ['feature/fresh-lonely', 'feature/t-0288-delete-route', 'feature/t-0326-ssh-keys', 'feature/integration', 'feature/long-lived-experiment']
    assert.deepEqual(view.items.map((item) => item.name), afterPoll, 'newly lonely branch enters; a branch merged into another branch leaves')
    assert.equal(view.groups[0].open, false, 'user-collapsed lonely group stays folded across polling redraw')
    assert.equal(view.groups[0].visible.length, 0)
    assert.deepEqual(view.counts, ['孤立分支 5', '正常分支 7'], 'counts recompute from the refreshed snapshot; normal totals remain unchanged')
    assert.equal(view.groups[1].key, 'normal')
    assert.equal(view.groups[1].open, true, 'normal group stays open across polling redraw')
    assert.deepEqual(view.normalItems.map((item) => item.name), normalAll, 'expanded normal list stays expanded across polling redraw')
    assert.equal(view.normalMore.text, '收起正常分支')
    assert.equal(view.normalMore.expanded, 'true')
    assert.equal(view.items.find((item) => item.name === 'feature/t-0288-delete-route').facts.includes('已并入的分支 feature/training-llm-mock-ui'), true)
    await page.click('#viewPanel .bt-group--lonely > summary')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--lonely')?.open === true", { label: 'lonely group reopens' })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.groups[0].visible, afterPoll)
    await page.click('#viewPanel .bt-group--normal .bt-more')
    await page.waitFor("document.querySelector('#viewPanel .bt-group--normal .bt-more')?.getAttribute('aria-expanded') === 'false' && document.querySelectorAll('#viewPanel .bt-group--normal .bt-item').length === 5", { label: 'normal branches collapse back to recent five' })
    view = await page.evaluate(inspect)
    assert.deepEqual(view.normalItems.map((item) => item.name), normalRecent, '收起 returns to the five most recent normal branches')
    assert.equal(view.normalMore.text, '更多正常分支（余 2 条）')
    assert.equal(view.groups[1].open, true)

    // 3. Only two perspectives exist; coordination never repeats branch status.
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.view-tab')].map((node) => node.textContent)"), ['总览', '协作'])
    await page.click('#viewTab-coordination')
    await page.waitFor("document.querySelector('#viewTab-coordination')?.getAttribute('aria-selected') === 'true' && document.querySelector('#viewPanel')?.getAttribute('aria-labelledby') === 'viewTab-coordination'", { label: 'switch to coordination' })
    await sleep(100)
    const cooperation = await page.evaluate(`(() => { const panel = document.querySelector('#viewPanel'); return { hasBranch: Boolean(panel.querySelector('.bt-sec')), text: panel.innerText, sections: [...panel.querySelectorAll('.sec-title')].map((node) => node.textContent) } })()`)
    assert.equal(cooperation.hasBranch, false)
    assert.equal(cooperation.text.includes('孤立分支'), false)
    assert.equal(cooperation.text.includes('正常分支'), false)
    assert.equal(cooperation.text.includes('feature/t-0288-delete-route'), false)
    assert.equal(cooperation.text.includes('feature/normal-recent-a'), false)
    assert.deepEqual(cooperation.sections, ['活跃持有者', '近期完成 · 待核验'])
    for (const legacy of ['outcome', 'delivery', 'execution']) {
      await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=${legacy}`)
      await page.waitFor("document.querySelector('#viewTab-overview')?.getAttribute('aria-selected') === 'true' && document.querySelector('#viewPanel .bt-sec')", { label: `${legacy} falls back to overview`, timeout: 9000 })
      assert.equal(await page.evaluate("document.querySelector('.view-tab[aria-selected=\"true\"]')?.textContent"), '总览')
    }

    // 4. 548px and 390px keep the exact same one-direction layout: never two
    // columns, never right-hand offsets, and never clipped card content.
    await page.setViewport(548, 900)
    await openOverview()
    geometry = await pendingGeometry()
    assert.equal(geometry.display, 'flex', '548px uses the same vertical stack, not a second column')
    assert.equal(geometry.direction, 'column')
    assert.ok(geometry.items.every((item) => Math.abs(item.card.left - geometry.items[0].card.left) <= 1), '548px keeps every card on the left')
    assert.ok(geometry.items.every((item) => item.card.width > geometry.line.width * 0.8), '548px gives every card the full available width')
    assert.ok(geometry.items.every((item, index) => index === 0 || item.card.top >= geometry.items[index - 1].card.bottom + 5), '548px never places two cards side by side')
    assert.ok(geometry.items.every((item) => Math.abs(item.marker.x - geometry.railX) <= 1), '548px keeps every node on the same left rail')
    assert.ok(geometry.items.every((item) => item.card.overflow === 0), 'long task IDs, reasons and commit subjects are never clipped at 548px')
    assert.ok(geometry.line.height >= geometry.totalCardHeight)
    assert.equal(geometry.overflow, 0)
    let normalNarrow = await pendingGeometry('normal')
    assert.equal(normalNarrow.display, 'flex')
    assert.equal(normalNarrow.direction, 'column')
    assert.deepEqual(normalNarrow.items.map((item) => item.name), normalRecent)
    assert.ok(normalNarrow.items.every((item) => Math.abs(item.card.left - normalNarrow.items[0].card.left) <= 1 && item.card.width > normalNarrow.line.width * 0.8))
    assert.ok(normalNarrow.items.every((item) => Math.abs(item.marker.x - normalNarrow.railX) <= 1 && item.card.overflow === 0))
    assert.ok(normalNarrow.items.every((item, index) => index === 0 || item.card.top >= normalNarrow.items[index - 1].card.bottom + 5))
    assert.equal(normalNarrow.overflow, 0)
    await page.setViewport(390, 900)
    await openOverview()
    view = await page.evaluate(inspect)
    geometry = await pendingGeometry()
    assert.equal(geometry.display, 'flex', '390px keeps the same single-direction structure')
    assert.equal(geometry.direction, 'column')
    assert.equal(geometry.items.length, 5)
    assert.ok(geometry.items.every((item) => Math.abs(item.card.left - geometry.items[0].card.left) <= 1))
    assert.ok(geometry.items.every((item, index) => index === 0 || item.card.top >= geometry.items[index - 1].card.bottom + 5))
    assert.ok(geometry.items.every((item) => Math.abs(item.marker.x - geometry.railX) <= 1 && item.marker.x < item.card.left))
    assert.ok(geometry.items.every((item) => item.card.width >= 280))
    for (const item of geometry.items) assert.equal(item.card.overflow, 0, `390px wraps all card content inside its own card (${item.name}: ${item.card.overflow}px, ${item.card.offenders.join(' | ')})`)
    assert.equal(view.overflow, 0, '390px never overflows horizontally')
    assert.deepEqual(view.items.filter((item) => item.hasLink).map((item) => item.name).sort(), ['feature/integration', 'feature/t-0288-delete-route'], 'task links remain available on narrow screens only on cards that have them')
    const mobileDelivered = view.items.find((item) => item.name === 'feature/t-0288-delete-route').attribution
    assert.equal(mobileDelivered.links.length, 2)
    assert.equal(mobileDelivered.pendingLinks.length, 2)
    assert.equal(mobileDelivered.commits.length, 2)
    assert.deepEqual(view.normalItems.map((item) => item.name), normalRecent, '390px still shows the recent five normal branches in the same order')
    normalNarrow = await pendingGeometry('normal')
    assert.equal(normalNarrow.display, 'flex')
    assert.equal(normalNarrow.direction, 'column')
    assert.ok(normalNarrow.items.every((item) => Math.abs(item.card.left - normalNarrow.items[0].card.left) <= 1 && item.card.width >= 280))
    assert.ok(normalNarrow.items.every((item) => Math.abs(item.marker.x - normalNarrow.railX) <= 1 && item.card.overflow === 0), '390px normal cards keep the left rail and never overflow their card')
    assert.equal(normalNarrow.overflow, 0)

    // 5. When no lonely branch exists the panel says so, but normal branches
    //    still appear on their timeline; local-only, merged-elsewhere and
    //    unverified branches never leak into the normal group.
    const noLonely = updated.filter((item) => item.isDefault || item.lonely !== true)
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 4000).toISOString(), error: null, fingerprint: 'no-lonely', branches: noLonely })
    await sleep(4200)
    await openOverview()
    view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.equal(view.items.length, 0, 'no lonely cards are rendered when there are zero lonely branches')
    assert.deepEqual(view.counts, ['正常分支 7'], 'normal count remains visible without any lonely branch')
    assert.deepEqual(view.groups.map((group) => group.key), ['normal'], 'only the normal group remains, without an empty lonely group box')
    assert.equal(view.empty, '暂无孤立分支', 'the explicit no-orphan message is still shown above the normal timeline')
    assert.deepEqual(view.normalItems.map((item) => item.name), normalRecent, 'normal branches still show only the recent five after a fresh load')
    assert.equal(view.normalMore.text, '更多正常分支（余 2 条）')
    assert.match(view.meta, /共 11 个分支/, 'meta reflects the remaining normal plus unverified/local-only branches')
    assert.equal(view.panelText.includes('feature/merged'), false, 'older normal branches stay behind More after a fresh load')
    assert.equal(view.panelText.includes('feature/shipped'), false)
    assert.equal(view.panelText.includes('feature/normal-recent-a'), true)
    assert.equal(view.panelText.includes('feature/closed-child'), false)
    assert.equal(view.panelText.includes('feature/local-wip'), false)
    assert.equal(view.panelText.includes('feature/unverified'), false)
    assert.equal(view.overflow, 0)

    // 6. A repository that only has its default branch really does have one
    //    branch: it is shown as the default card, never as "0 branches".
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 6000).toISOString(), error: null, fingerprint: 'default-only', branches: branches.filter((item) => item.isDefault) })
    await openOverview()
    await page.waitFor("document.querySelector('#viewPanel .bt-default') && document.querySelectorAll('#viewPanel .bt-group').length === 0", { label: 'default-branch-only snapshot rendered', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.equal(view.items.length, 0)
    assert.equal(view.normalItems.length, 0)
    assert.deepEqual(view.counts, [], 'there are no orphan or normal non-default branches to count')
    assert.deepEqual(view.groups, [], 'no group boxes are rendered for a default-branch-only repository')
    assert.equal(view.normalMore, null)
    assert.match(view.meta, /^main · origin\/main 仅默认分支，无其他分支 检测于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, 'meta names the existing default branch and states there are no other branches')
    assert.equal(view.meta.includes('共 0 个分支'), false, 'zero other branches must never read as zero branches overall')
    assert.ok(view.defaultBranch, 'the default branch is shown as its own card')
    assert.equal(view.defaultBranch.name, 'main')
    assert.equal(view.defaultBranch.state, 'default')
    assert.equal(view.defaultBranch.hasAttribution, false)
    assert.ok(view.defaultBranch.facts.some((fact) => /^最新提交 [0-9a-f]{7}$/.test(fact)), 'the default card shows its latest commit')
    assert.equal(view.defaultBranch.facts.some((fact) => fact.startsWith('推送状态 ')), false, 'with no push fact recorded the default card adds no push line')
    assert.equal(view.empty, '', 'no separate empty box is needed; the default card and meta line convey the state')
    assert.equal(view.panelText.includes('暂无孤立分支'), false, 'default-only state is not phrased as a missing orphan group')
    assert.equal(view.overflow, 0)

    // 7. A default-branch-only repository whose default branch has unpushed
    //    commits shows that on the default card itself (ahead, behind, synced).
    const defaultWithPush = (push) => [{ name: 'main', isDefault: true, state: 'default', tip: sha('a'), tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: [], push }]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 7000).toISOString(), error: null, fingerprint: 'default-ahead', branches: defaultWithPush({ hasRemoteTwin: true, ahead: 13, behind: 0 }) })
    await page.waitFor("document.querySelector('#viewPanel .bt-default .bt-fact--push')?.textContent.includes('尚未推送')", { label: 'default-ahead push status rendered', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.ok(view.defaultBranch.facts.some((fact) => fact === '推送状态 本地 main 领先 13 个提交，尚未推送'), 'the default card reports the unpushed local default branch')
    assert.equal(view.meta.includes('本地 main 领先'), false, 'push status lives on the default card, not duplicated in meta')
    assert.equal(view.empty, '', 'no separate empty box; the default card carries the state')
    assert.equal(view.overflow, 0)
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 8000).toISOString(), error: null, fingerprint: 'default-diverged', branches: defaultWithPush({ hasRemoteTwin: true, ahead: 2, behind: 5 }) })
    await page.waitFor("document.querySelector('#viewPanel .bt-default .bt-fact--push')?.textContent.includes('落后')", { label: 'default-diverged push status rendered', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.ok(view.defaultBranch.facts.some((fact) => fact === '推送状态 本地 main 领先 2、落后 5 个提交'), 'ahead-and-behind is reported together on the default card')
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 9000).toISOString(), error: null, fingerprint: 'default-synced', branches: defaultWithPush({ hasRemoteTwin: true, ahead: 0, behind: 0 }) })
    await page.waitFor("document.querySelector('#viewPanel .bt-default .bt-fact--push') === null", { label: 'default-synced push status removed', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.equal(view.defaultBranch.facts.some((fact) => fact.startsWith('推送状态 ')), false, 'a fully synced default branch adds no push fact')
    assert.ok(view.defaultBranch.facts.some((fact) => /^最新提交 [0-9a-f]{7}$/.test(fact)), 'the synced default card still shows its latest commit')

    // 8. With other branches present, the default branch card carries its push
    //    status and each branch card shows its own push fact only when it has one.
    const pushBranches = [
      { name: 'main', isDefault: true, state: 'default', tip: sha('a'), tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: [], push: { hasRemoteTwin: true, ahead: 2, behind: 0 } },
      branch('feature/push-ahead', 'merged', sha('b'), at(10000), { lonely: false, mergedInto: [{ name: 'main', kind: 'default' }], push: { hasRemoteTwin: true, ahead: 1, behind: 0 } }),
      branch('feature/push-local', 'merged', sha('c'), at(20000), { lonely: false, mergedInto: [{ name: 'main', kind: 'default' }], push: { hasRemoteTwin: false, ahead: null, behind: null } }),
      branch('feature/push-synced', 'merged', sha('d'), at(30000), { lonely: false, mergedInto: [{ name: 'main', kind: 'default' }], push: { hasRemoteTwin: true, ahead: 0, behind: 0 } }),
      branch('feature/push-none', 'merged', sha('e'), at(40000), { lonely: false, mergedInto: [{ name: 'main', kind: 'default' }] }),
    ]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 10000).toISOString(), error: null, fingerprint: 'push-facts', branches: pushBranches })
    await page.waitFor("document.querySelector('#viewPanel .bt-default .bt-fact--push')?.textContent.includes('本地 main 领先 2')", { label: 'default card push status rendered', timeout: 9000 })
    view = await page.evaluate(inspect)
    assert.ok(view.defaultBranch.facts.some((fact) => fact === '推送状态 本地 main 领先 2 个提交，尚未推送'), 'the default branch card shows its push status')
    assert.equal(view.meta.includes('本地 main 领先'), false, 'push status lives on the default card, not duplicated in the meta line')
    assert.match(view.meta, /main · origin\/main 共 4 个分支 检测于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, 'the meta line keeps repository context without repeating the push status')
    const pushByName = Object.fromEntries(view.normalItems.map((item) => [item.name, item]))
    assert.ok(pushByName['feature/push-ahead'].facts.some((fact) => fact === '推送状态 本地领先 1 个提交，尚未推送'), 'an ahead branch shows its unpushed count')
    assert.ok(pushByName['feature/push-local'].facts.some((fact) => fact === '推送状态 仅本地，尚未推送到远端'), 'a branch without a remote twin is reported as not pushed')
    assert.equal(pushByName['feature/push-synced'].facts.some((fact) => fact.startsWith('推送状态 ')), false, 'a fully synced branch adds no push fact')
    assert.equal(pushByName['feature/push-none'].facts.some((fact) => fact.startsWith('推送状态 ')), false, 'a branch with no push fact adds no push fact')
    assert.equal(view.overflow, 0)

    // 9. Ahead branches render the unpushed-work block: the tasks that
    //    delivered unpushed commits plus the unpushed commits themselves, on
    //    both the default card and normal branch cards.
    const pushDetailBranches = [
      { name: 'main', isDefault: true, state: 'default', tip: sha('a'), tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: [], push: { hasRemoteTwin: true, ahead: 2, behind: 0 }, pushDetail: { linkedTasks: [{ id: 'T-0301', title: 'main unpushed delivery', commit: sha('a') }], unpushedCommits: [{ sha: sha('c'), subject: 'unpushed main commit one' }, { sha: sha('d'), subject: 'unpushed main commit two' }], unpushedCommitCount: 2, uniqueCommitCount: 2, truncated: false } },
      branch('feature/push-detail', 'merged', sha('b'), at(10000), { lonely: false, mergedInto: [{ name: 'main', kind: 'default' }], push: { hasRemoteTwin: true, ahead: 1, behind: 0 }, pushDetail: { linkedTasks: [{ id: 'T-0302', title: 'feature unpushed delivery', commit: sha('b') }], unpushedCommits: [], unpushedCommitCount: 0, uniqueCommitCount: 1, truncated: false } }),
      branch('feature/push-detail-synced', 'merged', sha('e'), at(20000), { lonely: false, mergedInto: [{ name: 'main', kind: 'default' }], push: { hasRemoteTwin: true, ahead: 0, behind: 0 } }),
    ]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: new Date(now + 11000).toISOString(), error: null, fingerprint: 'push-detail', branches: pushDetailBranches })
    await page.waitFor("document.querySelector('#viewPanel .bt-default .bt-push') && document.querySelectorAll('#viewPanel .bt-group--normal .bt-push').length === 1", { label: 'push detail blocks rendered', timeout: 9000 })
    view = await page.evaluate(inspect)
    const defaultPush = view.defaultBranch.pushBlock
    assert.ok(defaultPush, 'the default card renders the unpushed-work block')
    assert.deepEqual(defaultPush.taskLinks.map((link) => link.text), ['T-0301'], 'the unpushed task is listed as a chip')
    assert.ok(defaultPush.taskLinks[0].href.startsWith('/detail?') && defaultPush.taskLinks[0].href.endsWith('#T-0301'), 'the unpushed task chip links to its detail')
    assert.deepEqual(defaultPush.commits, [
      { sha: 'ccccccc', shaTitle: sha('c'), subject: 'unpushed main commit one' },
      { sha: 'ddddddd', shaTitle: sha('d'), subject: 'unpushed main commit two' },
    ], 'unpushed commits list short hashes and subjects with the full SHA on hover')
    const detailByName = Object.fromEntries(view.normalItems.map((item) => [item.name, item]))
    assert.ok(detailByName['feature/push-detail'].pushBlock, 'an ahead normal branch renders the unpushed-work block')
    assert.deepEqual(detailByName['feature/push-detail'].pushBlock.taskLinks.map((link) => link.text), ['T-0302'])
    assert.deepEqual(detailByName['feature/push-detail'].pushBlock.commits, [])
    assert.equal(detailByName['feature/push-detail'].pushBlock.commitNote, '无（1 个未推送提交均已关联任务）', 'when every unpushed commit is linked, the empty case is stated explicitly')
    assert.equal(detailByName['feature/push-detail-synced'].pushBlock, null, 'a synced branch renders no unpushed-work block')
    assert.equal(view.overflow, 0)
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
