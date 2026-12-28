import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { startDetailServer } from '../lib/detail-server.js'
import { findBrowser, launchBrowser } from '../test-support/browser.mjs'
import { cleanupWorld, freePort, initProject, makeWorld, readRegistry, runCli } from '../test-support/detail-helpers.mjs'

function json(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

async function withDetailWorld(name, build, run, language = 'zh-CN') {
  const world = await makeWorld()
  let server = null
  let browser = null
  const previousDb = process.env.PTASK_DB_PATH
  try {
    const root = await initProject(world, name)
    const cli = (args, label) => json(runCli(world, root, [...args, '--by', 'tester', '--json']), label || args.join(' '))
    // Direct primary-store backdating: the CLI never fabricates old
    // timestamps, and staleness/trend buckets need real aged rows.
    const dbPath = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const backdate = (taskId, fields) => {
      const db = new DatabaseSync(dbPath)
      try {
        const row = db.prepare('SELECT task_json FROM tasks WHERE task_id = ? AND archived = 0').get(taskId)
        assert.ok(row, `backdate target ${taskId} exists`)
        const raw = JSON.parse(row.task_json)
        Object.assign(raw, fields)
        db.prepare('UPDATE tasks SET task_json = ?, updated_at = ? WHERE task_id = ?').run(JSON.stringify(raw), raw.updatedAt || new Date().toISOString(), taskId)
      } finally {
        db.close()
      }
    }
    const fixture = await build({ world, root, cli, backdate, dbPath })
    const registry = await readRegistry(world)
    const [projectId] = Object.keys(registry.projects)
    process.env.PTASK_DB_PATH = dbPath
    const port = await freePort()
    server = await startDetailServer({ home: world.home, port })
    const origin = `http://127.0.0.1:${port}`
    browser = await launchBrowser({ width: 1280, height: 900, language })
    await run({ ...fixture, world, root, cli, projectId, port, origin, browser, page: await browser.newPage() })
  } finally {
    if (browser) await browser.close()
    if (server) await server.close()
    if (previousDb === undefined) delete process.env.PTASK_DB_PATH
    else process.env.PTASK_DB_PATH = previousDb
    await cleanupWorld(world)
  }
}

async function openDetail(page, origin, projectId, target) {
  await page.goto(`${origin}/detail?id=${encodeURIComponent(projectId)}#${target}`)
  await page.waitFor("document.getElementById('loading')?.hidden === true && document.getElementById('error')?.hidden !== false", { label: `detail ${target}` })
  await new Promise((resolve) => setTimeout(resolve, 160))
}

const isoDaysAgo = (days) => new Date(Date.now() - Math.round(days * 86400000)).toISOString()

test('P2 overview modules: G1 ring replaces pbar+counts, risk rows stay ordered with links, the conditional decision row appears only with blocked work, and G2/G3 render with full-count aria labels', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-p2-overview', async ({ cli, backdate }) => {
    // org v2: one active version; every version carries an auto 默认里程碑
    // (M-0001, seq 1), so named milestones start at seq 2.
    cli(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围', '--activate'], 'version create')
    const milestone = cli(['milestone', 'create', '--name', '风险总览验收', '--description', '风险与结论卡验收范围', '--deliverable', '风险总览记录'], 'risk milestone').milestone
    const healthy = cli(['milestone', 'create', '--name', '健康里程碑', '--description', '健康交付验收范围', '--deliverable', '健康交付记录'], 'healthy milestone').milestone
    const task = (title) => cli(['create', '--title', title, '--milestone', milestone.code], `create ${title}`).task.id
    const ids = {
      blocked: task('等待供应商的任务'),
      doneJia: task('已完成交付甲'),
      doneYi: task('已完成交付乙'),
      doing: task('正在推进的任务'),
      stale: task('长期无写回的任务'),
      pending: task('待确认归属的任务'),
      healthyDone: cli(['create', '--title', '健康里程碑的交付', '--milestone', healthy.code], 'create healthy').task.id,
    }
    for (const args of [
      ['start', ids.blocked],
      ['block', ids.blocked, '--reason', '等待供应商确认', '--review-on', '2020-01-02'],
      ['start', ids.doneJia],
      ['done', ids.doneJia, '--version', 'v-risk-jia', '--evidence', '验证一：结果可直接阅读。验证二：验收剩余项与结论一致。验证三：窄屏没有横向溢出。验证四：宽屏布局稳定。验证五：键盘可以展开背景。'],
      ['start', ids.doneYi],
      ['done', ids.doneYi, '--version', 'v-risk-yi', '--evidence', '已验证交付。'],
      ['start', ids.doing],
      ['note', 'progress', ids.doing, '正在推进界面联调。'],
      ['start', ids.stale],
      ['note', 'progress', ids.stale, '早期进展已记录。'],
      ['note', 'loop', ids.pending, '待确认：复核日由谁定。'],
      ['start', ids.healthyDone],
      ['done', ids.healthyDone, '--version', 'v-healthy', '--evidence', '健康交付完成。'],
      ['task', 'dep', 'add', ids.doing, '--blocked-by', ids.doneJia],
    ]) cli(args, args.join(' '))
    // Age one live task past the 24h staleness window, and spread the two
    // milestone completions across days so the G3 trend gets two buckets.
    backdate(ids.stale, { updatedAt: new Date(Date.now() - 25 * 3600000).toISOString() })
    backdate(ids.doneYi, { doneAt: isoDaysAgo(10), createdAt: isoDaysAgo(20) })
    backdate(ids.doneJia, { createdAt: isoDaysAgo(18) })
    return { milestone, healthy, ids }
  }, async ({ origin, projectId, page, milestone, healthy, ids }) => {
    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, 'overview')
    const view = await page.evaluate(`(() => {
      const concl = document.querySelector('.scope-page--overview .scope-conclusion');
      const ring = document.querySelector('.scope-head .g1');
      const foot = concl?.querySelector('.concl-foot');
      const chart = document.querySelector('.scope-page--overview .scope-section');
      const stats = document.querySelector('.scope-stats');
      return {
        conclClass: concl?.className || '',
        question: concl?.querySelector('.conclusion-label')?.textContent || '',
        answer: concl?.querySelector('.conclusion')?.textContent || '',
        heroPbarGone: Boolean(document.querySelector('.scope-head .pbar')),
        heroCountsGone: Boolean(document.querySelector('.scope-head .counts')),
        ringRole: ring?.getAttribute('role'),
        ringAria: ring?.getAttribute('aria-label'),
        ringCircles: ring ? ring.querySelectorAll('circle').length : 0,
        legend: [...document.querySelectorAll('.g1-legend__item')].map((item) => [item.querySelector('.g1-legend__label').textContent, item.querySelector('.g1-legend__count').textContent]),
        riskRows: [...document.querySelectorAll('.risk-row')].map((row) => ({
          kind: row.querySelector('.risk-kind')?.textContent || '',
          task: row.querySelector('.risk-task')?.getAttribute('href') || '',
          text: row.querySelector('.risk-text')?.textContent || '',
          action: row.querySelector('.risk-action')?.textContent || '',
          actionHref: row.querySelector('.risk-action')?.getAttribute('href') || '',
        })),
        footText: (foot?.innerText || '').replace(/\\s+/g, ' ').trim(),
        footHref: foot?.querySelector('.concl-decide-link')?.getAttribute('href') || '',
        g2Rows: [...document.querySelectorAll('.g2-row')].map((row) => ({
          milestone: row.dataset.milestone,
          value: row.querySelector('.g2-value')?.textContent || '',
          aria: row.querySelector('.g2-bar')?.getAttribute('aria-label') || '',
        })),
        g3: Boolean(document.querySelector('.g3')),
        g3Aria: document.querySelector('.g3')?.getAttribute('aria-label') || '',
        statsAfterChart: Boolean(chart && stats && (chart.compareDocumentPosition(stats) & 4)),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`)
    // L1 hero：大 % 保留，pbar＋counts 行由 G1 环圈＋只读图例替代（§6.8）。
    assert.equal(view.heroPbarGone, false, 'the overview hero no longer renders the segmented bar')
    assert.equal(view.heroCountsGone, false, 'counts moved into the read-only G1 legend')
    assert.equal(view.ringRole, 'img')
    assert.equal(view.ringAria, '状态分布：已完成 3、进行中 2、阻塞 1、待开始 1、已取消 0')
    assert.equal(view.ringCircles, 4, 'the ring draws one arc per non-zero status')
    assert.deepEqual(view.legend, [['已完成', '3'], ['进行中', '2'], ['阻塞', '1'], ['待开始', '1'], ['已取消', '0']])
    // L2 结论卡：amber 边＋风险要点行（逾期在前、stale 在后）＋条件拍板行。
    assert.match(view.conclClass, /conclusion-card--amber/)
    assert.equal(view.question, '现在怎么样？')
    assert.equal(view.answer, '整体推进中，但 2 项需要关注。')
    assert.equal(view.riskRows.length, 2)
    assert.equal(view.riskRows[0].kind, '待拍板逾期')
    assert.equal(view.riskRows[0].task, `#${ids.blocked}`)
    assert.equal(view.riskRows[0].text, '复核 2020-01-02 · 已逾期')
    assert.equal(view.riskRows[0].action, '查看 →')
    assert.equal(view.riskRows[0].actionHref, `#${ids.blocked}`)
    assert.equal(view.riskRows[1].kind, '无写回')
    assert.equal(view.riskRows[1].task, `#${ids.stale}`)
    assert.equal(view.riskRows[1].action, '查看 →')
    assert.match(view.footText, /待拍板 1/)
    assert.match(view.footText, /去拍板 →/)
    assert.ok(view.footHref.includes('view=decision'), `the decision jump preserves the read-only jump contract: ${view.footHref}`)
    assert.ok(view.footHref.includes(encodeURIComponent(projectId)))
    // G2：一条一里程碑（org v2 版本分组内），末端值标常显，aria 含逐行计数。
    // 版本自带的默认里程碑（无任务）也成行，值标 0/0 · 0%。
    assert.deepEqual(view.g2Rows.map((row) => row.milestone), ['M-0001', milestone.code, healthy.code])
    assert.equal(view.g2Rows[0].value, '0/0 · 0%')
    assert.equal(view.g2Rows[1].value, '2/6 · 33%')
    assert.equal(view.g2Rows[1].aria, '里程碑 风险总览验收：2/6 完成，33%')
    assert.equal(view.g2Rows[2].value, '1/1 · 100%')
    // G3：两个完成日 → 日桶趋势可见，aria 全量计数。
    assert.equal(view.g3, true)
    assert.equal(view.g3Aria, '累计完成从 0 到 3，末桶 2 项')
    // L3 指标行置于里程碑列表之后（§6.2）。
    assert.equal(view.statsAfterChart, true, 'the metrics row sits after the milestone chart module')
    assert.ok(view.overflow <= 0, `overview fits without horizontal scroll: ${view.overflow}`)

    // G2 行展开＝基线 mbody 任务体（行动序＋已结束折叠）。
    await page.click(`.g2-row[data-milestone="${milestone.code}"] .mtoggle`)
    await page.waitFor(`document.querySelector('.g2-row[data-milestone="${milestone.code}"] .mtoggle')?.getAttribute('aria-expanded') === 'true'`, { label: 'milestone task body expands' })
    const body = await page.evaluate(`(() => {
      const body = document.getElementById('mbody-${milestone.code}');
      return {
        hidden: body?.hidden,
        tasks: body ? body.querySelectorAll('.scope-task').length : 0,
        doneFold: Boolean(body?.querySelector('.scope-done-tasks')),
      };
    })()`)
    assert.equal(body.hidden, false)
    assert.equal(body.tasks, 6, 'four actionable rows plus the finished fold keep every task reachable')
    assert.equal(body.doneFold, true)
  })
})

test('P2 task page: acceptance folds into the conclusion foot, the git block lives in the technical fold, relations are row lists with no SVG residue, and the attention edge turns amber without a blocker', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-p2-task-page', async ({ cli }) => {
    cli(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const milestone = cli(['milestone', 'create', '--name', '任务页验收', '--description', '任务页验收范围', '--deliverable', '任务页验收记录'], 'task-page milestone').milestone
    const done = cli(['create', '--title', '已交付带剩余验收', '--milestone', milestone.code], 'done task').task.id
    const doing = cli(['create', '--title', '依赖已交付的上游', '--milestone', milestone.code], 'doing task').task.id
    const blocked = cli(['create', '--title', '被阻塞的任务', '--milestone', milestone.code], 'blocked task').task.id
    const pending = cli(['create', '--title', '只有待决定的任务', '--milestone', milestone.code], 'pending task').task.id
    // 真实阻塞需要未满足的依赖 blocker；block --reason 只进 openLoops（待决定）。
    const upstream = cli(['create', '--title', '上游依赖任务', '--milestone', milestone.code], 'upstream task').task.id
    for (const args of [
      ['start', done],
      ['done', done, '--version', 'v-foot', '--evidence', '验证一：结果可直接阅读。验证二：验收剩余项与结论一致。验证三：窄屏没有横向溢出。验证四：宽屏布局稳定。验证五：键盘可以展开背景。'],
      ['start', doing],
      ['note', 'progress', doing, '正在等待上游交付完成。'],
      ['task', 'dep', 'add', doing, '--blocked-by', done],
      ['start', upstream],
      ['start', blocked],
      ['task', 'dep', 'add', blocked, '--blocked-by', upstream],
      ['block', blocked, '--reason', '等待外部环境确认'],
      ['note', 'loop', pending, '待确认：复核日由谁定。'],
    ]) cli(args, args.join(' '))
    return { milestone, done, doing, blocked, pending, upstream }
  }, async ({ origin, projectId, page, milestone, done, doing, blocked, pending }) => {
    await page.setViewport(1280, 1000)
    // 验收并入结论卡脚（§3.7）：计数进 toggle，剩余项 L3 原地展开；
    // git 去向块位于「技术与归档信息」折叠；无独立验收卡、无图谱残留。
    await openDetail(page, origin, projectId, done)
    const foot = await page.evaluate(`({
      footHidden: document.getElementById('acceptance-foot')?.hidden,
      footCount: document.getElementById('acceptance-count')?.textContent || '',
      toggleText: (document.getElementById('acceptance-toggle')?.textContent || '').replace(/\\s+/g, ' ').trim(),
      listHidden: document.getElementById('evidence-list')?.hidden,
      remaining: [...document.querySelectorAll('#evidence-list li')].map((n) => n.textContent),
      evidenceCard: Boolean(document.getElementById('evidence-section')),
      noteGone: Boolean(document.getElementById('delivery-more-note')),
      graphResidue: document.querySelectorAll('.relation-graph, .graph-node, .graph-flow, .graph-canvas').length,
      gitInTechnicalFold: Boolean(document.querySelector('#technical-fold #git-delivery')),
      gitOutsideConclusion: Boolean(document.querySelector('.conclusion-card #git-delivery')),
      // done 任务被 doing 依赖 → 挣得折叠（下游行）；org-only 不挣得的断言在 pending 任务上。
      relationsHidden: document.getElementById('relations-section')?.hidden,
      relationsSummary: document.getElementById('relations-count')?.textContent || '',
      relationRows: [...document.querySelectorAll('#relations-rows .relation-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
    })`)
    assert.equal(foot.footHidden, false)
    assert.equal(foot.footCount, '1 项')
    assert.match(foot.toggleText, /剩余验收记录/)
    assert.match(foot.toggleText, /展开/)
    assert.equal(foot.listHidden, true, 'the remaining list starts folded')
    assert.deepEqual(foot.remaining, ['验证五：键盘可以展开背景'])
    assert.equal(foot.evidenceCard, false, 'the standalone acceptance card is gone')
    assert.equal(foot.noteGone, false, 'the old remainder note is replaced by the fold toggle')
    assert.equal(foot.graphResidue, 0, 'no SVG relation-graph residue remains anywhere on the task page')
    assert.equal(foot.gitInTechnicalFold, true, 'the git delivery block lives in the technical fold')
    assert.equal(foot.gitOutsideConclusion, false, 'the conclusion card no longer hosts the git block')
    assert.equal(foot.relationsHidden, false, 'a task with a real downstream relation earns the relations fold')
    assert.equal(foot.relationsSummary, '1 项关联')
    assert.ok(foot.relationRows.some((row) => row.includes('下游') && row.includes('依赖已交付的上游')), `the downstream row names the dependent task: ${JSON.stringify(foot.relationRows)}`)
    await page.click('#acceptance-toggle')
    await page.waitFor("document.getElementById('evidence-list')?.hidden === false", { label: 'acceptance foot expands' })
    const expanded = await page.evaluate(`({
      visible: [...document.querySelectorAll('#evidence-list li')].filter((n) => n.offsetParent !== null).length,
      action: document.getElementById('acceptance-action')?.textContent,
    })`)
    assert.equal(expanded.visible, 1)
    assert.equal(expanded.action, '收起')

    // 依赖行列表（D4/T9）：真实上游关系挣得折叠，行内链接可跳转、无 SVG。
    await openDetail(page, origin, projectId, doing)
    const relations = await page.evaluate(`({
      hidden: document.getElementById('relations-section')?.hidden,
      open: document.getElementById('relations-section')?.open,
      summary: document.getElementById('relations-count')?.textContent,
      rows: [...document.querySelectorAll('#relations-rows .relation-row')].map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
      links: [...document.querySelectorAll('#relations-rows a.relation-row__link')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent })),
      svg: document.querySelectorAll('#relations-section svg').length,
    })`)
    assert.equal(relations.hidden, false)
    assert.equal(relations.open, false, 'the relations fold starts folded')
    assert.equal(relations.summary, '1 项关联')
    assert.equal(relations.svg, 0)
    assert.ok(relations.rows.some((row) => row.includes('归属') && row.includes('任务页验收')), `the affiliation row links the milestone: ${JSON.stringify(relations.rows)}`)
    assert.ok(relations.rows.some((row) => row.includes('上游依赖') && row.includes('已交付带剩余验收')), `the upstream row links the dependency: ${JSON.stringify(relations.rows)}`)
    assert.ok(relations.links.some((link) => link.href === `#${done}`))

    // 需要关注行左语义边（§3.5 理想态）：仅待决＝amber，被阻塞＝red。
    await openDetail(page, origin, projectId, pending)
    const pendingAttention = await page.evaluate(`({
      hidden: document.getElementById('attention-section')?.hidden,
      pending: document.getElementById('attention-section')?.classList.contains('attention-section--pending'),
      kinds: [...document.querySelectorAll('#attention-list .attention-kind')].map((n) => n.textContent),
    })`)
    assert.equal(pendingAttention.hidden, false)
    assert.deepEqual(pendingAttention.kinds, ['待决定'])
    assert.equal(pendingAttention.pending, true, 'a pending-only attention row uses the amber edge')
    const pendingRelations = await page.evaluate(`({
      hidden: document.getElementById('relations-section')?.hidden,
      summary: document.getElementById('relations-count')?.textContent || '',
    })`)
    assert.equal(pendingRelations.hidden, true, 'an org-only task earns no relations fold')
    assert.equal(pendingRelations.summary, '')

    await openDetail(page, origin, projectId, blocked)
    const blockedAttention = await page.evaluate(`({
      pending: document.getElementById('attention-section')?.classList.contains('attention-section--pending'),
      kinds: [...document.querySelectorAll('#attention-list .attention-kind')].map((n) => n.textContent),
    })`)
    // 依赖 blocker 挣得「阻塞」行；block 理由进 openLoops 成为「待决定」行。
    assert.deepEqual(blockedAttention.kinds, ['阻塞', '待决定'])
    assert.equal(blockedAttention.pending, false, 'a real blocker keeps the red edge')
  })
})

test('P2 container conclusions: milestone cards ask the status question, the done milestone closes with a green note and deduped version chips', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-p2-conclusions', async ({ cli }) => {
    cli(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const milestone = cli(['milestone', 'create', '--name', '结论验收', '--description', '结论卡验收范围', '--deliverable', '结论卡验收记录'], 'conclusion milestone').milestone
    const second = cli(['milestone', 'create', '--name', '推进验收', '--description', '推进结论验收范围', '--deliverable', '推进结论验收记录'], 'second milestone').milestone
    const blockedTask = cli(['create', '--title', '等待外部条件的任务', '--milestone', milestone.code], 'blocked task').task.id
    const doingTask = cli(['create', '--title', '正在推进的任务', '--milestone', milestone.code], 'doing task').task.id
    const doneTask = cli(['create', '--title', '已完成的任务', '--milestone', milestone.code], 'done task').task.id
    const secondDoing = cli(['create', '--title', '另一里程碑的推进任务', '--milestone', second.code], 'second doing task').task.id
    const secondDone = cli(['create', '--title', '另一里程碑的完成交付', '--milestone', second.code], 'second done task').task.id
    for (const args of [
      ['start', blockedTask],
      ['block', blockedTask, '--reason', '等待供应商开放沙箱'],
      ['start', doingTask],
      ['note', 'progress', doingTask, '正在核对状态切换。'],
      ['start', doneTask],
      ['done', doneTask, '--version', 'v-concl', '--evidence', '已验证交付。'],
      ['start', secondDoing],
      ['note', 'progress', secondDoing, '正在推进第二里程碑。'],
      ['start', secondDone],
      ['done', secondDone, '--version', 'v-progress', '--evidence', '已验证交付。'],
    ]) cli(args, args.join(' '))
    return { milestone, second, blockedTask }
  }, async ({ origin, projectId, page, milestone, second, blockedTask }) => {
    await page.setViewport(1280, 1000)
    // 里程碑页（org v2 取代阶段页）：blocked 里程碑问「卡在哪」＋去拍板；
    // 版本 chip 去重；版本归属区＋同版本兄弟列表在场。
    await openDetail(page, origin, projectId, milestone.code)
    const milestoneConcl = await page.evaluate(`({
      question: document.querySelector('.scope-conclusion .conclusion-label')?.textContent || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
      cls: document.querySelector('.scope-conclusion')?.className || '',
      versions: [...document.querySelectorAll('.scope-version-chip')].map((n) => n.textContent),
      decide: document.querySelector('.scope-conclusion .concl-decide-link')?.getAttribute('href') || '',
      doneNote: Boolean(document.querySelector('.scope-conclusion .scope-done-note')),
      versionBox: (() => {
        const box = document.querySelector('.scope-version-box');
        if (!box) return null;
        return {
          title: box.querySelector('.scope-section__title')?.textContent || '',
          count: box.querySelector('.count-pill')?.textContent || '',
          badges: [...box.querySelectorAll('.scope-version-box__meta .status-badge')].map((item) => item.textContent),
        };
      })(),
      siblings: (() => {
        const rows = [...document.querySelectorAll('.scope-sibling-list .scope-sibling-row')];
        if (!rows.length) return null;
        const section = rows[0].closest('.scope-section');
        return {
          heading: section?.querySelector('.scope-section__title')?.textContent || '',
          count: section?.querySelector('.count-pill')?.textContent || '',
          rows: rows.map((row) => [row.dataset.milestone, row.classList.contains('scope-sibling-row--current'), row.getAttribute('aria-current')]),
        };
      })(),
    })`)
    assert.equal(milestoneConcl.question, '卡在哪里？')
    assert.equal(milestoneConcl.answer, '阻塞 1 项：等待供应商开放沙箱。')
    assert.match(milestoneConcl.cls, /conclusion-card--blocked/)
    assert.deepEqual(milestoneConcl.versions, ['v-concl'])
    assert.ok(milestoneConcl.decide.includes('view=decision'))
    assert.equal(milestoneConcl.doneNote, false, 'a blocked milestone never shows the close note')
    // org v2：版本归属区（所属版本＋状态徽标）与同版本里程碑兄弟列表。
    assert.equal(milestoneConcl.versionBox.title, '所属版本')
    assert.equal(milestoneConcl.versionBox.count, 'v1.0.0 · 测试版本')
    assert.deepEqual(milestoneConcl.versionBox.badges, ['进行中'])
    assert.equal(milestoneConcl.siblings.heading, '同版本里程碑')
    assert.equal(milestoneConcl.siblings.count, '3 个')
    assert.deepEqual(milestoneConcl.siblings.rows, [[milestone.code, true, 'page'], ['M-0001', false, null], [second.code, false, null]])

    // 推进中的里程碑：默认问「推进得怎么样」，答「已交付 N/M 项，还剩 K 项」。
    await openDetail(page, origin, projectId, second.code)
    const doingConcl = await page.evaluate(`({
      question: document.querySelector('.scope-conclusion .conclusion-label')?.textContent || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
    })`)
    assert.equal(doingConcl.question, '推进得怎么样？')
    assert.equal(doingConcl.answer, '已交付 1/2 项，还剩 1 项。')
  })
})

test('P2 milestone timeline: hero node row stays one line, the timeline renders creation plus the next node, and the done milestone closes with deduped version chips', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-p2-timeline', async ({ cli }) => {
    cli(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const milestone = cli(['milestone', 'create', '--name', '时间线验收', '--description', '时间线节点验收范围', '--deliverable', '时间线记录'], 'timeline milestone').milestone
    const closed = cli(['milestone', 'create', '--name', '已收口里程碑', '--description', '收口结论验收范围', '--deliverable', '收口记录'], 'closed milestone').milestone
    // org v2 时间线事件源＝里程碑 createdAt＋生命周期内最早未完成任务的
    // updatedAt（下一节点）；阶段完成事件已随阶段层退役。一个已交付任务
    // 挣得版本 chip，一个推进中任务挣得「下一」节点。
    const doneTl = cli(['create', '--title', '时间线已交付任务', '--milestone', milestone.code], 'done tl task').task.id
    const liveTl = cli(['create', '--title', '时间线推进任务', '--milestone', milestone.code], 'live tl task').task.id
    const doneClosed1 = cli(['create', '--title', '收口交付一', '--milestone', closed.code], 'closed task 1').task.id
    const doneClosed2 = cli(['create', '--title', '收口交付二', '--milestone', closed.code], 'closed task 2').task.id
    for (const args of [
      ['start', doneTl],
      ['done', doneTl, '--version', 'v-tl', '--evidence', '阶段交付完成。'],
      ['start', liveTl],
      ['note', 'progress', liveTl, '时间线推进中。'],
      ['start', doneClosed1],
      ['done', doneClosed1, '--version', 'v-tl', '--evidence', '收口交付一完成。'],
      ['start', doneClosed2],
      ['done', doneClosed2, '--version', 'v-tl', '--evidence', '收口交付二完成。'],
    ]) cli(args, args.join(' '))
    return { milestone, closed, liveTl }
  }, async ({ origin, projectId, page, milestone, closed, liveTl }) => {
    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, milestone.code)
    const timeline = await page.evaluate(`({
      nodeCount: document.querySelectorAll('.hero-nodes .hero-node').length,
      nodeText: (document.querySelector('.hero-nodes')?.textContent || '').replace(/\\s+/g, ' ').trim(),
      nodeTitle: document.querySelector('.hero-nodes')?.title || '',
      shown: document.querySelectorAll('.ms-timeline-section > ol.ms-timeline > li.ms-tl-node').length,
      rest: document.querySelectorAll('.ms-tl-more li.ms-tl-node').length,
      moreSummary: document.querySelector('.ms-tl-more > summary')?.textContent || '',
      question: document.querySelector('.scope-conclusion .conclusion-label')?.textContent || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
      versions: [...document.querySelectorAll('.scope-version-chip')].map((n) => n.textContent),
      doneNote: (document.querySelector('.scope-conclusion .scope-done-note')?.textContent || '').replace(/\\s+/g, ' ').trim(),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    })`)
    // hero 节点行：创建 → 下一节点，单行＋title 全文。
    assert.equal(timeline.nodeCount, 2)
    assert.match(timeline.nodeText, /创建/)
    assert.match(timeline.nodeText, /下一/)
    assert.ok(timeline.nodeText.includes(liveTl), `the node row names the live task: ${timeline.nodeText}`)
    assert.ok(timeline.nodeTitle.includes('创建'), 'the node row keeps the full text in its tooltip')
    // 时间线：创建＋下一节点共 2 个（org v2 无阶段完成事件；≤4 节点不折叠）。
    assert.equal(timeline.shown, 2, 'the timeline renders creation plus the next node')
    assert.equal(timeline.rest, 0)
    assert.equal(timeline.moreSummary, '')
    // 推进中里程碑结论：默认问题＋「已交付 N/M 项，还剩 K 项」。
    assert.equal(timeline.question, '推进得怎么样？')
    assert.equal(timeline.answer, '已交付 1/2 项，还剩 1 项。')
    assert.deepEqual(timeline.versions, ['v-tl'], 'identical delivery versions collapse into one chip')
    assert.equal(timeline.doneNote, '', 'a still-progressing milestone never shows the close note')
    assert.ok(timeline.overflow <= 0, `the timeline fits without horizontal scroll: ${timeline.overflow}`)

    // 全完成里程碑：收口结论＋版本 chip 去重＋收口行；无未完成任务时
    // 时间线数据不足（<2 事件）整体隐藏（§8.3）。
    await openDetail(page, origin, projectId, closed.code)
    const doneView = await page.evaluate(`({
      nodeCount: document.querySelectorAll('.hero-nodes .hero-node').length,
      timelineHidden: !document.querySelector('.ms-timeline-section'),
      question: document.querySelector('.scope-conclusion .conclusion-label')?.textContent || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
      versions: [...document.querySelectorAll('.scope-version-chip')].map((n) => n.textContent),
      doneNote: (document.querySelector('.scope-conclusion .scope-done-note')?.textContent || '').replace(/\\s+/g, ' ').trim(),
      siblings: (() => {
        const rows = [...document.querySelectorAll('.scope-sibling-list .scope-sibling-row')];
        return {
          count: rows.length,
          current: rows.filter((row) => row.classList.contains('scope-sibling-row--current')).map((row) => row.dataset.milestone),
          ariaCurrent: rows.filter((row) => row.getAttribute('aria-current') === 'page').map((row) => row.dataset.milestone),
          text: rows.map((row) => row.textContent.replace(/\\s+/g, ' ').trim()),
        };
      })(),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    })`)
    assert.equal(doneView.nodeCount, 1, 'without live tasks the node row keeps only the creation event')
    assert.equal(doneView.timelineHidden, true, 'the timeline hides when fewer than two events exist (§8.3)')
    assert.equal(doneView.question, '能否收口？')
    assert.equal(doneView.answer, '已交付，待验收。')
    assert.deepEqual(doneView.versions, ['v-tl'], 'identical delivery versions collapse into one chip')
    assert.match(doneView.doneNote, /全部完成.*收口或归档/)
    assert.equal(doneView.siblings.count, 3)
    assert.deepEqual(doneView.siblings.current, [closed.code])
    assert.deepEqual(doneView.siblings.ariaCurrent, [closed.code])
    assert.match(doneView.siblings.text[0], /2\/2/)
    assert.match(doneView.siblings.text[0], /100%/)
    assert.ok(doneView.overflow <= 0, `the closed milestone fits without horizontal scroll: ${doneView.overflow}`)
  })
})

test('P2 overview degradation: with no milestones the conclusion stays neutral, G1 shows one muted ring with zero legend, and G2/G3 stay hidden behind an empty slot', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-p2-empty', async () => ({}), async ({ origin, projectId, page }) => {
    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, 'overview')
    const view = await page.evaluate(`({
      ringRole: document.querySelector('.scope-head .g1')?.getAttribute('role'),
      ringAria: document.querySelector('.scope-head .g1')?.getAttribute('aria-label'),
      ringCircles: document.querySelectorAll('.scope-head .g1 circle').length,
      ringStroke: document.querySelector('.scope-head .g1 circle')?.getAttribute('stroke'),
      legend: [...document.querySelectorAll('.g1-legend__item')].map((item) => [item.querySelector('.g1-legend__label').textContent, item.querySelector('.g1-legend__count').textContent]),
      conclClass: document.querySelector('.scope-conclusion')?.className || '',
      question: document.querySelector('.scope-conclusion .conclusion-label')?.textContent || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
      riskRows: document.querySelectorAll('.risk-row').length,
      foot: Boolean(document.querySelector('.scope-conclusion .concl-foot')),
      emptyNote: (document.querySelector('.scope-empty-card')?.textContent || '').replace(/\\s+/g, ' ').trim(),
      g2: document.querySelectorAll('.g2-bar').length,
      g3: Boolean(document.querySelector('.g3')),
      stats: [...document.querySelectorAll('.scope-stat')].map((item) => item.innerText.replace(/\\s+/g, ' ').trim()),
    })`)
    assert.equal(view.ringRole, 'img')
    assert.equal(view.ringAria, '状态分布：已完成 0、进行中 0、阻塞 0、待开始 0、已取消 0')
    assert.equal(view.ringCircles, 1, 'total=0 draws a single muted ring')
    assert.equal(view.ringStroke, 'var(--line)')
    assert.deepEqual(view.legend, [['已完成', '0'], ['进行中', '0'], ['阻塞', '0'], ['待开始', '0'], ['已取消', '0']])
    assert.match(view.conclClass, /conclusion-card--neutral/, 'the no-data conclusion never uses the green healthy answer')
    assert.equal(view.question, '现在怎么样？')
    assert.equal(view.answer, '项目还没有任务或里程碑。')
    assert.equal(view.riskRows, 0, 'risk rows never render without data')
    assert.equal(view.foot, false, 'the conditional decision row stays hidden at N=0')
    assert.match(view.emptyNote, /还没有里程碑/, 'G2 hides behind the empty L2 slot')
    assert.equal(view.g2, 0)
    assert.equal(view.g3, false)
    // org v2 指标行：里程碑/版本/未归档任务/已归档（阶段列已退役）。
    assert.deepEqual(view.stats, ['0 里程碑', '0 版本', '0 未归档任务', '0 已归档'])
  })
})

test('P2 overview G2 threshold: more than five milestones collapse behind an expand, and zero-progress rows still render their value label', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-p2-g2-threshold', async ({ cli }) => {
    cli(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    for (let index = 1; index <= 7; index += 1) {
      cli(['milestone', 'create', '--name', `里程碑${index}`, '--description', `里程碑${index}的目标与范围`, '--deliverable', `里程碑${index}的可验收交付物`], `milestone ${index}`)
    }
    return {}
  }, async ({ origin, projectId, page }) => {
    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, 'overview')
    const view = await page.evaluate(`({
      // 阈值只作用于主列表；.g2-more 折叠内的行不计入首屏 5 条。
      rows: [...document.querySelectorAll('.g2-row')].filter((row) => !row.closest('.g2-more')).length,
      totalRows: document.querySelectorAll('.g2-row').length,
      moreSummary: document.querySelector('.g2-more > summary')?.textContent || '',
      zeroValue: document.querySelector('.g2-value')?.textContent || '',
      // §8.3 有里程碑无任务：结论走中性叙事，不用 green 健康短答。
      conclClass: document.querySelector('.scope-conclusion')?.className || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
      riskRows: document.querySelectorAll('.risk-row').length,
    })`)
    // 7 个命名里程碑＋版本自带默认里程碑＝8 行；首屏 5 行＋折叠 3 行。
    assert.equal(view.rows, 5, 'the milestone list keeps the five-row threshold')
    assert.equal(view.totalRows, 8, 'the remainder stays in the DOM inside the fold')
    assert.equal(view.moreSummary, '展开其余 3 个里程碑')
    assert.equal(view.zeroValue, '0/0 · 0%', 'milestones without tasks still render the 0/0 value label')
    assert.match(view.conclClass, /conclusion-card--neutral/)
    assert.equal(view.answer, '里程碑已建好，还没有可统计的任务。')
    assert.equal(view.riskRows, 0)
    await page.click('.g2-more > summary')
    await page.waitFor("document.querySelector('.g2-more')?.open === true", { label: 'milestone remainder expands' })
    const all = await page.evaluate("document.querySelectorAll('.g2-row').length")
    assert.equal(all, 8)
  })
})

test('P2 en chrome: new conclusion, chart, timeline and acceptance copy all render in English', { skip: !findBrowser() && 'no Chromium-family browser installed' }, async () => {
  await withDetailWorld('detail-p2-en', async ({ cli }) => {
    cli(['version', 'create', 'v1.0.0', '--name', '测试版本', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const milestone = cli(['milestone', 'create', '--name', 'En chrome', '--description', 'English chrome acceptance scope', '--deliverable', 'English chrome record'], 'en milestone').milestone
    const done = cli(['create', '--title', 'Delivered task', '--milestone', milestone.code], 'done task').task.id
    const blocked = cli(['create', '--title', 'Blocked task', '--milestone', milestone.code], 'blocked task').task.id
    for (const args of [
      ['start', done],
      ['done', done, '--version', 'v-en', '--evidence', '验证一：alpha。验证二：beta。验证三：gamma。验证四：delta。验证五：epsilon。'],
      ['start', blocked],
      ['block', blocked, '--reason', 'Waiting on vendor', '--review-on', '2020-01-02'],
    ]) cli(args, args.join(' '))
    return { milestone, done, blocked }
  }, async ({ origin, projectId, page, milestone, done }) => {
    await page.setViewport(1280, 1000)
    await openDetail(page, origin, projectId, 'overview')
    const overview = await page.evaluate(`({
      question: document.querySelector('.scope-conclusion .conclusion-label')?.textContent || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
      legend: [...document.querySelectorAll('.g1-legend__item')].map((item) => [item.querySelector('.g1-legend__label').textContent, item.querySelector('.g1-legend__count').textContent]),
      ringAria: document.querySelector('.scope-head .g1')?.getAttribute('aria-label') || '',
      chartHeading: [...document.querySelectorAll('.scope-section__title')].map((n) => n.textContent).includes('Versions & milestones'),
      riskKind: document.querySelector('.risk-row .risk-kind')?.textContent || '',
      riskAction: document.querySelector('.risk-row .risk-action')?.textContent || '',
      footText: (document.querySelector('.scope-conclusion .concl-foot')?.innerText || '').replace(/\\s+/g, ' ').trim(),
      g2Aria: document.querySelector('.g2-row[data-milestone="${milestone.code}"] .g2-bar')?.getAttribute('aria-label') || '',
      g3: Boolean(document.querySelector('.g3')),
    })`)
    assert.equal(overview.question, 'How are things now?')
    assert.equal(overview.answer, 'Work is progressing, but 1 item(s) need attention.')
    assert.deepEqual(overview.legend, [['Done', '1'], ['In progress', '0'], ['Blocked', '1'], ['Not started', '0'], ['Cancelled', '0']])
    assert.match(overview.ringAria, /^Status distribution: done 1, doing 0, blocked 1, not started 0, cancelled 0$/)
    assert.equal(overview.chartHeading, true)
    assert.equal(overview.riskKind, 'Review overdue')
    assert.equal(overview.riskAction, 'View →')
    assert.match(overview.footText, /1 awaiting decision/)
    assert.match(overview.footText, /Decide →/)
    assert.equal(overview.g2Aria, 'Milestone En chrome: 1/2 done, 50%')
    assert.equal(overview.g3, false, 'a single completion day yields no trend line')

    // 任务页：验收脚英文 chrome。
    await openDetail(page, origin, projectId, done)
    const task = await page.evaluate(`({
      toggleText: (document.getElementById('acceptance-toggle')?.textContent || '').replace(/\\s+/g, ' ').trim(),
      footCount: document.getElementById('acceptance-count')?.textContent || '',
    })`)
    assert.match(task.toggleText, /Remaining acceptance records/)
    assert.match(task.toggleText, /Expand/)
    // 计数沿用全局「{n} 项」英译口径（'{n} items'），与计数 pill 一致。
    assert.equal(task.footCount, '1 items')

    // 里程碑页：节点行 Created＋时间线 Timeline＋blocked 结论英文。
    await openDetail(page, origin, projectId, milestone.code)
    const milestoneView = await page.evaluate(`({
      nodeText: (document.querySelector('.hero-nodes')?.textContent || '').replace(/\\s+/g, ' ').trim(),
      timelineHeading: [...document.querySelectorAll('.scope-section__title')].map((n) => n.textContent).includes('Timeline'),
      question: document.querySelector('.scope-conclusion .conclusion-label')?.textContent || '',
      answer: document.querySelector('.scope-conclusion .conclusion')?.textContent || '',
    })`)
    assert.match(milestoneView.nodeText, /Created/)
    assert.equal(milestoneView.timelineHeading, true)
    assert.equal(milestoneView.question, 'Where is it stuck?')
    assert.equal(milestoneView.answer, '1 blocked: Waiting on vendor.')
  }, 'en-US')
})