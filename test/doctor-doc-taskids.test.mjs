/**
 * T-0549: doc task-ID reference spot-check + doc-writing rule.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { scanDocTaskIds } from '../lib/cli/doctor.mjs'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const ROOT = fileURLToPath(new URL('..', import.meta.url))

function run(root, args) {
  return spawnSync(process.execPath, [args[0] === 'init' ? MIGRATE_BIN : BIN, "--root", root, ...args], {
    cwd: root, encoding: "utf8", windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: "t0549-session", PTASK_RECLAIM: "0" },
  })
}

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), "ptask-t0549-"))
  const init = run(root, ["init"])
  assert.equal(init.status, 0, init.stderr)
  return root
}

test('scanDocTaskIds unit: finds unknown references, skips hidden dirs', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ptask-scan-"))
  try {
    const docs = path.join(root, "docs")
    mkdirSync(path.join(docs, "sub"), { recursive: true })
    mkdirSync(path.join(docs, ".git"), { recursive: true })
    writeFileSync(path.join(docs, "a.md"), "参考 T-0001 与 T-9999，另有 T-9999 重复。")
    writeFileSync(path.join(docs, "sub", "b.md"), "仅 T-0002。")
    writeFileSync(path.join(docs, ".git", "c.md"), "T-8888 应被跳过。")
    const scan = scanDocTaskIds(root, ["T-0001"])
    assert.equal(scan.files, 2)
    assert.equal(scan.refs, 4)
    assert.deepEqual(scan.unknown, ["T-0002", "T-9999"])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('doctor flags unknown doc task IDs and clears when fixed', () => {
  const root = makeProject()
  try {
    run(root, ["task", "create", "--title", "T0549 任务", "--priority", "P2"])
    const docs = path.join(root, "docs")
    mkdirSync(docs, { recursive: true })
    writeFileSync(path.join(docs, "design.md"), "参考 T-0001 与 T-9999。")
    const before = JSON.parse(run(root, ["doctor", "--json"]).stdout)
    const check = before.checks.find((c) => c.name === "docTaskIds")
    assert.ok(check, "docTaskIds check present")
    assert.equal(check.status, "warn")
    assert.ok(check.detail.indexOf("T-9999") >= 0, check.detail)
    assert.ok(check.detail.indexOf("T-0001") < 0, "known IDs are not listed")
    writeFileSync(path.join(docs, "design.md"), "参考 T-0001。")
    const after = JSON.parse(run(root, ["doctor", "--json"]).stdout)
    assert.equal(after.checks.find((c) => c.name === "docTaskIds").status, "ok")
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('doc-writing reference carries the ID-verification rule', () => {
  const doc = readFileSync(path.join(ROOT, "skills", "ptask-workflow", "references", "doc-writing.md"), "utf8")
  assert.ok(doc.indexOf("任务 ID 引用先验证语义") >= 0)
  assert.ok(doc.indexOf("task show <id>") >= 0)
  assert.ok(doc.indexOf("存在但指向错误任务的 ID 比缺失更危险") >= 0)
})
