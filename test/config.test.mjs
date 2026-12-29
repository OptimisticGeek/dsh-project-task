import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { configFor, configIssues, normalizeConfig, pathsOf, RETIRED_CONFIG_KEYS } from '../lib/config.js'
import { resolveProjectRootFromCwd } from '../lib/project.js'
import { shortHashFromGitDir } from '../lib/version.js'

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-config-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('defaults point at docs/ptask without any snapshot layer', () => {
  const config = normalizeConfig({})
  assert.equal(config.store.path, 'docs/ptask/tasks.json')
  assert.equal(config.archive.path, 'docs/ptask/archive.json')
  assert.equal(config.history.path, 'docs/ptask/history.jsonl')
  assert.equal(config.markdown, undefined)
  for (const retired of ['afterDays', 'requirePrefix', 'suggestOnCreate', 'docDir', 'targets', 'source']) {
    assert.equal(JSON.stringify(config).includes(`"${retired}"`), false, `retired setting leaked: ${retired}`)
  }
  assert.equal(config.archive.afterDays, undefined)
  assert.equal(config.version.docDir, undefined)
  assert.equal(config.actor, undefined)
  assert.equal(config.dependency, undefined)
  assert.equal(config.skill, undefined)
  assert.equal(config.import, undefined)
  const paths = pathsOf('E:/demo', config)
  assert.match(paths.store, /docs[\\/]ptask[\\/]tasks\.json$/)
})

test('configFor merges supported project settings and ignores retired ones without failing', async () => {
  await withRoot(async (root) => {
    await mkdir(path.join(root, 'docs', 'ptask'), { recursive: true })
    const raw = {
      archive: { afterDays: 30 },
      batch: { claimLimit: 5 },
      version: { docDir: 'release/notes', require: false },
      actor: { requirePrefix: true },
      skill: { targets: ['claude'] },
      customSection: { keep: 1 },
    }
    await writeFile(path.join(root, 'docs', 'ptask', 'config.json'), JSON.stringify(raw), 'utf8')
    const config = configFor(root, {})
    assert.equal(config.batch.claimLimit, 5)
    assert.equal(config.version.require, false)
    assert.equal(config.archive.path, 'docs/ptask/archive.json')
    assert.equal(config.version.docDir, undefined)

    const issues = configIssues(raw)
    assert.deepEqual(issues.retired.map((entry) => entry.key).sort(), [
      'actor.requirePrefix',
      'archive.afterDays',
      'skill.targets',
      'version.docDir',
    ])
    assert.deepEqual(issues.unknown, [{ key: 'customSection.keep' }])
    assert.ok(issues.retired.every((entry) => entry.reason === RETIRED_CONFIG_KEYS[entry.key]))
  })
})

test('configIssues reports every retired setting and treats supported keys as clean', () => {
  const retired = {}
  for (const key of Object.keys(RETIRED_CONFIG_KEYS)) {
    const [parent, leaf] = key.split('.')
    retired[parent] = { ...(retired[parent] || {}), [leaf]: leaf === 'targets' ? ['claude'] : true }
  }
  assert.deepEqual(configIssues(retired).retired.map((entry) => entry.key).sort(), Object.keys(RETIRED_CONFIG_KEYS).sort())
  assert.deepEqual(configIssues(retired).unknown, [])
  const supported = normalizeConfig({})
  assert.deepEqual(configIssues(supported), { retired: [], unknown: [] })
  assert.deepEqual(configIssues({}), { retired: [], unknown: [] })
})
