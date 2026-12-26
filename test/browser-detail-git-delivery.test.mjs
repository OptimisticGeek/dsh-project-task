import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { saveGitRepoState, saveGitTaskState } from '../lib/database.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const HAS_GIT = spawnSync('git', ['--version'], { windowsHide: true }).status === 0

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: delivery facts stay concise for routine states, prefer main as branch once contained, and keep the warning only for a confirmed orphan', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  const commit = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
  try {
    const root = await initProject(world, 'browser-detail-git-delivery')
    const created = json(runCli(world, root, ['create', '--title', '交付去向展示', '--by', 'tester', '--json']), 'create').task
    json(runCli(world, root, ['start', created.id, '--by', 'tester', '--json']), 'start')
    json(runCli(world, root, ['done', created.id, '--by', 'tester', '--evidence', '真实页面验收通过', '--version', 'v1.2.3', '--json']), 'done')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const scannedAt = new Date().toISOString()
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt, error: null, fingerprint: 'f1', branches: [] })
    const baseState = {
      deliveredCommit: commit, localMainContains: true, remoteMainContains: false, mainRef: 'refs/heads/main', remoteRef: 'refs/remotes/origin/main',
      sourceBranch: 'feature/x', sourceTipSha: commit, sourceTipAt: scannedAt, activeBranches: ['feature/x'], evidence: { activeWindowDays: 14 }, reason: 'not_in_remote_main',
      fingerprint: 's1', checkedAt: scannedAt, riskSince: null, alertTaskId: null,
    }
    saveGitTaskState(root, created.id, { ...baseState, state: 'local_main_only' })

    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const detailUrl = `http://127.0.0.1:${port}/detail?id=${encodeURIComponent(projectId)}#${created.id}`
    browser = await launchBrowser({ width: 1180, height: 1000, language: 'zh-CN' })
    const read = async (page) => {
      await page.waitFor("document.getElementById('detail') && !document.getElementById('detail').hidden && document.querySelector('#git-delivery') && !document.querySelector('#git-delivery').hidden", { label: 'git delivery rendered' })
      // P2：git 去向块移入「技术与归档信息」折叠（§3.7）；先展开折叠再读渲染内容。
      await page.evaluate("document.getElementById('technical-fold').open = true")
      await page.waitFor("document.querySelector('#git-delivery').offsetParent !== null", { label: 'technical fold expands', timeout: 9000 })
      const view = await page.evaluate(`(() => {
        const g = document.querySelector('#git-delivery');
        return { state: g.dataset.gitState, text: g.innerText.replace(/\\s+/g, ' ').trim(), cls: g.querySelector('.git-state')?.className || '', stateLabel: g.querySelector('.git-state')?.textContent || '', stateHint: g.querySelector('.git-state')?.title || '', hasState: Boolean(g.querySelector('.git-state')), hasContains: Boolean(g.querySelector('.git-contain')), hasReason: Boolean(g.querySelector('.git-reason')), technical: document.querySelector('#technical-list')?.textContent.replace(/\\s+/g, ' ').trim() || '', overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      })()`)
      view.badgeStyle = await page.evaluate(`(() => {
        const badge = document.querySelector('#git-delivery .git-state');
        if (!badge) return null;
        const cs = getComputedStyle(badge);
        return { display: cs.display, color: cs.color, background: cs.backgroundColor, borderWidth: cs.borderTopWidth, borderRadius: cs.borderRadius, paddingLeft: cs.paddingLeft, fontWeight: cs.fontWeight, textColor: getComputedStyle(document.body).color };
      })()`)
      return view
    }
    const badgeColors = {}
    const assertColoredBadge = (view) => {
      const style = view.badgeStyle
      assert.ok(style, 'badge is present')
      assert.ok(style.display === 'inline-flex' || style.display === 'flex', 'delivery status renders as a real badge at desktop width, not unstyled inline text')
      assert.equal(style.borderWidth, '1px')
      assert.notEqual(style.borderRadius, '0px')
      assert.notEqual(style.paddingLeft, '0px')
      if (view.state === 'unknown') assert.equal(style.background, 'rgba(0, 0, 0, 0)', 'unverified uses the neutral outlined pill')
      else assert.notEqual(style.background, 'rgba(0, 0, 0, 0)', 'colored status badge has its own tinted background')
      assert.ok(Number(style.fontWeight) >= 600, 'status badge uses a stronger weight than body copy')
      assert.notEqual(style.color, style.textColor, 'status text differs from routine body text colour')
      badgeColors[view.state] = style.color
    }

    // 1. Local main contains it, remote main does not: routine state is quiet.
    //    The branch fact prefers main even though the snapshot's source branch
    //    was feature/x, because that is where the delivery lives now.
    let page = await browser.newPage()
    await page.setViewport(1180, 1000)
    await page.goto(detailUrl)
    let view = await read(page)
    assert.equal(view.state, 'local_main_only')
    assert.match(view.cls, /git-state--warn/)
    assert.equal(view.stateLabel, '仅本地主分支', 'routine state stays visible as one short colour-coded badge')
    assert.match(view.stateHint, /远端主分支 origin\/main 尚未包含/, 'verbose detail moves to the tooltip')
    assert.equal(view.hasState, true)
    assertColoredBadge(view)
    assert.equal(view.hasContains, false, 'local/remote containment chips are removed')
    assert.equal(view.hasReason, false, 'push/merge advice and unknown wording are removed')
    assert.match(view.text, /交付去向/)
    assert.match(view.text, /版本标签 v1\.2\.3/)
    assert.match(view.text, /交付提交 a1b2c3d/)
    assert.match(view.text, /分支 main/, 'contained in main wins over the recorded feature/x source branch')
    assert.equal(view.text.includes('完成时分支'), false, 'label is renamed to 分支')
    assert.match(view.text, /检测于/)
    assert.equal(view.text.includes('数据可能已过期'), false)
    for (const noise of ['本地主分支 main：已包含', '远端主分支 origin/main：未包含', '请推送或合并', '暂无法判定', '活跃分支跟踪中', '疑似遗漏', '已进入主分支', '已包含', '未包含']) {
      assert.equal(view.text.includes(noise), false, `routine state omits verbose status chatter: ${noise}`)
    }
    assert.match(view.technical, /完整交付提交\s*a1b2c3d4e5f60718293a4b5c6d7e8f9012345678/)
    assert.equal(view.overflow, 0)

    // 2. Merged to main: green badge and the same concise factual layout.
    saveGitTaskState(root, created.id, { ...baseState, state: 'mainline', localMainContains: true, remoteMainContains: true, reason: 'contained_in_remote_main', fingerprint: 's-mainline' })
    page = await browser.newPage()
    await page.setViewport(1180, 1000)
    await page.goto(detailUrl)
    view = await read(page)
    assert.equal(view.state, 'mainline')
    assert.match(view.cls, /git-state--ok/)
    assert.equal(view.stateLabel, '已合并主分支')
    assert.match(view.stateHint, /本地主分支 main 与远端主分支 origin\/main 均已包含/)
    assert.equal(view.hasReason, false)
    assert.equal(view.hasContains, false)
    assert.ok(view.text.includes('分支 main'))
    assertColoredBadge(view)

    // 3. Confirmed orphan with risk clock and alert: danger state names the alert task.
    const riskSince = new Date(Date.now() - 25 * 3600000).toISOString()
    saveGitTaskState(root, created.id, { ...baseState, state: 'orphaned', localMainContains: false, activeBranches: [], reason: 'not_in_main_or_active_branch', fingerprint: 's2', riskSince, alertTaskId: 'T-9999' })
    page = await browser.newPage()
    await page.setViewport(1180, 1000)
    await page.goto(detailUrl)
    view = await read(page)
    assert.equal(view.state, 'orphaned')
    assert.match(view.cls, /git-state--danger/)
    assert.equal(view.stateLabel, '疑似遗漏')
    assert.equal(view.hasState, true)
    assert.equal(view.hasReason, true)
    assert.equal(view.hasContains, false, 'even the warning no longer repeats containment chips')
    assertColoredBadge(view)
    assert.match(view.text, /疑似遗漏/)
    assert.match(view.text, /既未进入主分支，也未被任何活跃分支包含/)
    assert.match(view.text, /已创建提醒任务 T-9999/)
    assert.match(view.text, /交付提交 a1b2c3d/)
    assert.match(view.text, /分支 feature\/x/, 'outside main, the recorded last branch is shown')
    assert.equal(view.text.includes('完成时分支'), false)
    for (const noise of ['本地主分支 main：未包含', '远端主分支 origin/main：未包含', '活跃分支：未被任何活跃分支包含', '已包含', '未包含']) {
      assert.equal(view.text.includes(noise), false, `danger warning is concise and drops redundant status chips: ${noise}`)
    }
    assert.equal(view.overflow, 0)

    // 4. Tracked outside main with no recorded source branch falls back to an
    //    active branch that still contains the commit; no routine status label.
    saveGitTaskState(root, created.id, { ...baseState, state: 'tracked', localMainContains: false, remoteMainContains: false, sourceBranch: null, activeBranches: ['feature/second', 'feature/third'], reason: 'contained_in_active_branch', fingerprint: 's-tracked' })
    page = await browser.newPage()
    await page.setViewport(1180, 1000)
    await page.goto(detailUrl)
    view = await read(page)
    assert.equal(view.state, 'tracked')
    assert.match(view.cls, /git-state--info/)
    assert.equal(view.stateLabel, '活跃分支')
    assert.match(view.stateHint, /feature\/second、feature\/third/)
    assert.equal(view.hasState, true)
    assert.equal(view.hasReason, false)
    assert.equal(view.hasContains, false)
    assertColoredBadge(view)
    assert.match(view.text, /分支 feature\/second/)
    for (const noise of ['活跃分支跟踪中', '尚未进入主分支', '仍被活跃分支包含', '已包含', '未包含', '暂无法判定']) {
      assert.equal(view.text.includes(noise), false, `tracked state uses only the concise badge, not old prose: ${noise}`)
    }
    assert.equal(view.overflow, 0)

    // 5. Unknown/manual version is not labelled as a status at all; only stale
    //    detection timing remains as a freshness note.
    saveGitRepoState(root, { repoRoot: root, defaultBranch: 'main', remoteName: 'origin', scanOk: true, scannedAt: '2026-12-20T00:00:00.000Z', error: null, fingerprint: 'f0', branches: [] })
    saveGitTaskState(root, created.id, { ...baseState, state: 'unknown', deliveredCommit: null, localMainContains: null, remoteMainContains: null, activeBranches: [], reason: 'manual_version', checkedAt: '2026-12-20T00:00:01.000Z', riskSince: null, alertTaskId: null })
    page = await browser.newPage()
    await page.setViewport(1180, 1000)
    await page.goto(detailUrl)
    view = await read(page)
    assert.equal(view.state, 'unknown')
    assert.match(view.cls, /git-state--muted/)
    assert.equal(view.stateLabel, '待核验')
    assert.equal(view.hasState, true)
    assert.equal(view.hasReason, false)
    assert.equal(view.hasContains, false)
    assertColoredBadge(view)
    assert.match(view.text, /交付去向/)
    assert.match(view.text, /待核验/)
    assert.match(view.text, /版本标签 v1\.2\.3/)
    assert.match(view.text, /分支 feature\/x/, 'without main containment the recorded source branch stays visible')
    assert.equal(view.text.includes('完成时分支'), false)
    assert.match(view.text, /检测于/)
    for (const noise of ['暂无法判定', '未知', '手工标签，不是可验证的 git 提交', '这不等于未合并', '尚无后台检测结果', '疑似遗漏', '未包含', '已包含', '活跃分支跟踪中']) {
      assert.equal(view.text.includes(noise), false, `needs-verification badge never restores the old unknown prose: ${noise}`)
    }
    assert.match(view.text, /数据可能已过期/)
    assert.equal(view.overflow, 0)
    assert.deepEqual(Object.keys(badgeColors).sort(), ['local_main_only', 'mainline', 'orphaned', 'tracked', 'unknown'])
    assert.equal(new Set(Object.values(badgeColors)).size, 5, 'all five delivery states use distinct colours at desktop width')
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('real browser: a completed task without any background snapshot still shows its recorded version and branch without status wording', { skip: (!HAS_GIT || !findBrowser()) && 'git and a Chromium-family browser are required' }, async () => {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-detail-legacy-branch')
    execFileSync('git', ['-C', root, 'init', '--quiet', '--initial-branch=main'], { windowsHide: true })
    const recorded = json(runCli(world, root, ['create', '--title', '其他项目的已完成任务', '--by', 'tester', '--json']), 'create recorded').task
    json(runCli(world, root, ['start', recorded.id, '--by', 'tester', '--json']), 'start recorded')
    json(runCli(world, root, ['done', recorded.id, '--version', 'dfbea83', '--evidence', '其他项目的交付验证已完成。', '--by', 'tester', '--json']), 'done recorded')
    const placeholder = json(runCli(world, root, ['create', '--title', '旧记录的占位版本', '--by', 'tester', '--json']), 'create placeholder').task
    json(runCli(world, root, ['start', placeholder.id, '--by', 'tester', '--json']), 'start placeholder')
    json(runCli(world, root, ['done', placeholder.id, '--version', 'HEAD', '--evidence', '旧记录只保留真实完成分支。', '--by', 'tester', '--json']), 'done placeholder')

    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const api = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${recorded.id}`)).json()
    assert.equal(api.task.git.doneBranch, 'main', 'legacy completion branch is recorded on the task itself')
    assert.equal(api.task.git.versionLabel, 'dfbea83')
    assert.equal(api.task.git.snapshot, null, 'no synthetic background verdict is fabricated for an unsynced project')
    assert.equal(api.task.git.repo, null)
    const headApi = await (await fetch(`${origin}/api/detail?id=${encodeURIComponent(projectId)}&task=${placeholder.id}`)).json()
    assert.equal(headApi.task.git.doneBranch, 'main')
    assert.equal(headApi.task.git.versionLabel, null, 'HEAD remains a placeholder even in the delivery card projection')

    browser = await launchBrowser({ width: 1180, height: 1000, language: 'zh-CN' })
    const page = await browser.newPage()
    const read = async (id) => {
      await page.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}#${id}`)
      await page.waitFor("document.getElementById('detail')?.hidden === false && document.querySelector('#git-delivery') && !document.querySelector('#git-delivery').hidden", { label: `legacy delivery card ${id}`, timeout: 9000 })
      // P2：git 去向块移入「技术与归档信息」折叠；先展开折叠再读渲染内容。
      await page.evaluate("document.getElementById('technical-fold').open = true")
      await page.waitFor("document.querySelector('#git-delivery').offsetParent !== null", { label: `technical fold expands ${id}`, timeout: 9000 })
      return page.evaluate(`(() => {
        const g = document.getElementById('git-delivery')
        return { state: g.dataset.gitState, text: g.innerText.replace(/\\s+/g, ' ').trim(), cls: g.querySelector('.git-state')?.className || '', stateLabel: g.querySelector('.git-state')?.textContent || '', hasState: Boolean(g.querySelector('.git-state')), hasReason: Boolean(g.querySelector('.git-reason')), hasContains: Boolean(g.querySelector('.git-contain')), strip: document.getElementById('completion-strip')?.innerText.replace(/\\s+/g, ' ').trim() || '', overflow: document.documentElement.scrollWidth - window.innerWidth }
      })()`)
    }

    let view = await read(recorded.id)
    assert.equal(view.state, 'unknown', 'data attribute may still expose internal classification for diagnostics')
    assert.match(view.cls, /git-state--muted/)
    assert.equal(view.stateLabel, '待核验')
    assert.equal(view.hasState, true, 'the unverified state still has its short gray badge')
    assert.match(view.text, /待核验/)
    assert.equal(view.hasReason, false, 'no unknown explanation or merge disclaimer is printed')
    assert.equal(view.hasContains, false)
    assert.match(view.text, /交付去向/)
    assert.match(view.text, /版本标签 dfbea83/, 'recorded version is visible')
    assert.match(view.text, /分支 main/, 'the renamed branch fact is visible even for another project with no sync rows')
    assert.equal(view.text.includes('完成时分支'), false)
    for (const unsupported of ['暂无法判定', '未知', '尚无后台检测结果', '不代表未合并', '已进入主分支', '仅在本地主分支', '活跃分支跟踪中', '疑似遗漏', '未包含', '已包含', '检测于']) {
      assert.equal(view.text.includes(unsupported), false, `legacy branch display never fabricates background verdict wording: ${unsupported}`)
    }
    assert.equal(view.overflow, 0)

    view = await read(placeholder.id)
    assert.equal(view.state, 'unknown')
    assert.equal(view.hasState, true)
    assert.equal(view.stateLabel, '待核验')
    assert.equal(view.hasReason, false)
    assert.match(view.text, /分支 main/, 'a real branch still shows when the recorded version is only the HEAD placeholder')
    assert.equal(view.text.includes('完成时分支'), false)
    assert.equal(view.text.includes('暂无法判定'), false)
    assert.equal(view.text.includes('HEAD'), false, 'the low-information version stays hidden in the delivery facts')
    assert.equal(view.text.includes('版本标签'), false, 'no version fact is rendered when there is no meaningful label or delivered commit')
    assert.equal(view.strip.includes('HEAD'), false, 'completion strip also stays clean of HEAD')
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
