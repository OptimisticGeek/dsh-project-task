#!/usr/bin/env node
/**
 * Test runner with a separate real-browser layer.
 *
 *   node tools/run-full-tests.mjs            # FULL = all non-browser test files (browser tests excluded)
 *   node tools/run-full-tests.mjs --browser  # only real-browser groups (serial; explicit, only when necessary)
 *   node tools/run-full-tests.mjs --all      # non-browser full + browser groups (explicit, rare)
 *   node tools/run-full-tests.mjs --dry-run  # print the plan, run nothing
 *
 * Policy: real-browser tests are NOT part of the full test run; they run only
 * when real rendering/interaction is genuinely required. `--fast` is kept as
 * a backwards-compatible alias of the full non-browser run.
 *
 * PTASK_TEST_JOBS overrides the non-browser worker count (default: 4).
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TEST_DIR = path.join(ROOT, 'test')
const flags = new Set(process.argv.slice(2))
const mode = flags.has('--browser') ? 'browser' : flags.has('--all') ? 'all' : 'full'
const dryRun = flags.has('--dry-run')

function collectTests(dir, prefix = 'test') {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) out.push(...collectTests(path.join(dir, entry.name), `${prefix}/${entry.name}`))
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) out.push(`${prefix}/${entry.name}`)
  }
  return out
}

const files = collectTests(TEST_DIR)
// Browser layer = files named browser-* OR files that import the real-browser
// driver. Content detection keeps stray browser tests out of the full run.
const browser = files.filter((file) => {
  if (path.basename(file).startsWith('browser-')) return true
  try { return /test-support\/browser\.mjs|launchBrowser|findBrowser/.test(readFileSync(path.join(ROOT, file), 'utf8')) } catch { return false }
})
const fast = files.filter((file) => !browser.includes(file))
const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
const fastJobs = Math.max(2, Math.min(Number(process.env.PTASK_TEST_JOBS) || 4, cpus, Math.max(fast.length, 2)))
const groups = []
if (mode === 'full' || mode === 'all') groups.push({ label: 'full (non-browser)', files: fast, concurrency: fastJobs })
if (mode === 'browser' || mode === 'all') groups.push({ label: 'browser', files: browser, concurrency: 1 })

console.log(`[run-full-tests] ${files.length} test files: ${fast.length} non-browser (full scope), ${browser.length} browser (separate layer, excluded from full)` )
for (const group of groups) console.log(`[run-full-tests] ${group.label}: ${group.files.length} files, concurrency ${group.concurrency}`)
if (dryRun) process.exit(0)

function runGroup(group) {
  const started = Date.now()
  const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${group.concurrency}`, ...group.files], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
  })
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const exit = result.status ?? 1
  console.log(`[run-full-tests] ${group.label}: exit ${exit} in ${seconds}s`)
  return exit
}

const codes = groups.map(runGroup)
process.exit(codes.some((code) => code !== 0) ? 1 : 0)