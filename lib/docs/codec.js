/**
 * Markdown document codec for the file-backed ptask store.
 *
 * One file = YAML frontmatter (all structured fields) + a Markdown body that
 * holds exactly one long-text field:
 *
 *   version   info.md   body <-> description
 *   milestone info.md   body <-> description
 *   task      T-xxxx.md body <-> notes
 *
 * The YAML subset is deliberately small and dependency-free: block mappings,
 * block sequences of scalars or flow values, flow mappings/sequences, quoted
 * and plain scalars, and literal block scalars (|-). Serialization is
 * deterministic (fixed key order, 2-space indent, LF) so re-saving an
 * unchanged entity produces byte-identical output.
 */
import {
  DEFAULT_MILESTONE,
  MILESTONE_ACCEPT_MODES,
  MILESTONE_STATUSES,
  PRIORITIES,
  STATUSES,
  VERSION_STATUSES,
  normalizeTask,
} from '../model.js'
import { normalizeMilestoneEntry, normalizeVersionEntry } from '../org.js'

export const DOC_SCHEMA = 'ptask/v1'

export class DocError extends Error {
  constructor(code, message, line) {
    super(line ? `${message}（第 ${line} 行）` : message)
    this.name = 'DocError'
    this.code = code
    this.line = line || null
  }
}

/* ------------------------------------------------------------------ YAML */

const NUMERIC_RE = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/
const RESERVED_PLAIN = /^(null|~|true|false)$/i
const KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function fail(line, message) {
  throw new DocError('PARSE_ERROR', message, line)
}

function indentOf(line) {
  let n = 0
  while (n < line.length && line[n] === ' ') n++
  if (line[n] === '\t') fail(null, 'YAML 缩进不能使用制表符')
  return n
}

function isIgnorable(line) {
  const trimmed = line.trim()
  return trimmed === '' || trimmed.startsWith('#')
}

function stripInlineComment(text) {
  let quote = null
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote === '"') {
      if (ch === '\\') { i++; continue }
      if (ch === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") { i++; continue }
      if (ch === "'") quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '[' || ch === '{') { depth++; continue }
    if (ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); continue }
    if (ch === '#' && depth === 0 && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i)
  }
  return text
}

function scalarFromPlain(raw) {
  const s = raw.trim()
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null
  if (s === 'true' || s === 'True' || s === 'TRUE') return true
  if (s === 'false' || s === 'False' || s === 'FALSE') return false
  if (NUMERIC_RE.test(s)) {
    const n = Number(s)
    if (Number.isFinite(n)) return n
  }
  return s
}

function parseDoubleQuoted(text, start, line) {
  let i = start + 1
  let out = ''
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') {
      // JSON-compatible escapes cover what our serializer emits.
      try {
        return { value: JSON.parse(text.slice(start, i + 1)), end: i + 1 }
      } catch (error) {
        fail(line, `双引号字符串转义非法：${error.message}`)
      }
    }
    if (ch === '\\') {
      const next = text[i + 1]
      if (next === undefined) fail(line, '双引号字符串未闭合')
      // Copy the escape sequence through to the closing quote; JSON.parse validates it.
      if (next === 'u') {
        const hex = text.slice(i + 2, i + 6)
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail(line, '双引号字符串的 \\u 转义非法')
        i += 6
        continue
      }
      i += 2
      continue
    }
    i++
  }
  fail(line, '双引号字符串未闭合')
}

function parseSingleQuoted(text, start, line) {
  let i = start + 1
  let out = ''
  while (i < text.length) {
    if (text[i] === "'") {
      if (text[i + 1] === "'") { out += "'"; i += 2; continue }
      return { value: out, end: i + 1 }
    }
    out += text[i]
    i++
  }
  fail(line, '单引号字符串未闭合')
}

function skipFlowWs(p) {
  while (p.i < p.s.length && /\s/.test(p.s[p.i])) p.i++
}

function parseFlowValue(p) {
  skipFlowWs(p)
  if (p.i >= p.s.length) fail(p.line, '流式 YAML 意外结束')
  const ch = p.s[p.i]
  if (ch === '[') return parseFlowSeq(p)
  if (ch === '{') return parseFlowMap(p)
  if (ch === '"') {
    const r = parseDoubleQuoted(p.s, p.i, p.line)
    p.i = r.end
    return r.value
  }
  if (ch === "'") {
    const r = parseSingleQuoted(p.s, p.i, p.line)
    p.i = r.end
    return r.value
  }
  return parseFlowPlain(p, false)
}

function parseFlowPlain(p, isKey) {
  const start = p.i
  while (p.i < p.s.length) {
    const ch = p.s[p.i]
    if (ch === ',' || ch === ']' || ch === '}') break
    if (isKey && ch === ':') break
    if (!isKey && ch === ':' && (p.i + 1 >= p.s.length || /\s/.test(p.s[p.i + 1]))) break
    p.i++
  }
  const raw = p.s.slice(start, p.i).trim()
  return isKey ? raw : scalarFromPlain(raw)
}

function parseFlowSeq(p) {
  p.i++ // [
  const out = []
  skipFlowWs(p)
  if (p.s[p.i] === ']') { p.i++; return out }
  while (p.i < p.s.length) {
    out.push(parseFlowValue(p))
    skipFlowWs(p)
    const ch = p.s[p.i]
    if (ch === ',') { p.i++; skipFlowWs(p); continue }
    if (ch === ']') { p.i++; return out }
    fail(p.line, '流式数组缺少逗号或右方括号')
  }
  fail(p.line, '流式数组未闭合')
}

function parseFlowMap(p) {
  p.i++ // {
  const out = {}
  skipFlowWs(p)
  if (p.s[p.i] === '}') { p.i++; return out }
  while (p.i < p.s.length) {
    skipFlowWs(p)
    let key
    if (p.s[p.i] === '"') {
      const r = parseDoubleQuoted(p.s, p.i, p.line)
      key = r.value
      p.i = r.end
    } else if (p.s[p.i] === "'") {
      const r = parseSingleQuoted(p.s, p.i, p.line)
      key = r.value
      p.i = r.end
    } else {
      key = parseFlowPlain(p, true)
      if (key === '') fail(p.line, '流式映射缺少键')
    }
    skipFlowWs(p)
    if (p.s[p.i] !== ':') fail(p.line, '流式映射的键后缺少冒号')
    p.i++
    out[String(key)] = parseFlowValue(p)
    skipFlowWs(p)
    const ch = p.s[p.i]
    if (ch === ',') { p.i++; skipFlowWs(p); continue }
    if (ch === '}') { p.i++; return out }
    fail(p.line, '流式映射缺少逗号或右花括号')
  }
  fail(p.line, '流式映射未闭合')
}

function parseInlineValue(raw, line) {
  const text = stripInlineComment(raw).trim()
  if (text === '') return null
  if (text.startsWith('[') || text.startsWith('{')) {
    const p = { s: text, i: 0, line }
    const value = parseFlowValue(p)
    skipFlowWs(p)
    if (p.i < p.s.length) fail(line, `值后存在多余内容：${text.slice(p.i)}`)
    return value
  }
  if (text.startsWith('"')) {
    const r = parseDoubleQuoted(text, 0, line)
    if (r.end !== text.length) fail(line, '双引号字符串后存在多余内容')
    return r.value
  }
  if (text.startsWith("'")) {
    const r = parseSingleQuoted(text, 0, line)
    if (r.end !== text.length) fail(line, '单引号字符串后存在多余内容')
    return r.value
  }
  return scalarFromPlain(text)
}

function peekSignificant(lines, index) {
  let i = index
  while (i < lines.length && isIgnorable(lines[i])) i++
  if (i >= lines.length) return null
  return { index: i, indent: indentOf(lines[i]), content: lines[i].trim() }
}

function isSeqContent(content) {
  return content === '-' || content.startsWith('- ')
}

function parseLiteralBlock(lines, state, parentIndent, header) {
  const style = header[0] === '>' ? 'folded' : 'literal'
  const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip'
  const collected = []
  let blockIndent = null
  while (state.i < lines.length) {
    const raw = lines[state.i]
    if (raw.trim() === '') {
      collected.push('')
      state.i++
      continue
    }
    const ind = indentOf(raw)
    if (ind <= parentIndent) break
    if (blockIndent === null) blockIndent = ind
    if (ind < blockIndent) fail(state.i + 1, '块标量缩进不一致')
    collected.push(raw.slice(blockIndent))
    state.i++
  }
  let trailingEmpty = 0
  while (collected.length && collected[collected.length - 1] === '') {
    collected.pop()
    trailingEmpty++
  }
  let text
  if (style === 'folded') {
    text = ''
    for (const line of collected) {
      if (line === '') text += '\n'
      else if (text === '' || text.endsWith('\n')) text += line
      else text += ' ' + line
    }
  } else {
    text = collected.join('\n')
  }
  if (chomp === 'strip') return text
  if (chomp === 'clip') return text.length ? `${text}\n` : ''
  return `${text}${text.length ? '\n' : ''}${'\n'.repeat(trailingEmpty)}`
}

/** Read `key:` from a block-map line. Returns {key, rest} or null when the line is not a mapping entry. */
function splitMapLine(content, line) {
  if (content.startsWith('"')) {
    const r = parseDoubleQuoted(content, 0, line)
    let i = r.end
    while (i < content.length && /\s/.test(content[i])) i++
    if (content[i] !== ':') return null
    return { key: String(r.value), rest: content.slice(i + 1).trim() }
  }
  if (content.startsWith("'")) {
    const r = parseSingleQuoted(content, 0, line)
    let i = r.end
    while (i < content.length && /\s/.test(content[i])) i++
    if (content[i] !== ':') return null
    return { key: String(r.value), rest: content.slice(i + 1).trim() }
  }
  const match = /^([A-Za-z0-9_][A-Za-z0-9_.-]*):(?:[ \t]+(.*)|[ \t]*)$/.exec(content)
  if (!match) return null
  if (KEY_RE.test(match[1]) === false) return null
  return { key: match[1], rest: (match[2] || '').trim() }
}

function parseBlockMap(lines, state, indent) {
  const out = {}
  for (;;) {
    const next = peekSignificant(lines, state.i)
    if (!next) break
    if (next.indent < indent) break
    if (next.indent > indent) fail(next.index + 1, `缩进不一致：期望 ${indent} 个空格，实际 ${next.indent} 个`)
    if (isSeqContent(next.content)) break
    const lineNo = next.index + 1
    const content = stripInlineComment(next.content).trimEnd()
    const entry = splitMapLine(content, lineNo)
    if (!entry) fail(lineNo, `无法解析为 "键: 值"：${next.content}`)
    if (Object.prototype.hasOwnProperty.call(out, entry.key)) fail(lineNo, `重复的键：${entry.key}`)
    state.i = next.index + 1
    const rest = entry.rest
    if (rest === '') {
      const child = peekSignificant(lines, state.i)
      if (!child || child.indent < indent) out[entry.key] = null
      else if (child.indent === indent && isSeqContent(child.content)) out[entry.key] = parseBlockSeq(lines, state, indent)
      else if (child.indent > indent) out[entry.key] = parseNode(lines, state, child.indent)
      else out[entry.key] = null
    } else if (/^[|>][+-]?\d*$/.test(rest)) {
      out[entry.key] = parseLiteralBlock(lines, state, indent, rest)
    } else {
      out[entry.key] = parseInlineValue(rest, lineNo)
    }
  }
  return out
}

function parseBlockSeq(lines, state, indent) {
  const out = []
  for (;;) {
    const next = peekSignificant(lines, state.i)
    if (!next) break
    if (next.indent < indent) break
    if (next.indent > indent) fail(next.index + 1, '序列项缩进不一致')
    const lineNo = next.index + 1
    const content = stripInlineComment(next.content).trimEnd()
    if (!isSeqContent(content)) break
    const rest = content === '-' ? '' : content.slice(2).trim()
    state.i = next.index + 1
    if (rest === '') {
      const child = peekSignificant(lines, state.i)
      if (child && child.indent > indent) out.push(parseNode(lines, state, child.indent))
      else out.push(null)
    } else if (/^[|>][+-]?\d*$/.test(rest)) {
      out.push(parseLiteralBlock(lines, state, indent, rest))
    } else {
      out.push(parseInlineValue(rest, lineNo))
    }
  }
  return out
}

function parseNode(lines, state, indent) {
  const next = peekSignificant(lines, state.i)
  if (!next) return null
  if (isSeqContent(next.content)) return parseBlockSeq(lines, state, indent)
  return parseBlockMap(lines, state, indent)
}

/** Parse the restricted YAML subset into JS values. Throws DocError on malformed input. */
export function parseYamlSubset(text) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n')
  const state = { i: 0 }
  const first = peekSignificant(lines, 0)
  if (!first) return {}
  state.i = first.index
  if (first.content.startsWith('[') || first.content.startsWith('{')) {
    return parseInlineValue(first.content, first.index + 1)
  }
  const value = parseNode(lines, state, first.indent)
  const leftover = peekSignificant(lines, state.i)
  if (leftover) fail(leftover.index + 1, `存在无法归属的剩余内容：${leftover.content}`)
  if (!isPlainObject(value)) fail(first.index + 1, 'frontmatter 顶层必须是映射（键值对）')
  return value
}

function needsQuote(value, inFlow) {
  const s = value
  if (s === '') return true
  if (/^[\s\-?:,\[\]{}#&*!|>'"%@`]/.test(s)) return true
  if (/\s$/.test(s)) return true
  if (/[\n\r\t]/.test(s)) return true
  if (RESERVED_PLAIN.test(s)) return true
  if (NUMERIC_RE.test(s)) return true
  if (s.includes(': ') || s.endsWith(':')) return true
  if (/\s#/.test(s)) return true
  if (inFlow && /[,\[\]{}:]/.test(s)) return true
  return false
}

function emitScalar(value, inFlow) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'bigint') return String(value)
  if (typeof value === 'string') {
    if (value.includes('\n') || needsQuote(value, inFlow)) return JSON.stringify(value)
    return value
  }
  return JSON.stringify(String(value))
}

function emitFlow(value) {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map((item) => emitFlow(item)).join(', ')}]`
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (!entries.length) return '{}'
    return `{ ${entries.map(([k, v]) => `${KEY_RE.test(k) ? k : JSON.stringify(k)}: ${emitFlow(v)}`).join(', ')} }`
  }
  return emitScalar(value, true)
}

function emitMapLines(obj, indent) {
  const pad = ' '.repeat(indent)
  const out = []
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue
    const keyText = KEY_RE.test(key) ? key : JSON.stringify(key)
    if (typeof value === 'string' && value.includes('\n') && !value.endsWith('\n')) {
      out.push(`${pad}${keyText}: |-`)
      for (const line of value.split('\n')) out.push(line === '' ? '' : `${pad}  ${line}`)
    } else if (Array.isArray(value)) {
      if (!value.length) {
        out.push(`${pad}${keyText}: []`)
      } else {
        out.push(`${pad}${keyText}:`)
        for (const item of value) out.push(`${pad}  - ${emitFlow(item)}`)
      }
    } else if (isPlainObject(value)) {
      if (!Object.keys(value).length) {
        out.push(`${pad}${keyText}: {}`)
      } else {
        out.push(`${pad}${keyText}:`)
        out.push(...emitMapLines(value, indent + 2))
      }
    } else {
      out.push(`${pad}${keyText}: ${emitScalar(value, false)}`)
    }
  }
  return out
}

/** Deterministic block-style YAML serialization of the restricted subset. */
export function stringifyYamlSubset(value) {
  if (!isPlainObject(value)) throw new DocError('INVALID', 'YAML 顶层必须是对象')
  return `${emitMapLines(value, 0).join('\n')}\n`
}

/* --------------------------------------------------------- frontmatter */

/** Split a Markdown document into frontmatter (parsed) and body (verbatim, LF normalized). */
export function splitFrontmatter(text) {
  const normalized = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!normalized.startsWith('---')) {
    throw new DocError('PARSE_ERROR', '缺少 YAML frontmatter：文件必须以 --- 开头')
  }
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized)
  if (!match) throw new DocError('PARSE_ERROR', 'frontmatter 未闭合：缺少结束的 --- 行')
  let frontmatter
  try {
    frontmatter = parseYamlSubset(match[1])
  } catch (error) {
    if (error instanceof DocError) {
      throw new DocError('PARSE_ERROR', `frontmatter 解析失败：${error.message}`, error.line)
    }
    throw error
  }
  return { frontmatter, body: normalized.slice(match[0].length) }
}

function serializeDoc(frontmatter, body) {
  return `---\n${stringifyYamlSubset(frontmatter)}---\n${body == null ? '' : String(body)}`
}

function assertIdentity(frontmatter, expectedKind, location) {
  const fm = frontmatter
  if (fm.schema !== DOC_SCHEMA) {
    throw new DocError('INVALID', `不支持的文档 schema：${fm.schema === undefined ? '缺失' : String(fm.schema)}（期望 ${DOC_SCHEMA}）`)
  }
  if (fm.kind !== expectedKind) {
    throw new DocError('INVALID', `文档 kind=${String(fm.kind)} 与路径类型 ${expectedKind} 不一致`)
  }
  if (typeof fm.id !== 'string' || fm.id === '') throw new DocError('INVALID', '文档缺少 id')
  if (location && location.kind !== expectedKind) throw new DocError('INVALID', `路径类型 ${location.kind} 与文档类型 ${expectedKind} 不一致`)
  if (location && fm.id !== location.id) {
    throw new DocError('INVALID', `文档 id「${fm.id}」与路径身份「${location.id}」不一致（文件名/目录名必须等于 id）`)
  }
  return fm
}

function assertBodyFieldAbsent(fm, field) {
  if (Object.prototype.hasOwnProperty.call(fm, field)) {
    throw new DocError('INVALID', `${field} 必须写在 Markdown 正文中，不能出现在 frontmatter`)
  }
}

function collectExtras(fm, known) {
  const extras = {}
  for (const [key, value] of Object.entries(fm)) {
    if (!known.has(key)) extras[key] = value
  }
  return extras
}

/* ------------------------------------------------------------- fields */

const VERSION_KEYS = ['name', 'status', 'order', 'activatedAt', 'releasedAt', 'createdAt', 'updatedAt', 'revision']
const VERSION_META = new Set(['schema', 'kind', 'id', 'description', 'code', ...VERSION_KEYS])

const MILESTONE_KEYS = [
  'name', 'status', 'order', 'versionSeq', 'acceptMode', 'dependsOnMilestone', 'acceptanceCriteria', 'deliverable',
  'reason', 'doneEvidence', 'signOff', 'acceptedAt', 'acceptedBy', 'createdAt', 'updatedAt', 'revision',
]
const MILESTONE_META = new Set(['schema', 'kind', 'id', 'description', 'code', 'versionCode', ...MILESTONE_KEYS])

const TASK_KEYS = [
  'title', 'status', 'priority', 'urgency', 'size', 'holder', 'tags', 'archived', 'archiveExempt', 'parentId', 'role',
  'blockMeta', 'dependsOn', 'preconditions', 'resources', 'causedBy', 'causes', 'context',
  'doneVersion', 'doneVersionSource', 'doneEvidence',
  'createdBy', 'claimedBy', 'doneBy', 'releasedBy', 'holderSession', 'createdSession',
  'createdAt', 'updatedAt', 'claimedAt', 'statusChangedAt', 'doneAt', 'archivedAt', 'archivedBy', 'legacyId', 'revision',
]
// milestoneCode is derived from the path and never written; notes body <-> notes.
const TASK_META = new Set(['schema', 'kind', 'id', 'notes', 'milestoneCode', 'stageCode', ...TASK_KEYS])

const TASK_ID_RE = /^T-\d{4,}$/
const MILESTONE_ID_RE = /^M-\d{4,}$/

// Git management data is retired (0.5.0); keep this list in sync with
// normalizeTask in lib/model.js. Serialization never writes these keys, even
// when a raw/legacy task object still carries them.
export const RETIRED_TASK_FIELDS = Object.freeze([
  'branch',
  'branchSource',
  'doneBranch',
  'deliveredCommit',
  'deliveryCapturedAt',
  'worktreePath',
  'worktreeBase',
  'mergedInto',
  'mergedAt',
  'mergeCommit',
  'awaitingMerge',
])
const RETIRED_TASK_FIELD_SET = new Set(RETIRED_TASK_FIELDS)

// decodeTaskDoc restores these nullable task fields when a slim document omits
// them, so encode -> decode keeps the same normalized task shape.
const TASK_DECODE_DEFAULTS = {
  holder: null,
  parentId: null,
  doneVersion: null,
  doneEvidence: null,
  claimedAt: null,
  statusChangedAt: null,
  doneAt: null,
  legacyId: null,
}

/**
 * Recursively drop null / empty-array / empty-object values from a known task
 * field. The normalizers in lib/model.js restore all of these defaults on
 * read, so the Markdown stays slim without losing business data.
 */
function compactTaskValue(value) {
  if (value === null || value === undefined) return undefined
  if (Array.isArray(value)) {
    const items = []
    for (const item of value) {
      const compacted = compactTaskValue(item)
      if (compacted !== undefined) items.push(compacted)
    }
    return items.length ? items : undefined
  }
  if (isPlainObject(value)) {
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
      const compacted = compactTaskValue(entry)
      if (compacted !== undefined) out[key] = compacted
    }
    return Object.keys(out).length ? out : undefined
  }
  return value
}

function validateVersionEntity(version) {
  if (!version || typeof version !== 'object') throw new DocError('INVALID', '版本文档内容不是对象')
  if (typeof version.code !== 'string' || !version.code) throw new DocError('INVALID', '版本缺少 id')
  if (typeof version.name !== 'string' || !version.name.trim()) throw new DocError('INVALID', `版本 ${version.code} 缺少 name`)
  if (!VERSION_STATUSES.includes(version.status)) throw new DocError('INVALID', `版本 ${version.code} 的 status 非法：${String(version.status)}`)
}

function validateMilestoneEntity(milestone) {
  if (!milestone || typeof milestone !== 'object') throw new DocError('INVALID', '里程碑文档内容不是对象')
  if (milestone.code !== DEFAULT_MILESTONE && !MILESTONE_ID_RE.test(String(milestone.code || ''))) {
    throw new DocError('INVALID', `里程碑 id 非法：${String(milestone.code)}`)
  }
  if (typeof milestone.name !== 'string' || !milestone.name.trim()) throw new DocError('INVALID', `里程碑 ${milestone.code} 缺少 name`)
  if (!MILESTONE_STATUSES.includes(milestone.status)) throw new DocError('INVALID', `里程碑 ${milestone.code} 的 status 非法：${String(milestone.status)}`)
  if (!MILESTONE_ACCEPT_MODES.includes(milestone.acceptMode)) throw new DocError('INVALID', `里程碑 ${milestone.code} 的 acceptMode 非法：${String(milestone.acceptMode)}`)
}

function validateTaskEntity(task) {
  if (!task || typeof task !== 'object') throw new DocError('INVALID', '任务文档内容不是对象')
  if (!TASK_ID_RE.test(String(task.id || ''))) throw new DocError('INVALID', `任务 id 非法：${String(task.id)}`)
  if (typeof task.title !== 'string' || !task.title.trim()) throw new DocError('INVALID', `任务 ${task.id} 缺少 title`)
  if (!STATUSES.includes(task.status)) throw new DocError('INVALID', `任务 ${task.id} 的 status 非法：${String(task.status)}`)
  if (!PRIORITIES.includes(task.priority)) throw new DocError('INVALID', `任务 ${task.id} 的 priority 非法：${String(task.priority)}`)
}

/* ----------------------------------------------------------- versions */

export function encodeVersionDoc(version) {
  validateVersionEntity(version)
  const fm = { schema: DOC_SCHEMA, kind: 'version', id: version.code }
  for (const key of VERSION_KEYS) if (version[key] !== undefined) fm[key] = version[key]
  Object.assign(fm, collectExtras(version, VERSION_META))
  return serializeDoc(fm, version.description == null ? '' : String(version.description))
}

export function decodeVersionDoc(text, location) {
  const { frontmatter: fm, body } = splitFrontmatter(text)
  assertIdentity(fm, 'version', location)
  assertBodyFieldAbsent(fm, 'description')
  const extras = collectExtras(fm, VERSION_META)
  const input = { ...fm, code: fm.id, description: body }
  delete input.schema
  delete input.kind
  delete input.id
  const version = normalizeVersionEntry(input)
  if (!version) throw new DocError('INVALID', `版本 ${fm.id} 无法规范化`)
  Object.assign(version, extras)
  validateVersionEntity(version)
  return version
}

/* --------------------------------------------------------- milestones */

export function encodeMilestoneDoc(milestone) {
  validateMilestoneEntity(milestone)
  const fm = { schema: DOC_SCHEMA, kind: 'milestone', id: milestone.code }
  for (const key of MILESTONE_KEYS) if (milestone[key] !== undefined) fm[key] = milestone[key]
  Object.assign(fm, collectExtras(milestone, MILESTONE_META))
  return serializeDoc(fm, milestone.description == null ? '' : String(milestone.description))
}

export function decodeMilestoneDoc(text, location) {
  const { frontmatter: fm, body } = splitFrontmatter(text)
  assertIdentity(fm, 'milestone', location)
  assertBodyFieldAbsent(fm, 'description')
  const extras = collectExtras(fm, MILESTONE_META)
  const input = { ...fm, code: fm.id, versionCode: location ? location.versionId ?? null : null, description: body }
  delete input.schema
  delete input.kind
  delete input.id
  const milestone = normalizeMilestoneEntry(input)
  if (!milestone) throw new DocError('INVALID', `里程碑 ${fm.id} 无法规范化`)
  Object.assign(milestone, extras)
  validateMilestoneEntity(milestone)
  return milestone
}

/* -------------------------------------------------------------- tasks */

export function encodeTaskDoc(task) {
  validateTaskEntity(task)
  const fm = { schema: DOC_SCHEMA, kind: 'task', id: task.id }
  // Slim frontmatter: omit null / [] / {} and retired Git fields. TASK_KEYS
  // drives the canonical key order; unknown extras stay after it.
  for (const key of TASK_KEYS) {
    if (RETIRED_TASK_FIELD_SET.has(key)) continue
    const value = compactTaskValue(task[key])
    if (value !== undefined) fm[key] = value
  }
  // Unknown extras are kept verbatim (forward compatibility; normalizeTask
  // preserves them too), except retired Git fields and undefined values.
  for (const [key, value] of Object.entries(collectExtras(task, TASK_META))) {
    if (RETIRED_TASK_FIELD_SET.has(key)) continue
    if (value === undefined) continue
    fm[key] = value
  }
  return serializeDoc(fm, task.notes == null ? '' : String(task.notes))
}

export function decodeTaskDoc(text, location) {
  const { frontmatter: fm, body } = splitFrontmatter(text)
  assertIdentity(fm, 'task', location)
  assertBodyFieldAbsent(fm, 'notes')
  const input = { ...fm }
  delete input.schema
  delete input.kind
  input.notes = body
  if (location) input.milestoneCode = location.milestoneId || DEFAULT_MILESTONE
  if (Object.prototype.hasOwnProperty.call(fm, 'milestoneCode')) {
    throw new DocError('INVALID', 'milestoneCode 由路径决定，不能写在 frontmatter')
  }
  const task = normalizeTask(input)
  // Restore the nullable defaults that slim serialization omits, so decoded
  // tasks keep the normalized shape expected by callers and round-trip checks.
  for (const [key, fallback] of Object.entries(TASK_DECODE_DEFAULTS)) {
    if (task[key] === undefined) task[key] = fallback
  }
  validateTaskEntity(task)
  return task
}

/* ----------------------------------------------------------- generic */

export function encodeDocument(kind, entity) {
  if (kind === 'version') return encodeVersionDoc(entity)
  if (kind === 'milestone') return encodeMilestoneDoc(entity)
  if (kind === 'task') return encodeTaskDoc(entity)
  throw new DocError('INVALID', `未知文档类型：${String(kind)}`)
}

export function decodeDocument(kind, text, location) {
  if (kind === 'version') return decodeVersionDoc(text, location)
  if (kind === 'milestone') return decodeMilestoneDoc(text, location)
  if (kind === 'task') return decodeTaskDoc(text, location)
  throw new DocError('INVALID', `未知文档类型：${String(kind)}`)
}

/** Document id (version code / milestone code / task id) from a classified location. */
export function locationId(kind, entity) {
  if (kind === 'task') return entity.id
  return entity.code
}
