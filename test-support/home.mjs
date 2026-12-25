import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** One isolated user home per test worker, so CLI auto-registration never touches the real ~/.config/ptask. */
export const TEST_HOME = mkdtempSync(path.join(os.tmpdir(), 'ptask-test-home-'))
// Direct service tests and spawned CLIs share this isolated global database.
process.env.HOME = TEST_HOME
process.env.USERPROFILE = TEST_HOME
process.env.DSH_HOME = TEST_HOME
delete process.env.PTASK_DB_PATH

export function testEnv(extra = {}) {
  // Auto-warm starts a detached service; ordinary CLI tests opt out so they
  // never leave a helper running or pick up a real user's service on the port.
  // Existing unit/CLI suites exercise the direct in-process path. The daemon
  // suite opts back in explicitly so no detached worker outlives TEST_HOME.
  return { ...process.env, HOME: TEST_HOME, USERPROFILE: TEST_HOME, PTASK_DETAIL_AUTOSTART: '0', PTASK_DAEMON: '0', ...extra }
}

process.on('exit', () => {
  try { rmSync(TEST_HOME, { recursive: true, force: true }) } catch { /* best effort temp cleanup */ }
})
