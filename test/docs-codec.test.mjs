import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DOC_SCHEMA,
  DocError,
  RETIRED_TASK_FIELDS,
  decodeDocument,
  encodeDocument,
  parseYamlSubset,
  stringifyYamlSubset,
  splitFrontmatter,
} from '../lib/docs/codec.js'
import { classifyPath, milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'
import { normalizeTask } from '../lib/model.js'

const sampleTask = () => normalizeTask({
  id: 'T-0123',
  title: '索引对账：可观测性 & 自愈',
  status: 'doing',
  priority: 'P2',
  urgency: 3,
  size: null,
  holder: 'OptimisticGeek',
  tags: ['storage', 'sqlite'],
  archived: false,
  archiveExempt: false,
  parentId: null,
  role: null,
  blockMeta: null,
  dependsOn: [{ id: 'T-0121', type: 'hard', note: '' }],
  preconditions: [{ id: 'pc-0001', type: 'manual_confirm', params: { reason: '确认: 迁移演练通过', level: 2 }, required: true, satisfied: false, satisfiedBy: null, confirmedAt: null }],
  resources: [{ id: 'res-0001', type: 'doc', title: '设计文档', url: 'https://example.com/a?b=1&c=2', note: '见第 5 节', status: 'draft', supersededBy: null, approvedBy: null, approvedAt: null, createdAt: '2026-12-29T02:00:00.000Z', updatedAt: '2026-12-29T02:00:00.000Z' }],
  causedBy: [],
  causes: [],
  context: {
    goal: '让索引自愈过程可观测',
    progress: null,
    decisions: [{ text: '采用 mtime 过滤 + 事件驱动', by: '老板', at: '2026-12-29T02:00:00.000Z' }],
    openLoops: [],
    handoff: null,
    decisionRequest: { question: '选哪个？', options: [{ label: '方案 A', why: '简单', recommended: true }, { label: '方案 B', why: '复杂', recommended: false }] },
  },
  doneVersion: null,
  doneVersionSource: null,
  doneEvidence: '第一行证据\n第二行：包含 # 与 "引号"\n第三行',
  createdBy: 'OptimisticGeek',
  claimedBy: 'OptimisticGeek',
  doneBy: null,
  releasedBy: null,
  holderSession: 'sess-abc',
  createdSession: 'sess-abc',
  createdAt: '2026-12-29T02:10:00.000Z',
  updatedAt: '2026-12-29T02:30:00.000Z',
  claimedAt: '2026-12-29T02:12:00.000Z',
  statusChangedAt: '2026-12-29T02:12:00.000Z',
  doneAt: null,
  archivedAt: null,
  archivedBy: null,
  legacyId: null,
  revision: 7,
  milestoneCode: 'M-0047',
  notes: '做什么：实现文档编解码。\n\n## 验收\n- 往返一致\n- 含 `code` 与 : 冒号',
})

const sampleVersion = {
  code: 'v0.4.0',
  name: '文件为源：Markdown 存储与增量索引',
  description: '# v0.4.0 文件为源\n\n## 目标\n把主数据迁到 Markdown。\n\n## 验收口径\n- 改一个文件只更新一条索引',
  status: 'active',
  order: 5,
  releasedAt: null,
  activatedAt: '2026-12-29T03:00:00.000Z',
  createdAt: '2026-12-29T02:00:00.000Z',
  updatedAt: '2026-12-29T03:00:00.000Z',
  revision: 2,
}

const sampleMilestone = {
  code: 'M-0047',
  name: '文档层与索引库可重建',
  description: '预期结果与范围：交付文档布局/编解码与索引库。',
  status: 'active',
  order: 1,
  versionSeq: 1,
  dependsOnMilestone: [{ code: 'M-0046', note: '依赖之前的能力' }],
  acceptanceCriteria: ['对象→Markdown→对象逐字段往返一致', '序列化两次字节一致'],
  deliverable: '文档布局/编解码模块与索引库',
  acceptMode: 'self',
  reason: '含冒号: 与 # 井号',
  doneEvidence: '',
  signOff: '',
  acceptedAt: null,
  acceptedBy: '',
  createdAt: '2026-12-29T03:00:00.000Z',
  updatedAt: '2026-12-29T03:00:00.000Z',
  revision: 1,
  versionCode: 'v0.4.0',
}

test('restricted YAML subset round-trips scalars, nested maps, arrays, flow values and literal blocks', () => {
  const value = {
    schema: 'ptask/v1',
    kind: 'task',
    id: 'T-0123',
    title: 'a: b # not comment',
    empty: '',
    quoted: '  leading and trailing  ',
    numericLike: '00123',
    boolLike: 'true',
    realNull: null,
    yes: true,
    no: false,
    count: 42,
    ratio: 0.5,
    tags: ['a', 'b, c', '[x]', 'true', '12'],
    nested: { goal: 'line1\nline2', list: [{ id: 'T-0001', type: 'hard', note: '' }], empty: [], emptyMap: {} },
    block: '第一行\n  第二行缩进\n第三行',
    colonUrl: 'https://example.com/a?b=1&c=2',
    hash: 'abc # not a comment inside quotes',
  }
  const text = stringifyYamlSubset(value)
  assert.deepEqual(parseYamlSubset(text), value)
  assert.equal(stringifyYamlSubset(parseYamlSubset(text)), text, 'serialization is deterministic')
})

test('manual YAML forms: block sequences at same indent, block maps inside sequences values, comments and quotes', () => {
  const text = [
    'name: "示例" # trailing comment',
    "single: 'it''s'",
    'criteria:',
    '  - 第一条',
    '  - "第二条: 带冒号"',
    'tags: [a, b, "c d"]',
    'dependsOn:',
    '  - { id: T-0001, type: hard, note: "" }',
    '  - {id: T-0002, type: soft, note: "说明: ok"}',
    'map:',
    '  nested: true',
    '  num: -3',
    '',
  ].join('\n')
  assert.deepEqual(parseYamlSubset(text), {
    name: '示例',
    single: "it's",
    criteria: ['第一条', '第二条: 带冒号'],
    tags: ['a', 'b', 'c d'],
    dependsOn: [{ id: 'T-0001', type: 'hard', note: '' }, { id: 'T-0002', type: 'soft', note: '说明: ok' }],
    map: { nested: true, num: -3 },
  })
})

test('malformed YAML fails with PARSE_ERROR instead of guessing', () => {
  assert.throws(() => parseYamlSubset('a: [1, 2\nb: 3'), (error) => error instanceof DocError && error.code === 'PARSE_ERROR')
  assert.throws(() => parseYamlSubset('a: {x: 1'), (error) => error instanceof DocError && error.code === 'PARSE_ERROR')
  assert.throws(() => parseYamlSubset('a: 1\n  b: 2'), (error) => error instanceof DocError && error.code === 'PARSE_ERROR')
})

test('version document round-trips and is byte-stable', () => {
  const loc = versionLocation('v0.4.0')
  const text = encodeDocument('version', sampleVersion)
  const back = decodeDocument('version', text, loc)
  assert.deepEqual(back, sampleVersion)
  assert.equal(encodeDocument('version', back), text)
  assert.match(text, /^---\n/)
  assert.match(text, /\n---\n# v0\.4\.0 文件为源\n/)
  assert.doesNotMatch(text.slice(4, text.indexOf('\n---\n')), /^description:/m)
  assert.doesNotMatch(text.slice(4, text.indexOf('\n---\n')), /^code:/m)
})

test('milestone document round-trips, body is description, path supplies version membership', () => {
  const loc = milestoneLocation({ id: 'M-0047', versionId: 'v0.4.0' })
  const text = encodeDocument('milestone', sampleMilestone)
  const back = decodeDocument('milestone', text, loc)
  assert.deepEqual(back, sampleMilestone)
  assert.equal(encodeDocument('milestone', back), text)
  const fm = text.slice(4, text.indexOf('\n---\n'))
  assert.doesNotMatch(fm, /^description:/m)
  assert.doesNotMatch(fm, /^versionCode:/m)
  assert.match(fm, /^id: M-0047$/m)
  const defaultLoc = milestoneLocation({ id: 'default', versionId: null })
  const defaultMilestone = { ...sampleMilestone, code: 'default', name: '需求池', versionCode: null, versionSeq: null }
  const defaultBack = decodeDocument('milestone', encodeDocument('milestone', defaultMilestone), defaultLoc)
  assert.equal(defaultBack.code, 'default')
  assert.equal(defaultBack.versionCode, null)
})

test('task document round-trips losslessly, keeps unknown fields, body is notes verbatim and milestoneCode stays out of frontmatter', () => {
  const loc = taskLocation({ id: 'T-0123', versionId: 'v0.4.0', milestoneId: 'M-0047' })
  const task = { ...sampleTask(), futureField: { keep: ['me', 1] } }
  const text = encodeDocument('task', task)
  const back = decodeDocument('task', text, loc)
  assert.deepEqual(back, task)
  assert.equal(encodeDocument('task', back), text)
  assert.equal(back.notes, task.notes, 'notes body is preserved byte for byte, including ## headings')
  assert.equal(back.milestoneCode, 'M-0047')
  assert.equal(back.doneEvidence, task.doneEvidence)
  const fm = text.slice(4, text.indexOf('\n---\n'))
  assert.doesNotMatch(fm, /^notes:/m)
  assert.doesNotMatch(fm, /^milestoneCode:/m)
  assert.match(fm, /^id: T-0123$/m)
  assert.match(fm, /^doneEvidence: \|-$/m)
  assert.match(fm, /^futureField:$/m)
})

+test('task serialization omits null/empty fields and retired Git fields, and decode restores normalized defaults', () => {
  const loc = taskLocation({ id: 'T-0123', versionId: 'v0.4.0', milestoneId: 'M-0047' })
  const retired = {
    branch: 'feature/retired',
    branchSource: 'feature',
    doneBranch: 'main',
    deliveredCommit: 'deadbeef',
    deliveryCapturedAt: '2026-12-25T11:30:31.960Z',
    worktreePath: '/tmp/retired-worktree',
    worktreeBase: 'main',
    mergedInto: 'main',
    mergedAt: '2026-12-25T11:31:00.000Z',
    mergeCommit: 'cafebabe',
    awaitingMerge: false,
  }
  assert.deepEqual([...RETIRED_TASK_FIELDS].sort(), Object.keys(retired).sort(), 'retired list matches normalizeTask/0.5.0 cleanup list')
  const raw = {
    ...sampleTask(),
    tags: [],
    holder: null,
    parentId: null,
    blockMeta: null,
    size: null,
    doneVersion: null,
    doneEvidence: null,
    claimedAt: null,
    doneAt: null,
    legacyId: null,
    holderSession: null,
    createdSession: null,
    statusChangedAt: null,
    ...retired,
    futureField: { keep: ['me', 1] },
  }
  const expected = normalizeTask(structuredClone(raw))
  const text = encodeDocument('task', raw)
  const fm = text.slice(4, text.indexOf('\n---\n'))
  const topKeys = fm.split('\n').filter((line) => /^[A-Za-z0-9_][A-Za-z0-9_.-]*:/.test(line)).map((line) => line.slice(0, line.indexOf(':')))
  for (const key of RETIRED_TASK_FIELDS) assert.equal(topKeys.includes(key), false, `retired field must not be written: ${key}`)
  assert.doesNotMatch(fm, /: (null|\[\]|\{\})$/, 'no null / empty array / empty object is serialized')
  assert.equal(topKeys.includes('doneEvidence'), false)
  assert.equal(topKeys.includes('blockMeta'), false)
  assert.equal(topKeys.includes('context'), true, 'non-empty context is kept, with its empty members omitted')
  assert.equal(topKeys.includes('futureField'), true, 'unknown extras are preserved')
  assert.ok(topKeys.length <= 22, `slim top-level key count should drop clearly, got ${topKeys.length}`)
  assert.ok(Object.keys(raw).length - topKeys.length >= 20, 'many null/empty/retired fields were dropped')
  const back = decodeDocument('task', text, loc)
  assert.deepEqual(back, expected, 'omitted null/empty fields are restored on decode; retired fields stay gone')
  for (const key of ['holder', 'parentId', 'doneVersion', 'doneEvidence', 'claimedAt', 'statusChangedAt', 'doneAt', 'legacyId']) {
    assert.equal(back[key], null, `decoded default restored for ${key}`)
  }
  assert.deepEqual(back.tags, [])
  assert.equal(back.context.goal, '让索引自愈过程可观测')
  assert.deepEqual(back.context.openLoops, [])
  assert.equal(back.context.handoff, null)
  assert.deepEqual(back.futureField, { keep: ['me', 1] })
  assert.equal(encodeDocument('task', back), text, 'slim encoding is byte-stable')

  const bare = { ...sampleTask(), context: { goal: null, progress: null, decisions: [], openLoops: [], handoff: null, decisionRequest: null } }
  const bareText = encodeDocument('task', bare)
  assert.doesNotMatch(bareText.slice(4, bareText.indexOf('\n---\n')), /^context:/m, 'a default-only context object is omitted entirely')
  assert.deepEqual(decodeDocument('task', bareText, loc).context, normalizeTask(bare).context, 'the default context is restored on decode')
})

test('legacy task document with retired fields and empty values is cleaned on re-encode without losing data', () => {
  const loc = taskLocation({ id: 'T-0123', versionId: 'v0.4.0', milestoneId: 'M-0047' })
  const legacy = [
    '---',
    'schema: ptask/v1',
    'kind: task',
    'id: T-0123',
    'title: 旧格式任务',
    'status: done',
    'priority: P2',
    'urgency: 3',
    'size: null',
    'holder: OptimisticGeek',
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
    '  progress: 完成交付。',
    '  decisions: []',
    '  openLoops: []',
    '  handoff: null',
    '  decisionRequest: null',
    'branch: feature/legacy',
    'branchSource: feature',
    'doneBranch: main',
    'worktreePath: null',
    'worktreeBase: null',
    'mergedInto: null',
    'mergedAt: null',
    'mergeCommit: null',
    'awaitingMerge: false',
    'deliveredCommit: abc123',
    'deliveryCapturedAt: 2026-12-25T11:30:31.960Z',
    'doneVersion: v0.4.0',
    'doneVersionSource: manual',
    'doneEvidence: 关键证据保留。',
    'createdBy: OptimisticGeek',
    'claimedBy: OptimisticGeek',
    'doneBy: OptimisticGeek',
    'releasedBy: null',
    'createdAt: 2026-12-25T11:27:13.850Z',
    'updatedAt: 2026-12-25T12:29:30.086Z',
    'claimedAt: 2026-12-25T11:28:36.039Z',
    'statusChangedAt: 2026-12-25T12:29:30.086Z',
    'doneAt: 2026-12-25T11:30:31.960Z',
    'archivedAt: null',
    'archivedBy: null',
    'legacyId: null',
    'revision: 7',
    '---',
    '旧正文第一行',
    '',
    '## 小节',
    '保留正文',
    '',
  ].join('\n')
  const decoded = decodeDocument('task', legacy, loc)
  assert.equal(decoded.title, '旧格式任务')
  assert.equal(decoded.context.progress, '完成交付。')
  assert.equal(decoded.doneEvidence, '关键证据保留。')
  const cleaned = encodeDocument('task', decoded)
  const fm = cleaned.slice(4, cleaned.indexOf('\n---\n'))
  for (const key of RETIRED_TASK_FIELDS) assert.doesNotMatch(fm, new RegExp(`^${key}:`, 'm'))
  assert.doesNotMatch(fm, /: (null|\[\]|\{\})$/m)
  assert.doesNotMatch(fm, /^branch:|^worktreePath:|^mergedInto:/m)
  const back = decodeDocument('task', cleaned, loc)
  assert.deepEqual(back, decoded, 'lazy cleanup is lossless for retained data')
  assert.equal(back.notes, '旧正文第一行\n\n## 小节\n保留正文\n')
  assert.equal(back.doneEvidence, '关键证据保留。')
  assert.equal(back.doneVersion, 'v0.4.0')
  assert.equal(back.revision, 7)
})

test('decode rejects identity/structure violations with DocError', () => {
  const loc = taskLocation({ id: 'T-0123', versionId: 'v0.4.0', milestoneId: 'M-0047' })
  const good = encodeDocument('task', sampleTask())
  const wrongId = good.replace('id: T-0123', 'id: T-0999')
  assert.throws(() => decodeDocument('task', wrongId, loc), (error) => error.code === 'INVALID' && /路径身份/.test(error.message))
  const wrongKind = good.replace('kind: task', 'kind: version')
  assert.throws(() => decodeDocument('task', wrongKind, loc), (error) => error.code === 'INVALID' && /kind/.test(error.message))
  const noSchema = good.replace('schema: ptask/v1', 'schema: other/v9')
  assert.throws(() => decodeDocument('task', noSchema, loc), (error) => error.code === 'INVALID' && /schema/.test(error.message))
  const notesInFm = good.replace('\n---\n', '\nnotes: duplicate\n---\n')
  assert.throws(() => decodeDocument('task', notesInFm, loc), (error) => error.code === 'INVALID' && /正文/.test(error.message))
  const milestoneInTask = good.replace('\n---\n', '\nmilestoneCode: M-9999\n---\n')
  assert.throws(() => decodeDocument('task', milestoneInTask, loc), (error) => error.code === 'INVALID')
  assert.throws(() => splitFrontmatter('no frontmatter'), (error) => error.code === 'PARSE_ERROR')
  const badStatus = encodeDocument('task', { ...sampleTask(), status: 'doing' }).replace('status: doing', 'status: flying')
  assert.throws(() => decodeDocument('task', badStatus, loc), (error) => error.code === 'INVALID' && /status/.test(error.message))
  assert.equal(DOC_SCHEMA, 'ptask/v1')
})

test('layout whitelist classifies canonical paths and ignores everything else', () => {
  assert.deepEqual(classifyPath('docs/ptask/v0.4.0/info.md'), { path: 'docs/ptask/v0.4.0/info.md', relPath: 'v0.4.0/info.md', kind: 'version', id: 'v0.4.0', versionId: 'v0.4.0', milestoneId: null })
  assert.deepEqual(classifyPath('v0.4.0/M-0047/info.md'), { path: 'docs/ptask/v0.4.0/M-0047/info.md', relPath: 'v0.4.0/M-0047/info.md', kind: 'milestone', id: 'M-0047', versionId: 'v0.4.0', milestoneId: 'M-0047' })
  assert.deepEqual(classifyPath('docs/ptask/v0.4.0/M-0047/T-0123.md'), { path: 'docs/ptask/v0.4.0/M-0047/T-0123.md', relPath: 'v0.4.0/M-0047/T-0123.md', kind: 'task', id: 'T-0123', versionId: 'v0.4.0', milestoneId: 'M-0047' })
  assert.deepEqual(classifyPath('_pool/default/info.md'), { path: 'docs/ptask/_pool/default/info.md', relPath: '_pool/default/info.md', kind: 'milestone', id: 'default', versionId: null, milestoneId: 'default' })
  assert.deepEqual(classifyPath('docs/ptask/_pool/default/T-0123.md'), { path: 'docs/ptask/_pool/default/T-0123.md', relPath: '_pool/default/T-0123.md', kind: 'task', id: 'T-0123', versionId: null, milestoneId: 'default' })
  for (const ignored of [
    'docs/ptask/config.json', 'docs/ptask/BOSS-INBOX.md', 'docs/ptask/.boss-inbox-state.json', 'docs/ptask/v0.4.0/notes.md',
    'docs/ptask/v0.4.0/M-0047/notes.md', 'docs/ptask/v0.4.0/M-0047/T-12.md', 'docs/ptask/v0.4.0/M-0047/T-0123.md.tmp',
    'docs/ptask/v0.4.0/M-0047/.T-0123.md.tmp-1', 'docs/ptask/v0.4.0/T-0123.md', 'docs/ptask/_meta/tags.json',
    'docs/ptask/_pool/default/M-0047/info.md', 'docs/ptask/_pool/M-0047/info.md', 'docs/ptask/v0.4.0/default/info.md',
    'docs/ptask/v0.4.0/M-0047/T-0123.txt', '../outside/info.md', 'docs/ptask/v0.4.0/../x/info.md',
  ]) assert.equal(classifyPath(ignored), null, `should ignore ${ignored}`)
  assert.equal(classifyPath('README.md'), null)
})

test('location builders match classifyPath round-trip for all placements', () => {
  const places = [
    versionLocation('v0.4.0'),
    milestoneLocation({ id: 'M-0047', versionId: 'v0.4.0' }),
    milestoneLocation({ id: 'default', versionId: null }),
    taskLocation({ id: 'T-0472', versionId: 'v0.4.0', milestoneId: 'M-0047' }),
    taskLocation({ id: 'T-0454', versionId: null, milestoneId: 'default' }),
  ]
  for (const place of places) {
    const classified = classifyPath(place.path)
    assert.deepEqual(classified, { path: place.path, relPath: place.relPath, kind: place.kind, id: place.id, versionId: place.versionId, milestoneId: place.milestoneId })
  }
})
