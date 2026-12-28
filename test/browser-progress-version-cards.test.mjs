import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { orgStoreFor } from '../lib/org.js'
import { normalizeConfig } from '../lib/config.js'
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

// 发版卡片验收：
// - 每张卡片显示发版日期（YYYY-MM-DD；未发版显示未发版，缺失发版时间提示未记录）；
// - 卡片按发版时间倒序排列，最新发版在最前（当前版本仍置顶）；
// - 版本数 >= 3 时改为固定卡片宽度/间距的横向滑动条，提供左右切换按钮与滑动提示，
//   不挤压卡片、内容换行完整可读，轮询刷新后保留滚动位置。
test('real browser: version cards show release dates newest-first and switch to a horizontal snap scroller with three or more versions', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  const world = await makeWorld()
  let started = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, 'browser-progress-version-cards')
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const run = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    const projectId = Object.keys((await readRegistry(world)).projects)[0]
    const longName = '进度页信息架构优化与发版卡片展示体验完善'
    run(['version', 'create', 'v0.1.0', '--name', '基线版本', '--description', '基线版本：目标/范围/验收口径', '--activate'], 'create v0.1.0')
    const milestone = run(['milestone', 'create', '--name', '基线交付', '--version', 'v0.1.0', '--description', '基线交付目标', '--deliverable', '基线交付物'], 'create milestone').milestone
    const taskId = run(['create', '--title', '基线任务', '--priority', 'P1', '--milestone', milestone.code], 'create task').task.id
    run(['start', taskId], 'start task')
    run(['done', taskId, '--version', 'v0.1.0', '--evidence', '基线任务验收通过'], 'done task')
    run(['version', 'create', 'v0.2.0', '--name', '任务模式效率与集成优化', '--description', '任务模式效率：目标/范围/验收口径'], 'create v0.2.0')
    run(['version', 'create', 'v0.3.0', '--name', longName, '--description', '进度页优化：目标/范围/验收口径'], 'create v0.3.0')
    run(['version', 'create', 'v0.4.0', '--name', '发版卡片验收', '--description', '发版卡片：目标/范围/验收口径'], 'create v0.4.0')

    // Deliberately assign release timestamps so that release order differs from
    // creation order and from version-code order (v0.2.0 is newer than v0.3.0).
    await orgStoreFor(root, CONFIG).mutate('version_cards_dates', 'tester', (org) => {
      const set = (code, patch) => Object.assign(org.versions.find((entry) => entry.code === code), patch)
      set('v0.1.0', { status: 'released', activatedAt: '2025-12-01T04:00:00.000Z', releasedAt: '2026-01-10T04:00:00.000Z' })
      set('v0.2.0', { status: 'released', activatedAt: '2026-02-01T04:00:00.000Z', releasedAt: '2026-03-15T04:00:00.000Z' })
      set('v0.3.0', { status: 'released', activatedAt: '2026-02-10T04:00:00.000Z', releasedAt: '2026-02-20T04:00:00.000Z' })
      set('v0.4.0', { status: 'released', activatedAt: '2026-03-20T04:00:00.000Z', releasedAt: '2026-04-05T04:00:00.000Z' })
      return { changed: ['v0.1.0', 'v0.2.0', 'v0.3.0', 'v0.4.0'] }
    })

    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })
    const url = `http://127.0.0.1:${port}/progress?id=${encodeURIComponent(projectId)}&view=versions`
    browser = await launchBrowser({ width: 653, height: 900, language: 'zh-CN' })
    const page = await browser.newPage()
    await page.setViewport(653, 900)
    await page.goto(url)
    await page.waitFor("document.querySelectorAll('.ver-item').length === 4 && document.querySelector('.ver-list--scroll')", { label: 'four version cards in scroll mode' })

    const read = () => page.evaluate(`(() => {
      const list = document.querySelector('.ver-list');
      const items = [...document.querySelectorAll('.ver-item')];
      const rects = items.map((el) => el.getBoundingClientRect());
      const listRect = list ? list.getBoundingClientRect() : null;
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        layoutCls: document.querySelector('.ver-layout')?.className || '',
        listCls: list?.className || '',
        listStyle: list ? {
          overflowX: getComputedStyle(list).overflowX,
          snap: getComputedStyle(list).scrollSnapType,
          gap: getComputedStyle(list).columnGap || getComputedStyle(list).gap,
        } : null,
        listRect: listRect ? {
          left: Math.round(listRect.left), right: Math.round(listRect.right),
          width: Math.round(listRect.width), clientWidth: list.clientWidth,
          scrollWidth: list.scrollWidth, scrollLeft: Math.round(list.scrollLeft),
        } : null,
        items: items.map((el) => {
          const name = el.querySelector('.ver-item__name');
          const meta = el.querySelector('.ver-item__meta');
          const date = el.querySelector('.ver-item__date');
          const time = date?.querySelector('time');
          const rect = el.getBoundingClientRect();
          return {
            code: el.dataset.versionCode || '',
            cls: el.className,
            selected: el.classList.contains('is-selected'),
            pressed: el.getAttribute('aria-pressed'),
            dateText: (date?.innerText || '').replace(/\\s+/g, ' ').trim(),
            dateTime: time?.getAttribute('datetime') || '',
            dateTitle: time?.getAttribute('title') || '',
            name: name?.textContent || '',
            nameWhiteSpace: name ? getComputedStyle(name).whiteSpace : '',
            text: el.innerText.replace(/\\s+/g, ' ').trim(),
            width: Math.round(rect.width * 10) / 10,
            height: Math.round(rect.height * 10) / 10,
            cardOverflow: el.scrollWidth - el.clientWidth,
            nameOverflow: name ? name.scrollWidth - name.clientWidth : 0,
            metaOverflow: meta ? meta.scrollWidth - meta.clientWidth : 0,
            dateOverflow: date ? date.scrollWidth - date.clientWidth : 0,
          };
        }),
        gaps: rects.slice(1).map((rect, index) => Math.round((rect.left - rects[index].right) * 10) / 10),
        nav: {
          hidden: document.querySelector('.ver-scroll-nav')?.hidden,
          prevDisabled: document.querySelector('.ver-scroll-btn--prev')?.disabled,
          nextDisabled: document.querySelector('.ver-scroll-btn--next')?.disabled,
          prevLabel: document.querySelector('.ver-scroll-btn--prev')?.getAttribute('aria-label') || '',
          nextLabel: document.querySelector('.ver-scroll-btn--next')?.getAttribute('aria-label') || '',
        },
        hint: {
          hidden: document.querySelector('.ver-swipe-hint')?.hidden,
          text: document.querySelector('.ver-swipe-hint')?.textContent || '',
        },
        detailCode: document.getElementById('versionDetailCode')?.textContent || '',
        selectedCode: document.querySelector('.ver-item.is-selected')?.dataset.versionCode || '',
      };
    })()`)
    const expectedOrder = ['v0.4.0', 'v0.2.0', 'v0.3.0', 'v0.1.0']
    const expectedDates = { 'v0.4.0': '2026-04-05', 'v0.2.0': '2026-03-15', 'v0.3.0': '2026-02-20', 'v0.1.0': '2026-01-10' }
    const expectedIso = { 'v0.4.0': '2026-04-05', 'v0.2.0': '2026-03-15', 'v0.3.0': '2026-02-20', 'v0.1.0': '2026-01-10' }

    let view = await read()
    // 1) 按发版时间倒序，最新版本在最前；无激活版本时默认打开最新发版。
    assert.deepEqual(view.items.map((item) => item.code), expectedOrder, 'released cards sort by release time descending, not creation or version-code order')
    assert.equal(view.items[0].selected, true)
    assert.equal(view.items[0].pressed, 'true')
    assert.equal(view.detailCode, 'v0.4.0', 'the newest released version is selected by default')
    assert.equal(view.selectedCode, 'v0.4.0')
    // 2) 每张卡片显示发版日期，格式统一为 YYYY-MM-DD。
    for (const item of view.items) {
      const day = expectedDates[item.code]
      assert.match(item.dateText, new RegExp(`^发版日期：\\s*${day}$`), `${item.code} card shows its release date (${item.dateText})`)
      assert.ok(item.dateTime.startsWith(expectedIso[item.code] + 'T04:00:00'), `${item.code} date carries a machine-readable datetime (${item.dateTime})`)
      assert.match(item.dateTitle, new RegExp(`^${day} 12:00$`), `${item.code} date tooltip keeps the full local timestamp (${item.dateTitle})`)
    }
    assert.match(view.items.find((item) => item.code === 'v0.1.0').text, /1\/1 任务 · 0\/1 里程碑/, 'card progress facts are preserved')
    // 3) >=3 versions: full-width horizontal snap scroller with fixed card width/gap.
    assert.match(view.layoutCls, /ver-layout--many/, 'many versions switch to the full-width strip layout')
    assert.match(view.listCls, /ver-list--scroll/)
    assert.equal(view.listStyle.overflowX, 'auto', 'the card strip scrolls horizontally')
    assert.match(view.listStyle.snap, /x mandatory/, 'the card strip snaps per card while scrolling')
    assert.equal(view.listStyle.gap, '10px')
    assert.ok(view.listRect.scrollWidth > view.listRect.clientWidth, `four cards overflow the 653px viewport (${view.listRect.scrollWidth} > ${view.listRect.clientWidth})`)
    assert.equal(view.overflow, 0, 'the horizontal strip never causes page-level horizontal overflow')
    assert.deepEqual(view.items.map((item) => item.width), [224, 224, 224, 224], 'every card keeps its fixed width while sliding')
    assert.ok(view.gaps.every((gap) => Math.abs(gap - 10) <= 0.6), `card gaps stay at 10px (${view.gaps.join(', ')})`)
    assert.ok(view.items.every((item) => Math.abs(item.height - view.items[0].height) <= 1), 'cards in the strip share one height')
    for (const item of view.items) {
      assert.ok(item.cardOverflow <= 1, `${item.code} card content does not overflow horizontally (${item.cardOverflow})`)
      assert.ok(item.nameOverflow <= 1, `${item.code} name is fully readable (${item.nameOverflow})`)
      assert.ok(item.metaOverflow <= 1, `${item.code} progress facts are fully readable (${item.metaOverflow})`)
      assert.ok(item.dateOverflow <= 1, `${item.code} release date is fully readable (${item.dateOverflow})`)
      assert.equal(item.nameWhiteSpace, 'normal', `${item.code} title wraps instead of being ellipsized`)
    }
    assert.ok(view.items.find((item) => item.code === 'v0.3.0').name === longName, 'long version name stays complete')
    assert.match(view.items.find((item) => item.code === 'v0.3.0').text, /进度页信息架构优化与发版卡片展示体验完善/)
    // Navigation affordances.
    assert.equal(view.nav.hidden, false)
    assert.equal(view.nav.prevDisabled, true, 'left control starts disabled at the first card')
    assert.equal(view.nav.nextDisabled, false)
    assert.equal(view.nav.prevLabel, '向左查看版本')
    assert.equal(view.nav.nextLabel, '向右查看版本')
    assert.equal(view.hint.hidden, false)
    assert.equal(view.hint.text, '左右滑动查看')

    // 4) Right control advances by one card width and disables at the end.
    const waitScroll = (predicate, label) => page.waitFor(`(() => { const l = document.getElementById('versionList'); return l && (${predicate}); })()`, { label, timeout: 8000 })
    await page.click('.ver-scroll-btn--next')
    await waitScroll('l.scrollLeft > 1', 'next scrolls the card strip')
    const mid = await read()
    assert.ok(mid.listRect.scrollLeft > 1 && mid.listRect.scrollLeft < mid.listRect.scrollWidth - mid.listRect.clientWidth, 'one step lands between the first card and the end')
    assert.equal(mid.nav.prevDisabled, false, 'left control enables after scrolling right')
    assert.equal(mid.nav.nextDisabled, false, 'right control stays enabled while more cards remain')
    const maxScroll = mid.listRect.scrollWidth - mid.listRect.clientWidth
    await page.click('.ver-scroll-btn--next')
    await waitScroll(`l.scrollLeft >= ${Math.max(0, maxScroll - 1)}`, 'next reaches the end')
    let end = await read()
    assert.equal(end.nav.nextDisabled, true, 'right control disables at the last card')
    assert.equal(end.nav.prevDisabled, false)
    const lastRect = await page.evaluate(`(() => {
      const list = document.getElementById('versionList').getBoundingClientRect();
      const items = [...document.querySelectorAll('.ver-item')];
      const last = items[items.length - 1].getBoundingClientRect();
      return { listLeft: list.left, listRight: list.right, lastLeft: last.left, lastRight: last.right };
    })()`)
    assert.ok(lastRect.lastLeft >= lastRect.listLeft - 1 && lastRect.lastRight <= lastRect.listRight + 1, 'the last card is fully inside the visible strip at the end')
    await page.click('.ver-scroll-btn--prev')
    await waitScroll('l.scrollLeft <= 1', 'prev returns to the first card')
    view = await read()
    assert.equal(view.nav.prevDisabled, true)
    assert.equal(view.nav.nextDisabled, false)

    // 5) A polling refresh rerenders the strip but keeps the reader's scroll position.
    await page.click('.ver-scroll-btn--next')
    await waitScroll('l.scrollLeft >= 230', 'scrolled to the second card before polling')
    await new Promise((resolve) => setTimeout(resolve, 120))
    const beforePoll = await read()
    const scrollBefore = beforePoll.listRect.scrollLeft
    await orgStoreFor(root, CONFIG).mutate('version_cards_poll_rename', 'tester', (org) => {
      org.versions.find((entry) => entry.code === 'v0.4.0').name = '发版卡片验收（轮询刷新后）'
      return { changed: ['v0.4.0'] }
    })
    await page.waitFor(`document.querySelector('.ver-item[data-version-code="v0.4.0"] .ver-item__name')?.textContent === '发版卡片验收（轮询刷新后）'`, { label: 'poll refresh rerenders the version cards', timeout: 15000 })
    const afterPoll = await read()
    assert.deepEqual(afterPoll.items.map((item) => item.code), expectedOrder, 'polling keeps release-time descending order')
    assert.equal(afterPoll.items[0].name, '发版卡片验收（轮询刷新后）')
    assert.ok(Math.abs(afterPoll.listRect.scrollLeft - scrollBefore) <= 2, `polling keeps the horizontal scroll position (${scrollBefore} -> ${afterPoll.listRect.scrollLeft})`)
    assert.equal(afterPoll.nav.prevDisabled, false, 'navigation state reflects the preserved scroll position after polling')

    // 6) Selecting a card that is off-screen brings it into view and updates the detail.
    await page.evaluate("document.querySelector('.ver-item[data-version-code=\"v0.1.0\"]').click()")
    await page.waitFor("document.getElementById('versionDetailCode')?.textContent === 'v0.1.0' && document.querySelector('.ver-item.is-selected[data-version-code=\"v0.1.0\"]')", { label: 'oldest version selected', timeout: 8000 })
    await new Promise((resolve) => setTimeout(resolve, 120))
    const selectedState = await read()
    assert.equal(selectedState.selectedCode, 'v0.1.0')
    assert.match(selectedState.items.find((item) => item.code === 'v0.1.0').dateText, /^发版日期：\s*2026-01-10$/)
    const selectedVisible = await page.evaluate(`(() => {
      const list = document.getElementById('versionList').getBoundingClientRect();
      const card = document.querySelector('.ver-item.is-selected').getBoundingClientRect();
      return card.left >= list.left - 1 && card.right <= list.right + 1;
    })()`)
    assert.equal(selectedVisible, true, 'the selected card scrolls into view inside the strip')

    // 7) Narrow viewport keeps fixed card widths/gaps, readable content and no page overflow.
    await page.setViewport(390, 900)
    await new Promise((resolve) => setTimeout(resolve, 180))
    const narrow = await read()
    assert.equal(narrow.overflow, 0, 'narrow layout has no page-level horizontal overflow')
    assert.equal(narrow.layoutCls.includes('ver-layout--many'), true)
    assert.equal(narrow.listCls.includes('ver-list--scroll'), true)
    assert.deepEqual(narrow.items.map((item) => item.width), [224, 224, 224, 224], 'cards stay 224px wide on a 390px viewport')
    assert.ok(narrow.gaps.every((gap) => Math.abs(gap - 10) <= 0.6))
    assert.ok(narrow.items.every((item) => item.cardOverflow <= 1 && item.nameOverflow <= 1 && item.metaOverflow <= 1 && item.dateOverflow <= 1), 'card content stays readable at 390px')
    assert.ok(narrow.listRect.scrollWidth > narrow.listRect.clientWidth)
    assert.equal(narrow.nav.hidden, false)
    assert.equal(narrow.hint.hidden, false)
    const narrowScrollBefore = narrow.listRect.scrollLeft
    await page.click('.ver-scroll-btn--prev')
    await waitScroll(`l.scrollLeft < ${Math.max(0, narrowScrollBefore - 1)}`, 'prev scrolls left on narrow viewport')
    const narrowAfter = await read()
    assert.equal(narrowAfter.overflow, 0)
  } finally {
    if (browser) await browser.close()
    if (started) await started.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
})
