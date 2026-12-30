import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { getState } from '../lib/service.js'
import { normalizeConfig } from '../lib/config.js'

const CLIENT = fileURLToPath(new URL('../client.js', import.meta.url))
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
  const mockSkills = structuredClone(options.skills || {
    ok: true,
    projectId: 1,
    projectName: 'demo',
    skill: 'ptask-workflow',
    source: 'demo/skills/ptask-workflow',
    targets: [
      { id: 'project', label: '当前项目', path: 'demo/.agents/skills', note: '', detected: true, state: 'missing', installed: false },
      { id: 'claude', label: 'Claude Code', path: 'C:/Users/tester/.claude/skills', note: '', detected: true, state: 'linked', installed: true },
    ],
  })
  const copied = []
  const confirmations = []
  // Optional mock of DSH's right sidebar for the progress watcher.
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
  let sidebarExpanded = options.sidebarExpanded !== false
  let activeTabId = null
  let sidebarExpands = 0
  const watchRequests = []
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
          const payload = next === undefined ? { ok: true, sessionId: 'session-test', active: false, doing: [], activity: null, progress: null } : next
          return jsonResponse(payload, { ok: payload.ok !== false, status: payload.ok === false ? 500 : 200 })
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
        if (text.includes('/settings/skills/install')) {
          const input = JSON.parse(body)
          const wanted = Array.isArray(input.targets) ? input.targets.map(String) : mockSkills.targets.map((target) => target.id)
          const results = mockSkills.targets.filter((target) => wanted.includes(target.id)).map((target) => {
            if (target.state === 'conflict') return { targetId: target.id, status: 'skipped', previousState: 'conflict', reason: 'existing-path-is-not-a-directory' }
            if (target.state === 'linked') return { targetId: target.id, status: 'linked', previousState: 'linked' }
            const status = target.state === 'missing' ? 'installed' : 'updated'
            const previousState = target.state
            target.state = 'linked'
            target.installed = true
            target.versionMatch = true
            return { targetId: target.id, status, previousState, linkType: 'junction', fallbackReason: 'EPERM' }
          })
          return jsonResponse({ ok: true, action: 'skills_install', results, complete: mockSkills.targets.every((target) => target.state === 'linked'), view: structuredClone(mockSkills) })
        }
        if (text.includes('/settings/skills')) return jsonResponse(structuredClone(mockSkills))
        if (text.includes('/settings')) return jsonResponse({ ok: true, ...refreshSettings() })
        if (text.includes('/progress-link')) return jsonResponse({ ok: true, detail })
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
  assert.equal(registered['conversation.view'], undefined, 'the removed Tasks tab is no longer registered')
  assert.equal(registered['sidebar.right.pane.tab'], undefined, 'the old progress dock tab is no longer registered')
  assert.equal(registered['sidebar.session.row.trailing'], undefined, 'session rows do not add a task badge')
  assert.equal(typeof registered['plugins.bundle.config']?.fn, 'function')
  assert.equal(registered['plugins.bundle.config'].options.name, 'plugins.bundle.config')
  assert.equal(registered['plugins.bundle.config'].options.key, 'dsh-project-task')
  assert.equal(registered['plugins.row.config'], undefined, 'settings must not be hidden behind a nested row Configure page')
  assert.equal(registered['settings.section'], undefined, 'settings live directly on the bundle page rather than a separate Settings section')
  assert.equal(typeof registered['conversation.session.header.utilities']?.fn, 'function')
  assert.equal(registered['conversation.session.header.utilities'].options.name, 'conversation.session.header.utilities')
  assert.equal(registered['conversation.session.header.utilities'].options.id, 'project-progress')
  assert.equal(registered['conversation.session.header.utilities'].options.order, 10)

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
  const main = options.surface === 'settings'
    ? settings
    : options.surface === 'header'
      ? mount('conversation.session.header.utilities', { sessionId: options.headerSession || 'session-test' })
      : null
  if (main) await main.passes()
  const getSettings = async () => {
    await settings.passes()
    return settings.getTree()
  }
  const interactions = Array.isArray(options.interact) ? options.interact : options.interact ? [options.interact] : []
  for (const interaction of interactions) {
    await interaction({ getTree: main ? main.getTree : () => ({}), mountSettings: getSettings })
    if (main) await main.passes()
  }
  const tree = main ? main.getTree() || {} : {}
  Object.defineProperty(tree, 'requests', { value: requests, enumerable: false })
  Object.defineProperty(tree, 'downloads', { value: downloads, enumerable: false })
  Object.defineProperty(tree, 'mockSettings', { value: mockSettings, enumerable: false })
  Object.defineProperty(tree, 'openedLinks', { value: openedLinks, enumerable: false })
  Object.defineProperty(tree, 'openedSessions', { value: openedSessions, enumerable: false })
  Object.defineProperty(tree, 'externalLinks', { value: externalLinks, enumerable: false })
        Object.defineProperty(tree, 'mockPrompt', { value: mockPrompt, enumerable: false })
        Object.defineProperty(tree, 'mockHotVersions', { value: mockHotVersions, enumerable: false })
  Object.defineProperty(tree, 'copied', { value: copied, enumerable: false })
  Object.defineProperty(tree, 'confirmations', { value: confirmations, enumerable: false })
  Object.defineProperty(tree, 'watchRequests', { value: watchRequests, enumerable: false })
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

test('settings page exposes only skills, content and data tabs with no task-mode or permission controls', async () => {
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
        assert.deepEqual(['skills', 'content', 'data'].map((id) => nodeText(tab(id)).trim()), ['技能', '内容与索引', '显示与数据'])
        assert.equal(tab('task'), null, 'the task-mode tab is gone')
        assert.equal(tab('skills').props['aria-pressed'], true, 'the first remaining tab opens by default')
        for (const id of ['content', 'data']) assert.equal(tab(id).props['aria-pressed'], false)
        // The removed task-mode / permissions / limits controls leave no trace.
        for (const removed of ['task-mode', 'permissions', 'task-actions']) assert.equal(section(removed), null, `section ${removed} is removed`)
        for (const field of ['mode-profile', 'limit-stop-after', 'limit-auto-continue', 'limit-max-parallel', 'limit-max-attempts']) {
          assert.equal(findNode(settings, (node) => node.props?.['data-field'] === field), null, `field ${field} is removed`)
        }
        assert.equal(findNode(settings, (node) => node.props?.['data-permission']), null, 'permission selects are removed')
        assert.equal(findNode(settings, (node) => node.props?.['data-permission-group']), null, 'permission groups are removed')
        assert.equal(findNode(settings, (node) => node.props?.['data-action'] === 'save-task-mode'), null, 'the save-task-mode action is removed')
        const visible = {
          skills: ['skills'],
          content: ['version-prompt', 'hot-versions'],
          data: ['identity', 'backup'],
        }
        const assertGroup = (group) => {
          for (const [id, sections] of Object.entries(visible)) {
            for (const sectionId of sections) {
              assert.equal(section(sectionId).props.hidden, id !== group, `${sectionId} visibility in group ${group}`)
            }
          }
        }
        assertGroup('skills')
        await tab('content').props.onClick()
        settings = await mountSettings()
        assertGroup('content')
        assert.equal(tab('content').props['aria-pressed'], true)
        await tab('data').props.onClick()
        settings = await mountSettings()
        assertGroup('data')
        await tab('skills').props.onClick()
        settings = await mountSettings()
        assertGroup('skills')
      }],
    })
    assert.equal(tree.requests.some((request) => request.method === 'POST'), false, 'switching groups must not write settings')
    assert.equal(tree.requests.some((request) => request.url.includes('/settings/task-mode')), false, 'the removed task-mode settings endpoint is never requested')
  })
})

test('settings page groups skills into collapsible uninstalled/installed sections, copies the install prompt and updates in one click', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const tree = await renderClient(state, {
      surface: 'settings',
      skills: {
        ok: true,
        projectId: 1,
        projectName: 'demo',
        skill: 'ptask-workflow',
        source: 'demo/skills/ptask-workflow',
        currentVersion: '0.5.0',
        targets: [
          { id: 'project', label: '当前项目', path: 'demo/.agents/skills', note: '', detected: true, state: 'missing', installed: false },
          { id: 'claude', label: 'Claude Code', path: 'C:/Users/tester/.claude/skills', note: '', detected: true, state: 'outdated', installed: false, versionMatch: false, installedVersion: '0.4.0', currentVersion: '0.5.0', reason: 'version-mismatch' },
          { id: 'qoder', label: 'Qoder', path: 'C:/Users/tester/.qoder/skills', note: '', detected: true, state: 'copy', installed: false, versionMatch: true, reason: 'copy-not-link' },
          { id: 'kiro', label: 'Kiro', path: 'C:/Users/tester/.kiro/skills', note: '', detected: true, state: 'relink', installed: false, versionMatch: true, reason: 'points-elsewhere' },
          { id: 'codex', label: 'Codex', path: 'C:/Users/tester/.codex/skills', note: '', detected: true, state: 'linked', installed: true, versionMatch: true },
          { id: 'junie', label: 'Junie', path: 'C:/Users/tester/.junie/skills', note: '', detected: true, state: 'conflict', installed: false, versionMatch: null, reason: 'existing-path-is-not-a-directory' },
        ],
      },
      interact: [async ({ mountSettings }) => {
        let settings = await mountSettings()
        const tab = (id) => findNode(settings, (node) => node?.type === 'button' && node.props?.['data-settings-tab'] === id)
        const section = () => findNode(settings, (node) => node.props?.['data-section'] === 'skills')
        const group = (key) => findNode(section(), (node) => node.props?.['data-skill-group'] === key)
        const panel = (key) => findNode(section(), (node) => node.props?.['data-skill-group-panel'] === key)
        const rows = () => findAllNodes(section(), (node) => node.props?.['data-skill-target'])
        const rowsIn = (key) => findAllNodes(group(key), (node) => node.props?.['data-skill-target'])
        const rowText = (id) => nodeText(findNode(section(), (node) => node.props?.['data-skill-target'] === id))
        assert.ok(section(), 'skills card exists on the settings page')
        assert.equal(tab('skills').props['aria-pressed'], true, 'Skills opens by default now that the task-mode tab is gone')
        assert.equal(section().props.hidden, false, 'the default Skills tab reveals the skills card')
        await tab('skills').props.onClick()
        settings = await mountSettings()
        assert.equal(tab('skills').props['aria-pressed'], true)
        assert.equal(section().props.hidden, false, 'the Skills tab reveals the skills card')
        assert.deepEqual(rowsIn('uninstalled').map((node) => node.props['data-skill-target']), ['project', 'claude', 'qoder', 'kiro', 'junie'])
        assert.deepEqual(rowsIn('installed').map((node) => node.props['data-skill-target']), ['codex'])
        assert.deepEqual(rows().map((node) => node.props['data-skill-group-item']), ['uninstalled', 'uninstalled', 'uninstalled', 'uninstalled', 'uninstalled', 'installed'])
        assert.match(nodeText(group('uninstalled')), /未安装 5/)
        assert.match(nodeText(group('installed')), /已安装 1/)
        assert.equal(panel('uninstalled').props.hidden, false, 'the group needing action starts expanded')
        assert.equal(panel('installed').props.hidden, true, 'the already-installed group starts collapsed')
        assert.match(rowText('project'), /未安装/)
        assert.match(rowText('claude'), /版本不一致（需更新\/覆盖）/)
        assert.match(rowText('claude'), /已安装 0\.4\.0，当前 0\.5\.0/)
        assert.match(rowText('qoder'), /副本（非链接，需转换）/)
        assert.match(rowText('kiro'), /链接指向别处（需重链）/)
        assert.match(rowText('codex'), /已安装（链接）/)
        assert.match(rowText('junie'), /已占用（跳过）/)
        assert.equal(findAllNodes(section(), (node) => node.props?.['data-skill-target'] === 'trae').length, 0, 'undetected agents are not rendered')
        assert.equal(findAllNodes(section(), (node) => node.props?.['data-skill-target'] === 'gemini').length, 0, 'tools without a supported skills directory are not rendered')

        await findNode(section(), (node) => node?.type === 'button' && node.props?.['data-skill-group-toggle'] === 'installed').props.onClick()
        settings = await mountSettings()
        assert.equal(panel('installed').props.hidden, false, 'expanding 已安装 shows its rows')
        assert.equal(panel('uninstalled').props.hidden, false)
        await findNode(section(), (node) => node?.type === 'button' && node.props?.['data-skill-group-toggle'] === 'uninstalled').props.onClick()
        settings = await mountSettings()
        assert.equal(panel('uninstalled').props.hidden, true, 'collapsing 未安装 hides its rows')

        await findNode(section(), (node) => node?.type === 'button' && node.props?.['data-action'] === 'copy-skill-command').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /已复制，可直接粘贴给 agent 工具/)

        await findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === 'install-skills').props.onClick()
        settings = await mountSettings()
        assert.deepEqual(rowsIn('uninstalled').map((node) => node.props['data-skill-target']), ['junie'])
        assert.deepEqual(rowsIn('installed').map((node) => node.props['data-skill-target']), ['project', 'claude', 'qoder', 'kiro', 'codex'])
        assert.deepEqual(rowsIn('installed').map((node) => node.props['data-skill-state']), ['linked', 'linked', 'linked', 'linked', 'linked'])
        const message = nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message')))
        assert.match(message, /已安装\/更新 4 个目标/)
        assert.match(message, /1 个已是最新/)
        assert.match(message, /跳过 1 个冲突/)
        assert.match(message, /因 Windows 权限使用 junction 链接/)
      }],
    })
    const writes = tree.requests.filter((request) => request.method === 'POST' && request.url.includes('/settings/skills/install')).map((request) => JSON.parse(request.body))
    assert.equal(writes.length, 1)
    assert.deepEqual(writes[0].targets, ['project', 'claude', 'qoder', 'kiro', 'codex', 'junie'])
    assert.equal(writes[0].projectId, 1)
    assert.equal(tree.copied.length, 1)
    const copied = tree.copied[0]
    assert.equal(copied.split('\n').length, 1, 'the copy prompt is one sentence')
    assert.match(copied, /每个 skill 子目录/)
    assert.match(copied, /你的用户级 skills 目录/)
    assert.ok(copied.includes('demo/skills'))
    assert.match(copied, /NTFS junction/)
    assert.match(copied, /已有同名旧链接则替换/)
    assert.match(copied, /遇到同名非目录文件跳过并告知/)
    assert.match(copied, /不改源目录、不删其他 skill/)
    assert.equal(copied.includes('C:/Users/tester'), false, 'the prompt does not enumerate this machine agent target paths')
    assert.equal(copied.includes('.trae'), false, 'tools that are not installed never appear in the copied prompt')
  })
})

test('settings page opens Installed by default when everything is linked and copies the host-provided command', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const hostCommand = '请将插件 skills 目录下的每个 skill 子目录安装到当前 agent 的用户级 skills 目录（Host 生成的命令）。'
    const tree = await renderClient(state, {
      surface: 'settings',
      skills: {
        ok: true,
        projectId: 1,
        projectName: 'demo',
        skill: 'ptask-workflow',
        source: 'demo/skills/ptask-workflow',
        currentVersion: '0.5.0',
        command: hostCommand,
        targets: [
          { id: 'project', label: '当前项目', path: 'demo/.agents/skills', skillPath: 'demo/.agents/skills/ptask-workflow', note: '', detected: true, state: 'linked', installed: true, versionMatch: true, installedVersion: '0.5.0', currentVersion: '0.5.0' },
          { id: 'claude', label: 'Claude Code', path: 'C:/Users/tester/.claude/skills', skillPath: 'C:/Users/tester/.claude/skills/ptask-workflow', note: '', detected: true, state: 'linked', installed: true, versionMatch: true, installedVersion: '0.5.0', currentVersion: '0.5.0' },
        ],
      },
      interact: [async ({ mountSettings }) => {
        let settings = await mountSettings()
        const section = () => findNode(settings, (node) => node.props?.['data-section'] === 'skills')
        const panel = (key) => findNode(section(), (node) => node.props?.['data-skill-group-panel'] === key)
        const rowsIn = (key) => findAllNodes(findNode(section(), (node) => node.props?.['data-skill-group'] === key), (node) => node.props?.['data-skill-target'])
        assert.equal(rowsIn('uninstalled').length, 0)
        assert.deepEqual(rowsIn('installed').map((node) => node.props['data-skill-target']), ['project', 'claude'])
        assert.equal(panel('uninstalled').props.hidden, true, 'nothing to install keeps 未安装 collapsed')
        assert.equal(panel('installed').props.hidden, false, 'a fully installed card opens 已安装')
        assert.match(nodeText(section()), /当前 skill 版本：0\.5\.0/)

        await findNode(section(), (node) => node?.type === 'button' && node.props?.['data-skill-group-toggle'] === 'uninstalled').props.onClick()
        settings = await mountSettings()
        assert.equal(panel('uninstalled').props.hidden, false)
        assert.match(nodeText(panel('uninstalled')), /暂无待处理项/)

        await findNode(section(), (node) => node?.type === 'button' && node.props?.['data-action'] === 'copy-skill-command').props.onClick()
        settings = await mountSettings()
        assert.match(nodeText(findNode(settings, (node) => hasClass(node, 'dpt-settings-message'))), /已复制，可直接粘贴给 agent 工具/)
      }],
    })
    assert.deepEqual(tree.copied, [hostCommand], 'the Host-provided command is copied verbatim')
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

function watchPayload(signature, extra = {}) {
  const active = extra.active !== false
  const doing = Array.isArray(extra.doing) ? extra.doing : []
  return {
    ok: true,
    sessionId: extra.sessionId || 'session-test',
    // The Host projection carries no preset at all: any preset (Agent Mode /
    // ptc included) watches its own doing tasks.
    active,
    doing: active ? doing : [],
    activity: active ? {
      signature,
      hasTasks: extra.hasTasks !== undefined ? extra.hasTasks : doing.length > 0,
      counts: { total: extra.hasTasks === false ? 0 : 3 },
      doing,
    } : null,
    progress: active && extra.unavailable ? { available: false, error: 'service down' } : active ? { available: true, url: extra.url || 'http://127.0.0.1:41739/progress?id=prj_test' } : null,
  }
}

test('progress watcher opens once per session id on a real start in any preset and never re-triggers', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    // The session is detected while it already holds doing work (Agent Mode /
    // ptc: the watcher has no preset gate): first detection baselines silently.
    // Creating or entering a session must never pop the board open just because
    // work is running.
    const tree = await renderClient(state, { autoOpen: true, watch: watchPayload('running-at-first-look', { doing: ['T-0001'], preset: 'ptc' }) })
    await tree.tickWatch()
    assert.equal(tree.watchRequests[0], '/api/dsh-project-task/progress-watch?sessionId=session-test')
    assert.equal(tree.watchIntervals.length, 1)
    assert.equal(tree.watchIntervals[0].ms, 4000, 'a session holding doing work checks at the fast cadence until it opens')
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
    assert.equal(tree.watchIntervals[0].ms, 8000, 'once the one auto-open is spent only a slow local tick remains')

    // The session id has spent its one auto-open: the watcher stops polling
    // the host for it, and ordinary writes or later starts never reopen,
    // refocus or duplicate the board.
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

test('progress watcher waits for an actual start and available URL, and observes each mounted session', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const tree = await renderClient(state, { autoOpen: true, watch: watchPayload('standard', { active: false, preset: 'standard' }) })
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0, 'other presets never auto-open the progress board')
    assert.ok(tree.watchIntervals[0].ms > 4000, 'a session with no doing task backs off instead of polling every 4 seconds')

    tree.setWatchReply(watchPayload('empty', { active: false, hasTasks: false }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0, 'an empty project has no board to reveal yet')

    // Creating a task (open, not doing) does not trigger.
    tree.setWatchReply(watchPayload('created-not-started', { active: false, hasTasks: true }))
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

test('a session with no doing task backs off from the 4s cadence and still opens on its first Agent Mode start', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    // No preset exists anywhere in the watch payload: the Host gate is the
    // session's own doing task, so Agent Mode / ptc watches the same way.
    const tree = await renderClient(state, { autoOpen: true, watch: watchPayload('idle', { active: false, preset: 'ptc' }) })
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 0, 'an idle session never opens the progress board')
    const idleMs = [tree.watchIntervals[0].ms]
    assert.ok(idleMs[0] > 4000, 'an idle session does not poll every 4 seconds')
    for (let i = 0; i < 6; i += 1) {
      await tree.tickWatch()
      idleMs.push(tree.watchIntervals[0].ms)
    }
    assert.equal(idleMs.includes(4000), false, 'inactive watching never uses the 4s cadence')
    assert.equal(idleMs.at(-1), 60000, 'idle probing is capped at a low frequency instead of stopping forever')
    assert.equal(tree.openedLinks.length, 0)
    assert.ok(tree.watchRequests.length >= 7, 'the idle state is checked on each slow probe')

    // The first start of this session (Agent Mode / ptc) is a new doing task
    // over the empty baseline, so the next probe opens the progress page.
    tree.setWatchReply(watchPayload('agent-mode-start', { doing: ['T-0001'], preset: 'ptc' }))
    await tree.tickWatch()
    assert.equal(tree.openedLinks.length, 1, 'an Agent Mode first start auto-opens the progress page')
    assert.equal(tree.openedLinks[0].kind, 'browser')
    assert.equal(tree.openedLinks[0].params.url, 'http://127.0.0.1:41739/progress?id=prj_test')
    assert.equal(tree.openedTabs.length, 1)
    assert.equal(tree.sidebarState.activeTabId, 'tab-1')
    assert.equal(tree.watchIntervals[0].ms, 8000, 'the spent session only keeps a slow local tick')

    // Later rewrites or more starts never reopen or refocus it.
    const requestsAfterOpen = tree.watchRequests.length
    tree.setWatchReply(watchPayload('agent-mode-more', { doing: ['T-0001', 'T-0002'], preset: 'ptc' }))
    await tree.tickWatch()
    assert.equal(tree.watchRequests.length, requestsAfterOpen, 'no further host polls after the one auto-open')
    assert.equal(tree.openedLinks.length, 1)
    assert.equal(tree.sidebarState.activeTabId, 'tab-1')
  })
})

test('the once-per-session auto-open memory survives a GUI reload', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const storage = {}
    const first = await renderClient(state, { autoOpen: true, storage, watch: watchPayload('idle', { active: false, hasTasks: true }) })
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

test('the watcher reuses an existing progress tab instead of stacking duplicates', async () => {
    const tree = await renderClient(panelState(), {
      autoOpen: true,
      watch: watchPayload('reuse-baseline', { active: false, hasTasks: true }),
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

test('plugin-page settings own usernames and backups with task-mode and task-view settings removed', async () => {
  await withRoot(async (root) => {
    const state = await viewState(root)
    const storage = {}
    let settings = null
    const tree = await renderClient(state, {
      storage,
      interact: [async ({ mountSettings }) => {
        settings = await mountSettings()
        assert.equal(nodesByClass(settings, 'dpt-settings').length, 1)
        const field = (name) => findNode(settings, (node) => node.props?.['data-field'] === name)
        const action = (name) => findNode(settings, (node) => node?.type === 'button' && node.props?.['data-action'] === name)
        assert.equal(findNode(settings, (node) => node?.type === 'button' && node.props?.['data-setting']), null, 'task-view preference controls are removed')
        assert.equal(findNode(settings, (node) => node.props?.['data-section'] === 'view'), null, 'the task-view preferences section is removed')
        assert.equal(findNode(settings, (node) => node.props?.['data-section'] === 'task-mode'), null, 'the task-mode settings section is removed')
        assert.equal(findNode(settings, (node) => node.props?.['data-section'] === 'permissions'), null, 'the permissions section is removed')
        assert.equal(findNode(settings, (node) => node.props?.['data-action'] === 'save-task-mode'), null, 'the save-task-mode action is removed')
        assert.deepEqual([...new Set(buttonLabels(settings))].sort(), ['技能', '内容与索引', '显示与数据', '一键安装 / 更新', '复制 Skill 命令', '保存全局用户名', '保存提示词', '保存活跃范围', '保存项目用户名', '已安装 1', '未安装 1', '恢复默认', '导入备份', '导出备份'].sort())
        assert.equal(field('global-username').props.value, '')
        assert.equal(field('project-username').props.value, '')
        assert.equal(field('project-picker').props.value, '1')
        assert.equal(nodesByClass(settings, 'dpt-settings-select').length, 1, 'only the project picker remains')
        assert.equal(nodesByClass(settings, 'dpt-settings-input').length, 3, 'two usernames and the hot-version count N')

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
      }],
    })
    assert.equal(tree.mockSettings.globalUsername, '全局甲')
    assert.equal(tree.mockSettings.projects[0].username, '项目乙')
    assert.equal(tree.mockSettings.projects[0].effectiveUsername, '项目乙')
    assert.equal(tree.downloads.length, 1)
    const posts = tree.requests.filter((request) => request.method === 'POST')
    assert.deepEqual(posts.map((request) => new URL(request.url, 'http://localhost').pathname), ['/api/dsh-project-task/settings/username', '/api/dsh-project-task/settings/username', '/api/dsh-project-task/settings/import'])
    assert.equal(JSON.parse(posts[0].body).scope, 'global')
    assert.equal(JSON.parse(posts[1].body).projectId, 1)
    assert.deepEqual(JSON.parse(posts[2].body), { projectId: 1, text: JSON.stringify({ tasks: 2, archived: 1 }) })
    assert.equal(tree.requests.filter((request) => request.url.includes('/settings/export?projectId=1')).length, 1)
    assert.equal(storage['dsh-project-task-view-prefs-v1'], undefined, 'no task-view preference state is written')
    assert.equal(tree.requests.some((request) => request.url.includes('/state')), false, 'settings no longer rely on the removed task tab state')
    assert.equal(tree.requests.some((request) => request.url.includes('/settings/task-mode')), false, 'the removed task-mode endpoint is never requested')
  })
})

test('the Tasks tab and its old progress sidebar entry are removed without dangling registrations', async () => {
  const source = readFileSync(CLIENT, 'utf8')
  assert.equal(source.includes('conversation.view'), false, 'no conversation.view slot registration remains')
  assert.equal(source.includes('TaskView'), false, 'the TaskView component is removed')
  assert.equal(source.includes('sidebar.right.pane.tab'), false, 'the old progress dock slot is removed')
  assert.equal(source.includes('dsh-project-task-progress'), false, 'the old progress tab/guide id is removed')
  assert.equal(source.includes('sidebarRightTabs'), true, 'the watcher still uses the sidebar tab inventory')
  assert.equal(/sidebarRightTabs[^\n]*\.register\(/.test(source), false, 'no sidebar tab type/guide is registered')
  assert.equal(source.includes('taskLinkProps'), false, 'task-tab link handling is removed')
  assert.equal(source.includes('dsh-project-task-view-prefs-v1'), false, 'task-view preferences are removed')

  const tree = await renderClient(panelState())
  assert.deepEqual(Object.keys(tree.registered).sort(), ['conversation.session.header.utilities', 'plugins.bundle.config'])
  assert.equal(tree.registeredTabs.length, 0, 'no right-sidebar guide entry is registered')
  assert.equal(tree.registered['conversation.view'], undefined)
  assert.equal(tree.registered['sidebar.right.pane.tab'], undefined)
})

test('the header progress button is icon-only and opens the project progress page in the right sidebar', async () => {
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    surface: 'header',
    interact: [async ({ getTree }) => {
      const button = findNode(getTree(), (node) => node?.type === 'button' && node.props?.['data-action'] === 'open-progress')
      assert.ok(button, 'progress header button exists')
      assert.equal(button.props['aria-label'], '项目进度')
      assert.equal(button.props.title, '项目进度')
      assert.equal(nodeText(button).trim(), '', 'the button is icon-only')
      const iconPart = button.children[0]
      assert.equal(typeof iconPart?.type, 'function', 'the button renders the progress icon component')
      const icon = iconPart.type(iconPart.props)
      assert.equal(icon.type, 'svg', 'the icon component renders an svg')
      assert.equal(icon.props['aria-hidden'], true)
      await button.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 20))
    }],
  })
  const opened = tree.openedLinks.filter((link) => link.kind === 'browser')
  assert.equal(opened.length, 1)
  assert.equal(opened[0].params.url, 'http://127.0.0.1:41739/progress?id=prj_test&session=session-test')
  assert.equal(tree.openedTabs.length, 1)
  assert.equal(tree.sidebarState.expanded, true, 'opening the page reveals the right sidebar')
  assert.equal(tree.sidebarState.activeTabId, 'tab-1')
  assert.equal(tree.requests.filter((request) => request.url.includes('/progress-link?sessionId=session-test')).length, 1, 'the progress link was prefetched once on mount and the click reused it')
  assert.equal(tree.requests.some((request) => request.url.includes('/state?sessionId=session-test')), false, 'the click no longer loads full task state')
  assert.equal(nodeText(tree).includes('项目进度暂时打不开'), false)
})

test('the header progress button reuses an open progress tab and expands a collapsed sidebar', async () => {
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    surface: 'header',
    sidebarExpanded: false,
    seedTabs: [{ id: 'tab-prog', kind: 'browser', params: { url: 'http://127.0.0.1:41739/progress?id=prj_test&session=session-test' } }],
    interact: [async ({ getTree }) => {
      const button = findNode(getTree(), (node) => node?.type === 'button' && node.props?.['data-action'] === 'open-progress')
      await button.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 20))
    }],
  })
  assert.equal(tree.openedLinks.filter((link) => link.kind === 'browser').length, 0, 'the existing progress tab is reused instead of duplicated')
  assert.equal(tree.openedTabs.length, 1)
  assert.ok(tree.focusedTabs.includes('tab-prog'))
  assert.equal(tree.sidebarState.expanded, true, 'a collapsed sidebar is expanded for the reused tab')
  assert.equal(tree.sidebarState.activeTabId, 'tab-prog')
})

test('the header progress button surfaces an error and opens nothing when the progress URL is unavailable', async () => {
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    surface: 'header',
    detail: null,
    interact: [async ({ getTree }) => {
      const button = findNode(getTree(), (node) => node?.type === 'button' && node.props?.['data-action'] === 'open-progress')
      await button.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 20))
    }],
  })
  const alert = findNode(tree, (node) => node.props?.role === 'alert')
  assert.ok(alert, 'an error card is rendered instead of opening a broken tab')
  assert.match(nodeText(alert), /项目进度暂时打不开/)
  assert.match(nodeText(alert), /任务数据不受影响/)
  assert.equal(tree.openedLinks.some((link) => link.kind === 'browser'), false)
})

test('the header progress error is user-friendly and offers retry without exposing internal ports or CLI hints', async () => {
  const raw = '详情服务未能在本机启动（最后尝试端口 42086）。可手动运行 ptask detail serve --port 42086 查看错误。'
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    surface: 'header',
    detail: { available: false, error: raw },
    interact: [async ({ getTree }) => {
      const button = findNode(getTree(), (node) => node?.type === 'button' && node.props?.['data-action'] === 'open-progress')
      assert.ok(button, 'progress header button exists')
      await button.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 40))
    }],
  })
  const alert = findNode(tree, (node) => node.props?.role === 'alert')
  assert.ok(alert)
  const text = nodeText(alert)
  assert.match(text, /项目进度暂时打不开/)
  assert.match(text, /任务数据不受影响/)
  assert.match(text, /重试/)
  assert.equal(text.includes('42086'), false, 'raw port is not shown to the user')
  assert.equal(text.includes('ptask detail'), false, 'internal CLI hint is not shown to the user')
  assert.ok(findNode(alert, (node) => node?.type === 'button' && node.props?.['data-action'] === 'retry-progress'), 'a retry action is offered')
})

test('the progress watcher waits for sidebar services that arrive after the plugin applies, without a restart', async () => {
  const tree = await renderClient(panelState(), {
    autoOpen: true,
    withholdSidebarServices: true,
    watch: watchPayload('late-service-baseline', { active: false, hasTasks: true }),
  })
  assert.equal(tree.registeredTabs.length, 0, 'nothing registers a sidebar tab type')
  assert.ok(tree.registered['conversation.session.header.utilities'], 'the header entry is ready before sidebar services')
  assert.equal(tree.watchIntervals.length, 0, 'the auto-open watcher waits for sidebarRight')

  assert.deepEqual(tree.provideSidebarServices(), [], 'no progress guide/tab type is registered when sidebar services arrive')
  assert.equal(tree.watchIntervals.length, 1, 'the auto-open watcher starts once sidebarRight exists')
  await tree.tickWatch()
  assert.ok(tree.watchRequests.length >= 1, 'the watcher actually polls after late provisioning')
  assert.equal(tree.openedLinks.length, 0, 'first detection still baselines existing work without opening a page')

  assert.deepEqual(tree.withdrawSidebarServices(), [], 'withdrawing sidebar services leaves no guide registration to remove')
  assert.equal(tree.watchIntervals.length, 0, 'withdrawing the service clears the watcher timer')
  assert.deepEqual(tree.provideSidebarServices(), [], 're-providing sidebar services still registers no old entry')
  assert.equal(tree.watchIntervals.length, 1, 'the watcher restarts after the service returns')
})
