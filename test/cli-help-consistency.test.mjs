/**
 * T-0547: help/catalog whitelist consistency.
 *
 * The public CLI surface is defined by the catalog. These tests keep three
 * things honest: every catalog entry is routable, retired commands never
 * sneak back into the routable set, and every migration hint the catalog
 * prints references a command/action that actually exists (the failure mode
 * behind the old nested/nested-hint removals).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { COMMANDS, LEGACY_COMMANDS, LEGACY_ACTIONS, findCommand, actionsOf } from '../lib/cli/catalog.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const DASH = String.fromCharCode(0x2014)

function run(args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8", windowsHide: true,
    env: testEnv({ PTASK_SESSION: "t0547-session", PTASK_RECLAIM: "0" }),
  })
}

test('every catalog command and action is routable', () => {
  for (const command of COMMANDS) {
    assert.ok(findCommand(command.name), `${command.name} is findable`)
    const routable = actionsOf(command.name)
    for (const action of command.actions) {
      assert.ok(routable.includes(action.name), `${command.name} ${action.name} is routable`)
    }
  }
})

test('removed commands stay disjoint from the routable surface', () => {
  for (const name of Object.keys(LEGACY_COMMANDS)) {
    assert.equal(findCommand(name), null, `${name} must not be routable`)
  }
})

test('every replacement reference points at a live command/action', () => {
  const entries = [...Object.values(LEGACY_COMMANDS), ...Object.values(LEGACY_ACTIONS).flatMap((group) => Object.values(group))]
  const names = new Set(COMMANDS.map((command) => command.name))
  let checked = 0
  for (const entry of entries) {
    if (!entry || !entry.replacement) continue
    for (const match of entry.replacement.matchAll(/ptask\s+([a-z][a-z-]*)(?:\s+([a-z][a-z-]*))?/g)) {
      const command = match[1]
      assert.ok(names.has(command), `replacement references unknown command: ${entry.replacement}`)
      const next = match[2]
      if (next && !next.startsWith("--")) {
        const actions = actionsOf(command)
        if (actions.length) assert.ok(actions.includes(next), `replacement references unknown action ${command} ${next}: ${entry.replacement}`)
      }
      checked += 1
    }
  }
  assert.ok(checked >= 30, `expected meaningful reference coverage, got ${checked}`)
})

test('--help --all lists every catalog command and action', () => {
  const result = run(["--help", "--all"])
  assert.equal(result.status, 0, result.stderr)
  for (const command of COMMANDS) {
    if (command.actions.length) {
      for (const action of command.actions) {
        assert.ok(result.stdout.includes(`${command.name} ${action.name} ${DASH}`), `help missing ${command.name} ${action.name}`)
      }
    } else {
      assert.ok(result.stdout.includes(`${command.name} ${DASH}`), `help missing ${command.name}`)
    }
  }
})
