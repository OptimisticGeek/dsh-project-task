/**
 * T-0543: per-action parameter tables in CLI help.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

function help(args) {
  const result = spawnSync(process.execPath, [pickBin(args), ...args], {
    encoding: "utf8",
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: "help-params-test", PTASK_RECLAIM: "0" }),
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

function includesNeedle(out, needle) {
  return out.indexOf(needle) >= 0
}

test('task list help documents the filter params', () => {
  const out = help(["task", "list", "--help"])
  for (const needle of ["--query", "--limit", "--all", "--blocked", "--archived", "--ready", "--milestone", "--status"]) {
    assert.ok(includesNeedle(out, needle), `list help missing ${needle}`)
  }
  assert.ok(includesNeedle(out, "找任务首选"))
})

test('task create help documents the creation params', () => {
  const out = help(["task", "create", "--help"])
  for (const needle of ["--title", "--notes", "--goal", "--priority", "--parent", "--milestone", "--blocked-by", "--holder"]) {
    assert.ok(includesNeedle(out, needle), `create help missing ${needle}`)
  }
})

test('task block help documents the waiting-on enum and scheduled subtype', () => {
  const out = help(["task", "block", "--help"])
  assert.ok(includesNeedle(out, "--waiting-on"))
  assert.ok(includesNeedle(out, "boss=用户/老板拍板"))
  assert.ok(includesNeedle(out, "client=外部客户"))
  assert.ok(includesNeedle(out, "tech=技术/依赖"))
  assert.ok(includesNeedle(out, "--scheduled-for"))
  assert.ok(includesNeedle(out, "--decision"))
  assert.ok(includesNeedle(out, "--review-on"))
})

test('action help stays additive: command-level help and other actions still render', () => {
  const commandLevel = help(["task", "--help"])
  assert.ok(includesNeedle(commandLevel, "动作："))
  assert.ok(includesNeedle(commandLevel, "list"))
  const noteHelp = help(["task", "note", "--help"])
  assert.ok(includesNeedle(noteHelp, "--kind"))
  const top = help(["--help"])
  assert.ok(includesNeedle(top, "ptask"))
})
