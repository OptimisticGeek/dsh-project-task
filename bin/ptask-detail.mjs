#!/usr/bin/env node
/**
 * Internal detached entry for the read-only detail service.
 *
 * This is not a public `ptask` command: the `detail serve` entry was removed with
 * the 0.5.0 CLI cleanup. `lib/cli/detail.mjs` spawns this file for warm-up and
 * link generation.
 */
import '../lib/quiet-sqlite-warning.js'
import { parseArgs } from '../lib/cli/args.mjs'
import { detailCommand } from '../lib/cli/detail.mjs'
import { reportError } from '../lib/cli/output.mjs'

const parsed = parseArgs(process.argv.slice(2))
try {
  await detailCommand({ args: ['serve'] }, parsed.flags)
} catch (error) {
  reportError(error, false)
}
