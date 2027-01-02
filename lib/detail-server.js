/**
 * Loopback-only Node.js detail service.
 *
 * Read routes are fixed; the only lookup inputs are a registry key and a
 * strict task identifier. Per boss approval (route A) the service also exposes
 * two RESTRICTED localhost write endpoints — append one boss-instruction line,
 * and run one guarded task action (unblock) through the same service.act()
 * path the CLI uses. There are no delete or command-execution routes.
 */
import http from 'node:http'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TodoError } from './model.js'
import { loadRegistry, registryEntry, validateProjectEntry, listRegistrations } from './global-config.js'
import { loadDetailView } from './detail-data.js'
import { loadStructureView, STRUCTURE_TARGET_RE } from './detail-structure.js'
import { loadProgressView } from './progress-data.js'
import { pickLang } from './projection-i18n.js'
import { CHARTS_CSS, CHARTS_JS, DETAIL_CSS, DETAIL_HTML, DETAIL_JS } from './detail-page.js'
import { progressCss, progressHtml, progressJs } from './progress-page.js'
import { configFor } from './config.js'
import { act, getState } from './service.js'
import { appendInboxLine } from './boss-inbox.js'
import { buildBranchOverview, makeBranchStore } from './branch-overview.js'

export const SERVICE_NAME = 'ptask-detail'
export const SERVICE_HOST = '127.0.0.1'

/**
 * Fingerprint of the code that serves the detail/progress page (lib + templates).
 * The health endpoint exposes it; startup/upgrade warm-up compares it with the
 * caller's stamp and restarts a process that is still running older code.
 */
export function computeDetailCodeStamp() {
  try {
    const libRoot = path.dirname(fileURLToPath(import.meta.url))
    const repoRoot = path.dirname(libRoot)
    const entries = []
    const walk = (dir, rel) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        const relPath = rel ? `${rel}/${entry.name}` : entry.name
        if (entry.isDirectory()) walk(full, relPath)
        else if (/\.(js|mjs|css|html)$/.test(entry.name)) {
          const stat = statSync(full)
          entries.push(`${relPath}:${stat.size}:${Math.round(stat.mtimeMs)}`)
        }
      }
    }
    walk(libRoot, 'lib')
    walk(path.join(repoRoot, 'templates'), 'templates')
    entries.sort()
    return createHash('sha1').update(entries.join('\n')).digest('hex').slice(0, 16)
  } catch {
    return 'unknown'
  }
}

export const DETAIL_CODE_STAMP = computeDetailCodeStamp()
const TASK_ID_RE = /^T-[0-9]+$/
// R16 route A (boss-approved): the only write surface — localhost-only (enforced
// upstream), same-origin (checked per route), guarded service path for actions.
const WRITE_PATHS = new Set(['/api/boss-instruction', '/api/task-action'])
const PAGE_WRITE_ACTIONS = new Set(['unblock'])

let cachedVersion = null
function serviceVersion() {
  if (cachedVersion) return cachedVersion
  try {
    cachedVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || 'unknown'
  } catch {
    cachedVersion = 'unknown'
  }
  return cachedVersion
}

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
}

const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function isLoopbackHost(hostHeader, port) {
  if (typeof hostHeader !== 'string' || !hostHeader) return false
  let host = hostHeader.trim().toLowerCase()
  if (host.startsWith('[')) return false
  const colon = host.lastIndexOf(':')
  if (colon >= 0) {
    const declared = host.slice(colon + 1)
    if (!/^[0-9]+$/.test(declared) || Number(declared) !== port) return false
    host = host.slice(0, colon)
  }
  return host === '127.0.0.1' || host === 'localhost'
}

function originAllowed(origin, port) {
  if (!origin) return true
  const value = String(origin).toLowerCase()
  return value === `http://127.0.0.1:${port}` || value === `http://localhost:${port}`
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::ffff:127.0.0.1' || address === '::1'
}

function send(req, res, status, headers, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8')
  res.writeHead(status, { ...BASE_HEADERS, ...headers, 'Content-Length': payload.length })
  if (req.method === 'HEAD') res.end()
  else res.end(payload)
}

function sendJson(req, res, status, value, extraHeaders = {}) {
  send(req, res, status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }, JSON.stringify(value))
}

function sendError(req, res, status, code, message, extraHeaders = {}) {
  sendJson(req, res, status, { ok: false, code, message }, extraHeaders)
}

function sendPage(req, res, status, headers, body) {
  send(req, res, status, { 'Content-Security-Policy': PAGE_CSP, ...headers }, body)
}

function invalidProjectId(value) {
  return typeof value !== 'string' || !value || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)
}

async function serveApiDetail(req, res, url, { home }) {
  const ids = url.searchParams.getAll('id')
  if (ids.length === 0 || ids[0] === '') return sendError(req, res, 400, 'MISSING_PROJECT_ID', '缺少项目标识（查询参数 id）。')
  if (ids.length > 1 || invalidProjectId(ids[0])) {
    return sendError(req, res, 400, 'INVALID_PROJECT_ID', '项目标识格式不正确，查询参数 id 只能出现一次。')
  }
  const tasks = url.searchParams.getAll('task')
  if (tasks.length === 0 || tasks[0] === '') return sendError(req, res, 400, 'MISSING_TASK_ID', '缺少完整任务编号（task），例如 T-2233。')
  if (tasks.length > 1 || !TASK_ID_RE.test(tasks[0])) {
    return sendError(req, res, 400, 'INVALID_TASK_ID', '任务编号必须是 T- 开头后接数字的完整编号，例如 T-2233；不会自动改写。')
  }
  const projectId = ids[0]
  const taskId = tasks[0]
  let loaded
  try {
    loaded = await loadRegistry({ home, repair: false })
  } catch (error) {
    return sendError(req, res, 503, 'CONFIG_UNAVAILABLE', '本机全局详情配置无法读取，请运行 ptask doctor 检查。')
  }
  const entry = registryEntry(loaded.config, projectId)
  if (!entry) {
    return sendError(req, res, 404, 'UNKNOWN_PROJECT', '没有找到这个项目标识对应的本机登记。请确认链接完整，或在项目目录重新运行 ptask。')
  }
  const pathState = await validateProjectEntry(entry)
  if (!pathState.valid) {
    return sendError(req, res, 404, 'PROJECT_PATH_INVALID', `项目登记路径已失效：${pathState.reason}。请在项目目录重新运行 ptask 更新登记。`)
  }
  try {
    const detail = await loadDetailView({ ...entry, id: projectId }, taskId, { validated: pathState, lang: pickLang(req.headers['accept-language']) })
    return sendJson(req, res, 200, detail)
  } catch (error) {
    if (error instanceof TodoError && error.code === 'NOT_FOUND') {
      return sendError(req, res, 404, 'TASK_NOT_FOUND', `没有找到任务 ${taskId}。请确认完整任务编号。`)
    }
    if (error && error.code === 'PROJECT_PATH_INVALID') {
      return sendError(req, res, 404, 'PROJECT_PATH_INVALID', `项目登记路径已失效：${error.message}。请在项目目录重新运行 ptask 更新登记。`)
    }
    const message = error && error.message ? String(error.message) : '未知错误'
    return sendError(req, res, 500, 'READ_ERROR', `读取任务数据失败：${message}`)
  }
}

const progressCache = new Map()
const PROGRESS_CACHE_MS = 4000

/** v0.5.3 (T-0578): read-only branch overview incremental cache (process memory). */
const branchStore = makeBranchStore()
const branchCache = new Map()
const BRANCH_CACHE_MS = 4000
/** A background branch recompute older than this is treated as stuck and retried on demand. */
const BRANCH_COMPUTE_STALE_MS = 15000

async function serveApiProgress(req, res, url, { home }) {
  const ids = url.searchParams.getAll('id')
  if (ids.length === 0 || ids[0] === '') return sendError(req, res, 400, 'MISSING_PROJECT_ID', '缺少项目标识（查询参数 id）。')
  if (ids.length > 1 || invalidProjectId(ids[0])) {
    return sendError(req, res, 400, 'INVALID_PROJECT_ID', '项目标识格式不正确，查询参数 id 只能出现一次。')
  }
  const projectId = ids[0]
  let loaded
  try {
    loaded = await loadRegistry({ home, repair: false })
  } catch {
    return sendError(req, res, 503, 'CONFIG_UNAVAILABLE', '本机全局进度配置无法读取，请运行 ptask doctor 检查。')
  }
  const entry = registryEntry(loaded.config, projectId)
  if (!entry) return sendError(req, res, 404, 'UNKNOWN_PROJECT', '没有找到这个项目标识对应的本机登记。请确认链接完整，或在项目目录重新运行 ptask。')
  const pathState = await validateProjectEntry(entry)
  if (!pathState.valid) {
    return sendError(req, res, 404, 'PROJECT_PATH_INVALID', `项目登记路径已失效：${pathState.reason}。请在项目目录重新运行 ptask 更新登记。`)
  }
  const lang = pickLang(req.headers['accept-language'])
  const cacheKey = projectId + '|' + lang
  const cached = progressCache.get(cacheKey)
  if (cached && Date.now() - cached.at < PROGRESS_CACHE_MS) return sendJson(req, res, 200, cached.view)
  try {
    const progress = await loadProgressView({ ...entry, id: projectId }, { validated: pathState, lang })
    progressCache.set(cacheKey, { at: Date.now(), view: progress })
    return sendJson(req, res, 200, progress)
  } catch (error) {
    const message = error && error.message ? String(error.message) : '未知错误'
    return sendError(req, res, 500, 'READ_ERROR', `读取项目进度失败：${message}`)
  }
}

/** v0.5.3 (T-0578/T-0581): read-only branch overview, stale-while-revalidate.
 *  Fresh cache answers immediately; a stale cache answers immediately while a
 *  background recompute refreshes it; a cold start answers with a pending shell
 *  immediately while the compute runs in the background (client polls for the
 *  filled view). Requests never block on the projection. */
async function computeBranchView(projectId, home, onStage = () => {}) {
  onStage('resolve-root')
  const pathState = await resolveProjectRoot(home, projectId)
  if (pathState.error) throw new Error(pathState.message)
  onStage('config')
  const config = await configFor(pathState.root)
  onStage('state')
  const state = await getState(pathState.root, config)
  const tasks = [...((state && state.board && state.board.tasks) || []), ...((state && state.archived && state.archived.tasks) || [])]
  onStage('branch-build')
  const view = await buildBranchOverview(pathState.root, tasks, branchStore, {
    pendingVersions: ((state && state.versions) || []).filter((v) => v && v.status && v.status !== 'released').map((v) => v.code || v.id || '').filter(Boolean),
  })
  onStage('done')
  return view
}

function pendingBranchView() {
  return {
    available: true,
    pending: true,
    computedAt: new Date().toISOString(),
    pendingVersions: [],
    repos: [],
    main: null,
    branches: [],
    unlandedTasks: [],
    commitWithoutTask: [],
    taskLinks: [],
    ambiguousTasks: [],
    unmatchedTaskIds: [],
  }
}

function revalidateBranch(projectId, home, entry) {
  entry.computing = true
  entry.error = null
  entry.stage = 'start'
  entry.stageAt = Date.now()
  computeBranchView(projectId, home, (stage) => { entry.stage = stage; entry.stageAt = Date.now() })
    .then((view) => {
      entry.view = view
      entry.at = Date.now()
      entry.error = null
    })
    .catch((error) => {
      entry.error = error && error.message ? error.message : String(error)
    })
    .then(() => {
      entry.computing = false
    })
}

async function serveApiBranches(req, res, url, { home }) {
  const ids = url.searchParams.getAll('id')
  if (ids.length === 0 || ids[0] === '') return sendError(req, res, 400, 'MISSING_PROJECT_ID', '缺少项目标识（查询参数 id）。')
  if (ids.length > 1 || invalidProjectId(ids[0])) {
    return sendError(req, res, 400, 'INVALID_PROJECT_ID', '项目标识格式不正确，查询参数 id 只能出现一次。')
  }
  const projectId = ids[0]
  // Validate the registry before any background work so unknown ids 404 fast.
  const pathState = await resolveProjectRoot(home, projectId)
  if (pathState.error) return sendError(req, res, pathState.status, pathState.code, pathState.message)
  let entry = branchCache.get(projectId)
  if (!entry) {
    entry = { view: null, at: 0, computing: false }
    branchCache.set(projectId, entry)
  }
  if (entry.view && Date.now() - entry.at < BRANCH_CACHE_MS) return sendJson(req, res, 200, entry.view)
  const stuckCompute = entry.computing && entry.stageAt && Date.now() - entry.stageAt > BRANCH_COMPUTE_STALE_MS
  if (!entry.computing || stuckCompute) revalidateBranch(projectId, home, entry)
  if (entry.view) return sendJson(req, res, 200, { ...entry.view, stale: true })
  const pending = pendingBranchView()
  if (entry.error) pending.reason = entry.error
  if (entry.stage) {
    pending.stage = entry.stage
    pending.stageAgeMs = Date.now() - (entry.stageAt || Date.now())
  }
  return sendJson(req, res, 200, pending)
}

/** Read-only list of registered projects for the progress page selector. */
async function serveApiProjects(req, res, { home }) {
  try {
    const { projects } = await listRegistrations({ home })
    return sendJson(req, res, 200, {
      ok: true,
      projects: projects.map((entry) => ({ id: entry.id, name: entry.name || entry.id, valid: entry.valid !== false })),
    })
  } catch {
    return sendError(req, res, 503, 'CONFIG_UNAVAILABLE', '本机全局项目列表无法读取，请运行 ptask doctor 检查。')
  }
}

/**
 * Project/milestone pages share one strict read-only projection.
 * `target` is an exact grammar, never a path or free-form ID.
 */
async function serveApiStructure(req, res, url, { home }) {
  const ids = url.searchParams.getAll('id')
  if (ids.length === 0 || ids[0] === '') return sendError(req, res, 400, 'MISSING_PROJECT_ID', '缺少项目标识（查询参数 id）。')
  if (ids.length > 1 || invalidProjectId(ids[0])) {
    return sendError(req, res, 400, 'INVALID_PROJECT_ID', '项目标识格式不正确，查询参数 id 只能出现一次。')
  }
  const targets = url.searchParams.getAll('target')
  if (targets.length === 0 || targets[0] === '') return sendError(req, res, 400, 'MISSING_TARGET', '缺少要查看的项目结构（target），例如 overview 或 M-0001。')
  if (targets.length > 1 || !STRUCTURE_TARGET_RE.test(targets[0])) {
    return sendError(req, res, 400, 'INVALID_TARGET', '页面目标格式不正确；仅支持 overview 和 M-编号（或 M-default），不会自动改写。')
  }
  const projectId = ids[0]
  const target = targets[0]
  let loaded
  try {
    loaded = await loadRegistry({ home, repair: false })
  } catch {
    return sendError(req, res, 503, 'CONFIG_UNAVAILABLE', '本机全局详情配置无法读取，请运行 ptask doctor 检查。')
  }
  const entry = registryEntry(loaded.config, projectId)
  if (!entry) {
    return sendError(req, res, 404, 'UNKNOWN_PROJECT', '没有找到这个项目标识对应的本机登记。请确认链接完整，或在项目目录重新运行 ptask。')
  }
  const pathState = await validateProjectEntry(entry)
  if (!pathState.valid) {
    return sendError(req, res, 404, 'PROJECT_PATH_INVALID', `项目登记路径已失效：${pathState.reason}。请在项目目录重新运行 ptask 更新登记。`)
  }
  try {
    const structure = await loadStructureView({ ...entry, id: projectId }, target, { validated: pathState, lang: pickLang(req.headers['accept-language']) })
    return sendJson(req, res, 200, structure)
  } catch (error) {
    if (error && error.code === 'MILESTONE_NOT_FOUND') {
      return sendError(req, res, 404, 'MILESTONE_NOT_FOUND', `没有找到里程碑 ${target === 'M-default' ? '默认' : target}。请确认完整编号或从项目总览进入。`)
    }
    if (error && error.code === 'INVALID_TARGET') {
      return sendError(req, res, 400, 'INVALID_TARGET', '页面目标格式不正确；仅支持 overview 和 M-编号（或 M-default）。')
    }
    if (error && error.code === 'PROJECT_PATH_INVALID') {
      return sendError(req, res, 404, 'PROJECT_PATH_INVALID', `项目登记路径已失效：${error.message}。请在项目目录重新运行 ptask 更新登记。`)
    }
    const message = error && error.message ? String(error.message) : '未知错误'
    return sendError(req, res, 500, 'READ_ERROR', `读取项目结构失败：${message}`)
  }
}

/** Read a small JSON request body (capped), for the restricted write routes. */
function readJsonBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new TodoError('INVALID', '请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {})
      } catch {
        reject(new TodoError('INVALID', '请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** Resolve a registry project id to its on-disk root (same as the read endpoints). */
async function resolveProjectRoot(home, projectId) {
  const loaded = await loadRegistry({ home })
  const entry = registryEntry(loaded.config, projectId)
  if (!entry) return { error: true, status: 404, code: 'UNKNOWN_PROJECT', message: '没有找到这个项目标识对应的本机登记。' }
  const pathState = await validateProjectEntry(entry)
  if (!pathState.valid) return { error: true, status: 404, code: 'PROJECT_PATH_INVALID', message: `项目登记路径已失效：${pathState.reason}。` }
  return { root: pathState.root }
}

function writeErrorStatus(error) {
  const code = error?.code
  if (code === 'NOT_FOUND') return 404
  if (code === 'SESSION_HELD' || code === 'CONFLICT') return 409
  if (code === 'INVALID' || code === 'NOT_READY') return 400
  return 500
}

/** R16 route A: append one boss-instruction line (no ledger mutation). */
async function servePostBossInstruction(req, res, url, { home }) {
  const body = await readJsonBody(req)
  const projectId = String(body.projectId ?? url.searchParams.get('id') ?? '')
  if (!projectId) return sendError(req, res, 400, 'MISSING_PROJECT_ID', '缺少项目标识（id）。')
  const pathState = await resolveProjectRoot(home, projectId)
  if (pathState.error) return sendError(req, res, pathState.status, pathState.code, pathState.message)
  try {
    const result = appendInboxLine(pathState.root, body.text)
    // T-0380 (R19): the inbox projection is part of the progress view — drop
    // the cached projection so the page's next poll (≤3s) shows the new line
    // instead of waiting out the read-throttle TTL.
    progressCache.clear()
    return sendJson(req, res, 200, { ok: true, action: 'boss_instruction', file: result.file, text: result.text })
  } catch (error) {
    if (error instanceof TodoError) return sendError(req, res, writeErrorStatus(error), error.code, error.message)
    throw error
  }
}

/**
 * R16 route A: run ONE guarded task action (only `unblock`, the boss
 * quick-authorizing a blocked task) through the same service.act() path the
 * CLI uses, so session guards / history / atomicity still apply. Actor is
 * recorded as the progress-page write, not a human CLI user.
 */
async function servePostTaskAction(req, res, url, { home }) {
  const body = await readJsonBody(req)
  const projectId = String(body.projectId ?? url.searchParams.get('id') ?? '')
  const id = String(body.id ?? '')
  const action = String(body.action ?? '')
  if (!projectId) return sendError(req, res, 400, 'MISSING_PROJECT_ID', '缺少项目标识（id）。')
  if (!TASK_ID_RE.test(id)) return sendError(req, res, 400, 'INVALID_TASK_ID', '任务编号必须是 T- 开头后接数字的完整编号。')
  if (!PAGE_WRITE_ACTIONS.has(action)) return sendError(req, res, 400, 'INVALID_ACTION', `页面写接口仅支持动作：${[...PAGE_WRITE_ACTIONS].join('、')}。`)
  const pathState = await resolveProjectRoot(home, projectId)
  if (pathState.error) return sendError(req, res, pathState.status, pathState.code, pathState.message)
  const config = configFor(pathState.root, {})
  const by = 'boss-progress-page'
  try {
    const result = await act(pathState.root, config, { action, id, by, reason: '老板在进度页快捷授权', person: by }, by, { cwd: pathState.root })
    // T-0380 (R19): the board changed — drop the cached projection so the
    // page's next poll (≤3s) reflects the action immediately.
    progressCache.clear()
    return sendJson(req, res, 200, { ok: true, action: 'task_action', taskId: id, taskAction: action, result })
  } catch (error) {
    if (error instanceof TodoError) return sendError(req, res, writeErrorStatus(error), error.code, error.message)
    throw error
  }
}

async function handleRequest(req, res, options) {
  const { home, port, host = SERVICE_HOST, codeStamp = DETAIL_CODE_STAMP } = options
  try {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      return sendError(req, res, 403, 'FORBIDDEN', '仅允许本机访问。')
    }
    if (!isLoopbackHost(req.headers.host, port)) {
      return sendError(req, res, 403, 'FORBIDDEN', '请求的 Host 不是本机回环地址。')
    }
    const method = req.method || 'GET'
    let url
    try {
      url = new URL(req.url || '/', `http://${host}:${port}`)
    } catch {
      return sendError(req, res, 400, 'BAD_REQUEST', '请求地址无法解析。')
    }
    const isWritePath = WRITE_PATHS.has(url.pathname)
    if (isWritePath) {
      // The write paths exist only for POST; any other method is a 405, not a 404.
      if (method !== 'POST') {
        return sendError(req, res, 405, 'METHOD_NOT_ALLOWED', '该写入接口仅支持 POST。', { Allow: 'POST' })
      }
    } else if (method !== 'GET' && method !== 'HEAD') {
      // Read paths support only GET/HEAD; keep the historical Allow value (ASCII).
      return sendError(req, res, 405, 'METHOD_NOT_ALLOWED', '详情服务只读，仅支持 GET 和 HEAD。', { Allow: 'GET, HEAD' })
    }
    const isWrite = isWritePath
    if (!originAllowed(req.headers.origin, port)) {
      return sendError(req, res, 403, 'FORBIDDEN', '不接受来自其他来源的跨源请求。')
    }
    if (url.pathname === '/detail' || url.pathname === '/detail/') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8' }, DETAIL_HTML)
    }
    if (url.pathname === '/assets/detail.css') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/css; charset=utf-8' }, DETAIL_CSS)
    }
    if (url.pathname === '/assets/detail.js') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }, DETAIL_JS)
    }
    if (url.pathname === '/progress' || url.pathname === '/progress/') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8' }, progressHtml())
    }
    if (url.pathname === '/assets/progress.css') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/css; charset=utf-8' }, progressCss())
    }
    if (url.pathname === '/assets/progress.js') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }, progressJs())
    }
    // Additive: shared chart primitives (used by the progress charts view and the detail overview charts).
    if (url.pathname === '/assets/charts.shared.css') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/css; charset=utf-8' }, CHARTS_CSS)
    }
    if (url.pathname === '/assets/charts.shared.js') {
      return sendPage(req, res, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }, CHARTS_JS)
    }
    if (url.pathname === '/api/health') {
      return sendJson(req, res, 200, {
        ok: true,
        service: SERVICE_NAME,
        version: serviceVersion(),
        pid: process.pid,
        host: SERVICE_HOST,
        port,
        codeStamp,
        readOnly: false,
        restrictedWrites: [...WRITE_PATHS],
      })
    }
    if (url.pathname === '/api/detail') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(req, res, 403, 'FORBIDDEN', '不接受跨站读取本机任务详情。')
      }
      return await serveApiDetail(req, res, url, { home })
    }
    if (url.pathname === '/api/structure') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(req, res, 403, 'FORBIDDEN', '不接受跨站读取本机项目结构。')
      }
      return await serveApiStructure(req, res, url, { home })
    }
    if (url.pathname === '/api/progress') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(req, res, 403, 'FORBIDDEN', '不接受跨站读取本机项目进度。')
      }
      return await serveApiProgress(req, res, url, { home })
    }
    if (url.pathname === '/api/branches') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(req, res, 403, 'FORBIDDEN', '不接受跨站读取本机分支视图。')
      }
      return await serveApiBranches(req, res, url, { home })
    }
    if (url.pathname === '/api/projects') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(req, res, 403, 'FORBIDDEN', '不接受跨站读取本机项目列表。')
      }
      return await serveApiProjects(req, res, { home })
    }
    if (isWrite && url.pathname === '/api/boss-instruction') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(req, res, 403, 'FORBIDDEN', '不接受跨站写入本机老板指令。')
      }
      return await servePostBossInstruction(req, res, url, { home })
    }
    if (isWrite && url.pathname === '/api/task-action') {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(req, res, 403, 'FORBIDDEN', '不接受跨站执行本机任务操作。')
      }
      return await servePostTaskAction(req, res, url, { home })
    }
    return sendError(req, res, 404, 'NOT_FOUND', '没有这个页面或接口。')
  } catch (error) {
    if (!res.headersSent) {
      return sendError(req, res, 500, 'INTERNAL_ERROR', '详情服务处理请求时发生内部错误。')
    }
    res.destroy()
  }
}

/**
 * Start the loopback-only service. Rejects with a clear CONFLICT error when
 * the chosen port is occupied; it never silently picks another port.
 */
export async function startDetailServer({ home = os.homedir(), port, host = SERVICE_HOST, codeStamp = DETAIL_CODE_STAMP } = {}) {
  const server = http.createServer((req, res) => { void handleRequest(req, res, { home, port: actualPort, host, codeStamp }) })
  let actualPort = port
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
  })
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening)
      if (error.code === 'EADDRINUSE') {
        reject(new TodoError('CONFLICT', `端口 ${port} 已被占用，详情服务未启动。请用 --port 修改端口（1024–65535），或设置环境变量 PTASK_PORT / 全局配置 port；不会静默更换端口。`))
      } else if (error.code === 'EACCES') {
        reject(new TodoError('IO_ERROR', `没有权限监听 127.0.0.1:${port}，详情服务未启动。请改用 1024–65535 范围内的端口。`))
      } else {
        reject(error)
      }
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    try {
      server.listen({ host: SERVICE_HOST, port })
    } catch (error) {
      onError(error)
    }
  })
  const address = server.address()
  actualPort = address && typeof address === 'object' ? address.port : port
  server.on('error', () => {})
  return {
    server,
    host: SERVICE_HOST,
    port: actualPort,
    origin: `http://${SERVICE_HOST}:${actualPort}`,
    codeStamp,
    close: () => new Promise((resolve) => {
      // server.close() only fires once every connection ends; a keep-alive
      // client (e.g. an open browser tab) would hang shutdown forever.
      // Idle connections are safe to drop — in-flight requests still finish.
      try { server.closeIdleConnections?.() } catch { /* node <18.2 or none open */ }
      server.close(() => resolve())
    }),
  }
}

/** Probe whether a local detail service is listening on a local port. */
export function probeDetailService(port, { host = SERVICE_HOST, timeoutMs = 1000 } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let request
    try {
      request = http.get(
        { host, port, path: '/api/health', timeout: timeoutMs, headers: { Host: `${host}:${port}`, Accept: 'application/json' } },
        (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk) => {
            if (body.length < 16_384) body += chunk
          })
          response.on('end', () => {
            let data = null
            try { data = JSON.parse(body) } catch { data = null }
            if (response.statusCode === 200 && data && data.ok === true && data.service === SERVICE_NAME) {
              finish({ state: 'running', service: data })
            } else {
              finish({ state: 'occupied', statusCode: response.statusCode || 0, detail: '该端口由其他程序响应' })
            }
          })
        },
      )
    } catch (error) {
      finish({ state: 'error', code: error.code || 'ERROR', detail: error.message })
      return
    }
    request.on('timeout', () => {
      const error = new Error('端口健康检查超时')
      error.code = 'PROBE_TIMEOUT'
      request.destroy(error)
    })
    request.on('error', (error) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') finish({ state: 'closed' })
      else if (error.code === 'PROBE_TIMEOUT') finish({ state: 'occupied', detail: '端口健康检查超时，可能被其他程序占用' })
      else finish({ state: 'error', code: error.code || 'ERROR', detail: error.message })
    })
  })
}

/** Wait briefly for a freshly started/detached service to become healthy. */
export async function waitForDetailService(port, { timeoutMs = 4500, intervalMs = 70 } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const result = await probeDetailService(port, { timeoutMs: Math.min(1000, Math.max(200, deadline - Date.now())) })
    if (result.state === 'running') return result
    if (result.state === 'occupied') return result
    if (Date.now() >= deadline) return result
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
