/**
 * Automatic Git delivery refresh for the local read-only detail service.
 *
 * The service starts one asynchronous pass immediately, then repeats every
 * interval. Network fetch and Git inspection never happen inside a detail/
 * progress request; pages keep reading SQLite only. Registered non-Git
 * workspaces and invalid registrations are skipped without writing failure
 * rows. One pass never overlaps another.
 */
import { configFor } from './config.js'
import { findGitDir } from './actor.js'
import { discoverWorkspaceRepositories } from './git.js'
import { loadRegistry, validateProjectEntry } from './global-config.js'
import { syncGitDelivery } from './git-monitor.js'

export const DEFAULT_GIT_REFRESH_INTERVAL_MS = 300000

export function createGitRefreshMonitor({
  home,
  intervalMs,
  fetch = true,
  sync = syncGitDelivery,
  env = process.env,
  immediate = true,
} = {}) {
  const envMs = Number(env && env.PTASK_GIT_REFRESH_MS)
  const chosen = Number(intervalMs) > 0 ? Number(intervalMs) : (Number.isFinite(envMs) && envMs > 0 ? envMs : DEFAULT_GIT_REFRESH_INTERVAL_MS)
  const every = Math.max(50, chosen)
  let stopped = true
  let timer = null
  let running = false
  let passes = 0
  let last = null

  async function refreshOnce() {
    if (running) return { ...(last || { ok: true, passes }), skipped: 'busy' }
    running = true
    const startedMs = Date.now()
    const projects = []
    try {
      const loaded = await loadRegistry({ home })
      const entries = Object.entries((loaded.config && loaded.config.projects) || {})
      for (const [projectId, entry] of entries) {
        const valid = await validateProjectEntry(entry).catch(() => ({ valid: false, reason: 'invalid' }))
        if (!valid || valid.valid !== true || !valid.root) {
          projects.push({ projectId, name: entry.name || projectId, skipped: 'invalid', error: valid && valid.reason ? String(valid.reason) : null })
          continue
        }
        if (!findGitDir(valid.root) && discoverWorkspaceRepositories(valid.root).length === 0) {
          // A plain folder with no Git work tree anywhere is not a delivery
          // target. Do not record a failed sync row for it. Non-Git workspace
          // roots that directly contain repositories are scanned below for
          // their branch status.
          projects.push({ projectId, name: entry.name || projectId, skipped: 'not-git' })
          continue
        }
        const began = Date.now()
        try {
          const result = await sync(valid.root, configFor(valid.root, {}), { fetch })
          projects.push({
            projectId,
            name: entry.name || projectId,
            ok: result && result.ok === true,
            inspected: Number(result && result.inspected) || 0,
            updated: Number(result && result.updated) || 0,
            unchanged: Number(result && result.unchanged) || 0,
            alerts: Array.isArray(result && result.alerts) ? result.alerts.length : 0,
            error: result && result.error ? String(result.error) : null,
            durationMs: Date.now() - began,
          })
        } catch (error) {
          projects.push({ projectId, name: entry.name || projectId, ok: false, error: String((error && error.message) || error), durationMs: Date.now() - began })
        }
      }
    } catch (error) {
      projects.push({ projectId: null, name: 'registry', ok: false, error: String((error && error.message) || error) })
    } finally {
      running = false
    }
    const finishedMs = Date.now()
    passes += 1
    last = {
      ok: projects.every((item) => item.ok !== false),
      startedAt: new Date(startedMs).toISOString(),
      finishedAt: new Date(finishedMs).toISOString(),
      durationMs: finishedMs - startedMs,
      intervalMs: every,
      fetched: fetch !== false,
      passes,
      projects,
    }
    return last
  }

  function schedule() {
    if (stopped) return
    timer = setTimeout(() => { void runCycle() }, every)
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  async function runCycle() {
    timer = null
    try {
      await refreshOnce()
    } catch {
      /* refreshOnce records failures; a schedule tick must never go unhandled */
    }
    schedule()
  }

  function start() {
    if (!stopped) return
    stopped = false
    if (immediate === false) schedule()
    else void runCycle()
  }

  function stop() {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = null
  }

  return {
    start,
    stop,
    refreshOnce,
    status: () => ({ active: !stopped, running, passes, intervalMs: every, last }),
  }
}
