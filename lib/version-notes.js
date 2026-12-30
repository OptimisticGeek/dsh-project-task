/**
 * Version document library: milestone-level version documents, the compiled
 * version notes document, and the release archive.
 *
 * Layout (overridable via docs/ptask/config.json `versioning.notesDir` /
 * `versioning.archiveDir`):
 *
 *   docs/versions/<version>_M-xxxx.md                    per-milestone document
 *   docs/versions/<version>.md                           compiled version notes
 *   docs/versions/archive/<version>/<version>_M-xxxx.md  recoverable copy
 *   docs/versions/archive/<version>/manifest.json        archive manifest
 *
 * Version codes and milestone codes become file-name fragments, and configured
 * dirs come from project config, so every entry point validates them before
 * touching the filesystem: codes must be traversal-free (milestone codes are
 * full internal milestone codes `M-0001` and above — legacy `_T-xxxx` task
 * files are ignored everywhere) and directories must resolve strictly inside
 * the project root. Return values never contain absolute paths or the project
 * root. Reads degrade gracefully (missing/corrupt/unreadable files yield empty
 * structures); write entry points raise an Error carrying a `.code`
 * (`INVALID`, `PATH_INVALID`, `IO_ERROR`) for callers to show.
 *
 * Standalone on purpose: only node builtins, no dependency on lib/versioning.js
 * or lib/model.js so the CLI and the read-only progress projection can share it
 * without pulling in the service layer.
 */
import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

export const DEFAULT_NOTES_DIR = 'docs/versions'
export const DEFAULT_ARCHIVE_DIR = 'docs/versions/archive'
export const DEFAULT_NOTES_PROMPT_PATH = 'docs/templates/version-notes-prompt.md'
const BUNDLED_NOTES_PROMPT_PATH = fileURLToPath(new URL('../docs/templates/version-notes-prompt.md', import.meta.url))
/** Max characters accepted for the prompt edited in DSH plugin settings. */
export const MAX_VERSION_PROMPT_CHARS = 64 * 1024
/** Per-file read cap for notes/milestone docs (200KB, UTF-8 safe cut). */
export const MAX_DOC_BYTES = 200 * 1024
/** Canonical section order for milestone documents (`MILESTONE_DOC_SECTIONS`). */
export const MILESTONE_DOC_SECTIONS = Object.freeze(['关键变更', '验证', '注意', '其他'])
export const VERSION_NOTES_MARKER_PREFIX = '<!-- ptask:version-notes '
/** Visible label stamped on every auto-compiled draft; human final notes never carry it. */
export const VERSION_NOTES_DRAFT_LABEL = '机械草稿，禁止直接发布'
/** First line of an auto-compiled draft document (before the machine marker + H1). */
export const VERSION_NOTES_DRAFT_BANNER = `> ⚠ ${VERSION_NOTES_DRAFT_LABEL}。本文件由 ptask version compile 自动生成（未经人工定稿）；请按 docs/templates/version-notes-prompt.md v1.3 整篇重写后，用 --notes-file 定稿。`

const SAFE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const MILESTONE_CODE_RE = /^M-\d{4,}$/
const MAX_VERSION_CODE_LENGTH = 64
/** Collapse `##` headings onto one of MILESTONE_DOC_SECTIONS (new + legacy names). */
const SECTION_ALIASES = new Map([
  ['关键变更', '关键变更'],
  ['主要变更', '关键变更'],
  ['改了什么', '关键变更'],
  ['改动', '关键变更'],
  ['变更', '关键变更'],
  ['变更内容', '关键变更'],
  ['做了什么', '关键变更'],
  ['验证', '验证'],
  ['使用与验证', '验证'],
  ['结果与验证', '验证'],
  ['结果', '验证'],
  ['验证结果', '验证'],
  ['测试', '验证'],
  ['注意', '注意'],
  ['注意事项', '注意'],
  ['影响与迁移', '注意'],
  ['影响', '注意'],
  ['迁移', '注意'],
  ['兼容性', '注意'],
  ['其他', '其他'],
  ['其它', '其他'],
  ['备注', '其他'],
  ['说明', '其他'],
  ['补充', '其他'],
])
/** Compiled output sections, in fixed order, and the source sections they merge. */
const OUTPUT_SECTIONS = Object.freeze([
  Object.freeze({ title: '主要变更', sources: Object.freeze(['关键变更']) }),
  Object.freeze({ title: '使用与验证', sources: Object.freeze(['验证']) }),
  Object.freeze({ title: '注意事项', sources: Object.freeze(['注意', '其他']) }),
])
const OUTPUT_TITLE_OF_SECTION = new Map(
  OUTPUT_SECTIONS.flatMap((section) => section.sources.map((source) => [source, section.title])),
)

/* --------------------------------------------------------------- errors */

function notesError(code, message) {
  const error = new Error(message)
  error.name = 'VersionNotesError'
  error.code = code
  return error
}

function shown(value) {
  const text = typeof value === 'string' ? value : String(value == null ? '' : value)
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

function errorCodeOf(error) {
  return error && typeof error.code === 'string' && error.code ? error.code : 'IO_ERROR'
}

/* ----------------------------------------------------------- validation */

function normalizeRoot(root) {
  if (typeof root !== 'string' || !root.trim()) throw notesError('INVALID', '项目根目录不能为空')
  if (root.includes('\0')) throw notesError('INVALID', '项目根目录非法')
  return path.resolve(root.trim())
}

/**
 * Version code as a safe file-name fragment: same safe shape as persisted
 * codes (`[A-Za-z0-9][A-Za-z0-9._-]*`, bounded length, no `..`, no path
 * separators, no Windows-reserved trailing dot). Casing is preserved so custom
 * project formats are not silently rewritten.
 */
function assertVersionCode(value) {
  const code = typeof value === 'string' ? value.trim() : ''
  if (!code) throw notesError('INVALID', '版本号不能为空')
  if (
    code.length > MAX_VERSION_CODE_LENGTH ||
    !SAFE_CODE_RE.test(code) ||
    code.includes('..') ||
    code.endsWith('.')
  ) {
    throw notesError(
      'INVALID',
      `版本号不合法：${shown(value)}（只允许字母、数字、点、下划线和连字符，不能包含路径分隔符或 ..）`,
    )
  }
  return code
}

/** Full internal milestone code `M-xxxx` (4+ digits); rejects task ids, default and traversal. */
function assertMilestoneCode(value) {
  const code = typeof value === 'string' ? value.trim() : ''
  if (!MILESTONE_CODE_RE.test(code)) {
    throw notesError('INVALID', `里程碑编码不合法：${shown(value)}（应为 M-0001 形式的里程碑编码）`)
  }
  return code
}

function normalizeConfig(config) {
  const versioning =
    config && typeof config === 'object' && config.versioning && typeof config.versioning === 'object'
      ? config.versioning
      : {}
  return versioning
}

/** Configured relative directory (or the default); rejects absolute/drive paths. */
function cleanDirSetting(value, fallback, label) {
  const raw = typeof value === 'string' ? value.trim() : ''
  const relative = raw || fallback
  if (relative.includes('\0')) throw notesError('PATH_INVALID', `${label} 不能包含空字符`)
  if (
    path.isAbsolute(relative) ||
    path.posix.isAbsolute(relative) ||
    path.win32.isAbsolute(relative) ||
    /^[A-Za-z]:/.test(relative)
  ) {
    throw notesError('PATH_INVALID', `${label} 必须是项目内相对路径`)
  }
  return relative.replace(/\\/g, '/')
}

/** Resolve one relative dir and prove it stays strictly inside the root. */
function resolveProjectDir(rootAbs, relative, label) {
  const target = path.resolve(rootAbs, relative)
  const rel = path.relative(rootAbs, target)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw notesError('PATH_INVALID', `${label} 必须位于项目目录内`)
  }
  return { abs: target, rel: rel.split(path.sep).join('/') }
}

function resolveDirs(root, config) {
  const rootAbs = normalizeRoot(root)
  const versioning = normalizeConfig(config)
  const notesSetting = typeof versioning.notesDir === 'string' ? versioning.notesDir.trim() : ''
  const notesRel = cleanDirSetting(notesSetting, DEFAULT_NOTES_DIR, 'versioning.notesDir')
  // Archive defaults to `<notesDir>/archive` (docs/VERSIONING.md); with the
  // default notes dir that is exactly DEFAULT_ARCHIVE_DIR.
  const archiveFallback = notesSetting
    ? `${notesRel.replace(/\/+$/, '')}/archive`
    : DEFAULT_ARCHIVE_DIR
  const archiveSetting = typeof versioning.archiveDir === 'string' ? versioning.archiveDir.trim() : ''
  const archiveRel = cleanDirSetting(archiveSetting, archiveFallback, 'versioning.archiveDir')
  const notes = resolveProjectDir(rootAbs, notesRel, 'versioning.notesDir')
  const archive = resolveProjectDir(rootAbs, archiveRel, 'versioning.archiveDir')
  return {
    rootAbs,
    dir: notes.abs,
    notesRel: notes.rel,
    archiveDir: archive.abs,
    archiveRel: archive.rel,
  }
}

function cleanPromptPath(value, fallback) {
  const raw = typeof value === 'string' ? value.trim() : ''
  const relative = (raw || fallback).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!relative || relative.includes('\0')) throw notesError('PATH_INVALID', 'versioning.notesPrompt 不能为空')
  if (
    path.isAbsolute(relative) ||
    path.posix.isAbsolute(relative) ||
    path.win32.isAbsolute(relative) ||
    /^[A-Za-z]:/.test(relative) ||
    relative.split('/').includes('..') ||
    relative.split('/').some((segment) => !segment || segment === '.')
  ) {
    throw notesError('PATH_INVALID', 'versioning.notesPrompt 必须是项目内相对文件路径')
  }
  return relative
}

/**
 * Machine-local storage for the prompt edited from DSH plugin settings
 * (same `~/.config/ptask/` folder as the leader policy store). The JSON file
 * holds `{ version: 1, prompt: string|null, updatedAt }`; `prompt: null` means
 * "restored to default".
 */
export function versionPromptStorePath(env = process.env) {
  const explicit = env && typeof env === 'object' && typeof env.PTASK_VERSION_PROMPT_PATH === 'string' ? env.PTASK_VERSION_PROMPT_PATH.trim() : ''
  return explicit || path.join(os.homedir(), '.config', 'ptask', 'version-notes-prompt.json')
}

export function readStoredVersionPrompt(env = process.env) {
  const file = versionPromptStorePath(env)
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return { exists: false, prompt: null, updatedAt: null }
  }
  try {
    const parsed = JSON.parse(raw)
    const prompt = parsed && typeof parsed.prompt === 'string' && parsed.prompt.trim() ? parsed.prompt : null
    const updatedAt = parsed && typeof parsed.updatedAt === 'string' && parsed.updatedAt ? parsed.updatedAt : null
    return { exists: true, prompt, updatedAt }
  } catch {
    // A corrupt local store must not break the CLI/page; fall back to default.
    return { exists: true, prompt: null, updatedAt: null, warning: '本机提示词配置文件无法解析，已使用默认提示词' }
  }
}

export function saveStoredVersionPrompt(prompt, env = process.env) {
  const text = typeof prompt === 'string' ? prompt.replace(/\r\n/g, '\n').trim() : ''
  if (!text) {
    const error = new Error('提示词不能为空')
    error.code = 'INVALID'
    throw error
  }
  if (text.length > MAX_VERSION_PROMPT_CHARS) {
    const error = new Error(`提示词过长（最多 ${MAX_VERSION_PROMPT_CHARS} 字）`)
    error.code = 'INVALID'
    throw error
  }
  const file = versionPromptStorePath(env)
  mkdirSync(path.dirname(file), { recursive: true })
  const updatedAt = new Date().toISOString()
  writeFileSync(file, `${JSON.stringify({ version: 1, prompt: text, updatedAt }, null, 2)}\n`, 'utf8')
  return { stored: true, prompt: text, updatedAt }
}

export function resetStoredVersionPrompt(env = process.env) {
  const file = versionPromptStorePath(env)
  mkdirSync(path.dirname(file), { recursive: true })
  const updatedAt = new Date().toISOString()
  writeFileSync(file, `${JSON.stringify({ version: 1, prompt: null, updatedAt }, null, 2)}\n`, 'utf8')
  return { stored: true, prompt: null, updatedAt }
}

/** Bundled default prompt shipped with the plugin (never project-relative). */
export function bundledVersionNotesPrompt() {
  try {
    const read = readTextCapped(BUNDLED_NOTES_PROMPT_PATH, 64 * 1024)
    return { content: read.content, truncated: read.truncated }
  } catch {
    return { content: '', truncated: false }
  }
}

/**
 * Resolve the version-notes generation prompt in effect for one project.
 *
 * `versioning.notesPrompt` (default `docs/templates/version-notes-prompt.md`)
 * names a project-relative file. When that file is missing or unreadable the
 * plugin's bundled prompt is returned with `fallback:true` + a warning, so the
 * page and CLI always have a usable prompt and can show what is in effect.
 * Returns only project-relative paths (never host absolute paths).
 */
export function resolveVersionNotesPrompt(root, config, options = {}) {
  const env = options && options.env && typeof options.env === 'object' ? options.env : process.env
  const ignoreStored = Boolean(options && options.ignoreStored === true)
  const stored = ignoreStored ? { exists: false, prompt: null, updatedAt: null } : readStoredVersionPrompt(env)
  if (stored.prompt) {
    return {
      path: null,
      custom: true,
      exists: true,
      source: 'settings',
      effectivePath: null,
      fallback: false,
      warning: null,
      updatedAt: stored.updatedAt,
      content: stored.prompt,
      truncated: false,
      storage: 'settings',
    }
  }
  const rootAbs = normalizeRoot(root)
  const versioning = config && typeof config === 'object' && config.versioning && typeof config.versioning === 'object' ? config.versioning : {}
  const configuredRaw = typeof versioning.notesPrompt === 'string' && versioning.notesPrompt.trim() ? versioning.notesPrompt.trim() : DEFAULT_NOTES_PROMPT_PATH
  let relative = DEFAULT_NOTES_PROMPT_PATH
  let warning = null
  try {
    relative = cleanPromptPath(configuredRaw, DEFAULT_NOTES_PROMPT_PATH)
  } catch (error) {
    relative = DEFAULT_NOTES_PROMPT_PATH
    warning = error && error.message ? error.message : 'versioning.notesPrompt 路径非法'
  }
  const custom = relative !== DEFAULT_NOTES_PROMPT_PATH
  let target = null
  try {
    const resolved = resolveProjectDir(rootAbs, relative, 'versioning.notesPrompt')
    target = resolved.abs
  } catch (error) {
    target = null
    warning = error && error.message ? error.message : 'versioning.notesPrompt 路径非法'
  }
  const base = {
    path: relative,
    custom,
    exists: false,
    source: 'none',
    effectivePath: null,
    fallback: false,
    warning: warning || stored.warning || null,
    updatedAt: null,
    content: '',
    truncated: false,
  }
  if (target) {
    try {
      const stat = statSync(target)
      if (stat.isFile()) {
        const read = readTextCapped(target, 64 * 1024)
        return {
          ...base,
          exists: true,
          source: custom ? 'custom' : 'default',
          effectivePath: relative,
          fallback: false,
          warning: null,
          updatedAt: stat.mtime.toISOString(),
          content: read.content,
          truncated: read.truncated,
        }
      }
      warning = `提示词文件 ${relative} 不是普通文件，已回退为插件内置提示词`
    } catch (error) {
      if (!warning) {
        warning = custom
          ? `自定义提示词 ${relative} 不存在或不可读，已回退为插件内置提示词`
          : `项目提示词 ${relative} 不存在或不可读，已回退为插件内置提示词`
      }
    }
  }
  // Fallback: the prompt shipped inside the plugin package.
  let bundled = ''
  let truncated = false
  try {
    const read = readTextCapped(BUNDLED_NOTES_PROMPT_PATH, 64 * 1024)
    bundled = read.content
    truncated = read.truncated
  } catch {
    bundled = ''
  }
  const fallback = true
  if (bundled) {
    return {
      ...base,
      source: 'bundled',
      fallback,
      warning: warning || `${relative} 不存在，已使用插件内置提示词`,
      content: bundled,
      truncated,
    }
  }
  return {
    ...base,
    source: 'none',
    fallback,
    warning: `${warning ? warning + '；' : ''}未找到可用的版本说明生成提示词`,
  }
}

/**
 * Absolute directories used for version documents. `config.versioning.notesDir`
 * and `config.versioning.archiveDir` override the defaults (archive defaults to
 * `<notesDir>/archive`, i.e. docs/versions/archive by default); both are
 * project-relative and must resolve inside `root`. Missing/empty config uses
 * defaults.
 */
export function notesDirs(root, config) {
  const dirs = resolveDirs(root, config)
  return { dir: dirs.dir, archiveDir: dirs.archiveDir }
}

/** Milestone document file name: `<version>_<M-xxxx>.md`. */
export function milestoneDocFileName(versionCode, milestoneCode) {
  const code = assertVersionCode(versionCode)
  const milestone = assertMilestoneCode(milestoneCode)
  return `${code}_${milestone}.md`
}

/* ---------------------------------------------------------- read helpers */

function isoOf(stat) {
  if (!stat) return null
  const date = new Date(stat.mtimeMs)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function statIsoOf(filePath) {
  try {
    return isoOf(statSync(filePath))
  } catch {
    return null
  }
}

function isFile(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function isDirectory(filePath) {
  try {
    return statSync(filePath).isDirectory()
  } catch {
    return false
  }
}

function relativePosix(rootAbs, targetAbs) {
  return path.relative(rootAbs, targetAbs).split(path.sep).join('/')
}

/** Drop an incomplete trailing UTF-8 sequence so truncation never yields U+FFFD. */
function trimIncompleteUtf8(buffer) {
  const length = buffer.length
  if (!length) return buffer
  let index = length - 1
  while (index >= 0 && (buffer[index] & 0xc0) === 0x80) index -= 1
  if (index < 0) return buffer.subarray(0, 0)
  const lead = buffer[index]
  let needed = 0
  if (lead < 0x80) needed = 1
  else if ((lead & 0xe0) === 0xc0) needed = 2
  else if ((lead & 0xf0) === 0xe0) needed = 3
  else if ((lead & 0xf8) === 0xf0) needed = 4
  else return buffer.subarray(0, index)
  return length - index >= needed ? buffer : buffer.subarray(0, index)
}

/**
 * Bounded UTF-8 read: never reads more than `maxBytes`, cuts on a character
 * boundary, strips a BOM. Throws only when the file cannot be opened/read.
 */
export function readTextCapped(filePath, maxBytes = MAX_DOC_BYTES) {
  let fd
  try {
    fd = openSync(filePath, 'r')
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { content: '', truncated: false, bytes: 0 }
    const size = Number(stat.size) || 0
    const take = Math.min(size, maxBytes)
    const buffer = Buffer.alloc(take)
    let offset = 0
    while (offset < take) {
      const read = readSync(fd, buffer, offset, take - offset, offset)
      if (read <= 0) break
      offset += read
    }
    let slice = buffer.subarray(0, offset)
    if (size > offset) slice = trimIncompleteUtf8(slice)
    let content = slice.toString('utf8')
    if (content.charCodeAt(0) === 0xfeff) content = content.slice(1)
    return { content, truncated: size > offset, bytes: size }
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* best effort close */
      }
    }
  }
}

/** First level-1 ATX heading, trimmed of trailing closing hashes. */
export function firstH1(content) {
  for (const line of String(content || '').split(/\r?\n/)) {
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line)
    if (match && match[1].trim()) return match[1].trim()
  }
  return ''
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function milestoneDocPattern(versionCode) {
  return new RegExp(`^${escapeRegExp(versionCode)}_(M-\\d{4,})\\.md$`)
}

function compareMilestoneCodes(left, right) {
  return Number(left.slice(2)) - Number(right.slice(2)) || left.localeCompare(right)
}

/** Regular files in `dir` named `<version>_M-xxxx.md`, milestone code ascending. */
function listMilestoneDocEntries(dir, pattern) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const entries = []
  for (const name of names) {
    const match = pattern.exec(name)
    if (!match) continue
    const full = path.join(dir, name)
    let stat
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (!stat.isFile()) continue
    entries.push({ milestoneCode: match[1], fileName: name, path: full })
  }
  entries.sort((left, right) => compareMilestoneCodes(left.milestoneCode, right.milestoneCode))
  return entries
}

/* -------------------------------------------------------- title handling */

function cleanInlineTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

/** `<version>-M<seq>` style display label at the start of a heading. */
const MILESTONE_LABEL_PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*-M-?\d+(?=\s|$)/
/** Internal milestone code `M-xxxx` at the start of a heading. */
const MILESTONE_CODE_PREFIX_RE = /^M-?\d{4,}(?=\s|$)/

/**
 * Split an H1 into an optional leading milestone identifier (display label
 * like `v0.1.0-M23` or internal code `M-0031`) and the remaining title.
 */
function stripMilestonePrefix(heading, milestoneLabel = '') {
  const h1 = cleanInlineTitle(heading)
  if (!h1) return { stripped: false, rest: '', prefix: '' }
  if (milestoneLabel && (h1 === milestoneLabel || h1.startsWith(`${milestoneLabel} `))) {
    return { stripped: true, rest: h1.slice(milestoneLabel.length).trim(), prefix: milestoneLabel }
  }
  const labelMatch = MILESTONE_LABEL_PREFIX_RE.exec(h1)
  if (labelMatch) return { stripped: true, rest: h1.slice(labelMatch[0].length).trim(), prefix: labelMatch[0] }
  const codeMatch = MILESTONE_CODE_PREFIX_RE.exec(h1)
  if (codeMatch) return { stripped: true, rest: h1.slice(codeMatch[0].length).trim(), prefix: codeMatch[0] }
  return { stripped: false, rest: h1, prefix: '' }
}

/**
 * Human title of a milestone document: the first H1 with its leading
 * milestone label / code removed; when the H1 is only an identifier that
 * identifier is kept; without an H1 the milestone code is used.
 */
function milestoneTitleOf(h1, milestoneCode, milestoneLabel = '') {
  const heading = cleanInlineTitle(h1)
  if (!heading) return milestoneCode
  const parsed = stripMilestonePrefix(heading, milestoneLabel)
  if (!parsed.stripped) return heading
  return parsed.rest || parsed.prefix
}

/** Leading display label already present in an existing H1, if any. */
function existingLabelOf(existing, milestoneLabel) {
  if (milestoneLabel) return milestoneLabel
  const h1 = cleanInlineTitle(firstH1(existing))
  if (!h1) return ''
  const match = MILESTONE_LABEL_PREFIX_RE.exec(h1)
  return match ? match[0] : ''
}

function readMilestoneDocs(dir, pattern, archivedAtOf) {
  return listMilestoneDocEntries(dir, pattern).map((entry) => {
    let content = ''
    let stat = null
    try {
      stat = statSync(entry.path)
      content = readTextCapped(entry.path).content
    } catch {
      content = ''
    }
    const h1 = firstH1(content)
    const item = {
      milestoneCode: entry.milestoneCode,
      fileName: entry.fileName,
      // H1 is `# <label|code> <title>`; the code already has its own field, so
      // the item title carries the human title (custom H1 kept verbatim).
      title: milestoneTitleOf(h1, entry.milestoneCode),
      content,
      updatedAt: isoOf(stat),
    }
    if (archivedAtOf) item.archivedAt = archivedAtOf(entry, stat)
    return item
  })
}

function emptyNotes(fileName) {
  return { exists: false, fileName, title: '', content: '', updatedAt: null }
}

function readNotesDoc(filePath, fileName) {
  let stat
  try {
    stat = statSync(filePath)
  } catch {
    return emptyNotes(fileName)
  }
  if (!stat.isFile()) return emptyNotes(fileName)
  const updatedAt = isoOf(stat)
  let content = ''
  try {
    content = readTextCapped(filePath).content
  } catch {
    content = ''
  }
  return {
    exists: true,
    fileName,
    title: firstH1(content) || fileName,
    content,
    updatedAt,
  }
}

/** Defensive manifest read: missing/corrupt/mismatched manifests degrade to null. */
function readManifest(archiveVersionDir, versionCode) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(path.join(archiveVersionDir, 'manifest.json'), 'utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (typeof parsed.version === 'string' && parsed.version && parsed.version !== versionCode) return null
  return parsed
}

function manifestFilesOf(manifest) {
  const map = new Map()
  if (!manifest || !Array.isArray(manifest.files)) return map
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object') continue
    if (typeof entry.fileName !== 'string' || !entry.fileName) continue
    if (!map.has(entry.fileName)) map.set(entry.fileName, entry)
  }
  return map
}

function manifestArchivedAt(manifest) {
  return manifest && typeof manifest.archivedAt === 'string' && manifest.archivedAt ? manifest.archivedAt : ''
}

function readArchivedDocs(dirs, code, pattern) {
  const archiveVersionDir = path.join(dirs.archiveDir, code)
  const dir = relativePosix(dirs.rootAbs, archiveVersionDir)
  if (!isDirectory(archiveVersionDir)) {
    return { exists: false, dir, archivedAt: null, milestoneDocs: [] }
  }
  const manifest = readManifest(archiveVersionDir, code)
  const manifestAt = manifestArchivedAt(manifest)
  const manifestFiles = manifestFilesOf(manifest)
  const milestoneDocs = readMilestoneDocs(archiveVersionDir, pattern, (entry, stat) => {
    const recorded = manifestFiles.get(entry.fileName)
    if (recorded && typeof recorded.archivedAt === 'string' && recorded.archivedAt) return recorded.archivedAt
    return manifestAt || isoOf(stat)
  })
  let archivedAt = manifestAt || null
  if (!archivedAt && milestoneDocs.length) {
    const stamps = milestoneDocs.map((item) => item.archivedAt).filter(Boolean).sort()
    archivedAt = stamps.length ? stamps[stamps.length - 1] : null
  }
  if (!archivedAt) archivedAt = statIsoOf(archiveVersionDir)
  return { exists: true, dir, archivedAt: archivedAt || null, milestoneDocs }
}

/**
 * Read the version documents for one version. Missing directories/files come
 * back as empty structures, unreadable/corrupt files degrade to empty content,
 * unrelated files (including archive/manifest.json, other versions and legacy
 * task-level `_T-xxxx` files) are ignored, and no absolute path or project
 * root is ever returned.
 */
export function readVersionDocs(root, config, versionCode) {
  const code = assertVersionCode(versionCode)
  const dirs = resolveDirs(root, config)
  const pattern = milestoneDocPattern(code)
  const notesFileName = `${code}.md`
  const notes = readNotesDoc(path.join(dirs.dir, notesFileName), notesFileName)
  const milestoneDocs = readMilestoneDocs(dirs.dir, pattern)
  const archived = readArchivedDocs(dirs, code, pattern)
  return { code, notes, milestoneDocs, archived }
}

/**
 * Compare the milestones that actually carry work with the milestone documents
 * available for the version (active or archived). This is a read-only coverage
 * report; it never fabricates missing documents.
 */
export function versionDocCoverage(root, config, versionCode, expectedMilestones = []) {
  const code = assertVersionCode(versionCode)
  const docs = readVersionDocs(root, config, code)
  const documented = [
    ...new Set(
      [...docs.milestoneDocs, ...docs.archived.milestoneDocs]
        .map((entry) => String(entry.milestoneCode || '').trim())
        .filter(Boolean),
    ),
  ]
  const documentedSet = new Set(documented)
  const required = (Array.isArray(expectedMilestones) ? expectedMilestones : [])
    .map((item) => {
      if (typeof item === 'string') {
        const codeValue = item.trim()
        return codeValue ? { code: codeValue, name: codeValue } : null
      }
      const codeValue = String(item && item.code ? item.code : '').trim()
      if (!codeValue) return null
      return { code: codeValue, name: String(item && item.name ? item.name : codeValue).trim() || codeValue }
    })
    .filter(Boolean)
  const missing = required.filter((item) => !documentedSet.has(item.code))
  return {
    version: code,
    required,
    documented,
    missing,
    complete: missing.length === 0,
  }
}

function taskChangeTime(task) {
  const values = [task && task.updatedAt, task && task.doneAt, task && task.statusChangedAt]
    .map((value) => Date.parse(value || ''))
    .filter((value) => Number.isFinite(value))
  return values.length ? Math.max(...values) : 0
}

/**
 * Freshness of one milestone document relative to its non-cancelled tasks.
 * `status` is `missing` (no document), `stale` (latest task change is newer
 * than the document) or `fresh`. The check is advisory; it never writes files.
 */
export function milestoneDocFreshness(root, config, versionCode, milestoneCode, tasks = []) {
  const code = assertVersionCode(versionCode)
  const milestone = assertMilestoneCode(milestoneCode)
  const docs = readVersionDocs(root, config, code)
  const doc =
    docs.milestoneDocs.find((entry) => entry.milestoneCode === milestone) ||
    docs.archived.milestoneDocs.find((entry) => entry.milestoneCode === milestone) ||
    null
  let latest = { time: 0, task: null }
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || task.milestoneCode !== milestone || task.status === 'cancelled') continue
    const time = taskChangeTime(task)
    if (time > latest.time) latest = { time, task }
  }
  const latestTaskAt = latest.time ? new Date(latest.time).toISOString() : null
  if (!doc) {
    return {
      version: code,
      milestoneCode: milestone,
      status: 'missing',
      docUpdatedAt: null,
      latestTaskAt,
      latestTaskId: latest.task ? latest.task.id : null,
    }
  }
  const docTime = Date.parse(doc.updatedAt || '')
  const stale = latest.time > 0 && Number.isFinite(docTime) && latest.time > docTime
  return {
    version: code,
    milestoneCode: milestone,
    status: stale ? 'stale' : 'fresh',
    docUpdatedAt: doc.updatedAt || null,
    latestTaskAt,
    latestTaskId: latest.task ? latest.task.id : null,
  }
}

/* ------------------------------------------------------------- writing */

function normalizeNewlines(value) {
  return String(value == null ? '' : value).replace(/\r\n?/g, '\n')
}

function startsWithH1(content) {
  return /^#\s+\S/.test(String(content || '').trim())
}

/**
 * Heading for a milestone document: `# <label|code> <title>`. When the title
 * is the milestone code itself (or empty) it is not repeated; when the title
 * already carries a milestone identifier the heading is kept verbatim.
 */
function milestoneHeaderLine(milestoneCode, milestoneLabel, title) {
  const prefix = milestoneLabel || milestoneCode
  const cleanTitle = cleanInlineTitle(title)
  if (!cleanTitle || cleanTitle === milestoneCode) {
    return prefix === milestoneCode ? `# ${milestoneCode}` : `# ${prefix} ${milestoneCode}`
  }
  const parsed = stripMilestonePrefix(cleanTitle, milestoneLabel)
  if (parsed.stripped) return `# ${cleanTitle}`
  return `# ${prefix} ${cleanTitle}`
}

function titleFromContent(content, milestoneCode, milestoneLabel = '', fallback = '') {
  const h1 = firstH1(content)
  if (!h1) return fallback || milestoneCode
  return milestoneTitleOf(h1, milestoneCode, milestoneLabel) || milestoneCode
}

/** Read an existing document for editing; only ENOENT means "absent". */
function readExistingText(filePath, fileName) {
  try {
    return readFileSync(filePath, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw notesError('IO_ERROR', `读取现有文档失败（${fileName}）：${errorCodeOf(error)}`)
  }
}

function writeFileSafe(dir, filePath, content, fileName) {
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tempPath, content, 'utf8')
    renameSync(tempPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch {
      /* temp file may not exist */
    }
    throw notesError('IO_ERROR', `写入 ${fileName} 失败：${errorCodeOf(error)}`)
  }
}

/**
 * Create or update one milestone version document (`<version>_M-xxxx.md`).
 *
 * - `milestoneCode` must be a full internal milestone code (`M-0001`+).
 *   `milestoneLabel` (optional, e.g. `v0.1.0-M23`) is used as the heading
 *   prefix instead of the raw code.
 * - `content` is required; its first line may be a level-1 heading, in which
 *   case it is kept verbatim; otherwise `# <label|code> <title>` is prepended.
 * - `title` omitted: reuse the existing document title, else the milestone
 *   code (header `# M-0031`, or `# v0.1.0-M23 M-0031` with a label).
 * - `append=true` appends after a blank line and never rewrites an existing
 *   header; `append=false` overwrites (keeping the existing title when no new
 *   title/content heading is given).
 * - `created` is true only when no file existed before this call.
 */
export function writeVersionNote(root, config, input = {}) {
  const options = input && typeof input === 'object' ? input : {}
  const code = assertVersionCode(options.versionCode)
  const milestoneCode = assertMilestoneCode(options.milestoneCode)
  const milestoneLabel = cleanInlineTitle(options.milestoneLabel)
  const append = options.append === true
  const dirs = resolveDirs(root, config)
  const fileName = `${code}_${milestoneCode}.md`
  const filePath = path.join(dirs.dir, fileName)
  if (typeof options.content !== 'string' || !options.content.trim()) {
    throw notesError('INVALID', '里程碑版本文档内容不能为空（请提供 --text 或 --file）')
  }
  const incoming = normalizeNewlines(options.content)
  const requestedTitle = cleanInlineTitle(options.title)
  const existing = readExistingText(filePath, fileName)
  const created = existing === null
  let content

  if (existing === null || !existing.trim()) {
    // New document (or an existing blank file): build header + body.
    if (startsWithH1(incoming)) {
      content = `${incoming.trim()}\n`
    } else {
      const title = requestedTitle || milestoneCode
      content = `${milestoneHeaderLine(milestoneCode, milestoneLabel, title)}\n\n${incoming.trim()}\n`
    }
  } else if (append) {
    const existingTitle = titleFromContent(existing, milestoneCode, milestoneLabel, '')
    const label = existingLabelOf(existing, milestoneLabel)
    let base = existing.replace(/\s+$/, '')
    if (!firstH1(base)) {
      base = `${milestoneHeaderLine(milestoneCode, label, existingTitle || requestedTitle || milestoneCode)}\n\n${base}`
    }
    content = `${base}\n\n${incoming.trim()}\n`
  } else if (startsWithH1(incoming)) {
    content = `${incoming.trim()}\n`
  } else {
    const title = requestedTitle || titleFromContent(existing, milestoneCode, milestoneLabel, '') || milestoneCode
    const label = existingLabelOf(existing, milestoneLabel)
    content = `${milestoneHeaderLine(milestoneCode, label, title)}\n\n${incoming.trim()}\n`
  }

  writeFileSafe(dirs.dir, filePath, content, fileName)
  return {
    milestoneCode,
    fileName,
    title: titleFromContent(content, milestoneCode, milestoneLabel, requestedTitle),
    content,
    updatedAt: statIsoOf(filePath) || new Date().toISOString(),
    created,
  }
}

/* ----------------------------------------------------------- compiling */

function canonicalSection(heading) {
  const clean = String(heading || '')
    .replace(/\s+/g, '')
    .replace(/[：:？?。.!！]+$/, '')
  return SECTION_ALIASES.get(clean) || null
}

/**
 * Split one milestone document into canonical section fragments. The H1 is
 * dropped; `##` headings select one of the four canonical source sections
 * (unknown headings still fold into 其他 for backward compatibility, and are
 * reported in `unknownHeadings` so compile can warn instead of silently
 * shoving them into 注意事项); body text before any heading also lands in
 * 其他, which compiles into 注意事项.
 */
function splitSections(content) {
  const fragments = []
  const unknownHeadings = []
  let current = null
  let inFence = false
  for (const line of normalizeNewlines(content).split('\n')) {
    const trimmed = line.trim()
    if (/^(```|~~~)/.test(trimmed)) inFence = !inFence
    if (!inFence) {
      if (/^#\s/.test(line)) continue
      const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line)
      if (heading) {
        const title = heading[1].trim()
        const canonical = canonicalSection(title)
        if (!canonical) unknownHeadings.push(title)
        current = { section: canonical || '其他', lines: [] }
        fragments.push(current)
        continue
      }
    }
    if (!current) {
      current = { section: '其他', lines: [] }
      fragments.push(current)
    }
    current.lines.push(line)
  }
  return {
    fragments: fragments.filter((fragment) => fragment.lines.some((line) => line.trim())),
    unknownHeadings,
  }
}

const LIST_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+/
const INDENTED_LINE_RE = /^\s{2,}\S/

/**
 * Render aggregated lines of one output section: deduplicated list items stay
 * in one list; prose paragraphs from different milestone documents are
 * separated by a blank line.
 */
function renderSectionBody(items) {
  if (!items.length) return ''
  const blocks = []
  let current = null
  for (const item of items) {
    const line = item.text
    const isList = LIST_LINE_RE.test(line)
    const isContinuation = !isList && INDENTED_LINE_RE.test(line)
    if (isContinuation) {
      if (!current) {
        current = { kind: 'list', sourceKey: item.sourceKey, lines: [] }
        blocks.push(current)
      }
      current.lines.push(line)
      continue
    }
    if (isList) {
      if (!current || current.kind !== 'list') {
        current = { kind: 'list', sourceKey: item.sourceKey, lines: [] }
        blocks.push(current)
      }
      current.lines.push(line)
      continue
    }
    if (current && current.kind === 'para' && current.sourceKey === item.sourceKey) {
      current.lines.push(line)
      continue
    }
    current = { kind: 'para', sourceKey: item.sourceKey, lines: [line] }
    blocks.push(current)
  }
  return blocks.map((block) => block.lines.join('\n')).join('\n\n')
}

/**
 * Merge milestone documents into one concise version-notes document. Content
 * is aggregated into 主要变更 / 使用与验证 / 注意事项, repeated lines are kept
 * once per output section (first occurrence wins), and no per-document heading,
 * file name, milestone code or task id is listed.
 */
function buildCompiledNotes(code, marker, milestoneDocs) {
  const buckets = new Map(OUTPUT_SECTIONS.map((section) => [section.title, { lines: [], seen: new Set() }]))
  const warnings = []
  const warningKeys = new Set()
  for (const doc of milestoneDocs) {
    const { fragments, unknownHeadings } = splitSections(doc.content)
    const docLabel = doc.fileName || doc.milestoneCode
    for (const heading of unknownHeadings) {
      const key = `${docLabel}\u0000${heading}`
      if (warningKeys.has(key)) continue
      warningKeys.add(key)
      warnings.push(
        `未识别标题「${heading}」（${docLabel}，二级标题）：已归入其他/注意事项，建议用 --notes-file 人工定稿（按 docs/templates/version-notes-prompt.md v1.3 整篇重写），或改用固定二级标题。`,
      )
    }
    for (const fragment of fragments) {
      const outputTitle = OUTPUT_TITLE_OF_SECTION.get(fragment.section) || '注意事项'
      const bucket = buckets.get(outputTitle)
      if (!bucket) continue
      for (const rawLine of fragment.lines) {
        const line = rawLine.replace(/\s+$/, '')
        const key = line.trim()
        if (!key) continue
        if (/^(-{3,}|\*{3,}|_{3,})$/.test(key)) continue
        if (bucket.seen.has(key)) continue
        bucket.seen.add(key)
        bucket.lines.push({ text: line, sourceKey: doc.milestoneCode })
      }
    }
  }
  // Draft banner is the very first line so an auto-generated document can never
  // be mistaken for a human-finalized release note. The machine marker stays
  // directly below it and still drives auto-document detection on recompile.
  const header = `${VERSION_NOTES_DRAFT_BANNER}\n\n${marker}\n# ${code} 版本说明`
  const sections = []
  for (const section of OUTPUT_SECTIONS) {
    const body = renderSectionBody(buckets.get(section.title).lines)
    if (!body) continue
    sections.push(`## ${section.title}\n\n${body}`)
  }
  return {
    content: `${header}${sections.length ? `\n\n${sections.join('\n\n')}` : ''}\n`,
    warnings,
  }
}

function buildFallbackNotes(code, marker, fallbackText) {
  const body = normalizeNewlines(fallbackText).trim()
  const head = `${VERSION_NOTES_DRAFT_BANNER}\n\n${marker}`
  if (/^#\s/.test(body)) return `${head}\n${body}\n`
  return `${head}\n# ${code} 版本说明\n\n${body}\n`
}

function compiledResult(content, fileName, filePath, written, source, options = {}) {
  return {
    content,
    fileName,
    updatedAt: statIsoOf(filePath) || new Date().toISOString(),
    written,
    source,
    draft: options.draft === true,
    warnings: Array.isArray(options.warnings) ? [...options.warnings] : [],
  }
}

/**
 * Compile or finalize `<version>.md`. Sources, in priority order:
 *
 * - `options.notesContent` (string): human final draft, written verbatim over
 *   anything else → `source:'manual'`, `written:true`, `draft:false`. No auto
 *   marker, draft banner or heading warnings are added.
 * - Existing hand-written notes (no `<!-- ptask:version-notes <code> -->`
 *   marker) and `force !== true`: preserved untouched → `written:false`,
 *   `source:'existing'`, `draft:false`.
 * - Active milestone documents present: merged auto draft. Its first line is
 *   the visible `机械草稿，禁止直接发布` banner, followed by the machine marker
 *   and H1 → `source:'compiled'`, `written:true`, `draft:true`. Unrecognized
 *   `##` headings still fold into 注意事项 for compatibility but are reported
 *   in `warnings` (with a `--notes-file` finalization hint).
 * - No milestone documents: an existing file is preserved unless `force === true`
 *   and `options.fallbackText` is provided; without any file `fallbackText`
 *   produces a minimal auto draft with the same banner/marker →
 *   `source:'fallback'`, `draft:true`; otherwise the result is empty
 *   (`written:false`, `content:''`, `source:'empty'`, `draft:false`).
 * - Every result carries `draft:boolean` and `warnings:string[]`; an existing
 *   auto document preserved untouched keeps `source:'existing'` but `draft:true`
 *   so it can never be mistaken for a human final note.
 */
export function compileVersionNotes(root, config, versionCode, options = {}) {
  const code = assertVersionCode(versionCode)
  const opts = options && typeof options === 'object' ? options : {}
  const dirs = resolveDirs(root, config)
  const fileName = `${code}.md`
  const filePath = path.join(dirs.dir, fileName)
  const marker = `${VERSION_NOTES_MARKER_PREFIX}${code} -->`

  const existing = readExistingText(filePath, fileName)
  const hasExisting = existing !== null && existing.trim().length > 0
  const autoExisting = hasExisting && existing.includes(marker)
  const humanExisting = hasExisting && !autoExisting

  const provided =
    typeof opts.notesContent === 'string' && opts.notesContent.trim()
      ? normalizeNewlines(opts.notesContent).trim()
      : null
  if (provided) {
    const content = `${provided}\n`
    writeFileSafe(dirs.dir, filePath, content, fileName)
    return compiledResult(content, fileName, filePath, true, 'manual')
  }

  if (humanExisting && opts.force !== true) {
    return compiledResult(existing, fileName, filePath, false, 'existing', { draft: false })
  }

  const pattern = milestoneDocPattern(code)
  const milestoneDocs = readMilestoneDocs(dirs.dir, pattern)
  if (milestoneDocs.length > 0) {
    const { content, warnings } = buildCompiledNotes(code, marker, milestoneDocs)
    writeFileSafe(dirs.dir, filePath, content, fileName)
    return compiledResult(content, fileName, filePath, true, 'compiled', { draft: true, warnings })
  }

  const fallbackText = typeof opts.fallbackText === 'string' ? opts.fallbackText.trim() : ''
  if (hasExisting) {
    if (opts.force === true && fallbackText) {
      const content = buildFallbackNotes(code, marker, fallbackText)
      writeFileSafe(dirs.dir, filePath, content, fileName)
      return compiledResult(content, fileName, filePath, true, 'fallback', { draft: true })
    }
    // Preserved file: a human final note stays non-draft; a previously
    // auto-generated draft is still flagged as draft.
    return compiledResult(existing, fileName, filePath, false, 'existing', { draft: autoExisting })
  }
  if (fallbackText) {
    const content = buildFallbackNotes(code, marker, fallbackText)
    writeFileSafe(dirs.dir, filePath, content, fileName)
    return compiledResult(content, fileName, filePath, true, 'fallback', { draft: true })
  }
  return { content: '', fileName, updatedAt: null, written: false, source: 'empty', draft: false, warnings: [] }
}

/** True when a compile/release result is an auto draft rather than a human final note. */
export function isDraftVersionNotes(result) {
  if (!result || typeof result !== 'object') return false
  if (result.draft === true) return true
  return result.source === 'compiled' || result.source === 'fallback'
}

/**
 * Warning text for release flows that would otherwise ship an auto draft.
 * Returns '' for human final notes (source manual or a human-existing doc).
 * Pending wiring: finalizeVersionRelease should push this into `warnings` and
 * avoid calling an auto draft "已定稿" in its message.
 */
export function versionNotesDraftWarning(result) {
  if (!isDraftVersionNotes(result)) return ''
  const fileName = typeof result.fileName === 'string' && result.fileName ? result.fileName : '<version>.md'
  const source = result.source || 'compiled'
  return `版本说明 ${fileName} 是机械草稿（来源：${source}，禁止直接发布）：请按 docs/templates/version-notes-prompt.md v1.3 人工整篇重写，并用 ptask version compile <版本> --notes-file <定稿> 或 version release --notes-file 定稿。`
}

/* ------------------------------------------------------------ archiving */

function isoNowOption(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString()
  if (typeof value === 'string' && value.trim() && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString()
  }
  return new Date().toISOString()
}

function bytesOf(filePath) {
  try {
    return statSync(filePath).size
  } catch {
    return 0
  }
}

/**
 * Archive active milestone documents for one version into
 * `<archiveDir>/<version>/` and write `manifest.json`.
 *
 * Safe ordering per file: copy (or confirm an existing copy) → verify the
 * archive copy is byte-identical to the active file → only then delete the
 * active file. An already-present archive copy is never overwritten (the
 * original archived copy stays recoverable); when its content differs from the
 * active file the active file is still removed after the existing copy is
 * verified, and the conflict is recorded (`conflict:true` on the moved entry
 * and manifest entry). Re-running with no active files is idempotent: it
 * preserves existing copies/manifest and returns `moved: []`. Only
 * `<version>_M-*.md` files are touched; `<version>.md`, legacy `_T-` files and
 * other versions' files are never removed or modified.
 *
 * Returns `{ archivedAt, archiveDir, moved:[{milestoneCode,fileName,archivedAs,copied,conflict?}], manifestFile }`
 * where `archiveDir` and `manifestFile` are root-relative POSIX paths (null
 * when nothing was ever archived for this version).
 */
export function archiveMilestoneDocs(root, config, versionCode, options = {}) {
  const code = assertVersionCode(versionCode)
  const opts = options && typeof options === 'object' ? options : {}
  const dirs = resolveDirs(root, config)
  const pattern = milestoneDocPattern(code)
  const archiveVersionDir = path.join(dirs.archiveDir, code)
  const relArchiveDir = relativePosix(dirs.rootAbs, archiveVersionDir)
  const manifestPath = path.join(archiveVersionDir, 'manifest.json')
  const relManifest = relativePosix(dirs.rootAbs, manifestPath)

  const active = listMilestoneDocEntries(dirs.dir, pattern)
  if (active.length === 0) {
    // Idempotent path: keep existing copies and manifest byte-identical.
    if (!isDirectory(archiveVersionDir)) {
      return { archivedAt: null, archiveDir: relArchiveDir, moved: [], manifestFile: null }
    }
    const manifest = readManifest(archiveVersionDir, code)
    const manifestAt = manifestArchivedAt(manifest)
    const archivedFiles = readMilestoneDocs(archiveVersionDir, pattern, (entry, stat) =>
      manifestAt || isoOf(stat),
    )
    let archivedAt = manifestAt || null
    if (!archivedAt && archivedFiles.length) {
      const stamps = archivedFiles.map((item) => item.archivedAt).filter(Boolean).sort()
      archivedAt = stamps.length ? stamps[stamps.length - 1] : null
    }
    if (!archivedAt) archivedAt = statIsoOf(archiveVersionDir)
    return {
      archivedAt: archivedAt || null,
      archiveDir: relArchiveDir,
      moved: [],
      manifestFile: isFile(manifestPath) ? relManifest : null,
    }
  }

  const now = isoNowOption(opts.now)
  try {
    mkdirSync(archiveVersionDir, { recursive: true })
  } catch (error) {
    throw notesError('IO_ERROR', `创建归档目录失败（${relArchiveDir}）：${errorCodeOf(error)}`)
  }
  const previous = readManifest(archiveVersionDir, code)
  const previousFiles = manifestFilesOf(previous)
  const handled = new Map()
  const moved = []

  for (const entry of active) {
    const activePath = entry.path
    const targetPath = path.join(archiveVersionDir, entry.fileName)
    let existingCopy = isFile(targetPath)
    let copied = false
    let conflict = false
    if (existingCopy) {
      // Never overwrite an existing archive copy; record whether it differs.
      try {
        conflict = !readFileSync(activePath).equals(readFileSync(targetPath))
      } catch {
        conflict = true
      }
    } else {
      try {
        copyFileSync(activePath, targetPath, fsConstants.COPYFILE_EXCL)
      } catch (error) {
        if (error && error.code === 'EEXIST') {
          existingCopy = true
          try {
            conflict = !readFileSync(activePath).equals(readFileSync(targetPath))
          } catch {
            conflict = true
          }
        } else {
          throw notesError('IO_ERROR', `复制里程碑文档到归档失败（${entry.fileName}）：${errorCodeOf(error)}`)
        }
      }
      if (!existingCopy) {
        let verified = false
        try {
          const targetStat = statSync(targetPath)
          const activeStat = statSync(activePath)
          verified =
            targetStat.isFile() &&
            targetStat.size === activeStat.size &&
            readFileSync(targetPath).equals(readFileSync(activePath))
        } catch {
          verified = false
        }
        if (!verified) {
          try {
            unlinkSync(targetPath)
          } catch {
            /* remove partial copy best effort */
          }
          throw notesError('IO_ERROR', `归档副本校验失败，未删除活动里程碑文档（${entry.fileName}）`)
        }
        copied = true
      }
    }
    // The recoverable copy is confirmed on disk; now remove the active file.
    try {
      unlinkSync(activePath)
    } catch (error) {
      throw notesError('IO_ERROR', `已归档但删除活动里程碑文档失败（${entry.fileName}）：${errorCodeOf(error)}`)
    }
    const recorded = previousFiles.get(entry.fileName)
    const archivedAt =
      (existingCopy && recorded && typeof recorded.archivedAt === 'string' && recorded.archivedAt) ||
      (existingCopy ? statIsoOf(targetPath) : now) ||
      now
    handled.set(entry.fileName, { copied, conflict, archivedAt, now })
    const item = { milestoneCode: entry.milestoneCode, fileName: entry.fileName, archivedAs: entry.fileName, copied }
    if (conflict) item.conflict = true
    moved.push(item)
  }

  const manifestFiles = listMilestoneDocEntries(archiveVersionDir, pattern).map((entry) => {
    const done = handled.get(entry.fileName)
    const before = previousFiles.get(entry.fileName)
    const archivedAt =
      (done && done.archivedAt) ||
      (before && typeof before.archivedAt === 'string' && before.archivedAt) ||
      statIsoOf(entry.path) ||
      now
    const item = {
      milestoneCode: entry.milestoneCode,
      fileName: entry.fileName,
      archivedAs: entry.fileName,
      archivedAt,
      bytes: bytesOf(entry.path),
    }
    const conflict = done ? done.conflict : before && before.conflict === true
    if (conflict) item.conflict = true
    return item
  })
  const manifest = {
    version: code,
    archivedAt: now,
    notesFile: `${code}.md`,
    files: manifestFiles,
  }
  writeFileSafe(archiveVersionDir, manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'manifest.json')

  return { archivedAt: now, archiveDir: relArchiveDir, moved, manifestFile: relManifest }
}
