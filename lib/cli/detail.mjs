/** CLI surface for the local detail service, registry and direct HTTP task links. */
import { execFileSync, spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TodoError } from '../model.js'
import {
  homeDir,
  loadRegistry,
  registryEntry,
  registerProject,
  removeProject,
  listRegistrations,
  readLocalIdentity,
  resolveDetailPort,
  persistDetailPort,
  validateProjectEntry,
} from '../global-config.js'
import { startDetailServer, probeDetailService, SERVICE_HOST, SERVICE_NAME, DETAIL_CODE_STAMP } from '../detail-server.js'
import { loadDetailView, markdownLabel } from '../detail-data.js'
import { orgStoreFor } from '../org.js'
import { resolveRoot } from './context.mjs'
import { bool, one } from './args.mjs'
import { write, writeJson, EXIT } from './output.mjs'

const TASK_ID_RE = /^T-[0-9]+$/
// T-0552: the detail page renders milestone anchors (#M-0008) too; the CLI link
// surface only ever produced task links, so milestone links had no generation path.
const MILESTONE_ID_RE = /^M-[0-9]+$/
const CLI_ENTRY = fileURLToPath(new URL('../../bin/ptask-detail.mjs', import.meta.url))

function notice(warning) {
  if (warning) process.stderr.write(`⚠ ${warning}\n`)
}

function flagPort(flags) {
  if (!Object.hasOwn(flags, 'port')) return undefined
  return one(flags.port)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** True when we can bind 127.0.0.1:port right now (then release it immediately). */
function portBindable(port) {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, SERVICE_HOST, () => {
      probe.close(() => resolve(true))
    })
  })
}

/** Next available port at/after startPort; falls back to an OS-assigned ephemeral port. */
async function pickAvailablePort(startPort) {
  const from = Math.max(1024, Math.min(65535, Number(startPort) || 41740))
  for (let port = from; port <= 65535 && port < from + 200; port += 1) {
    if (await portBindable(port)) return port
  }
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, SERVICE_HOST, () => {
      const assigned = probe.address().port
      probe.close(() => resolve(assigned))
    })
  })
}

/** Stop an old detail-service process (identified by its /api/health pid); false if it cannot be stopped. */
async function stopDetailProcess(pid) {
  if (!pidAlive(pid) || pid === process.pid) return false
  try { process.kill(pid, 'SIGTERM') } catch { return false }
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true
    await sleep(40)
  }
  try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
  await sleep(120)
  return !pidAlive(pid)
}

/** OS pid currently listening on 127.0.0.1:port (or a wildcard listener), if detectable. */
function listeningPidForPort(port) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true, timeout: 2000 })
      for (const raw of out.split(/\r?\n/)) {
        const cols = raw.trim().split(/\s+/)
        if (cols.length < 5 || cols[0].toUpperCase() !== 'TCP') continue
        const local = cols[1]
        const sep = local.lastIndexOf(':')
        if (sep < 0 || Number(local.slice(sep + 1)) !== Number(port)) continue
        if (cols[3].toUpperCase() !== 'LISTENING') continue
        const pid = Number(cols[4])
        if (Number.isInteger(pid) && pid > 0) return pid
      }
      return null
    }
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', windowsHide: true, timeout: 2000 })
    const pid = Number(String(out).trim().split(/\s+/)[0])
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

function commandLineOf(pid) {
  try {
    if (process.platform === 'win32') {
      const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" -ErrorAction SilentlyContinue; if ($p) { [Console]::Out.Write($p.CommandLine) }`
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 4000 }).trim()
    }
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim()
  } catch {
    return ''
  }
}

/** True only for a ptask detail-service process (any code version). */
function isOwnDetailServiceProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
  const cmd = commandLineOf(pid)
  if (!cmd) return false
  return /ptask-detail\.mjs\b/.test(cmd) || (/detail\s+serve\b/.test(cmd) && /ptask/i.test(cmd))
}

/**
 * A stalled/old own detail service can keep the persisted port bound without
 * answering /api/health (or without exiting on the first signal). Identify the
 * listener by port and, only when its command line is our detail service, stop
 * it so the same persisted port can be reused instead of drifting to a new one.
 */
async function evictOwnDetailListener(port) {
  const pid = listeningPidForPort(port)
  if (!isOwnDetailServiceProcess(pid)) return false
  await stopDetailProcess(pid)
  for (let i = 0; i < 12; i += 1) {
    const probe = await probeDetailService(port, { timeoutMs: 250 })
    if (probe.state === 'closed') return true
    if (probe.state === 'running' && probe.service && probe.service.codeStamp === DETAIL_CODE_STAMP && probe.service.pid !== pid) return false
    await sleep(80)
  }
  return (await probeDetailService(port, { timeoutMs: 250 })).state === 'closed'
}

/** One grace retry before treating a slow/unresponsive preferred port as foreign. */
async function probePreferredPort(port, timeoutMs = 700) {
  const first = await probeDetailService(port, { timeoutMs })
  if (first.state === 'running' || first.state === 'closed') return first
  await sleep(140)
  return probeDetailService(port, { timeoutMs: Math.max(1800, timeoutMs * 2) })
}

/**
 * Wait until a healthy ptask-detail service answers on `port`. Any code stamp
 * is accepted: the Host process can carry a cached older stamp while the
 * detached child loads newer code from disk, and rejecting that child caused a
 * restart/fallback loop and long failed clicks.
 */
async function waitForCurrentDetailService(port, timeoutMs = 5000, child = null) {
  const deadline = Date.now() + timeoutMs
  let last = null
  let exited = false
  if (child && typeof child.once === 'function') child.once('exit', () => { exited = true })
  for (;;) {
    last = await probeDetailService(port, { timeoutMs: Math.min(700, Math.max(150, deadline - Date.now())) })
    if (last.state === 'running' && last.service) return last
    if (last.state === 'occupied') return last
    // A child that already exited cannot become healthy; fail fast instead of
    // waiting the full timeout on every fallback port.
    if (exited || (child && child.exitCode !== null)) return last
    if (Date.now() >= deadline) return last
    await sleep(70)
  }
}

async function serveCommand(flags) {
  const home = homeDir()
  const loaded = await loadRegistry({ home })
  notice(loaded.warning)
  const portInfo = resolveDetailPort({ flag: flagPort(flags), env: process.env, config: loaded.config })
  let started
  const allowFallback = process.env.PTASK_DETAIL_FALLBACK !== '0'
  try {
    started = await startDetailServer({ home, port: portInfo.port, gitRefresh: true })
  } catch (error) {
    const recoverable = error instanceof TodoError && (error.code === 'CONFLICT' || error.code === 'IO_ERROR')
    if (!allowFallback || !recoverable) throw error
    // Manual `detail serve`: an occupied/unavailable preferred port falls back to
    // the next available port; the actual port is persisted below.
    const fallbackPort = await pickAvailablePort(portInfo.port + 1)
    started = await startDetailServer({ home, port: fallbackPort, gitRefresh: true })
  }
  // The listening port is the persisted record future restarts reuse.
  await persistDetailPort(started.port, { home }).catch(() => {})
  const fallbackNote = started.port !== portInfo.port ? `（原端口 ${portInfo.port} 被占用或不可用，已改用 ${started.port}）` : ''
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'detail_serve',
      service: SERVICE_NAME,
      host: SERVICE_HOST,
      port: started.port,
      origin: started.origin,
      detailUrl: `${started.origin}/detail`,
      readOnly: true,
      portSource: portInfo.source,
      portChanged: started.port !== portInfo.port,
      codeStamp: started.codeStamp || DETAIL_CODE_STAMP,
      warning: loaded.warning || undefined,
    })
  } else {
    write(
      [
        `任务详情服务已启动：${started.origin}/detail`,
        `监听 ${SERVICE_HOST}:${started.port}（仅本机、只读；端口来源：${portInfo.label}${fallbackNote}）`,
        `地址规则：${started.origin}/detail?id=项目标识#完整编号（任务 T-xxxx / 里程碑 M-xxxx / 总览 overview）`,
        '按 Ctrl+C 停止。',
      ].join('\n'),
    )
  }
  const shutdown = () => {
    started.close().finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

async function detailStatus(flags) {
  const home = homeDir()
  const loaded = await loadRegistry({ home })
  notice(loaded.warning)
  const portInfo = resolveDetailPort({ flag: flagPort(flags), env: process.env, config: loaded.config })
  const probe = await probeDetailService(portInfo.port)
  const running = probe.state === 'running'
  const currentCodeStamp = DETAIL_CODE_STAMP
  const serviceCodeStamp = running && probe.service ? (probe.service.codeStamp || null) : null
  const codeStale = Boolean(running && serviceCodeStamp !== currentCodeStamp)
  const url = `http://127.0.0.1:${portInfo.port}/detail`
  const projectCount = Object.keys(loaded.config.projects).length
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'detail_status',
      running,
      state: probe.state,
      host: SERVICE_HOST,
      port: portInfo.port,
      portSource: portInfo.source,
      portLabel: portInfo.label,
      url,
      readOnly: true,
      configPath: loaded.path,
      projectCount,
      service: running ? probe.service : null,
      currentCodeStamp,
      serviceCodeStamp,
      codeStale,
      detail: probe.detail || null,
      warning: loaded.warning || undefined,
    })
  } else {
    const lines = []
    if (running) {
      lines.push('详情服务：运行中')
      lines.push(`本机地址：${url}`)
      lines.push(`监听：${SERVICE_HOST}:${portInfo.port}（仅本机、只读）`)
      lines.push(`端口来源：${portInfo.label}`)
      lines.push(`进程：PID ${probe.service.pid || '—'} · 版本 ${probe.service.version || 'unknown'}`)
      lines.push(codeStale
        ? `代码：旧代码（服务指纹 ${serviceCodeStamp || '无'}，当前 ${currentCodeStamp}）；下一次项目命令会自动重启为新代码`
        : `代码：与当前安装一致（指纹 ${currentCodeStamp}）`)
    } else if (probe.state === 'closed') {
      lines.push('详情服务：未运行')
      lines.push(`本机地址：${url}`)
      lines.push(`监听：${SERVICE_HOST}:${portInfo.port} · 端口来源：${portInfo.label}`)
      lines.push('启动：在项目目录执行任意 ptask 命令可自动拉起只读服务')
    } else if (probe.state === 'occupied') {
      lines.push(`详情服务：未运行（端口 ${portInfo.port} 被其他程序占用）`)
      lines.push(`原因：${probe.detail || '该端口由其他程序响应'}`)
      lines.push('请用 --port 修改端口，或设置环境变量 PTASK_PORT / 全局配置 port；不会自动更换端口。')
    } else {
      lines.push('详情服务：状态未知')
      lines.push(`端口 ${portInfo.port}：${probe.detail || probe.code || '探测失败'}`)
    }
    lines.push(`登记项目：${projectCount} 个`)
    lines.push(`全局配置：${loaded.path}（端口来自${portInfo.label}）`)
    write(lines.join('\n'))
    if (probe.state === 'occupied' || probe.state === 'error') process.exitCode = EXIT.CONFLICT
  }
}

async function projectsCommand(flags) {
  const result = await listRegistrations({ home: homeDir() })
  notice(result.warning)
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'detail_projects',
      configPath: result.path,
      version: result.config.version,
      port: result.config.port,
      projects: result.projects,
      warning: result.warning || undefined,
    })
    return
  }
  const lines = [`全局详情登记：${result.path}（端口 ${result.config.port}，${result.projects.length} 个项目）`]
  if (!result.projects.length) {
    lines.push('暂无登记。在项目目录运行 ptask init 或任意 ptask 项目命令即可自动登记。')
  }
  for (const project of result.projects) {
    lines.push(`  ${project.id} · ${project.name} · ${project.valid ? '路径可用' : '路径已失效'}`)
    lines.push(`      根目录：${project.root}`)
    lines.push(`      任务库：${project.board}`)
    if (!project.valid) lines.push(`      原因：${project.reason}`)
  }
  write(lines.join('\n'))
}

async function checkCommand(flags) {
  const result = await listRegistrations({ home: homeDir() })
  notice(result.warning)
  const invalid = result.projects.filter((project) => !project.valid)
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'detail_check',
      healthy: invalid.length === 0,
      total: result.projects.length,
      invalid,
      projects: result.projects,
      configPath: result.path,
      warning: result.warning || undefined,
    })
    return
  }
  if (!invalid.length) {
    write(`✅ 所有项目登记路径有效（${result.projects.length} 个项目）。`)
    return
  }
  const lines = [`❌ 发现 ${invalid.length} 个失效登记（共 ${result.projects.length} 个项目）：`]
  for (const project of invalid) lines.push(`  ${project.id} · ${project.name} — ${project.reason}`)
  lines.push('移动路径后请在项目目录重新运行 ptask 自动更新')
  write(lines.join('\n'))
}

async function removeCommand(rest, flags) {
  const id = rest[0]
  if (!id) throw new TodoError('INVALID', 'remove 需要项目标识')
  const result = await removeProject(id, { home: homeDir() })
  notice(result.warning)
  if (bool(flags.json)) {
    writeJson({ ok: true, action: 'detail_remove', ...result })
    return
  }
  write(
    [
      `已移除项目登记：${id}${result.name ? `（${result.name}）` : ''}`,
      '仅删除本机索引；项目任务数据和项目本地标识保持不变。',
    ].join('\n'),
  )
}

function spawnDetailService(port) {
  // In the DSH Desktop Host process.execPath is the Electron shell. Always set
  // ELECTRON_RUN_AS_NODE: Node ignores it, and it makes the detached child act
  // as Node even when process.versions.electron is absent in a host wrapper.
  // PTASK_DETAIL_FALLBACK=0: the detached child binds exactly `port`; the
  // parent owns port fallback/persistence so two processes never race to pick a port.
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', PTASK_DETAIL_FALLBACK: '0' }
  const child = spawn(process.execPath, [CLI_ENTRY, '--port', String(port)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    // Keep the detached service out of the caller's cwd: when a command runs
    // inside a project/temp dir, a long-lived child inheriting that cwd keeps
    // the directory locked on Windows (e.g. temp cleanup fails with EBUSY).
    cwd: homeDir(),
    env,
  })
  child.on('error', () => {})
  child.unref()
  return child
}

/**
 * Make sure a CURRENT-CODE detail service is running for `home`.
 *
 * - Port choice starts from `preferredPort` (caller's flag/env/persisted).
 * - Running service with the same code stamp -> reuse.
 * - Running service with an older code stamp (old resident process after an
 *   upgrade) -> stop it and restart on the same port with the new code.
 * - Persisted port closed -> start there; occupied by another program or
 *   unavailable -> pick the next available port, start there and persist it.
 * Every successful start/restart persists the actual listening port.
 */
async function freshDetailService(home, preferredPort, { timeoutMs = 5000 } = {}) {
  let port = preferredPort
  let moves = 0
  for (let attempt = 0; attempt < 8 && moves < 3; attempt += 1) {
    const probe = await probePreferredPort(port)
    if (probe.state === 'running') {
      const service = probe.service || {}
      if (service.codeStamp === DETAIL_CODE_STAMP) {
        await persistDetailPort(port, { home }).catch(() => {})
        return { ok: true, state: 'running', port, started: false, restarted: false, service }
      }
      // Old resident process: stop it, then restart on the same (persisted) port.
      const previousCodeStamp = service.codeStamp || null
      const stopped = await stopDetailProcess(Number(service.pid))
      let after = await probeDetailService(port, { timeoutMs: 500 })
      if (after.state === 'running' || after.state === 'occupied') {
        // Slow shutdown or a stalled listener on the persisted port: identify and
        // evict own detail process first; only a confirmed foreign owner may move us.
        if (await evictOwnDetailListener(port)) after = { state: 'closed' }
      }
      for (let i = 0; i < 10 && (after.state === 'running' || after.state === 'occupied'); i += 1) {
        await sleep(120)
        after = await probeDetailService(port, { timeoutMs: 350 })
      }
      if (after.state === 'running' || after.state === 'occupied') {
        if (await evictOwnDetailListener(port)) after = { state: 'closed' }
      }
      if (after.state === 'running' || after.state === 'occupied') {
        // The old process could not be freed (or another program now holds the port).
        port = await pickAvailablePort(port + 1)
        moves += 1
        continue
      }
      void stopped
      const child = spawnDetailService(port)
      let ready = await waitForCurrentDetailService(port, timeoutMs, child)
      if (!(ready.state === 'running' && ready.service)) {
        // Startup/port-release race: clean up an own listener and retry the SAME persisted port once.
        await sleep(150)
        if (await evictOwnDetailListener(port)) {
          const retryChild = spawnDetailService(port)
          ready = await waitForCurrentDetailService(port, timeoutMs, retryChild)
        }
      }
      if (ready.state === 'running' && ready.service) {
        await persistDetailPort(port, { home }).catch(() => {})
        return { ok: true, state: 'running', port, started: true, restarted: true, service: ready.service, previousCodeStamp, codeStampMismatch: ready.service.codeStamp !== DETAIL_CODE_STAMP }
      }
      port = await pickAvailablePort(port + 1)
      moves += 1
      continue
    }
    if (probe.state === 'closed') {
      const child = spawnDetailService(port)
      let ready = await waitForCurrentDetailService(port, timeoutMs, child)
      if (!(ready.state === 'running' && ready.service)) {
        await sleep(150)
        if (await evictOwnDetailListener(port)) {
          const retryChild = spawnDetailService(port)
          ready = await waitForCurrentDetailService(port, timeoutMs, retryChild)
        }
      }
      if (ready.state === 'running' && ready.service) {
        await persistDetailPort(port, { home }).catch(() => {})
        return { ok: true, state: 'running', port, started: true, restarted: false, service: ready.service, codeStampMismatch: ready.service.codeStamp !== DETAIL_CODE_STAMP }
      }
      port = await pickAvailablePort(port + 1)
      moves += 1
      continue
    }
    // Unresponsive/occupied persisted port: a stalled old detail service is
    // cleaned and the SAME port is reused; only a confirmed foreign owner falls back.
    if (await evictOwnDetailListener(port)) continue
    port = await pickAvailablePort(port + 1)
    moves += 1
  }
  return { ok: false, state: 'failed', port, started: false, restarted: false, service: null }
}

/**
 * Best-effort warm-up after any successful project command. In steady state it
 * only probes the persisted port and returns quickly; when the service is down,
 * stale (old code), or its port is taken, it restarts/starts on the right port
 * and waits briefly for the new-code process to be healthy.
 */
export async function warmDetailService({ home = homeDir(), env = process.env } = {}) {
  if (env && env.PTASK_DETAIL_AUTOSTART === '0') return { state: 'disabled', started: false }
  try {
    const loaded = await loadRegistry({ home })
    const portInfo = resolveDetailPort({ env, config: loaded.config })
    const result = await freshDetailService(home, portInfo.port, { timeoutMs: 5000 })
    return {
      state: result.ok ? 'running' : 'error',
      started: Boolean(result.started),
      restarted: Boolean(result.restarted),
      port: result.port,
      portChanged: result.port !== portInfo.port || undefined,
      previousCodeStamp: result.previousCodeStamp,
    }
  } catch (error) {
    return { state: 'error', started: false, error: error?.message || String(error) }
  }
}

/**
 * Synchronous guarantee used by `detail link` / `prepareDetailLinks`:
 * a current-code service answers on the persisted port (restarting or moving
 * to a free port when needed). Returns the ACTUAL port to put into links.
 */
export async function ensureDetailService(port, { home = homeDir() } = {}) {
  const result = await freshDetailService(home, port, { timeoutMs: 5000 })
  if (!result.ok) {
    throw new TodoError('IO_ERROR', `详情服务未能在本机启动（最后尝试端口 ${result.port}）。可手动运行 node bin/ptask-detail.mjs serve --port ${result.port} 查看错误。`)
  }
  return {
    probe: { state: 'running', service: result.service },
    started: Boolean(result.started),
    restarted: Boolean(result.restarted),
    port: result.port,
  }
}

function samePath(left, right) {
  const a = path.resolve(String(left || ''))
  const b = path.resolve(String(right || ''))
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

async function linkCommand(rest, flags) {
  const taskId = rest[0]
  if (!taskId) throw new TodoError('INVALID', 'link 需要任务或里程碑编号，例如 ptask task show T-0007 --link / ptask milestone link M-0008')
  const isMilestone = MILESTONE_ID_RE.test(String(taskId))
  if (!isMilestone && !TASK_ID_RE.test(String(taskId))) {
    throw new TodoError('INVALID', '编号必须是 T-/M- 开头后接数字的完整编号（如 T-0007、M-0008）；不会自动纠正。')
  }
  const root = resolveRoot(flags)
  let canonical = path.resolve(root)
  try { canonical = await realpath(canonical) } catch { /* registry validation reports the real problem */ }
  const home = homeDir()
  const loaded = await loadRegistry({ home })
  notice(loaded.warning)
  let id = null
  let entry = null
  try { id = await readLocalIdentity(canonical) } catch { id = null }
  if (id && Object.hasOwn(loaded.config.projects, id)) entry = loaded.config.projects[id]
  if (!entry) {
    const match = Object.entries(loaded.config.projects).find(([, candidate]) => samePath(candidate.root, canonical))
    if (match) { id = match[0]; entry = match[1] }
  }
  if (!entry) throw new TodoError('NO_PROJECT', '当前项目尚未登记。请先运行任意 ptask 项目命令（如 ptask status）自动登记。')
  const pathState = await validateProjectEntry(entry)
  if (!pathState.valid) throw new TodoError('NO_PROJECT', `项目登记路径已失效：${pathState.reason}。请在项目目录重新运行 ptask 更新登记。`)
  let detail = null
  if (isMilestone) {
    // T-0552: milestone link — validate the milestone exists. The page renders
    // the #M- anchor itself, but a link that errors on open is still a broken guide.
    const store = orgStoreFor(canonical, {})
    const org = store.readSync()
    if (org && !(org.milestones || []).some((ms) => ms.code === String(taskId))) {
      throw new TodoError('NOT_FOUND', `没有找到里程碑 ${taskId}（ptask milestone list 查看）。`)
    }
  } else {
    try {
      detail = await loadDetailView({ ...entry, id }, taskId, { validated: pathState })
    } catch (error) {
      if (error instanceof TodoError && error.code === 'NOT_FOUND') throw new TodoError('NOT_FOUND', `没有找到任务 ${taskId}。`)
      throw error
    }
  }
  if (Object.hasOwn(flags, 'protocol')) {
    throw new TodoError('INVALID', '--protocol 已移除；任务详情只提供直达本机 HTTP 链接。')
  }
  const portInfo = resolveDetailPort({ flag: flagPort(flags), env: process.env, config: loaded.config })
  const ensured = await ensureDetailService(portInfo.port, { home })
  const serviceStarted = ensured.started
  const actualPort = ensured.port
  const url = `http://127.0.0.1:${actualPort}/detail?id=${encodeURIComponent(id)}#${taskId}`
  const format = 'http'
  const markdown = `[${isMilestone ? String(taskId) : markdownLabel(detail)}](${url})`
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'detail_link',
      url,
      markdown,
      format,
      port: actualPort,
      serviceStarted,
      serviceRestarted: Boolean(ensured.restarted),
      portChanged: actualPort !== portInfo.port || undefined,
      project: detail ? { id, name: detail.project.name } : { id },
      ...(isMilestone ? { milestone: { id: String(taskId) } } : { task: { id: detail.task.id, title: detail.task.title } }),
      warning: loaded.warning || undefined,
    })
  } else {
    write(bool(flags.markdown) ? markdown : url)
  }
}

/**
 * Information needed by task rows to render ordinary HTTP links. The Host
 * registers the project and makes sure the read-only service is listening, so
 * a click is handled by DSH/browser native link navigation with no JS handler.
 */
export async function prepareDetailLinks(root, config, name) {
  let id = null
  try {
    const registration = await registerProject({ root, board: config.store.path, name })
    id = registration.id
  } catch {
    id = await readLocalIdentity(root).catch(() => null)
  }
  if (!id) return { available: false, error: '项目尚未登记，无法生成任务链接' }
  const loaded = await loadRegistry({ home: homeDir() })
  const portInfo = resolveDetailPort({ env: process.env, config: loaded.config })
  try {
    // Fast path for a click/open: a healthy ptask-detail service on the
    // preferred (or previously persisted) port is usable immediately. Do not
    // restart it just because the Host module's cached codeStamp differs from
    // the detached child that loaded newer code from disk — that turned every
    // click into stop/spawn/5s-wait/fallback/error on local junction installs.
    const existing = await probeDetailService(portInfo.port, { timeoutMs: 600 })
    if (existing.state === 'running' && existing.service && existing.service.service === SERVICE_NAME) {
      return {
        available: true,
        origin: `http://${SERVICE_HOST}:${portInfo.port}`,
        projectId: id,
        port: portInfo.port,
        readOnly: true,
        reused: true,
      }
    }
    const ensured = await ensureDetailService(portInfo.port)
    return {
      available: true,
      origin: `http://${SERVICE_HOST}:${ensured.port}`,
      projectId: id,
      port: ensured.port,
      readOnly: true,
    }
  } catch (error) {
    // Keep internal commands/ports out of the user-facing error; the Host
    // passes `error` to the header alert, while `diagnostic` stays for logs.
    return {
      available: false,
      projectId: id,
      port: portInfo.port,
      error: '项目进度服务暂时不可用，请稍后重试；若持续失败，重启 DSH 后再试。',
      diagnostic: error?.message || String(error),
    }
  }
}

export async function detailCommand(parsed, flags) {
  const action = parsed.args[0]
  const rest = parsed.args.slice(1)
  switch (action) {
    case 'serve': return serveCommand(flags)
    case 'status': return detailStatus(flags)
    case 'projects':
    case 'list': return projectsCommand(flags)
    case 'check': return checkCommand(flags)
    case 'remove':
    case 'unregister': return removeCommand(rest, flags)
    case 'link': return linkCommand(rest, flags)
    default:
      throw new TodoError('INVALID', `未知 detail 子命令：${action || '（空）'}。运行 ptask --help 查看可用命令。`)
  }
}
