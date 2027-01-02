/**
 * Help/catalog consistency: the public CLI surface is defined by the catalog.
 * Every catalog entry must be routable and listed in --help; commands outside
 * the catalog do not exist.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { COMMANDS, findCommand, actionsOf } from '../lib/cli/catalog.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const DASH = String.fromCharCode(0x2014)

function run(args) {
  return spawnSync(process.execPath, [pickBin(args), ...args], {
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
