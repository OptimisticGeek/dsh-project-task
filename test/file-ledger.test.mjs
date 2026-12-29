import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

function okJson(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

function readTree(dir) {
  const out = {}
  const walk = (abs, rel) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const a = path.join(abs, entry.name)
      const r = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(a, r)
      else out[r] = readFileSync(a, 'utf8')
    }
  }
  walk(dir, '')
  return out
}

test('file ledger end-to-end: after migrate files, ptask commands read/write Markdown as the source and keep the index in sync', async () => {
  const world = await makeWorld()
  const prevIndexPath = process.env.PTASK_INDEX_PATH
  process.env.PTASK_INDEX_PATH = path.join(world.base, 'index.sqlite')
  try {
    const root = await initProject(world, 'file-ledger-e2e')
    const run = (args, label) => runCli(world, root, [...args, '--json'])
    const version = okJson(run(['version', 'create', 'v0.1.0', '--name', '基线', '--description', '目标/范围/验收口径', '--activate']), 'version create')
    assert.equal(version.version.code, 'v0.1.0')
    const ms = okJson(run(['milestone', 'create', '--name', '文件源里程碑', '--version', 'v0.1.0', '--description', '文件为源', '--deliverable', '文件与索引', '--criteria', '读写一致']), 'milestone create')
    const mcode = ms.milestone.code
    const t1 = okJson(run(['create', '--title', '迁移前任务', '--milestone', mcode, '--priority', 'P2', '--notes', '旧正文']), 'create before migration')
    const id1 = t1.task.id
    const migrated = okJson(run(['migrate', 'files']), 'migrate files')
    assert.equal(migrated.ok, true)
    const docs = path.join(root, 'docs', 'ptask')
    assert.equal(existsSync(path.join(docs, 'v0.1.0', 'info.md')), true)
    const beforeIndex = okJson(run(['index', 'status']), 'index status')

    // --- write path: every command must update Markdown + index (no legacy SQLite rows). ---
    const created = okJson(run(['create', '--title', '文件源新任务', '--milestone', mcode, '--priority', 'P1', '--notes', '文件中的正文\n\n## 小节\n内容']), 'create in file mode')
    const id2 = created.task.id
    assert.ok(id2)
    const createdFile = path.join(docs, 'v0.1.0', mcode, `${id2}.md`)
    assert.equal(existsSync(createdFile), true, 'new task document was written')
    assert.match(readFileSync(createdFile, 'utf8'), /title: 文件源新任务/)
    assert.match(readFileSync(createdFile, 'utf8'), /\n---\n文件中的正文\n\n## 小节\n内容$/)
    // The legacy SQLite task table must not receive file-mode writes.
    const legacyDb = new DatabaseSync(path.join(world.home, '.config', 'ptask', 'ptask.sqlite'), { readOnly: true })
    try {
      assert.equal(legacyDb.prepare('SELECT count(*) AS n FROM tasks WHERE task_id = ?').get(id2).n, 0, 'file-mode create did not write the legacy SQLite table')
      assert.equal(legacyDb.prepare('SELECT count(*) AS n FROM tasks WHERE task_id = ?').get(id1).n, 1, 'legacy row from before migration is untouched')
    } finally {
      legacyDb.close()
    }

    okJson(run(['start', id2]), 'start in file mode')
    assert.match(readFileSync(createdFile, 'utf8'), /\nstatus: doing\n/)
    okJson(run(['update', id2, '--priority', 'P0']), 'update in file mode')
    assert.match(readFileSync(createdFile, 'utf8'), /\npriority: P0\n/)
    okJson(run(['note', 'progress', id2, '已写文件并同步索引']), 'note progress')
    assert.match(readFileSync(createdFile, 'utf8'), /已写文件并同步索引/)
    okJson(run(['done', id2, '--evidence', '交付：文件读写闭环已验证', '--version', 'v0.1.0']), 'done in file mode')
    const doneText = readFileSync(createdFile, 'utf8')
    assert.match(doneText, /\nstatus: done\n/)
    assert.match(doneText, /交付：文件读写闭环已验证/)
    assert.doesNotMatch(doneText, /^deliveredCommit:/m, 'Git delivery fields are no longer written to Markdown')

    // read command sees the committed file state from the index
    const listed = okJson(run(['list']), 'list in file mode')
    const listedText = JSON.stringify(listed)
    assert.match(listedText, /文件源新任务/)
    assert.match(listedText, /迁移前任务/)

    // --- org write path: new version + milestone become Markdown files. ---
    const v2 = okJson(run(['version', 'create', 'v0.2.0', '--name', '下一版', '--description', '目标/范围/验收口径']), 'version create in file mode')
    assert.equal(v2.version.code, 'v0.2.0')
    assert.equal(existsSync(path.join(docs, 'v0.2.0', 'info.md')), true)
    assert.match(readFileSync(path.join(docs, 'v0.2.0', 'info.md'), 'utf8'), /name: 下一版/)
    const ms2 = okJson(run(['milestone', 'create', '--name', '下一里程碑', '--version', 'v0.2.0', '--description', '目标结果', '--deliverable', '交付物', '--criteria', '标准']), 'milestone create in file mode')
    assert.equal(existsSync(path.join(docs, 'v0.2.0', ms2.milestone.code, 'info.md')), true)

    // --- read path freshness: an external edit to the file is picked up by the next read command. ---
    const edited = readFileSync(createdFile, 'utf8').replace('title: 文件源新任务', 'title: 文件源新任务（外部手改）')
    writeFileSync(createdFile, edited, 'utf8')
    const shown = okJson(run(['show', id2]), 'show after external edit')
    assert.match(JSON.stringify(shown), /文件源新任务（外部手改）/, 'read command reconciled the externally edited file')

    // --- archive moves nothing on disk: archived flag in the same file, index reflects it. ---
    okJson(run(['admin', 'archive', id2]), 'archive done task')
    const afterArchive = okJson(run(['list', '--archived']), 'list --archived')
    assert.match(JSON.stringify(afterArchive), /文件源新任务（外部手改）/, 'archived task still listed with --archived')
    assert.match(readFileSync(createdFile, 'utf8'), /\narchived: true\n/)
    assert.equal(existsSync(createdFile), true, 'archiving keeps the document in place')

    const afterIndex = okJson(run(['index', 'status']), 'index status after')
    assert.equal(afterIndex.initialized, true)
    assert.ok(afterIndex.counts.tasks >= 2)
    assert.ok(afterIndex.counts.versions >= 2)
    assert.ok(afterIndex.counts.milestones >= 3)
    assert.ok(beforeIndex.counts.files >= 4)

    // Ignored leftovers (config/inbox/_meta/lock/temp) never become entities.
    const tree = readTree(docs)
    const entityKeys = Object.keys(tree).filter((rel) => /^(v[^/]+\/info\.md|v[^/]+\/M-\d+\/(info\.md|T-\d+\.md)|_pool\/default\/(info\.md|T-\d+\.md))$/.test(rel))
    assert.ok(entityKeys.length >= 7)
  } finally {
    if (prevIndexPath === undefined) delete process.env.PTASK_INDEX_PATH
    else process.env.PTASK_INDEX_PATH = prevIndexPath
    await cleanupWorld(world)
  }
})
