#!/usr/bin/env node
/**
 * Keep the launcher tiny: a normal invocation only loads the built-in daemon
 * client and forwards to the resident worker. Only bypassed invocations
 * (help/version, daemon management, long-running detail serve) or fallback
 * after an unavailable daemon import the full CLI in this process.
 */
import '../lib/quiet-sqlite-warning.js'

async function runDirect(argv) {
  const { main } = await import('../lib/cli/main.mjs')
  const { reportError } = await import('../lib/cli/output.mjs')
  try {
    await main(argv)
  } catch (error) {
    reportError(error, argv.includes('--json'))
  }
}

async function boot() {
  const argv = process.argv.slice(2)
  try {
    const { dispatch } = await import('../lib/daemon/client.mjs')
    if (await dispatch(argv)) return
  } catch (error) {
    if (process.env.PTASK_DAEMON_DEBUG === '1') process.stderr.write(`[daemon] ${error?.stack || error}\n`)
  }
  await runDirect(argv)
}

await boot()
