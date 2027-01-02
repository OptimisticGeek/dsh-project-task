#!/usr/bin/env node
/**
 * Internal detached entry for the read-only progress/detail HTTP service.
 *
 * `lib/cli/detail.mjs` spawns this file (detached, loopback-only) on warm-up and
 * link generation; it stays resident and serves /progress, /detail and /api/*.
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
