import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { startDetailServer } from '../lib/detail-server.js'
import { cleanupWorld, fetchJson, freePort, initProject, makeWorld, readRegistry, registryPath, request, runCli } from '../test-support/detail-helpers.mjs'

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return result.stdout
}

function json(result, label) {
  return JSON.parse(ok(result, label))
}

test('structure API projects project overview, milestones, stages and archived work without leaking paths', async () => {
  const world = await makeWorld()
  let started = null
  try {
    const root = await initProject(world, 'structure-alpha')
    const created = json(runCli(world, root, ['milestone', 'create', '--name', '发布与验收', '--description', '把交付闭环走通', '--stages', '开发,验收', '--by', 'tester', '--json']), 'milestone create')
    const milestoneCode = created.milestone.code
    const milestoneTarget = milestoneCode
    const listed = json(runCli(world, root, ['milestone', 'list', '--json']), 'milestone list')
    const [develop, accept] = listed.stages.filter((stage) => stage.milestoneCode === milestoneCode)
    assert.ok(develop?.code && accept?.code, 'milestone create returns both stages')
    const create = (title, extra = []) => {
      const payload = json(runCli(world, root, ['create', '--title', title, '--priority', 'P1', '--by', 'tester', '--json', ...extra]), `create ${title}`)
      return payload.task
    }
    const archived = create('已交付并归档', ['--stage', develop.code])
    const active = create('仍在推进', ['--stage', develop.code])
    const parent = create('验收汇总', ['--stage', accept.code])
    const child = create('验收子项', ['--parent', parent.id, '--stage', accept.code])
    const inbox = create('收件箱里的待办')
    for (const args of [
      ['start', archived.id, '--by', 'tester'],
      ['done', archived.id, '--version', 'v1.0.0', '--evidence', '归档前已验证', '--by', 'tester'],
      ['admin', 'archive', archived.id],
      ['start', active.id, '--by', 'tester'],
      ['note', 'progress', active.id, '接口投影已完成', '--by', 'tester'],
    ]) ok(runCli(world, root, args), args.join(' '))

    const config = await readRegistry(world)
    const [projectId] = Object.keys(config.projects)
    const port = await freePort()
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    started = await startDetailServer({ home: world.home, port })

    const overview = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=overview`)
    assert.equal(overview.status, 200, overview.text)
    assert.equal(overview.body.ok, true)
    assert.equal(overview.body.project.name, 'structure-alpha')
    assert.deepEqual(overview.body.target, { kind: 'overview', code: null, target: 'overview' })
    assert.equal(overview.body.progress.done, 1)
    assert.equal(overview.body.progress.total, 4, 'three milestone leaves plus the inbox leaf; parent containers are excluded')
    assert.equal(overview.body.progress.percent, 25)
    assert.deepEqual(overview.body.progress.segments, { done: 1, doing: 1, blocked: 0, open: 2, cancelled: 0 })
    assert.equal(overview.body.summary.milestones, 1)
    assert.equal(overview.body.summary.stages, 2)
    assert.equal(overview.body.summary.active, 4)
    assert.equal(overview.body.summary.archived, 1)
    assert.ok(overview.body.generatedAt)
    assert.equal(overview.text.includes(root), false, 'absolute root must not leak')
    assert.equal(overview.text.includes(world.home), false, 'user home must not leak')

    const milestone = overview.body.milestones.find((item) => item.code === milestoneCode)
    assert.ok(milestone, 'created milestone present')
    assert.equal(milestone.name, '发布与验收')
    assert.equal(milestone.description, '把交付闭环走通')
    assert.equal(milestone.target, milestoneTarget)
    assert.equal(milestone.statusLabel, '进行中')
    assert.equal(milestone.active, true)
    assert.deepEqual(milestone.progress.segments, { done: 1, doing: 1, blocked: 0, open: 1, cancelled: 0 })
    assert.deepEqual(milestone.stages.map((stage) => [stage.code, stage.name, stage.target]), [[develop.code, '开发', develop.code], [accept.code, '验收', accept.code]])
    const projectedDevelop = milestone.stages[0]
    const projectedAccept = milestone.stages[1]
    assert.equal(projectedDevelop.active, true)
    assert.equal(projectedAccept.active, false)
    assert.deepEqual(projectedDevelop.progress, { done: 1, total: 2, percent: 50, segments: { done: 1, doing: 1, blocked: 0, open: 0, cancelled: 0 } })
    assert.deepEqual(projectedAccept.progress, { done: 0, total: 1, percent: 0, segments: { done: 0, doing: 0, blocked: 0, open: 1, cancelled: 0 } })
    assert.deepEqual(milestone.progress, { done: 1, total: 3, percent: 33, segments: { done: 1, doing: 1, blocked: 0, open: 1, cancelled: 0 } })

    const tasks = new Map(overview.body.tasks.map((item) => [item.id, item]))
    assert.equal(tasks.get(archived.id).archived, true)
    assert.equal(tasks.get(archived.id).status, 'done')
    assert.equal(tasks.get(archived.id).statusLabel, '已归档')
    assert.equal(tasks.get(archived.id).segment, 'done')
    assert.equal(tasks.get(archived.id).doneVersion, 'v1.0.0')
    assert.ok(projectedDevelop.tasks.some((item) => item.id === archived.id), 'archived task stays attached to its stage')
    assert.equal(tasks.get(active.id).statusLabel, '进行中')
    assert.equal(tasks.get(active.id).holder, 'tester')
    assert.equal(tasks.get(active.id).segment, 'doing')
    assert.equal(tasks.get(parent.id).role, 'container')
    assert.equal(tasks.get(parent.id).statusLabel, '汇总任务')
    assert.equal(tasks.get(child.id).parentId, parent.id)
    assert.equal(tasks.get(child.id).role, 'task')
    assert.equal(tasks.get(inbox.id).milestoneCode, 'default')
    assert.equal(tasks.get(inbox.id).stageCode, 'default')
    assert.equal(tasks.get(inbox.id).milestoneName, '默认')
    assert.equal(tasks.get(inbox.id).stageName, '未分类')

    const milestoneView = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=${milestoneTarget}`)
    assert.equal(milestoneView.status, 200, milestoneView.text)
    assert.deepEqual(milestoneView.body.target, { kind: 'milestone', code: milestoneCode, target: milestoneTarget })
    assert.deepEqual(milestoneView.body.milestones.find((item) => item.code === milestoneCode).progress, milestone.progress)

    const stageView = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=${develop.code}`)
    assert.equal(stageView.status, 200, stageView.text)
    assert.deepEqual(stageView.body.target, { kind: 'stage', code: develop.code, target: develop.code, milestoneCode, milestoneTarget })
    assert.deepEqual(stageView.body.milestones.find((item) => item.code === milestoneCode).stages.find((stage) => stage.code === develop.code).progress, projectedDevelop.progress)

    const inboxMilestone = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=M-default`)
    assert.equal(inboxMilestone.status, 200, inboxMilestone.text)
    assert.equal(inboxMilestone.body.target.kind, 'milestone')
    assert.equal(inboxMilestone.body.target.code, 'default')
    const inboxTree = inboxMilestone.body.milestones.find((item) => item.code === 'default')
    assert.ok(inboxTree.stages.flatMap((stage) => stage.tasks).some((item) => item.id === inbox.id))
    const inboxStage = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=S-default`)
    assert.equal(inboxStage.status, 200, inboxStage.text)
    assert.equal(inboxStage.body.target.kind, 'stage')
    assert.equal(inboxStage.body.target.code, 'default')
    assert.equal(inboxStage.body.target.milestoneCode, 'default')

    const invalid = [
      [`/api/structure?target=overview`, 400, 'MISSING_PROJECT_ID'],
      [`/api/structure?id=&target=overview`, 400, 'MISSING_PROJECT_ID'],
      [`/api/structure?id=${projectId}&id=${projectId}&target=overview`, 400, 'INVALID_PROJECT_ID'],
      [`/api/structure?id=${projectId}`, 400, 'MISSING_TARGET'],
      [`/api/structure?id=${projectId}&target=`, 400, 'MISSING_TARGET'],
      [`/api/structure?id=${projectId}&target=overview&target=overview`, 400, 'INVALID_TARGET'],
      [`/api/structure?id=${projectId}&target=T-0001`, 400, 'INVALID_TARGET'],
      [`/api/structure?id=${projectId}&target=overviewx`, 400, 'INVALID_TARGET'],
      [`/api/structure?id=${projectId}&target=m-0001`, 400, 'INVALID_TARGET'],
      [`/api/structure?id=${projectId}&target=M-12`, 400, 'INVALID_TARGET'],
      [`/api/structure?id=${projectId}&target=M-defaultx`, 400, 'INVALID_TARGET'],
      [`/api/structure?id=${projectId}&target=..%2FM-0001`, 400, 'INVALID_TARGET'],
      [`/api/structure?id=prj_ffffffffffffffffffffffff&target=overview`, 404, 'UNKNOWN_PROJECT'],
      [`/api/structure?id=${projectId}&target=M-9999`, 404, 'MILESTONE_NOT_FOUND'],
      [`/api/structure?id=${projectId}&target=S-9999`, 404, 'STAGE_NOT_FOUND'],
    ]
    for (const [target, expectedStatus, expectedCode] of invalid) {
      const response = await fetchJson(port, target)
      assert.equal(response.status, expectedStatus, `${target}: ${response.text}`)
      assert.equal(response.body.ok, false, target)
      assert.equal(response.body.code, expectedCode, target)
      assert.ok(response.body.message && response.body.message.length > 3, `clear message for ${target}`)
    }
    const registryBefore = await readFile(registryPath(world), 'utf8')
    assert.equal((await request(port, { method: 'POST', path: `/api/structure?id=${projectId}&target=overview` })).status, 405)
    assert.equal((await request(port, { method: 'HEAD', path: `/api/structure?id=${projectId}&target=overview` })).status, 200)
    const crossSite = await request(port, { path: `/api/structure?id=${projectId}&target=overview`, headers: { 'Sec-Fetch-Site': 'cross-site' } })
    assert.equal(crossSite.status, 403)
    assert.equal(JSON.parse(crossSite.body).code, 'FORBIDDEN')
    assert.equal(await readFile(registryPath(world), 'utf8'), registryBefore)

    // Projection is live: renaming a task is visible on the next read.
    ok(runCli(world, root, ['update', active.id, '--title', '实时刷新后的标题', '--by', 'tester']), 'update title')
    const live = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=${develop.code}`)
    assert.equal(live.body.milestones.find((item) => item.code === milestoneCode).stages.find((stage) => stage.code === develop.code).tasks.find((item) => item.id === active.id).title, '实时刷新后的标题')
  } finally {
    if (started) await started.close()
    delete process.env.PTASK_DB_PATH
    await cleanupWorld(world)
  }
})

test('structure projection carries the P2 risk-row and timeline fields: reviewOn/reviewOverdue/blockReason/stale/createdAt on tasks, createdAt on milestones', async () => {
  const world = await makeWorld()
  let started = null
  try {
    const root = await initProject(world, 'risk-fields-alpha')
    const created = json(runCli(world, root, ['milestone', 'create', '--name', '风险字段', '--stages', '开发', '--by', 'tester', '--json']), 'milestone create')
    const milestoneCode = created.milestone.code
    const listed = json(runCli(world, root, ['milestone', 'list', '--json']), 'milestone list')
    const [develop] = listed.stages.filter((stage) => stage.milestoneCode === milestoneCode)
    assert.ok(develop?.code, 'stage projected')
    const create = (title) => json(runCli(world, root, ['create', '--title', title, '--stage', develop.code, '--by', 'tester', '--json']), `create ${title}`).task
    const doneTask = create('已交付任务')
    const overdueTask = create('逾期待拍板任务')
    const futureBlocked = create('未到期复核任务')
    const staleTask = create('长期无写回任务')
    const freshDoing = create('正在推进任务')
    for (const args of [
      ['start', doneTask.id, '--by', 'tester'],
      ['done', doneTask.id, '--version', 'v1.0.0', '--evidence', '已验证交付。', '--by', 'tester'],
      ['start', overdueTask.id, '--by', 'tester'],
      ['block', overdueTask.id, '--reason', '等老板拍板：是否更换供应商', '--review-on', '2020-01-02', '--by', 'tester'],
      ['start', futureBlocked.id, '--by', 'tester'],
      ['block', futureBlocked.id, '--reason', '等 GPU 到货', '--review-on', '2099-12-31', '--by', 'tester'],
      ['start', staleTask.id, '--by', 'tester'],
      ['note', 'progress', staleTask.id, '早期进展已记录。', '--by', 'tester'],
      ['start', freshDoing.id, '--by', 'tester'],
    ]) ok(runCli(world, root, args), args.join(' '))

    // Backdate the stale task past the 24h window directly in the primary
    // store; the CLI never fabricates old timestamps on its own.
    const dbPath = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    const db = new DatabaseSync(dbPath)
    try {
      const row = db.prepare('SELECT task_json FROM tasks WHERE task_id = ? AND archived = 0').get(staleTask.id)
      assert.ok(row, 'stale task row present')
      const raw = JSON.parse(row.task_json)
      const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString()
      raw.updatedAt = old
      db.prepare('UPDATE tasks SET task_json = ?, updated_at = ? WHERE task_id = ?').run(JSON.stringify(raw), old, staleTask.id)
    } finally {
      db.close()
    }

    const config = await readRegistry(world)
    const [projectId] = Object.keys(config.projects)
    process.env.PTASK_DB_PATH = dbPath
    const port = await freePort()
    started = await startDetailServer({ home: world.home, port })

    const overview = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=overview`)
    assert.equal(overview.status, 200, overview.text)
    const tasks = new Map(overview.body.tasks.map((item) => [item.id, item]))

    const overdue = tasks.get(overdueTask.id)
    assert.equal(overdue.segment, 'blocked')
    assert.equal(overdue.reviewOn, '2020-01-02')
    assert.equal(overdue.reviewOverdue, true, 'a review date before today is overdue')
    assert.equal(overdue.blockReason, '等老板拍板：是否更换供应商', 'the block reason rides the last open loop')
    assert.equal(overdue.stale, false, 'a just-written block is not stale')

    const future = tasks.get(futureBlocked.id)
    assert.equal(future.segment, 'blocked')
    assert.equal(future.reviewOn, '2099-12-31')
    assert.equal(future.reviewOverdue, false, 'a future review date is not overdue')
    assert.equal(future.blockReason, '等 GPU 到货')
    assert.equal(future.stale, false, 'a fresh write-back never reads stale')

    const stale = tasks.get(staleTask.id)
    assert.equal(stale.segment, 'doing')
    assert.equal(stale.reviewOn, null)
    assert.equal(stale.reviewOverdue, false)
    assert.equal(stale.blockReason, null)
    assert.equal(stale.stale, true, '25h without write-back on live work is stale')

    const fresh = tasks.get(freshDoing.id)
    assert.equal(fresh.stale, false)

    const done = tasks.get(doneTask.id)
    assert.equal(done.segment, 'done')
    assert.equal(done.doneVersionLabel, 'v1.0.0', 'the deliverable chip label uses the same meaningful-version caliber')
    assert.equal(done.stale, false, 'terminal work never reads stale')
    assert.ok(done.doneAt, 'completion timestamp stays available for the G3 trend buckets')
    assert.ok(done.createdAt, 'task creation timestamp is projected')

    const milestone = overview.body.milestones.find((item) => item.code === milestoneCode)
    assert.ok(milestone.createdAt, 'milestone creation instant feeds the hero node row and timeline')
    assert.ok(!Number.isNaN(Date.parse(milestone.createdAt)))
    assert.ok(milestone.updatedAt, 'milestone update instant stays available')
  } finally {
    if (started) await started.close()
    delete process.env.PTASK_DB_PATH
    await cleanupWorld(world)
  }
})

test('structure progress excludes cancelled tasks from the completion denominator (single caliber of DETAIL.md / lib/derive.js)', async () => {
  const world = await makeWorld()
  let started = null
  try {
    const root = await initProject(world, 'caliber-alpha')
    const created = json(runCli(world, root, ['milestone', 'create', '--name', '口径', '--stages', '开发', '--by', 'tester', '--json']), 'milestone create')
    const milestoneCode = created.milestone.code
    const listed = json(runCli(world, root, ['milestone', 'list', '--json']), 'milestone list')
    const [develop] = listed.stages.filter((stage) => stage.milestoneCode === milestoneCode)
    assert.ok(develop?.code, 'stage projected')
    const create = (title) => json(runCli(world, root, ['create', '--title', title, '--priority', 'P1', '--stage', develop.code, '--by', 'tester', '--json']), `create ${title}`).task
    const doneTask = create('已交付')
    const cancelledTask = create('已取消不计分母')
    for (const args of [
      ['start', doneTask.id, '--by', 'tester'],
      ['done', doneTask.id, '--version', 'v1.0.0', '--evidence', '已验证', '--by', 'tester'],
    ]) ok(runCli(world, root, args), args.join(' '))
    ok(runCli(world, root, ['admin', 'delete', cancelledTask.id]), 'admin delete soft-cancels')

    const config = await readRegistry(world)
    const [projectId] = Object.keys(config.projects)
    const port = await freePort()
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    started = await startDetailServer({ home: world.home, port })

    const stage = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=${develop.code}`)
    assert.equal(stage.status, 200, stage.text)
    const projected = stage.body.milestones.find((item) => item.code === milestoneCode).stages.find((item) => item.code === develop.code)
    assert.deepEqual(
      projected.progress,
      { done: 1, total: 1, percent: 100, segments: { done: 1, doing: 0, blocked: 0, open: 0, cancelled: 1 } },
      'cancelled leaf stays out of the denominator; count kept for legend',
    )
    const overview = await fetchJson(port, `/api/structure?id=${encodeURIComponent(projectId)}&target=overview`)
    assert.equal(overview.status, 200, overview.text)
    assert.equal(overview.body.progress.total, 1, 'overview denominator excludes cancelled too')
    assert.equal(overview.body.progress.percent, 100)
    assert.equal(overview.body.progress.segments.cancelled, 1, 'cancelled count kept for legend display')
  } finally {
    if (started) await started.close()
    delete process.env.PTASK_DB_PATH
    await cleanupWorld(world)
  }
})
