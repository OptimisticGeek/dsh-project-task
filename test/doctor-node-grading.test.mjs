/**
 * T-0545: graded doctor node check — warn (not fail) on experimental-capable runtimes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { nodeCheck } from '../lib/cli/doctor.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

test('nodeCheck grades runtimes against the experimental-availability window', () => {
  assert.equal(nodeCheck('24.0.0').status, 'ok')
  assert.equal(nodeCheck('25.1.0').status, 'ok')
  assert.equal(nodeCheck('23.0.0').status, 'warn')
  assert.equal(nodeCheck('22.19.0').status, 'warn')
  assert.equal(nodeCheck('22.5.0').status, 'warn')
  assert.equal(nodeCheck('22.4.0').status, 'fail')
  assert.equal(nodeCheck('20.11.0').status, 'fail')
  assert.equal(nodeCheck('').status, 'fail')
  assert.equal(nodeCheck('abc').status, 'fail')
  assert.match(nodeCheck('22.19.0').detail, /实验特性可用/)
  assert.match(nodeCheck('22.19.0').detail, /engines/)
  assert.match(nodeCheck('24.0.0').detail, /稳定支持/)
  assert.match(nodeCheck('20.0.0').detail, /22\.5\+/)
})

test('doctor output carries the graded node check for the running runtime', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ptask-t0545-"))
  try {
    const init = spawnSync(process.execPath, [MIGRATE_BIN, "--root", root, "init"], { encoding: "utf8", windowsHide: true, env: testEnv({ PTASK_RECLAIM: "0" }) })
    assert.equal(init.status, 0, init.stderr)
    const doctor = spawnSync(process.execPath, [BIN, "--root", root, "doctor", "--json"], { encoding: "utf8", windowsHide: true, env: testEnv({ PTASK_RECLAIM: "0" }) })
    assert.equal(doctor.status, 0, doctor.stderr)
    const data = JSON.parse(doctor.stdout)
    const node = data.checks.find((check) => check.name === "node")
    assert.ok(node, "node check present")
    const expected = nodeCheck(process.versions.node)
    assert.equal(node.status, expected.status)
    assert.ok(data.checks.find((check) => check.name === "database"), "database check still present")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
