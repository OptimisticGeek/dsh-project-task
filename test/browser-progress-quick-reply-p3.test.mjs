/**
 * T-0381 (R20): phase-3 quick-reply additions on the progress page.
 * Verifies in a real browser: the history-reference group (similar past
 * replies + frequent replies) for blocked tasks, the pinned 「我的常用」
 * templates from BOSS-TEMPLATES.md, the read-only parse preview for task-id
 * instructions, id suggestions while typing, and milestone-dedicated chips.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('real browser: history reference, pinned templates, parse preview, suggestions, milestone chips', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-quick-reply-p3')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    assert.equal(runCli(world, root, ['version', 'create', 'v1.0.0', '--name', '快捷回复验收', '--description', '目标/范围/验收口径', '--activate', '--by', 'tester']).status, 0)
    const milestone = JSON.parse(runCli(world, root, ['milestone', 'create', '--name', '快捷回复', '--description', '快捷回复验收', '--deliverable', '可验收交付物', '--by', 'tester', '--json']).stdout).milestone

    // Past task with a recorded decision — corpus material for similar cases.
    const past = JSON.parse(runCli(world, root, ['create', '--title', '接口方案二改造实施', '--milestone', milestone.code, '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', past]).status, 0)
    assert.equal(runCli(world, root, ['note', 'decision', past, '同意按方案二（加字段）推进']).status, 0)
    assert.equal(runCli(world, root, ['done', past, '--evidence', 'Fixture: decision recorded', '--version', 't-fixture']).status, 0)

    // Blocked task with marker-laden reason — similar-case matching target.
    const blocked = JSON.parse(runCli(world, root, ['create', '--title', '接口方案待拍板', '--milestone', milestone.code, '--json']).stdout).task.id
    assert.equal(runCli(world, root, ['start', blocked]).status, 0)
    assert.equal(runCli(world, root, ['block', blocked, '--reason', '等老板拍板接口方案【决策点：接口方案怎么走】【候选：加字段｜新端点】【推荐：A】']).status, 0)

    // Boss instruction history: the same short reply twice → a frequent reply.
    await writeFile(path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md'), `任务 ${past}：允许\n任务 ${past}：允许\n`, 'utf8')
    // Pinned templates file (H6 file tier): headings/comments stripped, list markers kept.
    await writeFile(path.join(root, 'docs', 'ptask', 'BOSS-TEMPLATES.md'), '# 我的固定指令\n\n先同步最新进展再决定\n- 按推荐办\n', 'utf8')

    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    browser = await launchBrowser({ width: 900, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(900, 900)
    await page.goto(`http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}`)
    await page.waitFor("document.querySelector('.boss-write-fab')", { label: 'write fab rendered' })

    // Open the composer, blocked type, select the blocked task.
    await page.click('.boss-write-fab')
    await page.waitFor("document.querySelector('.boss-write-panel:not([hidden])')", { label: 'composer open' })
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[0].value = 'blocked';
      sels[0].dispatchEvent(new Event('change'));
    })()`)
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[1].value = ${JSON.stringify(blocked)};
      sels[1].dispatchEvent(new Event('change'));
    })()`)

    // R18 marker chips still render alongside the new history group.
    const markerChips = await page.evaluate(`Array.from(document.querySelectorAll('.boss-write-panel .boss-write-preset')).map((el) => el.textContent)`)
    assert.ok(markerChips.some((text) => text.includes('按推荐 · 方案 A')), 'marker decision chips intact')

    // History reference: similar past replies (citing the past task) + the
    // frequent reply (used twice).
    const histVisible = await page.evaluate(`(() => { const r = document.querySelector('.boss-write-history'); return r ? !r.hidden : null })()`)
    assert.equal(histVisible, true, 'history-reference row visible for a blocked task with corpus material')
    const histText = await page.evaluate(`document.querySelector('.boss-write-history').textContent`)
    assert.ok(histText.includes(past), 'similar case cites the past task id')
    assert.ok(histText.includes('允许'), 'history includes the past reply text')
    assert.ok(histText.includes('历史参考'), 'history group labeled')
    // Clicking the frequent-reply chip fills the id-prefixed instruction.
    await page.evaluate(`(() => {
      const chips = Array.from(document.querySelectorAll('.boss-write-history .boss-write-preset'));
      const target = chips.find((el) => el.textContent === '允许');
      target.click();
    })()`)
    const histFilled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(histFilled, new RegExp(`^阻塞项 ${blocked}：允许`), 'frequent-reply chip fills the instruction')

    // Pinned templates (H6): labeled group, filled VERBATIM (no type/id prefix).
    const tplVisible = await page.evaluate(`(() => { const r = document.querySelector('.boss-write-templates'); return r ? !r.hidden : null })()`)
    assert.equal(tplVisible, true, 'pinned templates row visible')
    const tplText = await page.evaluate(`document.querySelector('.boss-write-templates').textContent`)
    assert.ok(tplText.includes('我的常用'), 'templates group labeled')
    assert.ok(!tplText.includes('我的固定指令'), 'file heading not rendered as a chip')
    await page.evaluate(`(() => {
      const chips = Array.from(document.querySelectorAll('.boss-write-templates .boss-write-preset'));
      const target = chips.find((el) => el.textContent === '按推荐办');
      target.click();
    })()`)
    const tplFilled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.equal(tplFilled, '按推荐办', 'template fills verbatim (the boss\'s own wording)')

    // Parse preview (F): approve / hold / generic / hidden. PREVIEW ONLY.
    const setAndRead = async (value) => page.evaluate(`(() => {
      const ta = document.querySelector('.boss-write-text');
      ta.value = ${JSON.stringify(value)};
      ta.dispatchEvent(new Event('input'));
      const row = document.querySelector('.boss-write-parse');
      return { visible: !row.hidden, text: row.textContent };
    })()`)
    const approvePreview = await setAndRead(`任务 ${past}：允许`)
    assert.equal(approvePreview.visible, true)
    assert.match(approvePreview.text, /识别：同意该任务方案/, 'approve pattern recognized')
    const holdPreview = await setAndRead(`任务 ${past}：挂起`)
    assert.match(holdPreview.text, /识别：挂起该任务/, 'hold pattern recognized')
    const emptyPreview = await setAndRead('')
    assert.equal(emptyPreview.visible, false, 'preview hidden without a task id')

    // Id suggestions (H5): typing a T- prefix offers task ids; clicking completes.
    // A partial id shows suggestions but NOT the parse preview (the preview
    // recognizes complete T-xxxx references only — mid-typing stays silent).
    const suggestState = await setAndRead('T-0')
    assert.equal(suggestState.visible, false, 'preview stays hidden for a partial id')
    const suggestVisible = await page.evaluate(`(() => { const r = document.querySelector('.boss-write-suggestrow'); return r ? !r.hidden : null })()`)
    assert.equal(suggestVisible, true, 'suggestion row visible while typing an id prefix')
    const suggestTexts = await page.evaluate(`Array.from(document.querySelectorAll('.boss-write-suggestrow .boss-write-preset')).map((el) => el.textContent)`)
    assert.ok(suggestTexts.some((text) => text.startsWith(past)), 'suggestions include the past task id')
    await page.evaluate(`(() => {
      const chips = Array.from(document.querySelectorAll('.boss-write-suggestrow .boss-write-preset'));
      const target = chips.find((el) => el.textContent.startsWith(${JSON.stringify(past)}));
      target.click();
    })()`)
    const completed = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.equal(completed, past, 'clicking a suggestion completes the trailing token into the full id')

    // Milestone chips (H4): select a milestone → dedicated chips; 暂缓 fills.
    await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      sels[0].value = 'milestone';
      sels[0].dispatchEvent(new Event('change'));
    })()`)
    const milestoneCode = await page.evaluate(`(() => {
      const sels = document.querySelectorAll('.boss-write-panel select');
      const option = sels[1].options[1];
      sels[1].value = option.value;
      sels[1].dispatchEvent(new Event('change'));
      return option.value;
    })()`)
    assert.ok(milestoneCode, 'a milestone object exists to select')
    const msChips = await page.evaluate(`Array.from(document.querySelectorAll('.boss-write-panel .boss-write-preset')).map((el) => el.textContent)`)
    assert.ok(msChips.includes('验收里程碑'), 'milestone acceptance chip')
    assert.ok(msChips.includes('汇报剩余与风险'), 'milestone remainder chip')
    assert.ok(msChips.includes('暂缓'), 'milestone hold chip')
    await page.evaluate(`(() => {
      const chips = Array.from(document.querySelectorAll('.boss-write-panel .boss-write-preset'));
      const target = chips.find((el) => el.textContent === '暂缓');
      target.click();
    })()`)
    const msFilled = await page.evaluate(`document.querySelector('.boss-write-text').value`)
    assert.match(msFilled, new RegExp(`^里程碑 ${milestoneCode}：暂缓`), 'milestone hold chip fills the id-prefixed instruction')

    // History group hides for non-blocked types (blocked-only by design).
    const histHiddenForMilestone = await page.evaluate(`(() => { const r = document.querySelector('.boss-write-history'); return r ? r.hidden : null })()`)
    assert.equal(histHiddenForMilestone, true, 'history reference is blocked-type only')
    await sleep(200)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
