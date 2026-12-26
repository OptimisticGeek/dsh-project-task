/**
 * T-0422 (P3): state & acceptance verification for the v3 aligned detail pages.
 * Produces the five-state screenshot matrix under docs/assets/v3-impl/ and
 * asserts the acceptance clauses that are machine-checkable: first-view block
 * budget (§2.8), contrast ratios (§9), chart print degradation (§6.8), and the
 * state matrix feedback forms (§3.6/§4.6/§5.6/§6.6/§8.1/§8.3).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const SHOT_DIR = path.join(process.cwd(), 'docs', 'assets', 'v3-impl')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return result.stdout
}
function json(result, label) {
  return JSON.parse(ok(result, label))
}

function backdateTask(world, id, { done, updated, created }) {
  const db = new DatabaseSync(path.join(world.home, '.config', 'ptask', 'ptask.sqlite'))
  try {
    const row = db.prepare('SELECT task_json FROM tasks WHERE task_id = ?').get(id)
    assert.ok(row, `task row for ${id}`)
    const raw = JSON.parse(row.task_json)
    if (done) raw.doneAt = done
    if (updated) raw.updatedAt = updated
    if (created) raw.createdAt = created
    db.prepare('UPDATE tasks SET task_json = ?, updated_at = ? WHERE task_id = ?')
      .run(JSON.stringify(raw), updated || raw.updatedAt || null, id)
  } finally {
    db.close()
  }
}

function contrastRatio(fg, bg) {
  const lum = (rgb) => {
    const [r, g, b] = rgb.map((channel) => {
      const value = channel / 255
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const parse = (value) => {
    const match = String(value).match(/rgba?\(([^)]+)\)/)
    assert.ok(match, `rgb parse: ${value}`)
    return match[1].split(',').slice(0, 3).map((part) => Number(part))
  }
  const a = lum(parse(fg))
  const b = lum(parse(bg))
  const [hi, lo] = a > b ? [a, b] : [b, a]
  return (hi + 0.05) / (lo + 0.05)
}

const RICH = 'v3-states-rich'

async function buildRichWorld(world) {
  const root = await initProject(world, RICH)
  const created = json(runCli(world, root, ['milestone', 'create', '--name', '验收闭环', '--stages', '开发,质检,收口', '--by', 'tester', '--json']), 'milestone create')
  const milestoneCode = created.milestone.code
  const listed = json(runCli(world, root, ['milestone', 'list', '--json']), 'milestone list')
  const stages = Object.fromEntries(listed.stages.filter((stage) => stage.milestoneCode === milestoneCode).map((stage) => [stage.name, stage.code]))
  const create = (title, stageName) => json(runCli(world, root, ['create', '--title', title, '--priority', 'P1', '--stage', stages[stageName], '--by', 'tester', '--json']), `create ${title}`).task.id
  const done = (id, version, evidence) => {
    for (const args of [
      ['start', id, '--by', 'tester'],
      ['done', id, '--version', version, '--evidence', evidence, '--by', 'tester'],
    ]) ok(runCli(world, root, args), args.join(' '))
  }
  const tDone = create('已交付任务', '开发')
  const tDoing = create('推进中任务', '开发')
  const tBlocked = create('阻塞待拍板', '质检')
  const tStale = create('长期无写回', '质检')
  const tDone2 = create('今日交付', '质检')
  const tWrap = create('收口交付', '收口')
  ok(runCli(world, root, ['start', tDoing, '--by', 'tester']), 'start doing')
  ok(runCli(world, root, ['start', tBlocked, '--by', 'tester']), 'start blocked')
  ok(runCli(world, root, ['block', tBlocked, '--reason', '等上游收口【决策点：是否降级】【候选：降级｜继续】', '--waiting-on', 'boss', '--review-on', '2020-01-01', '--by', 'tester']), 'block')
  ok(runCli(world, root, ['start', tStale, '--by', 'tester']), 'start stale')
  done(tDone, 'v1.0.0', '已验证')
  done(tDone2, 'v1.0.1', '已验证')
  done(tWrap, 'v1.0.2', '已验证')
  const day = (offset) => new Date(Date.now() - offset * 24 * 3600 * 1000).toISOString()
  // createdAt must move with doneAt: the trend window anchors at the earliest
  // created instant of done tasks (a completion can never precede creation).
  backdateTask(world, tDone, { done: day(3), updated: day(3), created: day(4) })
  backdateTask(world, tWrap, { done: day(2), updated: day(2), created: day(3) })
  backdateTask(world, tStale, { updated: day(1.1) })
  return { root, milestoneCode, stages, tasks: { tDone, tDoing, tBlocked, tStale, tDone2, tWrap } }
}

test('P3 state matrix: five-state screenshots, first-view budget, contrast, print degradation', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await mkdir(SHOT_DIR, { recursive: true })
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const rich = await buildRichWorld(world)
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const config = await readRegistry(world)
    const [projectId] = Object.keys(config.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 1280, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1280, 900)
    const url = (hash) => `http://127.0.0.1:${port}/detail?id=${encodeURIComponent(projectId)}#${hash}`

    // ---- default state, four pages + task screenshots & first-view budget ----
    await page.goto(url('overview'))
    await page.screenshot(path.join(SHOT_DIR, 'overview-default.png'))
    const overviewFirstView = await page.evaluate(`(() => {
      const vh = window.innerHeight
      const inFirstView = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top < vh && r.bottom > 0 }
      const all = (selector) => Array.from(document.querySelectorAll(selector)).filter(inFirstView)
      const conclusion = all('.conclusion-card')
      const sections = all('.scope-section')
      const accent = all('*').filter((el) => getComputedStyle(el).borderLeftWidth === '3px')
      return {
        conclusion: conclusion.length,
        sections: sections.length,
        accentLeft: accent.length,
        conclusionTop: conclusion[0] ? Math.round(conclusion[0].getBoundingClientRect().top) : -1,
        g1: Boolean(document.querySelector('.g1-ring')),
        g2: document.querySelectorAll('.g2-row').length,
        g3: Boolean(document.querySelector('.g3-svg')),
        legend: document.querySelectorAll('.g1-legend__item').length,
      }
    })()`)
    assert.equal(overviewFirstView.g1, true, 'G1 donut rendered (replaces pbar+counts)')
    assert.equal(overviewFirstView.legend, 5, 'G1 legend keeps five entries')
    assert.ok(overviewFirstView.g2 >= 1, 'G2 bullet bars rendered')
    assert.equal(overviewFirstView.g3, true, 'G3 trend rendered (>=2 buckets in fixture)')
    assert.equal(overviewFirstView.conclusion, 1, 'exactly one conclusion card in first view')
    assert.ok(overviewFirstView.sections <= 2, 'first-view content modules <= 2 (conclusion + chart/list module; metrics subhead excluded)')
    assert.ok(overviewFirstView.accentLeft <= 1, 'same-weight accent cards <= 1 (§2.8)')
    assert.ok(overviewFirstView.conclusionTop >= 0 && overviewFirstView.conclusionTop < 900, 'conclusion card inside first viewport')

    // contrast: conclusion text / ctx meta / g1 legend count / g2 value vs surfaces
    const contrast = await page.evaluate(`(() => {
      const pick = (selector) => {
        const el = document.querySelector(selector)
        if (!el) return null
        const cs = getComputedStyle(el)
        let bgNode = el
        let bg = cs.backgroundColor
        while (bgNode && (bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent')) { bgNode = bgNode.parentElement; if (bgNode) bg = getComputedStyle(bgNode).backgroundColor }
        return { color: cs.color, bg }
      }
      return {
        conclusion: pick('.conclusion-card p') || pick('.conclusion-card'),
        ctx: pick('.ctx-meta') || pick('#context-nav'),
        legend: pick('.g1-legend__count'),
        g2: pick('.g2-value'),
        chip: pick('.status-badge, .chip'),
      }
    })()`)
    for (const [name, pair] of Object.entries(contrast)) {
      assert.ok(pair, `contrast probe for ${name}`)
      assert.ok(contrastRatio(pair.color, pair.bg) >= 4.5, `${name} contrast >= 4.5:1, got ${contrastRatio(pair.color, pair.bg).toFixed(2)} (${pair.color} on ${pair.bg})`)
    }

    await page.goto(url(`M-${String(rich.milestoneCode).replace(/^M-/, '')}`))
    await page.screenshot(path.join(SHOT_DIR, 'milestone-default.png'))
    await page.goto(url(`S-${String(rich.stages['质检']).replace(/^S-/, '')}`))
    await page.screenshot(path.join(SHOT_DIR, 'stage-default.png'))
    await page.goto(url(`${rich.tasks.tDone}`))
    await page.screenshot(path.join(SHOT_DIR, 'task-done-default.png'))
    await page.goto(url(`${rich.tasks.tBlocked}`))
    await page.screenshot(path.join(SHOT_DIR, 'task-blocked-default.png'))
    const taskFirstView = await page.evaluate(`(() => {
      const vh = window.innerHeight
      const inFirstView = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top < vh && r.bottom > 0 }
      const all = (selector) => Array.from(document.querySelectorAll(selector)).filter(inFirstView)
      return {
        conclusion: all('.conclusion-card').length,
        attention: all('.attention-section, #attention-section').length,
      }
    })()`)
    assert.equal(taskFirstView.conclusion, 1, 'task first view: exactly one conclusion card')
    assert.equal(taskFirstView.attention, 1, 'blocked task shows the attention row in first view (§3.3)')

    // ---- loading state: throttle the network, catch the skeleton ----
    await page.send('Network.enable')
    await page.send('Network.emulateNetworkConditions', { offline: false, latency: 2500, downloadThroughput: -1, uploadThroughput: -1 })
    await page.send('Page.navigate', { url: url('overview') })
    await sleep(600)
    const skeleton = await page.evaluate(`Boolean(document.querySelector('#loading:not([hidden]) .skel'))`)
    assert.equal(skeleton, true, 'loading state shows the static skeleton (§3.6)')
    await page.screenshot(path.join(SHOT_DIR, 'overview-loading.png'))
    await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })

    // ---- error state: unknown task id ----
    await page.goto(url('T-9999'))
    const errorVisible = await page.evaluate(`Boolean(document.querySelector('#error:not([hidden])'))`)
    assert.equal(errorVisible, true, 'error card visible for TASK_NOT_FOUND')
    const errorRetry = await page.evaluate(`Boolean(document.querySelector('#error-retry'))`)
    assert.equal(errorRetry, true, 'error card carries the retry control (§3.6)')
    await page.screenshot(path.join(SHOT_DIR, 'task-error.png'))

    // ---- print degradation: G1/G3 hidden, G2 value labels readable ----
    await page.goto(url('overview'))
    await page.send('Emulation.setEmulatedMedia', { media: 'print' })
    const printState = await page.evaluate(`(() => {
      // Visibility walks ancestors: print rules hide the .g1/.g3 wrappers.
      const shown = (selector) => {
        let node = document.querySelector(selector)
        if (!node) return false
        while (node) { if (getComputedStyle(node).display === 'none') return false; node = node.parentElement }
        return true
      }
      return { g1: shown('.g1-ring'), g3: shown('.g3-svg'), g2value: shown('.g2-value'), g2track: shown('.g2-track') }
    })()`)
    assert.equal(printState.g1, false, 'print hides G1 (§6.8)')
    assert.equal(printState.g3, false, 'print hides G3 (§6.8)')
    assert.equal(printState.g2value, true, 'print keeps G2 value labels as a text list (§6.8)')
    assert.equal(printState.g2track, false, 'print hides G2 tracks (§6.8)')
    await page.screenshot(path.join(SHOT_DIR, 'overview-print.png'))
    await page.send('Emulation.setEmulatedMedia', { media: '' })

    // ---- permission-restricted: service unreachable renders the error card with recovery copy ----
    await started.close()
    started = null
    await page.goto(url('overview'))
    await page.waitFor(`Boolean(document.querySelector('#error:not([hidden])'))`, { label: 'error card after service stop' })
    const permissionCopy = await page.evaluate(`(document.querySelector('#error-message')?.textContent || '') + (document.querySelector('#error-hint')?.textContent || '')`)
    assert.ok(permissionCopy.length > 0, 'permission/unreachable state explains the cause and recovery')
    await page.screenshot(path.join(SHOT_DIR, 'overview-permission.png'))
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})

test('P3 empty-data state: overview without milestones and stage without tasks degrade per §8.3', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await mkdir(SHOT_DIR, { recursive: true })
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'v3-states-empty')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const config = await readRegistry(world)
    const [projectId] = Object.keys(config.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 1280, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1280, 900)

    await page.goto(`http://127.0.0.1:${port}/detail?id=${encodeURIComponent(projectId)}#overview`)
    await page.screenshot(path.join(SHOT_DIR, 'overview-empty.png'))
    const emptyOverview = await page.evaluate(`(() => {
      const text = document.body.innerText
      return {
        neutral: text.includes('还没有') || text.includes('还没有里程碑'),
        mutedRing: Boolean(document.querySelector('.g1-ring')),
        g3: Boolean(document.querySelector('.g3-svg')),
      }
    })()`)
    assert.ok(emptyOverview.neutral, 'empty overview uses the neutral narrative, not the green healthy copy (§8.3)')
    assert.equal(emptyOverview.g3, false, 'trend hidden without data (§8.3)')

    // stage without tasks: sibling list + empty slot
    const created = json(runCli(world, root, ['milestone', 'create', '--name', '空阶段', '--stages', '空', '--by', 'tester', '--json']), 'milestone create')
    const stageCode = json(runCli(world, root, ['milestone', 'list', '--json']), 'milestone list').stages.find((stage) => stage.milestoneCode === created.milestone.code).code
    await page.goto(`http://127.0.0.1:${port}/detail?id=${encodeURIComponent(projectId)}#S-${stageCode.replace(/^S-/, '')}`)
    await page.screenshot(path.join(SHOT_DIR, 'stage-empty.png'))
    const emptyStage = await page.evaluate(`(() => {
      const text = document.body.innerText
      return { empty: text.includes('还没有任务'), remain: (document.querySelector('.hero-remain')?.textContent || '') }
    })()`)
    assert.ok(emptyStage.empty, 'stage without tasks shows the empty slot with guidance (§8.3)')
    assert.ok(emptyStage.remain.includes('还没有任务'), 'remaining line degrades to 还没有任务 (§8.3)')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})