import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireLock } from '../lib/lock.js'
import { touchHeartbeat } from '../lib/presence.js'
import { normalizeTask } from '../lib/model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../lib/org.js'
import { encodeDocument } from '../lib/docs/codec.js'
import { milestoneLocation, taskLocation, versionLocation } from '../lib/docs/layout.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)

function writeDoc(root, location, entity) {
  const abs = path.join(root, ...location.path.split('/'))
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, encodeDocument(location.kind, entity), 'utf8')
}

function makeFileLedger(tag) {
  const base = mkdtempSync(path.join(os.tmpdir(), `ptask-read-${tag}-`))
  const root = path.join(base, 'project')
  const home = path.join(base, 'home')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  const env = { ...process.env, PTASK_DAEMON: '0', HOME: home, USERPROFILE: home, PTASK_SESSION: 'session-fixture' }
  const init = spawnSync(process.execPath, [MIGRATE_BIN, 'init', '--project', root], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20_000, env })
  assert.equal(init.status, 0, `fixture init failed: ${init.stderr || init.stdout}`)
  const stamp = '2027-01-01T00:00:00.000Z'
  const version = normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 })
  const milestone = normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑', description: '描述', status: 'active', order: 1, deliverable: '交付物', acceptanceCriteria: ['标准'], createdAt: stamp, updatedAt: stamp, revision: 1 })
  const defaultMilestone = normalizeMilestoneEntry({ code: 'default', versionCode: null, name: '需求池', description: '', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 })
  const task = normalizeTask({ id: 'T-0001', title: '任务一', status: 'open', priority: 'P2', urgency: 3, milestoneCode: 'M-0001', createdAt: stamp, updatedAt: stamp })
  writeDoc(root, versionLocation('v0.1.0'), version)
  writeDoc(root, milestoneLocation({ id: 'M-0001', versionId: 'v0.1.0' }), milestone)
  writeDoc(root, milestoneLocation({ id: 'default', versionId: null }), defaultMilestone)
  writeDoc(root, taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }), task)
  return { base, root, home, presence: path.join(base, 'presence') }
}

test('T-0603: read commands succeed with zero CONFLICT while a live writer holds both ledger and index locks', async () => {
  const fx = makeFileLedger('decouple')
  const { root, home, presence } = fx
  mkdirSync(presence, { recursive: true })
  const env = { ...process.env, PTASK_PRESENCE_DIR: presence }
  const session = 'session-live-writer'
  let writeLock = null
  let indexLock = null
  try {
    touchHeartbeat(session, { command: 'write' }, env)
    writeLock = await acquireLock(path.join(root, 'docs', 'ptask', '.ptask-write.lock'), { session, heartbeatMs: 5_000, timeoutMs: 300, label: '台账写锁被其他进程占用，请稍后重试', env })
    indexLock = await acquireLock(path.join(root, 'docs', 'ptask', '_index', 'hot.sqlite.lock'), { session, heartbeatMs: 5_000, timeoutMs: 300, label: '索引同步锁被其他进程占用，请稍后重试', env })

    const readCmds = [
      ['status', '--json'],
      ['task', 'list', '--all', '--json'],
      ['task', 'show', 'T-0001', '--json'],
      ['version', 'list', '--json'],
    ]
    for (const args of readCmds) {
      const started = Date.now()
      const res = spawnSync(process.execPath, [BIN, ...args, '--project', root], {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15_000,
        env: { ...env, PTASK_DAEMON: '0', HOME: home, USERPROFILE: home, PTASK_PRESENCE_DIR: presence },
      })
      const elapsed = Date.now() - started
      assert.equal(res.status, 0, `${args.join(' ')} failed: ${res.stderr || res.stdout}`)
      assert.doesNotMatch(res.stderr || '', /CONFLICT/, `${args.join(' ')} must never conflict with the write lock`)
      const payload = JSON.parse(res.stdout)
      assert.equal(payload.ok, true)
      assert.ok(elapsed < 8_000, `${args.join(' ')} should not wait on locks (${elapsed}ms)`)
    }
  } finally {
    if (indexLock) await indexLock()
    if (writeLock) await writeLock()
    for (let i = 0; i < 10; i += 1) {
      try { rmSync(fx.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); break } catch { await new Promise((resolve) => setTimeout(resolve, 120)) }
    }
  }
})
