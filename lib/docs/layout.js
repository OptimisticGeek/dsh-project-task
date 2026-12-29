/**
 * Layout of the file-backed ptask source of truth.
 *
 *   docs/ptask/
 *     _pool/default/                version-less demand pool (milestone `default`)
 *       info.md
 *       T-0123.md
 *     <version>/info.md
 *     <version>/<M-xxxx>/info.md
 *     <version>/<M-xxxx>/T-xxxx.md
 *
 * Identity comes from the file name / folder name (`id` in frontmatter must
 * match); placement (which version and milestone a task belongs to) comes from
 * the path only. Everything outside the whitelist is ignored by the sync
 * engine (config.json, BOSS-INBOX.md, temp files, loose notes, ...).
 */
import path from 'node:path'
import { isValidVersionCode, normalizeVersioningConfig } from '../versioning.js'

export const DOCS_DIR = 'docs/ptask'

const TASK_ID_RE = /^T-\d{4,}$/
const MILESTONE_ID_RE = /^M-\d{4,}$/
const TASK_FILE_RE = /^(T-\d{4,})\.md$/
const BARE_TASK_FILE_RE = /^T-\d{4,}$/

export function isTaskId(id) {
  return typeof id === 'string' && TASK_ID_RE.test(id)
}

export function isMilestoneId(id) {
  return id === 'default' || (typeof id === 'string' && MILESTONE_ID_RE.test(id))
}

export function isVersionId(id) {
  return typeof id === 'string' && id.length > 0 && !id.startsWith('_') && !id.startsWith('.') && isValidVersionCode(id, { versioning: normalizeVersioningConfig(null) })
}

/** Config used when a caller did not pass project config. */
function defaultConfig() {
  return { versioning: normalizeVersioningConfig(null) }
}

/** Convert a path (either repo-relative, docs-relative or absolute inside root) to docs-relative POSIX. */
export function toDocsRelative(input, root) {
  let text = String(input == null ? '' : input).replace(/\\/g, '/').trim()
  if (!text) return ''
  if (root && path.isAbsolute(String(input))) {
    const absRoot = path.resolve(root).replace(/\\/g, '/').replace(/\/+$/, '')
    const abs = path.resolve(String(input)).replace(/\\/g, '/')
    if (abs === absRoot || !abs.startsWith(absRoot + '/')) return ''
    text = abs.slice(absRoot.length + 1)
  }
  text = text.replace(/^\.\//, '').replace(/^\/+/, '')
  if (text.startsWith(`${DOCS_DIR}/`)) text = text.slice(DOCS_DIR.length + 1)
  else if (text === DOCS_DIR) text = ''
  return text
}

export function normalizeRepoRel(input) {
  const text = String(input == null ? '' : input).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  return text
}

function safeSegments(rel) {
  if (!rel) return false
  const parts = rel.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return false
    if (/[\0-\x1f]/.test(part)) return false
  }
  return true
}

/**
 * Classify a path. Accepts repo-relative (`docs/ptask/...`), docs-relative
 * (`v1.0.0/M-.../T-....md`) or an absolute path under `root`.
 * Returns null for anything outside the whitelist.
 */
export function classifyPath(input, config, root) {
  const cfg = config && config.versioning ? config : { ...(config || {}), ...defaultConfig() }
  const rel = toDocsRelative(input, root)
  if (!safeSegments(rel)) return null
  const parts = rel.split('/')
  const repoPath = `${DOCS_DIR}/${rel}`

  if (parts[0] === '_pool') {
    if (parts.length === 3 && parts[1] === 'default') {
      if (parts[2] === 'info.md') {
        return { path: repoPath, relPath: rel, kind: 'milestone', id: 'default', versionId: null, milestoneId: 'default' }
      }
      const task = TASK_FILE_RE.exec(parts[2])
      if (task) {
        return { path: repoPath, relPath: rel, kind: 'task', id: task[1], versionId: null, milestoneId: 'default' }
      }
    }
    return null
  }

  const version = parts[0]
  if (version.startsWith('_') || version.startsWith('.')) return null
  if (!isValidVersionCode(version, cfg)) return null

  if (parts.length === 2 && parts[1] === 'info.md') {
    return { path: repoPath, relPath: rel, kind: 'version', id: version, versionId: version, milestoneId: null }
  }
  if (parts.length === 3) {
    const milestone = parts[1]
    if (!MILESTONE_ID_RE.test(milestone)) return null
    if (parts[2] === 'info.md') {
      return { path: repoPath, relPath: rel, kind: 'milestone', id: milestone, versionId: version, milestoneId: milestone }
    }
    const task = TASK_FILE_RE.exec(parts[2])
    if (task) {
      return { path: repoPath, relPath: rel, kind: 'task', id: task[1], versionId: version, milestoneId: milestone }
    }
  }
  return null
}

export function docsDirAbs(root, docsDir = DOCS_DIR) {
  return path.resolve(root, docsDir)
}

export function absPathFor(root, repoPath) {
  return path.resolve(root, ...String(repoPath).split('/'))
}

/** Build the canonical location (repo path + derived placement) for a version. */
export function versionLocation(code) {
  const relPath = `${code}/info.md`
  return { path: `${DOCS_DIR}/${relPath}`, relPath, kind: 'version', id: code, versionId: code, milestoneId: null }
}

/** Build the canonical location for a milestone. `default` always lives under _pool/default. */
export function milestoneLocation({ id, versionId = null }) {
  if (id === 'default') {
    const relPath = '_pool/default/info.md'
    return { path: `${DOCS_DIR}/${relPath}`, relPath, kind: 'milestone', id, versionId: null, milestoneId: 'default' }
  }
  if (!versionId) throw new Error(`里程碑 ${id} 缺少归属版本`)
  if (!MILESTONE_ID_RE.test(id)) throw new Error(`非法里程碑 ID：${id}`)
  const relPath = `${versionId}/${id}/info.md`
  return { path: `${DOCS_DIR}/${relPath}`, relPath, kind: 'milestone', id, versionId, milestoneId: id }
}

/** Build the canonical location for a task from its derived placement. */
export function taskLocation({ id, versionId = null, milestoneId = 'default' }) {
  if (!TASK_ID_RE.test(id)) throw new Error(`非法任务 ID：${id}`)
  if (milestoneId === 'default') {
    if (versionId) throw new Error('default 需求池里程碑不归属版本，不能放在版本目录下')
    const relPath = `_pool/default/${id}.md`
    return { path: `${DOCS_DIR}/${relPath}`, relPath, kind: 'task', id, versionId: null, milestoneId: 'default' }
  }
  if (!versionId) throw new Error(`任务 ${id} 所属里程碑 ${milestoneId} 缺少版本`)
  if (!MILESTONE_ID_RE.test(milestoneId)) throw new Error(`非法里程碑 ID：${milestoneId}`)
  const relPath = `${versionId}/${milestoneId}/${id}.md`
  return { path: `${DOCS_DIR}/${relPath}`, relPath, kind: 'task', id, versionId, milestoneId }
}

/** Map a classified location to the location builder's canonical form (asserts it is canonical). */
export function isCanonicalLocation(location) {
  return Boolean(location && location.path && location.relPath && location.kind && location.id)
}

export { BARE_TASK_FILE_RE }
