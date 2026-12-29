import test from 'node:test'
import assert from 'node:assert/strict'
import { TEST_HOME } from '../test-support/home.mjs'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { databaseInfo } from '../lib/database.js'
import { API_CHANNEL, registerConnectionRoutes } from '../lib/http.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false }, history: { enabled: true } })

function mount(configOf) {
  const routes = new Map()
  const ctx = { get: () => undefined, connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => {} } } } }
  registerConnectionRoutes(ctx, configOf, '/dsh-project-task')
  const request = (suffix, init) => routes.get(`${API_CHANNEL}/dsh-project-task${suffix.split('?')[0]}`).fetch(new Request(`http://localhost${API_CHANNEL}/dsh-project-task${suffix}`, init))
  return { routes, request }
}

test('plugin settings API reports bundled skill targets and only force replaces conflicting foreign entries', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-skills-ui-'))
  try {
    await act(root, CONFIG, { action: 'create', title: '技能安装项目' }, 'tester')
    const id = databaseInfo(root).projectId
    const { routes, request } = mount(() => CONFIG)
  assert.equal(routes.size, 16)

    const initial = await (await request(`/skills?projectId=${id}`, { method: 'GET' })).json()
    assert.equal(initial.ok, true)
    assert.equal(initial.selectedProjectId, id)
    assert.deepEqual(initial.skills, ['project-task-board', 'boss-communication'])
    assert.equal(initial.targets.length, 8, 'project + seven local tool targets')
    const projectRow = initial.targets.find((row) => row.name === 'project')
    assert.deepEqual(projectRow.skills, [{ name: 'project-task-board', state: 'missing', installed: false }, { name: 'boss-communication', state: 'missing', installed: false }])
    assert.equal(projectRow.installed, false); assert.equal(projectRow.installedCount, 0)
    assert.equal(projectRow.path, path.join(root, '.agents', 'skills'))

    const install = (targets, force = false) => request('/skills/install', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: id, targets, force }),
    })
    const installed = await (await install(['project'])).json()
    assert.equal(installed.ok, true)
    assert.equal(installed.complete, true)
    assert.ok(installed.results.every((item) => item.state === 'linked'))
    assert.equal(lstatSync(path.join(root, '.agents', 'skills', 'project-task-board')).isSymbolicLink(), true)
    assert.equal(lstatSync(path.join(root, '.agents', 'skills', 'boss-communication')).isSymbolicLink(), true)
    assert.equal(installed.status.targets.find((row) => row.name === 'project').state, 'linked')

    // Simulate an older/different existing copy at the DSH global target.
    const dshSkill = path.join(TEST_HOME, '.dsh', 'skills', 'project-task-board')
    await mkdir(dshSkill, { recursive: true })
    await writeFile(path.join(dshSkill, 'SKILL.md'), '# foreign copy\n', 'utf8')
    const conflict = await (await install(['dsh'])).json()
    assert.equal(conflict.ok, true, 'the API call succeeds while reporting per-skill conflicts')
    assert.equal(conflict.complete, false)
    const blocked = conflict.results.find((item) => item.skill === 'project-task-board')
    assert.notEqual(blocked.state, 'linked')
    assert.equal(existsSync(path.join(dshSkill, 'SKILL.md')), true, 'normal sync never overwrites a foreign directory')
    assert.equal(conflict.status.targets.find((row) => row.name === 'dsh').skills.find((item) => item.name === 'project-task-board').state, 'foreign')

    const forced = await (await install(['dsh'], true)).json()
    assert.equal(forced.complete, true)
    assert.ok(forced.results.every((item) => item.state === 'linked'))
    assert.equal(lstatSync(dshSkill).isSymbolicLink(), true, 'explicit force replaces the conflict with a link to bundled source')
    assert.equal(existsSync(path.join(dshSkill, 'SKILL.md')), true, 'linked skill exposes source SKILL.md')

    const invalidTarget = await install(['not-a-real-tool'])
    assert.equal(invalidTarget.status, 400)
    assert.equal((await invalidTarget.json()).code, 'INVALID')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
