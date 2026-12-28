/**
 * Branch page version attribution:
 * - unpushed tasks render as a vertical timeline grouped by version (bare
 *   version code once per group, never repeated on every task row);
 * - commits are attributed by commit time inside [activatedAt, releasedAt];
 *   undetermined commits stay visibly 未归属版本;
 * - portrait/landscape layouts stay readable without horizontal overflow.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { normalizeConfig } from '../lib/config.js'
import { orgStoreFor } from '../lib/org.js'
import { saveGitRepoState } from '../lib/database.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const CONFIG = normalizeConfig({
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
})

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: unpushed tasks form a version timeline and commits are attributed by version time windows', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'progress-branch-version-timeline')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const projectId = Object.keys((await readRegistry(world)).projects)[0]

    run(['version', 'create', 'v0.1.0', '--name', '基线版本', '--description', '按时间窗归属提交的基线版本', '--activate'], 'create v0.1.0')
    run(['version', 'create', 'v0.2.0', '--name', '时间轴版本', '--description', '分支时间轴与提交时间归属验证'], 'create v0.2.0')
    run(['version', 'create', 'v0.3.0', '--name', '后续规划', '--description', '尚未启动的规划版本'], 'create v0.3.0')
    await orgStoreFor(root, CONFIG).mutate('fixture_version_windows', 'tester', (org) => {
      const set = (code, patch) => Object.assign(org.versions.find((entry) => entry.code === code), patch)
      set('v0.1.0', { status: 'released', activatedAt: '2026-01-01T00:00:00.000Z', releasedAt: '2026-01-10T00:00:00.000Z' })
      set('v0.2.0', { status: 'active', activatedAt: '2026-01-11T00:00:00.000Z', releasedAt: null })
      set('v0.3.0', { status: 'planning', activatedAt: null, releasedAt: null })
      return { changed: ['v0.1.0', 'v0.2.0', 'v0.3.0'] }
    })
    const ms1 = run(['milestone', 'create', '--name', '基线交付', '--description', '基线里程碑', '--deliverable', '基线功能', '--version', 'v0.1.0'], 'create ms1').milestone
    const ms2 = run(['milestone', 'create', '--name', '时间轴交付', '--description', '分支归属里程碑', '--deliverable', '版本时间轴', '--version', 'v0.2.0'], 'create ms2').milestone
    const t1 = run(['create', '--title', '基线任务一', '--priority', 'P1', '--milestone', ms1.code], 'create t1').task
    const t2 = run(['create', '--title', '时间轴任务一', '--priority', 'P1', '--milestone', ms2.code], 'create t2').task
    const t3 = run(['create', '--title', '时间轴任务二', '--priority', 'P2', '--milestone', ms2.code], 'create t3').task
    for (const task of [t1, t2, t3]) run(['start', task.id], `start ${task.id}`)

    const now = Date.now()
    const iso = new Date(now - 45000).toISOString()
    const sha = (ch) => ch.repeat(Math.ceil(40 / ch.length)).slice(0, 40)
    const main = sha('a')
    const feature = sha('b')
    const commit = (ch, subject, at) => ({ sha: sha(ch), subject, ...(at ? { at } : {}) })
    const branches = [
      { name: 'main', isDefault: true, state: 'default', tip: main, tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: [] },
      {
        name: 'feature/timeline', state: 'unmerged', tip: feature, tipAt: iso, active: true, local: true, remoteTracked: true, remote: true, mergedInto: [], contains: [],
        dirty: { total: 3, tracked: 2, untracked: 1 },
        push: { hasRemoteTwin: true, ahead: 4, behind: 0 },
        pushDetail: {
          linkedTasks: [
            { id: t1.id, title: t1.title, commit: sha('1') },
            { id: t2.id, title: t2.title, commit: sha('2') },
            { id: t3.id, title: t3.title, commit: sha('3') },
          ],
          unpushedCommits: [
            commit('1', 'inside baseline window', '2026-01-05T00:00:00.000Z'),
            commit('2', 'baseline release instant', '2026-01-10T00:00:00.000Z'),
            commit('3', 'between versions', '2026-01-10T00:00:00.001Z'),
            commit('4', 'inside active window', '2026-01-15T00:00:00.000Z'),
          ],
          unpushedCommitCount: 4,
          uniqueCommitCount: 4,
          truncated: false,
        },
        attribution: {
          linkedTasks: [{ id: t2.id, title: t2.title, commit: sha('5') }],
          pendingTasks: [],
          unattributedCommits: [
            commit('5', 'attributed baseline', '2026-01-02T00:00:00.000Z'),
            commit('6', 'attributed active', '2026-01-12T00:00:00.000Z'),
            commit('7', 'no commit timestamp'),
          ],
          unattributedCommitCount: 3,
          uniqueCommitCount: 3,
          truncated: false,
        },
      },
    ]
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: iso, error: null, fingerprint: 'branch-version-v1', branches })

    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const api = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    const graph = api.branchGraph
    const featureItem = (graph.items || []).find((item) => item.name === 'feature/timeline')
    assert.ok(featureItem, 'fixture branch is projected')
    assert.deepEqual(featureItem.pushDetail.unpushedCommits.map((c) => c.versionCode || null), ['v0.1.0', 'v0.1.0', null, 'v0.2.0'], 'commit-time windows decide version attribution; gap stays unassigned')
    assert.deepEqual(featureItem.attribution.unattributedCommits.map((c) => c.versionCode || null), ['v0.1.0', 'v0.2.0', null], 'undated commits stay unassigned; planning versions get no window')

    browser = await launchBrowser({ width: 1024, height: 1100, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1024, 1100)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=branches`)
    await page.waitFor("document.querySelector('#viewPanel .bt-sec .bt-list .bt-item')", { label: 'branch list rendered' })

    const inspect = `(() => {
      const item = document.querySelector('#viewPanel .bt-item[data-bt-branch="feature/timeline"]');
      if (!item) return { exists: false };
      const push = item.querySelector('.bt-push');
      const attrib = item.querySelector('.bt-attrib:not(.bt-push)');
      const rect = (node) => { const box = node?.getBoundingClientRect(); return box ? { top: box.top, bottom: box.bottom, left: box.left, right: box.right } : null };
      const commitRow = (line) => ({
        version: line.querySelector('.bt-commit__version')?.textContent || '',
        versionCls: line.querySelector('.bt-commit__version')?.className || '',
        title: line.querySelector('.bt-commit__version')?.title || '',
        sha: line.querySelector('.bt-commit__sha')?.textContent || '',
        subject: line.querySelector('.bt-commit__subject')?.textContent || '',
      });
      return {
        exists: true,
        timeline: [...push.querySelectorAll('.bt-task-timeline .bt-timeline-group')].map((group) => ({
          version: group.dataset.version || '',
          versionLabel: group.querySelector('.bt-timeline-head .bt-task-version')?.textContent || '',
          headVersionCount: group.querySelectorAll('.bt-timeline-head .bt-task-version').length,
          count: group.querySelector('.bt-timeline-count')?.textContent || '',
          tasks: [...group.querySelectorAll('.bt-timeline-task')].map((row) => ({
            id: row.querySelector('a.bt-task')?.textContent || '',
            title: row.querySelector('.bt-task-title')?.textContent || '',
            versionLabels: row.querySelectorAll('.bt-task-version').length,
          })),
          rowVersionLabels: group.querySelectorAll('.bt-timeline-task .bt-task-version').length,
        })),
        timelineCss: (() => { const tl = push.querySelector('.bt-task-timeline'); return tl ? { line: getComputedStyle(tl, '::before').content, direction: getComputedStyle(tl).flexDirection } : null; })(),
        unpushedCommits: [...push.querySelectorAll('.bt-commit')].map(commitRow),
        attributionCommits: [...attrib.querySelectorAll('.bt-commit')].map(commitRow),
        hint: push.querySelector('.bt-commit-hint')?.textContent || '',
        spacing: {
          factsGap: getComputedStyle(item.querySelector('.bt-facts')).rowGap,
          pushFact: rect(item.querySelector('.bt-facts .bt-fact--push')),
          dirtyFact: rect(item.querySelector('.bt-facts .bt-fact--dirty')),
          attribGap: getComputedStyle(attrib).rowGap,
          tasksRow: rect(push.querySelector('.bt-attrib__row--tasks')),
          commitsRow: rect(push.querySelector('.bt-attrib__row--unknown')),
          commitsBorderTop: getComputedStyle(push.querySelector('.bt-attrib__row--unknown')).borderTopWidth,
          commitsPaddingTop: getComputedStyle(push.querySelector('.bt-attrib__row--unknown')).paddingTop,
          labelWeight: getComputedStyle(push.querySelector('.bt-attrib__label')).fontWeight,
        },
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        timelineOverflow: (() => { const tl = push.querySelector('.bt-task-timeline'); return tl ? tl.scrollWidth - tl.clientWidth : 0; })(),
        timelineRect: (() => { const tl = push.querySelector('.bt-task-timeline'); const r = tl?.getBoundingClientRect(); const card = item.querySelector('.bt-card')?.getBoundingClientRect(); return r && card ? { left: r.left, right: r.right, cardLeft: card.left, cardRight: card.right } : null; })(),
      };
    })()`

    let view = await page.evaluate(inspect)
    assert.equal(view.exists, true)
    assert.deepEqual(view.timeline, [
      { version: 'v0.2.0', versionLabel: 'v0.2.0', headVersionCount: 1, count: '2 个任务', tasks: [{ id: t2.id, title: '时间轴任务一', versionLabels: 0 }, { id: t3.id, title: '时间轴任务二', versionLabels: 0 }], rowVersionLabels: 0 },
      { version: 'v0.1.0', versionLabel: 'v0.1.0', headVersionCount: 1, count: '1 个任务', tasks: [{ id: t1.id, title: '基线任务一', versionLabels: 0 }], rowVersionLabels: 0 },
    ], 'tasks group under a vertical timeline; each version appears once as a bare code node and rows do not repeat it')
    assert.equal(view.timelineCss.direction, 'column', 'timeline is vertical')
    assert.equal(view.timelineCss.line !== 'none', true, 'timeline draws its vertical rail')
    assert.deepEqual(view.unpushedCommits.map((c) => c.version), ['v0.1.0', 'v0.1.0', '未归属版本', 'v0.2.0'])
    assert.match(view.unpushedCommits[0].versionCls, /bt-commit__version/)
    assert.match(view.unpushedCommits[2].versionCls, /bt-commit__version--unassigned/)
    assert.match(view.unpushedCommits[2].title, /无法唯一判定版本/)
    assert.deepEqual(view.attributionCommits.map((c) => c.version), ['v0.1.0', 'v0.2.0', '未归属版本'], 'attribution commit records use the same time-window rules')
    assert.match(view.hint, /版本激活～发版时段/)
    assert.equal(view.overflow, 0)
    // Uncommitted (working tree) and unpushed facts get their own rows; the
    // task timeline and commit list are separated with a clear divider/space.
    assert.notEqual(view.spacing.pushFact, null)
    assert.notEqual(view.spacing.dirtyFact, null)
    assert.ok(view.spacing.dirtyFact.top >= view.spacing.pushFact.bottom - 1, '未提交改动 fact sits on its own row below the 未推送 push fact')
    assert.equal(view.spacing.commitsBorderTop, '1px', '未推送提交记录 is separated from 未推送任务 by a divider')
    assert.ok(parseFloat(view.spacing.commitsPaddingTop) >= 6, '未推送提交记录 has clear top padding under the divider')
    assert.ok(view.spacing.commitsRow.top - view.spacing.tasksRow.bottom >= 8, 'clear vertical gap between the unpushed tasks block and the unpushed commits block')
    assert.ok(parseFloat(view.spacing.attribGap) >= 8, 'branch attribution/push blocks use a comfortable row gap')
    assert.equal(parseFloat(view.spacing.factsGap) >= 5, true)
    assert.equal(Number(view.spacing.labelWeight) >= 600, true, 'section labels are emphasized')

    // Portrait / landscape readability: timeline stays inside the card and no
    // horizontal overflow at narrow and wide widths; groups stack vertically.
    for (const [width, height] of [[390, 1100], [688, 1100], [1024, 1100], [1366, 900]]) {
      await page.setViewport(width, height)
      await page.waitFor(`document.documentElement.scrollWidth <= window.innerWidth + 1`, { label: `${width}px no overflow`, timeout: 6000 })
      view = await page.evaluate(inspect)
      assert.equal(view.overflow, 0, `${width}px: no horizontal page overflow`)
      assert.equal(view.timeline.length, 2, `${width}px: both version groups stay visible`)
      assert.equal(view.timelineOverflow <= 1, true, `${width}px: timeline never scrolls horizontally (${view.timelineOverflow})`)
      assert.ok(view.timelineRect && view.timelineRect.left >= view.timelineRect.cardLeft - 1 && view.timelineRect.right <= view.timelineRect.cardRight + 1, `${width}px: timeline stays inside its branch card`)
      const tops = await page.evaluate(`(() => [...document.querySelectorAll('#viewPanel .bt-item[data-bt-branch="feature/timeline"] .bt-timeline-group')].map((g) => Math.round(g.getBoundingClientRect().top)))()`)
      assert.equal(tops.length, 2)
      assert.ok(tops[1] > tops[0], `${width}px: version groups stack vertically (${tops.join(', ')})`)
    }
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (server) await server.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
