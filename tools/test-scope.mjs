#!/usr/bin/env node
/**
 * Scoped test planner for this repo.
 *
 * Policy: docs/TESTING.md. The script reads the current git worktree changes,
 * maps them to directly affected non-browser test files, and separately to
 * associated real-browser test files (browser layer). It never runs the full
 * suite unless --full is passed explicitly; --run runs only mapped non-browser
 * tests; --browser explicitly runs only the mapped browser files.
 *
 * Usage:
 *   node tools/test-scope.mjs              # print tier, mapped tests + associated browser files
 *   node tools/test-scope.mjs --json       # machine-readable plan
 *   node tools/test-scope.mjs --run        # run mapped non-browser tests (+ version lint when docs/versions changed)
 *   node tools/test-scope.mjs --browser    # explicitly run mapped browser-layer files (serial)
 *   node tools/test-scope.mjs --full       # explicit full run (only release/milestone acceptance/user request)
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEST_DIR = path.join(ROOT, 'test')

/** All browser-layer files are named browser-*.test.mjs (or import the browser driver). */
export const BROWSER_TEST_PREFIX = 'browser-'

/** Area rules. `tests` are non-browser test basenames; `browser` are browser-layer basenames. */
export const AREA_RULES = Object.freeze([
  { id: 'skills', match: [/^skills\//], tests: ['skills-manifest', 'skills-install', 'doc-rules'] },
  {
    id: 'doc-rules',
    match: [/^docs\/templates\//, /^docs\/VERSIONING\.md$/, /^docs\/PM-OPERATIONS-HANDBOOK\.md$/],
    tests: ['doc-rules', 'version-prompt-removed', 'skills-manifest'],
  },
  {
    id: 'version-docs',
    match: [/^docs\/versions\//, /^lib\/doc-lint\.js$/],
    tests: ['doc-lint', 'doc-rules', 'version-notes', 'version-notes-cli-draft', 'versioning'],
  },
  {
    id: 'cli-surface',
    match: [/^lib\/cli\/(catalog|main|new-help|args|output|removed|help)\.mjs$/],
    tests: ['cli-command-contract', 'cli-startup-cost', 'cli-stderr-contract', 'retired-cli', 'standalone-cli'],
  },
  {
    id: 'cli-org-version',
    match: [/^lib\/cli\/org\.mjs$/],
    tests: ['versioning', 'version-notes', 'version-notes-cli-draft', 'version-prompt-removed', 'version-domain', 'milestone-cli', 'doc-rules', 'doc-lint', 'release-idempotency', 'org', 'org-v2-core'],
  },
  {
    id: 'version-notes',
    match: [/^lib\/version-notes\.js$/, /^lib\/versioning\.js$/],
    tests: ['version-notes', 'version-notes-cli-draft', 'versioning', 'version-domain', 'version-flow-fixes', 'doc-rules', 'doc-lint', 'release-idempotency', 'progress-versions'],
  },
  {
    id: 'cli-task',
    match: [/^lib\/cli\/task\.mjs$/, /^lib\/cli\/next-commands\.mjs$/],
    tests: ['completion-cleanup', 'next-commands-status', 'done-evidence-gate', 'evidence-file', 'handoff', 'cli-stderr-contract'],
  },
  {
    id: 'ledger-core',
    match: [/^lib\/(service|model|context-ops|brief|closeout|derive|delivery-format|note-guard|preconditions|project|report|resources|snapshot|store|tags|transfer)\.js$/],
    tests: ['completion-cleanup', 'model', 'versioning', 'index-migrate', 'done-evidence-gate', 'evidence-file', 'handoff', 'context-goal', 'context-injection', 'context-root-guard', 'detail-server', 'closeout', 'reclaim-stale', 'history-prune'],
  },
  {
    id: 'ledger-format',
    match: [/^lib\/docs\//, /^lib\/ledger\//, /^lib\/index\//],
    tests: ['docs-codec', 'file-ledger', 'ledger-task-slim', 'index-build', 'index-sync', 'index-cli', 'index-migrate', 'hot-index', 'hot-set'],
  },
  {
    id: 'progress-ui',
    match: [/^templates\/progress\.(js|css|html)$/],
    tests: ['progress-view', 'progress-versions', 'progress-watch', 'progress-now-next', 'detail-server', 'http-host-half'],
    browser: ['browser-progress', 'browser-progress-versions', 'browser-progress-controls', 'browser-progress-scope', 'browser-pages-layout'],
  },
  {
    id: 'detail-ui',
    match: [/^templates\/detail\.(js|css|html)$/],
    tests: ['detail-server', 'progress-view', 'http-host-half'],
    browser: ['browser-detail', 'browser-pages-layout'],
  },
  {
    id: 'locale-ui',
    match: [/^locale\//],
    tests: ['client', 'plugin'],
    browser: ['browser-pages-layout', 'browser-detail'],
  },
  {
    id: 'host-ui',
    match: [/^client\.js$/, /^lib\/http\.js$/, /^lib\/(progress|detail|view|html-report|xlsx|format|presence|reply-history|milestone-health|decision-options|projection-i18n|person|quiet-sqlite-warning)/],
    tests: ['client', 'plugin', 'http-host-half', 'progress-watch', 'usernames-settings', 'progress-view', 'progress-versions', 'detail-server'],
  },
  {
    id: 'host-entry',
    match: [/^index\.js$/, /^cordis\.patch\.yml$/, /^package\.json$/],
    tests: ['cli-startup-cost', 'project-leader-mode', 'plugin', 'context-injection', 'http-host-half', 'cli-command-contract'],
  },
  {
    id: 'cli-other',
    match: [/^lib\/cli\/(?!catalog|main|new-help|args|output|removed|help|org|task|next-commands)/, /^bin\//],
    tests: ['cli-command-contract', 'cli-startup-cost', 'cli-stderr-contract', 'standalone-cli', 'retired-cli'],
  },
  {
    id: 'browser-support',
    match: [/^test-support\/(browser|detail-helpers)\.mjs$/],
    tests: [],
    browser: ['*'],
  },
  {
    id: 'preset-removal',
    match: [/^presets\//, /^test-support\//, /^lib\/leader-policy\.js$/],
    tests: ['project-leader-mode', 'cli-startup-cost', 'standalone-cli', 'cli-command-contract'],
  },
  {
    id: 'scope-tool',
    match: [/^tools\/(test-scope|run-full-tests)\.mjs$/],
    tests: ['test-scope'],
  },
])

/** Files that never need unit tests directly (docs, ledger, deliverables). */
const DOC_ONLY = [/^docs\/(?!templates\/|versions\/|VERSIONING\.md$|PM-OPERATIONS-HANDBOOK\.md$)/, /^README\.md$/, /^SPEC\.md$/, /^AGENTS\.md$/, /^deliverables\//, /^docs\/ptask\//]

function testNamesAvailable() {
  if (!existsSync(TEST_DIR)) return []
  return readdirSync(TEST_DIR).filter((name) => name.endsWith('.test.mjs')).map((name) => name.replace(/\.test\.mjs$/, ''))
}

function browserTestSet() {
  const names = new Set()
  for (const name of testNamesAvailable()) {
    let text = ''
    try { text = readFileSync(path.join(TEST_DIR, `${name}.test.mjs`), 'utf8') } catch { continue }
    if (name.startsWith(BROWSER_TEST_PREFIX) || /test-support\/browser\.mjs|launchBrowser|findBrowser/.test(text)) names.add(name)
  }
  return names
}

/** Scenario module (test-support/browser-scenarios/<stem>.mjs) → its browser group file. */
function scenarioGroupMap() {
  const map = new Map()
  for (const name of testNamesAvailable()) {
    if (!name.startsWith(BROWSER_TEST_PREFIX)) continue
    let text = ''
    try { text = readFileSync(path.join(TEST_DIR, `${name}.test.mjs`), 'utf8') } catch { continue }
    for (const m of text.matchAll(/browser-scenarios\/([^'"\n]+?)(?:\.mjs)?['"]/g)) map.set(m[1].replace(/\.mjs$/, ''), name)
  }
  return map
}

function existingTests(names) {
  const available = new Set(testNamesAvailable())
  return names.filter((name) => available.has(name))
}

function dynamicTests(file) {
  if (!/^(lib|index\.js|client\.js|test-support|tools)\//.test(file) && !['index.js', 'client.js'].includes(file)) return []
  if (!existsSync(TEST_DIR)) return []
  const base = path.basename(file)
  const rel = file.replace(/\\/g, '/')
  const hits = []
  for (const name of readdirSync(TEST_DIR)) {
    if (!name.endsWith('.test.mjs')) continue
    let text = ''
    try { text = readFileSync(path.join(TEST_DIR, name), 'utf8') } catch { continue }
    if (text.includes(`../${rel}`) || text.includes(rel) || (base.endsWith('.js') && text.includes(base))) {
      hits.push(name.replace(/\.test\.mjs$/, ''))
    }
  }
  return hits
}

/**
 * Build a scoped test plan from changed paths (repo-relative, forward slashes).
 * Exported for tests and other tooling; no git or process side effects.
 */
export function buildPlan(changedFiles, options = {}) {
  const files = [...new Set((changedFiles || []).map((file) => String(file).replace(/\\/g, '/')).filter(Boolean))]
  const sources = files.filter((file) => !DOC_ONLY.some((re) => re.test(file)))
  const availableBrowser = browserTestSet()
  const scenarioMap = scenarioGroupMap()
  const areas = []
  const tests = new Set()
  const browser = new Set()
  const dynamic = []
  const unmatched = []
  for (const file of files) {
    if (/^test\/[^/]+\.test\.mjs$/.test(file)) {
      const name = file.slice(5).replace(/\.test\.mjs$/, '')
      if (name.startsWith(BROWSER_TEST_PREFIX) || availableBrowser.has(name)) browser.add(name)
      else tests.add(name)
    }
    if (/^test-support\/browser-scenarios\/[^/]+\.mjs$/.test(file)) {
      const stem = path.basename(file).replace(/\.mjs$/, '')
      const group = scenarioMap.get(stem)
      if (group) browser.add(group)
      continue
    }
    if (DOC_ONLY.some((re) => re.test(file))) continue
    if (/^docs\/versions\//.test(file)) {
      // version docs still map through version-docs below; nothing browser-specific
    }
    let matched = false
    for (const rule of AREA_RULES) {
      if (rule.match.some((re) => re.test(file))) {
        matched = true
        if (!areas.includes(rule.id)) areas.push(rule.id)
        for (const name of rule.tests) tests.add(name)
        for (const name of rule.browser || []) {
          if (name === '*') for (const available of availableBrowser) browser.add(available)
          else browser.add(name)
        }
      }
    }
    if (!matched && !/^test\//.test(file)) {
      unmatched.push(file)
      const hits = dynamicTests(file)
      for (const name of hits) {
        if (availableBrowser.has(name)) browser.add(name)
        else tests.add(name)
        dynamic.push(`${file} → ${name}`)
      }
    }
  }
  const browserTests = [...browser].filter((name) => availableBrowser.has(name)).sort()
  const mapped = existingTests([...tests].filter((name) => !availableBrowser.has(name)).sort())
  const sourceCount = sources.length
  let tier = 'T0'
  if (sourceCount > 0) {
    if (areas.length >= 4 || sourceCount >= 25) tier = 'T3'
    else if (areas.length >= 2 || sourceCount >= 5) tier = 'T2'
    else tier = 'T1'
  }
  const lint = files.some((file) => file.startsWith('docs/versions/'))
  return {
    files,
    areas,
    tier,
    fullRecommended: false,
    lintRecommended: lint,
    tests: mapped,
    browserTests,
    dynamic,
    unmatched,
    notes: [
      tier === 'T3' ? '大改动：先跑映射的非浏览器测试；浏览器层不计入全量，只有真实渲染/交互确有必要时才 --browser 显式运行关联浏览器文件；全量（不含浏览器）只在发版/里程碑验收/用户明确要求时（--full）跑一次。' : '',
      '发版前硬门槛：任何发版/发布/部署/对外交付前必须全量测试（不含真实浏览器）通过；全量只在必要节点，启动前先冻结改动；浏览器层独立、不计入全量。',
      tier === 'T2' ? '跨区域改动：只跑受影响非浏览器测试并集；涉及真实渲染/交互再按需 --browser。' : '',
      tier === 'T1' ? '单点改动：只跑直接映射的非浏览器测试。' : '',
      tier === 'T0' ? '文档/文案改动：不跑单测、不跑浏览器；docs/versions 改动跑 version lint。' : '',
      lint ? 'docs/versions 改动：先跑 ptask version lint。' : '',
      browserTests.length ? `关联浏览器用例 ${browserTests.length} 个（不计入全量，默认不运行；只有真实渲染/交互/浏览器行为是验证必需时才显式 --browser 运行）：${browserTests.join(', ')}` : '',
      unmatched.length ? `未匹配到静态区域的改动：${unmatched.join(', ')}（已用引用扫描补测试；仍无覆盖时先说明关联依据并选最接近的直接测试，不要默认全量或拉起浏览器，不确定就请示）` : '',
    ].filter(Boolean),
  }
}

function gitChangedFiles() {
  const raw = execFileSync('git', ['-C', ROOT, 'status', '--porcelain'], { encoding: 'utf8' })
  const files = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    let file = line.slice(3).trim()
    if (file.includes(' -> ')) file = file.split(' -> ').pop()
    file = file.replace(/^"|"$/g, '')
    files.push(file.replace(/\\/g, '/'))
  }
  return files
}

function runFull() {
  console.log('显式全量（非浏览器全部用例，不含真实浏览器；仅发版前、里程碑验收、用户明确要求，预计约 2–3 分钟；启动前冻结改动）：npm run test:full')
  return spawnSync('npm', ['run', 'test:full'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1
}

function runTests(files, { serial = false } = {}) {
  const argv = ['--test']
  if (serial) argv.push('--test-concurrency=1')
  argv.push(...files)
  return spawnSync(process.execPath, argv, { cwd: ROOT, stdio: 'inherit' }).status ?? 1
}

function main(argv) {
  const json = argv.includes('--json')
  const run = argv.includes('--run')
  const browserFlag = argv.includes('--browser')
  const full = argv.includes('--full')
  const plan = buildPlan(gitChangedFiles())
  if (json) {
    console.log(JSON.stringify(plan, null, 2))
  } else {
    console.log(`改动 ${plan.files.length} 个文件；等级 ${plan.tier}；区域：${plan.areas.join(', ') || '（仅文档/台账）'}`)
    console.log(`映射非浏览器测试（${plan.tests.length}）：${plan.tests.join(', ') || '（无）'}`)
    console.log(`关联浏览器用例（${plan.browserTests.length}，不计入全量、默认不跑）：${plan.browserTests.join(', ') || '（无）'}`)
    if (plan.lintRecommended) console.log('文档校验：node bin/ptask.mjs version lint')
    for (const note of plan.notes) console.log(`提示：${note}`)
    if (!run && !browserFlag && !full) {
      const hints = ['node tools/test-scope.mjs --run']
      if (plan.browserTests.length) hints.push('node tools/test-scope.mjs --browser（仅在真实渲染/交互必要时）')
      console.log(`建议：${hints.join('；或 ')}`)
    }
  }
  if (full) return runFull()
  let status = 0
  if ((run || browserFlag) && plan.lintRecommended) {
    const lint = spawnSync(process.execPath, ['bin/ptask.mjs', 'version', 'lint'], { cwd: ROOT, stdio: 'inherit' })
    status = lint.status ?? 1
  }
  if (run && plan.tests.length && status === 0) {
    console.log(`运行映射非浏览器测试（${plan.tests.length} 个）：node --test ${plan.tests.map((name) => `test/${name}.test.mjs`).join(' ')}`)
    status = runTests(plan.tests.map((name) => `test/${name}.test.mjs`))
  } else if (run && !plan.tests.length && !plan.lintRecommended && !browserFlag) {
    console.log('没有需要运行的非浏览器单元测试；本次为文档/文案改动。')
  }
  if (run && !browserFlag && plan.browserTests.length) {
    console.log(`未运行关联浏览器用例（${plan.browserTests.join(', ')}）；浏览器层不计入全量，仅在改动涉及真实渲染/交互且确有必要时显式运行：node tools/test-scope.mjs --browser`)
  }
  if (browserFlag) {
    if (!plan.browserTests.length) {
      console.log('没有关联的浏览器用例。')
    } else if (status === 0) {
      console.log(`显式运行关联浏览器用例（${plan.browserTests.length} 个，串行）：${plan.browserTests.join(', ')}`)
      status = runTests(plan.browserTests.map((name) => `test/${name}.test.mjs`), { serial: true })
    }
  }
  return status
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
