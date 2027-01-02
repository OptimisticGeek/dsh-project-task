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
  // T-0602: register this CLI process for doctor's aged-CLI diagnostics.
  try {
    const { registerProcess, daemonRuntimeDir } = await import('../lib/daemon/protocol.mjs')
    if (argv[0] !== 'daemon') {
      registerProcess(daemonRuntimeDir(process.env), 'client', process.pid, {
        startedAt: new Date().toISOString(), command: argv.slice(0, 2).join(' '), cwd: process.cwd(),
      })
    }
  } catch { /* registry is advisory */ }
  try {
    const { dispatch } = await import('../lib/daemon/client.mjs')
    if (await dispatch(argv)) return
  } catch (error) {
    if (process.env.PTASK_DAEMON_DEBUG === '1') process.stderr.write(`[daemon] ${error?.stack || error}\n`)
  }
  await runDirect(argv)
}

await boot()
