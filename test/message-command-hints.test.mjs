/**
 * T-0539 regression: user-facing command references must use the live CLI surface.
 *
 * The 0.5.0 task-mode retirement folded top-level task verbs (show/start/done/...)
 * into `ptask task <action>` and removed the admin/detail/index command families.
 * Message templates scattered across lib/ once kept pointing at the removed surface,
 * sending agents down dead ends (INVALID errors on the suggested command). This test
 * scans user-facing source surfaces for `ptask <verb>` references whose verb is in
 * the removed set, and fails on any hit.
 *
 * Excluded (dead islands awaiting removal/restore in T-0547): the legacy schema/help
 * registry island and unreferenced legacy command modules — their texts are only
 * reachable through the test-support legacy CLI.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const NL = String.fromCharCode(10)

/** Top-level verbs removed in 0.5.0 (verified against the live dispatcher + catalog).
 *  'heartbeat' never existed top-level (valid form: `ptask task heartbeat`). */
const REMOVED_TOP_LEVEL_VERBS = new Set([
  'session', 'sessions', 'takeover', 'whoami', 'ready', 'index', 'schema', 'show', 'get',
  'start', 'done', 'block', 'update', 'create', 'list', 'admin', 'detail', 'progress',
  'ping', 'closeout', 'timeline', 'export', 'archive', 'skill', 'git', 'worktree',
  'policy', 'people', 'templates', 'res', 'pre', 'cause', 'dep', 'suggest',
  'sync-parents', 'create-batch', 'heartbeat',
])

/**
 * Legacy command modules that stay in lib/ for now (the test-support harness
 * routes them): index/cause/pre/res. admin/schema/help moved to
 * test-support/legacy-cli in T-0547 and are outside the scan root.
 */
const DEAD_ISLAND_EXCLUDES = new Set([
  'lib/cli/index.mjs',
  'lib/cli/cause.mjs',
  'lib/cli/pre.mjs',
  'lib/cli/res.mjs',
])

const SCAN_DIRS = ['lib', 'bin', 'templates']
const SCAN_ROOT_FILES = ['client.js', 'index.js']

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, acc)
    else acc.push(full)
  }
  return acc
}

function collectFiles() {
  const files = []
  for (const dir of SCAN_DIRS) {
    const full = path.join(ROOT, dir)
    try {
      if (!statSync(full).isDirectory()) continue
    } catch { continue }
    for (const file of walk(full)) if (/(js|mjs)$/.test(file)) files.push(file)
  }
  for (const name of SCAN_ROOT_FILES) {
    const full = path.join(ROOT, name)
    try { if (statSync(full).isFile()) files.push(full) } catch { /* absent is fine */ }
  }
  return files
}

function removedRefsIn(line) {
  const refs = []
  const re = /ptask +([a-z][a-z-]+)/g
  let match
  while ((match = re.exec(line)) !== null) {
    if (REMOVED_TOP_LEVEL_VERBS.has(match[1].toLowerCase())) refs.push(match[1])
  }
  return refs
}

test('user-facing sources contain no removed top-level ptask command references', () => {
  const violations = []
  for (const file of collectFiles()) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (DEAD_ISLAND_EXCLUDES.has(rel)) continue
    const lines = readFileSync(file, 'utf8').split(NL)
    lines.forEach((line, index) => {
      for (const verb of removedRefsIn(line)) {
        violations.push(rel + ':' + (index + 1) + ' [ptask ' + verb + '] ' + line.trim().slice(0, 120))
      }
    })
  }
  assert.deepEqual(
    violations,
    [],
    'Found references to removed CLI commands in user-facing messages.' + NL + violations.join(NL) +
      NL + 'Use the live surface: ptask task <action>, ptask status, ptask milestone, ptask version, ptask backup, ptask doctor, ptask inbox, ptask skills, ptask init, ptask migrate, ptask daemon.',
  )
})

test('sanity: the live command surface is not flagged', () => {
  const samples = [
    'run ptask task start T-1 (full context: ptask task show T-1 --full)',
    'claim first: ptask task update T-1 --milestone M-0001, then complete',
    'after confirming the peer ended: ptask task start T-1 --takeover; session activity via ptask status --sessions',
    'archive per task: ptask task update T-1 --archived (ask the user first)',
    'accept milestone: ptask milestone update M-1 --status done --evidence "..." --sign-off "..."',
    'backup: ptask backup export / import; health: ptask doctor; skills: ptask skills install',
  ]
  for (const sample of samples) {
    for (const verb of removedRefsIn(sample)) {
      assert.fail('live surface sample wrongly flagged (' + verb + '): ' + sample)
    }
  }
})
