import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DOC_LINT_LIMITS,
  docCharCount,
  formatDocLintReport,
  lintVersionDocText,
  lintVersionDocs,
} from '../lib/doc-lint.js'

const GOOD_MILESTONE = `# v0.9.0-M1 示例里程碑

> 一句话结果：完成导出与校验，对照预期目标无偏差。

## 关键变更
- 支持导出周报
- 校验失败时给出明确提示

## 验证
- 在设置页打开周报并执行一次导出

## 注意
- 暂不支持自定义模板
`

const GOOD_VERSION = `# v0.9.0 版本说明

> 一句话结论：本版完成周报导出，并补充了导出前校验。

## 本版重点
- 可导出周报
- 导出前校验更清楚

## 主要变更
- **周报导出**：设置页可直接导出当前周报
- **导出校验**：缺少数据时给出可操作提示

## 使用与验证
- 在设置页点击“导出周报”，确认文件生成
`

const codes = (result) => result.issues.map((issue) => issue.code)

test('good milestone/version documents pass lint', () => {
  const milestone = lintVersionDocText(GOOD_MILESTONE, 'milestone')
  assert.deepEqual(codes(milestone), [])
  assert.equal(milestone.chars <= DOC_LINT_LIMITS.milestone.target, true)
  const version = lintVersionDocText(GOOD_VERSION, 'version')
  assert.deepEqual(codes(version), [])
})

test('forbidden process wording, counts, hashes and runtime details are reported', () => {
  const text = `# v0.9.0 版本说明

写于 2026-12-30。

## 本版重点
- 按老板 2026-12-30 新要求（T-0506）补充；随后再补充 T-0507。
- 提交 fdd6966，test/client.test.mjs 54/54 通过，PID 19388，端口 127.0.0.1:41742。

## 主要变更
- 变更

## 使用与验证
- 验证
`
  const result = lintVersionDocText(text, 'version')
  for (const code of ['boss-request', 'process-timeline', 'written-date', 'pid-port', 'test-count', 'source-path', 'commit-hash', 'task-id', 'date']) {
    assert.ok(codes(result).includes(code), `expected ${code} in ${codes(result).join(',')}`)
  }
})

test('fixed headings are required and unknown level-2 headings are rejected', () => {
  const missing = lintVersionDocText('# v0.9.0\n\n## 本版重点\n- x\n', 'version')
  assert.ok(codes(missing).includes('missing-heading'))
  const unknown = lintVersionDocText('# v0.9.0-M1\n\n## 验收对照\n- x\n\n## 关键变更\n- x\n\n## 验证\n- x\n\n## 注意\n- x\n', 'milestone')
  assert.ok(codes(unknown).includes('unknown-heading'))
  // A heading inside a fenced code block does not satisfy the structure.
  const fenced = lintVersionDocText('# v0.9.0-M1\n\n\`\`\`md\n## 关键变更\n## 验证\n## 注意\n\`\`\`\n\n正文\n', 'milestone')
  assert.ok(codes(fenced).includes('missing-heading'))
  // 注意 is optional: a milestone document with only 关键变更/验证 passes.
  const noCaveats = lintVersionDocText('# v0.9.0-M1 无注意事项\n\n## 关键变更\n- x\n\n## 验证\n- x\n', 'milestone')
  assert.deepEqual(codes(noCaveats), [], '省略可选的 注意 小节不应报 missing-heading')
  const onlyCaveatMissing = lintVersionDocText('# v0.9.0-M1\n\n## 关键变更\n- x\n', 'milestone')
  assert.ok(codes(onlyCaveatMissing).includes('missing-heading'), '仍要求 关键变更 与 验证')
})

test('length: over target is a warning, over hard cap is an error', () => {
  const filler = '内容'.repeat(320)
  const warnText = `# v0.9.0 版本说明

> 一句话结论：${filler}

## 本版重点
- 重点

## 主要变更
- 变更

## 使用与验证
- 验证
`
  const warn = lintVersionDocText(warnText, 'version')
  assert.ok(warn.chars > DOC_LINT_LIMITS.version.target && warn.chars <= DOC_LINT_LIMITS.version.hard, String(warn.chars))
  assert.ok(codes(warn).includes('doc-over-target'))
  assert.equal(codes(warn).includes('doc-too-long'), false)
  const error = lintVersionDocText(`# v0.9.0 版本说明

${filler}${filler}${filler}${filler}

## 本版重点
- 重点

## 主要变更
- 变更

## 使用与验证
- 验证
`, 'version')
  assert.ok(error.chars > DOC_LINT_LIMITS.version.hard, String(error.chars))
  assert.ok(codes(error).includes('doc-too-long'))
  assert.equal(docCharCount('a b\n c'), 3)
})

test('lintVersionDocs scopes to one version, ignores archive, and --all covers every active doc', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ptask-doc-lint-'))
  try {
    const dir = path.join(base, 'docs', 'versions')
    const archive = path.join(dir, 'archive', 'v0.9.0')
    mkdirSync(archive, { recursive: true })
    writeFileSync(path.join(dir, 'v0.9.0.md'), GOOD_VERSION, 'utf8')
    writeFileSync(path.join(dir, 'v0.9.0_M-0001.md'), GOOD_MILESTONE, 'utf8')
    writeFileSync(path.join(dir, 'v0.8.0.md'), '# v0.8.0 版本说明\n\n## 本版重点\n- 旧\n', 'utf8')
    writeFileSync(path.join(archive, 'v0.9.0_M-0001.md'), '# old\n\n写于 2026-01-01\n', 'utf8')

    const scoped = lintVersionDocs(base, {}, { versionCode: 'v0.9.0' })
    assert.equal(scoped.docs.length, 2)
    assert.deepEqual(scoped.docs.map((doc) => doc.kind).sort(), ['milestone', 'version'])
    assert.equal(scoped.ok, true)
    assert.equal(scoped.errors, 0)

    const all = lintVersionDocs(base, {}, { all: true })
    assert.equal(all.docs.length, 3)
    assert.equal(all.ok, false)
    const report = formatDocLintReport(scoped)
    assert.match(report, /版本 v0\.9\.0/)
    assert.match(report, /通过/)
    assert.match(formatDocLintReport(all), /未通过/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
