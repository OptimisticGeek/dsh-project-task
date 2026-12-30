import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

function okJson(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

test('ptask migrate files: dry-run plans and roundtrip-checks, apply writes docs + verifies + builds index, second run is idempotent, conflicts require --force', async () => {
  const world = await makeWorld()
  const prevIndexPath = process.env.PTASK_INDEX_PATH
  process.env.PTASK_INDEX_PATH = path.join(world.base, 'index.sqlite')
  try {
    const root = await initProject(world, 'legacy-migrate')
    const version = okJson(runCli(world, root, ['version', 'create', 'v0.1.0', '--name', '基线版本', '--description', '目标/范围/验收口径', '--activate', '--json']), 'version create')
    assert.equal(version.version.code, 'v0.1.0')
    const milestone = okJson(runCli(world, root, ['milestone', 'create', '--name', '里程碑一', '--version', 'v0.1.0', '--description', '预期结果与范围', '--deliverable', '可验收交付物', '--criteria', '标准一,标准二', '--json']), 'milestone create')
    const code = milestone.milestone?.code || milestone.result?.milestone?.code
    assert.ok(/^M-\d{4,}$/.test(code), `milestone code: ${code}`)
    const t1 = okJson(runCli(world, root, ['create', '--title', '旧任务一', '--milestone', code, '--priority', 'P1', '--notes', '旧任务一的正文\n\n## 小节\n保留内容', '--json']), 'create t1')
    const id1 = t1.task?.id || t1.result?.task?.id
    const t2 = okJson(runCli(world, root, ['create', '--title', '旧任务二', '--milestone', code, '--priority', 'P2', '--json']), 'create t2')
    const id2 = t2.task?.id || t2.result?.task?.id
    okJson(runCli(world, root, ['start', id1, '--json']), 'start')
    okJson(runCli(world, root, ['done', id1, '--evidence', '交付说明：已完成并验证\n明细：测试 1/1 通过', '--version', 'v0.1.0', '--json']), 'done')
    // T-0524: completion rewrites the body to the final state; a caller that
    // wants a specific final Markdown body sets it with `update --notes`.
    okJson(runCli(world, root, ['update', id1, '--notes', '旧任务一的正文\n\n## 小节\n保留内容', '--json']), 'set final body')
    const pool = okJson(runCli(world, root, ['create', '--title', '需求池旧想法', '--priority', 'P3', '--json']), 'create pool')
    const idPool = pool.task?.id || pool.result?.task?.id
    assert.ok(id1 && id2 && idPool)

    const docs = path.join(root, 'docs', 'ptask')
    const dry = okJson(runCli(world, root, ['migrate', 'files', '--dry-run', '--json']), 'dry-run')
    assert.equal(dry.ok, true)
    assert.equal(dry.dryRun, true)
    assert.equal(dry.counts.versions, 1)
    assert.equal(dry.counts.milestones, 2, 'one M-xxxx milestone + default pool milestone')
    assert.equal(dry.counts.tasks, 3)
    assert.equal(dry.planned, 6)
    assert.equal(dry.wouldWrite, 6)
    assert.equal(dry.identical, 0)
    assert.deepEqual(dry.errors, [])
    assert.deepEqual(dry.roundtrip.failed, [])
    assert.equal(dry.roundtrip.checked, 6)
    assert.match(dry.history, /not-exported/)
    assert.equal(existsSync(path.join(docs, 'v0.1.0', 'info.md')), false, 'dry-run writes no files')

    const applied = okJson(runCli(world, root, ['migrate', 'files', '--json']), 'apply')
    assert.equal(applied.ok, true)
    assert.equal(applied.dryRun, false)
    assert.equal(applied.written, 6)
    assert.equal(applied.verified, 6)
    assert.ok(applied.backup && existsSync(applied.backup), 'legacy database backup exists')
    assert.equal(applied.index.parsed, 6)
    assert.equal(applied.index.invalid, 0)
    assert.equal(applied.index.duplicates, 0)
    for (const rel of ['v0.1.0/info.md', `v0.1.0/${code}/info.md`, `v0.1.0/${code}/${id1}.md`, `v0.1.0/${code}/${id2}.md`, '_pool/default/info.md', `_pool/default/${idPool}.md`]) {
      assert.equal(existsSync(path.join(docs, ...rel.split('/'))), true, `exists ${rel}`)
    }
    const taskDoc = readFileSync(path.join(docs, 'v0.1.0', code, `${id1}.md`), 'utf8')
    assert.match(taskDoc, /^---\nschema: ptask\/v1\nkind: task\n/)
    assert.match(taskDoc, /\n---\n旧任务一的正文\n\n## 小节\n保留内容$/)
    assert.match(taskDoc, /\nstatus: done\n/)
    assert.doesNotMatch(taskDoc.split('\n---\n')[0], /^milestoneCode:/m)

    // Legacy SQLite still serves reads and is untouched.
    const listed = okJson(runCli(world, root, ['list', '--json']), 'legacy list still works')
    const listedTasks = listed.tasks || listed.result?.tasks || []
    assert.equal(listedTasks.length, 3)

    const status = okJson(runCli(world, root, ['index', 'status', '--json']), 'index status')
    assert.equal(status.initialized, true)
    assert.equal(status.counts.versions, 1)
    assert.equal(status.counts.milestones, 2)
    assert.equal(status.counts.tasks, 3)
    assert.equal(status.counts.files, 6)

    const second = okJson(runCli(world, root, ['migrate', 'files', '--json']), 'second apply')
    assert.equal(second.wouldWrite, 0)
    assert.equal(second.identical, 6)
    assert.equal(second.written, 0)
    assert.equal(second.verified, 6)

    // A locally edited exported file is a conflict; --force overwrites with the legacy source and re-verifies.
    const versionFile = path.join(docs, 'v0.1.0', 'info.md')
    writeFileSync(versionFile, `${readFileSync(versionFile, 'utf8')}\n本地手改内容\n`, 'utf8')
    const conflict = runCli(world, root, ['migrate', 'files', '--json'])
    assert.notEqual(conflict.status, 0)
    assert.match(conflict.stdout + conflict.stderr, /CONFLICT|已有内容不同/)
    assert.match(readFileSync(versionFile, 'utf8'), /本地手改内容/, 'default refuses to overwrite conflicting file')
    const forced = okJson(runCli(world, root, ['migrate', 'files', '--force', '--json']), 'forced apply')
    assert.equal(forced.written, 1)
    assert.equal(forced.verified, 6)
    assert.doesNotMatch(readFileSync(versionFile, 'utf8'), /本地手改内容/)
  } finally {
    if (prevIndexPath === undefined) delete process.env.PTASK_INDEX_PATH
    else process.env.PTASK_INDEX_PATH = prevIndexPath
    await cleanupWorld(world)
  }
})
