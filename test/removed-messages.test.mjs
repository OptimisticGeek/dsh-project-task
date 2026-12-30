/**
 * T-0548: removed-command messages never nest a removal note inside 请改用：.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { LEGACY_COMMANDS, LEGACY_ACTIONS, removedMessage } from '../lib/cli/catalog.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))

function run(args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8", windowsHide: true,
    env: testEnv({ PTASK_SESSION: "t0548-session", PTASK_RECLAIM: "0" }),
  })
}

test('every removed entry is a structured replacement-or-note object', () => {
  const entries = [...Object.values(LEGACY_COMMANDS), ...Object.values(LEGACY_ACTIONS).flatMap((group) => Object.values(group))]
  assert.ok(entries.length > 40, `entry count ${entries.length}`)
  for (const entry of entries) {
    assert.equal(typeof entry, "object", "entries are objects")
    const hasReplacement = Boolean(entry.replacement)
    const hasNote = Boolean(entry.note)
    assert.ok(hasReplacement !== hasNote, `exactly one of replacement/note: ${JSON.stringify(entry)}`)
    if (hasNote) assert.ok(!entry.note.startsWith("已移除"), `note must not carry its own 已移除 prefix: ${entry.note}`)
  }
})

test('removedMessage renders replacement and note shapes without nesting', () => {
  assert.equal(removedMessage('show', { replacement: 'ptask task show <id>' }), '已移除：show；请改用：ptask task show <id>')
  assert.equal(removedMessage('admin', { note: '备份用 ptask backup export/import' }), '已移除：admin；备份用 ptask backup export/import')
  assert.equal(removedMessage('x', null), null)
  assert.equal(removedMessage('x', {}), '已移除：x；无直接替代')
})

test('CLI: note-shaped removals never say 请改用：已移除', () => {
  const cases = [
    [["admin", "archive"], /备份用 ptask backup export/],
    [["policy", "show"], /负责人策略/],
    [["archive", "T-1"], /ptask task update <id> --archived/],
    [["skill", "status"], /ptask skills install/],
  ]
  for (const [args, expect] of cases) {
    const result = run(args)
    assert.equal(result.status, 5, `${args.join(" ")}: ${result.stdout}${result.stderr}`)
    assert.match(result.stderr, /已移除/)
    assert.match(result.stderr, expect)
    assert.doesNotMatch(result.stderr, /请改用：已移除/, `nested hint leaked for ${args.join(" ")}`)
  }
})

test('CLI: replacement-shaped removals keep the 请改用 form', () => {
  const result = run(["show", "T-0001"])
  assert.equal(result.status, 5)
  assert.match(result.stderr, /已移除：show；请改用：ptask task show <id>/)
})
