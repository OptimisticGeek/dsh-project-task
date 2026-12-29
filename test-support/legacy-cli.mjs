#!/usr/bin/env node
/** Test-only adapter for pre-0.5 CLI call sites; never shipped and never routed by bin/ptask.mjs. */
import '../lib/quiet-sqlite-warning.js'

// Load the legacy router dynamically AFTER the warning filter is installed:
// static imports of SQLite-using modules would otherwise emit the warning
// during module evaluation, before this module's body runs.
const { main } = await import('./legacy-cli-main.mjs')
const { reportError } = await import('../lib/cli/output.mjs')

try {
  await main(process.argv.slice(2))
} catch (error) {
  reportError(error, process.argv.includes('--json'))
}
