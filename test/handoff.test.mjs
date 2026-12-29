/**
 * T-0325: one-shot hand-off.
 *
 * Handing over used to mean release→start→note stitched by hand (real
 * boards: 80 releases, 27 tasks released more than once) and the note often
 * went missing. `ptask handoff` now releases AND persists a structured
 * handoff (done/next/waiting-on) that the next holder's start brief shows
 * verbatim, with the same holder/session guards as release.
 *
 * The optional atomic `switch <from> <to>` from the task brief was evaluated
 * and deliberately NOT implemented (see the task's decision note): it would
 * cross person-ownership boundaries and session guards for a combination
 * release+start already covers with correct semantics.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-handoff-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function run(root, args, extraEnv = {}) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: 'handoff-test-session', ...extraEnv },
  })
}

function json(root, args, extraEnv = {}) {
  const result = run(root, [...args, '--json'], extraEnv)
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

test('handoff releases, persists the structured handoff, next start brief shows it verbatim', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '交接任务']).data.task.id
    assert.equal(json(root, ['start', id]).status, 0)

    const handed = json(root, ['handoff', id, '--note', '完成解析层与单测', '--next', '跑全量回归并补文档', '--waiting-on', '客户确认口径'])
    assert.equal(handed.status, 0, handed.stderr)
    assert.equal(handed.data.handoff.note, '完成解析层与单测')
    assert.equal(handed.data.handoff.next, '跑全量回归并补文档')
    assert.equal(handed.data.handoff.waitingOn, '客户确认口径')
    assert.ok(handed.data.handoff.at, 'handoff stamped')
    assert.match(handed.data.message, /已交接/)

    // Released: open, no holder.
    const shown = json(root, ['show', id])
    assert.equal(shown.data.task.status, 'open')
    assert.equal(shown.data.task.holder, null)

    // The next holder's start brief carries the handoff verbatim and the
    // nextStep honors it.
    const next = json(root, ['start', id])
    assert.equal(next.status, 0, next.stderr)
    assert.equal(next.data.brief.handoff.note, '完成解析层与单测')
    assert.equal(next.data.brief.handoff.next, '跑全量回归并补文档')
    assert.equal(next.data.brief.handoff.waitingOn, '客户确认口径')
    assert.match(next.data.brief.nextStep, /跑全量回归并补文档/)

    // Text brief renders the handoff section.
    const text = run(root, ['start', id])
    assert.equal(text.status, 0)
    assert.match(text.stdout, /交接（上一位）：/)
    assert.match(text.stdout, /已做：完成解析层与单测/)
    assert.match(text.stdout, /下一步：跑全量回归并补文档/)
    assert.match(text.stdout, /等待：客户确认口径/)
  })
})

test('handoff guards match release: note required, non-holder CONFLICT, cross-session SESSION_HELD, --force works', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '守卫任务']).data.task.id

    // Note required.
    const noNote = run(root, ['handoff', id])
    assert.equal(noNote.status, 5)
    assert.match(noNote.stderr, /handoff 需要 --note/)

    // Holder session A (explicit shared person) starts; session B (same
    // person) cannot hand off silently. SESSION_HELD needs samePerson across
    // sessions, so pin the person with --by (person otherwise falls back to
    // the session id, which would make the sessions different people).
    assert.equal(json(root, ['start', id, '--by', 'shared:worker'], { PTASK_SESSION: 'handoff-a' }).status, 0)
    const held = json(root, ['handoff', id, '--note', 'x', '--by', 'shared:worker'], { PTASK_SESSION: 'handoff-b' })
    assert.equal(held.status, 11)
    assert.equal(JSON.parse(held.stderr).code, 'SESSION_HELD')
    assert.equal(JSON.parse(held.stderr).data.heldBySession, 'handoff-a')

    // Non-holder person → CONFLICT.
    const other = run(root, ['handoff', id, '--note', 'x', '--by', 'other:person'])
    assert.equal(other.status, 4)
    assert.match(other.stderr, /CONFLICT/)

    // Deliberate --force hands off anyway.
    const forced = json(root, ['handoff', id, '--note', '强制交接', '--by', 'shared:worker', '--force'], { PTASK_SESSION: 'handoff-b' })
    assert.equal(forced.status, 0, forced.stderr)
    assert.equal(json(root, ['show', id]).data.task.status, 'open')
    assert.equal(json(root, ['show', id, '--full']).data.task.context.handoff.note, '强制交接')
  })
})

test('handoff on an unheld task only records; reopen clears a stale handoff', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    // release first (holder fix) → open + no holder; handoff then records only.
    const id = json(root, ['create', '--title', '未占用交接']).data.task.id
    assert.equal(json(root, ['release', id]).status, 0)
    const recorded = json(root, ['handoff', id, '--note', '已排查，答案在 X'])
    assert.equal(recorded.status, 0, recorded.stderr)
    assert.match(recorded.data.message, /本就未占用/)
    assert.equal(recorded.data.handoff.note, '已排查，答案在 X')
    assert.equal(json(root, ['show', id]).data.task.status, 'open')

    // A stale handoff does not survive reopen.
    const id2 = json(root, ['create', '--title', '重开清除交接']).data.task.id
    assert.equal(json(root, ['start', id2]).status, 0)
    assert.equal(json(root, ['handoff', id2, '--note', '旧交接']).status, 0)
    // handoff released the task; re-claim before completing.
    assert.equal(json(root, ['start', id2]).status, 0)
    assert.equal(json(root, ['done', id2, '--evidence', '验证', '--version', 'v1']).status, 0)
    assert.equal(json(root, ['reopen', id2]).status, 0)
    assert.equal(json(root, ['show', id2, '--full']).data.task.context.handoff, null, 'reopen clears the stale handoff')
  })
})