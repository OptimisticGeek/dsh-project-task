/**
 * org v2 version-domain coverage (T-0435): the `ptask version` command family
 * end to end, the milestone creation gates, the retired stage surface, the
 * `--milestone` reference forms, the one-time `migrate org-v2` CLI migration
 * (dry-run → apply → verify → second no-op) and the status current-version
 * line. Everything runs against an isolated TEST_HOME ledger (test-support/
 * home.mjs); the migration scenario rebuilds a v1 database fixture like
 * test/org-v2-core.test.mjs but drives the CLI surface.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'
import { globalDatabasePath } from '../lib/database.js'
import { DEFAULT_VERSION, DEFAULT_MILESTONE, nowIso } from '../lib/model.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const ENV = { ...testEnv(), PTASK_SESSION: 'version-domain-test' }

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], { encoding: 'utf8', windowsHide: true, env: ENV })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-version-domain-'))
  try {
    assert.equal(run(root, ['init']).status, 0)
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('version numbers are user-confirmed: create refuses an omitted code with candidates, validates v{x.y.z} codes and creates no empty default milestone', async () => {
  await withRoot(async (root) => {
    // Boss decision 2026-12-29: never auto-number or auto-create a version.
    // Omitting the code fails and lists candidates for the user to choose from.
    const refused = json(root, ['version', 'create', '--name', '层级重构', '--description', '目标/范围/验收口径'])
    assert.equal(refused.status, 5)
    assert.match(refused.stderr, /版本号必须由用户确认/)
    assert.match(refused.stderr, /v0\.1\.0/)
    const refusedList = json(root, ['version', 'list'])
    assert.equal(refusedList.data.versions.length, 0, 'a refused create must not create any version')

    const suggestions = json(root, ['version', 'suggest'])
    assert.equal(suggestions.status, 0, suggestions.stderr)
    assert.ok(suggestions.data.candidates.length >= 2)
    assert.equal(suggestions.data.autoCreate, false)
    assert.ok(suggestions.data.candidates.every((entry) => entry.code && entry.reason))
    assert.equal(json(root, ['version', 'list']).data.versions.length, 0, 'suggest is read-only')

    // After the user confirms a code, the explicit create succeeds.
    const first = json(root, ['version', 'create', suggestions.data.candidates[0].code, '--name', '层级重构', '--description', '目标/范围/验收口径'])
    assert.equal(first.status, 0, first.stderr)
    assert.equal(first.data.version.code, suggestions.data.candidates[0].code)
    assert.equal(first.data.version.status, 'planning')
    assert.equal(first.data.milestone, undefined, 'no implicit placeholder milestone is created')
    const firstListed = json(root, ['milestone', 'list', '--version', first.data.version.code])
    assert.equal(firstListed.status, 0, firstListed.stderr)
    assert.equal(firstListed.data.milestones.length, 0, 'a fresh version has no milestones until one is created')

    const second = json(root, ['version', 'create', 'v1.1.0', '--name', '第二版', '--description', '目标/范围/验收口径'])
    assert.equal(second.status, 0, second.stderr)
    assert.equal(second.data.version.code, 'v1.1.0')
    const third = json(root, ['version', 'create', '--name', '第三版', '--description', '目标/范围/验收口径'])
    assert.equal(third.status, 5)
    assert.match(third.stderr, /版本号必须由用户确认/)
    const afterThird = json(root, ['version', 'list'])
    assert.equal(afterThird.data.versions.length, 2, 'omitted codes never create a version')
    const patch = json(root, ['version', 'create', 'v1.1.1', '--name', '修订版', '--description', '目标/范围/验收口径'])
    assert.equal(patch.status, 0, patch.stderr)
    assert.equal(patch.data.version.code, 'v1.1.1', 'explicit patch releases are allowed')

    // Invalid codes refuse loudly.
    const bad = json(root, ['version', 'create', '4.10.0', '--name', '坏编码', '--description', '目标/范围/验收口径'])
    assert.equal(bad.status, 5)
    assert.match(bad.stderr + JSON.stringify(bad.data), /版本编码非法|v\{x\.y\.z\}|v<主版本>/)
    const legacy = json(root, ['version', 'create', 'v4.10', '--name', '旧两段编码', '--description', '目标/范围/验收口径'])
    assert.equal(legacy.status, 5, 'legacy two-part codes are rejected by the default format')
    // Duplicate codes CONFLICT; missing name INVALID.
    const dup = json(root, ['version', 'create', 'v0.1.0', '--name', '重复', '--description', '目标/范围/验收口径'])
    assert.equal(dup.status, 4)
    assert.match(dup.stderr, /版本已存在/)
    const noName = run(root, ['version', 'create', 'v2.0.0', '--description', '目标/范围/验收口径'])
    assert.equal(noName.status, 5)
    assert.match(noName.stderr, /需要 --name/)
    // Creating a version requires its expected target (description) up front.
    const noGoal = json(root, ['version', 'create', 'v2.1.0', '--name', '缺目标版本'])
    assert.equal(noGoal.status, 5)
    assert.match(noGoal.stderr + JSON.stringify(noGoal.data), /明确目标|--description/)

    const listed = json(root, ['version', 'list'])
    assert.equal(listed.data.versions.length, 3, 'only the three explicit accepted creations survive the refusals')
    assert.equal(listed.data.currentVersion, null, 'nothing is active yet')
    const text = run(root, ['version', 'list'])
    assert.match(text.stdout, /v0\.1\.0 层级重构 \[planning\]/)
  })
})

test('version flow enforces the single active release train and the lifecycle gates', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v1.0.0', '--name', '一', '--description', '目标'])
    json(root, ['version', 'create', 'v1.1.0', '--name', '二', '--description', '目标/范围/验收口径'])

    // --activate at create time makes the version the current release train.
    const activated = json(root, ['version', 'create', 'v2.0.0', '--name', '激活版', '--activate', '--description', '目标/范围/验收口径'])
    assert.equal(activated.status, 0, activated.stderr)
    assert.equal(activated.data.activated, true)
    // The create payload carries the post-activation snapshot (T-0436); the
    // live state is read back as a second opinion.
    assert.equal(activated.data.version.status, 'active')
    const activatedState = json(root, ['version', 'get', 'v2.0.0'])
    assert.equal(activatedState.data.version.status, 'active')

    // A second activation CONFLICTS: one train at a time.
    const conflict = json(root, ['version', 'activate', 'v1.0.0'])
    assert.equal(conflict.status, 4)
    assert.match(conflict.stderr, /正在进行中|只允许一个 active/)
    const updateConflict = json(root, ['version', 'update', 'v1.1.0', '--status', 'active'])
    assert.equal(updateConflict.status, 4)

    // The status surface carries the current-version line.
    const status = run(root, ['status'])
    assert.match(status.stdout, /当前版本：v2\.0/, 'status shows the active version')

    // Release stamps releasedAt and frees the train for the next version.
    const released = json(root, ['version', 'release', 'v2.0.0'])
    assert.equal(released.status, 0, released.stderr)
    assert.ok(released.data.version.releasedAt, 'releasedAt recorded')
    const gotten = json(root, ['version', 'get', 'v2.0.0'])
    assert.equal(gotten.data.version.status, 'released')
    assert.ok(gotten.data.version.releasedAt)
    const nextTrain = json(root, ['version', 'activate', 'v1.0.0'])
    assert.equal(nextTrain.status, 0, nextTrain.stderr)

    // planning → released directly is refused; archived is terminal.
    const illegalJump = json(root, ['version', 'release', 'v1.1.0'])
    assert.equal(illegalJump.status, 5, 'planning cannot skip active')
    json(root, ['version', 'archive', 'v1.1.0'])
    const archived = json(root, ['version', 'get', 'v1.1.0'])
    assert.equal(archived.data.version.status, 'archived')
    const revive = json(root, ['version', 'activate', 'v1.1.0'])
    assert.equal(revive.status, 5, 'archived is terminal')

    // Delete: milestones block it, the v0.1.0 baseline never can.
    const deleteBlocker = json(root, ['milestone', 'create', '--name', '待删除里程碑', '--version', 'v1.0.0', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(deleteBlocker.status, 0, deleteBlocker.stderr)
    const blockerCode = deleteBlocker.data.milestone.code
    const blocked = json(root, ['version', 'delete', 'v1.0.0'])
    assert.equal(blocked.status, 4, 'v1.0.0 still owns an explicit milestone')
    assert.match(blocked.stderr, /还有.*里程碑/)
    const baseline = json(root, ['version', 'delete', DEFAULT_VERSION])
    assert.equal(baseline.status, 5)
    assert.match(baseline.stderr, /基线版本 v0\.1\.0 不能删除/)
    // Delete its milestone, then the version deletes cleanly.
    assert.equal(json(root, ['milestone', 'delete', blockerCode, '--force']).status, 0, 'delete the explicit milestone')
    const deleted = json(root, ['version', 'delete', 'v1.0.0'])
    assert.equal(deleted.status, 0, deleted.stderr)
    const after = json(root, ['version', 'list'])
    assert.equal(after.data.versions.some((entry) => entry.code === 'v1.0.0'), false)

    // Unknown versions and bogus lookups.
    const missing = json(root, ['version', 'get', 'v9.9.0'])
    assert.equal(missing.status, 3)
    assert.match(missing.stderr, /没有版本 v9\.9/)
  })
})

test('milestone create gates: version membership, goal and deliverable are hard; criteria is soft', async () => {
  await withRoot(async (root) => {
    // No version at all → blocked even with goal + deliverable.
    const noVersion = json(root, ['milestone', 'create', '--name', '无版本', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(noVersion.status, 5)
    assert.match(noVersion.stderr, /active.*版本|请显式指定 --version/)

    json(root, ['version', 'create', 'v1.0.0', '--name', '一', '--activate', '--description', '目标/范围/验收口径'])
    const noGoal = json(root, ['milestone', 'create', '--name', '缺目标', '--deliverable', '交付物'])
    assert.equal(noGoal.status, 5)
    assert.match(noGoal.stderr, /明确目标/)
    const noDeliverable = json(root, ['milestone', 'create', '--name', '缺交付物', '--description', '目标'])
    assert.equal(noDeliverable.status, 5)
    assert.match(noDeliverable.stderr, /交付物/)
    const unknownVersion = json(root, ['milestone', 'create', '--name', '坏版本', '--version', 'v9.9.0', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(unknownVersion.status, 3)

    // The soft warning rides the success payload.
    const warned = json(root, ['milestone', 'create', '--name', '无标准', '--description', '目标', '--deliverable', '交付物'])
    assert.equal(warned.status, 0, warned.stderr)
    assert.match(warned.data.warning, /未填验收标准/)
    const full = json(root, ['milestone', 'create', '--name', '有标准', '--description', '目标与范围', '--deliverable', '交付物', '--criteria', '标准一,标准二'])
    assert.equal(full.data.warning, '')
    assert.deepEqual(full.data.milestone.acceptanceCriteria, ['标准一', '标准二'])
    assert.equal(full.data.milestone.versionSeq, 2, 'no default placeholder: 无标准 seq 1, 有标准 seq 2')
  })
})

test('the stage surface is retired: ptask stage and --stage refuse loudly', async () => {
  await withRoot(async (root) => {
    const stageCmd = run(root, ['stage', 'list'])
    assert.equal(stageCmd.status, 5)
    assert.match(stageCmd.stderr, /阶段层已随 org v2 退役/)
    assert.match(stageCmd.stderr, /ptask version|ptask milestone|migrate org-v2/)

    for (const args of [
      ['task', 'create', '--title', 'A', '--stage', 'S-0001'],
      ['task', 'update', 'T-0001', '--stage', 'S-0001'],
      ['task', 'list', '--stage', 'S-0001'],
      ['ready', '--stage', 'S-0001'],
      ['admin', 'archive-batch', '--stage', 'S-0001'],
    ]) {
      const result = run(root, args)
      assert.equal(result.status, 5, `${args.join(' ')}: ${result.stderr}`)
      assert.match(result.stderr, /--stage[s]? 已随阶段层退役|已随 org v2 退役/, args.join(' '))
      assert.match(result.stderr, /--milestone|--version/, args.join(' '))
    }
  })
})

test('task create/update --milestone take code, label and name; filters accept all three', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v1.0.0', '--name', '一', '--activate', '--description', '目标/范围/验收口径'])
    const ms = json(root, ['milestone', 'create', '--name', '实现', '--description', '目标', '--deliverable', '交付物'])
    const code = ms.data.milestone.code
    // The derived label lives on the decorated read view, not the raw create payload.
    const label = json(root, ['milestone', 'list']).data.milestones.find((entry) => entry.code === code).milestoneLabel
    assert.equal(label, 'v1.0.0-M1')

    // create/update resolve the milestone code exactly.
    const created = json(root, ['create', '--title', '挂里程碑', '--milestone', code])
    assert.equal(created.status, 0, created.stderr)
    assert.equal(created.data.task.milestoneCode, code)
    // The decorated read view carries the derived org fields.
    const shown = json(root, ['show', 'T-0001'])
    assert.equal(shown.data.task.milestoneLabel, label)
    assert.equal(shown.data.task.versionCode, 'v1.0.0')
    const moved = json(root, ['update', 'T-0001', '--milestone', code])
    assert.equal(moved.status, 0, moved.stderr)

    // Writes refuse unresolvable references with guidance (T-0436: the same
    // three forms as filters, but ambiguous/unknown values fail loudly).
    const bad = json(root, ['create', '--title', '坏引用', '--milestone', 'M-9999'])
    assert.equal(bad.status, 5)
    assert.match(bad.stderr, /无法唯一解析：M-9999/)

    // Filters accept code, version label and unique name alike.
    for (const form of [code, label, '实现']) {
      const listed = json(root, ['list', '--milestone', form])
      assert.equal(listed.status, 0, `list --milestone ${form}: ${listed.stderr}`)
      assert.equal(listed.data.total, 1, `list --milestone ${form} matches the task`)
      const ready = json(root, ['ready', '--milestone', form, '--all'])
      assert.equal(ready.status, 0, `ready --milestone ${form}: ${ready.stderr}`)
      assert.equal(ready.data.tasks.length, 1, `ready --milestone ${form} keeps the task`)
    }
    // The inbox filter stays addressable by code and name.
    const inbox = json(root, ['list', '--milestone', DEFAULT_MILESTONE])
    assert.equal(inbox.data.total, 0)
    // Label and name forms resolve on writes too (checked after the filter
    // loop so the loop's single-task fixture stays intact).
    const byLabel = json(root, ['create', '--title', '标签引用', '--milestone', label])
    assert.equal(byLabel.status, 0, byLabel.stderr)
    assert.equal(byLabel.data.task.milestoneCode, code)
    const byName = json(root, ['update', 'T-0001', '--milestone', '实现'])
    assert.equal(byName.status, 0, byName.stderr)
    assert.equal(byName.data.task.milestoneCode, code)
  })
})

test('milestone create/update refuse the retired --stages flag (T-0436)', async () => {
  await withRoot(async (root) => {
    json(root, ['version', 'create', 'v1.0.0', '--name', '一', '--activate', '--description', '目标/范围/验收口径'])
    const stages = json(root, ['milestone', 'create', '--name', '旧旗标', '--description', '目标', '--deliverable', '交付物', '--stages', 'a,b'])
    assert.equal(stages.status, 5)
    assert.match(stages.stderr, /--stages 已随阶段层退役/)
    const ms = json(root, ['milestone', 'create', '--name', '实现', '--description', '目标', '--deliverable', '交付物'])
    const upd = json(root, ['milestone', 'update', ms.data.milestone.code, '--stages', 'x'])
    assert.equal(upd.status, 5)
    assert.match(upd.stderr, /--stages 已随阶段层退役/)
  })
})

/* ------------------------------------------------ migrate org-v2 (CLI surface) */

const iso = () => nowIso()

function v1OrgFixture() {
  return {
    version: 1,
    revision: 3,
    updatedAt: iso(),
    nextMilestoneId: 3,
    nextStageId: 3,
    milestones: [
      { code: DEFAULT_MILESTONE, name: '默认', description: '', status: 'active', order: 0, dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 0 },
      { code: 'M-0001', name: '旧里程碑一', description: '', status: 'done', order: 0, dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 1 },
      { code: 'M-0002', name: '旧里程碑二', description: '', status: 'active', order: 1, dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 1 },
    ],
    stages: [
      { code: DEFAULT_MILESTONE, milestoneCode: DEFAULT_MILESTONE, name: '未分类', description: '', status: 'active', order: 0, dependsOnStage: [], dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 0 },
      { code: 'S-0001', milestoneCode: 'M-0001', name: '阶段一', description: '丢弃我', status: 'done', order: 0, dependsOnStage: [], dependsOnMilestone: [], createdAt: iso(), updatedAt: iso(), revision: 1 },
      { code: 'S-0002', milestoneCode: 'M-0002', name: '阶段二', description: '也丢弃我', status: 'active', order: 0, dependsOnStage: [], dependsOnMilestone: [{ code: 'S-0001' }], createdAt: iso(), updatedAt: iso(), revision: 1 },
    ],
  }
}

function v1TaskFixture() {
  const base = { priority: 'P2', urgency: 3, holder: null, notes: '', tags: [], context: {}, dependsOn: [], preconditions: [], resources: [], causedBy: [], causes: [], revision: 0 }
  return [
    { ...base, id: 'T-0001', parentId: null, title: '任务一', status: 'done', stageCode: 'S-0001', createdAt: iso(), updatedAt: iso(), doneAt: iso() },
    { ...base, id: 'T-0002', parentId: null, title: '任务二', status: 'open', stageCode: DEFAULT_MILESTONE, createdAt: iso(), updatedAt: iso() },
    { ...base, id: 'T-0003', parentId: null, title: '任务三', status: 'open', stageCode: 'S-0002', createdAt: iso(), updatedAt: iso() },
  ]
}

/** Build a v1-era global database (stage_code column, org v1) at the isolated path. */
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
  const org = v1OrgFixture()
  const tasks = v1TaskFixture()
  const stamp = iso()
  const inserted = db.prepare('INSERT INTO projects (project_key, root, name, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('demo-key', 'C:/demo', 'demo', JSON.stringify({ board: { version: 3, project: 'demo', nextId: 4, revision: 1, updatedAt: stamp }, archive: { version: 2, revision: 0, updatedAt: stamp }, org, tags: null }), stamp, stamp)
  const projectId = Number(inserted.lastInsertRowid)
  const upsert = db.prepare('INSERT INTO tasks (project_id, task_id, parent_id, status, priority, holder, stage_code, archived, position, updated_at, task_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  tasks.forEach((task, index) => {
    upsert.run(projectId, task.id, null, task.status, task.priority, null, task.stageCode, task.id === 'T-0003' ? 1 : 0, index, stamp, JSON.stringify(task))
  })
  db.close()
}

test('migrate org-v2 CLI: dry-run previews, apply rewrites with a backup, second run no-ops', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-migrate-cli-'))
  try {
    const file = globalDatabasePath()
    for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
    createV1Database(file)

    // Dry-run: full plan, nothing written.
    const dry = json(root, ['migrate', 'org-v2', '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.equal(dry.data.migrated, false)
    assert.equal(dry.data.dryRun, true)
    assert.equal(dry.data.summary.projects, 1)
    assert.equal(dry.data.summary.tasks, 3)
    assert.equal(dry.data.summary.stageTasks, 3)
    assert.equal(dry.data.summary.stagesToDrop, 3)
    assert.equal(dry.data.summary.baselineVersionsToCreate, 1)
    assert.equal(dry.data.backup, null)
    const probe = new DatabaseSync(file)
    try {
      assert.equal(probe.prepare('PRAGMA user_version').get().user_version, 1, 'dry-run leaves the schema untouched')
      const columns = probe.prepare('PRAGMA table_info(tasks)').all().map((entry) => entry.name)
      assert.ok(columns.includes('stage_code'), 'dry-run leaves stage_code in place')
    } finally {
      probe.close()
    }
    // The text form explains the plan.
    const dryText = run(root, ['migrate', 'org-v2', '--dry-run'])
    assert.equal(dryText.status, 0, dryText.stderr)
    assert.match(dryText.stdout, /迁移预览/)
    assert.match(dryText.stdout, /全量备份/)

    // Apply: backup first, then the single-transaction rewrite.
    const applied = json(root, ['migrate', 'org-v2'])
    assert.equal(applied.status, 0, applied.stderr)
    assert.equal(applied.data.migrated, true)
    assert.ok(applied.data.backup && existsSync(applied.data.backup), 'the rollback backup exists')
    const db = new DatabaseSync(file)
    try {
      const columns = db.prepare('PRAGMA table_info(tasks)').all().map((entry) => entry.name)
      assert.ok(columns.includes('milestone_code'))
      assert.ok(!columns.includes('stage_code'))
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
      const rows = db.prepare('SELECT task_id, milestone_code, task_json FROM tasks ORDER BY task_id').all()
      const byId = new Map(rows.map((row) => [row.task_id, row]))
      assert.equal(byId.get('T-0001').milestone_code, 'M-0001')
      assert.equal(byId.get('T-0002').milestone_code, DEFAULT_MILESTONE)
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
    } finally {
      db.close()
    }

    // Second run: no-op with an explanatory message.
    const again = json(root, ['migrate', 'org-v2'])
    assert.equal(again.status, 0, again.stderr)
    assert.equal(again.data.migrated, false)
    assert.match((again.data.message || '') + again.stdout, /无需迁移|已是 org v2/)

    // The migrated database opens normally through the guarded entry points:
    // a fresh project registers and reads against it without schema errors.
    const freshRoot = mkdtempSync(path.join(os.tmpdir(), 'ptask-migrate-fresh-'))
    try {
      const initResult = run(freshRoot, ['init'])
      assert.equal(initResult.status, 0, initResult.stderr)
      const listed = json(freshRoot, ['task', 'list'])
      assert.equal(listed.status, 0, listed.stderr)
      assert.equal(listed.data.tasks.length, 0)
    } finally {
      rmSync(freshRoot, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
