/**
 * Project docs/ledger layout upgrade (ptask-migrate upgrade).
 *
 * Brings an existing project's documentation layout up to the current format
 * without touching task/version/milestone content:
 *   - version-index: create missing docs/ptask/{version}/index.md skeletons
 *     with pointers to resources that actually exist (plan.md, version notes,
 *     milestone version docs)
 *   - index-pointers: verify every pointer in existing index.md files resolves
 *   - proposals-naming: living docs in docs/proposals/ must not embed version
 *     numbers in their filenames
 *   - proposals-frontmatter: living docs must carry summary/status frontmatter
 *
 * Idempotent: a second run reports no changes. --dry-run never writes.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const VERSION_DIR_RE = /^v\d+\.\d+\.\d+([-.][A-Za-z0-9.-]+)?$/
const VERSION_IN_NAME_RE = /(^|[-_.])v?\d+\.\d+\.\d+([-.][A-Za-z0-9]+)*($|[-_.])/

function compareVersions(a, b) {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  const pb = b.replace(/^v/, '').split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const left = pa[i]
    const right = pb[i]
    if (left === right) continue
    if (typeof left === 'number' && typeof right === 'number') return left - right
    return String(left ?? '').localeCompare(String(right ?? ''))
  }
  return a.localeCompare(b)
}

function versionDirs(root) {
  const base = path.join(root, 'docs', 'ptask')
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && VERSION_DIR_RE.test(entry.name) && existsSync(path.join(base, entry.name, 'info.md')))
    .map((entry) => entry.name)
    .sort(compareVersions)
}

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) return {}
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim()
  }
  return meta
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

function versionLevelDocs(root, code) {
  const dir = path.join(root, 'docs', 'ptask', code)
  const out = []
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === 'info.md' || name === 'index.md' || name === 'plan.md') continue
    if (!name.endsWith('.md')) continue
    // Milestone/task entity files are not version-level resources (index.md only indexes version resources).
    if (/^(M|T)-\d+/i.test(name)) continue
    const abs = path.join(dir, name)
    if (statSync(abs).isFile()) out.push(name)
  }
  return out.sort()
}

/** Rows for docs/versions/{code}*.md (version notes + milestone version docs). */
function versionNoteRows(root, code) {
  const dir = path.join(root, 'docs', 'versions')
  const rows = []
  if (!existsSync(dir)) return rows
  const note = `${code}.md`
  if (existsSync(path.join(dir, note))) rows.push({ title: `${code} 版本说明`, type: '版本说明', pointer: `docs/versions/${note}`, status: 'draft', note: '发版说明（快照）' })
  for (const name of readdirSync(dir).sort()) {
    if (name === note || !name.startsWith(`${code}_`) || !name.endsWith('.md')) continue
    const mid = name.slice(code.length + 1, -3)
    rows.push({ title: `里程碑版本文档 ${mid}`, type: '版本文档', pointer: `docs/versions/${name}`, status: 'draft', note: `里程碑 ${mid} 验收文档` })
  }
  return rows
}

/** Build a valid index.md skeleton for a version directory (only existing pointer targets). */
export function buildVersionIndex(root, code) {
  const dir = path.join(root, 'docs', 'ptask', code)
  const planRows = []
  if (existsSync(path.join(dir, 'plan.md'))) {
    planRows.push(`| ${code} 开发规划 | 规划 | plan.md | draft | 里程碑/任务/验收口径 | ${today()} |`)
  }
  for (const extra of versionLevelDocs(root, code)) {
    planRows.push(`| ${code} ${extra.replace(/\.md$/, '')} | 文档 | ${extra} | draft | ${extra} | ${today()} |`)
  }
  const noteRows = versionNoteRows(root, code).map((row) => `| ${row.title} | ${row.type} | ${row.pointer} | ${row.status} | ${row.note} | ${today()} |`)
  const lines = [
    `# ${code} 资源索引`,
    '',
    '> 本文件是该版本的资源指针页：只登记"路径 + 状态 + 一句话说明"，不复制内容；',
    '> 被指向的方案/规划升级时整篇重写活文档（路径不变），本页指针保持有效。',
    '',
    '## 方案与设计（docs/proposals/ 活文档指针）',
    '',
    '| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |',
    '|---|---|---|---|---|---|',
    '',
    '## 开发规划（版本自有）',
    '',
    '| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |',
    '|---|---|---|---|---|---|',
    ...planRows,
    '',
    '## 验收与证据',
    '',
    '| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |',
    '|---|---|---|---|---|---|',
    ...noteRows,
    '',
  ]
  return `${lines.join('\n')}\n`
}

function parseIndexPointers(root, code, text) {
  const entries = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('|') || /指针/.test(line) || /^\|[\s-|]*\|$/.test(line)) continue
    const cells = line.split('|').map((cell) => cell.trim()).filter((cell, index, array) => !(index === 0 || index === array.length - 1) || cell !== '')
    if (cells.length < 3) continue
    const pointer = (cells[2] || '').split(/\s+/)[0]
    if (!pointer || !/\.(md|json|png|log)$/i.test(pointer) && !pointer.endsWith('/')) continue
    const resolved = pointer.startsWith('docs/')
      ? path.join(root, ...pointer.split('/'))
      : path.join(root, 'docs', 'ptask', code, ...pointer.replace(/\/$/, '').split('/'))
    entries.push({ pointer, resolved, status: cells[3] || '' })
  }
  return entries
}

function atomicWrite(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.upgrade-${process.pid}-${Date.now()}`)
  writeFileSync(tmp, text, 'utf8')
  try {
    renameSync(tmp, file)
  } catch (error) {
    try { writeFileSync(file, text, 'utf8') } catch { /* fall through */ }
    try { renameSync(tmp, file) } catch { /* best effort */ }
    if (error && !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
  }
}

function proposalWarnings(root) {
  const dir = path.join(root, 'docs', 'proposals')
  const naming = []
  const frontmatter = []
  if (!existsSync(dir)) return { naming, frontmatter }
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.md')) continue
    const base = name.replace(/\.md$/, '')
    if (VERSION_IN_NAME_RE.test(base)) {
      naming.push(`docs/proposals/${name}：活文档文件名含版本号；移动到 docs/proposals/<topic>.md，版本信息写入 frontmatter version-target`)
    }
    const meta = parseFrontmatter(readFileSync(path.join(dir, name), 'utf8'))
    if (!meta.status) frontmatter.push(`docs/proposals/${name}：缺少 frontmatter status`)
    if (!meta.summary) frontmatter.push(`docs/proposals/${name}：缺少 frontmatter summary（先看摘要再决定是否读全文）`)
  }
  return { naming, frontmatter }
}

/**
 * Run the layout upgrade for `root`.
 * @param {string} root - project root
 * @param {{dryRun?: boolean}} [options]
 */
export function upgradeProject(root, { dryRun = false } = {}) {
  const absRoot = path.resolve(root)
  const base = path.join(absRoot, 'docs', 'ptask')
  if (!existsSync(base)) {
    const error = new Error(`未找到项目任务库：${path.join('docs', 'ptask')} 不存在；先运行 ptask-migrate init（或 ptask-migrate files 迁移旧库）`)
    error.code = 'NO_PROJECT'
    throw error
  }
  const versions = versionDirs(absRoot)
  const created = []
  const existing = []
  const pointerMissing = []
  const pointerChecked = []
  for (const code of versions) {
    const indexFile = path.join(base, code, 'index.md')
    if (!existsSync(indexFile)) {
      created.push(`docs/ptask/${code}/index.md`)
      if (!dryRun) atomicWrite(indexFile, buildVersionIndex(absRoot, code))
    } else {
      existing.push(`docs/ptask/${code}/index.md`)
      const entries = parseIndexPointers(absRoot, code, readFileSync(indexFile, 'utf8'))
      for (const entry of entries) {
        pointerChecked.push({ version: code, pointer: entry.pointer })
        if (!existsSync(entry.resolved)) pointerMissing.push(`docs/ptask/${code}/index.md → ${entry.pointer} 不存在`)
        else if (entry.status === 'superseded') pointerMissing.push(`docs/ptask/${code}/index.md → ${entry.pointer} 状态为 superseded（应改指新文档）`)
      }
    }
  }
  const proposals = proposalWarnings(absRoot)
  const warnings = [...pointerMissing, ...proposals.naming, ...proposals.frontmatter]
  const dirsWithoutInfo = existsSync(base)
    ? readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory() && VERSION_DIR_RE.test(entry.name) && !existsSync(path.join(base, entry.name, 'info.md'))).map((entry) => entry.name)
    : []
  const indexStatus = created.length ? (dryRun ? 'would-change' : 'changed') : 'ok'
  const steps = [
    {
      id: 'version-index',
      title: '补齐各版本 index.md 资源索引',
      status: indexStatus,
      detail: { created, existing, versions, dirsWithoutInfo },
    },
    {
      id: 'index-pointers',
      title: '校验 index.md 指针有效性',
      status: pointerMissing.length ? 'warning' : 'ok',
      detail: { checked: pointerChecked.length, missing: pointerMissing },
    },
    {
      id: 'proposals-naming',
      title: '检查活文档命名（docs/proposals 文件名禁带版本号）',
      status: proposals.naming.length ? 'warning' : 'ok',
      detail: { warnings: proposals.naming },
    },
    {
      id: 'proposals-frontmatter',
      title: '检查活文档 frontmatter（summary/status）',
      status: proposals.frontmatter.length ? 'warning' : 'ok',
      detail: { warnings: proposals.frontmatter },
    },
  ]
  return {
    ok: true,
    action: 'upgrade',
    root: absRoot,
    dryRun: Boolean(dryRun),
    layout: 'docs-v0.6.0',
    versions,
    changed: created,
    warnings,
    steps,
  }
}

export function formatUpgrade(result) {
  const lines = [
    `ptask-migrate upgrade${result.dryRun ? '（--dry-run，仅预览不写盘）' : ''}：项目 ${result.root}`,
    `布局：${result.layout}；版本 ${result.versions.length} 个（${result.versions.join('、') || '无'}）`,
  ]
  for (const step of result.steps) {
    const marker = step.status === 'changed' ? '✓' : step.status === 'would-change' ? '→' : step.status === 'warning' ? '!' : '·'
    lines.push(`${marker} ${step.title} [${step.status}]`)
    const detail = step.detail || {}
    if (step.id === 'version-index') {
      if (detail.created?.length) lines.push(`    ${result.dryRun ? '将创建' : '已创建'}：${detail.created.join('、')}`)
      if (detail.existing?.length) lines.push(`    已存在：${detail.existing.join('、')}`)
      if (detail.dirsWithoutInfo?.length) lines.push(`    跳过（缺 info.md）：${detail.dirsWithoutInfo.join('、')}`)
      if (!detail.created?.length && !detail.existing?.length) lines.push('    没有可处理的版本目录')
    }
    if (step.id === 'index-pointers') {
      lines.push(`    检查指针 ${detail.checked || 0} 个${detail.missing?.length ? `，失效 ${detail.missing.length} 个` : ''}`)
      for (const item of detail.missing || []) lines.push(`    - ${item}`)
    }
    for (const item of detail.warnings || []) lines.push(`    - ${item}`)
  }
  if (!result.changed.length) lines.push('结果：无需变更（幂等）。')
  else lines.push(`结果：${result.dryRun ? '将创建' : '已创建'} ${result.changed.length} 个文件。`)
  if (result.warnings.length) lines.push(`提醒 ${result.warnings.length} 条（见上，不阻塞；按 docs-management 规则处理）。`)
  return lines.join('\n')
}
