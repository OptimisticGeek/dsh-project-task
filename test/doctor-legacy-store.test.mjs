/**
 * T-0546: legacy file-store detection, --repair archival, and the
 * task-not-found migration hint.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { findLegacyStoreFiles, archiveLegacyStoreFiles } from '../lib/fs-store.js'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

function run(root, args) {
  return spawnSync(process.execPath, [args[0] === 'init' ? MIGRATE_BIN : BIN, "--root", root, ...args], {
    cwd: root, encoding: "utf8", windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: "t0546-session", PTASK_RECLAIM: "0" },
  })
}

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), "ptask-t0546-"))
  const init = run(root, ["init"])
  assert.equal(init.status, 0, init.stderr)
  return root
}

function seedLegacyFiles(root) {
  const dataDir = path.join(root, "docs", "ptask")
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(path.join(dataDir, "tasks.json"), "{}")
  writeFileSync(path.join(dataDir, "tasks.json.bak-20260101"), "{}")
  writeFileSync(path.join(dataDir, "history.jsonl"), "")
  return dataDir
}

test('findLegacyStoreFiles sees store remnants but not current config files', () => {
  const root = makeProject()
  try {
    const dataDir = seedLegacyFiles(root)
    writeFileSync(path.join(dataDir, "config.json"), "{}")
    writeFileSync(path.join(dataDir, ".local-project.json"), "{}")
    const found = findLegacyStoreFiles(root).map((file) => path.basename(file)).sort()
    assert.deepEqual(found, ["history.jsonl", "tasks.json", "tasks.json.bak-20260101"])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('archiveLegacyStoreFiles moves remnants into .legacy-archive and is idempotent', () => {
  const root = makeProject()
  try {
    const dataDir = seedLegacyFiles(root)
    const first = archiveLegacyStoreFiles(root)
    assert.equal(first.moved.length, 3)
    assert.ok(existsSync(path.join(dataDir, ".legacy-archive", "tasks.json")))
    assert.ok(!existsSync(path.join(dataDir, "tasks.json")))
    const second = archiveLegacyStoreFiles(root)
    assert.equal(second.moved.length, 0, "archive dir contents are not re-detected")
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('doctor reports legacy store files, --repair archives them, hint follows', () => {
  const root = makeProject()
  try {
    seedLegacyFiles(root)
    const before = JSON.parse(run(root, ["doctor", "--json"]).stdout)
    const legacyCheck = before.checks.find((check) => check.name === "legacyStore")
    assert.ok(legacyCheck, "legacyStore check present")
    assert.equal(legacyCheck.status, "warn")
    assert.ok(legacyCheck.detail.indexOf("旧版任务文件") >= 0, legacyCheck.detail)
    const missing = run(root, ["task", "show", "T-9999"])
    assert.notEqual(missing.status, 0)
    assert.ok((missing.stdout + missing.stderr).indexOf("全局 SQLite") >= 0, missing.stdout + missing.stderr)
    const repaired = run(root, ["doctor", "--repair"])
    assert.equal(repaired.status, 0, repaired.stderr)
    assert.ok(repaired.stdout.indexOf("已归档 3 个旧版任务文件") >= 0, repaired.stdout)
    const after = JSON.parse(run(root, ["doctor", "--json"]).stdout)
    assert.equal(after.checks.find((check) => check.name === "legacyStore").status, "ok")
    const missingAfter = run(root, ["task", "show", "T-9999"])
    assert.ok((missingAfter.stdout + missingAfter.stderr).indexOf("全局 SQLite") < 0, "hint gone after archival")
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('clean projects get no legacy warning and no hint', () => {
  const root = makeProject()
  try {
    const doctor = JSON.parse(run(root, ["doctor", "--json"]).stdout)
    assert.equal(doctor.checks.find((check) => check.name === "legacyStore").status, "ok")
    const missing = run(root, ["task", "show", "T-9999"])
    assert.ok((missing.stdout + missing.stderr).indexOf("全局 SQLite") < 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
