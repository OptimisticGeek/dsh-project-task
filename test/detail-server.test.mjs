import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { startDetailServer } from '../lib/detail-server.js'
import { cleanupWorld, fetchJson, freePort, initProject, makeWorld, readRegistry, registryPath, request, runCli } from '../test-support/detail-helpers.mjs'

test('read-only API resolves by identifier and strict task code, refreshes live data, and never exposes file paths', async () => {
  const world = await makeWorld()
  let started = null
  try {
    const rootA = await initProject(world, 'project-alpha')
    const rootB = await initProject(world, 'project-beta')
    let result = runCli(world, rootA, ['create', '--title', '把登录改成短信验证码', '--priority', 'P1', '--notes', '涉及验证码发送、校验和限速。', '--by', 'tester'])
    assert.equal(result.status, 0, result.stderr)
    const boardFile = path.join(rootA, 'docs', 'ptask', 'tasks.json')
    assert.equal(existsSync(boardFile), false, 'init and create must not generate project-side JSON snapshots')
    // Backup export is an explicit payload only. Edit a copy outside the
    // project, import it explicitly, then verify live readers see SQLite state.
    result = runCli(world, rootA, ['admin', 'backup-export', '--json'])
    assert.equal(result.status, 0, result.stderr)
    const exported = JSON.parse(result.stdout)
    assert.equal(exported.ok, true)
    assert.equal(existsSync(boardFile), false, 'exporting a backup does not write project snapshot files')
    const bundle = JSON.parse(exported.data)
    const board = bundle.files['tasks.json']
    assert.equal(board.tasks.length, 1)
    board.tasks[0].context.goal = '让用户不用记密码，30 秒内用短信验证码完成登录。'
    const externalBackup = path.join(world.base, 'edited-backup.json')
    await writeFile(externalBackup, JSON.stringify(bundle), 'utf8')
    result = runCli(world, rootA, ['admin', 'backup-import', externalBackup, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(JSON.parse(result.stdout).tasks, 1)
    assert.equal(existsSync(boardFile), false, 'importing a backup does not create project snapshot files')
    for (const args of [
      ['start', 'T-0001', '--by', 'tester'],
      ['note', 'progress', 'T-0001', '短信发送与校验已联调，还差发送频率限制', '--by', 'tester'],
      ['note', 'decision', 'T-0001', '用短信验证码替代邮箱密码', '--by', 'tester'],
      ['note', 'loop', 'T-0001', '需要产品确认验证码有效期', '--by', 'tester'],
    ]) {
      result = runCli(world, rootA, args)
      assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`)
    }
    result = runCli(world, rootA, ['create', '--title', '已归档的旧任务', '--by', 'tester'])
    assert.equal(result.status, 0, result.stderr)
    for (const args of [
      ['start', 'T-0002', '--by', 'tester'],
      ['done', 'T-0002', '--version', 'v1.0.0', '--evidence', '验收测试 12/12 通过', '--by', 'tester'],
      ['admin', 'archive', 'T-0002'],
    ]) {
      result = runCli(world, rootA, args)
      assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr || result.stdout}`)
    }
    result = runCli(world, rootB, ['create', '--title', '另一个项目里的同号任务', '--by', 'tester'])
    assert.equal(result.status, 0, result.stderr)
    const config = await readRegistry(world)
    const [idA, idB] = Object.keys(config.projects)
    assert.equal(Object.keys(config.projects).length, 2)
    assert.notEqual(idA, idB)

    const port = await freePort()
    // In-process server shares the spawned CLIs' isolated global SQLite file.
    process.env.PTASK_DB_PATH = path.join(world.home, '.config', 'ptask', 'ptask.sqlite')
    started = await startDetailServer({ home: world.home, port })
    assert.equal(started.server.address().address, '127.0.0.1')
    assert.equal(started.server.address().port, port)

    const a = await fetchJson(port, `/api/detail?id=${encodeURIComponent(idA)}&task=T-0001`)
    assert.equal(a.status, 200, a.text)
    assert.equal(a.body.ok, true)
    assert.equal(a.body.project.name, 'project-alpha')
    assert.equal(a.body.task.id, 'T-0001')
    assert.equal(a.body.task.title, '把登录改成短信验证码')
    assert.equal(a.body.task.status, 'doing')
    assert.equal(a.body.task.statusLabel, '进行中')
    assert.equal(a.body.task.holder, 'tester')
    assert.equal(a.body.task.priority, 'P1')
    assert.equal(a.body.task.urgencyLabel, undefined)
    assert.equal(a.body.task.urgency, undefined)
    assert.equal(a.body.task.tags, undefined)
    assert.equal(a.body.task.milestone.name, '需求池')
    assert.equal(a.body.task.version, null, 'the inbox task belongs to no version (org v2)')
    assert.equal(a.body.task.goal, '让用户不用记密码，30 秒内用短信验证码完成登录。')
    assert.match(a.body.task.progress, /短信发送与校验已联调/)
    assert.equal(a.body.task.pending[0].text, '需要产品确认验证码有效期')
    assert.equal(a.body.task.notes, '涉及验证码发送、校验和限速。')
    assert.equal(a.body.task.decisions[0].text, '用短信验证码替代邮箱密码')
    assert.equal(a.body.task.evidence, null)
    assert.equal(a.body.task.summary, '短信发送与校验已联调，还差发送频率限制')
    assert.equal(a.body.task.progressIsEvidenceEcho, false)
    assert.deepEqual(a.body.task.evidencePoints, [])
    assert.deepEqual(a.body.task.relations.dependencies, [])
    assert.deepEqual(a.body.task.relations.children, [])
    assert.ok(a.body.task.updatedAt)
    assert.match(a.body.task.conclusion, /正在推进/)
    assert.deepEqual(a.body.task.brief, { question: '现在在做什么？', basis: 'progress', lead: '短信发送与校验已联调，还差发送频率限制', points: [] }, 'the doing brief carries the concise display lead without the repeated title')
    assert.ok(a.body.task.history.some((entry) => entry.label === '记录决策'))
    assert.equal(a.text.includes(rootA), false, 'absolute root must not leak')
    assert.equal(a.text.includes(world.home), false, 'user home must not leak')

    const b = await fetchJson(port, `/api/detail?id=${encodeURIComponent(idB)}&task=T-0001`)
    assert.equal(b.status, 200, b.text)
    assert.equal(b.body.project.name, 'project-beta')
    assert.equal(b.body.task.title, '另一个项目里的同号任务')
    assert.notEqual(a.body.task.title, b.body.task.title)

    const archived = await fetchJson(port, `/api/detail?id=${encodeURIComponent(idA)}&task=T-0002`)
    assert.equal(archived.status, 200, archived.text)
    assert.equal(archived.body.task.archived, true)
    assert.equal(archived.body.task.status, 'done')
    assert.equal(archived.body.task.statusLabel, '已归档')
    assert.equal(archived.body.task.doneVersion, 'v1.0.0')
    assert.equal(archived.body.task.evidence, '验收测试 12/12 通过')
    assert.deepEqual(archived.body.task.evidencePoints, ['验收测试 12/12 通过'])
    assert.equal(archived.body.task.progress, null, 'T-0523: completion no longer copies evidence into progress')
    assert.equal(archived.body.task.progressIsEvidenceEcho, false)
    assert.match(archived.body.task.summary, /最终结果与验收记录见 doneEvidence/, 'T-0524: done summary carries the final-result body')
    assert.ok(archived.body.task.archivedAt)
    assert.ok(archived.body.task.history.length > 0)
    assert.equal(archived.body.task.brief.question, '这项任务交付了什么？')
    assert.equal(archived.body.task.brief.basis, 'evidence')
    assert.equal(archived.body.task.brief.lead, '已完成并归档。', 'the display lead is concise; the full conclusion keeps the task title')
    assert.deepEqual(archived.body.task.brief.points, ['验收测试 12/12 通过'])
    assert.equal(archived.body.task.conclusion, '已完成并归档「已归档的旧任务」。验收测试 12/12 通过。')

    const invalidCases = [
      [`/api/detail?task=T-0001`, 400, 'MISSING_PROJECT_ID'],
      [`/api/detail?id=&task=T-0001`, 400, 'MISSING_PROJECT_ID'],
      [`/api/detail?id=${idA}&id=${idA}&task=T-0001`, 400, 'INVALID_PROJECT_ID'],
      [`/api/detail?id=${idA}`, 400, 'MISSING_TASK_ID'],
      [`/api/detail?id=${idA}&task=`, 400, 'MISSING_TASK_ID'],
      [`/api/detail?id=${idA}&task=2233`, 400, 'INVALID_TASK_ID'],
      [`/api/detail?id=${idA}&task=t-0001`, 400, 'INVALID_TASK_ID'],
      [`/api/detail?id=${idA}&task=T-0001x`, 400, 'INVALID_TASK_ID'],
      [`/api/detail?id=${idA}&task=T-abc`, 400, 'INVALID_TASK_ID'],
      [`/api/detail?id=${idA}&task=T-0001&task=T-0001`, 400, 'INVALID_TASK_ID'],
      [`/api/detail?id=prj_ffffffffffffffffffffffff&task=T-0001`, 404, 'UNKNOWN_PROJECT'],
      [`/api/detail?id=..%2F..%2Fpackage.json&task=T-0001`, 404, 'UNKNOWN_PROJECT'],
      [`/api/detail?id=${encodeURIComponent(idA + '/../' + idB)}&task=T-0001`, 404, 'UNKNOWN_PROJECT'],
      [`/api/detail?id=${idA}&task=T-9999`, 404, 'TASK_NOT_FOUND'],
    ]
    for (const [target, expectedStatus, expectedCode] of invalidCases) {
      const response = await fetchJson(port, target)
      assert.equal(response.status, expectedStatus, `${target}: ${response.text}`)
      assert.equal(response.body.ok, false, target)
      assert.equal(response.body.code, expectedCode, target)
      assert.ok(response.body.message && response.body.message.length > 3, `clear message for ${target}`)
      assert.equal(response.text.includes('另一个项目里的同号任务'), false, 'invalid request must not open another task')
    }

    const html = await request(port, { path: `/detail?id=${idA}#T-0001` })
    assert.equal(html.status, 200)
    assert.match(html.headers['content-type'], /^text\/html/)
    assert.match(html.headers['content-security-policy'], /default-src 'none'/)
    assert.match(html.headers['content-security-policy'], /script-src 'self'/)
    assert.match(html.body, /\/assets\/detail\.js/)
    assert.equal(html.body.includes('把登录改成短信验证码'), false, 'server only returns a skeleton; hash is never sent')
    assert.equal(html.body.includes('涉及验证码发送'), false)
    const script = await request(port, { path: '/assets/detail.js' })
    assert.equal(script.status, 200)
    assert.match(script.headers['content-type'], /javascript/)
    assert.match(script.body, /window\.location\.hash/)
    assert.match(script.body, /\/api\/detail/)
    assert.equal(script.body.includes('innerHTML'), false, 'task text must only be rendered with textContent')
    const css = await request(port, { path: '/assets/detail.css' })
    assert.equal(css.status, 200)
    assert.match(css.headers['content-type'], /^text\/css/)

    const showBefore = runCli(world, rootA, ['show', 'T-0001', '--json'])
    assert.equal(showBefore.status, 0, showBefore.stderr)
    const registryBefore = await readFile(registryPath(world), 'utf8')
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const denied = await request(port, { method, path: `/api/detail?id=${idA}&task=T-0001`, headers: { 'Content-Type': 'application/json' } })
      assert.equal(denied.status, 405, `${method} must be read-only`)
      assert.equal(denied.headers.allow, 'GET, HEAD')
      assert.equal(JSON.parse(denied.body).code, 'METHOD_NOT_ALLOWED')
    }
    assert.equal((await request(port, { method: 'POST', path: '/detail' })).status, 405)
    assert.equal(runCli(world, rootA, ['show', 'T-0001', '--json']).stdout, showBefore.stdout, 'read-only detail requests must not change SQLite task data')
    assert.equal(await readFile(registryPath(world), 'utf8'), registryBefore)

    for (const target of ['/api/../tasks.json', '/../../package.json', '/assets/../config.json', '/api/file?path=package.json']) {
      const unknown = await request(port, { path: target })
      assert.equal(unknown.status, 404, target)
      assert.equal(unknown.body.includes('dsh-project-task'), false)
    }
    // /api/projects is now a deliberate read-only, path-free selector source.
    const projects = await fetchJson(port, '/api/projects')
    assert.equal(projects.status, 200)
    assert.equal(projects.body.ok, true)
    assert.ok(Array.isArray(projects.body.projects))
    assert.equal(
      projects.body.projects.every((entry) => Object.keys(entry).sort().join(',') === 'id,name,valid'),
      true,
      'project list exposes only id/name/valid, never root paths or task text',
    )
    const badHost = await request(port, { path: '/api/health', headers: { Host: 'evil.example' } })
    assert.equal(badHost.status, 403)
    const wrongPortHost = await request(port, { path: '/api/health', headers: { Host: `127.0.0.1:${port + 1}` } })
    assert.equal(wrongPortHost.status, 403)
    assert.equal((await request(port, { path: '/api/health', headers: { Origin: 'http://evil.example' } })).status, 403)
    assert.equal((await request(port, { path: `/api/detail?id=${idA}&task=T-0001`, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
    const head = await request(port, { method: 'HEAD', path: '/api/health' })
    assert.equal(head.status, 200)
    assert.equal(head.body, '')
    assert.ok(Number(head.headers['content-length']) > 0)

    const update = runCli(world, rootA, ['update', 'T-0001', '--title', '更新后的白话标题', '--by', 'tester'])
    assert.equal(update.status, 0, update.stderr)
    const live = await fetchJson(port, `/api/detail?id=${idA}&task=T-0001`)
    assert.equal(live.status, 200, live.text)
    assert.equal(live.body.task.title, '更新后的白话标题')
  } finally {
    if (started) await started.close()
    delete process.env.PTASK_DB_PATH
    await cleanupWorld(world)
  }
})
