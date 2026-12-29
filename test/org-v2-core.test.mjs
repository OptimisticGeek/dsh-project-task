/**
 * org v2 core: versions + milestones (no stages), task→milestone direct link,
 * the v1→v2 upgrade path and the one-time database migration.
 *
 * Covers the T-0431 acceptance criteria: schema upgrade, migration dry-run,
 * correct derivations. Boss decisions baked in (2026-12-28): stages are
 * discarded outright, existing milestones fold into one archived baseline
 * version (v0.1.0), the version code is the release number.
 */
import '../test-support/home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_MILESTONE,
  DEFAULT_VERSION,
  MILESTONE_VERSION,
  VERSION_CODE_RE,
  fail,
  nowIso,
} from '../lib/model.js'
import {
  emptyOrg,
  milestoneVersionLabel,
  nextVersionCode,
  normalizeOrg,
  orgStoreFor,
  upgradeV1ToV2,
  validateOrg,
} from '../lib/org.js'
import { buildContext, decorateState, decorateTask } from '../lib/derive.js'
import { ensureProject, globalDatabasePath, orgV2MigrationPlan, runOrgV2Migration } from '../lib/database.js'

const iso = () => nowIso()

function v1Fixture() {
  return {
    version: 1,
    revision: 3,
    updatedAt: iso(),
    nextMilestoneId: 3,
    nextStageId: 3,
    milestones: [
      { code: 'default', name: '默认', description: '', status: 'active', order: 0, dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 0 },
      { code: 'M-0001', name: '旧里程碑一', description: '', status: 'done', order: 0, dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 1 },
      { code: 'M-0002', name: '旧里程碑二', description: '', status: 'active', order: 1, dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 1 },
    ],
    stages: [
      { code: 'default', milestoneCode: 'default', name: '未分类', description: '', status: 'active', order: 0, dependsOnStage: [], dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 0 },
      { code: 'S-0001', milestoneCode: 'M-0001', name: '阶段一', description: '丢弃我', status: 'done', order: 0, dependsOnStage: [], dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 1 },
      { code: 'S-0002', milestoneCode: 'M-0002', name: '阶段二', description: '也丢弃我', status: 'active', order: 0, dependsOnStage: [], dependsOnMilestone: [{ code: 'S-0001' }], createdAt: iso(), updatedAt: iso(), revision: 1 },
    ],
  }
}

function v1Tasks() {
  const base = { priority: 'P2', urgency: 3, holder: null, notes: '', tags: [], context: {}, dependsOn: [], preconditions: [], resources: [], causedBy: [], causes: [], revision: 0 }
  return [
    { ...base, id: 'T-0001', parentId: null, title: '任务一', status: 'done', stageCode: 'S-0001', createdAt: iso(), updatedAt: iso(), doneAt: iso() },
    { ...base, id: 'T-0002', parentId: null, title: '任务二', status: 'open', stageCode: 'default', createdAt: iso(), updatedAt: iso() },
    { ...base, id: 'T-0003', parentId: null, title: '任务三', status: 'open', stageCode: 'S-0002', createdAt: iso(), updatedAt: iso() },
  ]
}

test('emptyOrg is org v2 with only the default inbox milestone', () => {
  const org = emptyOrg()
  assert.equal(org.version, MILESTONE_VERSION)
  assert.equal(org.version, 2)
  assert.deepEqual(org.versions, [])
  assert.equal(org.milestones.length, 1)
  assert.equal(org.milestones[0].code, DEFAULT_MILESTONE)
  assert.equal(org.milestones[0].versionCode, null)
  assert.equal(org.stages, undefined)
  validateOrg(org)
})

test('version codes follow v{x.y.z} and nextVersionCode bumps the minor from the highest code', () => {
  assert.ok(VERSION_CODE_RE.test('v0.1.0'))
  assert.ok(VERSION_CODE_RE.test('v4.10.0'))
  assert.ok(!VERSION_CODE_RE.test('V4.10.0'))
  assert.ok(!VERSION_CODE_RE.test('v4.10'), 'legacy two-part codes are no longer the default shape')
  assert.ok(!VERSION_CODE_RE.test('v4'))
  assert.equal(nextVersionCode([]), 'v0.1.0')
  assert.equal(nextVersionCode([{ code: 'v0.0' }]), 'v0.1.0', 'the legacy baseline alias never seeds the series')
  assert.equal(nextVersionCode([{ code: 'v0.1.0' }]), 'v0.2.0')
  assert.equal(nextVersionCode([{ code: 'v1.0.0' }, { code: 'v4.10.0' }]), 'v4.11.0')
  assert.equal(nextVersionCode([{ code: 'v2.3.4' }]), 'v2.4.0', 'minor bump resets the patch')
})

test('createVersion never auto-codes: requires a user-confirmed explicit code and a name, and creates no empty default milestone', async () => {
  const root = path.join(process.env.TEST_HOME_ROOT || process.env.USERPROFILE, 'org-v2-create')
  const store = orgStoreFor(root, {})
  await store.mutate('seed', 'test', (org) => { org.versions = []; org.milestones = [org.milestones.find((entry) => entry.code === DEFAULT_MILESTONE)] })
  await assert.rejects(
    () => store.createVersion({ name: '层级模型重构', description: '目标/范围/验收口径' }, 'test'),
    (error) => error.code === 'INVALID' && /版本号必须由用户确认/.test(error.message) && /v0\.1\.0/.test(error.message),
    'omitting the code must fail with candidate hints instead of auto-numbering',
  )
  assert.equal((await store.read()).versions.length, 0, 'a refused create leaves the org untouched')
  const first = await store.createVersion({ code: 'v0.1.0', name: '层级模型重构', description: '目标/范围/验收口径' }, 'test')
  assert.equal(first.result.version.code, 'v0.1.0')
  assert.equal(first.result.milestone, undefined, 'no implicit placeholder milestone is created')
  const explicit = await store.createVersion({ code: 'V4.10.0', name: '显式版本', description: '目标/范围/验收口径' }, 'test')
  assert.equal(explicit.result.version.code, 'v4.10.0')
  await assert.rejects(() => store.createVersion({ name: '重复编码', code: 'v4.10.0', description: '目标/范围/验收口径' }, 'test'), (error) => error.code === 'CONFLICT')
  await assert.rejects(() => store.createVersion({ name: '', code: 'v5.0.0' }, 'test'), (error) => error.code === 'INVALID')
  await assert.rejects(() => store.createVersion({ name: '缺目标', code: 'v9.9.9' }, 'test'), (error) => error.code === 'INVALID' && /明确目标|--description/.test(error.message))
  await assert.rejects(() => store.createVersion({ name: '坏编码', code: '4.10', description: '目标/范围/验收口径' }, 'test'), (error) => error.code === 'INVALID')
  await assert.rejects(() => store.createVersion({ name: '旧格式', code: 'v4.10', description: '目标/范围/验收口径' }, 'test'), (error) => error.code === 'INVALID')
  const after = await store.read()
  assert.equal(after.versions.length, 2)
  assert.equal(after.milestones.length, 1, 'only the inbox default milestone remains')
  validateOrg(after)
})

test('createMilestone gates on explicit goal + deliverable and version membership', async () => {
  const root = path.join(process.env.TEST_HOME_ROOT || process.env.USERPROFILE, 'org-v2-gate')
  const store = orgStoreFor(root, {})
  await store.mutate('seed', 'test', (org) => { org.versions = []; org.milestones = [org.milestones.find((entry) => entry.code === DEFAULT_MILESTONE)] })
  // No version at all → hard block.
  await assert.rejects(
    () => store.createMilestone({ name: '无版本里程碑', description: '目标', deliverable: '交付物' }, 'test'),
    (error) => error.code === 'INVALID' && /active/.test(error.message),
  )
  await store.createVersion({ code: 'v1.0.0', name: '版本一', description: '说明' }, 'test')
  // Version exists but is planning and none is active → still blocked without --version.
  await assert.rejects(
    () => store.createMilestone({ name: '缺版本', description: '目标', deliverable: '交付物' }, 'test'),
    (error) => error.code === 'INVALID',
  )
  // Missing goal / deliverable → hard block even with an explicit version.
  await assert.rejects(
    () => store.createMilestone({ name: '缺目标', versionCode: 'v1.0.0', deliverable: '交付物' }, 'test'),
    (error) => error.code === 'INVALID' && /目标/.test(error.message),
  )
  await assert.rejects(
    () => store.createMilestone({ name: '缺交付物', versionCode: 'v1.0.0', description: '目标' }, 'test'),
    (error) => error.code === 'INVALID' && /交付物/.test(error.message),
  )
  // Unknown version → NOT_FOUND.
  await assert.rejects(
    () => store.createMilestone({ name: '坏版本', versionCode: 'v9.9.0', description: '目标', deliverable: '交付物' }, 'test'),
    (error) => error.code === 'NOT_FOUND',
  )
  // Explicit planning version passes; seq continues inside the version.
  const created = await store.createMilestone({ name: '里程碑甲', versionCode: 'v1.0.0', description: '目标与范围', deliverable: '可验收交付物', acceptanceCriteria: '标准1,标准2' }, 'test')
  assert.equal(created.result.milestone.versionCode, 'v1.0.0')
  assert.equal(created.result.milestone.versionSeq, 1)
  assert.equal(created.result.warning, '')
  const noCriteria = await store.createMilestone({ name: '里程碑乙', versionCode: 'v1.0.0', description: '目标', deliverable: '交付物' }, 'test')
  assert.match(noCriteria.result.warning, /验收标准/)
  const org = await store.read()
  validateOrg(org)
  const active = org.versions.find((entry) => entry.code === 'v1.0.0')
  assert.equal(active.status, 'planning')
})

test('version flow enforces a single active release train', async () => {
  const root = path.join(process.env.TEST_HOME_ROOT || process.env.USERPROFILE, 'org-v2-flow')
  const store = orgStoreFor(root, {})
  await store.mutate('seed', 'test', (org) => { org.versions = []; org.milestones = [org.milestones.find((entry) => entry.code === DEFAULT_MILESTONE)] })
  await store.createVersion({ code: 'v1.0.0', name: '一', description: '目标/范围/验收口径' }, 'test')
  await store.createVersion({ code: 'v1.1.0', name: '二', description: '目标/范围/验收口径' }, 'test')
  await store.activateVersion('v1.0.0', 'test')
  await assert.rejects(() => store.activateVersion('v1.1.0', 'test'), (error) => error.code === 'CONFLICT')
  await assert.rejects(() => store.updateVersion('v1.1.0', { status: 'released' }, 'test'), (error) => error.code === 'INVALID')
  await store.releaseVersion('v1.0.0', 'test')
  const afterRelease = await store.read()
  assert.equal(afterRelease.versions.find((entry) => entry.code === 'v1.0.0').releasedAt !== null, true)
  await store.activateVersion('v1.1.0', 'test')
  await store.archiveVersion('v1.1.0', 'test')
  await assert.rejects(() => store.updateVersion('v1.1.0', { status: 'active' }, 'test'), (error) => error.code === 'INVALID')
  await assert.rejects(() => store.deleteVersion(DEFAULT_VERSION, 'test'), (error) => error.code === 'INVALID')
  const final = await store.read()
  validateOrg(final)
})

test('moving a milestone between versions renumbers it without counting its own old seq', async () => {
  const root = path.join(process.env.TEST_HOME_ROOT || process.env.USERPROFILE, 'org-v2-move')
  const store = orgStoreFor(root, {})
  await store.mutate('seed', 'test', (org) => { org.versions = []; org.milestones = [org.milestones.find((entry) => entry.code === DEFAULT_MILESTONE)] })
  await store.createVersion({ code: 'v1.0.0', name: '一', description: '目标/范围/验收口径' }, 'test')
  const moved = await store.createMilestone({ name: '将被移动', versionCode: 'v1.0.0', description: '目标', deliverable: '交付物' }, 'test')
  assert.equal(moved.result.milestone.versionSeq, 1)
  await store.createVersion({ code: 'v1.1.0', name: '二', description: '目标/范围/验收口径' }, 'test')
  // v1.1.0 has no auto milestone; the moved milestone becomes its seq 1.
  const after = await store.updateMilestone(moved.result.milestone.code, { versionCode: 'v1.1.0' }, 'test')
  assert.equal(after.result.milestone.versionCode, 'v1.1.0')
  assert.equal(after.result.milestone.versionSeq, 1)
  const org = await store.read()
  validateOrg(org)
  const v11 = org.versions.find((entry) => entry.code === 'v1.1.0')
  assert.equal(v11 !== null, true)
  const seqs = org.milestones.filter((entry) => entry.versionCode === 'v1.1.0').map((entry) => entry.versionSeq).sort()
  assert.deepEqual(seqs, [1])
})

test('milestone dependencies validate without false cycles, and real cycles are rejected', async () => {
  const root = path.join(process.env.TEST_HOME_ROOT || process.env.USERPROFILE, 'org-v2-deps')
  const store = orgStoreFor(root, {})
  await store.mutate('seed', 'test', (org) => { org.versions = []; org.milestones = [org.milestones.find((entry) => entry.code === DEFAULT_MILESTONE)] })
  await store.createVersion({ code: 'v1.0.0', name: '一', description: '目标/范围/验收口径' }, 'test')
  const upstream = await store.createMilestone({ name: '上游', versionCode: 'v1.0.0', description: '目标', deliverable: '交付物' }, 'test')
  const downstream = await store.createMilestone({ name: '下游', versionCode: 'v1.0.0', description: '目标', deliverable: '交付物' }, 'test')
  // Regression (T-0435 found): detectCycle must mark fully-explored nodes, or
  // every dependency edge false-positives as DEPENDENCY_CYCLE.
  await store.addMilestoneDep(downstream.result.milestone.code, upstream.result.milestone.code, '', 'test')
  const withDep = await store.read()
  validateOrg(withDep)
  const dep = withDep.milestones.find((entry) => entry.code === downstream.result.milestone.code).dependsOnMilestone
  assert.equal(dep.length, 1)
  assert.equal(dep[0].code, upstream.result.milestone.code)
  // A real cycle is still rejected.
  await assert.rejects(
    () => store.addMilestoneDep(upstream.result.milestone.code, downstream.result.milestone.code, '', 'test'),
    (error) => error.code === 'DEPENDENCY_CYCLE',
  )
  // derive: an unmet upstream makes the downstream milestone blocked_by_upstream.
  const { milestoneEffectiveStatus } = await import('../lib/derive.js')
  const { buildContext } = await import('../lib/derive.js')
  const ctx = buildContext({ board: { tasks: [] }, archive: { tasks: [] }, org: withDep })
  const downstreamOrg = ctx.milestones.get(downstream.result.milestone.code)
  assert.equal(milestoneEffectiveStatus(downstreamOrg, ctx), 'blocked_by_upstream')
  // Completing the upstream clears the derived block.
  await store.updateMilestone(upstream.result.milestone.code, { status: 'done', evidence: '已验收' }, 'test')
  const doneOrg = await store.read()
  const ctx2 = buildContext({ board: { tasks: [] }, archive: { tasks: [] }, org: doneOrg })
  assert.equal(milestoneEffectiveStatus(ctx2.milestones.get(downstream.result.milestone.code), ctx2), 'active')
})

test('normalizeOrg upgrades a v1 org in memory: stages dropped, baseline v0.1.0 assigned', () => {
  const upgraded = upgradeV1ToV2({ org: v1Fixture(), board: { tasks: v1Tasks() } })
  assert.equal(upgraded.stats.stagesDropped, 3)
  assert.equal(upgraded.stats.versionCreated, true)
  assert.equal(upgraded.stats.milestonesAssigned, 2)
  assert.equal(upgraded.stats.tasksRemapped, 3)
  const org = upgraded.org
  assert.equal(org.version, 2)
  assert.equal(org.stages, undefined)
  assert.equal(org.nextStageId, undefined)
  const baseline = org.versions.find((entry) => entry.code === DEFAULT_VERSION)
  assert.equal(baseline.status, 'archived')
  const byCode = new Map(org.milestones.map((entry) => [entry.code, entry]))
  assert.equal(byCode.get('default').name, '需求池', 'legacy inbox milestone is normalized to 需求池')
  assert.equal(byCode.get('default').versionCode, null)
  assert.equal(byCode.get('M-0001').versionCode, DEFAULT_VERSION)
  assert.equal(byCode.get('M-0001').versionSeq, 1)
  assert.equal(byCode.get('M-0002').versionSeq, 2)
  assert.equal(byCode.get('M-0001').name, '旧里程碑一')
  assert.equal(upgraded.board.tasks.find((task) => task.id === 'T-0001').milestoneCode, 'M-0001')
  assert.equal(upgraded.board.tasks.find((task) => task.id === 'T-0002').milestoneCode, 'default')
  assert.equal(upgraded.board.tasks.find((task) => task.id === 'T-0003').milestoneCode, 'M-0002')
  for (const task of upgraded.board.tasks) assert.equal(task.stageCode, undefined)
  validateOrg(org)
  // normalizeOrg routes v1 documents through the same upgrade.
  const normalized = normalizeOrg(v1Fixture())
  assert.equal(normalized.version, 2)
  assert.equal(normalized.versions.length, 1)
  validateOrg(normalized)
  // Idempotent: v2 input passes through untouched.
  const again = upgradeV1ToV2({ org })
  assert.equal(again.stats.versionCreated, false)
  assert.equal(again.org.versions.length, 1)
})

test('derive projects task → milestone → version with labels and progress', () => {
  const { org, board } = (() => {
    const upgraded = upgradeV1ToV2({ org: v1Fixture(), board: { version: 4, project: 'demo', nextId: 4, revision: 1, updatedAt: iso(), tasks: v1Tasks() } })
    return { org: upgraded.org, board: upgraded.board }
  })()
  const state = decorateState({ board, archive: { tasks: [] }, org, tags: { tags: [] } })
  assert.equal(state.stages, undefined)
  assert.equal(state.versions.length, 1)
  const baseline = state.versions[0]
  assert.equal(baseline.code, DEFAULT_VERSION)
  // T-0002 sits in the inbox (no version); only M-0001/M-0002 tasks count.
  assert.equal(baseline.progress.total, 2)
  assert.equal(baseline.progress.done, 1)
  assert.equal(baseline.milestoneCount, 2)
  assert.equal(baseline.doneMilestoneCount, 1)
  assert.equal(state.currentVersion, null)
  const t1 = state.board.tasks.find((task) => task.id === 'T-0001')
  assert.equal(t1.milestoneCode, 'M-0001')
  assert.equal(t1.milestoneLabel, 'v0.1.0-M1')
  assert.equal(t1.versionCode, 'v0.1.0')
  const t2 = state.board.tasks.find((task) => task.id === 'T-0002')
  assert.equal(t2.milestoneLabel, '需求池')
  assert.equal(t2.versionCode, null)
  const milestone = state.milestones.find((entry) => entry.code === 'M-0001')
  assert.equal(milestone.milestoneLabel, 'v0.1.0-M1')
  assert.equal(milestone.progress.done, 1)
  assert.equal(milestone.awaitingAcceptance, false)
  // decorateTask alone agrees with decorateState.
  const ctx = buildContext({ board, archive: { tasks: [] }, org })
  const decorated = decorateTask(board.tasks[0], ctx)
  assert.equal(decorated.milestoneLabel, 'v0.1.0-M1')
  assert.equal(milestoneVersionLabel({ code: 'default' }, null), '需求池')
})

test('active version becomes currentVersion with progress', () => {
  const org = normalizeOrg(v1Fixture())
  org.versions.push({ code: 'v1.0.0', name: '当前', description: '', status: 'active', order: 1, releasedAt: null, createdAt: iso(), updatedAt: iso(), revision: 0 })
  org.milestones.push({ code: 'M-0003', name: '新里程碑', description: '目标', status: 'active', order: 2, versionCode: 'v1.0.0', versionSeq: 1, dependsOnMilestone: [], acceptanceCriteria: [], deliverable: '交付物', acceptMode: 'self', reason: '', doneEvidence: '', signOff: '', acceptedAt: null, acceptedBy: '', createdAt: iso(), updatedAt: iso(), revision: 0 })
  validateOrg(org)
  const board = { version: 4, project: 'demo', nextId: 2, revision: 1, updatedAt: iso(), tasks: [{ id: 'T-0001', parentId: null, title: 'x', status: 'open', priority: 'P2', urgency: 3, milestoneCode: 'M-0003', tags: [], dependsOn: [], preconditions: [], resources: [], causedBy: [], causes: [], createdAt: iso(), updatedAt: iso(), revision: 0 }] }
  const state = decorateState({ board, archive: { tasks: [] }, org, tags: { tags: [] } })
  assert.equal(state.currentVersion.code, 'v1.0.0')
  assert.equal(state.currentVersion.progress.total, 1)
  assert.equal(state.versions.find((entry) => entry.code === 'v1.0.0').milestoneCount, 1)
})

/* ------------------------------------------------ database migration */

function createV1Database(file) {
  mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL UNIQUE,
      root TEXT NOT NULL,
      name TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      state_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE tasks (
      project_id INTEGER NOT NULL,
      task_id TEXT NOT NULL,
      parent_id TEXT,
      status TEXT NOT NULL,
      priority TEXT NOT NULL,
      holder TEXT,
      stage_code TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL,
      updated_at TEXT,
      task_json TEXT NOT NULL,
      PRIMARY KEY (project_id, task_id)
    );
  `)
  db.exec('PRAGMA user_version = 1')
  const org = v1Fixture()
  const tasks = v1Tasks()
  const stamp = iso()
  const inserted = db.prepare('INSERT INTO projects (project_key, root, name, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('demo-key', 'C:/demo', 'demo', JSON.stringify({ board: { version: 3, project: 'demo', nextId: 4, revision: 1, updatedAt: stamp }, archive: { version: 2, revision: 0, updatedAt: stamp }, org, tags: null }), stamp, stamp)
  const projectId = Number(inserted.lastInsertRowid)
  const upsert = db.prepare('INSERT INTO tasks (project_id, task_id, parent_id, status, priority, holder, stage_code, archived, position, updated_at, task_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  tasks.forEach((task, index) => {
    upsert.run(projectId, task.id, null, task.status, task.priority, null, task.stageCode, task.id === 'T-0003' ? 1 : 0, index, stamp, JSON.stringify(task))
  })
  db.close()
  return { projectId }
}

test('org-v2 migration: dry-run plans, apply rewrites everything, second run no-ops', async () => {
  const file = globalDatabasePath()
  // Earlier tests in this file already created a v2 database in the isolated
  // test home; start the migration scenario from a clean v1 fixture.
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
  createV1Database(file)
  const plan = orgV2MigrationPlan()
  assert.equal(plan.exists, true)
  assert.equal(plan.needsColumnRename, true)
  assert.equal(plan.summary.projects, 1)
  assert.equal(plan.summary.tasks, 3)
  assert.equal(plan.summary.stageTasks, 3)
  assert.equal(plan.summary.stagesToDrop, 3)
  assert.equal(plan.summary.baselineVersionsToCreate, 1)
  const dry = await runOrgV2Migration({ dryRun: true })
  assert.equal(dry.migrated, false)
  assert.equal(existsSync(file), true)
  const applied = await runOrgV2Migration({})
  assert.equal(applied.migrated, true)
  assert.ok(applied.backup && existsSync(applied.backup), 'backup must exist as the rollback point')
  const db = new DatabaseSync(file)
  try {
    const columns = db.prepare('PRAGMA table_info(tasks)').all().map((entry) => entry.name)
    assert.ok(columns.includes('milestone_code'))
    assert.ok(!columns.includes('stage_code'))
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
    const rows = db.prepare('SELECT task_id, milestone_code, task_json FROM tasks ORDER BY task_id').all()
    const byId = new Map(rows.map((row) => [row.task_id, row]))
    assert.equal(byId.get('T-0001').milestone_code, 'M-0001')
    assert.equal(byId.get('T-0002').milestone_code, 'default')
    assert.equal(byId.get('T-0003').milestone_code, 'M-0002')
    for (const row of rows) {
      const task = JSON.parse(row.task_json)
      assert.equal(task.stageCode, undefined)
      assert.equal(typeof task.milestoneCode, 'string')
    }
    const state = JSON.parse(db.prepare('SELECT state_json FROM projects').get().state_json)
    assert.equal(state.org.version, 2)
    assert.equal(state.org.stages, undefined)
    assert.equal(state.org.versions.length, 1)
    assert.equal(state.org.versions[0].code, DEFAULT_VERSION)
    assert.equal(state.org.versions[0].status, 'archived')
    const milestone = state.org.milestones.find((entry) => entry.code === 'M-0001')
    assert.equal(milestone.versionCode, DEFAULT_VERSION)
    assert.equal(milestone.versionSeq, 1)
  } finally {
    db.close()
  }
  const again = await runOrgV2Migration({})
  assert.equal(again.migrated, false)
  assert.match(again.message || '', /无需迁移/)
  // Post-migration, the guarded open path works (no stage_code column anymore).
  const row = ensureProject('C:/demo', {})
  assert.ok(row.id)
})
