/**
 * R14 (continuous loop): the coverage sweep (after R11/R12 closed the
 * export/import feature gaps, and R13/R14 confirmed the internal context
 * modules were already covered) found one last untested user-facing advisory:
 * note-guard's note-length warning. noteWarnings is a pure advisory — it only
 * warns, never blocks a create. These pin its boundary behavior and its CLI
 * wiring (text + JSON) so the guidance cannot silently regress.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { noteWarnings, NOTE_SOFT_LIMIT } from '../lib/cli/note-guard.mjs'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

test('noteWarnings stays empty at/under the soft limit and warns above it (pure, never throws)', () => {
  assert.deepEqual(noteWarnings(''), [])
  assert.deepEqual(noteWarnings('   '), [])
  assert.deepEqual(noteWarnings('短描述'), [])
  assert.deepEqual(noteWarnings('x'.repeat(NOTE_SOFT_LIMIT)), [], 'exactly at the limit is fine')
  const over = noteWarnings('x'.repeat(NOTE_SOFT_LIMIT + 1))
  assert.equal(over.length, 1, 'one character over the limit warns')
  assert.match(over[0], new RegExp(`${NOTE_SOFT_LIMIT + 1} 字`), 'warning reports the actual length')
  assert.match(over[0], /超过建议上限/)
  // Non-string input is tolerated — an advisory must never throw or block.
  assert.deepEqual(noteWarnings(null), [])
  assert.deepEqual(noteWarnings(undefined), [])
  assert.deepEqual(noteWarnings(42), [])
})

test('R14: create surfaces the note-length warning in both text and JSON output', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-noteguard-'))
  try {
    const run = (args) => spawnSync(process.execPath, [BIN, '--root', root, ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true, env: { ...testEnv(), PTASK_SESSION: 'note-guard-test' },
    })
    assert.equal(run(['init']).status, 0)

    // Short note: no warning anywhere.
    const short = JSON.parse(run(['create', '--title', '短描述任务', '--notes', '简洁验收', '--json']).stdout)
    assert.deepEqual(short.noteWarnings, [], 'a short note produces no warning')

    // Long note: one warning in JSON (noteWarnings) and in text (⚠ line).
    const longNote = 'x'.repeat(NOTE_SOFT_LIMIT + 50)
    const longJson = run(['create', '--title', '长描述任务', '--notes', longNote, '--json'])
    const longData = JSON.parse(longJson.stdout)
    assert.equal(longData.noteWarnings.length, 1, 'a long note warns in JSON')
    assert.match(longData.noteWarnings[0], /超过建议上限/)

    const longText = run(['create', '--title', '长描述任务二', '--notes', longNote])
    assert.equal(longText.status, 0, longText.stderr)
    assert.match(longText.stdout, /超过建议上限/, 'a long note warns in text output')
    // The warning is advisory: the task is still created.
    assert.match(longText.stdout, /已新建|已创建|T-\d+/, 'the task is still created despite the warning')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})