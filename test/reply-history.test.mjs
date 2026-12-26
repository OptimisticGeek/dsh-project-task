/**
 * T-0381 (R20, direction C + H6): the local reply-history corpus and the
 * pinned-templates file reader. Pure unit tests — tokenization, corpus
 * building (inbox lines + decision records), frequency clustering, similar-
 * case matching with the shared-token threshold, and BOSS-TEMPLATES.md parsing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { tokenize, countShared, jaccard, buildReplyCorpus, commonReplies, similarCases } from '../lib/reply-history.js'
import { readBossTemplates, BOSS_TEMPLATES_FILENAME } from '../lib/boss-templates.js'

const stateOf = (tasks) => ({ board: { tasks } })

test('tokenize: CJK character bigrams + lowercase ascii words', () => {
  const tokens = tokenize('接口方案 T-0375 task')
  assert.ok(tokens.has('接口'))
  assert.ok(tokens.has('口方'))
  assert.ok(tokens.has('方案'))
  assert.ok(tokens.has('t-0375'), 'ascii words lowercased')
  assert.ok(tokens.has('task'))
  // Single CJK char kept; short ascii (<3 chars) ignored.
  const single = tokenize('难 ok')
  assert.ok(single.has('难'))
  assert.equal(single.has('ok'), false)
})

test('countShared / jaccard basics', () => {
  const a = new Set(['x', 'y', 'z'])
  const b = new Set(['y', 'z', 'w'])
  assert.equal(countShared(a, b), 2)
  assert.equal(jaccard(a, b), 2 / 4)
  assert.equal(jaccard(new Set(), new Set()), 0)
})

test('buildReplyCorpus: inbox lines become task-referenced replies; decisions become entries', () => {
  const tasks = [
    { id: 'T-0375', title: '接口方案二改造', context: { decisions: [{ text: '老板拍板：同意方案二（加字段）', at: '2026-12-20T00:00:00.000Z' }] } },
    { id: 'T-0376', title: '发布准备', context: { decisions: [] } },
    { id: 'T-0377', title: '无上下文' },
  ]
  const corpus = buildReplyCorpus(stateOf(tasks), {
    items: [
      { text: '任务 T-0375：允许' },
      { text: '任务 t-0375：按推荐办' },
      { text: '无编号的普通指令' },
      { text: '任务 T-0376：' },
    ],
  })
  const inbox = corpus.filter((entry) => entry.source === 'inbox')
  assert.equal(inbox.length, 2, 'only task-referenced lines with a body become replies')
  assert.equal(inbox[0].taskId, 'T-0375')
  assert.equal(inbox[0].text, '允许')
  assert.equal(inbox[0].taskTitle, '接口方案二改造')
  assert.equal(inbox[1].text, '按推荐办', 'lowercase reference normalized to T- form')
  const decisions = corpus.filter((entry) => entry.source === 'decision')
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0].taskId, 'T-0375')
  assert.equal(decisions[0].taskTitle, '接口方案二改造')
  assert.ok(decisions[0].at)
})

test('buildReplyCorpus: cap keeps the newest entries', () => {
  const tasks = Array.from({ length: 5 }, (_, i) => ({ id: `T-000${i}`, title: `任务${i}`, context: { decisions: [{ text: `决策${i}` }] } }))
  const corpus = buildReplyCorpus(stateOf(tasks), { items: [] }, { cap: 3 })
  assert.equal(corpus.length, 3)
  assert.equal(corpus[2].text, '决策4', 'newest kept')
})

test('commonReplies: frequency ≥2, decisions excluded, length filters', () => {
  const entries = [
    { source: 'inbox', taskId: 'T-0001', text: '允许' },
    { source: 'inbox', taskId: 'T-0002', text: '允许' },
    { source: 'inbox', taskId: 'T-0003', text: '先挂起' },
    { source: 'decision', taskId: 'T-0004', text: '允许' },
    { source: 'inbox', taskId: 'T-0005', text: 'x' },
  ]
  const common = commonReplies(entries)
  assert.equal(common.length, 1, 'only the ≥2× inbox body qualifies')
  assert.equal(common[0].text, '允许')
  assert.equal(common[0].count, 2)
})

test('similarCases: shared-token threshold, ranking, citation fields', () => {
  const entries = [
    { source: 'inbox', taskId: 'T-0375', taskTitle: '接口方案二改造', text: '允许' },
    { source: 'decision', taskId: 'T-0400', taskTitle: '数据库迁移', text: '换用新库' },
  ]
  const cases = similarCases(tokenize('接口方案待拍板 接口方案'), entries)
  assert.equal(cases.length, 1)
  assert.equal(cases[0].taskId, 'T-0375')
  assert.equal(cases[0].source, 'inbox')
  assert.equal(cases[0].text, '允许')
  assert.ok(cases[0].shared >= 3, 'shared bigrams meet the threshold')
  assert.ok(cases[0].score > 0)
  // Unrelated query suggests nothing.
  assert.equal(similarCases(tokenize('前端样式调整'), entries).length, 0)
})

test('readBossTemplates: missing file degrades; comments/blank/list markers stripped; capped', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-tpl-'))
  try {
    const missing = readBossTemplates(root)
    assert.equal(missing.exists, false)
    assert.deepEqual(missing.lines, [])

    const file = path.join(root, 'docs', 'ptask', BOSS_TEMPLATES_FILENAME)
    await mkdir(path.join(root, 'docs', 'ptask'), { recursive: true })

    // Structure handling (below the cap): headings, blanks and comments drop;
    // list markers strip; order preserved.
    await writeFile(file, '# 我的固定指令\n\n先同步最新进展再决定\n- 列表项也被接受\n<!-- comment -->\n', 'utf8')
    const parsed = readBossTemplates(root)
    assert.equal(parsed.exists, true)
    assert.deepEqual(parsed.lines, ['先同步最新进展再决定', '列表项也被接受'])

    // Cap: 14 lines keep the newest… (first) BOSS_TEMPLATES_MAX_LINES.
    const many = Array.from({ length: 14 }, (_, i) => `指令${i + 1}`).join('\n')
    await writeFile(file, many, 'utf8')
    const capped = readBossTemplates(root)
    assert.equal(capped.lines.length, 10)
    assert.equal(capped.lines[0], '指令1')
    assert.equal(capped.lines[9], '指令10')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})