/**
 * One-click installation of the bundled skill.
 *
 * The project target is always available. Agent targets are shown only when
 * their home directory exists on this machine; installing never overwrites a
 * user copy or a link that points elsewhere.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TodoError } from './model.js'

export const SKILL_NAME = 'ptask-workflow'
export const SKILL_SOURCE = path.resolve(fileURLToPath(new URL('../skills/', import.meta.url)), SKILL_NAME)

/** Agent tools whose skill directory can be linked. Detection uses the home dir. */
export const SKILL_TOOLS = Object.freeze([
  { id: 'claude', label: 'Claude Code', home: '.claude' },
  { id: 'codex', label: 'Codex', home: '.codex' },
  { id: 'cursor', label: 'Cursor', home: '.cursor' },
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

/** Project target plus only the agent targets whose home directory exists. */
export function detectedSkillTargets({ root, home = os.homedir() } = {}) {
  const normalizedHome = normalizeHome(home)
  const visible = [{ id: 'project', label: '当前项目', path: path.join(root, '.agents', 'skills'), note: '', detected: true }]
  for (const tool of SKILL_TOOLS) {
    const target = targetFor(root, normalizedHome, tool.id)
    if (target && target.detected) visible.push({ id: target.id, label: target.label, path: target.path, note: target.note, detected: true })
  }
  return visible
}

function inspectTarget(source, targetPath) {
  let existing = null
  try {
    existing = fs.lstatSync(targetPath)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  if (!existing) return { state: 'missing', reason: null }
  if (existing.isSymbolicLink()) {
    let resolved = null
    try {
      resolved = fs.realpathSync(targetPath)
    } catch {
      resolved = null
    }
    if (resolved && samePath(resolved, fs.realpathSync(source))) return { state: 'linked', reason: null }
    return { state: 'conflict', reason: 'existing-link-points-elsewhere' }
  }
  return { state: 'conflict', reason: 'existing-path-is-not-a-link' }
}

/** Current installation status for the visible targets only. */
export function skillStatus({ root, home = os.homedir() } = {}) {
  const targets = detectedSkillTargets({ root, home }).map((target) => {
    const info = inspectTarget(SKILL_SOURCE, path.join(target.path, SKILL_NAME))
    return {
      id: target.id,
      label: target.label,
      path: target.path,
      note: target.note,
      detected: true,
      state: info.state,
      installed: info.state === 'linked',
    }
  })
  return { skill: SKILL_NAME, source: SKILL_SOURCE, targets }
}

/** Install the bundled skill into one detected target by symlink/junction. */
export function installSkill({ root, home = os.homedir(), target = 'project' } = {}) {
  const source = SKILL_SOURCE
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) {
    throw new TodoError('IO_ERROR', `内置 skill 源不存在：${source}`)
  }
  const normalizedHome = normalizeHome(home)
  const info = targetFor(root, normalizedHome, target)
  if (!info) throw new TodoError('INVALID', `未知的 skill 安装目标：${String(target)}`)
  if (target !== 'project' && !info.detected) {
    throw new TodoError('INVALID', `未检测到该 agent 的目录，不能安装：${info.label}（${path.join(normalizedHome, SKILL_TOOLS.find((entry) => entry.id === target).home)} 不存在）`)
  }
  const targetPath = path.join(info.path, SKILL_NAME)
  const inspected = inspectTarget(source, targetPath)
  if (inspected.state === 'linked') {
    return {
      ok: true,
      action: 'skills_install',
      skill: SKILL_NAME,
      targetId: info.id,
      source,
      target: targetPath,
      status: 'linked',
      message: `已安装：${targetPath} -> ${source}`,
    }
  }
  if (inspected.state === 'conflict') {
    const message = inspected.reason === 'existing-link-points-elsewhere'
      ? `跳过：${targetPath} 已存在且指向其他位置；未修改该链接`
      : `跳过：${targetPath} 已存在（非本插件链接，可能是用户副本）；未覆盖`
    return {
      ok: true,
      action: 'skills_install',
      skill: SKILL_NAME,
      targetId: info.id,
      source,
      target: targetPath,
      status: 'skipped',
      reason: inspected.reason,
      message,
    }
  }
  fs.mkdirSync(info.path, { recursive: true })
  fs.symlinkSync(source, targetPath, process.platform === 'win32' ? 'junction' : 'dir')
  return {
    ok: true,
    action: 'skills_install',
    skill: SKILL_NAME,
    targetId: info.id,
    source,
    target: targetPath,
    status: 'installed',
    message: `已安装：${targetPath} -> ${source}`,
  }
}

/** One-click install into selected visible targets (default: every visible target). */
export function installSkills({ root, home = os.homedir(), targets } = {}) {
  const normalizedHome = normalizeHome(home)
  const visible = detectedSkillTargets({ root, home: normalizedHome })
  const visibleIds = visible.map((target) => target.id)
  const requested = Array.isArray(targets) && targets.length ? [...new Set(targets.map(String))] : visibleIds
  const invalid = requested.filter((id) => !visibleIds.includes(id))
  if (invalid.length) throw new TodoError('INVALID', `未知或未检测到的 skill 安装目标：${invalid.join('、')}`)
  const results = requested.map((id) => installSkill({ root, home: normalizedHome, target: id }))
  const view = skillStatus({ root, home: normalizedHome })
  const complete = visibleIds.every((id) => view.targets.find((target) => target.id === id)?.state === 'linked')
  return { ok: true, action: 'skills_install', results, complete, view }
}
