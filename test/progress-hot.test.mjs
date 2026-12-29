import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../test-support/home.mjs'
import { normalizeConfig } from '../lib/config.js'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'
import { buildProgressView } from '../lib/progress-data.js'
import { hotProgressState } from '../lib/ledger/hot-progress.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false }, history: { enabled: true } })
const NOW = Date.now()
const iso = (msAgo) => new Date(NOW - msAgo).toISOString()

function writeDoc(root, location, entity) {
  const abs = path.join(root, ...location.path.split('/'))
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
}

function buildFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-progress-hot-'))
  const versions = [
    { code: 'v0.1.0', name: '冷版本', status: 'released', order: 1, createdAt: iso(30 * 24 * 3600_000), updatedAt: iso(30 * 24 * 3600_000), releasedAt: iso(30 * 24 * 3600_000) },
    { code: 'v0.3.0', name: '上一个小版本', status: 'released', order: 3, createdAt: iso(5 * 3600_000), updatedAt: iso(3 * 3600_000), releasedAt: iso(3 * 3600_000) },
    { code: 'v0.4.0', name: '当前版本', status: 'active', order: 4, createdAt: iso(2 * 3600_000), activatedAt: iso(2 * 3600_000), updatedAt: iso(10 * 60_000) },
  ]
  const milestones = [
    { code: 'M-0010', versionCode: 'v0.4.0', name: '当前里程碑', description: '里程碑描述：完成分层读取', deliverable: '进度页分层加载', acceptanceCriteria: ['进度页摘要来自热库', '富内容按需读文件'], status: 'active', order: 1, createdAt: iso(2 * 3600_000), updatedAt: iso(10 * 60_000) },
    { code: 'M-0011', versionCode: 'v0.3.0', name: '上一个小里程碑', description: '上一版本描述', deliverable: '上一版交付', status: 'active', order: 1, createdAt: iso(5 * 3600_000), updatedAt: iso(3 * 3600_000) },
    { code: 'M-0012', versionCode: 'v0.1.0', name: '冷版本里程碑', description: '冷版本描述', status: 'active', order: 1, createdAt: iso(30 * 24 * 3600_000), updatedAt: iso(30 * 24 * 3600_000) },
  ]
  for (const version of versions) writeDoc(root, versionLocation(version.code), normalizeVersionEntry({ ...version, description: `${version.name}目标/范围/验收口径`, revision: 1 }))
  for (const milestone of milestones) writeDoc(root, milestoneLocation({ id: milestone.code, versionId: milestone.versionCode }), normalizeMilestoneEntry({ ...milestone, revision: 1 }))

  const tasks = [
    { id: 'T-1001', title: '实现分层读取', status: 'doing', priority: 'P1', holder: 'alice', milestoneCode: 'M-0010', claimedAt: iso(20 * 60_000), createdAt: iso(60 * 60_000), updatedAt: iso(5 * 60_000), notes: '正文只在文件里', context: { progress: '正在实现分层读取', decisions: [{ at: iso(6 * 60_000), text: '决定用热库做批量骨架。', by: 'alice' }], openLoops: [] } },
    { id: 'T-1002', title: '依赖前置任务', status: 'open', priority: 'P2', holder: 'bob', milestoneCode: 'M-0010', createdAt: iso(50 * 60_000), updatedAt: iso(40 * 60_000), dependsOn: [{ id: 'T-1001', type: 'hard', note: '等分层读取完成' }], notes: '前置依赖只保存在文件里' },
    { id: 'T-1003', title: '等待老板拍板', status: 'blocked', priority: 'P1', holder: 'carol', milestoneCode: 'M-0010', createdAt: iso(45 * 60_000), updatedAt: iso(3 * 60_000), context: { openLoops: [{ text: '等待老板确认方案 A/B', at: iso(3 * 60_000) }], decisionRequest: { question: '方案 A 还是 B？', options: [{ label: 'A', sendText: '方案 A', recommended: true, why: '改动更小' }, { label: 'B', sendText: '方案 B' }], askedAt: iso(3 * 60_000) } }, blockMeta: { waitingOn: 'boss', owner: '老板', reviewOn: '2099-01-01' } },
    { id: 'T-1004', title: '热库精简已完成', status: 'done', priority: 'P1', holder: 'alice', milestoneCode: 'M-0010', createdAt: iso(90 * 60_000), claimedAt: iso(80 * 60_000), updatedAt: iso(10 * 60_000), doneAt: iso(8 * 60_000), doneVersion: 'v0.4.0', doneEvidence: '交付证据：热库只保留七张薄表，测试通过', context: { progress: '已完成热库精简' } },
    { id: 'T-1005', title: '历史完成的任务', status: 'done', priority: 'P2', holder: 'dave', milestoneCode: 'M-0010', createdAt: iso(180 * 60_000), claimedAt: iso(120 * 60_000), updatedAt: iso(90 * 60_000), doneAt: iso(90 * 60_000), doneVersion: 'v0.3.0', doneEvidence: '历史交付证据', context: { progress: '历史进展文本' } },
    { id: 'T-1006', title: '已取消任务', status: 'cancelled', priority: 'P3', holder: 'eve', milestoneCode: 'M-0010', createdAt: iso(70 * 60_000), updatedAt: iso(35 * 60_000), context: { progress: '取消前的说明' } },
    { id: 'T-1010', title: '上一版待办', status: 'open', priority: 'P2', holder: 'frank', milestoneCode: 'M-0011', createdAt: iso(4 * 3600_000), updatedAt: iso(3 * 3600_000), context: { progress: '上一版本遗留进展' } },
    { id: 'T-1011', title: '上一版已完成', status: 'done', priority: 'P2', holder: 'frank', milestoneCode: 'M-0011', createdAt: iso(5 * 3600_000), claimedAt: iso(4 * 3600_000), updatedAt: iso(3 * 3600_000), doneAt: iso(3 * 3600_000), doneVersion: 'v0.3.0', doneEvidence: '上一版完成证据' },
    { id: 'T-1020', title: '冷版本遗留任务', status: 'open', priority: 'P2', holder: 'grace', milestoneCode: 'M-0012', createdAt: iso(30 * 24 * 3600_000), updatedAt: iso(30 * 24 * 3600_000), context: { progress: '冷版本直接读文件' } },
  ]
  for (const task of tasks) {
    writeDoc(root, taskLocation({ id: task.id, versionId: milestones.find((m) => m.code === task.milestoneCode).versionCode, milestoneId: task.milestoneCode }), normalizeTask({ urgency: 3, ...task, revision: 1 }))
  }
  // Activity is measured from file mtimes + business dates: make v0.1.0 old and v0.3.0 a few hours old.
  const ageOf = { 'v0.1.0': 30 * 24 * 3600_000, 'v0.3.0': 3 * 3600_000, 'v0.4.0': 0 }
  const ageDir = (dir, ageMs) => {
    const at = new Date(NOW - ageMs)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) ageDir(abs, ageMs)
      else if (statSync(abs).isFile()) utimesSync(abs, at, at)
    }
  }
  for (const [code, ageMs] of Object.entries(ageOf)) ageDir(path.join(root, 'docs', 'ptask', code), ageMs)
  return { root, tasks }
}

const SKELETON_FIELDS = ['id', 'title', 'status', 'effectiveStatus', 'group', 'priority', 'holder', 'role', 'milestoneCode', 'milestoneName', 'milestoneLabel', 'versionCode', 'versionName', 'doneAt', 'createdAt', 'updatedAt', 'historicalDone', 'expanded', 'stale']
const RICH_FIELDS = ['progressText', 'doneEvidence', 'doneVersion', 'doneVersionLabel', 'reason', 'decisionRequest', 'waitingOn', 'blockOwner', 'reviewOn', 'reviewOverdue', 'doneBy', 'claimedBy', 'createdBy', 'holderLabel', 'updates', 'lastActivityAt']

test('progress view in file-ledger mode: batch skeleton from hot SQLite, rich cards hydrated from files, cold versions read directly', async () => {
  const { root } = buildFixture()
  const previous = process.env.PTASK_HOT_VERSIONS
  process.env.PTASK_HOT_VERSIONS = '1'
  try {
    const state = hotProgressState(root, CONFIG, { history: [] })
    assert.ok(state, 'hot progress state is available for file-ledger projects')
    assert.deepEqual(state.hot.versions, ['v0.4.0', 'v0.3.0'], 'active + N=1 most recent other version')
    assert.equal(state.hot.coldTasks, 1, 'cold v0.1.0 read directly from files')
    assert.equal(state.hot.hydratedTasks, 5, 'rich files read only for active work, recent done and history-referenced tasks')
    assert.equal(state.hot.hotTasks, 8)
    // Dependency-blocked open task is derived correctly because open tasks are hydrated.
    const derived = state.board.tasks.find((task) => task.id === 'T-1002')
    assert.equal(derived.effectiveStatus, 'blocked')
    // Historical done rows are not parsed for rich text.
    const historical = state.board.tasks.find((task) => task.id === 'T-1005')
    assert.equal(historical.progressText, undefined)
    assert.equal(historical.title, '历史完成的任务')

    const hot = await buildProgressView(root, CONFIG, { history: [] })
    const full = await buildProgressView(root, CONFIG, { history: [], fullFiles: true })
    assert.ok(hot.tasks.length === 9 && full.tasks.length === 9)

    assert.deepEqual(hot.summary, full.summary, 'counts/groups/burndown summary match the full file projection')
    assert.deepEqual(hot.counts, full.counts)

    const versionShape = (list) => list.map((version) => ({ code: version.code, name: version.name, status: version.status, order: version.order, progress: version.progress, milestoneCount: version.milestoneCount, doneMilestoneCount: version.doneMilestoneCount, awaitingAcceptanceCount: version.awaitingAcceptanceCount, description: version.description }))
    assert.deepEqual(versionShape(hot.versions), versionShape(full.versions), 'hot and cold version cards match')
    assert.equal(hot.versions.some((version) => version.code === 'v0.1.0'), true, 'cold version cards are still listed from Markdown')

    const milestoneShape = (list) => list.map((milestone) => ({ code: milestone.code, name: milestone.name, description: milestone.description, deliverable: milestone.deliverable, acceptanceCriteria: milestone.acceptanceCriteria, status: milestone.status, effectiveStatus: milestone.effectiveStatus, versionCode: milestone.versionCode, progress: milestone.progress, awaitingAcceptance: milestone.awaitingAcceptance, planned: milestone.planned, acceptanceCount: milestone.acceptanceCount }))
    assert.deepEqual(milestoneShape(hot.milestones), milestoneShape(full.milestones), 'milestone names/descriptions/progress match')

    const hotById = new Map(hot.tasks.map((task) => [task.id, task]))
    const fullById = new Map(full.tasks.map((task) => [task.id, task]))
    assert.deepEqual([...hotById.keys()].sort(), [...fullById.keys()].sort())
    for (const id of [...fullById.keys()]) {
      if (id === 'T-1005') continue // historical done: skeleton only (documented below)
      const h = hotById.get(id)
      const f = fullById.get(id)
      for (const field of SKELETON_FIELDS) assert.deepEqual(h[field], f[field], `${id}.${field} matches the full projection`)
    }
    for (const id of ['T-1001', 'T-1002', 'T-1003', 'T-1004', 'T-1010', 'T-1020']) {
      const h = hotById.get(id)
      const f = fullById.get(id)
      for (const field of RICH_FIELDS) assert.deepEqual(h[field], f[field], `${id}.${field} is hydrated from the Markdown file`)
    }
    // Card facts that must stay correct after layering.
    assert.equal(hotById.get('T-1001').progressText, '正在实现分层读取')
    assert.equal(hotById.get('T-1002').group, 'blocked', 'dependency-blocked open task lands in the blocked group')
    assert.equal(hotById.get('T-1003').reason, '等待老板确认方案 A/B')
    assert.equal(hotById.get('T-1003').decisionRequest.question, '方案 A 还是 B？')
    assert.equal(hotById.get('T-1003').waitingOn, 'boss')
    assert.equal(hotById.get('T-1004').doneEvidence, '交付证据：热库只保留七张薄表，测试通过')
    assert.equal(hotById.get('T-1010').progressText, '上一版本遗留进展')
    assert.equal(hotById.get('T-1020').progressText, '冷版本直接读文件', 'cold version task is read directly from Markdown')
    // Historical done rows are deliberately skeleton-only: no file parse for long-tail rich fields.
    assert.equal(hotById.get('T-1005').progressText, null)
    assert.equal(fullById.get('T-1005').progressText, '历史进展文本')
    assert.equal(hotById.get('T-1005').doneAt, fullById.get('T-1005').doneAt)
    assert.equal(hotById.get('T-1005').historicalDone, true)

    assert.deepEqual(hot.awaitingDecision.map((item) => item.id).sort(), full.awaitingDecision.map((item) => item.id).sort(), 'blocked/decision cards match')
    assert.equal(hot.awaitingDecision.find((item) => item.id === 'T-1003').question, '方案 A 还是 B？')
    assert.deepEqual(hot.decisions, full.decisions, 'decisions are hydrated from rich tasks')
  } finally {
    if (previous === undefined) delete process.env.PTASK_HOT_VERSIONS
    else process.env.PTASK_HOT_VERSIONS = previous
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  }
})
