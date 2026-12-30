import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { buildPlan } from '../tools/test-scope.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('docs-only changes are T0 and run no unit tests', () => {
  const plan = buildPlan(['README.md', 'docs/TESTING.md', 'docs/ptask/v0.5.0/info.md', 'AGENTS.md'], { root: ROOT })
  assert.equal(plan.tier, 'T0')
  assert.deepEqual(plan.tests, [])
  assert.equal(plan.lintRecommended, false)
  assert.equal(plan.fullRecommended, false)
})

test('version-doc changes recommend lint and the doc test slice', () => {
  const plan = buildPlan(['docs/versions/v0.5.0.md'], { root: ROOT })
  assert.equal(plan.tier, 'T1')
  assert.equal(plan.lintRecommended, true)
  assert.ok(plan.tests.includes('doc-lint'))
  assert.ok(plan.tests.includes('version-notes'))
  assert.equal(plan.fullRecommended, false)
})

test('localized changes map to directly related tests only', () => {
  const skills = buildPlan(['skills/ptask-workflow/SKILL.md'], { root: ROOT })
  assert.equal(skills.tier, 'T1')
  assert.deepEqual(skills.areas, ['skills'])
  assert.ok(skills.tests.includes('skills-manifest'))
  assert.ok(skills.tests.includes('doc-rules'))
  assert.equal(skills.fullRecommended, false)

  const catalog = buildPlan(['lib/cli/catalog.mjs'], { root: ROOT })
  assert.equal(catalog.tier, 'T1')
  assert.ok(catalog.tests.includes('cli-command-contract'))
  assert.ok(catalog.tests.includes('cli-startup-cost'))
  assert.equal(catalog.fullRecommended, false)
})

test('a single changed test file maps to itself', () => {
  const plan = buildPlan(['test/doc-lint.test.mjs'], { root: ROOT })
  assert.ok(plan.tests.includes('doc-lint'))
  assert.notEqual(plan.tier, 'T0')
})

test('broad cross-area changes are T3 and only then recommend one full run', () => {
  const plan = buildPlan(
    ['lib/cli/catalog.mjs', 'lib/service.js', 'client.js', 'skills/ptask-workflow/SKILL.md', 'docs/versions/v0.5.0.md'],
    { root: ROOT },
  )
  assert.equal(plan.tier, 'T3')
  assert.equal(plan.fullRecommended, true)
  assert.ok(plan.areas.length >= 4)
  assert.ok(plan.tests.includes('cli-command-contract'))
  assert.ok(plan.tests.includes('completion-cleanup'))
  assert.ok(plan.tests.includes('doc-lint'))
})
