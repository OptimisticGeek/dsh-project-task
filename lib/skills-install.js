/**
 * One-click installation of the bundled skill as a link to the plugin source.
 *
 * The project target is always available. Agent targets appear only when the
 * agent's own directory exists in the user's home, so tools that are not
 * installed are never offered. A target is always a link to the plugin's
 * `skills/ptask-workflow` directory: a true symlink when the OS permits it,
 * otherwise an NTFS directory junction on Windows. Files are never copied or
 * hard-linked, so editing the source is visible through every target at once.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TodoError } from './model.js'

export const SKILL_NAME = 'ptask-workflow'
export const SKILL_SOURCE = path.resolve(fileURLToPath(new URL('../skills/', import.meta.url)), SKILL_NAME)

/**
 * Agent tools whose global skill directory follows `<home>/skills/<name>/SKILL.md`.
 * Detection uses the agent's own directory under the user's home, not the
 * skill directory, so an installed tool that has not installed the skill yet is
 * still offered. `home` may be nested (e.g. Pi's `.pi/agent`).
 */
export const SKILL_TOOLS = Object.freeze([
  { id: 'claude', label: 'Claude Code', home: '.claude' },
  { id: 'codex', label: 'Codex', home: '.codex' },
  { id: 'cursor', label: 'Cursor', home: '.cursor' },
  { id: 'windsurf', label: 'Windsurf', home: '.codeium/windsurf' },
  { id: 'kiro', label: 'Kiro', home: '.kiro' },
  { id: 'junie', label: 'Junie', home: '.junie' },
  { id: 'qoder', label: 'Qoder', home: '.qoder' },
  { id: 'qoder-cn', label: 'Qoder CN', home: '.qoder-cn' },
  { id: 'codebuddy', label: 'CodeBuddy', home: '.codebuddy' },
  { id: 'kilocode', label: 'Kilo Code', home: '.kilocode' },
  { id: 'openclaw', label: 'OpenClaw', home: '.openclaw' },
  { id: 'pi', label: 'Pi', home: '.pi/agent' },
  { id: 'factory', label: 'Factory', home: '.factory' },
  { id: 'workbuddy', label: 'WorkBuddy', home: '.workbuddy' },
  { id: 'zcode', label: 'ZCode', home: '.zcode' },
  { id: 'kimi-code', label: 'Kimi Code', home: '.kimi-code' },
  { id: 'trae', label: 'Trae', home: '.trae', note: '部分 Trae 版本需在 Settings → Rule & Skills → Skills 手动导入该目录' },
  { id: 'dsh', label: 'DSH', home: '.dsh' },
  { id: 'agents', label: '通用 agents 目录', home: '.agents' },
])

function isDirectory(value) {
  try {
    return fs.statSync(value).isDirectory()
  } catch {
    return false
  }
}

function normalizeHome(home) {
  return path.resolve(home || os.homedir())
}

function samePath(left, right) {
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function canonicalPath(value) {
  try {
    return fs.realpathSync(value)
  } catch {
    return path.resolve(value)
  }
}

function targetFor(root, home, id) {
  if (id === 'project') {
    return { id: 'project', label: '当前项目', path: path.join(root, '.agents', 'skills'), note: '', detected: true }
  }
  const tool = SKILL_TOOLS.find((entry) => entry.id === id)
  if (!tool) return null
  return {
    id: tool.id,
    label: tool.label,
    path: path.join(home, tool.home, 'skills'),
    note: tool.note || '',
    detected: isDirectory(path.join(home, tool.home)),
    homeDir: path.join(home, tool.home),
  }
}

/** Project target plus only the agent targets whose own directory exists. */
export function detectedSkillTargets({ root, home = os.homedir() } = {}) {
  const normalizedHome = normalizeHome(home)
  const visible = [{ id: 'project', label: '当前项目', path: path.join(root, '.agents', 'skills'), note: '', detected: true }]
  for (const tool of SKILL_TOOLS) {
    const target = targetFor(root, normalizedHome, tool.id)
    if (target && target.detected) visible.push({ id: target.id, label: target.label, path: target.path, note: target.note, detected: true })
  }
  return visible
}

/** Every regular file below a directory, as sorted relative POSIX paths. */
function listFiles(dir) {
  const files = []
  const walk = (current, relative) => {
    const entries = fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const absolute = path.join(current, entry.name)
      const next = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(absolute, next)
      else files.push(next)
    }
  }
  walk(dir, '')
  return files
}

/** True only when the target copy has exactly the source tree and bytes. */
function treeMatches(source, target) {
  try {
    const sourceFiles = listFiles(source)
    const targetFiles = listFiles(target)
    if (sourceFiles.length !== targetFiles.length) return false
    for (let index = 0; index < sourceFiles.length; index += 1) {
      if (sourceFiles[index] !== targetFiles[index]) return false
      const left = fs.readFileSync(path.join(source, sourceFiles[index]))
      const right = fs.readFileSync(path.join(target, targetFiles[index]))
      if (!left.equals(right)) return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * Classify the target entry.
 *
 * - missing: nothing installed yet
 * - linked: a symlink/junction resolving to the plugin source
 * - outdated: a copy or link with different content (version mismatch)
 * - copy: an identical real directory that is not a link yet
 * - relink: a link to somewhere else whose content already matches
 * - conflict: a non-directory entry we refuse to delete
 */
function inspectTarget(source, targetPath, sourceReal) {
  let existing = null
  try {
    existing = fs.lstatSync(targetPath)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  if (!existing) return { state: 'missing', versionMatch: null, existingKind: null, reason: null }
  if (existing.isSymbolicLink()) {
    let resolved = null
    try {
      resolved = fs.realpathSync(targetPath)
    } catch {
      resolved = null
    }
    if (resolved && samePath(resolved, sourceReal)) {
      return { state: 'linked', versionMatch: true, existingKind: 'link', reason: null }
    }
    let linkTarget = null
    try {
      linkTarget = fs.readlinkSync(targetPath)
    } catch {
      linkTarget = null
    }
    const versionMatch = treeMatches(source, targetPath)
    return versionMatch
      ? { state: 'relink', versionMatch: true, existingKind: 'link-elsewhere', linkTarget, reason: 'points-elsewhere' }
      : { state: 'outdated', versionMatch: false, existingKind: 'link-elsewhere', linkTarget, reason: 'version-mismatch' }
  }
  if (existing.isDirectory()) {
    return treeMatches(source, targetPath)
      ? { state: 'copy', versionMatch: true, existingKind: 'copy', reason: 'copy-not-link' }
      : { state: 'outdated', versionMatch: false, existingKind: 'copy', reason: 'version-mismatch' }
  }
  return { state: 'conflict', versionMatch: null, existingKind: 'file', reason: 'existing-path-is-not-a-directory' }
}

/** Current installation status for the visible targets only. */
export function skillStatus({ root, home = os.homedir(), source = SKILL_SOURCE } = {}) {
  const normalizedHome = normalizeHome(home)
  const sourceReal = canonicalPath(source)
  const targets = detectedSkillTargets({ root, home: normalizedHome }).map((target) => {
    const info = inspectTarget(source, path.join(target.path, SKILL_NAME), sourceReal)
    const entry = {
      id: target.id,
      label: target.label,
      path: target.path,
      note: target.note,
      detected: true,
      state: info.state,
      installed: info.state === 'linked',
      versionMatch: info.versionMatch,
    }
    if (info.reason) entry.reason = info.reason
    if (info.existingKind) entry.existingKind = info.existingKind
    if (info.linkTarget) entry.linkTarget = info.linkTarget
    return entry
  })
  return { skill: SKILL_NAME, source, targets }
}

function isSymlinkPrivilegeError(error) {
  return Boolean(error && ['EPERM', 'EACCES', 'UNKNOWN', 'ENOTSUP', 'EINVAL'].includes(error.code))
}

/**
 * Create a directory link at `targetPath` pointing at `source`.
 * Prefers a real symbolic link; on Windows without the symlink privilege falls
 * back to an NTFS directory junction. Never copies or hard-links files.
 */
function createSkillLink(source, targetPath) {
  if (process.platform !== 'win32') {
    fs.symlinkSync(source, targetPath, 'dir')
    return { linkType: 'symlink', fallbackReason: null }
  }
  try {
    fs.symlinkSync(source, targetPath, 'dir')
    return { linkType: 'symlink', fallbackReason: null }
  } catch (error) {
    if (!isSymlinkPrivilegeError(error)) throw error
    fs.symlinkSync(source, targetPath, 'junction')
    return { linkType: 'junction', fallbackReason: error.code || 'EPERM' }
  }
}

const LINK_NOTE = {
  symlink: '（符号链接）',
  junction: '（当前 Windows 无法创建符号链接，已按链接方案回退为 NTFS 目录联接 junction；非复制、非硬链接，源码修改立即生效）',
}

function previousLabel(state) {
  if (state === 'outdated') return '版本不一致的副本或链接'
  if (state === 'copy') return '内容相同的副本'
  if (state === 'relink') return '指向其他位置的链接'
  return '已有条目'
}

function tempLinkPath(parentDir) {
  return path.join(parentDir, `.${SKILL_NAME}.link-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
}

/** Create the link and install/update it at the target, replacing an existing entry. */
function placeLink(source, targetPath, existing) {
  const parentDir = path.dirname(targetPath)
  fs.mkdirSync(parentDir, { recursive: true })
  if (!existing) {
    const created = createSkillLink(source, targetPath)
    return created
  }
  const tempPath = tempLinkPath(parentDir)
  const created = createSkillLink(source, tempPath)
  try {
    if (existing.isSymbolicLink()) fs.unlinkSync(targetPath)
    else fs.rmSync(targetPath, { recursive: true, force: true })
    fs.renameSync(tempPath, targetPath)
  } catch (error) {
    try {
      fs.rmSync(tempPath, { recursive: true, force: true })
    } catch {
      /* best effort cleanup; the temporary link is not a copy */
    }
    throw error
  }
  return created
}

/** Install or update the bundled skill in one detected target as a link. */
export function installSkill({ root, home = os.homedir(), target = 'project', source = SKILL_SOURCE } = {}) {
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) {
    throw new TodoError('IO_ERROR', `内置 skill 源不存在：${source}`)
  }
  const normalizedHome = normalizeHome(home)
  const info = targetFor(root, normalizedHome, target)
  if (!info) throw new TodoError('INVALID', `未知的 skill 安装目标：${String(target)}`)
  if (target !== 'project' && !info.detected) {
    const tool = SKILL_TOOLS.find((entry) => entry.id === target)
    throw new TodoError('INVALID', `未检测到该 agent 的目录，不能安装：${info.label}（${path.join(normalizedHome, tool.home)} 不存在）`)
  }
  const targetPath = path.join(info.path, SKILL_NAME)
  const sourceReal = canonicalPath(source)
  const inspected = inspectTarget(source, targetPath, sourceReal)
  const base = {
    ok: true,
    action: 'skills_install',
    skill: SKILL_NAME,
    targetId: info.id,
    source,
    target: targetPath,
  }
  if (inspected.state === 'linked') {
    return {
      ...base,
      status: 'linked',
      previousState: 'linked',
      versionMatch: true,
      message: `已安装（链接已指向插件源码）：${targetPath} -> ${source}`,
    }
  }
  if (inspected.state === 'conflict') {
    return {
      ...base,
      status: 'skipped',
      reason: inspected.reason,
      previousState: 'conflict',
      message: `跳过：${targetPath} 已存在且不是目录或链接；未修改`,
    }
  }
  let existing = null
  if (inspected.state !== 'missing') {
    existing = fs.lstatSync(targetPath)
  }
  const created = placeLink(source, targetPath, existing)
  const note = LINK_NOTE[created.linkType] || ''
  if (inspected.state === 'missing') {
    return {
      ...base,
      status: 'installed',
      previousState: 'missing',
      linkType: created.linkType,
      fallbackReason: created.fallbackReason,
      message: `已安装：${targetPath} -> ${source}${note}`,
    }
  }
  return {
    ...base,
    status: 'updated',
    previousState: inspected.state,
    previousVersionMatch: inspected.versionMatch,
    linkType: created.linkType,
    fallbackReason: created.fallbackReason,
    message: `已更新（覆盖原有${previousLabel(inspected.state)}）：${targetPath} -> ${source}${note}`,
  }
}

/** One-click install/update into selected visible targets (default: every visible target). */
export function installSkills({ root, home = os.homedir(), targets, source = SKILL_SOURCE } = {}) {
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) {
    throw new TodoError('IO_ERROR', `内置 skill 源不存在：${source}`)
  }
  const normalizedHome = normalizeHome(home)
  const visible = detectedSkillTargets({ root, home: normalizedHome })
  const visibleIds = visible.map((target) => target.id)
  const requested = Array.isArray(targets) && targets.length ? [...new Set(targets.map(String))] : visibleIds
  const invalid = requested.filter((id) => !visibleIds.includes(id))
  if (invalid.length) throw new TodoError('INVALID', `未知或未检测到的 skill 安装目标：${invalid.join('、')}`)
  const results = requested.map((id) => {
    try {
      return installSkill({ root, home: normalizedHome, target: id, source })
    } catch (error) {
      const info = targetFor(root, normalizedHome, id)
      return {
        ok: false,
        action: 'skills_install',
        skill: SKILL_NAME,
        targetId: id,
        source,
        target: info ? path.join(info.path, SKILL_NAME) : null,
        status: 'failed',
        reason: error?.code || 'INSTALL_FAILED',
        message: error?.message || String(error),
      }
    }
  })
  const view = skillStatus({ root, home: normalizedHome, source })
  const complete = visibleIds.every((id) => view.targets.find((target) => target.id === id)?.state === 'linked')
  return { ok: true, action: 'skills_install', results, complete, view }
}
