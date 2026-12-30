import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** Cordis-shaped context that records injection, effects and warnings. */
function mockCtx() {
  const injections = []
  const effects = []
  const warnings = []
  const systemPrompt = { section: () => () => {}, context: () => () => {} }
  const ctx = {
    inject: (services, callback) => {
      injections.push(services)
      if (typeof callback === 'function') callback(ctx)
    },
    on: () => {},
    effect: (factory) => {
      effects.push(factory)
      return () => {}
    },
    get: (name) => (name === 'systemPrompt' ? systemPrompt : undefined),
    logger: { warn: (message) => warnings.push(message) },
  }
  ctx.systemPrompt = systemPrompt
  return { ctx, injections, effects, warnings }
}

test('the portable route is mounted on /api as soon as connection exists', () => {
  const webRoutes = []
  const fetchRoutes = []
  const { ctx, effects } = mockCtx()
  ctx.webServer = {
    register: (route) => {
      webRoutes.push(route)
      return () => {}
    },
    tapIndex: () => () => {},
    getOrigin: () => 'http://127.0.0.1:1',
  }
  ctx.connection = {
    fetch: {
      register: (route) => {
        fetchRoutes.push(route)
        return async () => {}
      },
    },
  }
  apply(ctx, {})
  for (const factory of effects) factory()
  assert.equal(webRoutes.length, 1)
  assert.deepEqual({ kind: webRoutes[0].kind, path: webRoutes[0].path }, { kind: 'prefix', path: '/dsh-project-task' })
  assert.equal(fetchRoutes.length, 13)
  assert.ok(fetchRoutes.every((route) => route.path.startsWith('/api/dsh-project-task/')))
  const methodsOf = (suffix) => fetchRoutes.find((route) => route.path === `/api/dsh-project-task${suffix}`)?.methods
  for (const suffix of ['/health', '/sessions/alive', '/state', '/progress-link', '/progress-watch', '/task', '/settings', '/settings/export']) assert.deepEqual(methodsOf(suffix), ['GET'])
  for (const suffix of ['/settings/username', '/settings/import']) assert.deepEqual(methodsOf(suffix), ['POST'])
  assert.equal(methodsOf('/settings/version-prompt'), undefined, 'version-prompt settings endpoint is removed')
  assert.deepEqual(methodsOf('/settings/hot-versions'), ['GET', 'POST'])
  assert.deepEqual(methodsOf('/settings/skills'), ['GET'])
  assert.deepEqual(methodsOf('/settings/skills/install'), ['POST'])
  assert.equal(methodsOf('/settings/mcp'), undefined, 'MCP settings endpoints are removed')
  assert.equal(methodsOf('/settings/mcp-sync'), undefined, 'MCP sync endpoints are removed')
  assert.equal(methodsOf('/settings/task-mode'), undefined, 'task-mode settings endpoint is removed')
  assert.equal(methodsOf('/session-badges'), undefined, 'session-row badge endpoint is removed')
  assert.equal(methodsOf('/export'), undefined, 'task-tab export endpoint is removed')
  assert.ok(fetchRoutes.some((route) => route.path === '/api/dsh-project-task/state'))
  assert.equal(fetchRoutes.some((route) => ['/action', '/version', '/timeline'].some((suffix) => route.path.endsWith(suffix))), false)
})

test('plugin detail metadata balances a 200–300 character Chinese intro with necessary capabilities and ships its documents', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const lang of ['zh', 'en']) {
    const meta = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8')).meta
    assert.ok(meta.title && meta.description)
    assert.match(meta.detail, /^docs\/[A-Za-z0-9._/-]+\.md$/)
    assert.ok(!meta.detail.split('/').includes('..'))
    assert.ok(pkg.files.includes(meta.detail), `${lang} detail document is not packaged`)
    const doc = readFileSync(new URL(`../${meta.detail}`, import.meta.url), 'utf8')
    const visible = `${meta.title}\n${meta.description}\n${doc}`
    const rawLength = [...visible].length
    // Measure without Markdown decoration or whitespace too; both readings comply for Chinese.
    const compact = visible.replace(/[`*_#>\[\]\s]/g, '')
    const compactLength = [...compact].length
    if (lang === 'zh') {
      assert.ok(rawLength >= 200 && rawLength <= 300, `zh intro raw text must stay in 200–300 characters: ${rawLength}`)
      assert.ok(compactLength >= 200 && compactLength <= 300, `zh visible intro must stay in 200–300 characters: ${compactLength}`)
    } else {
      // The English localization carries the same necessary explanation; allow its natural expansion.
      assert.ok(rawLength >= 200 && rawLength <= 560, `en intro raw text outside review budget: ${rawLength}`)
      assert.ok(compactLength >= 200 && compactLength <= 500, `en visible intro outside review budget: ${compactLength}`)
    }
    assert.ok(visible.includes(lang === 'zh' ? '插件 → 任务' : 'Plugins → Tasks'))
    for (const capability of lang === 'zh' ? ['项目进度', '版本', '里程碑', '依赖', 'docs/ptask', 'Markdown', 'SQLite', 'JSON 备份', '用户名'] : ['progress', 'versions', 'milestones', 'dependencies', 'docs/ptask', 'Markdown', 'index/cache', 'JSON backups', 'usernames']) {
      assert.ok(visible.includes(capability), `${lang} intro must explain ${capability}`)
    }
    assert.equal(visible.includes('快照') || visible.includes('snapshots'), false, 'retired project snapshot model must not leak into plugin intro')
    for (const stale of ['紧急度', 'urgency']) assert.equal(visible.includes(stale), false, `intro still mentions retired field: ${stale}`)
  }
})

test('ui.enabled=false warns and mounts no Web route', () => {
  const { ctx, injections, warnings } = mockCtx()
  apply(ctx, { ui: { enabled: false } })
  assert.ok(!injections.some((services) => services.includes('webServer')))
  assert.ok(!injections.some((services) => services.includes('connection')))
  assert.ok(warnings.some((message) => message.includes('ui.enabled=false')))
})
