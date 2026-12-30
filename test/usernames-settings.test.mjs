import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { act, getPeople, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { emptyBoard, TodoError } from '../lib/model.js'
import { initializeProject, databaseInfo, configuredUsernames, getGlobalUsername, listProjectRecords, projectKey, projectRecordByKey, setGlobalUsername, setProjectUsername, setProjectUsernameById } from '../lib/database.js'
import { initOrg } from '../lib/org.js'
import { API_CHANNEL, registerConnectionRoutes, registerHttp } from '../lib/http.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const CONFIG = normalizeConfig({ version: { auto: false, require: false }, history: { enabled: true } })

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-username-'))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('global username is the fallback; a non-empty project username overrides it and clearing falls back again', async () => {
  await withRoot(async (rootA) => {
    await withRoot(async (rootB) => {
      assert.equal(getGlobalUsername(), '')
      setGlobalUsername('  全局甲  ')
      assert.equal(getGlobalUsername(), '全局甲')
      assert.deepEqual(configuredUsernames(rootA), { globalUsername: '全局甲', projectUsername: '', effectiveUsername: '全局甲', source: 'global' })
      assert.equal(projectRecordByKey(projectKey(rootA)), null, 'reading configured usernames must not create project rows')

      setProjectUsername(rootA, ' 项目乙 ')
      assert.deepEqual(configuredUsernames(rootA), { globalUsername: '全局甲', projectUsername: '项目乙', effectiveUsername: '项目乙', source: 'project' })
      assert.deepEqual(configuredUsernames(rootB), { globalUsername: '全局甲', projectUsername: '', effectiveUsername: '全局甲', source: 'global' }, 'other projects keep the global fallback')

      setProjectUsername(rootA, '')
      assert.deepEqual(configuredUsernames(rootA), { globalUsername: '全局甲', projectUsername: '', effectiveUsername: '全局甲', source: 'global' })
      const record = projectRecordByKey(projectKey(rootA))
      setProjectUsernameById(record.id, '项目丙')
      assert.equal(configuredUsernames(rootA).effectiveUsername, '项目丙')
      assert.equal(listProjectRecords().find((project) => project.id === record.id).username, '项目丙')

      assert.throws(() => setGlobalUsername('名'.repeat(81)), (error) => error instanceof TodoError && error.code === 'INVALID')
      assert.throws(() => setProjectUsername(rootA, '坏\n名字'), (error) => error instanceof TodoError && error.code === 'INVALID')
    })
  })
})

test('CLI and service use project username over global username, including when it is not a git author', async (t) => {
  await withRoot(async (root) => {
    initializeProject(root, CONFIG, emptyBoard('identity-demo'))
    await initOrg(root, CONFIG)
    setGlobalUsername('全局甲')
    setProjectUsername(root, '项目乙')
    const who = spawnSync(process.execPath, [BIN, '--root', root, 'whoami', '--json'], { encoding: 'utf8', windowsHide: true, env: testEnv() })
    assert.equal(who.status, 0, who.stderr || who.stdout)
    const before = JSON.parse(who.stdout)
    assert.equal(before.person, '项目乙')
    assert.equal(before.actor, '项目乙')
    assert.equal(before.personSource, 'project-username')

    if (spawnSync('git', ['--version'], { windowsHide: true }).status === 0) {
      for (const args of [['init', '-q'], ['config', 'user.name', 'GitAuthor'], ['config', 'user.email', 'git@example.invalid']]) {
        assert.equal(spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).status, 0)
      }
      const { writeFileSync } = await import('node:fs')
      writeFileSync(path.join(root, 'README.md'), 'identity fixture\n')
      assert.equal(spawnSync('git', ['add', 'README.md'], { cwd: root, windowsHide: true }).status, 0)
      assert.equal(spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: root, windowsHide: true }).status, 0)
      // The repository has a git author (GitAuthor), yet the configured project username is deliberately different.
      const created = spawnSync(process.execPath, [BIN, '--root', root, 'create', '--title', '配置身份创建', '--json'], { encoding: 'utf8', windowsHide: true, env: testEnv() })
      assert.equal(created.status, 0, created.stderr || created.stdout)
      const task = JSON.parse(created.stdout).task
      assert.equal(task.createdBy, '项目乙')
      const people = await getPeople(root, CONFIG, { cwd: root })
      assert.ok(people.people.some((person) => person.name === '项目乙' && person.source === 'me'), 'configured identity is selectable even though it is not in git log')
      assert.ok(people.people.some((person) => person.name === 'GitAuthor'), 'git authors remain selectable')
    } else {
      t.diagnostic('git unavailable: skipped non-git-author validation fixture')
    }

    setProjectUsername(root, '')
    const globalWho = spawnSync(process.execPath, [BIN, '--root', root, 'whoami', '--json'], { encoding: 'utf8', windowsHide: true, env: testEnv() })
    assert.equal(globalWho.status, 0, globalWho.stderr || globalWho.stdout)
    assert.equal(JSON.parse(globalWho.stdout).person, '全局甲')
    assert.equal(JSON.parse(globalWho.stdout).personSource, 'global-username')
  })
})

function mount(configOf) {
  const routes = new Map()
  const ctx = {
    get: () => undefined,
    connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => {} } } },
  }
  registerConnectionRoutes(ctx, configOf, '/dsh-project-task')
  const route = (suffix) => routes.get(`${API_CHANNEL}/dsh-project-task${suffix.split('?')[0]}`)
  const request = (suffix, init) => route(suffix).fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task${suffix}`, init))
  return { routes, route, request }
}

test('native settings API reads/saves usernames and exports/imports project JSON backups', async () => {
  await withRoot(async (root) => {
    await act(root, CONFIG, { action: 'create', title: '备份里的原始任务', priority: 'P1', by: 'tester' }, 'tester')
    setGlobalUsername('全局甲')
    const id = databaseInfo(root).projectId
    const { routes, request } = mount(() => CONFIG)

    const listed = await (await request('/settings', { method: 'GET' })).json()
    assert.equal(listed.ok, true)
    assert.equal(listed.globalUsername, '全局甲')
    assert.equal(listed.selectedProjectId, id)
    assert.equal(listed.projects.find((project) => project.id === id).effectiveUsername, '全局甲')

    const save = (body) => request('/settings/username', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    let saved = await (await save({ scope: 'project', projectId: id, username: '项目乙' })).json()
    assert.equal(saved.ok, true)
    assert.equal(saved.saved.scope, 'project')
    assert.equal(saved.projects.find((project) => project.id === id).effectiveUsername, '项目乙')
    assert.deepEqual(configuredUsernames(root), { globalUsername: '全局甲', projectUsername: '项目乙', effectiveUsername: '项目乙', source: 'project' })

    saved = await (await save({ scope: 'project', projectId: id, username: '' })).json()
    assert.equal(saved.projects.find((project) => project.id === id).effectiveUsername, '全局甲')
    saved = await (await save({ scope: 'global', username: '全局改' })).json()
    assert.equal(saved.globalUsername, '全局改')
    assert.equal(configuredUsernames(root).effectiveUsername, '全局改')

    const exported = await request(`/settings/export?projectId=${id}`, { method: 'GET' })
    assert.equal(exported.status, 200)
    assert.match(exported.headers.get('content-type'), /^application\/json/)
    assert.match(exported.headers.get('content-disposition'), /attachment; filename="ptask-backup-.*\.json"/)
    const text = await exported.text()
    const backup = JSON.parse(text)
    assert.equal(backup.kind, 'ptask.snapshot')
    assert.equal(backup.files['tasks.json'].tasks.length, 1)
    assert.equal(backup.files['tasks.json'].tasks[0].title, '备份里的原始任务')

    await act(root, CONFIG, { action: 'create', title: '导出后新增的任务', priority: 'P0', by: 'tester' }, 'tester')
    assert.equal((await getState(root, CONFIG)).board.tasks.length, 2)
    const imported = await request('/settings/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: id, text }) })
    assert.equal(imported.status, 200)
    const result = await imported.json()
    assert.equal(result.ok, true)
    assert.equal(result.tasks, 1)
    assert.equal(result.archived, 0)
    assert.equal(result.settings.projects.find((project) => project.id === id).effectiveUsername, '全局改')
    assert.deepEqual((await getState(root, CONFIG)).board.tasks.map((task) => task.title), ['备份里的原始任务'])

    const bad = await request('/settings/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: id, text: '{ broken' }) })
    assert.equal(bad.status, 400)
    assert.equal((await bad.json()).code, 'PARSE_ERROR')
    const missing = await request('/settings/export?projectId=999999', { method: 'GET' })
    assert.equal(missing.status, 400)
    assert.equal((await missing.json()).code, 'NOT_FOUND')
  // 13 routes: task-mode (M-0054) and version-prompt (T-0538) were removed.
  assert.equal(routes.size, 13)
  assert.equal(routes.has(`${API_CHANNEL}/dsh-project-task/settings/task-mode`), false, 'the removed task-mode settings route is not mounted')
  assert.equal(routes.has(`${API_CHANNEL}/dsh-project-task/settings/version-prompt`), false, 'the removed version-prompt settings route is not mounted')
  })
})

test('settings prefer initialized projects and the skills view omits any project skills directory that does not exist', async () => {
  await withRoot(async (rootA) => {
    await withRoot(async (rootB) => {
      await act(rootA, CONFIG, { action: 'create', title: '初始化项目', priority: 'P1', by: 'tester' }, 'tester')
      const idA = databaseInfo(rootA).projectId
      await mkdir(path.join(rootA, 'docs', 'ptask'), { recursive: true })
      await writeFile(path.join(rootA, 'docs', 'ptask', 'config.json'), '{}\n', 'utf8')
      await mkdir(path.join(rootA, '.agents', 'skills'), { recursive: true })
      await act(rootB, CONFIG, { action: 'create', title: '较新的自动登记项目', priority: 'P1', by: 'tester' }, 'tester')
      const idB = databaseInfo(rootB).projectId
      const { request } = mount(() => CONFIG)

      const listed = await (await request('/settings', { method: 'GET' })).json()
      assert.equal(listed.selectedProjectId, idA, 'an initialized project wins over a newer auto-registration')
      assert.equal(listed.projects.some((project) => project.id === idB), false, 'uninitialized registrations are hidden when initialized projects exist')

      const preferred = await (await request('/settings/skills', { method: 'GET' })).json()
      assert.equal(preferred.projectId, idA)
      assert.ok(preferred.targets.some((target) => target.id === 'project'), 'the existing .agents/skills directory is shown')

      const withoutDir = await (await request(`/settings/skills?projectId=${idB}`, { method: 'GET' })).json()
      assert.equal(withoutDir.projectId, idB)
      assert.equal(withoutDir.targets.some((target) => target.id === 'project'), false, 'a project skills directory that does not exist is not displayed')
      assert.equal(withoutDir.command.includes(path.join(rootB, '.agents', 'skills')), false, 'the copied command never mentions the missing directory')
      assert.equal(withoutDir.targets.some((target) => target.id === 'agents'), false, 'the isolated test home has no common agent directories')

      await mkdir(path.join(rootB, '.agents', 'skills'), { recursive: true })
      const withDir = await (await request(`/settings/skills?projectId=${idB}`, { method: 'GET' })).json()
      const project = withDir.targets.find((target) => target.id === 'project')
      assert.ok(project)
      assert.equal(project.state, 'missing')
      assert.equal(project.skillPath, path.join(rootB, '.agents', 'skills', 'ptask-workflow'))
    })
  })
})

test('legacy POST settings route requires the local plugin client header and never accepts task mutations', async () => {
  let handler = null
  const ctx = { get: () => undefined, webServer: { register: (entry) => { handler = entry.handler; return () => {} } } }
  registerHttp(ctx, () => CONFIG, '/dsh-project-task')
  const call = (method, url, headers = {}, body = '') => new Promise((resolve, reject) => {
    const req = { method, url, headers, socket: { remoteAddress: '127.0.0.1' } }
    if (body) req[Symbol.asyncIterator] = async function* () { yield Buffer.from(body) }
    const out = {}
    const res = { statusCode: 200, setHeader(name, value) { out[name.toLowerCase()] = value }, end(chunk) { resolve({ status: this.statusCode, headers: out, body: Buffer.from(String(chunk)).toString('utf8') }) } }
    Promise.resolve(handler(req, res)).catch(reject)
  })
  const unauthenticated = await call('POST', '/dsh-project-task/settings/username', { 'content-type': 'application/json' }, '{"scope":"global","username":"攻击者"}')
  assert.equal(unauthenticated.status, 403)
  assert.equal(JSON.parse(unauthenticated.body).code, 'FORBIDDEN')
  assert.equal(getGlobalUsername() === '攻击者', false)
  const mutation = await call('POST', '/dsh-project-task/action', { 'x-dsh-project-task-client': '1' }, '{"action":"create","title":"绕过 CLI"}')
  assert.equal(mutation.status, 405)
  assert.equal(mutation.headers.allow, 'GET')
  const removedSkills = await call('POST', '/dsh-project-task/skills/install', { 'x-dsh-project-task-client': '1', 'content-type': 'application/json' }, '{"targets":["dsh"]}')
  assert.equal(removedSkills.status, 405, 'the skill install endpoint is no longer mounted')
})
