#!/usr/bin/env node
/**
 * Scoped test planner for this repo.
 *
 * Policy: docs/TESTING.md. The script reads the current git worktree changes,
 * maps them to the directly affected test files, and reports a tier
 * (T0 docs / T1 local / T2 cross-area / T3 broad). It never runs the full
 * suite unless --full is passed explicitly; --run only runs the mapped tests.
 *
 * Usage:
 *   node tools/test-scope.mjs            # print tier + affected tests
 *   node tools/test-scope.mjs --json     # machine-readable plan
 *   node tools/test-scope.mjs --run      # run mapped tests (and version lint when docs/versions changed)
 *   node tools/test-scope.mjs --full     # explicit T3 integration run (npm run test:full)
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEST_DIR = path.join(ROOT, 'test')

/** Area rules. Tests are test file basenames without .test.mjs. */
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
    id: 'host-ui',
    match: [/^client\.js$/, /^lib\/http\.js$/, /^templates\//, /^locale\//, /^lib\/(progress|detail|view|html-report|xlsx|format|presence|reply-history|milestone-health|decision-options|projection-i18n|person|quiet-sqlite-warning)/],
    tests: ['client', 'plugin', 'http-host-half', 'progress-watch', 'usernames-settings', 'progress-view', 'progress-versions', 'detail-server', 'i18n-pages'],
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
    id: 'preset-removal',
    match: [/^presets\//, /^test-support\//, /^lib\/leader-policy\.js$/],
    tests: ['project-leader-mode', 'cli-startup-cost', 'standalone-cli', 'cli-command-contract'],
  },
  {
    id: 'scope-tool',
    match: [/^tools\/test-scope\.mjs$/],
    tests: ['test-scope'],
  },
])

/** Files that never need unit tests directly (docs, ledger, deliverables). */
const DOC_ONLY = [/^docs\/(?!templates\/|versions\/|VERSIONING\.md$|PM-OPERATIONS-HANDBOOK\.md$)/, /^README\.md$/, /^SPEC\.md$/, /^AGENTS\.md$/, /^deliverables\//, /^docs\/ptask\//]

function existingTests(names) {
  const available = new Set(readdirSync(TEST_DIR).filter((name) => name.endsWith('.test.mjs')).map((name) => name.replace(/\.test\.mjs$/, '')))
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
    try {
      text = readFileSync(path.join(TEST_DIR, name), 'utf8')
    } catch {
      continue
    }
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
  const areas = []
  const tests = new Set()
  const dynamic = []
  const unmatched = []
  for (const file of files) {
    if (/^test\/[^/]+\.test\.mjs$/.test(file)) tests.add(file.slice(5).replace(/\.test\.mjs$/, ''))
    if (DOC_ONLY.some((re) => re.test(file))) continue
    let matched = false
    for (const rule of AREA_RULES) {
      if (rule.match.some((re) => re.test(file))) {
        matched = true
        if (!areas.includes(rule.id)) areas.push(rule.id)
        for (const name of rule.tests) tests.add(name)
      }
    }
    if (!matched && !/^test\//.test(file)) {
      unmatched.push(file)
      const hits = dynamicTests(file)
      for (const name of hits) {
        tests.add(name)
        dynamic.push(`${file} → ${name}`)
      }
    }
  }
  const mapped = existingTests([...tests].sort())
  const sourceCount = sources.length
  let tier = 'T0'
  if (sourceCount > 0) {
    if (areas.length >= 4 || sourceCount >= 25) tier = 'T3'
    else if (areas.length >= 2 || sourceCount >= 5) tier = 'T2'
    else tier = 'T1'
  }
  const lint = files.some((file) => file.startsWith('docs/versions/'))
  const fullRecommended = tier === 'T3'
  return {
    files,
    areas,
    tier,
    fullRecommended,
    lintRecommended: lint,
    tests: mapped,
    dynamic,
    unmatched,
    notes: [
      tier === 'T3' ? '大改动：集成/验收阶段跑一次全量（npm run test:full）；分域证据可复用，但发版前必须全量测试通过（docs/TESTING.md §3.1）。' : '',
      '发版前硬门槛：任何发版/发布/部署/对外交付前必须全量测试通过；见 docs/TESTING.md 与 skills/ptask-workflow/references/testing.md。',
      tier === 'T2' ? '跨区域改动：只跑受影响测试并集；发现缺口再升级。' : '',
      tier === 'T1' ? '单点改动：只跑直接映射测试。' : '',
      tier === 'T0' ? '文档/文案改动：不跑单测；docs/versions 改动跑 version lint。' : '',
      lint ? 'docs/versions 改动：先跑 ptask version lint。' : '',
      unmatched.length ? `未匹配到静态区域的改动：${unmatched.join(', ')}（已用引用扫描补测试；仍无覆盖时用 npm test 兜底）` : '',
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
  console.log('T3 集成回归：npm run test:full（仅此一次；不要按每次编辑重复）')
  return spawnSync('npm', ['run', 'test:full'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1
}

function main(argv) {
  const json = argv.includes('--json')
  const run = argv.includes('--run')
  const full = argv.includes('--full')
  const plan = buildPlan(gitChangedFiles())
  if (json) {
    console.log(JSON.stringify(plan, null, 2))
  } else {
    console.log(`改动 ${plan.files.length} 个文件；等级 ${plan.tier}；区域：${plan.areas.join(', ') || '（仅文档/台账）'}`)
    console.log(`映射测试（${plan.tests.length}）：${plan.tests.join(', ') || '（无）'}`)
    if (plan.lintRecommended) console.log('文档校验：node bin/ptask.mjs version lint')
    for (const note of plan.notes) console.log(`提示：${note}`)
    console.log('建议：node tools/test-scope.mjs --run' + (plan.fullRecommended ? '（T3 可按需改为 --full 一次）' : ''))
  }
  if (full) return runFull()
  if (!run) return 0
  let status = 0
  if (plan.lintRecommended) {
    const lint = spawnSync(process.execPath, ['bin/ptask.mjs', 'version', 'lint'], { cwd: ROOT, stdio: 'inherit' })
    status = lint.status ?? 1
  }
  if (plan.tests.length && status === 0) {
    console.log(`运行映射测试（${plan.tests.length} 个）：node --test ${plan.tests.map((name) => `test/${name}.test.mjs`).join(' ')}`)
    const result = spawnSync(process.execPath, ['--test', ...plan.tests.map((name) => `test/${name}.test.mjs`)], { cwd: ROOT, stdio: 'inherit' })
    status = result.status ?? 1
  } else if (!plan.tests.length && !plan.lintRecommended) {
    console.log('没有需要运行的单元测试；本次为文档/文案改动。')
  }
  return status
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
