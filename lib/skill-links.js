/**
 * Safe cleanup of skill links left by pre-0.5 versions.
 *
 * Skills are removed permanently. We only ever remove a symlink/junction that
 * resolves to this plugin's old `skill/<name>` source; user copies, foreign
 * links and ordinary directories are reported and left untouched.
 */
import { existsSync, lstatSync, readlinkSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const LEGACY_SKILL_NAMES = ['project-task-board', 'boss-communication']

const TOOL_HOMES = ['.claude', '.codex', '.workbuddy', '.zcode', '.trae', '.dsh', '.agents']
const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url))

function samePath(left, right) {
  const a = path.resolve(String(left || ''))
  const b = path.resolve(String(right || ''))
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function legacySource(name) {
  return path.join(PLUGIN_ROOT, 'skill', name)
}

function isLegacyTarget(linkPath, name) {
  let target
  try {
    target = readlinkSync(linkPath)
  } catch {
    return false
  }
  const resolved = path.resolve(path.dirname(linkPath), target)
  if (samePath(resolved, legacySource(name))) return true
  // A plugin installed elsewhere may have left an absolute link into its own
  // old checkout; only accept the distinctive package directory + skill path.
  const normalized = resolved.replace(/\\/g, '/').replace(/\/+$/, '')
  return new RegExp(`/(?:dsh-project-todo|dsh-project-task)/skill/${name}$`, 'i').test(normalized)
}

export function legacySkillLinkTargets({ root, home = os.homedir() } = {}) {
  const dirs = TOOL_HOMES.map((toolHome) => ({ name: toolHome.replace(/^\./, ''), dir: path.join(home, toolHome, 'skills') }))
  if (root) dirs.unshift({ name: 'project', dir: path.join(root, '.agents', 'skills') })
  return dirs.flatMap((target) => LEGACY_SKILL_NAMES.map((skill) => ({ target: target.name, skill, path: path.join(target.dir, skill) })))
}

/**
 * Inspect (and with repair=true, remove) legacy skill links.
 * @returns {{ checked: number, links: {path: string, target: string, skill: string}[], removed: {path: string, target: string, skill: string}[], copies: {path: string, skill: string}[], foreign: {path: string, skill: string}[] }}
 */
export function cleanupLegacySkillLinks({ root, home = os.homedir(), repair = false } = {}) {
  const result = { checked: 0, links: [], removed: [], copies: [], foreign: [] }
  for (const entry of legacySkillLinkTargets({ root, home })) {
    if (!existsSync(entry.path)) continue
    result.checked += 1
    let stat
    try {
      stat = lstatSync(entry.path)
    } catch {
      continue
    }
    if (stat.isSymbolicLink()) {
      if (!isLegacyTarget(entry.path, entry.skill)) {
        result.foreign.push({ path: entry.path, skill: entry.skill })
        continue
      }
      const link = { path: entry.path, target: legacySource(entry.skill), skill: entry.skill }
      result.links.push(link)
      if (repair) {
        try {
          rmSync(entry.path, { recursive: true, force: true })
          result.removed.push(link)
        } catch (error) {
          result.copies.push({ path: entry.path, skill: entry.skill, error: error.message })
        }
      }
    } else {
      // User copies and same-name directories are never removed automatically.
      result.copies.push({ path: entry.path, skill: entry.skill })
    }
  }
  return result
}
