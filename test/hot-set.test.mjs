import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'
import {
  DEFAULT_HOT_VERSIONS,
  MAX_HOT_VERSIONS,
  computeHotSet,
  inHotScope,
  readHotVersionCount,
  writeHotVersionCount,
} from '../lib/index/hot-set.js'

function writeDoc(root, location, entity) {
  const abs = path.join(root, ...location.path.split('/'))
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
  return abs
}

function ageFiles(paths, msAgo) {
  const at = new Date(Date.now() - msAgo)
  for (const abs of paths) utimesSync(abs, at, at)
}

/** Project with active v0.4.0 plus other versions of increasing recency and a pool. */
function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-hot-set-'))
  const home = path.join(root, 'home')
  mkdirSync(home, { recursive: true })
  const specs = [
    { code: 'v0.1.0', name: '最早版本', status: 'released', order: 1, ageMs: 3 * 3600_000 },
    { code: 'v0.2.0', name: '中间版本', status: 'released', order: 2, ageMs: 2 * 3600_000 },
    { code: 'v0.3.0', name: '最近版本', status: 'released', order: 3, ageMs: 1 * 3600_000 },
    { code: 'v0.4.0', name: '当前版本', status: 'active', order: 4, ageMs: 0 },
  ]
  const filesByVersion = {}
  specs.forEach((spec, index) => {
    const stamp = new Date(Date.now() - spec.ageMs).toISOString()
    const version = normalizeVersionEntry({ code: spec.code, name: spec.name, description: '目标', status: spec.status, order: spec.order, createdAt: stamp, updatedAt: stamp, revision: 1, ...(spec.status === 'active' ? { activatedAt: stamp } : {}) })
    const milestone = normalizeMilestoneEntry({ code: `M-000${index + 1}`, versionCode: spec.code, name: `${spec.name}里程碑`, description: '描述', status: 'active', order: 1, deliverable: '交付物', createdAt: stamp, updatedAt: stamp, revision: 1 })
    const task = normalizeTask({ id: `T-000${index + 1}`, title: `${spec.name}任务`, status: 'open', priority: 'P2', milestoneCode: milestone.code, createdAt: stamp, updatedAt: stamp, notes: '任务正文' })
    const abs = [
      writeDoc(root, versionLocation(spec.code), version),
      writeDoc(root, milestoneLocation({ id: milestone.code, versionId: spec.code }), milestone),
      writeDoc(root, taskLocation({ id: task.id, versionId: spec.code, milestoneId: milestone.code }), task),
    ]
    ageFiles(abs, spec.ageMs + 60_000)
    filesByVersion[spec.code] = abs
  })
  // Demand pool: always hot, never counted against N.
  const poolStamp = new Date(Date.now() - 10 * 3600_000).toISOString()
  const poolMilestone = normalizeMilestoneEntry({ code: 'default', name: '需求池', description: '池', status: 'active', order: 0, deliverable: '需求', createdAt: poolStamp, updatedAt: poolStamp, revision: 1 })
  const poolTask = normalizeTask({ id: 'T-9001', title: '池任务', status: 'open', priority: 'P3', milestoneCode: 'default', createdAt: poolStamp, updatedAt: poolStamp, notes: '池正文' })
  const poolFiles = [
    writeDoc(root, milestoneLocation({ id: 'default', versionId: null }), poolMilestone),
    writeDoc(root, taskLocation({ id: poolTask.id, versionId: null, milestoneId: 'default' }), poolTask),
  ]
  ageFiles(poolFiles, 10 * 3600_000 + 60_000)
  return { root, home, filesByVersion }
}

test('N setting: default 3, 0..20 validation, persisted plugin-wide, env override', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ptask-hot-n-'))
  try {
    assert.equal(DEFAULT_HOT_VERSIONS, 3)
    assert.equal(MAX_HOT_VERSIONS, 20)
    assert.equal(readHotVersionCount({ home, env: {} }), 3, 'default N is 3 with no settings file')
    assert.equal(readHotVersionCount({ home, env: { PTASK_HOT_VERSIONS: '5' } }), 5, 'env overrides the default')
    assert.equal(readHotVersionCount({ home, env: { PTASK_HOT_VERSIONS: '99' } }), 3, 'invalid env falls back to default')

    const saved = writeHotVersionCount(0, { home })
    assert.equal(saved.hotVersions, 0)
    assert.equal(readHotVersionCount({ home, env: {} }), 0, 'N=0 is accepted and persisted')
    writeHotVersionCount('7', { home })
    assert.equal(readHotVersionCount({ home, env: {} }), 7, 'numeric strings are accepted')
    assert.equal(readHotVersionCount({ home, env: { PTASK_HOT_VERSIONS: '2' } }), 2, 'env still wins over the stored value')
    writeHotVersionCount(20, { home })
    assert.equal(readHotVersionCount({ home, env: {} }), 20, 'upper bound 20 is accepted')

    for (const bad of [-1, 21, 1.5, 'abc', '', null, undefined, NaN]) {
      assert.throws(() => writeHotVersionCount(bad, { home }), /0–20/, `rejects ${String(bad)}`)
    }
    assert.equal(readHotVersionCount({ home, env: {} }), 20, 'rejected writes leave the saved value untouched')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('computeHotSet: active + N most recently active other versions + always-hot demand pool', () => {
  const project = makeProject()
  try {
    const none = computeHotSet(project.root, {}, { n: 0, env: {} })
    assert.deepEqual(none.hotVersions, ['v0.4.0'], 'N=0 keeps only the active version')
    assert.equal(none.active, 'v0.4.0')
    assert.equal(none.pool, true)

    const one = computeHotSet(project.root, {}, { n: 1, env: {} })
    assert.deepEqual(one.hotVersions, ['v0.4.0', 'v0.3.0'], 'active first, then the single most recently active other version')
    assert.equal(one.hotSet.has('v0.2.0'), false)
    assert.equal(one.hotSet.has('v0.1.0'), false)

    const three = computeHotSet(project.root, {}, { n: 3, env: {} })
    assert.deepEqual(three.hotVersions, ['v0.4.0', 'v0.3.0', 'v0.2.0', 'v0.1.0'], 'default N=3 includes all three other versions here')

    const env = computeHotSet(project.root, {}, { env: { PTASK_HOT_VERSIONS: '2' }, home: project.home })
    assert.equal(env.n, 2)
    assert.deepEqual(env.hotVersions, ['v0.4.0', 'v0.3.0', 'v0.2.0'])

    // Pool paths are always hot and never occupy one of the N slots.
    assert.equal(inHotScope({ kind: 'task', id: 'T-9001', versionId: null, milestoneId: 'default' }, none.hotSet), true)
    assert.equal(inHotScope({ kind: 'task', id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }, none.hotSet), false)
    assert.equal(inHotScope({ kind: 'task', id: 'T-0004', versionId: 'v0.4.0', milestoneId: 'M-0004' }, none.hotSet), true)
  } finally {
    rmSync(project.root, { recursive: true, force: true })
  }
})
