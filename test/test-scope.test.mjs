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

test('broad cross-area changes are T3 but do NOT auto-recommend full (full only at release/milestone/user request)', () => {
  const plan = buildPlan(
    ['lib/cli/catalog.mjs', 'lib/service.js', 'client.js', 'skills/ptask-workflow/SKILL.md', 'docs/versions/v0.5.0.md'],
    { root: ROOT },
  )
  assert.equal(plan.tier, 'T3')
  assert.equal(plan.fullRecommended, false, 'T3 不自动要求全量')
  assert.ok(plan.areas.length >= 4)
  assert.ok(plan.tests.includes('cli-command-contract'))
  assert.ok(plan.tests.includes('completion-cleanup'))
  assert.ok(plan.tests.includes('doc-lint'))
  assert.ok(plan.notes.some((note) => /全量（不含浏览器）只在发版\/里程碑验收\/用户明确要求时/.test(note)), 'T3 note points full to necessary nodes only')
  assert.ok(plan.notes.some((note) => /浏览器层独立、不计入全量/.test(note)), 'browser layer is excluded from the full run')
})

test('browser layer is separate and opt-in: UI changes map browser groups without adding them to default tests', () => {
  const progress = buildPlan(['templates/progress.js'], { root: ROOT })
  assert.equal(progress.tests.includes('browser-progress'), false, 'browser tests never enter the default mapped tests')
  assert.ok(progress.tests.includes('progress-view'))
  assert.ok(progress.browserTests.includes('browser-progress'))
  assert.ok(progress.browserTests.includes('browser-progress-versions'))
  assert.equal(progress.fullRecommended, false)
  assert.ok(progress.notes.some((note) => /默认不运行/.test(note)))

  const detail = buildPlan(['templates/detail.js'], { root: ROOT })
  assert.deepEqual(detail.browserTests, ['browser-detail', 'browser-pages-layout'])

  const browserFile = buildPlan(['test/browser-progress.test.mjs'], { root: ROOT })
  assert.deepEqual(browserFile.browserTests, ['browser-progress'])
  assert.deepEqual(browserFile.tests, [])

  const scenario = buildPlan(['test-support/browser-scenarios/browser-progress-fallback.mjs'], { root: ROOT })
  assert.deepEqual(scenario.browserTests, ['browser-progress-scope'], 'scenario modules map to their browser group')
  assert.equal(scenario.tests.includes('browser-progress-scope'), false)

  const docs = buildPlan(['README.md', 'docs/TESTING.md'], { root: ROOT })
  assert.deepEqual(docs.browserTests, [], 'docs-only changes never map browser files')
})
