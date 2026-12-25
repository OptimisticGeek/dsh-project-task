/** CLI surface for the local detail service, registry and direct HTTP task links. */
import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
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
  validateProjectEntry,
} from '../global-config.js'
import { startDetailServer, probeDetailService, waitForDetailService, SERVICE_HOST, SERVICE_NAME } from '../detail-server.js'
import { loadDetailView, markdownLabel } from '../detail-data.js'
import { resolveRoot } from './context.mjs'
import { bool, one } from './args.mjs'
import { write, writeJson, EXIT } from './output.mjs'

const TASK_ID_RE = /^T-[0-9]+$/
const CLI_ENTRY = fileURLToPath(new URL('../../bin/ptask.mjs', import.meta.url))

function notice(warning) {
  if (warning) process.stderr.write(`⚠ ${warning}\n`)
}

function flagPort(flags) {
  if (!Object.hasOwn(flags, 'port')) return undefined
  return one(flags.port)
}

async function serveCommand(flags) {
  const home = homeDir()
  const loaded = await loadRegistry({ home })
  notice(loaded.warning)
  const portInfo = resolveDetailPort({ flag: flagPort(flags), env: process.env, config: loaded.config })
const started = await startDetailServer({ home, port: portInfo.port, gitRefresh: true })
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
      warning: loaded.warning || undefined,
    })
  } else {
    write(
      [
        `任务详情服务已启动：${started.origin}/detail`,
        `监听 ${SERVICE_HOST}:${started.port}（仅本机、只读；端口来源：${portInfo.label}）`,
        `地址规则：${started.origin}/detail?id=项目标识#完整任务编号`,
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
    } else if (probe.state === 'closed') {
      lines.push('详情服务：未运行')
      lines.push(`本机地址：${url}`)
      lines.push(`监听：${SERVICE_HOST}:${portInfo.port} · 端口来源：${portInfo.label}`)
      lines.push('启动：ptask detail serve')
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
  lines.push('移动路径后请在项目目录重新运行 ptask 自动更新；只移除索引：ptask detail remove <项目标识>')
  write(lines.join('\n'))
}

async function removeCommand(rest, flags) {
  const id = rest[0]
  if (!id) throw new TodoError('INVALID', 'remove 需要项目标识，例如 ptask detail remove <项目标识>')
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
  // In the DSH Desktop Host process.execPath is the Electron shell. The env
  // flag makes that executable act as Node for the detached CLI server; plain
  // Node CLIs simply ignore it.
  const env = process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env
  const child = spawn(process.execPath, [CLI_ENTRY, 'detail', 'serve', '--port', String(port)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  })
  child.on('error', () => {})
  child.unref()
}

/**
 * Best-effort warm-up used after any successful project command. It only
 * probes and, when the port is closed, starts the detached server; it never
 * waits for readiness, so a slow or failing start cannot hold up the command.
 * `detail link` remains the synchronous path that reports actionable errors.
 */
export async function warmDetailService({ home = homeDir(), env = process.env } = {}) {
  if (env && env.PTASK_DETAIL_AUTOSTART === '0') return { state: 'disabled', started: false }
  const loaded = await loadRegistry({ home })
  const portInfo = resolveDetailPort({ env, config: loaded.config })
  const initial = await probeDetailService(portInfo.port, { timeoutMs: 300 })
  if (initial.state === 'running') return { state: 'running', started: false, port: portInfo.port }
  if (initial.state === 'occupied' || initial.state === 'error') {
    return { state: initial.state, started: false, port: portInfo.port }
  }
  spawnDetailService(portInfo.port)
  return { state: 'starting', started: true, port: portInfo.port }
}

/** Make sure a real detail service answers on port; start it detached when needed. */
export async function ensureDetailService(port) {
  const initial = await probeDetailService(port)
  if (initial.state === 'running') return { probe: initial, started: false }
  if (initial.state === 'occupied' || initial.state === 'error') {
    throw new TodoError('CONFLICT', `详情服务无法使用端口 ${port}：${initial.detail || '端口被其他程序占用'}。请用 --port 修改端口，或修改全局配置 port。`)
  }
  spawnDetailService(port)
  const waited = await waitForDetailService(port, { timeoutMs: 5000 })
  if (waited.state === 'running') return { probe: waited, started: true }
  if (waited.state === 'occupied') {
    throw new TodoError('CONFLICT', `详情服务无法使用端口 ${port}：端口被其他程序占用。请用 --port 修改端口，或修改全局配置 port。`)
  }
  throw new TodoError('IO_ERROR', `详情服务未能在 127.0.0.1:${port} 启动。可手动运行 ptask detail serve --port ${port} 查看错误。`)
}

function samePath(left, right) {
  const a = path.resolve(String(left || ''))
  const b = path.resolve(String(right || ''))
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

async function linkCommand(rest, flags) {
  const taskId = rest[0]
  if (!taskId) throw new TodoError('INVALID', 'link 需要任务编号，例如 ptask detail link T-0007 --markdown')
  if (!TASK_ID_RE.test(taskId)) throw new TodoError('INVALID', '任务编号必须是 T- 开头后接数字的完整编号，例如 T-0007；不会自动纠正。')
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
  let detail
  try {
    detail = await loadDetailView({ ...entry, id }, taskId, { validated: pathState })
  } catch (error) {
    if (error instanceof TodoError && error.code === 'NOT_FOUND') throw new TodoError('NOT_FOUND', `没有找到任务 ${taskId}。`)
    throw error
  }
  if (Object.hasOwn(flags, 'protocol')) {
    throw new TodoError('INVALID', '--protocol 已移除；任务详情只提供直达本机 HTTP 链接。')
  }
  const portInfo = resolveDetailPort({ flag: flagPort(flags), env: process.env, config: loaded.config })
  const ensured = await ensureDetailService(portInfo.port)
  const serviceStarted = ensured.started
  const url = `http://127.0.0.1:${portInfo.port}/detail?id=${encodeURIComponent(id)}#${taskId}`
  const format = 'http'
  const markdown = `[${markdownLabel(detail)}](${url})`
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'detail_link',
      url,
      markdown,
      format,
      port: portInfo.port,
      serviceStarted,
      project: { id, name: detail.project.name },
      task: { id: detail.task.id, title: detail.task.title },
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
    await ensureDetailService(portInfo.port)
    return {
      available: true,
      origin: `http://${SERVICE_HOST}:${portInfo.port}`,
      projectId: id,
      port: portInfo.port,
      readOnly: true,
    }
  } catch (error) {
    return { available: false, projectId: id, port: portInfo.port, error: error?.message || String(error) }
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
      throw new TodoError('INVALID', `未知 detail 子命令：${action || '（空）'}。运行 ptask detail --help 查看可用命令。`)
  }
}
