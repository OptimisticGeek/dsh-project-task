/**
 * T-0520 (A2): with task mode gone, root agents still get a short hosted rule
 * pointer whenever the project has a ptask ledger. The pointer stays
 * <=600 characters together with the existing 160-char summary, is never
 * injected for sub-agents or plain directories, and is not duplicated on
 * compaction events.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { apply } from '../index.js'
import { projectExists } from '../lib/database.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const POINTER_MARKERS = ['ptask-workflow', '只写最终态', '整篇重写', 'ptask status --closeout', 'create_goal', '无人值守']

function cli(root, args) {
  const result = spawnSync(process.execPath, [pickBin(args), '--project', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: testEnv({ PTASK_SESSION: 'context-injection-test', PTASK_ACTOR: 'context-tester' }),
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}

function mockCtx() {
  const handlers = new Map()
  const ctx = {
    inject: () => {},
    on: (name, fn) => {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(fn)
    },
    effect: () => () => {},
    get: () => undefined,
    logger: { warn: () => {} },
  }
  return { ctx, handlers }
}

function emit(handlers, name, payload) {
  for (const fn of handlers.get(name) || []) fn(payload)
}

function rootAgent(root, header = {}) {
  const contexts = []
  const systemPrompt = {
    context: (options) => {
      contexts.push(options)
      return () => {}
    },
    section: () => () => {},
  }
  const agent = {
    id: 'agent-root',
    session: { header: { id: 'session-root', cwd: root, ...header } },
    ctx: {
      effect: (fn) => {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      get: (name) => (name === 'systemPrompt' ? systemPrompt : undefined),
    },
  }
  return { agent, contexts }
}

function withRoot(prefix, runTest) {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix))
  try {
    return runTest(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function injectedText(root, options = {}) {
  cli(root, ['init'])
  if (options.task) cli(root, ['task', 'create', '--title', options.task, '--json'])
  const { ctx, handlers } = mockCtx()
  apply(ctx, {})
  const { agent, contexts } = rootAgent(root, options.header || {})
  emit(handlers, 'agent/created', { agent, source: 'new' })
  return { agent, contexts, handlers }
}

test('a root agent in a project with a ledger receives the 160-char summary plus the rule pointer', () => {
  withRoot('ptask-context-ledger-', (root) => {
    const { contexts } = injectedText(root, { task: '文档规则注入测试' })
    assert.equal(contexts.length, 1, 'exactly one context is registered for the root agent')
    assert.equal(contexts[0].name, 'dsh-project-task')
    assert.equal(contexts[0].order, 950)
    const text = contexts[0].text()
    assert.match(text, /^任务：/, 'the original summary is kept first')
    for (const marker of POINTER_MARKERS) assert.ok(text.includes(marker), `pointer keeps: ${marker}`)
    assert.ok(text.includes('项目有 ptask 台账'), 'pointer explains why it appears')
    assert.ok(text.length <= 600, `injected text stays bounded: ${text.length}`)
    assert.ok(text.length <= 160 + 1 + 120, `pointer stays short: ${text.length}`)
    assert.equal(text.includes('你是'), false, 'no persona is injected')
    assert.equal(text.split('ptask-workflow').length - 1, 1, 'the pointer is not duplicated')
    assert.equal(contexts[0].text(), text, 'the text is stable across calls')
  })
})

test('an initialized ledger with no tasks still gets the pointer with an equivalent summary', () => {
  withRoot('ptask-context-empty-', (root) => {
    const { contexts } = injectedText(root)
    assert.equal(contexts.length, 1)
    const text = contexts[0].text()
    assert.ok(text.includes('本项目暂无任务'), 'empty ledger keeps an equivalent summary')
    for (const marker of POINTER_MARKERS) assert.ok(text.includes(marker), `pointer keeps: ${marker}`)
    assert.ok(text.length <= 600, `injected text stays bounded: ${text.length}`)
  })
})

test('a plain directory without a ledger gets no context and no project row', () => {
  withRoot('ptask-context-noledger-', (root) => {
    assert.equal(projectExists(root), false)
    const { ctx, handlers } = mockCtx()
    apply(ctx, {})
    const { agent, contexts } = rootAgent(root)
    emit(handlers, 'agent/created', { agent, source: 'new' })
    assert.equal(contexts.length, 1)
    assert.equal(contexts[0].text(), '', 'no ledger means no injection')
    assert.equal(projectExists(root), false, 'reading the prompt must not create a ledger row')
  })
})

test('sub-agents never receive the ledger pointer', () => {
  withRoot('ptask-context-subagent-', (root) => {
    const { ctx, handlers } = mockCtx()
    apply(ctx, {})
    const { agent, contexts } = rootAgent(root, { origin: 'subagent', parentSession: 'session-parent' })
    emit(handlers, 'agent/created', { agent, source: 'new' })
    assert.equal(contexts.length, 0, 'sub-agent registration is skipped')
  })
})

test('compaction events do not re-register or duplicate the pointer', () => {
  withRoot('ptask-context-compact-', (root) => {
    cli(root, ['init'])
    cli(root, ['task', 'create', '--title', '压缩场景', '--json'])
    const { ctx, handlers } = mockCtx()
    apply(ctx, {})
    const { agent, contexts } = rootAgent(root, { parentSession: undefined })
    emit(handlers, 'agent/created', { agent, source: 'new' })
    const first = contexts[0].text()
    emit(handlers, 'agent/created', { agent, source: 'compact' })
    assert.equal(contexts.length, 1, 'compact events do not register a second context')
    assert.equal(contexts[0].text(), first)
    assert.equal(first.split('ptask-workflow').length - 1, 1, 'the pointer appears once after compaction')
    assert.ok(first.length <= 600)
  })
})

test('the injected context stays under 600 chars even with many tasks', () => {
  withRoot('ptask-context-many-', (root) => {
    cli(root, ['init'])
    for (let index = 0; index < 12; index += 1) {
      cli(root, ['task', 'create', '--title', `任务 ${index + 1} - 一个比较长的任务标题用于撑大摘要`, '--json'])
    }
    const { ctx, handlers } = mockCtx()
    apply(ctx, {})
    const { agent, contexts } = rootAgent(root)
    emit(handlers, 'agent/created', { agent, source: 'new' })
    const text = contexts[0].text()
    assert.ok(text.length <= 600, `many tasks still stay bounded: ${text.length}`)
    assert.match(text, /^任务：/, 'summary stays first')
    for (const marker of POINTER_MARKERS) assert.ok(text.includes(marker), `pointer keeps: ${marker}`)
  })
})
