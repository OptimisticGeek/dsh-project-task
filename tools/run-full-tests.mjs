#!/usr/bin/env node
/**
 * Full test runner: non-browser test files run in parallel workers, while
 * browser-* acceptance files run serially (a headless browser plus local
 * detail service per file must not contend; see test-support/browser.mjs).
 *
 *   node tools/run-full-tests.mjs            # all test files (npm run test:full)
 *   node tools/run-full-tests.mjs --fast     # non-browser tests only
 *   node tools/run-full-tests.mjs --browser  # browser-* tests only
 *   node tools/run-full-tests.mjs --dry-run  # print the plan, run nothing
 *
 * PTASK_TEST_JOBS overrides the non-browser worker count (default: 4).
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TEST_DIR = path.join(ROOT, 'test')
const flags = new Set(process.argv.slice(2))
const mode = flags.has('--fast') ? 'fast' : flags.has('--browser') ? 'browser' : 'all'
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
const browser = files.filter((file) => path.basename(file).startsWith('browser-'))
const fast = files.filter((file) => !browser.includes(file))
const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
const fastJobs = Math.max(2, Math.min(Number(process.env.PTASK_TEST_JOBS) || 4, cpus, Math.max(fast.length, 2)))
const groups = []
if (mode === 'fast' || mode === 'all') groups.push({ label: 'non-browser', files: fast, concurrency: fastJobs })
if (mode === 'browser' || mode === 'all') groups.push({ label: 'browser', files: browser, concurrency: 1 })

console.log(`[run-full-tests] ${files.length} test files: ${fast.length} non-browser, ${browser.length} browser` )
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