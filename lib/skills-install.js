/**
 * One-click installation of bundled skills into a project.
 *
 * Only creates symlinks (Windows junctions) that point at this package's
 * skills/ source. Existing real directories or links to other locations are
 * never overwritten or removed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TodoError } from './model.js'

export const SKILL_NAME = 'ptask-workflow'
export const SKILL_SOURCE = path.resolve(fileURLToPath(new URL('../skills/', import.meta.url)), SKILL_NAME)

function isSamePath(left, right) {
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Install the bundled skill into `<root>/.agents/skills/<skill>` by symlink. */
export function installSkill({ root }) {
  const source = SKILL_SOURCE
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) {
    throw new TodoError('IO_ERROR', `内置 skill 源不存在：${source}`)
  }
  const targetDir = path.join(root, '.agents', 'skills')
  const target = path.join(targetDir, SKILL_NAME)
  let existing = null
  try {
    existing = fs.lstatSync(target)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  if (existing) {
    if (existing.isSymbolicLink()) {
      let resolved = null
      try {
        resolved = fs.realpathSync(target)
      } catch {
        resolved = null
      }
      if (resolved && isSamePath(resolved, fs.realpathSync(source))) {
        return {
          ok: true,
          action: 'skills_install',
          skill: SKILL_NAME,
          source,
          target,
          status: 'linked',
          message: `已安装：${target} -> ${source}`,
        }
      }
      return {
        ok: true,
        action: 'skills_install',
        skill: SKILL_NAME,
        source,
        target,
        status: 'skipped',
        reason: 'existing-link-points-elsewhere',
        message: `跳过：${target} 已存在且指向其他位置；未修改该链接`,
      }
    }
    return {
      ok: true,
      action: 'skills_install',
      skill: SKILL_NAME,
      source,
      target,
      status: 'skipped',
      reason: 'existing-path-is-not-a-link',
      message: `跳过：${target} 已存在（非本插件链接，可能是用户副本）；未覆盖`,
    }
  }
  fs.mkdirSync(targetDir, { recursive: true })
  fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
  return {
    ok: true,
    action: 'skills_install',
    skill: SKILL_NAME,
    source,
    target,
    status: 'installed',
    message: `已安装：${target} -> ${source}`,
  }
}
