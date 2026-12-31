/**
 * Read-only lint for the user-facing version documents under docs/versions.
 *
 * Scope: the active version's milestone docs (mode A) and version notes
 * (mode B). Archived or already-released docs are historical snapshots and
 * are not linted unless the caller explicitly asks for --all.
 *
 * The rules mirror the doc-writing references shipped with the ptask-workflow
 * skill (skills/ptask-workflow/references/doc-writing.md). This module
 * never writes or rewrites a document: it only reports issues so the caller
 * can rewrite the document from the final state.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { notesDirs } from './version-notes.js'

/** Target / hard caps in non-whitespace characters. */
export const DOC_LINT_LIMITS = Object.freeze({
  milestone: Object.freeze({ target: 300, hard: 500 }),
  version: Object.freeze({ target: 600, hard: 800 }),
})

const MILESTONE_SECTIONS = Object.freeze(['关键变更', '验证', '注意'])
// 注意 is optional per doc-writing (only when there are limits/migrations/leftovers).
const MILESTONE_REQUIRED = Object.freeze(['关键变更', '验证'])
const VERSION_SECTIONS = Object.freeze(['本版重点', '主要变更', '使用与验证', '注意事项'])
const VERSION_REQUIRED = Object.freeze(['本版重点', '主要变更', '使用与验证'])

/** Per-line checks. Each rule reports at most once per line. */
const LINE_RULES = Object.freeze([
  {
    code: 'boss-request',
    severity: 'error',
    re: /按(?:老板|用户|你)(?:的)?(?:要求|决定|指示)|老板\s*(?:20\d\d|要求|决定)/,
    message: '禁止“按老板/按用户要求”式过程来源；只写最终事实',
  },
  {
    code: 'process-timeline',
    severity: 'error',
    re: /随后|再补充|后续补充|补充说明|修订记录|更新记录|变更历史|验收对照|第\s*[0-9一二三四五六七八九十]+\s*轮/,
    message: '禁止“随后/再补充/第 N 轮/修订记录/验收对照”等过程时间线；整篇重写为最终态',
  },
  {
    code: 'written-date',
    severity: 'error',
    re: /写于\s*(?:20\d\d|\d{4})/,
    message: '不要写“写于 …”的日期标记',
  },
  {
    code: 'pid-port',
    severity: 'error',
    re: /\bPID\b|pid\s*\d+|(?:127\.0\.0\.1|localhost):\d+|codeStamp|:\d{4,5}\b/i,
    message: '不要写 PID/端口/codeStamp 等运行过程细节',
  },
  {
    code: 'test-count',
    severity: 'error',
    re: /\b\d+\s*\/\s*\d+\s*(?:通过|pass(?:ed)?)|\b\d+\s*项(?:通过|测试)|\b\d+\s*个用例|\b\d+\s*失败\b|(?:通过|失败)\s*\d+\s*(?:项|个)?/i,
    message: '不要写测试计数/断言数量；验证只写可复核入口与结论',
  },
  {
    code: 'source-path',
    severity: 'error',
    re: /(?:lib|test|templates)\/[\w./-]+\.(?:js|mjs|ts)\b/,
    message: '不要写源码/测试文件路径（用户可直接操作的路径/命令除外）',
  },
  {
    code: 'commit-hash',
    severity: 'error',
    re: /\b[0-9a-f]{7,40}\b/i,
    message: '不要写提交哈希；过程记录留在台账/git',
  },
  {
    code: 'date',
    severity: 'warn',
    re: /\b20\d\d[-/.]\d{1,2}[-/.]\d{1,2}\b/,
    message: '尽量不写过程日期；发布日等信息放台账/发版记录',
  },
])

/** Non-whitespace character count used for the length budget. */
export function docCharCount(text) {
  return String(text == null ? '' : text).replace(/\s+/g, '').length
}

function normalizedHeading(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[：:。.]+$/, '')
}

/** Collect ATX level-2 headings while skipping fenced code blocks. */
function collectHeadings(text) {
  const headings = []
  let fenced = false
  const lines = String(text || '').split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (/^\s*```/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const match = /^##\s+(.+?)\s*#*\s*$/.exec(line)
    if (match) headings.push({ text: normalizedHeading(match[1]), raw: match[1].trim(), line: index + 1 })
  }
  return headings
}

/**
 * Lint one document's Markdown text.
 * @param {string} text
 * @param {'milestone'|'version'} kind
 */
export function lintVersionDocText(text, kind) {
  const value = String(text == null ? '' : text)
  const limits = DOC_LINT_LIMITS[kind] || DOC_LINT_LIMITS.version
  const issues = []
  const lines = value.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    for (const rule of LINE_RULES) {
      if (rule.re.test(line)) {
        issues.push({
          severity: rule.severity,
          code: rule.code,
          line: index + 1,
          message: rule.message,
        })
      }
    }
  }

  const taskIds = [...value.matchAll(/\bT-\d{4}\b/g)].map((match) => match[0])
  if (taskIds.length) {
    const unique = [...new Set(taskIds)]
    issues.push({
      severity: 'warn',
      code: 'task-id',
      message: `出现 ${taskIds.length} 个内部任务编号（${unique.slice(0, 5).join('、')}${unique.length > 5 ? ' 等' : ''}）；版本/里程碑文档尽量不写任务编号，对应关系留在台账/git`,
    })
  }

  const headings = collectHeadings(value)
  const names = headings.map((heading) => heading.text)
  const allowed = kind === 'milestone' ? MILESTONE_SECTIONS : VERSION_SECTIONS
  const required = kind === 'milestone' ? MILESTONE_REQUIRED : VERSION_REQUIRED
  for (const heading of headings) {
    if (!allowed.includes(heading.text)) {
      issues.push({
        severity: 'error',
        code: 'unknown-heading',
        line: heading.line,
        message: `非固定二级标题“${heading.raw}”；只允许 ${allowed.join(' / ')}`,
      })
    }
  }
  const missing = required.filter((name) => !names.includes(name))
  if (missing.length) {
    issues.push({
      severity: 'error',
      code: 'missing-heading',
      message: `缺少固定二级标题：${missing.join('、')}（${kind === 'milestone' ? '模式 A' : '模式 B'} 必需）`,
    })
  }

  const chars = docCharCount(value)
  if (chars > limits.hard) {
    issues.push({
      severity: 'error',
      code: 'doc-too-long',
      message: `篇幅 ${chars} 字，超过${kind === 'milestone' ? '模式 A' : '模式 B'} 硬上限 ${limits.hard} 字（目标 ${limits.target} 字内）；请删过程细节、按主题合并后整篇重写`,
    })
  } else if (chars > limits.target) {
    issues.push({
      severity: 'warn',
      code: 'doc-over-target',
      message: `篇幅 ${chars} 字，超过目标上限 ${limits.target} 字（硬上限 ${limits.hard}）；建议再精简`,
    })
  }

  return { kind, chars, headings: names, issues }
}

function kindOf(fileName) {
  return /_M-\d{4}\.md$/i.test(fileName) ? 'milestone' : 'version'
}

/**
 * Lint version documents on disk.
 * @param {string} root project root
 * @param {object} config effective project config
 * @param {{versionCode?: string|null, all?: boolean}} [options]
 *   versionCode: lint only that version's docs (recommended; CLI defaults to
 *   the active version). Omit versionCode (or pass all:true) to lint every
 *   non-archive document under notesDir.
 */
export function lintVersionDocs(root, config, options = {}) {
  const { dir } = notesDirs(root, config)
  const versionCode = options.versionCode || null
  const all = options.all === true || !versionCode
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith('.md'))
        .filter((name) => all || name === `${versionCode}.md` || name.startsWith(`${versionCode}_M-`))
        .sort()
    : []
  const docs = []
  const issues = []
  for (const file of files) {
    const filePath = path.join(dir, file)
    let text = ''
    try {
      text = readFileSync(filePath, 'utf8')
    } catch (error) {
      const issue = { severity: 'error', code: 'read-failed', message: `无法读取文档：${error.message}`, file }
      issues.push(issue)
      docs.push({ file, kind: kindOf(file), chars: 0, issues: [issue] })
      continue
    }
    const result = lintVersionDocText(text, kindOf(file))
    const withFile = result.issues.map((issue) => ({ ...issue, file }))
    issues.push(...withFile)
    docs.push({ file, kind: result.kind, chars: result.chars, headings: result.headings, issues: withFile })
  }
  return {
    ok: !issues.some((issue) => issue.severity === 'error'),
    version: versionCode,
    dir,
    docs,
    issues,
    errors: issues.filter((issue) => issue.severity === 'error').length,
    warnings: issues.filter((issue) => issue.severity === 'warn').length,
  }
}

/** Human-readable report for CLI/verbose output. */
export function formatDocLintReport(result) {
  const lines = []
  const scope = result.version ? `版本 ${result.version}` : '全部版本文档'
  lines.push(`文档校验（${scope}）：${result.docs.length} 份文档，${result.errors} 个错误，${result.warnings} 个警告`)
  for (const doc of result.docs) {
    const kindLabel = doc.kind === 'milestone' ? '模式 A' : '模式 B'
    const docErrors = doc.issues.filter((issue) => issue.severity === 'error').length
    const docWarnings = doc.issues.filter((issue) => issue.severity === 'warn').length
    lines.push(`- ${doc.file}（${kindLabel}，${doc.chars} 字）：${docErrors} 错误 / ${docWarnings} 警告`)
    for (const issue of doc.issues) {
      const where = issue.line ? `:${issue.line}` : ''
      lines.push(`  - [${issue.severity === 'error' ? '错误' : '警告'}] ${issue.code}${where} ${issue.message}`)
    }
  }
  lines.push(result.ok ? '结论：通过（无 error；警告可按建议继续精简）' : '结论：未通过；请按 ptask-workflow skill 的 references/doc-writing.md 整篇重写后再发版')
  return lines.join('\n')
}
