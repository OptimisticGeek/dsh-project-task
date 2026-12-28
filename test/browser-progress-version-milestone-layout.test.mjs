/**
 * Version page milestone list: fixed state order (doing → partial → blocked →
 * open → done), right-aligned icon actions with concise tooltips, and
 * expanding a milestone reveals all tasks and document text at once.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('real browser: milestones sort doing → partial → blocked → open → done with fixed icon controls and one-click full expansion', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-milestone-order')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const projectId = Object.keys((await readRegistry(world)).projects)[0]
    run(['version', 'create', 'v0.1.0', '--name', '里程碑排序', '--description', '验证里程碑固定排序与按钮布局', '--activate'], 'create version')
    const createMs = (name) =>
      run(['milestone', 'create', '--name', name, '--description', `${name}的目标`, '--deliverable', `${name}的交付物`, '--criteria', '标准一,标准二'], `create ${name}`).milestone
    // Deliberately create in reverse of the expected display order.
    const doneMs = createMs('已完成里程碑')
    const openMs = createMs('待开始里程碑')
    const blockedMs = createMs('阻塞中里程碑')
    const partialMs = createMs('部分完成里程碑')
    const doingMs = createMs('进行中里程碑')
    const createTask = (title, ms) => run(['create', '--title', title, '--priority', 'P1', '--milestone', ms.code], `create ${title}`).task
    const finish = (task) => {
      run(['start', task.id], `start ${task.id}`)
      run(['done', task.id, '--version', 'v0.1.0', '--evidence', '已验证交付'], `done ${task.id}`)
    }
    finish(createTask('已完成任务', doneMs))
    const blockedTask = createTask('阻塞任务', blockedMs)
    run(['start', blockedTask.id], 'start blocked')
    run(['block', blockedTask.id, '--reason', '等待外部确认'], 'block blocked')
    const partialDone = createTask('部分完成任务一', partialMs)
    finish(partialDone)
    createTask('部分完成任务二未开始', partialMs)
    const doingTask = createTask('进行中任务', doingMs)
    run(['start', doingTask.id], 'start doing')

    const versionsDir = path.join(root, 'docs', 'versions')
    await mkdir(versionsDir, { recursive: true })
    await writeFile(path.join(versionsDir, `v0.1.0_${partialMs.code}.md`), `# ${partialMs.code} 部分完成文档\n\n## 关键变更\n\n- 展开里程碑即可直接看到完整文档正文\n`, 'utf8')

    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 1024, height: 1200, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(1024, 1200)
    await page.goto(`${origin}/progress?id=${encodeURIComponent(projectId)}&view=versions`)
    await page.waitFor("document.querySelectorAll('.ver-ms').length === 6", { label: 'six milestones rendered (5 + auto default)' })

    const inspect = `(() => {
      const rows = [...document.querySelectorAll('.ver-ms')];
      return rows.map((row) => {
        const nameRow = row.querySelector('.ver-ms__name-row');
        const actions = row.querySelector('.ver-ms__actions');
        const link = row.querySelector('.ver-ms__name');
        const toggle = row.querySelector('.ver-ms__toggle');
        const docBtn = row.querySelector('.ver-ms__doc-btn');
        const r = (node) => { const box = node?.getBoundingClientRect(); return box ? { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom), width: Math.round(box.width), height: Math.round(box.height) } : null };
        return {
          name: link?.textContent || '',
          state: row.querySelector('.ver-ms__state')?.textContent || '',
          cls: row.className,
          nameRow: r(nameRow), link: r(link), actions: r(actions), toggle: r(toggle), docBtn: r(docBtn),
          toggleIcon: toggle?.textContent || '',
          toggleTitle: toggle?.getAttribute('title') || '',
          toggleAria: toggle?.getAttribute('aria-label') || '',
          docIcon: docBtn?.textContent || '',
          docTitle: docBtn?.getAttribute('title') || '',
          docAria: docBtn?.getAttribute('aria-label') || '',
          bodyHidden: row.querySelector('.ver-ms__body')?.hidden,
          taskCount: row.querySelectorAll('.ver-ms__tasks .ver-task').length,
          docBodies: [...row.querySelectorAll('.ver-ms__docs .sv-body')].map((body) => ({ hidden: body.hidden, text: body.innerText.replace(/\\s+/g, ' ').trim() })),
          docToggles: row.querySelectorAll('.ver-ms__docs .sv-toggle').length,
        };
      });
    })()`
    let view = await page.evaluate(inspect)
    const named = view.filter((row) => row.name !== '默认里程碑 默认里程碑')
    // Ignore the auto default milestone when asserting the five fixture milestones.
    const fixtureRows = named.filter((row) => [doneMs, openMs, blockedMs, partialMs, doingMs].some((m) => row.name.startsWith(m.code)))
    assert.deepEqual(fixtureRows.map((row) => row.name.split(' ')[0]), [doingMs.code, partialMs.code, blockedMs.code, openMs.code, doneMs.code], 'fixed state order: doing → partial → blocked → open → done')
    assert.deepEqual(fixtureRows.map((row) => row.state), ['进行中', '部分完成', '阻塞中', '待开始', '已完成'])
    for (const row of fixtureRows) {
      assert.equal(row.toggleIcon, '▸', 'collapse toggle uses a chevron icon')
      assert.equal(row.toggleTitle, '展开任务与文档')
      assert.equal(row.toggleAria, '展开任务与文档')
      assert.equal(row.docIcon, '✎', 'update-doc button uses an edit icon')
      assert.equal(row.docTitle, '更新文档（在 ⚡ 预填指令）')
      assert.equal(row.docAria, '更新文档')
      assert.equal(row.toggle.width, 28)
      assert.equal(row.toggle.height, 28)
      assert.equal(row.docBtn.width, 28)
      assert.equal(row.docBtn.height, 28)
      assert.ok(row.actions.right <= row.nameRow.right + 1 && row.actions.right >= row.nameRow.right - 12, 'actions sit flush right inside the milestone header')
      assert.ok(row.actions.left >= row.link.right - 1, 'actions never overlap the milestone name/state on the line')
      assert.ok(row.actions.top >= row.nameRow.top - 1 && row.actions.bottom <= row.nameRow.bottom + 1, 'actions stay aligned within the header row')
      assert.equal(row.docBtn.right, row.actions.right)
      assert.ok(row.toggle.right <= row.docBtn.left, 'toggle sits left of the edit button without overlap')
    }

    // Expand the partial milestone: all tasks and full document text appear immediately.
    await page.evaluate(`(() => {
      const row = [...document.querySelectorAll('.ver-ms')].find((item) => item.querySelector('.ver-ms__name')?.textContent.startsWith(${JSON.stringify(partialMs.code)}));
      row.querySelector('.ver-ms__toggle').click();
    })()`)
    await page.waitFor(`(() => {
      const row = [...document.querySelectorAll('.ver-ms')].find((item) => item.querySelector('.ver-ms__name')?.textContent.startsWith(${JSON.stringify(partialMs.code)}));
      return row && row.querySelector('.ver-ms__body').hidden === false;
    })()`, { label: 'partial milestone expanded' })
    view = await page.evaluate(inspect)
    const partialRow = view.find((row) => row.name.startsWith(partialMs.code))
    assert.equal(partialRow.taskCount, 2, 'all related tasks render without a second expand button')
    assert.equal(partialRow.docToggles, 0, 'inline milestone documents have no second expand button')
    assert.deepEqual(partialRow.docBodies.map((body) => body.hidden), [false])
    assert.match(partialRow.docBodies[0].text, /展开里程碑即可直接看到完整文档正文/)
    assert.equal(partialRow.toggleIcon, '▾')
    assert.equal(partialRow.toggleTitle, '收起任务与文档')

    // Narrow layout keeps the header controls inside the card without overflow.
    for (const width of [390, 688]) {
      await page.setViewport(width, 1100)
      await new Promise((resolve) => setTimeout(resolve, 140))
      const narrow = await page.evaluate(`(() => {
        const rows = [...document.querySelectorAll('.ver-ms')];
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        const actionsInside = rows.every((row) => {
          const rowBox = row.getBoundingClientRect();
          const actions = row.querySelector('.ver-ms__actions').getBoundingClientRect();
          return actions.left >= rowBox.left - 1 && actions.right <= rowBox.right + 1;
        });
        const noOverlap = rows.every((row) => {
          const actions = row.querySelector('.ver-ms__actions').getBoundingClientRect();
          const state = row.querySelector('.ver-ms__state').getBoundingClientRect();
          return actions.left >= state.right - 1 || actions.top >= state.bottom - 1;
        });
        const toggleTitle = rows[0].querySelector('.ver-ms__toggle').getAttribute('title');
        return { overflow, actionsInside, noOverlap, toggleTitle };
      })()`)
      assert.ok(narrow.overflow <= 0, `${width}px: no horizontal overflow`)
      assert.equal(narrow.actionsInside, true, `${width}px: action icons stay inside each milestone card`)
      assert.equal(narrow.noOverlap, true, `${width}px: action icons never cover the milestone state`)
      assert.equal(narrow.toggleTitle, '展开任务与文档')
    }
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (started) await started.close().catch(() => {})
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
