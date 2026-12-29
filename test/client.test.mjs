import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_PROFILES, PERMISSION_GROUPS, PERMISSION_ITEMS, PERMISSION_LABELS, LIMIT_LABELS } from '../lib/leader-policy.js'
import vm from 'node:vm'
import { act, getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'
import { initOrg, orgStoreFor } from '../lib/org.js'
import { testEnv } from '../test-support/home.mjs'

const CLIENT = fileURLToPath(new URL('../client.js', import.meta.url))
const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))
const CONFIG = normalizeConfig({ version: { auto: false, require: false } })

function stubReact() {
  let cursor = 0
  let hooks = []
  let pending = []
  let dirty = false
  const changed = (left, right) =>
    !left || !right || left.length !== right.length || left.some((value, index) => value !== right[index])
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      return [
        hooks[index],
        (next) => {
          hooks[index] = typeof next === 'function' ? next(hooks[index]) : next
          dirty = true
        },
      ]
    },
    useEffect(fn, deps) {
      const index = cursor++
      const previous = hooks[index]
      if (!previous || changed(previous.deps, deps)) {
        hooks[index] = { deps }
        pending.push(fn)
      }
    },
    useCallback(fn, deps) {
      const index = cursor++
      const previous = hooks[index]
      if (previous && !changed(previous.deps, deps)) return previous.fn
      hooks[index] = { deps, fn }
      return fn
    },
    useRef(value) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { current: value }
      return hooks[index]
    },
  }
  return {
    React,
    begin() {
      cursor = 0
      pending = []
      dirty = false
    },
    effects() {
      return pending
    },
    isDirty() {
      return dirty
    },
  }
}

async function renderClient(state, options = {}) {
  const requests = []
  const downloads = []
  const openedLinks = []
  const externalLinks = []
  const storage = options.storage || {}
  const mockSettings = structuredClone(options.settings || {
    globalUsername: '',
    projects: [{ id: 1, name: state.board?.project || 'demo', username: '', effectiveUsername: '', activeCount: state.board?.tasks?.length || 0, archiveCount: 0 }],
    selectedProjectId: 1,
  })
  const mockSkills = structuredClone(options.skills || {
    selectedProjectId: 1,
    skills: ['project-task-board', 'boss-communication'],
    targets: [{
      name: 'project', label: '当前项目', path: 'demo/.agents/skills', detected: true, note: '', state: 'linked',
      skills: [{ name: 'project-task-board', state: 'linked' }, { name: 'boss-communication', state: 'linked' }],
    }],
  })
  const mockMode = structuredClone(options.taskMode || {
    configured: false, defaultProfile: null, permissions: null, limits: null,
    profiles: Object.entries(BUILTIN_PROFILES).map(([id, gear]) => ({ id, name: gear.name, description: gear.description, builtin: true, permissions: gear.permissions, limits: gear.limits })),
    groups: PERMISSION_GROUPS.map((group) => ({ ...group, items: group.items.map((key) => ({ key, label: PERMISSION_ITEMS[key], level: 'ask' })) })),
    permissionLabels: PERMISSION_LABELS, limitLabels: LIMIT_LABELS, notice: '该项目尚未选择默认档位',
  })
  const defaultPrompt = '# 默认版本说明提示词\n\n只写结论和三点重点。'
  const mockPrompt = structuredClone(options.prompt || {
    ok: true,
    prompt: defaultPrompt,
    defaultPrompt,
    custom: false,
    source: 'default',
    sourceLabel: '项目默认提示词',
    storage: '~/.config/ptask/version-notes-prompt.json',
    warning: null,
  })
  const mockHotVersions = {
    ok: true,
    projectId: 1,
    projectName: 'demo',
    hotVersions: 3,
    defaultHotVersions: 3,
    maxHotVersions: 20,
    hot: ['v0.4.1', 'v0.4.0', 'v0.3.1', 'v0.2.0'],
    storage: '~/.config/ptask/hot-versions.json',
  }
  const mockMcp = structuredClone(options.mcp || {
    ok: true,
    mcpManagerAvailable: true,
    storage: '~/.config/ptask/mcp.json',
    stateStorage: '~/.config/ptask/mcp-state.json',
    config: {
      enabled: true,
      dshTransport: 'stdio',
      http: { host: '127.0.0.1', port: 41740, path: '/mcp', allowRemote: false, tokenSet: false },
    },
    configError: null,
    runtime: {
      state: 'ready',
      running: true,
      pid: 24680,
      pidAlive: true,
      host: '127.0.0.1',
      port: 41740,
      path: '/mcp',
      url: 'http://127.0.0.1:41740/mcp',
      updatedAt: '2026-12-29T16:00:00.000Z',
      applyError: null,
      applyErrorAt: null,
    },
  })
  const mockMcpSync = structuredClone(options.mcpSync || {
    ok: true,
    storage: '~/.config/ptask/mcp.json',
    config: {
      enabled: true,
      transport: 'stdio',
      serverName: 'ptask',
      targets: [
        { id: 'codex', label: 'Codex', format: 'codex', enabled: false, file: 'C:/Users/tester/.codex/config.toml' },
        { id: 'claude-code', label: 'Claude Code', format: 'claude-code', enabled: false, file: 'C:/Users/tester/.claude.json' },
        { id: 'cursor', label: 'Cursor', format: 'cursor', enabled: false, file: 'C:/Users/tester/.cursor/mcp.json' },
        { id: 'kimi-code', label: 'Kimi Code', format: 'kimi-code', enabled: false, file: 'C:/Users/tester/.kimi-code/mcp.json' },
        { id: 'zcode', label: 'ZCode', format: 'zcode', enabled: false, file: 'C:/Users/tester/.zcode/cli/config.json' },
        { id: 'antigravity', label: 'Antigravity', format: 'antigravity', enabled: false, file: 'C:/Users/tester/.gemini/config/mcp_config.json' },
        { id: 'workbuddy', label: 'WorkBuddy', format: 'workbuddy', enabled: false, file: 'C:/Users/tester/.workbuddy/mcp.json' },
      ],
    },
    dsh: {
      available: true,
      serverName: 'ptask',
      rowId: 'mcp-server-ptask',
      profile: 'desktop',
      patchFile: '~/.dsh/profiles/desktop/cordis.patch.yml',
      mcpManagerAvailable: true,
      configEditorAvailable: true,
      autoRegistered: false,
      configured: false,
      rowExists: false,
      rowEditable: false,
      message: null,
    },
    copyFormats: [
      { id: 'generic-json', label: 'JSON (mcpServers)', language: 'json' },
      { id: 'dsh-patch', label: 'DSH profile patch (YAML)', language: 'yaml' },
      { id: 'codex', label: 'Codex (config.toml)', language: 'toml' },
      { id: 'claude-code', label: 'Claude Code (.claude.json)', language: 'json' },
      { id: 'cursor', label: 'Cursor (mcp.json)', language: 'json' },
      { id: 'kimi-code', label: 'Kimi Code (mcp.json)', language: 'json' },
      { id: 'zcode', label: 'ZCode (config.json)', language: 'json' },
      { id: 'antigravity', label: 'Antigravity (mcp_config.json)', language: 'json' },
      { id: 'workbuddy', label: 'WorkBuddy (mcp.json)', language: 'json' },
    ],
  })
  const copied = []
  const confirmations = []
  // Optional mock of DSH's right sidebar for the task-mode progress watcher.
  const intervals = new Map()
  const openedTabs = []
  const closedTabs = []
  const focusedTabs = []
  const openedSessions = []
  if (Array.isArray(options.seedTabs)) openedTabs.push(...options.seedTabs.map((tab) => ({ session: options.mountedSession || 'session-test', ...tab })))
  const registeredTabs = []
  let nextTab = 0
  let mountedSession = options.mountedSession ?? 'session-test'
  let watchReply = options.watch
  let sidebarExpanded = true
  let activeTabId = null
  let sidebarExpands = 0
  const watchRequests = []
  const badgeRequests = []
  const realTimers = options.realTimers === true
  const windowSetInterval = (fn, ms) => {
    const real = realTimers ? globalThis.setInterval(fn, ms) : null
    const id = real === null ? intervals.size + 1 : real
    intervals.set(id, { fn, ms, real })
    return id
  }
  const windowClearInterval = (id) => {
    const entry = intervals.get(id)
    if (entry && entry.real !== null && entry.real !== undefined) globalThis.clearInterval(entry.real)
    intervals.delete(id)
  }
  const detail = options.detail === null ? null : options.detail || { available: true, origin: 'http://127.0.0.1:41739', projectId: 'prj_test', port: 41739, readOnly: true }
  const refreshSettings = () => {
    for (const project of mockSettings.projects) project.effectiveUsername = project.username || mockSettings.globalUsername
    if (!mockSettings.projects.some((project) => project.id === mockSettings.selectedProjectId)) mockSettings.selectedProjectId = mockSettings.projects[0]?.id ?? null
    return mockSettings
  }
  const jsonResponse = (payload, extra = {}) => ({
    ok: extra.ok !== false,
    status: extra.status || 200,
    headers: { get: (name) => (extra.headers || {})[name.toLowerCase()] || 'application/json; charset=utf-8' },
    json: async () => payload,
    blob: async () => ({ json: payload }),
  })
  const localStorage = {
    getItem(key) { return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null },
    setItem(key, value) { storage[key] = String(value) },
    removeItem(key) { delete storage[key] },
  }
  const sandbox = {
    window: {
      innerWidth: options.viewportWidth || 1280,
      __DOM_STORAGE__: storage,
      localStorage,
      __ModuleLoader__: { load(definition) { sandbox.module = definition } },
      navigator: { clipboard: { writeText: async (text) => { copied.push(String(text)) } } },
      fetch: async (url, init) => {
        const text = String(url)
        const method = init?.method || 'GET'
        const body = typeof init?.body === 'string' ? init.body : ''
        requests.push({ url: text, method, body })
        if (text.includes('/progress-watch')) {
          watchRequests.push(text)
          const next = typeof watchReply === 'function' ? await watchReply(text) : watchReply
          if (next instanceof Error) throw next
          const payload = next === undefined ? { ok: true, sessionId: 'session-test', taskMode: { active: false, preset: null }, activity: null, progress: null } : next
          return jsonResponse(payload, { ok: payload.ok !== false, status: payload.ok === false ? 500 : 200 })
        }
        if (text.includes('/session-badges')) {
          const ids = String(new URL(text, 'http://localhost').searchParams.get('ids') || '')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean)
          badgeRequests.push({ url: text, ids })
          if (options.badgeFailure) {
            return jsonResponse({ ok: false, code: 'IO_ERROR', message: 'badge unavailable' }, { ok: false, status: 500 })
          }
          const source = typeof options.sessionBadges === 'function' ? options.sessionBadges(ids) : options.sessionBadges || {}
          const sessions = {}
          for (const id of ids) {
            if (Object.prototype.hasOwnProperty.call(source, id)) sessions[id] = source[id]
          }
          return jsonResponse({ ok: true, sessions })
        }
        if (text.includes('/settings/export')) {
          if (options.exportFailure) return jsonResponse({ ok: false, code: 'IO_ERROR', message: options.exportFailure }, { ok: false, status: 500 })
          return jsonResponse({ kind: 'ptask.snapshot', schema: 1 }, { headers: { 'content-disposition': 'attachment; filename="ptask-backup-demo.json"', 'content-type': 'application/json; charset=utf-8' } })
        }
        if (text.includes('/settings/username')) {
          const input = JSON.parse(body)
          if (input.scope === 'global') mockSettings.globalUsername = String(input.username || '').trim()
          else {
            const project = mockSettings.projects.find((entry) => entry.id === input.projectId)
            if (!project) return jsonResponse({ ok: false, code: 'NOT_FOUND', message: '没有找到所选项目' })
            project.username = String(input.username || '').trim()
          }
          refreshSettings()
          return jsonResponse({ ok: true, ...mockSettings, saved: { scope: input.scope } })
        }
        if (text.includes('/settings/import')) {
          const input = JSON.parse(body)
          const parsed = JSON.parse(input.text)
          return jsonResponse({ ok: true, tasks: parsed.tasks || 0, archived: parsed.archived || 0, settings: mockSettings })
        }
        if (text.includes('/skills/install')) {
          const input = JSON.parse(body)
          const target = mockSkills.targets.find((entry) => entry.name === input.targets[0])
          const results = []
          for (const skill of target.skills) {
            if (Array.isArray(input.skills) && !input.skills.includes(skill.name)) continue
            if (skill.state === 'linked') results.push({ name: target.name, skill: skill.name, state: 'linked', path: target.path })
            else if (skill.state === 'foreign' && !input.force) results.push({ name: target.name, skill: skill.name, state: skill.state, path: target.path })
            else { skill.state = 'linked'; results.push({ name: target.name, skill: skill.name, state: 'linked', path: target.path }) }
          }
          target.state = target.skills.every((skill) => skill.state === 'linked') ? 'linked' : target.state
          for (const skill of target.skills) skill.installed = ['linked', 'copy', 'drift'].includes(skill.state)
          target.installed = target.skills.some((skill) => skill.installed)
          target.installedCount = target.skills.filter((skill) => skill.installed).length
          return jsonResponse({ ok: true, complete: results.every((item) => item.state === 'linked'), results, status: mockSkills })
        }
        if (text.includes('/skills')) return jsonResponse(mockSkills)
        if (text.includes('/settings/version-prompt')) {
          if (method === 'POST') {
            const input = JSON.parse(body)
            if (input.reset === true) {
              mockPrompt.prompt = mockPrompt.defaultPrompt
              mockPrompt.custom = false
              mockPrompt.source = 'default'
              mockPrompt.sourceLabel = '项目默认提示词'
            } else {
              if (!String(input.prompt || '').trim()) return jsonResponse({ ok: false, code: 'INVALID', message: '提示词不能为空' }, { ok: false, status: 400 })
              mockPrompt.prompt = String(input.prompt).trim()
              mockPrompt.custom = true
              mockPrompt.source = 'settings'
              mockPrompt.sourceLabel = '插件设置自定义提示词'
            }
            return jsonResponse({ ok: true, ...mockPrompt, saved: true, reset: input.reset === true })
          }
          return jsonResponse(mockPrompt)
        }
        if (text.includes('/settings/hot-versions')) {
          if (method === 'POST') {
            const input = JSON.parse(body)
            const n = Number(input.hotVersions)
            if (!Number.isInteger(n) || n < 0 || n > 20) {
              return jsonResponse({ ok: false, code: 'INVALID', message: '活跃索引版本数 N 必须是 0–20 之间的整数' }, { ok: false, status: 400 })
            }
            mockHotVersions.hotVersions = n
            return jsonResponse({ ...mockHotVersions, saved: true, affected: [{ projectId: 1, hot: ['v0.4.1'] }] })
          }
          return jsonResponse(mockHotVersions)
        }
        if (text.includes('/settings/mcp-sync')) {
          if (method === 'POST') {
            const input = JSON.parse(body)
            if (input.action === 'copy') {
              const format = mockMcpSync.copyFormats.find((entry) => entry.id === input.format) || mockMcpSync.copyFormats[0]
              const snippets = {
                'generic-json': '{\n  "mcpServers": {\n    "ptask": { "type": "stdio" }\n  }\n}\n',
                codex: '[mcp_servers.ptask]\ncommand = "node"\n',
                'dsh-patch': '- insert:\n    - id: mcp-server-ptask\n',
              }
              return jsonResponse({ ok: true, format: format.id, label: format.label, language: format.language, snippet: snippets[format.id] || '{"mcpServers":{}}\n', containsSecret: false })
            }
            if (input.action === 'sync') {
              if (options.mcpSyncFailure) return jsonResponse({ ok: false, code: 'INVALID', message: options.mcpSyncFailure }, { ok: false, status: 400 })
              mockMcpSync.config.transport = input.transport === 'http' ? 'http' : 'stdio'
              const targets = input.targets || {}
              for (const target of mockMcpSync.config.targets) {
                const draft = targets[target.id]
                if (!draft) continue
                target.enabled = draft.enabled === true
                target.file = String(draft.file || target.file)
              }
              const results = mockMcpSync.config.targets.filter((target) => target.enabled).map((target) => ({ id: target.id, label: target.label, file: target.file, action: 'merged' }))
              return jsonResponse({ ok: true, results, transport: mockMcpSync.config.transport, serverName: 'ptask', view: structuredClone(mockMcpSync) })
            }
            if (input.action === 'dsh') {
              if (options.mcpSyncDshFailure) return jsonResponse({ ok: false, code: 'INVALID', message: options.mcpSyncDshFailure }, { ok: false, status: 400 })
              mockMcpSync.config.transport = input.transport === 'http' ? 'http' : 'stdio'
              return jsonResponse({ ok: true, action: options.mcpSyncDshAction || 'inserted', transport: mockMcpSync.config.transport, serverName: 'ptask', view: structuredClone(mockMcpSync) })
            }
            return jsonResponse({ ok: false, code: 'INVALID', message: '未知 MCP 同步操作' }, { ok: false, status: 400 })
          }
          return jsonResponse(structuredClone(mockMcpSync))
        }
        if (text.includes('/settings/mcp')) {
          if (method === 'POST') {
            const input = JSON.parse(body)
            mockMcp.config = {
              ...mockMcp.config,
              enabled: input.enabled !== false,
              dshTransport: input.dshTransport === 'http' ? 'http' : 'stdio',
              http: {
                ...mockMcp.config.http,
                host: String(input.http?.host ?? mockMcp.config.http.host),
                port: input.http?.port === '' || input.http?.port == null ? mockMcp.config.http.port : Number(input.http.port),
                path: String(input.http?.path ?? mockMcp.config.http.path),
                allowRemote: Boolean(input.http?.allowRemote),
                tokenSet: input.http?.clearToken === true ? false : Boolean(input.http?.token) || mockMcp.config.http.tokenSet,
              },
            }
            mockMcp.saved = true
            return jsonResponse({ ...mockMcp, config: structuredClone(mockMcp.config), runtime: mockMcp.runtime })
          }
          return jsonResponse({ ...mockMcp, config: structuredClone(mockMcp.config) })
        }
        if (text.includes('/settings/task-mode')) {
          if (method === 'POST') {
            const input = JSON.parse(body)
            if (input.defaultProfile) {
              let selected = mockMode.profiles.find((profile) => profile.id === input.defaultProfile)
              if (input.permissions) {
                selected = { id: 'project-1', name: '项目自定义档位', description: 'custom', builtin: false, permissions: { ...selected.permissions, ...input.permissions }, limits: { ...selected.limits, ...(input.limits || {}) } }
                const existing = mockMode.profiles.findIndex((profile) => profile.id === 'project-1')
                if (existing >= 0) mockMode.profiles[existing] = selected; else mockMode.profiles.push(selected)
              }
              mockMode.configured = true; mockMode.defaultProfile = selected.id; mockMode.permissions = selected.permissions; mockMode.limits = input.limits || selected.limits
            }
            mockMode.notice = '已加载项目默认档位；保存档位或限制不等于自动开工。'
            return jsonResponse({ ...mockMode, saved: true })
          }
          return jsonResponse(mockMode)
        }
        if (text.includes('/settings')) return jsonResponse({ ok: true, ...refreshSettings() })
        if (text.includes('/state')) return jsonResponse({ ...state, database: { id: mockSettings.projects[0].id }, detail })
        return jsonResponse(state)
      },
      confirm: (text) => { confirmations.push(String(text)); return options.confirm !== false },
      open: (url, target, features) => { externalLinks.push({ url, target, features }) },
      addEventListener() {},
      removeEventListener() {},
      setInterval: windowSetInterval,
      clearInterval: windowClearInterval,
    },
    navigator: { language: 'zh-CN' },
    document: { body: { appendChild() {} }, createElement: () => ({ click() { downloads.push('saved') }, remove() {} }) },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    console,
    setTimeout,
    clearTimeout,
    Buffer,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(readFileSync(CLIENT, 'utf8'), sandbox)
  const registered = {}
  let currentHooks = stubReact()
  // One registered module can mount the Tasks tab and the Settings page at the
  // same time, each with its own hook slots. The facade routes to the active mount.
  const React = {
    createElement: (...args) => currentHooks.React.createElement(...args),
    useState: (...args) => currentHooks.React.useState(...args),
    useEffect: (...args) => currentHooks.React.useEffect(...args),
    useCallback: (...args) => currentHooks.React.useCallback(...args),
    useRef: (...args) => currentHooks.React.useRef(...args),
  }
  const plugin = sandbox.module.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require ${name}`)
  })
  const effectDisposers = []
  // Optional Cordis-style service injection: sidebar services may arrive after
  // this plugin's apply runs (the real startup order); withheld services stay
  // undefined until provideSidebarServices().
  let sidebarServicesReady = options.withholdSidebarServices !== true
  const injectSpecs = []
  const activeInjects = new Map()
  const injectedEffectDisposers = []
  const sidebarTabsRegistry = {
    get: (kind) => (options.noBrowserTab ? undefined : kind === 'browser' ? {} : undefined),
    register: (definition) => {
      registeredTabs.push(definition)
      return () => {
        const index = registeredTabs.indexOf(definition)
        if (index >= 0) registeredTabs.splice(index, 1)
      }
    },
  }
  const clientContext = {
    slots: {
      inject: (name, factory) => factory(),
      register: (registration, fn) => { registered[registration.name] = { options: registration, fn } },
    },
    locale: { getLocale: () => ({ active: 'zh' }) },
    get: (name) => {
      if (name === 'sidebarRight') {
        if (!sidebarServicesReady) return undefined
        if (options.noSidebar) return undefined
        if (!options.autoOpen) return { openTab: (kind, opts) => openedLinks.push({ kind, ...opts }) }
        return {
          mounted: { getSnapshot: () => mountedSession },
          openTab: (kind, opts) => {
            openedLinks.push({ kind, ...opts })
            // Real committed tab records keep their navigation params, which
            // is what URL-based reuse matching reads. Tabs belong to the
            // session they were opened in, exactly like the host service.
            const tab = { id: 'tab-' + (++nextTab), kind, params: opts && opts.params, session: mountedSession, contentId: 'page-' + nextTab, title: 'Browser' }
            openedTabs.push(tab)
            activeTabId = tab.id
            sidebarExpanded = true
            return tab
          },
          tabsIn: (sessionId) => openedTabs.filter((tab) => tab.session === sessionId),
          close: (id) => {
            closedTabs.push(id)
            const index = openedTabs.findIndex((tab) => tab.id === id)
            if (index >= 0) openedTabs.splice(index, 1)
            if (activeTabId === id) activeTabId = openedTabs.at(-1)?.id ?? null
          },
          focus: (id) => {
            focusedTabs.push(id)
            if (openedTabs.some((tab) => tab.id === id)) activeTabId = id
          },
          isExpanded: () => sidebarExpanded,
          toggleExpanded: () => {
            sidebarExpanded = !sidebarExpanded
            if (sidebarExpanded) sidebarExpands += 1
          },
          active: () => openedTabs.find((tab) => tab.id === activeTabId),
        }
      }
      if (name === 'sidebarRightTabs') return sidebarServicesReady ? sidebarTabsRegistry : undefined
      if (name === 'configForms') return { get: (namespace) => ({ getSnapshot: () => ({ value: { linkOpening: namespace === 'ui-chat' ? options.linkOpening || 'sidebar' : undefined } }) }) }
      if (name === 'uiWorkspace') {
        if (options.noUiWorkspace) return undefined
        return { openSession: (sessionId) => openedSessions.push(sessionId) }
      }
      return undefined
    },
  }
  const reconcileInjects = () => {
    for (const spec of injectSpecs) {
      const ready = spec.deps.every((dep) => clientContext.get(dep) !== undefined)
      const active = activeInjects.get(spec)
      if (ready && !active) {
        const disposers = []
        const scope = {
          effect: (fn) => {
            const dispose = fn()
            const disposer = typeof dispose === 'function' ? dispose : () => {}
            disposers.push(disposer)
            injectedEffectDisposers.push(disposer)
            return disposer
          },
          get: (name) => clientContext.get(name),
        }
        for (const dep of spec.deps) Object.defineProperty(scope, dep, { get: () => clientContext.get(dep), enumerable: true })
        activeInjects.set(spec, { disposers })
        spec.callback(scope)
      } else if (!ready && active) {
        activeInjects.delete(spec)
        for (const dispose of active.disposers.splice(0)) {
          try { dispose() } catch { /* teardown must not break the harness */ }
        }
      }
    }
  }
  if (options.autoOpen || options.withholdSidebarServices === true) {
    clientContext.inject = (deps, callback) => {
      injectSpecs.push({ deps: [...deps], callback })
      reconcileInjects()
    }
  }
  if (options.autoOpen) clientContext.effect = (fn) => { const dispose = fn(); if (typeof dispose === 'function') effectDisposers.push(dispose); return dispose || (() => {}) }
  plugin.apply(clientContext)
  assert.equal(typeof registered['conversation.view']?.fn, 'function')
  assert.equal(typeof registered['plugins.bundle.config']?.fn, 'function')
  assert.equal(registered['plugins.bundle.config'].options.name, 'plugins.bundle.config')
  assert.equal(registered['plugins.bundle.config'].options.key, 'dsh-project-task')
  assert.equal(registered['plugins.row.config'], undefined, 'settings must not be hidden behind a nested row Configure page')
  assert.equal(registered['settings.section'], undefined, 'settings live directly on the bundle page rather than a separate Settings section')
  assert.equal(registered['sidebar.session.row.trailing']?.options.name, 'sidebar.session.row.trailing')
  assert.equal(registered['sidebar.session.row.trailing']?.options.id, 'task-badge')
  assert.equal(typeof registered['sidebar.session.row.trailing']?.fn, 'function')

  /** Mount one registered surface with its own React hook slots. */
  function mount(name, props) {
    const hooks = stubReact()
    currentHooks = hooks
    let tree = null
    const passes = async (limit = 30) => {
      for (let pass = 0; pass < limit; pass += 1) {
        currentHooks = hooks
        hooks.begin()
        tree = registered[name].fn(props)
        await Promise.all(hooks.effects().map((effect) => effect()))
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (!hooks.isDirty() && pass > 2) break
      }
    }
    return { getTree: () => tree, passes }
  }

  const settings = mount('plugins.bundle.config', { view: 'page' })
  const main = options.surface === 'settings' ? settings : options.surface === 'panel' ? mount('main', {}) : options.surface === 'dock' ? mount('sidebar.right.pane.tab', { sessionId: options.dockSession || 'session-test' }) : options.surface === 'badges' ? null : mount('conversation.view', { sessionId: 'session-test' })
  if (main) await main.passes()
  const getSettings = async () => {
    await settings.passes()
    return settings.getTree()
  }
  const interactions = Array.isArray(options.interact) ? options.interact : options.interact ? [options.interact] : []
  for (const interaction of interactions) {
    await interaction({ getTree: main.getTree, mountSettings: getSettings })
    await main.passes()
  }
  const tree = main ? main.getTree() || {} : {}
  const badgeSurfaces = []
  Object.defineProperty(tree, 'requests', { value: requests, enumerable: false })
  Object.defineProperty(tree, 'downloads', { value: downloads, enumerable: false })
  Object.defineProperty(tree, 'mockSettings', { value: mockSettings, enumerable: false })
  Object.defineProperty(tree, 'openedLinks', { value: openedLinks, enumerable: false })
  Object.defineProperty(tree, 'openedSessions', { value: openedSessions, enumerable: false })
  Object.defineProperty(tree, 'externalLinks', { value: externalLinks, enumerable: false })
  Object.defineProperty(tree, 'mockSkills', { value: mockSkills, enumerable: false })
        Object.defineProperty(tree, 'mockPrompt', { value: mockPrompt, enumerable: false })
        Object.defineProperty(tree, 'mockHotVersions', { value: mockHotVersions, enumerable: false })
  Object.defineProperty(tree, 'mockMcp', { value: mockMcp, enumerable: false })
  Object.defineProperty(tree, 'mockMcpSync', { value: mockMcpSync, enumerable: false })
  Object.defineProperty(tree, 'copied', { value: copied, enumerable: false })
  Object.defineProperty(tree, 'confirmations', { value: confirmations, enumerable: false })
  Object.defineProperty(tree, 'watchRequests', { value: watchRequests, enumerable: false })
  Object.defineProperty(tree, 'badgeRequests', { value: badgeRequests, enumerable: false })
  Object.defineProperty(tree, 'mountBadge', {
    value: async (sessionId) => {
      const surface = mount('sidebar.session.row.trailing', { sessionId })
      badgeSurfaces.push(surface)
      await surface.passes()
      return surface.getTree()
    },
    enumerable: false,
  })
  Object.defineProperty(tree, 'mountBadges', {
    value: async (sessionIds) => {
      const surfaces = sessionIds.map((sessionId) => {
        const surface = mount('sidebar.session.row.trailing', { sessionId })
        badgeSurfaces.push(surface)
        return surface
      })
      await Promise.all(surfaces.map((surface) => surface.passes()))
      return surfaces.map((surface) => surface.getTree())
    },
    enumerable: false,
  })
  Object.defineProperty(tree, 'passBadges', {
    value: async () => {
      for (const surface of badgeSurfaces) await surface.passes()
      return badgeSurfaces.map((surface) => surface.getTree())
    },
    enumerable: false,
  })
  Object.defineProperty(tree, 'registered', { value: registered, enumerable: false })
  Object.defineProperty(tree, 'registeredTabs', { value: registeredTabs, enumerable: false })
  Object.defineProperty(tree, 'provideSidebarServices', {
    value: () => {
      sidebarServicesReady = true
      reconcileInjects()
      return registeredTabs.map((definition) => definition.id)
    },
    enumerable: false,
  })
  Object.defineProperty(tree, 'withdrawSidebarServices', {
    value: () => {
      sidebarServicesReady = false
      reconcileInjects()
      return registeredTabs.map((definition) => definition.id)
    },
    enumerable: false,
  })
  Object.defineProperty(tree, 'openedTabs', { value: openedTabs, enumerable: false })
  Object.defineProperty(tree, 'closedTabs', { value: closedTabs, enumerable: false })
  Object.defineProperty(tree, 'focusedTabs', { value: focusedTabs, enumerable: false })
  Object.defineProperty(tree, 'sidebarState', {
    value: {
      get expanded() { return sidebarExpanded },
      set expanded(value) { sidebarExpanded = value },
      get activeTabId() { return activeTabId },
      set activeTabId(value) { activeTabId = value },
      get expands() { return sidebarExpands },
    },
    enumerable: false,
  })
  Object.defineProperty(tree, 'tickWatch', {
    value: async () => {
      for (const interval of [...intervals.values()]) interval.fn()
      await new Promise((resolve) => setTimeout(resolve, 12))
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    enumerable: false,
  })
  Object.defineProperty(tree, 'setWatchReply', { value: (reply) => { watchReply = reply }, enumerable: false })
  Object.defineProperty(tree, 'setMountedSession', { value: (value) => { mountedSession = value }, enumerable: false })
  Object.defineProperty(tree, 'watchIntervals', { get: () => [...intervals.values()], enumerable: false })
  // Re-run a registered surface with fresh hooks: the stand-in for the user
  // clicking the sidebar capsule a second time (the dock handoff mounts anew
  // on every capsule click).
  Object.defineProperty(tree, 'remount', {
    value: async (name, props) => {
      const surface = mount(name, props)
      await surface.passes()
      return surface.getTree()
    },
    enumerable: false,
  })
  return tree
}

function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findNode(child, predicate)
      if (hit) return hit
    }
    return null
  }
  if (predicate(node)) return node
  for (const child of node.children || []) {
    const hit = findNode(child, predicate)
    if (hit) return hit
  }
  return null
}

function findAllNodes(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) findAllNodes(child, predicate, found)
    return found
  }
  if (predicate(node)) found.push(node)
  for (const child of node.children || []) findAllNodes(child, predicate, found)
  return found
}

function walk(node, visit) {
  if (node === null || node === undefined) return
  if (typeof node === 'string' || typeof node === 'number') {
    visit.text(String(node))
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node === 'object') {
    if (typeof node.props?.className === 'string') visit.class(node.props.className)
    for (const child of node.children || []) walk(child, visit)
  }
}

function hasClass(node, name) {
  return typeof node?.props?.className === 'string' && node.props.className.split(/\s+/).includes(name)
}

function nodesByClass(node, name) {
  return findAllNodes(node, (candidate) => hasClass(candidate, name))
}

function nodeText(node) {
  const parts = []
  walk(node, { class() {}, text: (text) => parts.push(text) })
  return parts.join(' ')
}

function buttonLabels(node) {
  return findAllNodes(node, (candidate) => candidate.type === 'button').map((button) => nodeText(button).trim())
}

function assertReadOnlySurface(tree, options = {}) {
  assert.ok(tree.requests.length > 0, 'view did not load any read-only data')
  const writesAllowed = (request) => options.allowSettingsWrites === true && request.method === 'POST' && /\/skills\/install$|\/settings\/(username|import|mcp)$/.test(new URL(request.url, 'http://localhost').pathname)
  assert.ok(tree.requests.every((request) => request.method === 'GET' || writesAllowed(request)), `unexpected non-GET request: ${JSON.stringify(tree.requests.filter((request) => request.method !== 'GET' && !writesAllowed(request)))}`)
  for (const stale of ['/action', '/dsh-project-task/import', '/people', '/version', '/timeline', '/dsh-project-task/task']) {
    const hit = tree.requests.some((request) => {
      const pathname = new URL(request.url, 'http://localhost').pathname
      return stale === '/version' ? pathname === '/version' || pathname.endsWith('/version') : request.url.includes(stale)
    })
    assert.equal(hit, false, `stale endpoint requested: ${stale}`)
  }
  for (const removedClass of ['dpt-modal', 'dpt-modal--detail', 'dpt-detail-section']) {
    assert.equal(nodesByClass(tree, removedClass).length, 0, `deleted detail modal markup rendered: ${removedClass}`)
  }
  for (const anchor of findAllNodes(tree, (node) => node.type === 'a')) {
    assert.match(
      anchor.props.href || '',
      /^http:\/\/127\.0\.0\.1:41739\/detail\?id=prj_test#(?:T-\d+|overview|M-(?:\d{4,}|default)|S-(?:\d{4,}|default))$/,
      'task and project-structure entries must be ordinary loopback detail links',
    )
    assert.equal(anchor.props.target, '_blank')
    assert.equal(anchor.props.rel, 'noopener noreferrer')
    assert.equal(typeof anchor.props.onClick, 'function', 'ordinary clicks are delegated to the native DSH sidebar opener')
  }
  assert.equal(nodesByClass(tree, 'input').length, 0)
  assert.equal(nodesByClass(tree, 'textarea').length, 0)
  const selects = findAllNodes(tree, (node) => node.type === 'select')
  assert.ok(selects.every((node) => hasClass(node, 'dpt-pref-select') && node.props['data-pref'] === 'owner'), 'only the contextual owner filter remains on the Tasks tab; sort belongs to Settings')
  const visible = nodeText(tree)
  assert.equal(/\bptask\b/i.test(visible), false, `view must not render ptask commands or wording: ${visible}`)
  for (const token of ['--evidence', '--version', '--title', '--priority', '--reason', '--note', '交给 Agent：', 'Ask the Agent:']) {
    assert.equal(visible.includes(token), false, `view still exposes command guidance token: ${token}`)
  }
  for (const staleClass of ['dpt-table', 'dpt-tab', 'dpt-quick', 'dpt-bar', 'dpt-bulkbar', 'dpt-page-btn', 'dpt-pages', 'dpt-people', 'dpt-tree', 'dpt-tree-row']) {
    assert.equal(nodesByClass(tree, staleClass).length, 0, `old board class rendered: ${staleClass}`)
  }
  for (const staleText of ['任务看板', '全局任务树', '回到聚焦', '批量归档']) {
    assert.equal(visible.includes(staleText), false, `stale view copy rendered: ${staleText}`)
  }
  const forbiddenButtons = /^(开始|完成|添加|指派|阻塞|恢复|释放|归档|批量归档|编辑|删除|新建|一键安装|全部任务)$/
  assert.equal(buttonLabels(tree).some((label) => forbiddenButtons.test(label)), false, `unexpected task-mutating buttons: ${buttonLabels(tree).join(' | ')}`)
}

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-client-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function viewState(root) {
  const state = await getState(root, CONFIG, {})
  state.actor = { actor: 'tester', person: 'tester', source: 'git', gitName: 'tester', hasPrefix: false }
  return state
}

async function clickText(getTree, text) {
  const button = findNode(getTree(), (node) => node?.type === 'button' && nodeText(node).trim() === text)
  assert.ok(button, `button not found: ${text}`)
  await button.props.onClick()
}

async function clickButton(tree, setting, value) {
  const button = findNode(tree, (node) => node?.type === 'button' && node.props['data-setting'] === setting && node.props['data-value'] === value)
  assert.ok(button, `settings button not found: ${setting}=${value}`)
  await button.props.onClick()
}

function leafRows(tree) {
  return findAllNodes(tree, (node) => hasClass(node, 'dpt-pano-task-row') && !hasClass(node, 'dpt-pano-task-row--parent'))
}

function leafTitles(tree) {
  return leafRows(tree).map((row) => nodeText(findNode(row, (node) => hasClass(node, 'dpt-pano-task-title'))).trim())
}

function prefSelect(tree, pref) {
  return findNode(tree, (node) => node?.type === 'select' && node.props['data-pref'] === pref)
}

async function setPref(getTree, pref, value) {
  const select = prefSelect(getTree(), pref)
  assert.ok(select, `preference select missing: ${pref}`)
  select.props.onChange({ target: { value } })
}

function selectedStatus(tree) {
  const selected = nodesByClass(tree, 'dpt-status-btn--on')
  assert.equal(selected.length, 1, 'exactly one status filter must be selected')
  return nodeText(selected[0]).trim()
}

function runTaskCli(root, args) {
  const result = spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv(),
  })
  assert.equal(result.status, 0, `${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  return result
}

test('default view is the read-only focus board with one recommendation and no commands', async () => {
  await withRoot(async (root) => {
    const low = await act(root, CONFIG, { action: 'create', title: '低优先整理', priority: 'P2', urgency: 3, by: 'tester' }, 'tester')
    const high = await act(root, CONFIG, { action: 'create', title: '先验证关键路径', priority: 'P0', urgency: 5, notes: '把最关键的路径先验证通。', by: 'tester' }, 'tester')
    const finished = await act(root, CONFIG, { action: 'create', title: '已经做完的任务', priority: 'P0', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: finished.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: finished.task.id, version: 'test1', evidence: '已核对', by: 'tester' }, 'tester')
    const tree = await renderClient(await viewState(root))

    assert.equal(nodesByClass(tree, 'dpt-focus').length, 1)
    assert.equal(nodesByClass(tree, 'dpt-panorama').length, 0)
    assert.equal(nodesByClass(tree, 'dpt-nav-btn').length, 2)
    assert.equal(nodesByClass(tree, 'dpt-nav-btn--on').length, 1)
    assert.match(nodeText(nodesByClass(tree, 'dpt-nav-btn--on')[0]), /聚焦看板/)
    const card = findNode(tree, (node) => hasClass(node, 'dpt-focus-card'))
    assert.ok(card, 'focus card missing')
    assert.equal(card.props['data-task'], high.task.id)
    const cardText = nodeText(card)
    assert.match(cardText, /先验证关键路径/)
    assert.match(cardText, /把最关键的路径先验证通/)
    assert.match(cardText, /建议优先关注/)
    assert.match(nodeText(tree), /P0 优先/)
    assert.equal(nodesByClass(tree, 'dpt-focus-next-row').length, 1)
    assert.ok(nodeText(tree).includes('低优先整理'))
    assert.ok(!nodeText(tree).includes('已经做完的任务'), 'completed task stays out of the focus recommendation')
    assert.ok(nodeText(tree).includes('想做什么，直接告诉 Agent 即可'))
    assert.deepEqual([...new Set(buttonLabels(tree))].sort(), ['任务全景', '刷新', '导出', '在会话中打开', '聚焦看板'].sort())
    const cardLink = findNode(tree, (node) => hasClass(node, 'dpt-focus-card'))
    assert.equal(cardLink.type, 'a', 'the recommended task item itself is a native link')
    assert.equal(cardLink.props.href, `http://127.0.0.1:41739/detail?id=prj_test#${high.task.id}`)
    assert.equal(typeof cardLink.props.onClick, 'function', 'ordinary click is delegated to the native DSH handler')
    assert.equal(findAllNodes(tree, (node) => node.type === 'button' && nodeText(node).trim() === '详情').length, 0, 'old JS detail button is gone')
    assert.equal(nodesByClass(tree, 'dpt-focus-next-row')[0].type, 'a')
    assert.equal(nodesByClass(tree, 'dpt-focus-next-row')[0].props.href, `http://127.0.0.1:41739/detail?id=prj_test#${low.task.id}`)
    let prevented = false
    cardLink.props.onClick({ button: 0, preventDefault: () => { prevented = true } })
    assert.equal(prevented, true, 'native sidebar handoff prevents a second external navigation')
    assert.equal(tree.openedLinks.length, 1)
    assert.equal(tree.openedLinks[0].kind, 'browser', 'task link opens in the DSH right sidebar like a message link')
    assert.equal(tree.openedLinks[0].params.url, cardLink.props.href)
    assert.equal(tree.externalLinks.length, 0, 'sidebar mode must not open a separate browser tab')
    // Modified clicks keep native browser behavior (no forced sidebar open).
    cardLink.props.onClick({ button: 0, ctrlKey: true, preventDefault: () => { prevented = 'ctrl' } })
    assert.equal(prevented, true)
    assert.equal(tree.openedLinks.length, 1)
    assertReadOnlySurface(tree)
  })
})

test('task links follow the native Chat link-opening preference instead of hard-coding a destination', async () => {
  await withRoot(async (root) => {
    await act(root, CONFIG, { action: 'create', title: '链接目的地验证', priority: 'P1', by: 'tester' }, 'tester')
    const state = await viewState(root)
    const external = await renderClient(state, { linkOpening: 'new-tab' })
    const card = findNode(external, (node) => hasClass(node, 'dpt-focus-card'))
    let prevented = false
    card.props.onClick({ button: 0, preventDefault: () => { prevented = true } })
    assert.equal(prevented, true)
    assert.equal(external.openedLinks.length, 0, 'new-tab preference must not force sidebar opening')
    assert.equal(external.externalLinks.length, 1)
    assert.deepEqual(external.externalLinks[0], { url: card.props.href, target: '_blank', features: 'noopener,noreferrer' })

    const noBridge = await renderClient(state, { noSidebar: true })
    const fallback = findNode(noBridge, (node) => hasClass(node, 'dpt-focus-card'))
    let fallbackPrevented = false
    fallback.props.onClick({ button: 0, preventDefault: () => { fallbackPrevented = true } })
    assert.equal(fallbackPrevented, false, 'without the native bridge, the anchor keeps its target=_blank browser behavior')
    assert.equal(noBridge.openedLinks.length, 0)
    assert.equal(noBridge.externalLinks.length, 0)
  })
})

test('focus continues the acting person\'s in-progress task before queued work', async () => {
  await withRoot(async (root) => {
    await act(root, CONFIG, { action: 'create', title: '排队中的事项', priority: 'P0', by: 'tester' }, 'tester')
    const doing = await act(root, CONFIG, { action: 'create', title: '我正在推进的事', priority: 'P1', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: doing.task.id, by: 'tester' }, 'tester')
    const tree = await renderClient(await viewState(root))
    const card = findNode(tree, (node) => hasClass(node, 'dpt-focus-card'))
    assert.ok(card)
    assert.equal(card.props['data-task'], doing.task.id)
    assert.match(nodeText(card), /我正在推进的事/)
    assert.match(nodeText(card), /正在推进/)
    assert.match(nodeText(tree), /由你负责/)
    assert.ok(!nodeText(card).includes('排队中的事项'))
    assert.match(nodeText(findNode(tree, (node) => hasClass(node, 'dpt-focus-next'))), /排队中的事项/)
    assertReadOnlySurface(tree)
  })
})

test('focus card opens the linked task session through uiWorkspace when available', async () => {
  await withRoot(async (root) => {
    const doing = await act(root, CONFIG, { action: 'create', title: '关联会话的任务', priority: 'P1', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: doing.task.id, by: 'tester' }, 'tester')
    const state = await viewState(root)
    const task = state.board.tasks.find((entry) => entry.id === doing.task.id)
    task.holderSession = 'session-holder'
    task.createdSession = 'session-created'

    const tree = await renderClient(state)
    const open = findNode(tree, (node) => node.type === 'button' && nodeText(node).trim() === '在会话中打开')
    assert.ok(open, 'session action rendered for a task with a linked session')
    let prevented = false
    let stopped = false
    open.props.onClick({ preventDefault: () => { prevented = true }, stopPropagation: () => { stopped = true } })
    assert.equal(prevented, true)
    assert.equal(stopped, true)
    assert.deepEqual(tree.openedSessions, ['session-holder'], 'prefers the live holder session')
    assertReadOnlySurface(tree)

    // Falls back to the creator session when no holder session is recorded.
    task.holderSession = null
    const fallbackTree = await renderClient(state)
    const fallback = findNode(fallbackTree, (node) => node.type === 'button' && nodeText(node).trim() === '在会话中打开')
    fallback.props.onClick({ preventDefault() {}, stopPropagation() {} })
    assert.deepEqual(fallbackTree.openedSessions, ['session-created'])

    // Without a linked session or DSH's navigation service the action stays absent.
    task.createdSession = null
    const noSession = await renderClient(state)
    assert.equal(findAllNodes(noSession, (node) => node.type === 'button' && nodeText(node).trim() === '在会话中打开').length, 0)
    task.createdSession = 'session-created'
    const noService = await renderClient(state, { noUiWorkspace: true })
    assert.equal(findAllNodes(noService, (node) => node.type === 'button' && nodeText(node).trim() === '在会话中打开').length, 0)
  })
})

test('sidebar session rows show a batched read-only task badge only for sessions with project tasks', async () => {
  await withRoot(async (root) => {
    await act(root, CONFIG, { action: 'create', title: '徽标测试任务', priority: 'P1', by: 'tester' }, 'tester')
    const state = await viewState(root)
    const busy = { counts: { open: 2, doing: 1, blocked: 1, active: 4, done: 3, cancelled: 0, total: 8 } }
    const doneOnly = { counts: { open: 0, doing: 0, blocked: 0, active: 0, done: 2, cancelled: 0, total: 2 } }
    const zero = { counts: { open: 0, doing: 0, blocked: 0, active: 0, done: 0, cancelled: 0, total: 0 } }
    const tree = await renderClient(state, {
      surface: 'badges',
      sessionBadges: { 'session-a': busy, 'session-b': busy, 'session-done': doneOnly, 'session-zero': zero },
    })
    assert.equal(tree.registered['sidebar.session.row.trailing'].options.order, 20)
    assert.equal(tree.registered['sidebar.session.row.trailing'].options.label, undefined, 'non-interactive trailing icon needs no projected label')

    await tree.mountBadges(['session-a', 'session-b', 'session-none', 'session-done', 'session-zero'])
    for (let attempt = 0; attempt < 50 && tree.badgeRequests.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(tree.badgeRequests.length, 1, 'all mounted session rows share one batch request')
    assert.deepEqual(tree.badgeRequests[0].ids, ['session-a', 'session-b', 'session-none', 'session-done', 'session-zero'])
    await new Promise((resolve) => setTimeout(resolve, 30))
    const [badgeA, badgeB, badgeNone, badgeDone, badgeZero] = await tree.passBadges()

    const badgeNode = (row) => {
      const found = nodesByClass(row, 'dpt-session-badge')
      assert.equal(found.length, 1)
      return found[0]
    }
    const nodeA = badgeNode(badgeA)
    assert.ok(hasClass(nodeA, 'dpt-session-badge--warn'), 'blocked tasks take the warning tone')
    assert.equal(nodeA.type, 'span')
    assert.equal(nodeA.props['data-session-badge'], 'session-a')
    assert.equal(nodeText(nodeA).trim(), '4', 'visible badge count is unfinished tasks')
    assert.match(nodeA.props.title, /进行中 1/)
    assert.match(nodeA.props.title, /待办 2/)
    assert.match(nodeA.props.title, /受阻 1/)
    assert.match(nodeA.props.title, /已完成 3/)
    assert.equal(nodeA.props['aria-label'], nodeA.props.title)
    assert.equal(nodeA.props.role, 'img')
    assert.equal(findAllNodes(nodeA, (node) => node.type === 'button' || node.type === 'a').length, 0, 'badge is non-interactive')
    assert.equal(nodeText(badgeNode(badgeB)).trim(), '4', 'second row uses the same cached batch reply')
    assert.equal(badgeNone, null, 'sessions without project tasks render nothing')
    assert.equal(badgeZero, null, 'empty projects render nothing')
    const nodeDone = badgeNode(badgeDone)
    assert.ok(hasClass(nodeDone, 'dpt-session-badge--done'))
    assert.equal(nodeText(nodeDone).trim(), '✓')
    assert.match(nodeDone.props.title, /进行中 0/)

    // A later row for an already cached session renders immediately and fires
    // no further request while the cache is still fresh.
    const cachedA = await tree.mountBadge('session-a')
    assert.equal(nodesByClass(cachedA, 'dpt-session-badge').length, 1)
    await tree.mountBadge('session-b')
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(tree.badgeRequests.length, 1, 'cached rows do not re-request per row')

    assert.ok(tree.requests.every((request) => request.method === 'GET'), 'badges only use read-only GET')
    assert.equal(tree.requests.some((request) => request.url.includes('/session-badges?ids=')), true)

    const failing = await renderClient(state, { surface: 'badges', badgeFailure: true })
    await failing.mountBadge('session-fail')
    for (let attempt = 0; attempt < 50 && failing.badgeRequests.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await new Promise((resolve) => setTimeout(resolve, 30))
    const [errorRow] = await failing.passBadges()
    assert.equal(errorRow, null, 'failed summary lookup hides the badge without breaking rows')
    assert.equal(failing.badgeRequests.length, 1, 'a failure is cached briefly instead of retried per render')
  })
})

test('panorama shows hierarchy, leaf-only textual statuses and multi-segment progress in the shared palette', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    // org v2: 版本 → 里程碑 → 任务. Host the work under a version milestone so the
    // panorama renders the full hierarchy with a version summary row on top.
    await store.createVersion({ code: 'v1.0.0', name: '首个发布', description: '验证全景层级与进度' }, 'tester')
    const created = await store.createMilestone({ name: '发布主线', description: '完成发布准备与验收', deliverable: '发布就绪', versionCode: 'v1.0.0' }, 'tester')
    const milestoneCode = created.result.milestone.code
    const parent = await act(root, CONFIG, { action: 'create', title: '发布准备', priority: 'P1', milestoneCode, by: 'tester' }, 'tester')
    const leaf = (title, extra = {}) => act(root, CONFIG, { action: 'create', title, parentId: parent.task.id, milestoneCode, by: 'tester', ...extra }, 'tester')
    await leaf('整理上线清单', { priority: 'P0', urgency: 3, tags: ['发布'] })
    const doing = await leaf('验证回滚脚本', { priority: 'P1', urgency: 3 })
    await act(root, CONFIG, { action: 'start', id: doing.task.id, by: 'tester' }, 'tester')
    const blocked = await leaf('等待灰度审批', { priority: 'P1', urgency: 3 })
    await act(root, CONFIG, { action: 'block', id: blocked.task.id, reason: '等审批', by: 'tester' }, 'tester')
    const done = await leaf('完成冒烟测试', { priority: 'P0', urgency: 5, tags: ['发布'] })
    await act(root, CONFIG, { action: 'start', id: done.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: done.task.id, version: 'v1.0.0', evidence: '集成测试通过', by: 'tester' }, 'tester')
    const cancelled = await leaf('取消旧版入口', { priority: 'P2', urgency: 3 })
    await act(root, CONFIG, { action: 'start', id: cancelled.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'update', id: cancelled.task.id, status: 'cancelled', force: true, by: 'tester', person: 'tester' }, 'tester', { cwd: root })

    const tree = await renderClient(await viewState(root), {
      interact: [
        async ({ getTree }) => clickText(getTree, '任务全景'),
        async ({ getTree }) => clickText(getTree, '全部'),
      ],
    })
    assert.equal(nodesByClass(tree, 'dpt-panorama').length, 1)
    assert.equal(nodesByClass(tree, 'dpt-focus').length, 0)
    assert.match(nodeText(findNode(tree, (node) => hasClass(node, 'dpt-pano-title'))), /任务全景/)
    assert.deepEqual(nodesByClass(tree, 'dpt-status-btn').map((node) => nodeText(node).trim()), ['活跃', '进行中', '可开始', '受阻', '已完成', '已取消', '全部'])
    assert.equal(selectedStatus(tree), '全部')

    const rows = leafRows(tree)
    assert.equal(rows.length, 5)
    assert.deepEqual(leafTitles(tree), ['验证回滚脚本', '整理上线清单', '等待灰度审批', '完成冒烟测试', '取消旧版入口'])
    const expected = {
      整理上线清单: ['可开始', 'info'],
      验证回滚脚本: ['进行中', 'debug'],
      等待灰度审批: ['受阻', 'warn'],
      完成冒烟测试: ['已完成', 'success'],
      取消旧版入口: ['已取消', 'error'],
    }
    for (const [title, [label, tone]] of Object.entries(expected)) {
      const row = rows.find((candidate) => nodeText(candidate).includes(title))
      assert.ok(row, `leaf row missing: ${title}`)
      assert.ok(row.props.className.split(/\s+/).includes(`dpt-tone--${tone}`), `${title} tone mismatch`)
      const labels = nodesByClass(row, 'dpt-pano-status')
      assert.equal(labels.length, 1, `${title} should have one text status label`)
      assert.equal(nodeText(labels[0]).trim(), label)
    }
    const doneRow = rows.find((candidate) => nodeText(candidate).includes('完成冒烟测试'))
    const doneText = nodeText(doneRow)
    for (const part of [done.task.id, '完成冒烟测试', 'P0', 'tester', '版本 v1.0.0']) {
      assert.ok(doneText.includes(part), `useful task info missing from leaf row: ${part} in ${doneText}`)
    }
    assert.ok(nodesByClass(doneRow, 'dpt-pano-version').length === 1)
    for (const forbidden of ['非常紧急', '紧急', '普通', '发布']) {
      assert.equal(doneText.includes(forbidden), false, `removed urgency/tag value leaked into leaf row: ${forbidden}`)
    }
    const allVisibleText = nodeText(tree)
    for (const forbidden of ['非常紧急', '紧急', '普通', '不紧急', '可延后']) {
      assert.equal(allVisibleText.includes(forbidden), false, `urgency wording is still visible: ${forbidden}`)
    }

    const summaries = [
      findNode(tree, (node) => hasClass(node, 'dpt-pano-versionbox-head')),
      findNode(tree, (node) => hasClass(node, 'dpt-pano-milestone-head')),
      findNode(tree, (node) => hasClass(node, 'dpt-pano-task-row--parent')),
    ]
    for (const header of summaries) {
      assert.ok(header, 'summary row missing')
      assert.equal(nodesByClass(header, 'dpt-pano-status').length, 0, `summary row must not show a text status: ${nodeText(header)}`)
      const text = nodeText(header)
      if (!hasClass(header, 'dpt-pano-versionbox-head')) {
        for (const label of ['可开始', '进行中', '受阻', '已完成', '已取消']) assert.equal(text.includes(label), false, `summary row exposes status word ${label}: ${text}`)
      }
      const segments = nodesByClass(header, 'dpt-progress-seg')
      assert.equal(segments.length, 5, `summary bar should show five status segments: ${nodeText(header)}`)
      assert.deepEqual(segments.map((segment) => ['success', 'debug', 'warn', 'info', 'error'].find((tone) => segment.props.className.includes(`dpt-tone--${tone}`))), ['success', 'debug', 'warn', 'info', 'error'])
      assert.ok(segments.every((segment) => segment.props.style.width === '20%'))
      assert.equal(nodesByClass(header, 'dpt-progress-track').length, 1)
      assert.match(nodeText(findNode(header, (node) => hasClass(node, 'dpt-pano-progress'))), /1\/5/)
    }

    const overall = findNode(tree, (node) => hasClass(node, 'dpt-pano-overall'))
    assert.ok(overall, 'overall progress missing')
    assert.match(nodeText(overall), /总体进度/)
    assert.match(nodeText(overall), /1\/5/)
    assert.equal(nodesByClass(overall, 'dpt-progress-seg').length, 5)
    assert.match(nodeText(tree), /父任务/)
    assert.match(nodeText(tree), /里程碑/)
    assert.match(nodeText(tree), /版本/)
    assert.ok(!nodeText(tree).includes('全局任务树'))
    assertReadOnlySurface(tree)
  })
})

test('status single-select, owner filter and in-status sort persist; sort is driven from the native settings page', async () => {
  await withRoot(async (root) => {
    const create = async (title, priority, by = 'tester') =>
      (await act(root, CONFIG, { action: 'create', title, priority, by, person: by }, by)).task
    const a = await create('A 进行中低优先', 'P2')
    const b = await create('B 进行中高优先', 'P0')
    const g = await create('G 进行中他人负责', 'P2', 'alice')
    const c = await create('C 可开始待办', 'P1')
    const d = await create('D 受阻待办', 'P1')
    const e = await create('E 已完成事项', 'P0')
    const f = await create('F 已取消事项', 'P1')
    for (const task of [a, b, g]) await act(root, CONFIG, { action: 'start', id: task.id, by: task === g ? 'alice' : 'tester', person: task === g ? 'alice' : 'tester' }, task === g ? 'alice' : 'tester')
    for (const task of [d, e, f]) await act(root, CONFIG, { action: 'start', id: task.id, by: 'tester', person: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'block', id: d.id, reason: '等外部审批', by: 'tester', person: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: e.id, version: 'v1.0.0', evidence: '已验收', by: 'tester', person: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'update', id: f.id, status: 'cancelled', force: true, by: 'tester', person: 'tester' }, 'tester', { cwd: root })
    const state = await viewState(root)
    const stamps = {
      A: ['2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z'],
      B: ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
      G: ['2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z'],
      C: ['2026-01-04T00:00:00.000Z', '2026-01-04T00:00:00.000Z'],
      D: ['2026-01-05T00:00:00.000Z', '2026-01-05T00:00:00.000Z'],
      E: ['2026-01-06T00:00:00.000Z', '2026-01-06T00:00:00.000Z'],
      F: ['2026-01-07T00:00:00.000Z', '2026-01-07T00:00:00.000Z'],
    }
    for (const task of state.board.tasks) {
      const stamp = stamps[task.title[0]]
      task.createdAt = stamp[0]
      task.updatedAt = stamp[1]
    }
    assert.ok(c && c.status === 'open', 'ready fixture should stay open')
    // Keep one legacy unassigned open row: newly created rows now default to
    // their creator, but old ledgers can still contain holder-less work.
    const legacyOpen = state.board.tasks.find((task) => task.title.startsWith('C '))
    legacyOpen.holder = null
    legacyOpen.holderSession = null
    legacyOpen.claimedAt = null
    // A legacy row may still carry different casing; the owner option and filter must still merge it with tester.
    state.board.tasks.find((task) => task.title.startsWith('D ')).holder = 'TESTER'
    const storage = {}
    const checked = []
    const finalTree = await renderClient(state, {
      storage,
      interact: [
        async ({ getTree }) => clickText(getTree, '任务全景'),
        async ({ getTree }) => {
          const tree = getTree()
          assert.equal(selectedStatus(tree), '活跃')
          assert.equal(prefSelect(tree, 'owner').props.value, 'all')
          assert.equal(prefSelect(tree, 'sort'), null, 'sort selector is absent from the main panorama toolbar')
          assert.deepEqual(leafTitles(tree), ['B 进行中高优先', 'A 进行中低优先', 'G 进行中他人负责', 'C 可开始待办', 'D 受阻待办'])
          const toolbar = findNode(tree, (node) => hasClass(node, 'dpt-pano-toolbar'))
          assert.ok(nodesByClass(toolbar, 'dpt-status-btn').length >= 5)
          assert.ok(findAllNodes(toolbar, (node) => node.type === 'select' && node.props['data-pref'] === 'owner').length === 1, 'the contextual owner filter stays with the status filter')
          assert.equal(findAllNodes(toolbar, (node) => node.type === 'select' && node.props['data-pref'] === 'sort').length, 0, 'sort is no longer a main-view control')
          assert.equal(nodesByClass(toolbar, 'dpt-sort-control').length, 0)
          const ownerOptions = findAllNodes(prefSelect(tree, 'owner'), (node) => node.type === 'option').map((node) => [node.props.value, nodeText(node)])
          assert.equal(ownerOptions.filter(([value, label]) => label.toLowerCase() === 'tester').length, 1, 'case variants of an owner must yield one option')
          checked.push(...findAllNodes(tree, (node) => node.props?.role === 'radio' && node.props['aria-checked'] === true).map((node) => nodeText(node).trim()))
        },
        async ({ getTree }) => clickText(getTree, '全部'),
        async ({ getTree }) => {
          assert.deepEqual(leafTitles(getTree()), ['B 进行中高优先', 'A 进行中低优先', 'G 进行中他人负责', 'C 可开始待办', 'D 受阻待办', 'E 已完成事项', 'F 已取消事项'])
        },
        async ({ getTree }) => clickText(getTree, '已完成'),
        async ({ getTree }) => {
          assert.equal(selectedStatus(getTree()), '已完成')
          assert.deepEqual(leafTitles(getTree()), ['E 已完成事项'])
        },
        async ({ getTree }) => clickText(getTree, '已取消'),
        async ({ getTree }) => {
          assert.equal(selectedStatus(getTree()), '已取消')
          assert.deepEqual(leafTitles(getTree()), ['F 已取消事项'])
          assert.ok(hasClass(leafRows(getTree())[0], 'dpt-tone--error'))
        },
        async ({ getTree }) => clickText(getTree, '活跃'),
        async ({ getTree }) => setPref(getTree, 'owner', 'tester'),
        async ({ mountSettings }) => {
          const settings = await mountSettings()
          await clickButton(settings, 'sort', 'updated')
        },
        async ({ getTree }) => {
          assert.deepEqual(leafTitles(getTree()), ['A 进行中低优先', 'B 进行中高优先', 'D 受阻待办'], 'sort changed to recently updated while the tester owner filter stayed in the Tasks tab')
        },
      ],
    })
    assert.equal(selectedStatus(finalTree), '活跃')
    assert.equal(prefSelect(finalTree, 'owner').props.value, 'tester')
    assert.equal(prefSelect(finalTree, 'sort'), null)
    assert.deepEqual(leafTitles(finalTree), ['A 进行中低优先', 'B 进行中高优先', 'D 受阻待办'])
    assert.ok(nodesByClass(finalTree, 'dpt-pano-version').length === 0)
    assertReadOnlySurface(finalTree)

    const stored = JSON.parse(storage['dsh-project-task-view-prefs-v1'])
    assert.deepEqual(stored, { view: 'panorama', status: 'active', owner: 'tester', sort: 'updated' })

    // A brand-new component instance using the same browser storage reopens with the saved view and preferences.
    let reopened
    const reopenedTree = await renderClient(state, {
      storage,
      interact: [
        async ({ getTree }) => { reopened = getTree() },
      ],
    })
    assert.equal(selectedStatus(reopened), '活跃')
    assert.equal(prefSelect(reopened, 'owner').props.value, 'tester')
    assert.deepEqual(leafTitles(reopened), ['A 进行中低优先', 'B 进行中高优先', 'D 受阻待办'])
    assert.equal(nodesByClass(reopenedTree, 'dpt-panorama').length, 1)
    assertReadOnlySurface(reopenedTree)

    // Filtering to an owner with no visible active work yields a read-only empty explanation, not an error.
    let empty
    const emptyTree = await renderClient(state, {
      storage: { 'dsh-project-task-view-prefs-v1': JSON.stringify({ view: 'panorama', status: 'done', owner: 'alice', sort: 'priority' }) },
      interact: [
        async ({ getTree }) => { empty = getTree() },
      ],
    })
    assert.equal(selectedStatus(empty), '已完成')
    assert.equal(nodesByClass(empty, 'dpt-pano-empty').length, 1)
    assert.match(nodeText(empty), /没有符合条件的任务/)
    assertReadOnlySurface(emptyTree)
  })
})

test('focus and panorama switches persist the preferred view; empty states only describe tasks', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const focus = await renderClient(state)
    assert.equal(nodesByClass(focus, 'dpt-focus-empty').length, 1)
    assert.match(nodeText(focus), /这里还没有任务/)
    assert.match(nodeText(focus), /想做什么，直接告诉 Agent 即可/)
    assert.deepEqual([...new Set(buttonLabels(focus))].sort(), ['任务全景', '刷新', '导出', '聚焦看板'].sort())
    assertReadOnlySurface(focus)

    const backHome = await renderClient(state, {
      interact: [
        async ({ getTree }) => clickText(getTree, '任务全景'),
        async ({ getTree }) => {
          assert.equal(nodesByClass(getTree(), 'dpt-pano-empty').length, 1)
          assert.match(nodeText(getTree()), /还没有任务/)
          assert.match(nodeText(getTree()), /告诉 Agent 想做什么/)
          assert.equal(nodesByClass(getTree(), 'dpt-focus').length, 0)
          await clickText(getTree, '聚焦看板')
        },
      ],
    })
    assert.equal(nodesByClass(backHome, 'dpt-focus').length, 1)
    assert.equal(nodesByClass(backHome, 'dpt-panorama').length, 0)
    assertReadOnlySurface(backHome)
  })
})

test('plugin-page settings own view, sort, usernames and backups, update an open Tasks tab, and persist for the next visit', async () => {
  await withRoot(async (root) => {
    const first = await act(root, CONFIG, { action: 'create', title: '较早日期的任务', priority: 'P0', by: 'tester' }, 'tester')
    const second = await act(root, CONFIG, { action: 'create', title: '较新日期的任务', priority: 'P2', by: 'tester' }, 'tester')
    const state = await viewState(root)
    state.board.tasks.find((task) => task.id === first.task.id).updatedAt = '2026-01-01T00:00:00.000Z'
    state.board.tasks.find((task) => task.id === second.task.id).updatedAt = '2026-01-09T00:00:00.000Z'
    const storage = {}
    let settings = null
    const tree = await renderClient(state, {
      storage,
      interact: [
        async ({ mountSettings }) => {
          settings = await mountSettings()
          assert.equal(nodesByClass(settings, 'dpt-settings').length, 1)
          const option = (setting, value) => findNode(settings, (node) => node?.type === 'button' && node.props['data-setting'] === setting && node.props['data-value'] === value)
          const field = (name) => findNode(settings, (node) => node.props?.['data-field'] === name)
          const action = (name) => findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === name)
          assert.equal(option('view', 'focus').props['aria-checked'], true)
          assert.equal(option('view', 'panorama').props['aria-checked'], false)
          assert.equal(option('sort', 'priority').props['aria-checked'], true)
          assert.deepEqual([...new Set(buttonLabels(settings))].sort(), ['任务', '任务全景', '保存 MCP 配置', '保存任务模式设置', '保存全局用户名', '保存提示词', '保存活跃范围', '保存项目用户名', '内容与索引', '刷新运行状态', '同步到所选 agent', '同步到 DSH agent', '复制配置', '显示与数据', 'MCP 服务', '恢复默认', '导入备份', '导出备份', '状态 → 创建时间', '状态 → 优先级', '状态 → 最近更新', '聚焦看板'].sort())
          assert.equal(field('global-username').props.value, '')
          assert.equal(field('project-username').props.value, '')
          assert.equal(field('project-picker').props.value, '1')
          assert.equal(nodesByClass(settings, 'dpt-settings-select').length, 18, 'project picker, gear, stop point, 12 permission selects, MCP transport, sync transport and copy format')
          assert.equal(nodesByClass(settings, 'dpt-settings-input').length, 16, 'two usernames, two numeric task mode limits, the hot-version count N, four MCP inputs and seven agent target paths')
          await clickButton(settings, 'view', 'panorama')
          settings = await mountSettings()
          assert.equal(findNode(settings, (node) => node?.type === 'button' && node.props['data-setting'] === 'view' && node.props['data-value'] === 'panorama').props['aria-checked'], true)
          await clickButton(settings, 'sort', 'updated')
          settings = await mountSettings()
          assert.equal(findNode(settings, (node) => node?.type === 'button' && node.props['data-setting'] === 'sort' && node.props['data-value'] === 'updated').props['aria-checked'], true)

          // MCP settings: form values, masked token, runtime status and save payload.
          const mcpSection = () => findNode(settings, (node) => node.props?.['data-section'] === 'mcp')
          assert.equal(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-host').props.value, '127.0.0.1')
          assert.equal(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-port').props.value, 41740)
          assert.equal(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-path').props.value, '/mcp')
          assert.equal(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-transport').props.value, 'stdio')
          assert.match(nodeText(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-token-state')), /未设置 token/)
          assert.match(nodeText(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-runtime-state')), /运行中/)
          assert.match(nodeText(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-runtime-url')), /http:\/\/127\.0\.0\.1:41740\/mcp/)
          assert.match(nodeText(mcpSection()), /状态来自 mcp-state\.json/)
          findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-port').props.onChange({ target: { value: '41888' } })
          findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-transport').props.onChange({ target: { value: 'http' } })
          findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-token').props.onChange({ target: { value: 'new-secret-token' } })
          settings = await mountSettings()
          await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'save-mcp').props.onClick()
          settings = await mountSettings()
          assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /MCP 配置已保存/)
          assert.equal(nodeText(settings).includes('new-secret-token'), false, 'the token never appears in rendered text')
          assert.equal(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-token').props.value, '', 'the token input is cleared after save')
          assert.match(nodeText(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-token-state')), /已设置 token/)
          assert.equal(findNode(mcpSection(), (node) => node.props?.['data-field'] === 'mcp-port').props.value, 41888)

          // Configured usernames: global is the fallback and project overrides it.
          field('global-username').props.onChange({ target: { value: '全局甲' } })
          settings = await mountSettings()
          await action('save-global-username').props.onClick()
          settings = await mountSettings()
          assert.equal(findNode(settings, (node) => node.props?.['data-field'] === 'global-username').props.value, '全局甲')
          findNode(settings, (node) => node.props?.['data-field'] === 'project-username').props.onChange({ target: { value: '项目乙' } })
          settings = await mountSettings()
          await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'save-project-username').props.onClick()
          settings = await mountSettings()
          assert.equal(findNode(settings, (node) => node.props?.['data-field'] === 'project-username').props.value, '项目乙')
          assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /用户名已保存/)

          // JSON backup download and restore both target the selected project.
          await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'export-backup').props.onClick()
          settings = await mountSettings()
          assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /备份已导出/)
          await findNode(settings, (node) => node.props?.['data-field'] === 'backup-file').props.onChange({
            target: { files: [{ text: async () => JSON.stringify({ tasks: 2, archived: 1 }) }], value: 'ptask-backup-demo.json' },
          })
          settings = await mountSettings()
          assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /备份已导入.*2 \/ 1/)

          // The Tasks tab was mounted before Settings opened; it is not remounted below.
        },
      ],
    })
    assert.equal(nodesByClass(tree, 'dpt-panorama').length, 1)
    assert.equal(nodesByClass(tree, 'dpt-focus').length, 0)
    assert.deepEqual(leafTitles(tree), ['较新日期的任务', '较早日期的任务'])
    const mcpPosts = tree.requests.filter((request) => request.method === 'POST' && request.url.includes('/settings/mcp'))
    assert.equal(mcpPosts.length, 1)
    const mcpPayload = JSON.parse(mcpPosts[0].body)
    assert.equal(String(mcpPayload.http.port), '41888')
    assert.equal(mcpPayload.http.token, 'new-secret-token')
    assert.equal(mcpPayload.dshTransport, 'http')
    assert.deepEqual(JSON.parse(storage['dsh-project-task-view-prefs-v1']), { view: 'panorama', status: 'active', owner: 'all', sort: 'updated' })
    assert.equal(tree.mockSettings.globalUsername, '全局甲')
    assert.equal(tree.mockSettings.projects[0].username, '项目乙')
    assert.equal(tree.mockSettings.projects[0].effectiveUsername, '项目乙')
    assert.equal(tree.downloads.length, 1)
    const posts = tree.requests.filter((request) => request.method === 'POST')
    assert.deepEqual(posts.map((request) => new URL(request.url, 'http://localhost').pathname), ['/api/dsh-project-task/settings/mcp', '/api/dsh-project-task/settings/username', '/api/dsh-project-task/settings/username', '/api/dsh-project-task/settings/import'])
    assert.equal(JSON.parse(posts[0].body).dshTransport, 'http')
    assert.equal(JSON.parse(posts[1].body).scope, 'global')
    assert.equal(JSON.parse(posts[2].body).projectId, 1)
    assert.deepEqual(JSON.parse(posts[3].body), { projectId: 1, text: JSON.stringify({ tasks: 2, archived: 1 }) })
    assert.equal(tree.requests.filter((request) => request.url.includes('/settings/export?projectId=1')).length, 1)
    assertReadOnlySurface(tree, { allowSettingsWrites: true })

    const reopened = await renderClient(state, { storage })
    assert.equal(nodesByClass(reopened, 'dpt-panorama').length, 1)
    assert.deepEqual(leafTitles(reopened), ['较新日期的任务', '较早日期的任务'])

    // Stored preferences from before the Settings page existed still open the focus board.
    const legacy = await renderClient(state, { storage: { 'dsh-project-task-view-prefs-v1': JSON.stringify({ status: 'all', owner: 'tester', sort: 'created' }) } })
    assert.equal(nodesByClass(legacy, 'dpt-focus').length, 1)
    assert.equal(nodesByClass(legacy, 'dpt-panorama').length, 0)
  })
})

test('plugin settings edit mode limits and fine permissions and persist them', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    let settings = null
    const tree = await renderClient(state, {
      surface: 'settings',
      interact: [async ({ mountSettings }) => {
        settings = await mountSettings()
        const field = (name) => findNode(settings, (node) => node.props?.['data-field'] === name)
        assert.equal(field('mode-profile').props.value, '')
        field('mode-profile').props.onChange({ target: { value: 'milestone-chooser' } })
        settings = await mountSettings()
        assert.equal(findNode(settings, (node) => node.props?.['data-permission'] === 'milestones.select').props.value, 'self')
        findNode(settings, (node) => node.props?.['data-permission'] === 'milestones.structure').props.onChange({ target: { value: 'self' } })
        settings = await mountSettings()
        findNode(settings, (node) => node.props?.['data-field'] === 'limit-stop-after').props.onChange({ target: { value: 'goal' } })
        settings = await mountSettings()
        findNode(settings, (node) => node.props?.['data-field'] === 'limit-max-parallel').props.onChange({ target: { value: '4' } })
        settings = await mountSettings()
        await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'save-task-mode').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /任务模式设置已保存/)
        assert.match(findNode(settings, (node) => node.props?.['data-field'] === 'mode-profile').props.value, /project-1/)
        assert.equal(findNode(settings, (node) => node.props?.['data-field'] === 'limit-stop-after').props.value, 'goal')
        assert.equal(findNode(settings, (node) => node.props?.['data-permission'] === 'milestones.structure').props.value, 'self')
        assert.equal(findNode(settings, (node) => node.props?.['data-field'] === 'limit-max-parallel').props.value, 4)
      }],
    })
    const saved = tree.requests.filter((request) => request.method === 'POST').map((request) => JSON.parse(request.body))
    assert.equal(saved.length, 1)
    assert.equal(saved[0].defaultProfile, 'milestone-chooser')
    assert.equal(saved[0].limits.stopAfter, 'goal')
    assert.equal(saved[0].permissions['milestones.structure'], 'self')
    assert.equal(saved[0].permissions['scope.adjust'], 'ask')
    assert.equal(saved[0].limits.maxParallel, 4)
    assert.equal('superAgent' in saved[0], false)
  })
})

test('settings page groups features into tabs and hides inactive groups', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const tree = await renderClient(state, {
      surface: 'settings',
      interact: [async ({ mountSettings }) => {
        let settings = await mountSettings()
        const tab = (id) => findNode(settings, (node) => node?.type === 'button' && node.props?.['data-settings-tab'] === id)
        const section = (id) => findNode(settings, (node) => node.props?.['data-section'] === id)
        const tabbar = findNode(settings, (node) => hasClass(node, 'dpt-settings-tabs'))
        assert.equal(tabbar.props.role, 'group')
        assert.equal(tabbar.props['aria-label'], '设置分组')
        assert.equal(tab('task').props['aria-pressed'], true)
        for (const id of ['content', 'mcp', 'data']) assert.equal(tab(id).props['aria-pressed'], false)
        const visible = {
          task: ['task-mode', 'permissions', 'task-actions'],
          content: ['version-prompt', 'hot-versions'],
          mcp: ['mcp'],
          data: ['view', 'identity', 'backup'],
        }
        const assertGroup = (group) => {
          for (const [id, sections] of Object.entries(visible)) {
            for (const sectionId of sections) {
              assert.equal(section(sectionId).props.hidden, id !== group, `${sectionId} visibility in group ${group}`)
            }
          }
        }
        assertGroup('task')
        await tab('mcp').props.onClick()
        settings = await mountSettings()
        assert.equal(tab('mcp').props['aria-pressed'], true)
        assert.equal(tab('task').props['aria-pressed'], false)
        assertGroup('mcp')
        await tab('content').props.onClick()
        settings = await mountSettings()
        assertGroup('content')
        await tab('data').props.onClick()
        settings = await mountSettings()
        assertGroup('data')
        await tab('task').props.onClick()
        settings = await mountSettings()
        assertGroup('task')
      }],
    })
    assert.equal(tree.requests.some((request) => request.method === 'POST'), false, 'switching groups must not write settings')
  })
})

test('MCP settings page surfaces the missing mcpManager hint and refreshes runtime status without writing config', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const tree = await renderClient(state, {
      surface: 'settings',
      mcp: {
        ok: true,
        mcpManagerAvailable: false,
        storage: '~/.config/ptask/mcp.json',
        stateStorage: '~/.config/ptask/mcp-state.json',
        config: { enabled: true, dshTransport: 'stdio', http: { host: '127.0.0.1', port: 41740, path: '/mcp', allowRemote: false, tokenSet: false } },
        configError: null,
        runtime: { state: 'not-running', running: false, pid: null, pidAlive: false, host: null, port: null, path: null, url: null, updatedAt: null, applyError: null, applyErrorAt: null },
      },
      interact: [async ({ mountSettings }) => {
        let settings = await mountSettings()
        let section = findNode(settings, (node) => node.props?.['data-section'] === 'mcp')
        assert.match(nodeText(section), /缺少 mcpManager 服务/)
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-field'] === 'mcp-runtime-state')), /未运行/)
        await findNode(section, (node) => node.props?.['data-action'] === 'refresh-mcp').props.onClick()
        settings = await mountSettings()
        section = findNode(settings, (node) => node.props?.['data-section'] === 'mcp')
        assert.match(nodeText(section), /缺少 mcpManager 服务/, 'the degradation hint survives a status refresh')
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-field'] === 'mcp-token-state')), /未设置 token/)
      }],
    })
    const mcpGets = tree.requests.filter((request) => request.method === 'GET' && request.url.includes('/settings/mcp'))
    assert.ok(mcpGets.length >= 2, 'mount and refresh both read the settings view')
    assert.equal(tree.requests.some((request) => request.method === 'POST' && request.url.includes('/settings/mcp')), false, 'refresh does not write config')
  })
})

test('plugin settings view, edit, save and restore the version-notes prompt', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const tree = await renderClient(state, {
      surface: 'settings',
      interact: [async ({ mountSettings }) => {
        let settings = await mountSettings()
        let section = findNode(settings, (node) => node.props?.['data-section'] === 'version-prompt')
        assert.ok(section, 'the 提示词 section exists on the DSH plugin config page')
        assert.match(nodeText(section), /提示词/)
        assert.match(nodeText(section), /版本说明生成提示词/)
        assert.match(nodeText(section), /~\/\.config\/ptask\/version-notes-prompt\.json/)
        let textarea = findNode(section, (node) => node.props?.['data-field'] === 'version-prompt')
        assert.equal(textarea.type, 'textarea', 'prompt is an editable textarea')
        assert.equal(textarea.props.value, '# 默认版本说明提示词\n\n只写结论和三点重点。')
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-field'] === 'version-prompt-source')), /当前使用默认提示词/)
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-action'] === 'save-version-prompt')), /保存提示词/)
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-action'] === 'reset-version-prompt')), /恢复默认/)

        textarea.props.onChange({ target: { value: '# 我的提示词\n\n先写结论，再列要点。' } })
        settings = await mountSettings()
        section = findNode(settings, (node) => node.props?.['data-section'] === 'version-prompt')
        assert.equal(findNode(section, (node) => node.props?.['data-field'] === 'version-prompt').props.value, '# 我的提示词\n\n先写结论，再列要点。')
        await findNode(section, (node) => node.props?.['data-action'] === 'save-version-prompt').props.onClick()
        settings = await mountSettings()
        section = findNode(settings, (node) => node.props?.['data-section'] === 'version-prompt')
        assert.equal(findNode(section, (node) => node.props?.['data-field'] === 'version-prompt').props.value, '# 我的提示词\n\n先写结论，再列要点。', 'saved custom prompt stays in the editor')
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-field'] === 'version-prompt-source')), /当前使用自定义提示词/)
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /提示词已保存，新内容立即生效/)

        await findNode(section, (node) => node.props?.['data-action'] === 'reset-version-prompt').props.onClick()
        settings = await mountSettings()
        section = findNode(settings, (node) => node.props?.['data-section'] === 'version-prompt')
        assert.equal(findNode(section, (node) => node.props?.['data-field'] === 'version-prompt').props.value, '# 默认版本说明提示词\n\n只写结论和三点重点。', 'restore default puts the default prompt back in the editor')
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-field'] === 'version-prompt-source')), /当前使用默认提示词/)
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /已恢复默认提示词并保存生效/)
      }],
    })
    const posts = tree.requests
      .filter((request) => request.method === 'POST' && request.url.includes('/settings/version-prompt'))
      .map((request) => JSON.parse(request.body))
    assert.deepEqual(posts, [
      { projectId: 1, prompt: '# 我的提示词\n\n先写结论，再列要点。' },
      { projectId: 1, reset: true },
    ], 'save sends the edited prompt; restore sends reset: true')
    const gets = tree.requests.filter((request) => request.method === 'GET' && request.url.includes('/settings/version-prompt'))
    assert.ok(gets.length >= 1)
    assert.match(gets[0].url, /projectId=1/)
    assert.equal(tree.mockPrompt.custom, false)
    assert.equal(tree.mockPrompt.prompt, '# 默认版本说明提示词\n\n只写结论和三点重点。')
  })
})

test('plugin settings view and save the active index version count N', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const tree = await renderClient(state, {
      surface: 'settings',
      interact: [async ({ mountSettings }) => {
        let settings = await mountSettings()
        let section = findNode(settings, (node) => node.props?.['data-section'] === 'hot-versions')
        assert.ok(section, 'the 活跃索引版本数 section exists on the plugin settings page')
        assert.match(nodeText(section), /活跃索引版本数/)
        let input = findNode(section, (node) => node.props?.['data-field'] === 'hot-versions')
        assert.equal(input.type, 'input')
        assert.equal(input.props.value, '3', 'default N=3 is loaded from settings')
        assert.match(nodeText(findNode(section, (node) => node.props?.['data-field'] === 'hot-versions-meta')), /v0\.4\.1.*v0\.4\.0/)
        input.props.onChange({ target: { value: '99' } })
        settings = await mountSettings()
        section = findNode(settings, (node) => node.props?.['data-section'] === 'hot-versions')
        await findNode(section, (node) => node.props?.['data-action'] === 'save-hot-versions').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /必须是 0–20 之间的整数/)
        section = findNode(settings, (node) => node.props?.['data-section'] === 'hot-versions')
        findNode(section, (node) => node.props?.['data-field'] === 'hot-versions').props.onChange({ target: { value: '0' } })
        settings = await mountSettings()
        section = findNode(settings, (node) => node.props?.['data-section'] === 'hot-versions')
        await findNode(section, (node) => node.props?.['data-action'] === 'save-hot-versions').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /活跃范围已保存/)
        assert.equal(findNode(findNode(settings, (node) => node.props?.['data-section'] === 'hot-versions'), (node) => node.props?.['data-field'] === 'hot-versions').props.value, '0')
      }],
    })
    const posts = tree.requests.filter((request) => request.method === 'POST' && request.url.includes('/settings/hot-versions')).map((request) => JSON.parse(request.body))
    assert.deepEqual(posts, [{ hotVersions: 0, projectId: 1 }])
    assert.equal(tree.mockHotVersions.hotVersions, 0)
  })
})

test('focus shows a calm waiting state when every active task is blocked', async () => {
  await withRoot(async (root) => {
    const blocked = await act(root, CONFIG, { action: 'create', title: '等待外部结果', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'block', id: blocked.task.id, reason: '等外部确认', by: 'tester' }, 'tester')
    const tree = await renderClient(await viewState(root))
    const empty = findNode(tree, (node) => hasClass(node, 'dpt-focus-empty'))
    assert.ok(empty)
    assert.match(nodeText(empty), /现在没有可推进的任务/)
    assert.match(nodeText(empty), /暂时没有可就绪的任务/)
    assert.match(nodeText(tree), /已阻塞 1/)
    assert.equal(nodesByClass(tree, 'dpt-focus-card').length, 0)
    assertReadOnlySurface(tree)
  })
})

test('panorama task rows are native sidebar links; no old detail modal or JS detail fetch remains', async () => {
  await withRoot(async (root) => {
    const parent = await act(root, CONFIG, { action: 'create', title: '发布主任务', priority: 'P1', by: 'tester' }, 'tester')
    const child = await act(root, CONFIG, { action: 'create', title: '实现核心功能', parentId: parent.task.id, priority: 'P0', urgency: 5, tags: ['backend-only'], by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: child.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: child.task.id, version: 'v2.0.0', evidence: '集成测试通过', by: 'tester' }, 'tester')
    const state = await viewState(root)
    let childRow = null
    let parentLink = null
    const tree = await renderClient(state, {
      interact: [
        async ({ getTree }) => clickText(getTree, '任务全景'),
        async ({ getTree }) => {
          assert.deepEqual(leafTitles(getTree()), [], 'completed child is hidden by the default active filter')
          await clickText(getTree, '已完成')
        },
        async ({ getTree }) => {
          parentLink = findNode(getTree(), (node) => node.props?.className === 'dpt-pano-link')
          assert.equal(parentLink.type, 'a', 'parent task title is also a link')
          assert.equal(parentLink.props.href, `http://127.0.0.1:41739/detail?id=prj_test#${parent.task.id}`)
          childRow = leafRows(getTree()).find((candidate) => nodeText(candidate).includes('实现核心功能'))
          assert.ok(childRow, 'completed leaf row missing after selecting its status colour')
        },
      ],
    })
    assert.equal(nodesByClass(tree, 'dpt-modal').length, 0, 'old UI detail modal must not be rendered')
    assert.equal(tree.requests.some((request) => request.url.includes('/dsh-project-task/task')), false, 'opening detail is a link, not a JS fetch')
    assert.equal(childRow.type, 'a')
    assert.equal(childRow.props.href, `http://127.0.0.1:41739/detail?id=prj_test#${child.task.id}`)
    assert.equal(childRow.props.target, '_blank')
    assert.equal(childRow.props.rel, 'noopener noreferrer')
    let prevented = false
    childRow.props.onClick({ button: 0, preventDefault: () => { prevented = true } })
    assert.equal(prevented, true)
    assert.equal(tree.openedLinks.length, 1)
    assert.equal(tree.openedLinks[0].kind, 'browser')
    assert.equal(tree.openedLinks[0].params.url, `http://127.0.0.1:41739/detail?id=prj_test#${child.task.id}`)
    assert.equal(tree.externalLinks.length, 0)
    // Leaf text stays task facts, including completed version and evidence-free facts.
    assert.match(nodeText(childRow), /实现核心功能/)
    assert.match(nodeText(childRow), /版本 v2\.0\.0/)
    assertReadOnlySurface(tree)
  })
})

test('task mode exposes project, milestone and version navigation from focus and panorama while staying read-only', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    // org v2: 版本 → 里程碑 → 任务. The version is an informational chip (versions
    // have no own detail page); the milestone remains a real navigation target.
    await store.createVersion({ code: 'v1.0.0', name: '首个发布版本', description: '验证任务模式导航' }, 'tester')
    const created = await store.createMilestone({ name: '任务模式导航', description: '验证焦点与全景的项目、里程碑与版本导航', deliverable: '导航链路可读', versionCode: 'v1.0.0' }, 'tester')
    const milestoneCode = created.result.milestone.code
    const shipped = await act(root, CONFIG, { action: 'create', title: '已归档交付', priority: 'P1', milestoneCode, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: shipped.task.id, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'done', id: shipped.task.id, version: 'v1.0.0', evidence: '已验收并归档', by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'archive', id: shipped.task.id, by: 'tester' }, 'tester')
    const primary = await act(root, CONFIG, { action: 'create', title: '当前推荐任务', priority: 'P0', milestoneCode, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: primary.task.id, by: 'tester' }, 'tester')
    const queued = await act(root, CONFIG, { action: 'create', title: '界面上排队任务', priority: 'P1', milestoneCode, by: 'tester' }, 'tester')
    assert.ok(milestoneCode && queued.task.id)
    const state = await viewState(root)
    const base = 'http://127.0.0.1:41739/detail?id=prj_test#'

    const focus = await renderClient(state)
    const overviewLink = findNode(focus, (node) => node.type === 'a' && node.props?.['data-scope'] === 'overview')
    assert.ok(overviewLink, 'focus board exposes the project overview link')
    assert.equal(overviewLink.props.href, base + 'overview')
    assert.equal(overviewLink.props.target, '_blank')
    assert.equal(overviewLink.props.rel, 'noopener noreferrer')
    assert.equal(typeof overviewLink.props.onClick, 'function')
    const overviewText = nodeText(findNode(focus, (node) => hasClass(node, 'dpt-focus-overview')))
    assert.match(overviewText, /项目总览/)
    assert.match(overviewText, /总体进度 1\/3/, 'focus pulse counts archived delivered work')
    assert.match(overviewText, /版本、里程碑与全部任务/)
    const milestoneLink = findNode(focus, (node) => node.type === 'a' && node.props?.['data-scope'] === 'milestone')
    const versionChip = findNode(focus, (node) => node.props?.['data-scope'] === 'version')
    assert.equal(milestoneLink.props.href, base + milestoneCode)
    assert.match(nodeText(milestoneLink), /里程碑/)
    assert.match(nodeText(milestoneLink), /任务模式导航/)
    // The version has no own detail page, so its focus chip is informational, not a link.
    assert.equal(versionChip.type, 'span')
    assert.equal(versionChip.props.href, undefined)
    assert.match(nodeText(versionChip), /版本/)
    assert.match(nodeText(versionChip), /首个发布版本/)
    const primaryCard = findNode(focus, (node) => hasClass(node, 'dpt-focus-card'))
    assert.equal(primaryCard.props.href, base + primary.task.id)
    assertReadOnlySurface(focus)

    for (const [anchor, expected] of [[overviewLink, base + 'overview'], [milestoneLink, base + milestoneCode]]) {
      let prevented = false
      anchor.props.onClick({ button: 0, preventDefault: () => { prevented = true } })
      assert.equal(prevented, true, 'ordinary clicks are handed to the native sidebar browser')
      assert.equal(focus.openedLinks.at(-1).kind, 'browser')
      assert.equal(focus.openedLinks.at(-1).params.url, expected)
    }
    assert.equal(focus.externalLinks.length, 0)

    // Without the native detail handoff, scope entries stay readable but never become broken anchors.
    const noDetail = await renderClient(state, { detail: null })
    assert.equal(findAllNodes(noDetail, (node) => node.type === 'a' && node.props?.['data-scope']).length, 0)
    assert.equal(findNode(noDetail, (node) => node.props?.['data-scope'] === 'overview').type, 'div')
    assert.match(nodeText(findNode(noDetail, (node) => hasClass(node, 'dpt-focus-context'))), /总体进度 1\/3/)
    assertReadOnlySurface(noDetail)

    const panorama = await renderClient(state, {
      interact: [async ({ getTree }) => clickText(getTree, '任务全景')],
    })
    const panoOverview = findNode(panorama, (node) => hasClass(node, 'dpt-pano-overall'))
    assert.equal(panoOverview.type, 'a')
    assert.equal(panoOverview.props.href, base + 'overview')
    assert.equal(panoOverview.props['data-scope'], 'overview')
    assert.match(nodeText(panoOverview), /总体进度/)
    assert.match(nodeText(panoOverview), /项目总览/)
    assert.match(nodeText(panoOverview), /1\/3/)
    const panoMilestone = findNode(panorama, (node) => node.type === 'a' && node.props?.['data-scope'] === 'milestone')
    assert.equal(panoMilestone.props.href, base + milestoneCode)
    assert.match(nodeText(panoMilestone), /任务模式导航/)
    assert.equal(typeof panoMilestone.props.onClick, 'function')
    // The version box groups the milestone; it is informational, not a navigation link.
    const panoVersionBox = findNode(panorama, (node) => hasClass(node, 'dpt-pano-versionbox'))
    assert.ok(panoVersionBox, 'panorama groups milestones under a version box')
    assert.equal(panoVersionBox.type, 'section')
    assert.equal(panoVersionBox.props['data-version'], 'v1.0.0')
    const panoVersionChip = findNode(panorama, (node) => node.props?.['data-scope'] === 'version')
    assert.equal(panoVersionChip.type, 'div', 'versions have no own page, so the version scope entry is not a link')
    assert.equal(panoVersionChip.props.href, undefined)
    assert.match(nodeText(panoVersionChip), /版本/)
    assert.match(nodeText(panoVersionChip), /首个发布版本/)
    for (const [anchor, expected] of [[panoOverview, base + 'overview'], [panoMilestone, base + milestoneCode]]) {
      let prevented = false
      anchor.props.onClick({ button: 0, preventDefault: () => { prevented = true } })
      assert.equal(prevented, true)
      assert.equal(panorama.openedLinks.at(-1).kind, 'browser')
      assert.equal(panorama.openedLinks.at(-1).params.url, expected)
    }
    assertReadOnlySurface(panorama)
  })
})

function watchPayload(signature, extra = {}) {
  const active = extra.active !== false
  const doing = Array.isArray(extra.doing) ? extra.doing : []
  return {
    ok: true,
    sessionId: extra.sessionId || 'session-test',
    taskMode: { active, preset: active ? 'task-mode' : (extra.preset || null) },
    activity: active ? {
      signature,
      hasTasks: extra.hasTasks !== undefined ? extra.hasTasks : doing.length > 0,
      counts: { total: extra.hasTasks === false ? 0 : 3 },
      doing,
    } : null,
    progress: active && extra.unavailable ? { available: false, error: 'service down' } : active ? { available: true, url: extra.url || 'http://127.0.0.1:41739/progress?id=prj_test' } : null,
  }
}

test('task-mode progress watcher opens once per session id on a real start and never re-triggers', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    // The session is detected while the shared board already has work running:
    // first detection baselines silently. Creating or entering a session must
    // never pop the board open just because work runs elsewhere.
    const tree = await renderClient(state, { autoOpen: true, watch: watchPayload('running-at-first-look', { doing: ['T-0001'] }) })
    await tree.tickWatch()
    assert.equal(tree.watchRequests[0], '/api/dsh-project-task/progress-watch?sessionId=session-test')
    assert.equal(tree.watchIntervals.length, 1)
    assert.equal(tree.watchIntervals[0].ms, 4000, 'the start trigger is a low-frequency check; the opened page refreshes itself')
    assert.equal(tree.openedLinks.length, 0, 'first detection of a session id baselines running work without opening')

    // Creating or editing a planned task is not a start either.
    tree.setWatchReply(watchPayload('created-only', { hasTasks: true, doing: ['T-0001'] }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0)

    // The first genuine start reveals the live board — the one auto-open for
    // this session id.
    tree.setWatchReply(watchPayload('started-1', { doing: ['T-0001', 'T-0002'] }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 1)
    assert.equal(tree.openedLinks[0].kind, 'browser')
    assert.equal(tree.openedLinks[0].params.url, 'http://127.0.0.1:41739/progress?id=prj_test')
    assert.equal(tree.openedTabs.length, 1)
    assert.equal(tree.openedTabs[0].kind, 'browser')
    assert.equal(tree.sidebarState.activeTabId, 'tab-1', 'a newly opened board is focused and the dock expanded')
    assert.equal(tree.sidebarState.expanded, true)
    assert.equal(tree.closedTabs.length, 0)

    // The session id has spent its one auto-open: the watcher stops polling
    // it, and ordinary writes or later starts never reopen, refocus or
    // duplicate the board.
    const requestsAfterOpen = tree.watchRequests.length
    for (const signature of ['progress-1', 'decision-1', 'started-2', 'started-3']) {
      tree.setWatchReply(watchPayload(signature, { doing: ['T-0001', 'T-0002', 'T-0003'] }))
      await tree.tickWatch()
    }
    assert.equal(tree.watchRequests.length, requestsAfterOpen, 'an already-opened session id is not polled again')
    assert.equal(tree.openedLinks.length, 1, 'ordinary writes and later starts never reopen or duplicate the board')
    assert.deepEqual(tree.focusedTabs, [])
    assert.deepEqual(tree.closedTabs, [])

    // The user switches to another tab and collapses the rail. Nothing a task
    // does afterwards may steal focus back or force the rail open.
    tree.openedTabs.push({ id: 'user-notes', kind: 'markdown', title: 'User notes' })
    tree.sidebarState.activeTabId = 'user-notes'
    tree.sidebarState.expanded = false
    tree.setWatchReply(watchPayload('started-collapsed', { doing: ['T-0001', 'T-0002', 'T-0003', 'T-0004'] }))
    await tree.tickWatch()
    assert.equal(tree.sidebarState.activeTabId, 'user-notes')
    assert.equal(tree.sidebarState.expanded, false, 'nothing re-expands the rail for a session that already auto-opened')
    assert.equal(tree.sidebarState.expands, 0)

    // The user closes our progress tab while tasks keep running. Closing it
    // never re-arms the auto-open for this session id — reopening is manual
    // click only — and the user's own tab is never touched.
    const ownedIndex = tree.openedTabs.findIndex((tab) => tab.id === 'tab-1')
    tree.openedTabs.splice(ownedIndex, 1)
    tree.setWatchReply(watchPayload('after-close', { doing: ['T-0002'] }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 1, 'a closed board is never reopened automatically for the same session id')
    assert.equal(tree.sidebarState.activeTabId, 'user-notes')
    assert.deepEqual(tree.closedTabs, [], 'a closed watcher tab is never passed to close and other tabs are never closed')
    assert.deepEqual(tree.openedTabs.map((tab) => tab.id), ['user-notes'])
  })
})

test('task-mode progress watcher waits for an actual start and available URL, and observes each mounted session', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const tree = await renderClient(state, { autoOpen: true, watch: watchPayload('standard', { active: false, preset: 'standard' }) })
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0, 'other presets never auto-open the progress board')

    tree.setWatchReply(watchPayload('empty-task-mode', { hasTasks: false }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0, 'an empty project has no board to reveal yet')

    // Creating a task (open, not doing) does not trigger.
    tree.setWatchReply(watchPayload('created-not-started', { hasTasks: true }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0)

    // Start happens while the local progress URL is unavailable: remember the
    // start, but never open a broken tab.
    tree.setWatchReply(watchPayload('first-running', { doing: ['T-0001'], unavailable: true }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0)

    // A transport failure stays contained and never consumes the pending
    // reveal: it neither throws into the chat UI nor empties the memory.
    tree.setWatchReply(new Error('offline'))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0)

    // The same running state completes the pending reveal once available; no
    // additional task write is needed.
    tree.setWatchReply(watchPayload('first-running', { doing: ['T-0001'] }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 1)
    assert.equal(tree.openedLinks[0].params.url, 'http://127.0.0.1:41739/progress?id=prj_test')

    // Switching to another session baselines its running work silently: a
    // session id is auto-opened only on a genuine start after its id has been
    // detected, never merely on arrival.
    tree.setMountedSession('session-other')
    tree.setWatchReply(watchPayload('other-running', { sessionId: 'session-other', doing: ['T-0100'] }))
    await tree.tickWatch()
    assert.ok(tree.watchRequests.at(-1).includes('sessionId=session-other'))
    assert.equal(tree.openedLinks.length, 1, 'arriving at a session with running work does not auto-open its board')

    // The first genuine start in the new session spends its one auto-open.
    tree.setWatchReply(watchPayload('other-start', { sessionId: 'session-other', doing: ['T-0100', 'T-0101'] }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 2)
    assert.equal(tree.sidebarState.activeTabId, 'tab-2')

    // Switching back to the first session never re-triggers it: its one
    // auto-open is spent, for good.
    tree.setMountedSession('session-test')
    tree.setWatchReply(watchPayload('back-again', { sessionId: 'session-test', doing: ['T-0001', 'T-0002'] }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 2, 'a session id that already auto-opened is never re-opened, even after switching away and back')
  })
})

test('the once-per-session auto-open memory survives a GUI reload', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const storage = {}
    const first = await renderClient(state, { autoOpen: true, storage, watch: watchPayload('idle', { hasTasks: true }) })
    await first.tickWatch()
    assert.equal(first.openedLinks.length, 0, 'first detection baselines without opening')
    first.setWatchReply(watchPayload('start-1', { doing: ['T-0001'] }))
    await first.tickWatch()
    assert.equal(first.openedLinks.length, 1, 'the genuine start spends the one auto-open')
    assert.ok(storage['dsh-project-task-auto-opened-sessions-v1'], 'the opened session id is remembered browser-locally')

    // Simulate a GUI reload: a fresh client render sharing the same storage.
    const second = await renderClient(state, { autoOpen: true, storage, watch: watchPayload('start-2', { doing: ['T-0001', 'T-0002'] }) })
    await second.tickWatch()
    assert.equal(second.watchRequests.length, 0, 'a session id that already auto-opened is not polled after reload')
    assert.equal(second.openedLinks.length, 0, 'reload never re-triggers the auto-open for the same session id')
  })
})

test('panorama makes version → milestone → task hierarchy explicit and keeps containers collapsible', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const store = orgStoreFor(root, CONFIG)
    // org v2: 版本 → 里程碑 → 任务. The milestone container is the collapsible
    // unit that used to be the stage; the version box groups it on top.
    await store.createVersion({ code: 'v1.0.0', name: '交付主线版本', description: '验证全景层级' }, 'tester')
    const created = await store.createMilestone({ name: '交付主线', description: '完成首个版本的交付主线', deliverable: '版本可发版', versionCode: 'v1.0.0' }, 'tester')
    const milestoneCode = created.result.milestone.code
    await act(root, CONFIG, { action: 'create', title: '确认验收口径', priority: 'P0', milestoneCode, by: 'tester' }, 'tester')
    const active = await act(root, CONFIG, { action: 'create', title: '实现层级重构', priority: 'P1', milestoneCode, by: 'tester' }, 'tester')
    await act(root, CONFIG, { action: 'start', id: active.task.id, by: 'tester' }, 'tester')
    const state = await viewState(root)
    const findMilestone = (tree, code) => findNode(tree, (node) => node.props?.['data-milestone'] === code && hasClass(node, 'dpt-pano-milestone'))

    const tree = await renderClient(state, { interact: [async ({ getTree }) => clickText(getTree, '任务全景')] })
    assert.match(nodeText(findNode(tree, (node) => hasClass(node, 'dpt-pano-sub'))), /版本包含里程碑，里程碑包含任务/)
    const list = findNode(tree, (node) => hasClass(node, 'dpt-pano-list'))
    const versions = findAllNodes(list, (node) => node.props?.['data-level'] === 'version')
    assert.equal(versions.length, 1)
    assert.equal(versions[0].type, 'section')
    assert.equal(versions[0].props['data-version'], 'v1.0.0')
    assert.equal(hasClass(versions[0], 'dpt-pano-versionbox--open'), true)
    const versionText = nodeText(versions[0])
    assert.match(versionText, /版本/)
    assert.match(versionText, /交付主线版本/)
    const versionStatus = findNode(versions[0], (node) => hasClass(node, 'dpt-pano-versionbox-status'))
    assert.ok(versionStatus, 'the version box carries its lifecycle status label')
    assert.equal(nodeText(versionStatus).trim(), '进行中', 'starting a task in the planning version activates it')
    // The milestone is a full-width peer section inside the version box, not a task child.
    const milestones = findAllNodes(versions[0], (node) => node.props?.['data-level'] === 'milestone')
    assert.equal(milestones.length, 1)
    assert.equal(milestones[0].type, 'section')
    assert.equal(milestones[0].props['data-milestone'], milestoneCode)
    assert.equal(hasClass(milestones[0], 'dpt-pano-milestone--open'), true)
    const milestoneText = nodeText(milestones[0])
    assert.match(milestoneText, /里程碑/)
    assert.match(milestoneText, /交付主线/)
    // The milestone body carries the caption and the task list below its header.
    const body = findNode(milestones[0], (node) => hasClass(node, 'dpt-pano-body'))
    assert.ok(body, 'milestone body missing')
    assert.match(nodeText(findNode(body, (node) => hasClass(node, 'dpt-pano-caption'))), /里程碑内任务/)
    const tasks = findNode(body, (node) => hasClass(node, 'dpt-pano-tasks'))
    assert.ok(tasks.children.length > 0)
    for (const row of findAllNodes(tasks, (node) => hasClass(node, 'dpt-pano-task-row'))) {
      assert.equal(row.props['data-level'], 'task', 'task rows sit inside the milestone task list at the lower level')
    }
    assert.deepEqual(nodesByClass(milestones[0], 'dpt-pano-task-row').map((row) => nodeText(row).match(/T-\d+/)[0]).sort(), ['T-0001', 'T-0002'])
    // The milestone header owns the hierarchy badge/name/navigation link directly; its tasks live only in the body.
    const head = findNode(milestones[0], (node) => hasClass(node, 'dpt-pano-milestone-head'))
    assert.equal(nodesByClass(head, 'dpt-pano-task-row').length, 0)
    assert.equal(findNode(head, (node) => node.props?.['data-scope'] === 'milestone').props.href, `http://127.0.0.1:41739/detail?id=prj_test#${milestoneCode}`)
    assertReadOnlySurface(tree)

    const collapse = async ({ getTree }) => {
      const milestone = findMilestone(getTree(), milestoneCode)
      assert.ok(milestone, 'milestone exists before collapsing')
      findNode(milestone, (node) => node.type === 'button' && hasClass(node, 'dpt-pano-caret')).props.onClick()
    }
    const expand = async ({ getTree }) => {
      const milestone = findMilestone(getTree(), milestoneCode)
      assert.equal(hasClass(milestone, 'dpt-pano-milestone--open'), false)
      assert.equal(findNode(milestone, (node) => hasClass(node, 'dpt-pano-body')), null, 'collapsed milestone hides its task region')
      assert.equal(findNode(milestone, (node) => hasClass(node, 'dpt-pano-task-row')), null)
      assert.match(nodeText(findNode(milestone, (node) => hasClass(node, 'dpt-pano-milestone-head'))), /交付主线/, 'collapsed milestone keeps its own header, name and navigation link')
      assert.equal(findNode(findNode(milestone, (node) => hasClass(node, 'dpt-pano-milestone-head')), (node) => node.props?.['data-scope'] === 'milestone').type, 'a')
      findNode(milestone, (node) => node.type === 'button' && hasClass(node, 'dpt-pano-caret')).props.onClick()
    }
    const afterToggle = await renderClient(state, {
      interact: [
        async ({ getTree }) => clickText(getTree, '任务全景'),
        collapse,
        expand,
      ],
    })
    const expandedMilestone = findMilestone(afterToggle, milestoneCode)
    assert.equal(hasClass(expandedMilestone, 'dpt-pano-milestone--open'), true)
    assert.equal(nodesByClass(expandedMilestone, 'dpt-pano-task-row').length, 2, 'expanding restores its tasks')
  })
})

function panelState(overrides = {}) {
  const tasks = overrides.tasks || [
    { id: 'T-0001', title: '进行中任务', status: 'doing', effectiveStatus: 'doing', priority: 'P1', holder: 'tester', updatedAt: '2026-12-24T02:00:00.000Z', updates: [{ label: '进展', text: '最新动向内容', at: '2026-12-24T02:10:00.000Z' }] },
    { id: 'T-0002', title: '可开始任务', status: 'open', priority: 'P2', updatedAt: '2026-12-24T01:00:00.000Z' },
    { id: 'T-0003', title: '受阻任务', status: 'blocked', priority: 'P1', updatedAt: '2026-12-23T01:00:00.000Z', reason: '外部接口未就绪' },
    { id: 'T-0004', title: '已完成任务', status: 'done', priority: 'P2', updatedAt: '2026-12-22T01:00:00.000Z', doneAt: '2026-12-24T02:30:00.000Z' },
  ]
  return {
    board: { project: 'demo', revision: 7, tasks },
    milestones: [{ code: 'default', name: '需求池', status: 'active', progress: { done: 1, total: 4 } }],
    archived: [],
    counts: { total: 4, doing: 1, open: 1, blocked: 1, done: 1, cancelled: 0, active: 3 },
  }
}

test('the right sidebar dock tab and its guide capsule register through the public path', async () => {
  const tree = await renderClient(panelState(), { autoOpen: true })
  const definition = tree.registeredTabs[0]
  assert.ok(definition, 'a right-sidebar tab type is registered')
  assert.equal(definition.id, 'dsh-project-task-progress')
  assert.equal(definition.kind, 'dsh-project-task-progress')
  assert.equal(typeof definition.title, 'function')
  const guide = definition.guide[0]
  assert.equal(guide.id, 'dsh-project-task-progress')
  assert.equal(typeof guide.title, 'function')
  assert.ok(guide.description, 'the guide capsule carries a description')
  const body = tree.registered['sidebar.right.pane.tab']
  assert.ok(body, 'the dock body is registered')
  assert.equal(body.options.key, 'dsh-project-task-progress')
})

test('the progress guide entry waits for sidebar services that arrive after the plugin applies, without a restart', async () => {
  // Real boot order: this plugin applies while ui-sidebar-right has not yet
  // provided sidebarRightTabs/sidebarRight. Both are undefined during apply.
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    withholdSidebarServices: true,
    watch: watchPayload('late-service-baseline', { hasTasks: true }),
  })
  assert.equal(tree.registeredTabs.length, 0, 'nothing can register before sidebarRightTabs is provided')
  assert.equal(tree.watchIntervals.length, 0, 'the auto-open watcher also waits for sidebarRight')

  // The sidebar plugin applies later in the same page load; no plugin restart.
  assert.deepEqual(tree.provideSidebarServices(), ['dsh-project-task-progress'], 'the guide tab type registers as soon as sidebarRightTabs exists')
  const definition = tree.registeredTabs[0]
  assert.equal(definition.id, 'dsh-project-task-progress')
  assert.equal(definition.kind, 'dsh-project-task-progress')
  assert.equal(definition.guide[0].id, 'dsh-project-task-progress')
  assert.equal(definition.guide[0].title(), '项目进度', 'the guide entry is the 项目进度 item in the sidebar guide menu')
  assert.equal(definition.guide[0].order, 30)
  assert.equal(tree.watchIntervals.length, 1, 'the auto-open watcher starts once sidebarRight exists')
  await tree.tickWatch()
  assert.ok(tree.watchRequests.length >= 1, 'the watcher actually polls after late provisioning')
  assert.equal(tree.openedLinks.length, 0, 'first detection still baselines existing work without opening a page')

  // Withdrawing the sidebar services disposes both effects; re-providing restores them.
  assert.deepEqual(tree.withdrawSidebarServices(), [], 'withdrawing the service removes the progress guide registration')
  assert.equal(tree.watchIntervals.length, 0, 'withdrawing the service clears the watcher timer')
  assert.deepEqual(tree.provideSidebarServices(), ['dsh-project-task-progress'], 're-providing the service re-registers the guide entry')
  assert.equal(tree.registeredTabs.length, 1)
  assert.equal(tree.watchIntervals.length, 1, 'the watcher restarts after the service returns')
})

test('the dock body hands the capsule click to the in-page browser tab', async () => {
  const tree = await renderClient(panelState(), { surface: 'dock' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  const opened = tree.openedLinks.find((link) => link.kind === 'browser')
  assert.ok(opened, 'the dock body opens the URL page in the sidebar browser tab')
  // Without a mounted-session observable the handoff has no session to bind,
  // so the link carries no session filter.
  assert.equal(opened.params.url, 'http://127.0.0.1:41739/progress?id=prj_test')
  assert.equal(nodeText(tree), '', 'the success path renders no relay UI at all')
  const failed = await renderClient(panelState(), { surface: 'dock', detail: null })
  assert.match(nodeText(failed), /打不开项目进度页/, 'an unavailable detail service surfaces as an error card')
  assert.equal(failed.openedLinks.some((link) => link.kind === 'browser'), false, 'no tab opens when the project cannot resolve')
})
test('the dock handoff reuses an already-open progress tab instead of stacking a duplicate', async () => {
  // The progress page for this session's link is already docked — from an
  // earlier click, the watcher, or a restored layout.
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    surface: 'dock',
    seedTabs: [{ id: 'tab-prog', kind: 'browser', params: { url: 'http://127.0.0.1:41739/progress?id=prj_test&session=session-test' } }],
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(tree.openedLinks.filter((link) => link.kind === 'browser').length, 0, 'an open progress page is reused, not duplicated')
  assert.equal(tree.openedTabs.length, 1, 'no extra browser tab is stacked')
  assert.ok(tree.focusedTabs.includes('tab-prog'), 'the existing tab is focused instead')
  assert.equal(nodeText(tree), '', 'the success path renders no relay UI at all')
})
test('a second capsule click in the same session refocuses the first board tab', async () => {
  const tree = await renderClient(panelState(), { autoOpen: true, surface: 'dock' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(tree.openedLinks.filter((link) => link.kind === 'browser').length, 1, 'the first click opens the board')
  // The user clicks the sidebar entry again: the handoff mounts anew.
  await tree.remount('sidebar.right.pane.tab', { sessionId: 'session-test' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(tree.openedLinks.filter((link) => link.kind === 'browser').length, 1, 'the second click does not stack a duplicate')
  assert.ok(tree.focusedTabs.includes('tab-1'), 'the second click focuses the tab the first click opened')
  assert.equal(tree.openedTabs.length, 1)
})
test('the watcher reuses an existing progress tab instead of stacking duplicates', async () => {
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    watch: watchPayload('reuse-baseline', { hasTasks: true }),
    seedTabs: [{ id: 'tab-prog', kind: 'browser', params: { url: 'http://127.0.0.1:41739/progress?id=prj_test' } }],
  })
  const tabsBefore = tree.openedTabs.length
  await tree.tickWatch()
  assert.equal(tree.openedTabs.length, tabsBefore, 'first detection baselines without opening')
  assert.deepEqual(tree.focusedTabs, [])
  // The genuine start reveals onto the already-open progress tab instead of
  // stacking a duplicate.
  tree.setWatchReply(watchPayload('reuse-run', { doing: ['T-0001'] }))
  await tree.tickWatch()
  assert.equal(tree.openedTabs.length, tabsBefore, 'no duplicate browser tab is stacked')
  assert.equal(tree.focusedTabs.includes('tab-prog'), true, 'the existing tab is focused instead')
})

test('MCP sync UI copies a codex snippet, syncs selected external agents and writes the DSH row', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    let settings = null
    const tree = await renderClient(state, {
      surface: 'settings',
      interact: [async ({ mountSettings }) => {
        settings = await mountSettings()
        const syncSection = () => findNode(settings, (node) => node.props?.['data-section'] === 'mcp-sync')
        assert.ok(syncSection(), 'the MCP group renders the copy/sync card')
        assert.equal(findNode(syncSection(), (node) => node.props?.['data-field'] === 'mcp-sync-transport').props.value, 'stdio')
        assert.equal(findNode(syncSection(), (node) => node.props?.['data-field'] === 'mcp-sync-format').props.value, 'generic-json')
        findNode(syncSection(), (node) => node.props?.['data-field'] === 'mcp-sync-format').props.onChange({ target: { value: 'codex' } })
        settings = await mountSettings()
        findNode(syncSection(), (node) => node.props?.['data-field'] === 'mcp-sync-transport').props.onChange({ target: { value: 'http' } })
        settings = await mountSettings()
        await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'copy-mcp').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /Codex/)

        findNode(syncSection(), (node) => node.props?.['data-field'] === 'mcp-sync-agent-codex').props.onChange({ target: { checked: true } })
        settings = await mountSettings()
        findNode(syncSection(), (node) => node.props?.['data-field'] === 'mcp-sync-agent-codex-file').props.onChange({ target: { value: 'C:/custom/codex.toml' } })
        settings = await mountSettings()
        await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'sync-mcp-external').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /已同步到 1 个外部 agent/)

        await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'sync-mcp-dsh').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /已写入 DSH MCP 配置行/)
      }],
    })
    assert.deepEqual(tree.copied, ['[mcp_servers.ptask]\ncommand = "node"\n'])
    const posts = tree.requests
      .filter((request) => request.method === 'POST' && request.url.includes('/settings/mcp-sync'))
      .map((request) => JSON.parse(request.body))
    assert.deepEqual(posts.find((entry) => entry.action === 'copy'), { action: 'copy', format: 'codex', transport: 'http' })
    const synced = posts.find((entry) => entry.action === 'sync')
    assert.equal(synced.transport, 'http')
    assert.equal(synced.targets.codex.enabled, true)
    assert.equal(synced.targets.codex.file, 'C:/custom/codex.toml')
    assert.deepEqual(posts.find((entry) => entry.action === 'dsh'), { action: 'dsh', transport: 'http' })
  })
})
