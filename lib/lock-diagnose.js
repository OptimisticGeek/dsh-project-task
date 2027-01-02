/**
 * T-0602: lock + orphan process diagnostics consumed by `ptask doctor`.
 *
 * - Locks are inspected with the unified lock library: only dead-PID,
 *   heartbeat-timeout or expired locks are reclaimable; a live owner's lock is
 *   never removed.
 * - Worker / CLI liveness comes from the runtime-dir process registry, so the
 *   same code works on Windows and POSIX without shelling out.
 */
import { rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inspectLock, reclaimStaleLockSync } from './lock.js'
import { daemonRuntimeDir, listRegisteredProcesses, readDaemonState } from './daemon/protocol.mjs'

export const DEFAULT_CLI_MAX_AGE_MS = 30 * 60_000

export function lockTargets(root, env = process.env) {
  return [
    { name: 'index', label: '索引同步锁', path: `${path.resolve(root, 'docs', 'ptask', '_index', 'hot.sqlite')}.lock`, staleMs: 30_000 },
    { name: 'ledger-write', label: '台账写锁', path: path.join(root, 'docs', 'ptask', '.ptask-write.lock'), staleMs: 30_000 },
    { name: 'global-config', label: '全局配置锁', path: path.join(os.homedir(), '.config', 'ptask', 'config.json.lock'), staleMs: 60_000 },
    { name: 'daemon-start', label: 'daemon 启动锁', path: path.join(path.resolve(daemonRuntimeDir(env)), 'start.lock'), staleMs: 15_000 },
  ]
}

export function inspectLocks(root, { env = process.env } = {}) {
  return lockTargets(root, env).map((target) => {
    const inspected = inspectLock(target.path, { staleMs: target.staleMs, env })
    return {
      name: target.name,
      label: target.label,
      path: target.path,
      exists: inspected.exists,
      stale: Boolean(inspected.exists && inspected.stale),
      reason: inspected.exists ? inspected.reason : 'missing',
      holder: inspected.holder || null,
      ageMs: inspected.exists ? Math.round(inspected.ageMs) : null,
    }
  })
}

export function resetStaleLocks(root, { env = process.env } = {}) {
  const results = []
  for (const target of lockTargets(root, env)) {
    if (!inspectLock(target.path, { staleMs: target.staleMs, env }).exists) continue
    const outcome = reclaimStaleLockSync(target.path, { staleMs: target.staleMs, env })
    results.push({ name: target.name, label: target.label, path: target.path, ...outcome })
  }
  return { locks: results, removed: results.filter((entry) => entry.removed).length }
}

export function processDiagnostics({ env = process.env, cliMaxAgeMs } = {}) {
  const runtimeDir = path.resolve(daemonRuntimeDir(env))
  const state = readDaemonState(runtimeDir)
  const workers = listRegisteredProcesses(runtimeDir, 'worker')
  const clients = listRegisteredProcesses(runtimeDir, 'client')
  const threshold = Number.isFinite(Number(cliMaxAgeMs)) && Number(cliMaxAgeMs) >= 0 ? Number(cliMaxAgeMs) : DEFAULT_CLI_MAX_AGE_MS
  const orphanWorkers = workers.filter((entry) => entry.alive && entry.pid !== state?.pid)
  const deadWorkers = workers.filter((entry) => !entry.alive)
  const agedClients = clients.filter((entry) => entry.alive && entry.ageMs !== null && entry.ageMs > threshold)
  return { runtimeDir, activeWorkerPid: state?.pid ?? null, workers, orphanWorkers, deadWorkers, agedClients, cliMaxAgeMs: threshold }
}

export function repairProcessDiagnostics(diag) {
  const killedWorkers = []
  const killedClients = []
  const removedDeadEntries = []
  const removeFile = (file) => { if (file) { try { rmSync(file, { force: true }) } catch { /* ignore */ } } }
  // Kill each PID at most once (a process may appear in both registries).
  const kill = (pid) => {
    try { process.kill(pid, 'SIGKILL'); return true } catch { return false }
  }
  const killed = new Set()
  const tryKill = (pid) => {
    if (killed.has(pid)) return false
    killed.add(pid)
    return kill(pid)
  }
  for (const entry of diag.orphanWorkers) { if (tryKill(entry.pid)) killedWorkers.push(entry.pid); removeFile(entry.file) }
  for (const entry of diag.agedClients) { if (tryKill(entry.pid)) killedClients.push(entry.pid); removeFile(entry.file) }
  for (const entry of diag.deadWorkers) { removedDeadEntries.push(entry.pid); removeFile(entry.file) }
  return {
    killedWorkers,
    killedClients,
    deadEntries: removedDeadEntries.length,
    total: killedWorkers.length + killedClients.length + removedDeadEntries.length,
  }
}

export function formatLockLine(lock) {
  if (!lock.exists) return `${lock.label}：无`
  if (!lock.stale) return `${lock.label}：持有中 ${lock.holder?.pid ? `PID ${lock.holder.pid}` : '未知持有者'}（${lock.reason}）`
  return `${lock.label}：stale（${lock.reason}，PID ${lock.holder?.pid ?? '?'}）可回收`
}
