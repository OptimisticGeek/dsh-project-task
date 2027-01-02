import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
  const base = mkdtempSync(path.join(os.tmpdir(), `ptask-conc-${tag}-`))
  const root = path.join(base, 'project')
  const home = path.join(base, 'home')
  const presence = path.join(base, 'presence')
  mkdirSync(root, { recursive: true })
  mkdirSync(home, { recursive: true })
  mkdirSync(presence, { recursive: true })
  const env = { ...process.env, PTASK_DAEMON: '0', HOME: home, USERPROFILE: home, PTASK_PRESENCE_DIR: presence, PTASK_SESSION: 'session-fixture' }
  const init = spawnSync(process.execPath, [MIGRATE_BIN, 'init', '--project', root], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20_000, env })
  assert.equal(init.status, 0, `fixture init failed: ${init.stderr || init.stdout}`)
  const stamp = '2027-01-01T00:00:00.000Z'
  writeDoc(root, versionLocation('v0.1.0'), normalizeVersionEntry({ code: 'v0.1.0', name: '基线', description: '目标/范围/验收', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 }))
  writeDoc(root, milestoneLocation({ id: 'M-0001', versionId: 'v0.1.0' }), normalizeMilestoneEntry({ code: 'M-0001', versionCode: 'v0.1.0', name: '里程碑', description: '描述', status: 'active', order: 1, deliverable: '交付物', acceptanceCriteria: ['标准'], createdAt: stamp, updatedAt: stamp, revision: 1 }))
  writeDoc(root, milestoneLocation({ id: 'default', versionId: null }), normalizeMilestoneEntry({ code: 'default', versionCode: null, name: '需求池', description: '', status: 'active', order: 0, createdAt: stamp, updatedAt: stamp, revision: 1 }))
  writeDoc(root, taskLocation({ id: 'T-0001', versionId: 'v0.1.0', milestoneId: 'M-0001' }), normalizeTask({ id: 'T-0001', title: '初始任务', status: 'open', priority: 'P2', urgency: 3, milestoneCode: 'M-0001', createdAt: stamp, updatedAt: stamp }))
  return { base, root, home, presence, env }
}

async function cleanup(base) {
  for (let i = 0; i < 10; i += 1) {
    try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); return } catch { await new Promise((resolve) => setTimeout(resolve, 150)) }
  }
}

test('T-0605: concurrent CLI writers never lose updates (unique IDs, every created task present and parseable)', async () => {
  const fx = makeFileLedger('writers')
  try {
    const writers = 8
    const started = Date.now()
    const results = await Promise.all(Array.from({ length: writers }, (_, index) => new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, 'task', 'create', '--title', `并发任务-${index}`, '--milestone', 'M-0001', '--project', fx.root, '--json'], {
        cwd: fx.root,
        env: { ...fx.env, PTASK_SESSION: `session-writer-${index}` },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('exit', (code) => resolve({ code, stdout, stderr }))
    })))
    const elapsed = Date.now() - started
    for (const result of results) assert.equal(result.code, 0, `writer failed: ${result.stderr || result.stdout}`)
    const created = results.map((result) => JSON.parse(result.stdout).task)
    const ids = created.map((task) => task.id)
    assert.equal(new Set(ids).size, writers, `all writer IDs are unique: ${ids.join(',')}`)
    assert.ok(elapsed < 30_000, `bounded wait + retry finished in ${elapsed}ms`)

    // Every task document on disk parses and carries its own title; nothing was lost or overwritten.
    const files = readdirSync(path.join(fx.root, 'docs', 'ptask', 'v0.1.0', 'M-0001')).filter((name) => name.startsWith('T-') && name.endsWith('.md'))
    assert.equal(files.length, writers + 1, `expected ${writers + 1} task files, got ${files.length}: ${files.join(',')}`)
    for (let index = 0; index < writers; index += 1) {
      const id = ids[index]
      const file = path.join(fx.root, 'docs', 'ptask', 'v0.1.0', 'M-0001', `${id}.md`)
      const text = readFileSync(file, 'utf8')
      assert.match(text, new RegExp(`title: 并发任务-${index}`))
    }
    // The board lists all tasks with distinct IDs.
    const list = spawnSync(process.execPath, [BIN, 'task', 'list', '--all', '--project', fx.root, '--json'], { cwd: fx.root, encoding: 'utf8', windowsHide: true, timeout: 20_000, env: fx.env })
    assert.equal(list.status, 0, list.stderr)
    const tasks = JSON.parse(list.stdout).tasks
    assert.equal(tasks.length, writers + 1)
    assert.equal(new Set(tasks.map((task) => task.id)).size, writers + 1)
  } finally {
    await cleanup(fx.base)
  }
})

test('T-0605: a writer that crashed while holding the ledger lock leaves a reclaimable stale lock; the next writer recovers', async () => {
  const fx = makeFileLedger('crash')
  try {
    // Simulate a writer killed with SIGKILL while holding the write lock.
    const lockPath = path.join(fx.root, 'docs', 'ptask', '.ptask-write.lock')
    const script = path.join(fx.base, 'hold.mjs')
    writeFileSync(script, `
      import { acquireLock } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'lock.js')).href)}
      const rel = await acquireLock(${JSON.stringify(lockPath)}, { timeoutMs: 500, holder: 'doomed-writer' })
      process.stdout.write('locked\\n')
      setTimeout(() => {}, 60000)
    `, 'utf8')
    const doomed = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'ignore'] })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('holder did not lock in time')), 8_000)
      doomed.stdout.on('data', (chunk) => { if (String(chunk).includes('locked')) { clearTimeout(timer); resolve() } })
    })
    doomed.kill('SIGKILL')
    await new Promise((resolve) => doomed.once('exit', resolve))
    assert.ok(readFileSync(lockPath, 'utf8').includes('doomed-writer'), 'stale lock file remains after crash')

    const recovered = spawnSync(process.execPath, [BIN, 'task', 'create', '--title', '崩溃恢复后的任务', '--milestone', 'M-0001', '--project', fx.root, '--json'], {
      cwd: fx.root, encoding: 'utf8', windowsHide: true, timeout: 20_000, env: fx.env,
    })
    assert.equal(recovered.status, 0, recovered.stderr || recovered.stdout)
    const created = JSON.parse(recovered.stdout).task
    assert.equal(created.title, '崩溃恢复后的任务')
  } finally {
    await cleanup(fx.base)
  }
})
