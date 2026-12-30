import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('task-mode preset, persona and registration are completely removed from the patch', () => {
  assert.match(patch, /- id: dsh-project-task\b/, 'the task plugin entry itself stays registered')
  assert.match(patch, /^      name: 'dsh-project-task'$/m, 'the task plugin entry keeps its own module')
  assert.doesNotMatch(patch, /preset-task-mode|presets\/task-mode|task-mode|任务模式/, 'no task-mode preset or persona remains')
  assert.doesNotMatch(patch, /@deepseek-ai\/dsh-persona|prefix:/, 'no persona plugin remains')
  assert.doesNotMatch(patch, /agentPresets\.register|agent-preset/, 'no agent preset registration remains')
  assert.equal(existsSync(new URL('../presets/task-mode', import.meta.url)), false, 'presets/task-mode directory is removed')
})

test('the package no longer exports or ships the task-mode preset', () => {
  const exportKeys = Object.keys(pkg.exports || {})
  assert.equal(exportKeys.some((key) => key.includes('preset')), false, 'no preset subpath exports remain')
  assert.equal((pkg.files || []).some((entry) => String(entry).includes('preset')), false, 'no preset files are shipped')
  assert.ok((pkg.files || []).includes('skills'), 'skills are still shipped')
})
