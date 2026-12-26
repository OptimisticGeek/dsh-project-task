/**
 * T-0391: block() advises (never rejects) when a boss-waiting block carries no
 * structured decision card; carded, markered or non-boss blocks stay warning-free.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'

const CONFIG = normalizeConfig({ version: { auto: false, require: false } })

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-block-warn-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const prepare = async (root, title) => {
  const created = await act(root, CONFIG, { action: 'create', title, by: 'Tester' }, 'Tester', { cwd: root })
  await act(root, CONFIG, { action: 'start', id: created.task.id, by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
  return created.task.id
}

test('boss-waiting block without a decision card warns but still blocks', async () => {
  await withRoot(async (root) => {
    const id = await prepare(root, '纯文本理由阻塞')
    const result = await act(root, CONFIG, { action: 'block', id, reason: '待老板拍板方案', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    assert.match(result.warning || '', /决策卡/)
    assert.equal(result.blockMeta, null)
    assert.equal(result.suggestedDecision, null, 'unparseable reason yields no block-time suggestion')
    const state = await getState(root, CONFIG, {})
    assert.equal(state.board.tasks.find((entry) => entry.id === id).status, 'blocked', 'the advisory never blocks the action itself')
    const lettered = await prepare(root, '字母选项阻塞')
    const letteredResult = await act(
      root,
      CONFIG,
      { action: 'block', id: lettered, reason: '待老板拍板收口方式：A) 按证据关闭；B) 跑验收 smoke 后关闭', by: 'Tester', person: 'Tester' },
      'Tester',
      { cwd: root },
    )
    assert.equal(letteredResult.suggestedDecision.options.length, 2, 'block time hands the agent the parsed problem options')
    assert.match(letteredResult.suggestedDecision.question, /收口方式/)
  })
})

test('carded, markered or non-boss blocks stay warning-free', async () => {
  await withRoot(async (root) => {
    const carded = await prepare(root, '带卡阻塞')
    const cardedResult = await act(
      root,
      CONFIG,
      {
        action: 'block',
        id: carded,
        reason: '等拍板方案',
        by: 'Tester',
        person: 'Tester',
        waitingOn: 'boss',
        decision: JSON.stringify({
          question: '接口改动走哪个方案？',
          options: [
            { label: '方案甲', sendText: '同意按方案甲推进' },
            { label: '方案乙', sendText: '同意按方案乙推进' },
          ],
        }),
      },
      'Tester',
      { cwd: root },
    )
    assert.equal(cardedResult.warning, undefined)
    assert.equal(cardedResult.suggestedDecision, null, 'a written card needs no block-time suggestion')
    const marked = await prepare(root, '带标记阻塞')
    const markedResult = await act(
      root,
      CONFIG,
      { action: 'block', id: marked, reason: '待老板拍板【决策点：方案甲还是乙】【候选：甲｜乙】【推荐：甲】', by: 'Tester', person: 'Tester' },
      'Tester',
      { cwd: root },
    )
    assert.equal(markedResult.warning, undefined)
    const tech = await prepare(root, '技术等待')
    const techResult = await act(root, CONFIG, { action: 'block', id: tech, reason: '等待外部依赖发版', by: 'Tester', person: 'Tester' }, 'Tester', { cwd: root })
    assert.equal(techResult.warning, undefined, 'non-boss waits are not nagged')
  })
})