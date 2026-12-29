/**
 * Version naming rules and project-level versioning configuration.
 *
 * Default format: v{x.y.z} (v0.1.0, v0.2.0, ...). The version code IS the
 * release number. A project can override the format in docs/ptask/config.json
 * under `versioning`:
 *
 *   {
 *     "versioning": {
 *       "format": "v{x.y.z}",          // preset or template; default v{x.y.z}
 *       "pattern": "^release-\\d+$",   // optional custom regex (wins over format)
 *       "autoIncrement": "minor",      // major | minor | patch (candidate order / suggestion mode)
 *       "initial": "v0.1.0",           // first proposed code when the project has no version yet
 *       "notesDir": "docs/versions",
 *       "archiveDir": "docs/versions/archive",
 *       "notesPrompt": "docs/templates/version-notes-prompt.md"
 *     }
 *   }
 *
 * Version numbers are ALWAYS chosen by the user (boss decision 2026-12-29):
 * `version create` requires an explicit code and never auto-creates a
 * version. `suggestVersionCodes` only proposes candidates with reasons so an
 * agent can ask the user which number to use. Formats whose next number cannot
 * be derived (custom regex patterns) yield no candidates — the user must type
 * the code directly.
 */

export const DEFAULT_FORMAT = 'v{x.y.z}'
export const DEFAULT_AUTO_INCREMENT = 'minor'
export const DEFAULT_INITIAL = 'v0.1.0'
export const DEFAULT_NOTES_DIR = 'docs/versions'
export const DEFAULT_ARCHIVE_DIR = 'docs/versions/archive'
export const DEFAULT_NOTES_PROMPT = 'docs/templates/version-notes-prompt.md'
export const BASELINE_VERSION = 'v0.1.0'
export const VERSION_CODE_MAX = 64
export const AUTO_INCREMENT_MODES = ['major', 'minor', 'patch']

/** Preset templates -> anchored regex and the numeric candidate shape. */
export const VERSION_PRESETS = Object.freeze({
  'v{x.y.z}': { pattern: '^v(\\d+)\\.(\\d+)\\.(\\d+)$', shape: 'xyz', initial: 'v0.1.0' },
  'v{x.y}': { pattern: '^v(\\d+)\\.(\\d+)$', shape: 'xy', initial: 'v0.1' },
})

/** Safe code shape shared by persistence and filenames. */
const SAFE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const LEGACY_TWO_PART_RE = /^v\d+\.\d+$/

function asText(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

/** Build an anchored regex from a template like `v{x.y.z}` or `v{major}.{minor}`. */
function templateToPattern(template) {
  const preset = VERSION_PRESETS[template]
  if (preset) return preset.pattern
  const tokens = ['x', 'y', 'z', 'major', 'minor', 'patch']
  let source = ''
  let i = 0
  while (i < template.length) {
    const char = template[i]
    if (char === '{') {
      const end = template.indexOf('}', i)
      if (end > i) {
        const name = template.slice(i + 1, end).trim()
        if (tokens.includes(name)) {
          source += '(\\d+)'
          i = end + 1
          continue
        }
      }
    }
    source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    i += 1
  }
  return `^${source}$`
}

/** Validate + normalize the `versioning` config node. Throws plain Error on bad config. */
export function normalizeVersioningConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const format = asText(source.format, DEFAULT_FORMAT)
  const patternRaw = asText(source.pattern, '')
  const customPattern = patternRaw || (!VERSION_PRESETS[format] && format.includes('{') ? templateToPattern(format) : VERSION_PRESETS[format]?.pattern || '')
  if (!customPattern) {
    throw new Error(`未知的 versioning.format：${format}（内置 v{x.y.z} / v{x.y}，其他格式请同时配置 versioning.pattern 正则）`)
  }
  try {
    void new RegExp(customPattern)
  } catch (error) {
    throw new Error(`versioning.pattern 不是合法正则：${error.message}`)
  }
  const autoIncrement = asText(source.autoIncrement, DEFAULT_AUTO_INCREMENT)
  if (!AUTO_INCREMENT_MODES.includes(autoIncrement)) {
    throw new Error(`versioning.autoIncrement 只能是 ${AUTO_INCREMENT_MODES.join('/')}`)
  }
  const preset = VERSION_PRESETS[format]
  const initial = asText(source.initial, preset ? preset.initial : '')
  const notesDir = asText(source.notesDir, DEFAULT_NOTES_DIR).replace(/\\/g, '/').replace(/\/+$/, '')
  const effectiveNotesDir = notesDir || DEFAULT_NOTES_DIR
  // When only notesDir is overridden, the archive lives under that directory
  // by default; an explicit archiveDir still wins.
  const archiveDir = asText(source.archiveDir, `${effectiveNotesDir}/archive`).replace(/\\/g, '/').replace(/\/+$/, '')
  // Configurable version-notes generation prompt: a project-relative file
  // path (rejects absolute paths, drive letters and traversal).
  const notesPromptRaw = asText(source.notesPrompt, DEFAULT_NOTES_PROMPT).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (
    !notesPromptRaw ||
    notesPromptRaw.startsWith('/') ||
    /^[A-Za-z]:/.test(notesPromptRaw) ||
    notesPromptRaw.split('/').includes('..') ||
    notesPromptRaw.split('/').some((segment) => !segment || segment === '.')
  ) {
    throw new Error('versioning.notesPrompt 必须是项目内相对文件路径（不能是绝对路径、盘符或包含 ..）')
  }
  return {
    format,
    pattern: customPattern,
    autoIncrement,
    initial,
    notesDir: effectiveNotesDir,
    archiveDir: archiveDir || `${effectiveNotesDir}/archive`,
    notesPrompt: notesPromptRaw,
  }
}

/** Compile the effective pattern for a normalized or raw config. */
export function versionCodePattern(config) {
  const versioning = config && config.versioning
  if (versioning && typeof versioning.pattern === 'string' && versioning.pattern.trim()) {
    try {
      return new RegExp(versioning.pattern.trim())
    } catch {
      /* fall through to default */
    }
  }
  return new RegExp(VERSION_PRESETS[DEFAULT_FORMAT].pattern)
}

/** Shape of the configured format: xyz | xy | custom | template. */
function shapeOf(config) {
  const versioning = config && config.versioning
  if (!versioning) return 'xyz'
  const format = asText(versioning.format, DEFAULT_FORMAT)
  const preset = VERSION_PRESETS[format]
  if (typeof versioning.pattern === 'string' && versioning.pattern.trim()) {
    if (preset && versioning.pattern.trim() === preset.pattern) return preset.shape
    return 'custom'
  }
  if (preset) return preset.shape
  return format.includes('{') ? 'template' : 'custom'
}

/** True when the code is safe as an identifier/filename fragment (no traversal). */
export function isSafeVersionCode(code) {
  const text = String(code == null ? '' : code).trim()
  return text.length > 0 && text.length <= VERSION_CODE_MAX && SAFE_CODE_RE.test(text) && !text.includes('..')
}

/** True when the code matches the project's configured version format. */
export function isValidVersionCode(code, config) {
  const text = String(code == null ? '' : code).trim()
  if (!isSafeVersionCode(text)) return false
  return versionCodePattern(config).test(text)
}

/** True only for the default built-in `v<major>.<minor>` legacy shape (read compatibility). */
export function isLegacyTwoPartCode(code) {
  return LEGACY_TWO_PART_RE.test(String(code || ''))
}

/**
 * Normalize user-supplied code casing: built-in presets are lowercase; a custom
 * regex pattern preserves the user's casing as written.
 */
export function normalizeVersionCode(code, config) {
  const text = String(code == null ? '' : code).trim()
  return shapeOf(config) === 'custom' ? text : text.toLowerCase()
}

/** Human-readable format description for error messages. */
export function describeVersionFormat(config) {
  const versioning = config && config.versioning
  if (shapeOf(config) === 'custom') {
    return `项目自定义格式（正则 ${versioning.pattern}）`
  }
  if (shapeOf(config) === 'xy') {
    return 'v<主版本>.<次版本>（如 v0.1、v1.0）'
  }
  return 'v<主版本>.<次版本>.<修订>（如 v0.1.0、v0.2.0；v{x.y.z}）'
}

function numbersOf(code, shape, pattern) {
  const match = pattern.exec(code)
  if (!match) return null
  const groups = match.slice(1).map((value) => Number(value))
  if (groups.some((value) => !Number.isFinite(value))) return null
  if (shape === 'xyz' || shape === 'template') return { x: groups[0] || 0, y: groups[1] || 0, z: groups[2] || 0 }
  if (shape === 'xy') return { x: groups[0] || 0, y: groups[1] || 0, z: 0 }
  return null
}

/**
 * Compute the next code of the configured series. This is a SUGGESTION helper
 * only — `version create` must not call it to fill in a missing code (the user
 * confirms every version number). Returns null when the configured format has
 * no derivable next number (custom regex patterns / templates).
 */
export function nextVersionCode(versions, config) {
  const versioning = config && config.versioning ? config.versioning : normalizeVersioningConfig(null)
  const pattern = versionCodePattern(config)
  const shape = shapeOf(config)
  if (shape === 'template') return null
  if (shape === 'custom') return null
  let best = null
  for (const entry of versions || []) {
    const code = typeof entry === 'string' ? entry : entry && entry.code
    if (typeof code !== 'string') continue
    const numbers = numbersOf(code, shape, pattern)
    if (!numbers) continue
    if (!best || numbers.x > best.x || (numbers.x === best.x && numbers.y > best.y) || (numbers.x === best.x && numbers.y === best.y && numbers.z > best.z)) {
      best = numbers
    }
  }
  const mode = versioning.autoIncrement || DEFAULT_AUTO_INCREMENT
  if (!best) {
    const initial = versioning.initial || (shape === 'xy' ? 'v0.1' : DEFAULT_INITIAL)
    return pattern.test(initial) ? initial : null
  }
  if (shape === 'xy') {
    return `v${best.x}.${best.y + 1}`
  }
  if (mode === 'major') return `v${best.x + 1}.0.0`
  if (mode === 'patch') return `v${best.x}.${best.y}.${best.z + 1}`
  return `v${best.x}.${best.y + 1}.0`
}

function withAutoIncrement(config, mode) {
  const base = config && config.versioning ? config.versioning : {}
  return { ...(config || {}), versioning: { ...base, autoIncrement: mode } }
}

/**
 * Candidate version codes to present to the user before creating a version.
 * Pure computation: never mutates anything and never creates a version. The
 * caller (agent/CLI) must ask the user to choose one, then pass that explicit
 * code to `version create`.
 */
export function suggestVersionCodes(versions, config) {
  const list = Array.isArray(versions) ? versions : []
  const shape = shapeOf(config)
  const pattern = versionCodePattern(config)
  if (shape === 'custom' || shape === 'template') return []
  const versioning = config && config.versioning ? config.versioning : normalizeVersioningConfig(null)
  let best = null
  for (const entry of list) {
    const code = typeof entry === 'string' ? entry : entry && entry.code
    if (typeof code !== 'string') continue
    const numbers = numbersOf(code, shape, pattern)
    if (!numbers) continue
    if (!best || numbers.x > best.x || (numbers.x === best.x && numbers.y > best.y) || (numbers.x === best.x && numbers.y === best.y && numbers.z > best.z)) {
      best = numbers
    }
  }
  const current = best ? (shape === 'xy' ? `v${best.x}.${best.y}` : `v${best.x}.${best.y}.${best.z}`) : null
  const candidates = []
  const seen = new Set()
  const add = (kind, reason) => {
    // An empty project has no "highest version" to bump, so nextVersionCode
    // returns the initial v0.1.0 for every mode. Offer v1.0.0 as the distinct
    // major alternative in that case.
    const code = !current && kind === 'major' && shape === 'xyz'
      ? 'v1.0.0'
      : nextVersionCode(list, withAutoIncrement(config, kind))
    if (!code || seen.has(code) || !pattern.test(code) || list.some((entry) => (typeof entry === 'string' ? entry : entry && entry.code) === code)) return
    seen.add(code)
    candidates.push({ code, kind, reason })
  }
  if (shape === 'xy') {
    add('minor', current ? `次版本递增：${current} → 下一个（${current} 之后）；当前格式只有两段，是否采用由用户确认` : '项目首个版本候选（v0.1 起）；是否采用由用户确认')
    return candidates
  }
  const preferred = versioning.autoIncrement || DEFAULT_AUTO_INCREMENT
  const modes = [preferred, ...['minor', 'patch', 'major'].filter((mode) => mode !== preferred)]
  for (const mode of modes) {
    if (mode === 'minor') {
      add('minor', current ? `次版本递增：${current} → 下一个次版本，适合作为下一批功能或改动的迭代版本` : '以 v0.1.0 作为项目首个版本；如首个发版就用它')
    } else if (mode === 'patch') {
      add('patch', current ? `修订版本递增：${current} → 下一个修订号，只适合小范围修复/补丁发版` : '首个版本的修订号候选；没有历史版本时通常不选')
    } else if (mode === 'major') {
      add('major', current ? `主版本递增：${current} → 下一个主版本，适合有破坏性变更或重大里程碑` : '以 v1.0.0 作为项目首个版本；适合直接进入稳定大版本')
    }
  }
  return candidates
}

/** True for values that look like an explicit release-style tag (kept in version.js). */
export function isBaselineCode(code) {
  return String(code || '').trim().toLowerCase() === BASELINE_VERSION
}
