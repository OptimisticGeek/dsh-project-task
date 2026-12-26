/**
 * T-0409: progressFeed projection (overview 「最新进展」 module + milestone
 * 最新动线). Contract in docs/LATEST-PROGRESS-DESIGN.md §3: one entry per task
 * (history snapshots never carry context), newest first, cancelled excluded,
 * text normalized + capped at 300, whole feed capped at 50, byMilestone holds
 * each milestone's newest entry; pruned history degrades to `current` entries.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { act } from '../lib/service.js'
import { buildProgressView } from '../lib/progress-data.js'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

const LONG = '长'.repeat(400)

test('progressFeed: one entry per task, newest first, cancelled excluded, text capped', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-progress-feed-'))
  try {
    execFileSync('git', ['init', '--quiet', '--initial-branch=feat/feed', root], { windowsHide: true })
    // T-0001 doing: two progress writes collapse to ONE entry with the latest text.
    await act(root, CONFIG, { action: 'create', title: '进行中任务', priority: 'P1', branch: 'feat/feed', by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'start', id: 'T-0001', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_progress', id: 'T-0001', text: '第一次进展', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_progress', id: 'T-0001', text: '第二次进展 覆盖现值', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    // T-0002 open but already carrying progress.
    await act(root, CONFIG, { action: 'create', title: '待开始任务', priority: 'P2', branch: 'feat/feed', by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_progress', id: 'T-0002', text: '还没开工但已有进展', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    // T-0003 done: completions keep their progress entry in the narrative.
    await act(root, CONFIG, { action: 'create', title: '已完成任务', priority: 'P2', branch: 'feat/feed', by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'start', id: 'T-0003', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_progress', id: 'T-0003', text: '完成前的进展', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'done', id: 'T-0003', by: 'Tester', person: 'Tester', evidence: '单测证据' }, 'Tester', { cwd: root })
    // T-0004 cancelled (soft delete): excluded from the feed.
    await act(root, CONFIG, { action: 'create', title: '取消任务', priority: 'P3', branch: 'feat/feed', by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_progress', id: 'T-0004', text: '被取消前的进展', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'delete', id: 'T-0004', by: 'Tester' }, 'Tester', { cwd: root })
    // T-0005: 400-char progress is capped at 300 with an ellipsis.
    await act(root, CONFIG, { action: 'create', title: '长文任务', priority: 'P2', branch: 'feat/feed', by: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'start', id: 'T-0005', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    await act(root, CONFIG, { action: 'context_progress', id: 'T-0005', text: LONG, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })

    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_feed' })
    const feed = view.progressFeed
    assert.ok(feed, 'projection exposes progressFeed')
    assert.equal(feed.total, 4, 'T-0004 cancelled is excluded; four tasks carry progress')
    assert.equal(feed.capped, 50)
    assert.equal(feed.items.length, 4)
    // Newest first: T-0005 was written last.
    assert.equal(feed.items[0].taskId, 'T-0005')
    for (let i = 1; i < feed.items.length; i += 1) {
      assert.ok(String(feed.items[i - 1].at) >= String(feed.items[i].at), 'items are sorted newest first')
    }
    const t1 = feed.items.find((item) => item.taskId === 'T-0001')
    assert.equal(t1.text, '第二次进展 覆盖现值', 'one entry per task with the current progress text')
    assert.equal(t1.current, false, 'history entry found → not a fallback')
    assert.equal(t1.taskGroup, 'doing')
    assert.equal(t1.by, 'Tester')
    const t5 = feed.items.find((item) => item.taskId === 'T-0005')
    assert.equal(t5.text.length, 300)
    assert.ok(t5.text.endsWith('…'), 'over-long text is capped with an ellipsis')
    const t3 = feed.items.find((item) => item.taskId === 'T-0003')
    assert.equal(t3.taskGroup, 'done', 'completed tasks stay in the narrative')
    assert.equal(feed.items.some((item) => item.taskId === 'T-0004'), false, 'cancelled tasks never appear')
    // byMilestone: every milestone with feed entries carries its newest entry.
    assert.ok(feed.byMilestone.default, 'default milestone has a latest movement')
    assert.equal(feed.byMilestone.default.taskId, 'T-0005')
    assert.equal(feed.byMilestone.default.text, t5.text)
    // Field shape matches the documented contract.
    for (const item of feed.items) {
      for (const key of ['at', 'taskId', 'taskTitle', 'taskGroup', 'milestoneCode', 'milestoneName', 'text', 'by', 'current']) {
        assert.ok(key in item, `feed item carries ${key}`)
      }
    }
    assert.equal(JSON.stringify(view).includes(root), false, 'must not leak host project path')
    assert.equal(JSON.stringify(view).includes('before'), false, 'must not leak raw history snapshots')

    // Pruned history (no context_progress entries left) degrades to `current`
    // entries at the task update time instead of dropping old tasks silently.
    const pruned = await buildProgressView(root, CONFIG, { projectId: 'prj_feed', history: [] })
    assert.ok(pruned.progressFeed.items.length >= 4)
    for (const item of pruned.progressFeed.items) {
      assert.equal(item.current, true, 'pruned history falls back to current entries')
      assert.ok(item.at, 'fallback entry still carries a time')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('progressFeed: empty project degrades to an empty feed, not a crash', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-progress-feed-empty-'))
  try {
    execFileSync('git', ['init', '--quiet', '--initial-branch=feat/feed', root], { windowsHide: true })
    await act(root, CONFIG, { action: 'create', title: '无进展任务', priority: 'P2', branch: 'feat/feed', by: 'Tester' }, 'Tester', { cwd: root })
    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_feed_empty' })
    assert.ok(view.progressFeed)
    assert.equal(view.progressFeed.total, 0)
    assert.deepEqual(view.progressFeed.items, [])
    assert.deepEqual(view.progressFeed.byMilestone, {})
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})