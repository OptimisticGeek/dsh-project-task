/**
 * Version attribution of commits by time window: a commit belongs to a version
 * only when its commit time falls inside exactly one started version's
 * [activatedAt, releasedAt] window; undetermined commits stay unassigned.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { versionCodeForCommitAt } from '../lib/progress-data.js'

const at = (iso) => iso

const versions = [
  { code: 'v0.1.0', status: 'released', activatedAt: at('2026-01-01T00:00:00.000Z'), releasedAt: at('2026-01-10T00:00:00.000Z') },
  { code: 'v0.2.0', status: 'active', activatedAt: at('2026-01-11T00:00:00.000Z'), releasedAt: null },
  { code: 'v0.3.0', status: 'planning', activatedAt: null, releasedAt: null },
]

test('versionCodeForCommitAt assigns a commit only inside exactly one version active window', () => {
  assert.equal(versionCodeForCommitAt('2026-01-05T12:00:00.000Z', versions), 'v0.1.0', 'inside released window')
  assert.equal(versionCodeForCommitAt('2026-01-01T00:00:00.000Z', versions), 'v0.1.0', 'activation instant is inclusive')
  assert.equal(versionCodeForCommitAt('2026-01-10T00:00:00.000Z', versions), 'v0.1.0', 'release instant is inclusive')
  assert.equal(versionCodeForCommitAt('2026-01-10T00:00:00.001Z', versions), null, 'after release and before next activation is undetermined')
  assert.equal(versionCodeForCommitAt('2026-01-11T00:00:00.000Z', versions), 'v0.2.0', 'active window starts at activation')
  assert.equal(versionCodeForCommitAt('2026-12-31T23:59:59.000Z', versions), 'v0.2.0', 'active window is open-ended until released')
  assert.equal(versionCodeForCommitAt('2025-12-31T23:59:59.000Z', versions), null, 'before any version started')
  assert.equal(versionCodeForCommitAt('2026-02-01T00:00:00.000Z', versions), 'v0.2.0', 'planning version has no window')
})

test('versionCodeForCommitAt returns null for missing time, overlapping windows, or versions without a usable window', () => {
  assert.equal(versionCodeForCommitAt('', versions), null)
  assert.equal(versionCodeForCommitAt(null, versions), null)
  assert.equal(versionCodeForCommitAt('not-a-date', versions), null)
  assert.equal(versionCodeForCommitAt('2026-01-05T00:00:00.000Z', []), null)

  // Overlapping windows cannot uniquely determine a version.
  const overlapping = [
    { code: 'v1.0.0', status: 'released', activatedAt: '2026-01-01T00:00:00.000Z', releasedAt: '2026-01-20T00:00:00.000Z' },
    { code: 'v1.1.0', status: 'active', activatedAt: '2026-01-10T00:00:00.000Z', releasedAt: null },
  ]
  assert.equal(versionCodeForCommitAt('2026-01-15T00:00:00.000Z', overlapping), null, 'two matching windows stay undetermined')
  assert.equal(versionCodeForCommitAt('2026-01-05T00:00:00.000Z', overlapping), 'v1.0.0', 'unique window still resolves')

  // Legacy rows without activatedAt fall back to createdAt for started
  // versions; released/archived rows also need releasedAt to close the window.
  const legacy = [
    { code: 'v0.1.0', status: 'released', createdAt: '2026-01-01T00:00:00.000Z', releasedAt: '2026-01-10T00:00:00.000Z', activatedAt: null },
    { code: 'v0.2.0', status: 'archived', createdAt: '2026-01-11T00:00:00.000Z', releasedAt: null, activatedAt: '2026-01-11T00:00:00.000Z' },
    { code: 'v0.3.0', status: 'active', createdAt: '2026-01-20T00:00:00.000Z', activatedAt: null },
  ]
  assert.equal(versionCodeForCommitAt('2026-01-05T00:00:00.000Z', legacy), 'v0.1.0', 'legacy released version uses createdAt fallback')
  assert.equal(versionCodeForCommitAt('2026-01-12T00:00:00.000Z', legacy), null, 'archived version without releasedAt has no closed window')
  assert.equal(versionCodeForCommitAt('2026-01-02T00:00:00.000Z', [{ code: 'v9.0.0', status: 'released', createdAt: null, activatedAt: null, releasedAt: '2026-02-01T00:00:00.000Z' }]), null, 'no start time means no window')
  assert.equal(versionCodeForCommitAt('2026-01-21T00:00:00.000Z', legacy), 'v0.3.0', 'legacy active version uses createdAt fallback')
  // active version created before the archived window should have matched too if overlapping; use a non-overlapping active.
  assert.equal(versionCodeForCommitAt('2026-01-25T00:00:00.000Z', [{ code: 'v2.0.0', status: 'active', createdAt: '2026-01-20T00:00:00.000Z' }]), 'v2.0.0')
})
