import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import { formatAgentSummary } from '../lib/format.js'
import { renderSummary } from '../lib/view.js'
import { resolveActor } from '../lib/actor.js'

test('empty task summary no longer claims data lives in global SQLite', () => {
  const board = { tasks: [] }
  const agent = formatAgentSummary(board)
  const view = renderSummary({ board, counts: { doing: 0, open: 0, blocked: 0, done: 0, cancelled: 0, ready: 0, total: 0 } })
  for (const text of [agent, view]) {
    assert.doesNotMatch(text, /全局 SQLite/)
    assert.match(text, /暂无任务/)
    assert.match(text, /ptask task create/)
  }
})

test('DSH_SESSION_ID remains the session actor but never becomes the human person fallback', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ptask-actor-fallback-'))
  try {
    const info = resolveActor({
      env: { DSH_SESSION_ID: 'session-deadbeef-0000-4000-8000-000000000000' },
      cwd: dir,
      root: dir,
      home: dir,
    })
    assert.equal(info.actorSource ?? info.source, 'session')
    assert.equal(info.actor, 'session-deadbeef-0000-4000-8000-000000000000')
    assert.match(info.person, /^cli-/)
    assert.equal(info.personSource, 'fallback')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
