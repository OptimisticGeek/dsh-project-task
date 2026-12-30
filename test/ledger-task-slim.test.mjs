/**
 * T-0525 (B3): task Markdown slimming. New task documents must not write
 * null / empty-array / empty-object values or the retired Git fields; legacy
 * documents carrying them are cleaned the next time the task is written.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'
import { RETIRED_TASK_FIELDS } from '../lib/docs/codec.js'

function okJson(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

const RETIRED_RE = new RegExp(`^(${RETIRED_TASK_FIELDS.join('|')}):`, 'm')
const EMPTY_VALUE_RE = /: (null|\[\]|\{\})$/m

function topLevelKeys(text) {
  const fm = text.slice(4, text.indexOf('\n---\n'))
  return fm
    .split('\n')
    .filter((line) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*:/.test(line))
    .map((line) => line.slice(0, line.indexOf(':')))
}

function fmOf(text) {
  return text.slice(4, text.indexOf('\n---\n'))
}

/** Legacy fat task document: retired Git fields plus null/empty values everywhere. */
function legacyTaskDoc(id, title, body) {
  return [
    '---',
    'schema: ptask/v1',
    'kind: task',
    `id: ${id}`,
    `title: ${title}`,
    'status: open',
    'priority: P2',
    'urgency: 3',
    'size: null',
    'holder: null',
    'tags: []',
    'archived: false',
    'archiveExempt: false',
    'parentId: null',
    'blockMeta: null',
    'dependsOn: []',
    'preconditions: []',
    'resources: []',
    'causedBy: []',
    'causes: []',
    'context:',
    '  goal: null',
    '  progress: 旧进度保留',
    '  decisions: []',
    '  openLoops: []',
    '  handoff: null',
    '  decisionRequest: null',
    'branch: null',
    'branchSource: unbound',
    'doneBranch: main',
    'worktreePath: /tmp/old-worktree',
    'worktreeBase: main',
    'mergedInto: null',
    'mergedAt: null',
    'mergeCommit: null',
    'awaitingMerge: false',
    'deliveredCommit: abc123',
    'deliveryCapturedAt: 2026-12-25T11:30:31.960Z',
    'doneVersion: null',
    'doneVersionSource: null',
    'doneEvidence: null',
    'createdBy: legacy-tester',
    'claimedBy: null',
    'doneBy: null',
    'releasedBy: null',
    'holderSession: null',
    'createdSession: null',
    'createdAt: 2026-12-25T11:27:13.850Z',
    'updatedAt: 2026-12-25T12:29:30.086Z',
    'claimedAt: null',
    'statusChangedAt: 2026-12-25T11:27:13.850Z',
    'doneAt: null',
    'archivedAt: null',
    'archivedBy: null',
    'legacyId: null',
    'revision: 3',
    '---',
    body,
    '',
  ].join('\n')
}

test('file ledger: new task docs are slim, legacy fat docs are cleaned on their next write', async () => {
  const world = await makeWorld()
  const prevIndexPath = process.env.PTASK_INDEX_PATH
  process.env.PTASK_INDEX_PATH = path.join(world.base, 'index.sqlite')
  try {
    const root = await initProject(world, 'task-md-slim')
    const run = (args, label) => okJson(runCli(world, root, [...args, '--json']), label)
    run(['version', 'create', 'v0.1.0', '--name', '瘦身验收', '--description', '目标/范围/验收口径', '--activate'], 'version create')
    const ms = run(['milestone', 'create', '--name', '任务文档瘦身', '--version', 'v0.1.0', '--description', '省略空字段', '--deliverable', '瘦身任务文档', '--criteria', '无空字段'], 'milestone create')
    const mcode = ms.milestone.code
    const legacy = run(['create', '--title', '旧格式胖任务', '--milestone', mcode, '--priority', 'P2', '--notes', '旧任务正文'], 'create legacy')
    const untouched = run(['create', '--title', '未触达旧任务', '--milestone', mcode, '--priority', 'P2', '--notes', '另一份正文'], 'create untouched')
    run(['migrate', 'files'], 'migrate files')
    const docs = path.join(root, 'docs', 'ptask', 'v0.1.0', mcode)
    const legacyFile = path.join(docs, `${legacy.task.id}.md`)
    const untouchedFile = path.join(docs, `${untouched.task.id}.md`)
    assert.equal(existsSync(legacyFile), true)
    assert.equal(existsSync(untouchedFile), true)

    // A task created after migration is written straight to the slim Markdown shape.
    const fresh = run(['create', '--title', '迁移后新任务', '--milestone', mcode, '--priority', 'P2', '--notes', '新任务正文'], 'create after migration')
    const freshFile = path.join(docs, `${fresh.task.id}.md`)
    assert.equal(existsSync(freshFile), true, 'new task document was written in file mode')
    const freshText = readFileSync(freshFile, 'utf8')
    const freshFm = fmOf(freshText)
    assert.doesNotMatch(freshFm, EMPTY_VALUE_RE, 'new task frontmatter has no null / [] / {} values')
    assert.doesNotMatch(freshFm, RETIRED_RE, 'new task frontmatter has no retired Git fields')
    const freshKeys = topLevelKeys(freshText)
    assert.ok(freshKeys.length <= 20, `new task should keep only populated top-level keys, got ${freshKeys.length}: ${freshKeys.join(',')}`)
    assert.equal(freshKeys.includes('title'), true)
    assert.equal(freshKeys.includes('status'), true)
    assert.equal(freshKeys.includes('notes'), false, 'notes stays in the body')
    assert.match(freshText, /\n---\n新任务正文$/)
    const shownFresh = run(['show', fresh.task.id], 'show fresh task')
    assert.match(JSON.stringify(shownFresh), /迁移后新任务/)

    // Replace both migrated files with the fat legacy shape to simulate old documents.
    writeFileSync(legacyFile, legacyTaskDoc(legacy.task.id, '旧格式胖任务', '旧任务正文'), 'utf8')
    writeFileSync(untouchedFile, legacyTaskDoc(untouched.task.id, '未触达旧任务', '另一份正文'), 'utf8')
    assert.match(readFileSync(legacyFile, 'utf8'), RETIRED_RE)
    assert.match(readFileSync(legacyFile, 'utf8'), EMPTY_VALUE_RE)

    // Reading a fat legacy file still works (backward compatible).
    const shownOld = run(['show', legacy.task.id], 'show legacy task')
    const shownTask = shownOld.task || shownOld.result?.task || {}
    assert.equal(shownTask.title, '旧格式胖任务')
    assert.match(JSON.stringify(shownOld), /旧进度保留/)

    // Writing the task (start) lazily rewrites it in the slim shape.
    run(['start', legacy.task.id], 'start legacy task')
    const cleaned = readFileSync(legacyFile, 'utf8')
    const cleanedFm = fmOf(cleaned)
    assert.doesNotMatch(cleanedFm, RETIRED_RE, 'retired Git fields are cleaned on write')
    assert.doesNotMatch(cleanedFm, EMPTY_VALUE_RE, 'null / [] / {} fields are cleaned on write')
    assert.match(cleanedFm, /^title: 旧格式胖任务$/m)
    assert.match(cleanedFm, /^status: doing$/m)
    assert.match(cleanedFm, /^  progress: 旧进度保留$/m)
    assert.match(cleaned, /\n---\n旧任务正文\n$/, 'notes body survives the cleanup')
    assert.ok(topLevelKeys(cleaned).length <= 22, `cleaned legacy task keeps only populated keys, got ${topLevelKeys(cleaned).length}`)
    assert.doesNotMatch(cleaned, /^(branch|branchSource|doneBranch|worktreePath|worktreeBase|mergedInto|mergedAt|mergeCommit|deliveredCommit|deliveryCapturedAt|awaitingMerge):/m)

    // Lazy migration: the unrelated task was not rewritten by touching another task.
    assert.match(readFileSync(untouchedFile, 'utf8'), RETIRED_RE, 'untouched legacy file stays as-is until its own next write')
    run(['start', untouched.task.id], 'start untouched legacy task')
    const cleanedUntouched = readFileSync(untouchedFile, 'utf8')
    assert.doesNotMatch(fmOf(cleanedUntouched), RETIRED_RE)
    assert.doesNotMatch(fmOf(cleanedUntouched), EMPTY_VALUE_RE)
    assert.match(cleanedUntouched, /\n---\n另一份正文\n$/)

    // Reading everything back still sees valid business data after lazy cleanup.
    const listed = run(['list'], 'list tasks')
    const listedText = JSON.stringify(listed)
    assert.match(listedText, /旧格式胖任务/)
    assert.match(listedText, /未触达旧任务/)
    assert.match(listedText, /迁移后新任务/)
  } finally {
    if (prevIndexPath === undefined) delete process.env.PTASK_INDEX_PATH
    else process.env.PTASK_INDEX_PATH = prevIndexPath
    await cleanupWorld(world)
  }
})
