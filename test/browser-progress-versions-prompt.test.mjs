/**
 * Prompt configuration moved out of the progress page and into DSH plugin
 * settings: even when a custom prompt is saved, the 版本 tab shows no prompt
 * region/content or prompt-file hint.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { saveStoredVersionPrompt, resolveVersionNotesPrompt } from '../lib/version-notes.js'
import { configFor } from '../lib/config.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: the 版本 tab never shows the generation prompt, even when a custom prompt is configured', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  const previousPromptStore = process.env.PTASK_VERSION_PROMPT_PATH
  try {
    const root = await initProject(world, 'browser-progress-prompt-hidden')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    process.env.PTASK_VERSION_PROMPT_PATH = path.join(world.home, '.config', 'ptask', 'version-notes-prompt.json')
    const projectId = Object.keys((await readRegistry(world)).projects)[0]
    run(['version', 'create', 'v0.1.0', '--name', '提示词配置版本', '--description', '验证版本说明提示词不再显示在页面上', '--activate'], 'create version')
    const ms = run(['milestone', 'create', '--name', '提示词验收', '--description', '提示词配置生效', '--deliverable', '可验证的提示词配置'], 'create milestone').milestone
    const task = run(['create', '--title', '验证提示词配置', '--priority', 'P1', '--milestone', ms.code], 'create task').task
    run(['start', task.id], 'start task')

    // A saved custom prompt takes effect for the prompt feature (CLI/backend),
    // but the read-only progress page never renders it or a prompt region.
    const customPrompt = '# 团队自定义提示词\n\n只写一句话结论和三点重点。\n'
    saveStoredVersionPrompt(customPrompt, { PTASK_VERSION_PROMPT_PATH: process.env.PTASK_VERSION_PROMPT_PATH })
    const resolved = resolveVersionNotesPrompt(root, configFor(root))
    assert.equal(resolved.source, 'settings')
    assert.equal(resolved.content, customPrompt.trim())

    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    const api = await (await fetch(`${origin}/api/progress?id=${encodeURIComponent(projectId)}`)).json()
    assert.equal('notesPrompt' in api, false, 'the progress API no longer sends prompt content to the page')

    browser = await launchBrowser({ width: 1024, height: 1100, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1024, 1100)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=versions`)
    await page.waitFor("document.querySelector('#versionDetail .ver-notes')", { label: 'versions tab rendered' })
    const view = await page.evaluate(`(() => ({
      promptBlocks: document.querySelectorAll('.ver-prompt').length,
      promptSummary: document.querySelectorAll('.ver-prompt__summary').length,
      notes: document.querySelector('.ver-notes')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      detail: document.getElementById('versionDetail')?.innerText || '',
      html: document.getElementById('versionDetail')?.innerHTML || '',
    }))()`)
    assert.equal(view.promptBlocks, 0, 'no prompt region is rendered')
    assert.equal(view.promptSummary, 0)
    assert.equal(view.notes.includes('生成提示词'), false)
    assert.equal(view.notes.includes('只写一句话结论'), false, 'custom prompt content is not shown on the page')
    assert.equal(view.detail.includes('团队自定义提示词'), false)
    assert.equal(view.html.includes('version-notes-prompt'), false, 'no prompt file path or config hint is rendered')
    assert.match(view.notes, /本版本还没有版本说明/)
    assert.match(view.notes, /交付后对照预期目标写实际结果/)
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    if (previousPromptStore === undefined) delete process.env.PTASK_VERSION_PROMPT_PATH
    else process.env.PTASK_VERSION_PROMPT_PATH = previousPromptStore
    await cleanupWorld(world)
  }
})
