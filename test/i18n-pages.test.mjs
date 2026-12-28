import test from 'node:test'
import assert from 'node:assert/strict'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: an en locale switches page chrome to English while task data stays verbatim', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'i18n-pages')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    run(['version', 'create', 'v1.0.0', '--name', '英文界面验收', '--description', '目标/范围/验收口径', '--activate'], 'create version')
    const milestone = run(['milestone', 'create', '--name', '英文界面验证', '--description', '英文界面验收', '--deliverable', '可验收交付物'], 'create milestone').milestone
    const taskId = run(['create', '--title', '交付界面文案验证', '--priority', 'P2', '--milestone', milestone.code]).task.id
    run(['start', taskId], 'start task')
    run(['note', 'decision', taskId, '采用英文 chrome 与中文数据并存的验收口径'], 'note decision')

    process.env.PTASK_DB_PATH = `${world.home}/.config/ptask/ptask.sqlite`
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 760, height: 900, language: 'en-US' })

    const progress = await browser.newPage()
    await progress.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}`)
    await progress.waitFor("document.body.innerText.includes('In progress')", { label: 'progress chrome in English' })
    const progressView = await progress.evaluate(`(() => {
      const text = document.body.innerText;
      return {
        title: document.documentElement.lang,
        docTitle: document.title,
        en: ['Doing now', 'Version', 'Recently completed', 'Latest progress'].every((word) => text.includes(word)),
        zhChrome: ['里程碑', '现在怎么样？', '进行中', '待开始', '阻塞', '已完成'].filter((word) => text.includes(word)),
        dataVerbatim: text.includes('交付界面文案验证'),
      };
    })()`)
    assert.equal(progressView.title, 'en', 'html lang follows the detected locale')
    assert.match(progressView.docTitle, /^Project progress · /)
    assert.equal(progressView.en, true, 'progress section chrome renders in English')
    assert.deepEqual(progressView.zhChrome, [], 'no Chinese chrome copy remains under an en locale')
    assert.equal(progressView.dataVerbatim, true, 'task titles stay verbatim under an en locale (decisions moved off the progress page)')
    await progress.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=progress`)
    await progress.waitFor("document.querySelector('.sec-overview-dashboard')", { label: 'current version cockpit in en' })
    const progressEn = await progress.evaluate(`(() => {
      const text = document.body.innerText;
      return {
        hasVersion: text.includes('Version'),
        zh: ['里程碑', '发版就绪度', '燃尽图', '剩余任务数', '待处理与风险', '进入版本页'].filter((word) => text.includes(word)),
        hasBurndown: text.includes('Burndown'),
        statusCard: document.querySelectorAll('.ov-card--status, .ov-status, .g1-ring').length,
      };
    })()`)
    assert.equal(progressEn.hasVersion, true, 'version progress chrome renders in English on the cockpit overview')
    assert.deepEqual(progressEn.zh, [], 'the cockpit cards are fully localized under an en locale')
    assert.equal(progressEn.hasBurndown, true, 'the burndown card renders in English')
    assert.equal(progressEn.statusCard, 0, 'the task mix card is removed from the cockpit')

    const detail = await browser.newPage()
    await detail.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}#${taskId}`)
    await detail.waitFor("document.body.innerText.includes('Key decisions')", { label: 'detail chrome in English' })
    const detailView = await detail.evaluate(`(() => {
      const text = document.body.innerText;
      return {
        title: document.documentElement.lang,
        // P1：侧栏「任务概览」已删除；en chrome 断言改用任务页恒在且不被
        // text-transform 改写的文案（eyebrow 在 innerText 中会被大写化，不作断言）。
        en: ['Owner', 'Key decisions', 'Last write-back'].every((word) => text.includes(word)),
        // P2：独立验收卡已并入结论卡脚；验收脚 toggle 标签属于 en chrome
        // （applyStaticI18n 翻译全部 data-i18n 节点，含折叠隐藏态）。
        acceptanceToggle: document.querySelector('#acceptance-toggle .acceptance-toggle__label')?.textContent || '',
        badge: document.getElementById('status-badge')?.textContent || '',
        // Server-generated narrative (conclusion question/body) stays verbatim
        // until host-side projection i18n lands; page chrome must still be en.
        zhChrome: ['负责人', '任务概览', '关键决策', '验收结果', '需要关注', '关联图谱', '任务目标', '最近进展'].filter((word) => text.includes(word)),
        dataVerbatim: text.includes('交付界面文案验证'),
        conclusion: document.getElementById('conclusion')?.textContent || '',
        conclusionHeading: document.getElementById('conclusion-heading')?.textContent || '',
      };
    })()`)
    assert.equal(detailView.title, 'en', 'html lang follows the detected locale')
    assert.equal(detailView.conclusionHeading, 'What are you working on?', 'the server conclusion question localizes with the request language')
    assert.match(detailView.conclusion, /^Status is in progress/, 'the localized lead starts with the status without repeating the H1 title')
    assert.equal(detailView.en, true, 'detail section chrome renders in English')
    assert.equal(detailView.acceptanceToggle, 'Remaining acceptance records', 'the acceptance fold toggle translates under an en locale even while folded away')
    assert.equal(detailView.badge, 'In progress', 'the status badge prefers the client enum under an en locale')
    assert.deepEqual(detailView.zhChrome, [], 'no Chinese chrome copy remains on the detail page')
    assert.equal(detailView.dataVerbatim, true, 'task data stays verbatim under an en locale')
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
