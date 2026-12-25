/**
 * Cross-tool skill installation shared by `ptask skill …` and the
 * "Plugins → Tasks" configuration page. Each skill in {@link SKILLS} is linked
 * separately into each selected target's skills directory (a junction on
 * Windows, a directory symlink elsewhere). There is deliberately no copy or
 * hard-link mode: updating the plugin source must update every linked tool,
 * and a link failure is reported as an error. Installing is always an explicit
 * user action; no directory is modified on plugin load.
 */
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The installable skill catalog. `dir` is the repository-relative source
 * directory; `source` is the absolute directory links must resolve to.
 * @type {{ name: string, dir: string, source: string }[]}
 */
export const SKILLS = [
  {
    name: 'project-task-board',
    dir: 'skill/project-task-board/',
    source: fileURLToPath(new URL('../skill/project-task-board/', import.meta.url)),
  },
  {
    name: 'boss-communication',
    dir: 'skill/boss-communication/',
    source: fileURLToPath(new URL('../skill/boss-communication/', import.meta.url)),
  },
]

/** Backwards-compatible aliases for the primary (project-task-board) skill. */
export const SKILL_NAME = SKILLS[0].name
export const SKILL_SOURCE = SKILLS[0].source
/** Every installable skill name, in catalog order. */
export const SKILL_NAMES = SKILLS.map((skill) => skill.name)

/**
 * Tools whose skills directory this package can write. `home` is the tool's
 * directory under the user home; its existence marks the tool as installed.
 * `note` is shown in the Web panel when the tool needs a manual import step.
 * @type {{ name: string, label: string, home: string, note?: string }[]}
 */
export const SKILL_TOOLS = [
  { name: 'claude', label: 'Claude Code', home: '.claude' },
  { name: 'codex', label: 'Codex', home: '.codex' },
  { name: 'workbuddy', label: 'WorkBuddy', home: '.workbuddy' },
  { name: 'zcode', label: 'ZCode', home: '.zcode' },
  {
    name: 'trae',
    label: 'Trae',
    home: '.trae',
    note: '部分 Trae 版本需在 Settings → Rule & Skills → Skills 手动导入该目录',
  },
  { name: 'dsh', label: 'DSH', home: '.dsh' },
  { name: 'agents', label: '通用 agents 目录', home: '.agents' },
]

/** Every install target name, project first. */
export const SKILL_TARGETS = ['project', ...SKILL_TOOLS.map((tool) => tool.name)]

function skillError(message, code) {
  const error = new Error(message)
  error.code = code
  return error
}

function skillByName(name) {
  return SKILLS.find((skill) => skill.name === name) || null
}

/** Resolve a skill name/catalog entry (or an explicit source directory). */
function pickSkills(skills) {
  if (skills === undefined || skills === null) return SKILLS
  const wanted = typeof skills === 'string' ? [skills] : [...skills]
  const picked = []
  for (const item of wanted) {
    const name = typeof item === 'string' ? item : item && item.name
    const skill = skillByName(name)
    if (!skill) throw skillError(`未知技能：${name ?? String(item)}`, 'UNKNOWN_SKILL')
    if (!picked.includes(skill)) picked.push(skill)
  }
  return picked
}

/** Identify which skill a state/install call is about. */
function resolveSkill(target, reference) {
  if (reference === undefined || reference === null) {
    const inferred = skillByName(path.basename(path.resolve(String(target))))
    if (inferred) return inferred
    throw skillError(`无法从目标路径判断技能：${target}；请显式传入技能名`, 'UNKNOWN_SKILL')
  }
  if (typeof reference === 'string') {
    const known = skillByName(reference)
    if (known) return known
    if (path.isAbsolute(reference) || reference.includes('/') || reference.includes('\\')) {
      const source = path.resolve(reference)
      return { name: path.basename(source), dir: source, source }
    }
    throw skillError(`未知技能：${reference}`, 'UNKNOWN_SKILL')
  }
  if (reference && typeof reference === 'object') {
    const name = typeof reference.name === 'string' ? reference.name : ''
    if (typeof reference.source === 'string') {
      const known = name ? skillByName(name) : null
      if (known && path.resolve(reference.source) === path.resolve(known.source)) return known
      const source = path.resolve(reference.source)
      return { name: name || path.basename(source), dir: reference.dir || source, source }
    }
    if (name) {
      const known = skillByName(name)
      if (known) return known
      throw skillError(`未知技能：${name}`, 'UNKNOWN_SKILL')
    }
  }
  throw skillError(`无法识别技能：${String(reference)}`, 'UNKNOWN_SKILL')
}

/** Absolute skills directory for one target entry. */
function targetDir(root, home, name) {
  if (name === 'project') return path.join(root, '.agents', 'skills')
  const tool = SKILL_TOOLS.find((item) => item.name === name)
  return tool ? path.join(home, tool.home, 'skills') : null
}

/**
 * Absolute install path for every (target entry, skill) pair.
 * @param {string} root - project root for the `project` target.
 * @param {string} home - user home; defaults to the current one.
 * @param {string[]|object[]} [skills] - skill subset; defaults to every skill.
 * @returns {Record<string, Record<string, string>>} target name to skill name to directory.
 */
export function skillTargets(root, home = os.homedir(), skills = SKILLS) {
  const selected = pickSkills(skills)
  const map = {}
  for (const name of SKILL_TARGETS) {
    const base = targetDir(root, home, name)
    map[name] = {}
    for (const skill of selected) map[name][skill.name] = path.join(base, skill.name)
  }
  return map
}

function hashFile(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function hashTree(dir) {
  const parts = []
  const walk = (current, relative) => {
    // Compare by code point, not locale: the hash must not depend on the
    // machine's collation (macOS and Linux sort CJK/lowercase differently).
    const compareName = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    for (const entry of readdirSync(current, { withFileTypes: true }).sort(compareName)) {
      if (entry.name === '.DS_Store') continue
      const rel = relative ? `${relative}/${entry.name}` : entry.name
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) walk(absolute, rel)
      else if (entry.isFile()) parts.push(`${rel}:${hashFile(absolute)}`)
    }
  }
  walk(dir, '')
  return createHash('sha256').update(parts.join('\n')).digest('hex')
}

/** Frontmatter `name` of a skill copy, or '' when the file is not a skill. */
function declaredSkillName(body) {
  const front = body.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!front) return ''
  const name = front[1].match(/^name:\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*$/m)
  return name ? name[1] || name[2] || name[3] || '' : ''
}

/**
 * Inspect one skill link. A link is ours only when it resolves to this skill's
 * source. A real directory is a legacy copy/drift only when its content or its
 * declared skill name belongs to this skill; any other directory is foreign.
 * @param {string} target - install directory to inspect.
 * @param {string|object} [skill] - skill name or catalog entry; inferred from the target basename when omitted.
 * @returns {{ state: 'linked'|'copy'|'drift'|'foreign'|'missing' }} one state.
 */
export function skillState(target, skill) {
  const def = resolveSkill(target, skill)
  let stat
  try {
    stat = lstatSync(target)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { state: 'missing' }
    return { state: 'foreign' }
  }
  if (stat.isSymbolicLink()) {
    try {
      if (path.resolve(realpathSync(target)) === path.resolve(realpathSync(def.source))) return { state: 'linked' }
    } catch {
      /* broken or unreadable link */
    }
    return { state: 'foreign' }
  }
  if (!stat.isDirectory()) return { state: 'foreign' }
  try {
    if (hashTree(target) === hashTree(def.source)) return { state: 'copy' }
  } catch {
    /* fall through to ownership check */
  }
  // Only a real legacy copy of this skill may be auto-migrated to a link.
  // An unrelated directory reusing the folder name must stay protected by force.
  try {
    if (declaredSkillName(readFileSync(path.join(target, 'SKILL.md'), 'utf8')) === def.name) return { state: 'drift' }
  } catch {
    /* not our skill */
  }
  return { state: 'foreign' }
}

function optionsOf(skillOrOptions, maybeOptions) {
  if (
    skillOrOptions &&
    typeof skillOrOptions === 'object' &&
    maybeOptions === undefined &&
    !('name' in skillOrOptions) &&
    !('source' in skillOrOptions)
  ) {
    return { skill: undefined, options: skillOrOptions }
  }
  return { skill: skillOrOptions, options: maybeOptions || {} }
}

/**
 * Install one skill as a directory link to its catalog source.
 * Legacy copies/drifted copies are replaced automatically so a sync always
 * ends in a link; a foreign entry still requires `force`. Only the exact
 * target path is touched, never a sibling skill link in the same directory.
 * @param {string} target - directory link to create.
 * @param {string|object} [skill] - skill name or catalog entry; inferred from the target basename when omitted.
 * @param {object} [options] - `force` replaces a foreign entry.
 * @returns {'linked'} how it landed.
 */
export function installSkill(target, skill, options) {
  const parsed = optionsOf(skill, options)
  const def = resolveSkill(target, parsed.skill)
  const opts = parsed.options
  if (!existsSync(def.source)) {
    throw skillError(`技能源码不存在：${def.source}`, 'NOT_FOUND')
  }
  const current = skillState(target, def)
  if (current.state === 'linked') return 'linked'
  if (current.state === 'foreign' && !opts.force) {
    throw skillError(`目标已存在且不是技能 ${def.name}：${target}；使用 force 覆盖`, 'CONFLICT')
  }
  mkdirSync(path.dirname(target), { recursive: true })
  if (current.state !== 'missing') rmSync(target, { recursive: true, force: true })
  try {
    // Windows directory junction is a soft reparse-point link and needs no admin
    // rights. On other platforms use a normal directory symbolic link.
    symlinkSync(def.source, target, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (cause) {
    throw skillError(`无法为技能创建软链接：${target} → ${def.source}：${cause.message}`, 'LINK_FAILED')
  }
  if (skillState(target, def).state !== 'linked') {
    throw skillError(`软链接创建后未指向技能源码：${target} → ${def.source}`, 'LINK_FAILED')
  }
  return 'linked'
}

/**
 * Status rows per target entry. Each row carries one result per skill under
 * `skills`, including whether the owning tool is installed.
 * @param {string} root - project root for the `project` target.
 * @param {string} home - user home.
 * @param {string[]} [names] - subset of targets; defaults to all.
 * @param {object} [options] - `skills` selects a skill subset.
 * @returns {object[]} rows with name, path, state, detected, label, note, skills.
 */
export function skillStatus(root, home = os.homedir(), names = SKILL_TARGETS, options = {}) {
  const selected = pickSkills(options.skills)
  const map = skillTargets(root, home, selected)
  const rows = []
  for (const name of names) {
    const tool = SKILL_TOOLS.find((item) => item.name === name)
    const base = targetDir(root, home, name)
    if (!base || !map[name]) {
      rows.push({ name, label: tool ? tool.label : name, path: '', state: 'invalid', detected: false, note: '', skills: [] })
      continue
    }
    const skills = selected.map((skill) => {
      const target = map[name][skill.name]
      return { name: skill.name, path: target, state: skillState(target, skill).state }
    })
    const states = skills.map((item) => item.state)
    const aggregate =
      skills.length && states.every((state) => state === 'linked')
        ? 'linked'
        : states.some((state) => state !== 'missing')
          ? 'partial'
          : 'missing'
    rows.push({
      name,
      label: name === 'project' ? '当前项目' : tool ? tool.label : name,
      path: base,
      state: aggregate,
      detected: name === 'project' ? true : Boolean(tool && existsSync(path.join(home, tool.home))),
      note: tool?.note || '',
      skills,
    })
  }
  return rows
}

/**
 * First-run signal for the Web panel: nothing installed yet, but at least one
 * tool is present on this machine.
 * @param {object[]} rows - {@link skillStatus} rows.
 * @returns {boolean} whether to offer the one-click install.
 */
export function isFirstRun(rows) {
  const installed = rows.some((row) =>
    Array.isArray(row.skills) ? row.skills.some((item) => item.state === 'linked') : row.state === 'linked',
  )
  const detected = rows.some((row) => row.name !== 'project' && row.detected)
  return !installed && detected
}

/**
 * Install every selected skill into several targets, keeping one failure from
 * blocking the rest. Results are one row per (target, skill) pair.
 * @param {string} root - project root.
 * @param {string} home - user home.
 * @param {string[]} names - target names to install.
 * @param {object} [options] - `force`; `skills` selects a skill subset.
 * @returns {{ name: string, target: string, skill: string, path: string, state: string, error?: string, code?: string }[]} per-skill results.
 */
export function installSkills(root, home, names, options = {}) {
  const selected = pickSkills(options.skills)
  const map = skillTargets(root, home, selected)
  const results = []
  for (const name of names) {
    for (const skill of selected) {
      const target = map[name]?.[skill.name]
      if (!target) {
        results.push({ name, target: name, skill: skill.name, path: '', state: 'invalid', error: `未知技能目标：${name}` })
        continue
      }
      try {
        results.push({ name, target: name, skill: skill.name, path: target, state: installSkill(target, skill, options) })
      } catch (error) {
        results.push({
          name,
          target: name,
          skill: skill.name,
          path: target,
          state: error.code === 'CONFLICT' ? 'conflict' : 'failed',
          error: error.message,
          code: error.code || 'FAILED',
        })
      }
    }
  }
  return results
}

/**
 * Remove selected skills from several targets. Only a link that resolves to
 * this plugin's matching skill source is owned; copies, drift, foreign entries
 * and links to another skill are left untouched. Results are one row per
 * (target, skill) pair.
 * @param {string} root - project root.
 * @param {string} home - user home.
 * @param {string[]} names - target names.
 * @param {object} [options] - `skills` selects a skill subset.
 * @returns {{ name: string, target: string, skill: string, path: string, removed: boolean, state?: string, error?: string }[]} per-skill results.
 */
export function removeSkills(root, home, names, options = {}) {
  const selected = pickSkills(options.skills)
  const map = skillTargets(root, home, selected)
  const results = []
  for (const name of names) {
    for (const skill of selected) {
      const target = map[name]?.[skill.name]
      if (!target) {
        results.push({ name, target: name, skill: skill.name, path: '', removed: false, state: 'invalid' })
        continue
      }
      const current = skillState(target, skill).state
      if (current !== 'linked') {
        results.push({ name, target: name, skill: skill.name, path: target, removed: false, state: current })
        continue
      }
      try {
        rmSync(target, { recursive: true, force: true })
        results.push({ name, target: name, skill: skill.name, path: target, removed: true })
      } catch (error) {
        results.push({ name, target: name, skill: skill.name, path: target, removed: false, state: 'failed', error: error.message })
      }
    }
  }
  return results
}
