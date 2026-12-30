/**
 * Browser-facing API for the read-only task view and plugin settings. Only
 * selected by sessionId; the project root is resolved on the Host. Task
 * mutations belong to the `ptask` CLI; POST is limited to settings and backups.
 *
 * Two carriers serve the same handler:
 * - `registerConnectionRoutes` mounts exact routes on DSH's shared `/api`
 *   Fetch channel. Both the Web carrier and a shell-owned carrier (the
 *   desktop `dsh-app://` window) dispatch that channel, so this is the
 *   portable read-only path and needs no port or origin check.
 * - `registerHttp` keeps the legacy `webServer` prefix route for hosts that
 *   predate the connection Fetch registry and for already-cached pages.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { getState, getTask, reclaimStaleTasks } from './service.js'
import { resolveProjectRoot, sessionCwdOf } from './project.js'
import { resolveActor } from './actor.js'
import { exportData } from './transfer.js'
import { BUILTIN_TEMPLATES } from './html-report.js'
import { TodoError, fail } from './model.js'
import {
  configuredUsernames,
  getGlobalUsername,
  listProjectRecords,
  projectRecordById,
  projectRecordByKey,
  projectKey,
  setGlobalUsername,
  setProjectUsernameById,
} from './database.js'
import { exportSnapshot, importSnapshotText } from './snapshot.js'
import { prepareDetailLinks } from './cli/detail.mjs'
import { policyPath, projectPolicy, saveTaskModeSettings } from './leader-policy.js'
import {
  bundledVersionNotesPrompt,
  resetStoredVersionPrompt,
  resolveVersionNotesPrompt,
  saveStoredVersionPrompt,
} from './version-notes.js'
import { progressActivity } from './progress-activity.js'
import { storeFor } from './store.js'
import { DEFAULT_HOT_VERSIONS, MAX_HOT_VERSIONS, readHotVersionCount, writeHotVersionCount } from './index/hot-set.js'
import { DocIndex } from './index/sync.js'
import { defaultIndexDbPath, indexExists } from './index/db.js'
import { SKILL_NAME, SKILL_SOURCE, SKILL_VERSION, installSkills, skillStatus } from './skills-install.js'

const SESSION_QUERY = 'sessionId'
/** Shared DSH channel dispatched by every carrier; plugin routes sit below it. */
export const API_CHANNEL = '/api'

export function registerHttp(ctx, configOf, prefix) {
  const handler = createHandler(ctx, configOf, prefix)
  return ctx.webServer.register({ kind: 'prefix', path: prefix, handler })
}

/** Exact endpoints exposed on the shared channel. */
const CONNECTION_ROUTES = [
  ['/health', ['GET']],
  ['/sessions/alive', ['GET']],
  ['/state', ['GET']],
  ['/progress-watch', ['GET']],
  ['/session-badges', ['GET']],
  ['/task', ['GET']],
  ['/export', ['GET']],
  ['/settings', ['GET']],
  ['/settings/username', ['POST']],
  ['/settings/import', ['POST']],
  ['/settings/export', ['GET']],
  ['/settings/task-mode', ['GET', 'POST']],
  ['/settings/version-prompt', ['GET', 'POST']],
  ['/settings/hot-versions', ['GET', 'POST']],
  ['/settings/skills', ['GET']],
  ['/settings/skills/install', ['POST']],
]

/**
 * Mount the API on the shared `/api` Fetch channel so one code path works in a
 * browser tab (Web carrier) and in the desktop `dsh-app://` window (shell-owned
 * carrier), without depending on `webServer` or a port.
 * @param {object} ctx - plugin context carrying `connection`.
 * @param {(root: string) => object} configOf - per-project config resolver.
 * @param {string} prefix - legacy path prefix, now mounted below {@link API_CHANNEL}.
 * @returns {() => void} disposer for every route registered here.
 */
export function registerConnectionRoutes(ctx, configOf, prefix) {
  const handler = createHandler(ctx, configOf, prefix)
  const disposers = CONNECTION_ROUTES.map(([suffix, methods]) =>
    ctx.connection.fetch.register({
      path: `${API_CHANNEL}${prefix}${suffix}`,
      methods,
      requestBody: 'buffered',
      fetch: (request) => serveFetch(handler, prefix, suffix, request),
    }),
  )
  return () => {
    for (const dispose of disposers) {
      try {
        Promise.resolve(dispose()).catch(() => {})
      } catch {
        /* already disposed with the plugin context */
      }
    }
  }
}

/** Headers a Fetch response may carry from the shared handler. */
const RESPONSE_HEADERS = ['content-type', 'content-length', 'cache-control', 'content-disposition']

/** Adapt one Fetch request onto the existing node-style handler. */
async function serveFetch(handler, prefix, suffix, request) {
  const url = new URL(request.url, 'http://localhost')
  try {
    const body = request.method === 'GET' || request.method === 'HEAD' ? null : Buffer.from(await request.arrayBuffer())
    const result = await callNodeHandler(handler, {
      method: request.method,
      url: `${prefix}${suffix}${url.search}`,
      headers: {
        ...Object.fromEntries(request.headers),
        'x-dsh-project-task-client': '1',
      },
      body,
    })
    const headers = Object.fromEntries(
      RESPONSE_HEADERS.filter((name) => result.headers[name] !== undefined).map((name) => [name, String(result.headers[name])]),
    )
    return new Response(result.body, { status: result.status, headers })
  } catch (error) {
    return Response.json({ ok: false, code: 'IO_ERROR', message: error?.message || String(error) }, { status: 500 })
  }
}

/** Run the node-style handler with an in-memory request/response pair. */
function callNodeHandler(handler, { method, url, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = new Readable({ read() {} })
    req.method = method
    req.url = url
    req.headers = headers
    req.socket = { remoteAddress: '127.0.0.1' }
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value
      },
      end(chunk) {
        const payload = chunk === undefined ? '' : chunk
        resolve({
          status: this.statusCode,
          headers: this.headers,
          body: Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8'),
        })
      },
    }
    if (body && body.length) req.push(body)
    req.push(null)
    Promise.resolve(handler(req, res)).catch(reject)
  })
}

function isLoopback(req) {
  const address = req.socket && req.socket.remoteAddress
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function sendAttachment(res, { filename, contentType, data }) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
  res.statusCode = 200
  res.setHeader('content-type', contentType || 'application/octet-stream')
  res.setHeader('content-disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', buffer.length)
  res.end(buffer)
}

function resolveAgent(ctx, sessionId) {
  const agents = ctx.get('agents')
  if (!agents) {
    // The route is registered even without the session services: say why the
    // page cannot resolve a project instead of answering a bare 404 later.
    throw new TodoError(
      'NO_PROJECT',
      'Host 半边未就绪：agents 服务不可用（插件不在负责页面的进程/上下文里加载，或宿主仍在启动）；重启 DSH 后重试',
    )
  }
  if (!sessionId) throw new TodoError('NO_PROJECT', '缺少 sessionId')
  const agent = agents.get(sessionId)
  if (!agent) throw new TodoError('NO_PROJECT', '该会话未在运行，无法解析项目')
  return agent
}

/** Host-side diagnostics for the Web half; safe to call from any request. */
function hostHealth(ctx, prefix) {
  return {
    ok: true,
    version: pluginVersion(),
    prefix,
    services: {
      webServer: Boolean(ctx.get('webServer')),
      agents: Boolean(ctx.get('agents')),
      workingDirectory: Boolean(ctx.get('workingDirectory')),
    },
    hint:
      !ctx.get('agents')
        ? 'Host 半边缺少 agents 服务：待办页无法解析会话；重启 DSH 并确认插件行在 profile 的 dsh.profile.bundles 中'
        : !ctx.get('workingDirectory')
          ? 'workingDirectory 服务缺失，已回退到会话头记录的目录；如目录不对，请在会话里重新打开项目目录'
          : '',
  }
}

/** Plugin package version, for the health reply; '' when unreadable. */
function pluginVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || ''
  } catch {
    return ''
  }
}

/** Session working directory used to resolve the completion git version. */
function sessionCwd(ctx, agent) {
  return sessionCwdOf(ctx, agent.session)
}

const MAX_BODY_BYTES = 32 * 1024 * 1024

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) fail('INVALID', '请求内容超过 32 MiB 上限')
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID', '请求内容必须是 JSON 对象')
    return value
  } catch (error) {
    if (error instanceof TodoError) throw error
    fail('INVALID', `请求内容不是合法 JSON：${error.message}`)
  }
}

function isDirectoryPath(value) {
  try {
    return statSync(value).isDirectory()
  } catch {
    return false
  }
}

/** True when the project carries real ptask data, not just an auto-registration. */
function hasTaskProjectMarker(root) {
  return ['config.json', 'tasks.json', '_index'].some((name) => existsSync(path.join(root, 'docs', 'ptask', name)))
}

function hasProjectSkillDir(root) {
  return isDirectoryPath(path.join(root, '.agents', 'skills'))
}

function projectPreference(record) {
  if (!record || !isDirectoryPath(record.root)) return -1
  let score = 1
  if (hasTaskProjectMarker(record.root)) score += 4
  if (hasProjectSkillDir(record.root)) score += 2
  return score
}

/**
 * Registered projects shown in settings. Prefer initialized task projects;
 * when none carry a marker (isolated test fixtures), keep existing roots.
 */
function settingsProjectRecords() {
  const existing = listProjectRecords().filter((record) => projectPreference(record) >= 0)
  const initialized = existing.filter((record) => hasTaskProjectMarker(record.root))
  return initialized.length ? initialized : existing
}

/**
 * Resolve the settings project: honor an explicit existing project, otherwise
 * prefer an initialized task project over stale auto-registrations.
 */
function selectSettingsProject(projectId, records = settingsProjectRecords()) {
  const requested = projectRecordById(projectId)
  if (requested && isDirectoryPath(requested.root)) return requested
  const ranked = records
    .map((record, index) => ({ record, index, score: projectPreference(record) }))
    .filter((entry) => entry.score >= 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
  return ranked[0] ? ranked[0].record : null
}

function settingsView(selectedId) {
  const globalUsername = getGlobalUsername()
  const projects = settingsProjectRecords().map((project) => ({
    id: project.id,
    name: project.name,
    username: project.username,
    effectiveUsername: project.username || globalUsername,
    activeCount: project.activeCount,
    archiveCount: project.archiveCount,
    updatedAt: project.updatedAt,
  }))
  const selected = selectSettingsProject(selectedId)
  if (selected && !projects.some((project) => project.id === selected.id)) {
    const full = listProjectRecords().find((record) => record.id === selected.id) || selected
    projects.unshift({
      id: full.id,
      name: full.name,
      username: full.username,
      effectiveUsername: full.username || globalUsername,
      activeCount: full.activeCount,
      archiveCount: full.archiveCount,
      updatedAt: full.updatedAt,
    })
  }
  return { ok: true, globalUsername, projects, selectedProjectId: selected ? selected.id : null }
}

/**
 * Read-only, content-free task counters for requested live sessions. Only
 * sessions whose project has at least one task are returned; no task text,
 * project path or write operation leaves the Host. Several sessions of the
 * same project share one board read.
 */
async function sessionBadgeSummaries(ctx, configOf, ids) {
  const agents = ctx.get('agents')
  if (!agents || typeof agents.get !== 'function') return {}
  const roots = new Map()
  for (const id of ids) {
    let agent = null
    try {
      agent = agents.get(id)
    } catch {
      agent = null
    }
    if (!agent) continue
    let root
    try {
      root = resolveProjectRoot(ctx, agent.session)
    } catch {
      continue
    }
    const list = roots.get(root) || []
    list.push(id)
    roots.set(root, list)
  }
  const sessions = {}
  await Promise.all(
    [...roots.entries()].map(async ([root, sessionIds]) => {
      try {
        const config = configOf(root)
        const store = storeFor(root, config)
        const [board, archive] = await Promise.all([store.read(), store.readArchive()])
        const activity = progressActivity({ board, archived: archive?.tasks || [], milestones: [], versions: [] })
        if (!activity.hasTasks || activity.counts.total <= 0) return
        const counts = activity.counts
        const summary = {
          open: counts.open,
          doing: counts.doing,
          blocked: counts.blocked,
          active: counts.open + counts.doing + counts.blocked,
          done: counts.done,
          cancelled: counts.cancelled,
          total: counts.total,
        }
        for (const id of sessionIds) sessions[id] = { counts: summary }
      } catch {
        /* Unreadable or not-yet-initialized projects simply show no badge. */
      }
    }),
  )
  return sessions
}

function createHandler(ctx, configOf, prefix) {
  const versionPromptSourceLabel = (source) =>
    ({
      settings: '插件设置自定义提示词',
      custom: '项目自定义提示词',
      default: '项目默认提示词',
      bundled: '插件内置默认提示词',
      none: '不可用',
    })[source] || source
  const skillsView = (projectId) => {
    const record = selectSettingsProject(projectId)
    if (!record) {
      return {
        ok: true,
        projectId: null,
        projectName: null,
        skill: SKILL_NAME,
        source: SKILL_SOURCE,
        currentVersion: SKILL_VERSION,
        command: '',
        groups: { installed: [], uninstalled: [] },
        targets: [],
      }
    }
    const includeProject = hasProjectSkillDir(record.root)
    return {
      ok: true,
      projectId: record.id,
      projectName: record.name,
      ...skillStatus({ root: record.root, includeProject }),
    }
  }
  const versionPromptView = (projectId) => {
    const record = selectSettingsProject(projectId)
    const bundled = bundledVersionNotesPrompt()
    if (!record) {
      return {
        ok: true,
        projectId: null,
        projectName: null,
        prompt: bundled.content,
        defaultPrompt: bundled.content,
        custom: false,
        source: bundled.content ? 'bundled' : 'none',
        sourceLabel: versionPromptSourceLabel(bundled.content ? 'bundled' : 'none'),
        defaultSource: 'bundled',
        warning: null,
        updatedAt: null,
        storage: '~/.config/ptask/version-notes-prompt.json',
      }
    }
    const config = configOf(record.root)
    const effective = resolveVersionNotesPrompt(record.root, config)
    const defaultValue = resolveVersionNotesPrompt(record.root, config, { ignoreStored: true })
    return {
      ok: true,
      projectId: record.id,
      projectName: record.name,
      prompt: effective.content,
      defaultPrompt: defaultValue.content || bundled.content,
      custom: effective.source === 'settings',
      source: effective.source,
      sourceLabel: versionPromptSourceLabel(effective.source),
      defaultSource: defaultValue.source,
      warning: effective.warning || null,
      updatedAt: effective.updatedAt || null,
      storage: '~/.config/ptask/version-notes-prompt.json',
    }
  }
  const actorFor = (agent) => {
    const cwd = sessionCwd(ctx, agent)
    const root = resolveProjectRoot(ctx, agent.session)
    let usernames = { effectiveUsername: '', source: '' }
    try { usernames = configuredUsernames(root) } catch { /* git/session fallback */ }
  return resolveActor({
    root, cwd: root, env: process.env,
      preferredPerson: usernames.effectiveUsername,
      preferredSource: usernames.source === 'project' ? 'project-username' : usernames.source === 'global' ? 'global-username' : '',
    })
  }
  return async function handler(req, res) {
    try {
      if (!isLoopback(req)) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN', message: '仅允许本机访问' })
        return
      }
      const url = new URL(req.url || '/', 'http://localhost')
      if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: `插件路由前缀应为 ${prefix}` })
        return
      }
      const sub = url.pathname.slice(prefix.length).replace(/^\/+/, '')
      const method = req.method || 'GET'
      const postRoutes = new Set(['settings/username', 'settings/import', 'settings/task-mode', 'settings/version-prompt', 'settings/hot-versions', 'settings/skills/install'])
      const getRoutes = new Set(['health', 'sessions/alive', 'state', 'progress-watch', 'session-badges', 'task', 'export', 'settings', 'settings/export', 'settings/task-mode', 'settings/version-prompt', 'settings/hot-versions', 'settings/skills'])
      const allowed = (method === 'GET' && getRoutes.has(sub)) || (method === 'POST' && postRoutes.has(sub))
      if (!allowed) {
        const allow = [getRoutes.has(sub) ? 'GET' : '', postRoutes.has(sub) ? 'POST' : ''].filter(Boolean)
        res.setHeader('allow', allow.length ? allow.join(', ') : 'GET')
        sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持已声明的只读查询及设置／备份接口；任务操作请由 Agent 使用 ptask CLI' })
        return
      }
      if (method === 'POST' && req.headers['x-dsh-project-task-client'] !== '1') {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN', message: '设置写入缺少本机插件客户端标识' })
        return
      }
      if (sub === 'health') {
        sendJson(res, 200, hostHealth(ctx, prefix))
        return
      }
      if (sub === 'sessions/alive') {
        // Authoritative host liveness for one or more session ids: the agents
        // service knows exactly which agents are currently alive in this host.
        const ids = String(url.searchParams.get('ids') || '').split(',').map((value) => value.trim()).filter(Boolean)
        const agents = ctx.get('agents')
        const authoritative = Boolean(agents && typeof agents.get === 'function')
        const alive = authoritative ? ids.filter((id) => { try { return Boolean(agents.get(id)) } catch { return false } }) : []
        const aliveSet = new Set(alive)
        sendJson(res, 200, { ok: true, authoritative, hostPid: process.pid, updatedAt: new Date().toISOString(), alive, notAlive: authoritative ? ids.filter((id) => !aliveSet.has(id)) : [], unknown: authoritative ? [] : ids })
        return
      }
      if (sub === 'state') {
        const agent = resolveAgent(ctx, url.searchParams.get(SESSION_QUERY))
        const root = resolveProjectRoot(ctx, agent.session)
        const config = configOf(root)
        await reclaimStaleTasks(root, config, { cwd: sessionCwd(ctx, agent) }).catch(() => null)
        const state = await getState(root, config, { cwd: sessionCwd(ctx, agent) })
        const dbRow = projectRecordByKey(projectKey(root))
        let detail
        try {
          detail = await prepareDetailLinks(root, config, state.board.project || dbRow?.name)
        } catch (error) {
          detail = { available: false, error: error?.message || String(error) }
        }
        sendJson(res, 200, { ...state, actor: actorFor(agent), database: dbRow ? { id: dbRow.id } : null, detail })
        return
      }
      if (sub === 'progress-watch') {
        // Task-mode progress auto-open: a small read-only projection so the
        // browser can poll infrequently without transferring task content.
        const agent = resolveAgent(ctx, url.searchParams.get(SESSION_QUERY))
        let preset = null
        try {
          const presets = ctx.get('agentPresets')
          if (presets && typeof presets.presetForSession === 'function') preset = presets.presetForSession(agent.session) ?? null
        } catch {
          preset = null
        }
        const active = preset === 'task-mode'
        if (!active) {
          sendJson(res, 200, { ok: true, sessionId: url.searchParams.get(SESSION_QUERY), taskMode: { active: false, preset }, activity: null, progress: null })
          return
        }
        const root = resolveProjectRoot(ctx, agent.session)
        await reclaimStaleTasks(root, configOf(root), { cwd: sessionCwd(ctx, agent) }).catch(() => null)
        const state = await getState(root, configOf(root), { cwd: sessionCwd(ctx, agent) })
        let detail
        try {
          detail = await prepareDetailLinks(root, configOf(root), state.board.project || projectRecordByKey(projectKey(root))?.name)
        } catch (error) {
          detail = { available: false, error: error?.message || String(error) }
        }
        const origin = detail && detail.available ? String(detail.origin || '').replace(/\/+$/, '') : ''
        const watchSession = String(url.searchParams.get(SESSION_QUERY) || '').trim()
        const progress = origin && detail.projectId
          ? { available: true, url: `${origin}/progress?id=${encodeURIComponent(detail.projectId)}${watchSession ? `&session=${encodeURIComponent(watchSession)}` : ''}` }
          : { available: false, error: detail?.error || '项目进度地址暂不可用' }
        sendJson(res, 200, {
          ok: true,
          sessionId: url.searchParams.get(SESSION_QUERY),
          taskMode: { active: true, preset },
          project: { name: state.board.project || null },
          activity: progressActivity(state),
          progress,
        })
        return
      }
      if (sub === 'session-badges') {
        // Sidebar Session-row badges: one batch query for visible rows; only
        // registered live sessions resolve a project, and no content leaves.
        const ids = [
          ...new Set(
            String(url.searchParams.get('ids') || '')
              .split(',')
              .map((value) => value.trim())
              .filter(Boolean),
          ),
        ].slice(0, 100)
        sendJson(res, 200, { ok: true, sessions: await sessionBadgeSummaries(ctx, configOf, ids) })
        return
      }
      if (sub === 'task') {
        const agent = resolveAgent(ctx, url.searchParams.get(SESSION_QUERY))
        const root = resolveProjectRoot(ctx, agent.session)
        sendJson(res, 200, await getTask(root, configOf(root), String(url.searchParams.get('id') || ''), { cwd: sessionCwd(ctx, agent) }))
        return
      }
      if (sub === 'export') {
        try {
          const agent = resolveAgent(ctx, url.searchParams.get(SESSION_QUERY))
          const root = resolveProjectRoot(ctx, agent.session)
          const scope = ['active', 'archive', 'all'].includes(url.searchParams.get('scope')) ? url.searchParams.get('scope') : 'active'
          const rawFormat = url.searchParams.get('format')
          const format = ['md', 'xlsx', 'json', 'html'].includes(rawFormat) ? rawFormat : 'md'
          const rawTemplate = url.searchParams.get('template')
          const template = rawTemplate && BUILTIN_TEMPLATES[rawTemplate] ? rawTemplate : undefined
          const rawTitle = url.searchParams.get('title')
          const title = rawTitle ? String(rawTitle).slice(0, 120) : undefined
          const state = await getState(root, configOf(root))
          sendAttachment(res, await exportData(state, scope, format, configOf(root), { template, title, root }))
        } catch (error) {
          const code = error instanceof TodoError ? error.code : 'IO_ERROR'
          sendJson(res, 500, { ok: false, code, message: error.message || String(error) })
        }
        return
      }
      if (sub === 'settings' && method === 'GET') {
        sendJson(res, 200, settingsView(url.searchParams.get('projectId')))
        return
      }
      if (sub === 'settings/skills' && method === 'GET') {
        sendJson(res, 200, skillsView(url.searchParams.get('projectId')))
        return
      }
      if (sub === 'settings/skills/install' && method === 'POST') {
        const body = await readBody(req)
        const record = selectSettingsProject(body.projectId)
        if (!record) fail('NOT_FOUND', '没有找到所选项目')
        const includeProject = hasProjectSkillDir(record.root)
        const result = installSkills({ root: record.root, targets: body.targets, includeProject })
        sendJson(res, 200, { ok: true, action: 'skills_install', results: result.results, complete: result.complete, view: skillsView(record.id) })
        return
      }
      if (sub === 'settings/username' && method === 'POST') {
        const body = await readBody(req)
        const scope = body.scope === 'project' ? 'project' : body.scope === 'global' ? 'global' : ''
        if (!scope) fail('INVALID', '用户名范围必须是 global 或 project')
        let selectedId = body.projectId
        if (scope === 'global') setGlobalUsername(body.username)
        else {
          if (!projectRecordById(selectedId)) fail('NOT_FOUND', '没有找到所选项目')
          setProjectUsernameById(selectedId, body.username)
        }
        sendJson(res, 200, { ...settingsView(selectedId), saved: { scope, projectId: scope === 'project' ? Number(selectedId) : null } })
        return
      }
      if (sub === 'settings/export' && method === 'GET') {
        const record = projectRecordById(url.searchParams.get('projectId'))
        if (!record) fail('NOT_FOUND', '没有找到要导出备份的项目')
        if (!existsSync(record.root)) fail('NO_PROJECT', '项目目录已不存在，无法导出备份')
        const out = await exportSnapshot(record.root, configOf(record.root))
        sendAttachment(res, { filename: out.filename, contentType: out.contentType, data: out.text })
        return
      }
      if (sub === 'settings/task-mode' && method === 'GET') {
        const record = selectSettingsProject(url.searchParams.get('projectId'))
        if (!record) {
          sendJson(res, 200, { ok: true, configured: false, projectId: null })
          return
        }
        sendJson(res, 200, { ...projectPolicy(record.root, { file: policyPath() }), projectId: record.id, projectName: record.name })
        return
      }
      if (sub === 'settings/task-mode' && method === 'POST') {
        const body = await readBody(req)
        const record = projectRecordById(body.projectId)
        if (!record) fail('NOT_FOUND', '没有找到要配置任务模式的项目')
        const saved = await saveTaskModeSettings(record.root, body, policyPath(), { customId: `project-${record.id}`, customName: '项目自定义档位' })
        sendJson(res, 200, { ...saved, projectId: record.id, projectName: record.name, saved: true })
        return
      }
      if (sub === 'settings/version-prompt' && method === 'GET') {
        sendJson(res, 200, versionPromptView(url.searchParams.get('projectId')))
        return
      }
      if (sub === 'settings/version-prompt' && method === 'POST') {
        const body = await readBody(req)
        if (body.reset === true) {
          resetStoredVersionPrompt()
        } else {
          const text = typeof body.prompt === 'string' ? body.prompt : ''
          if (!text.trim()) fail('INVALID', '提示词不能为空')
          try {
            saveStoredVersionPrompt(text)
          } catch (error) {
            if (error && error.code === 'INVALID') fail('INVALID', error.message)
            throw error
          }
        }
        const record = selectSettingsProject(body.projectId)
        sendJson(res, 200, { ...versionPromptView(record ? record.id : null), saved: true, reset: body.reset === true })
        return
      }
      const hotVersionsView = (projectId) => {
        const record = selectSettingsProject(projectId)
        let hot = []
        try {
          if (record && indexExists(defaultIndexDbPath(record.root))) {
            const idx = new DocIndex({ root: record.root, config: configOf(record.root) })
            try { hot = idx.isInitialized() ? idx.status().hot.versions : [] } finally { idx.close() }
          }
        } catch { /* index not built yet; the view still shows N */ }
        return {
          ok: true,
          projectId: record ? record.id : null,
          projectName: record ? record.name : null,
          hotVersions: readHotVersionCount(),
          defaultHotVersions: DEFAULT_HOT_VERSIONS,
          maxHotVersions: MAX_HOT_VERSIONS,
          hot,
          storage: '~/.config/ptask/hot-versions.json',
        }
      }
      if (sub === 'settings/hot-versions' && method === 'GET') {
        sendJson(res, 200, hotVersionsView(url.searchParams.get('projectId')))
        return
      }
      if (sub === 'settings/hot-versions' && method === 'POST') {
        const body = await readBody(req)
        let saved
        try {
          saved = writeHotVersionCount(body.hotVersions)
        } catch (error) {
          fail('INVALID', error.message)
        }
        // Apply immediately: every project whose hot index already exists
        // recomputes its 1+N+1 scope from the new N; others build on first use.
        const affected = []
        for (const record of listProjectRecords()) {
          try {
            if (!indexExists(defaultIndexDbPath(record.root))) {
              affected.push({ projectId: record.id, hot: null, skipped: 'not-initialized' })
              continue
            }
            const idx = new DocIndex({ root: record.root, config: configOf(record.root) })
            let hot = []
            try { idx.init(); hot = idx.status().hot.versions } finally { idx.close() }
            affected.push({ projectId: record.id, hot })
          } catch (error) {
            affected.push({ projectId: record.id, error: error.message || String(error) })
          }
        }
        const record = selectSettingsProject(body.projectId)
        sendJson(res, 200, { ...hotVersionsView(record ? record.id : null), hotVersions: saved.hotVersions, saved: true, affected })
        return
      }
      if (sub === 'settings/import' && method === 'POST') {
        const body = await readBody(req)
        const record = projectRecordById(body.projectId)
        if (!record) fail('NOT_FOUND', '没有找到要导入备份的项目')
        if (!existsSync(record.root)) fail('NO_PROJECT', '项目目录已不存在，无法导入备份')
        const text = body.dataBase64 ? Buffer.from(String(body.dataBase64), 'base64').toString('utf8') : String(body.text || '')
        if (!text.trim()) fail('INVALID', '备份内容为空')
        const result = await importSnapshotText(record.root, configOf(record.root), text)
        sendJson(res, 200, { ...result, settings: settingsView(record.id) })
        return
      }
      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: `未知接口 ${url.pathname}` })
    } catch (error) {
      const code = error instanceof TodoError ? error.code : 'IO_ERROR'
      const boundaryError = error && typeof error.code === 'string' && /^(NOT_FOUND|NO_PROJECT|INVALID|CONFLICT|PARSE_ERROR|IO_ERROR)$/.test(error.code)
      sendJson(res, error instanceof TodoError || boundaryError ? 400 : 500, { ok: false, code, message: error.message || String(error) })
    }
  }
}
