/**
 * Shared project-task configuration.
 *
 * Defaults are the single source of truth for both the DSH plugin and the
 * global `ptask` CLI. A project may override them with
 * `docs/ptask/config.json`; a DSH loader row may override the file. The CLI
 * and the plugin therefore see the same paths and limits.
 */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fail } from './model.js'
import { normalizeVersioningConfig } from './versioning.js'

export const DATA_DIR = 'docs/ptask'
export const DEFAULT_STORE = `${DATA_DIR}/tasks.json`
export const DEFAULT_ARCHIVE = `${DATA_DIR}/archive.json`
export const DEFAULT_HISTORY = `${DATA_DIR}/history.jsonl`
export const DEFAULT_MILESTONES = `${DATA_DIR}/milestones.json`
export const DEFAULT_TAGS = `${DATA_DIR}/tags.json`
export const CONFIG_PATH = `${DATA_DIR}/config.json`

const configCache = new Map()

function number(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

/**
 * Keys accepted by normalizeConfig. Everything else is ignored at runtime;
 * `configIssues` lets doctor explain those ignored values instead of leaving
 * users to believe a retired switch still works.
 */
export const KNOWN_CONFIG_KEYS = new Set([
  'store.path',
  'milestones.path',
  'tags.path',
  'archive.path',
  'batch.claimLimit',
  'history.enabled',
  'history.path',
  'history.retentionDays',
  'version.auto',
  'version.require',
  'version.gitDir',
  'versioning.format',
  'versioning.pattern',
  'versioning.autoIncrement',
  'versioning.initial',
  'versioning.notesDir',
  'versioning.archiveDir',
  'versioning.notesPrompt',
  'ui.enabled',
  'tag.strict',
  'context.maxDecisions',
  'context.maxOpenLoops',
  'reclaim.enabled',
  'reclaim.afterMinutes',
  'branchAudit.enabled',
  'branchAudit.yellowBehind',
  'branchAudit.orangeBehind',
  'branchAudit.redBehind',
  'branchAudit.yellowDays',
  'branchAudit.orangeDays',
  'branchAudit.redDays',
  'branchAudit.cacheSeconds',
  'branchAudit.maxBranches',
])

/** Removed switches kept only as a diagnostic dictionary, never as behavior. */
export const RETIRED_CONFIG_KEYS = Object.freeze({
  'archive.afterDays': '自动归档从未实现，请用 ptask admin archive 手动归档；自动回收只释放长期无写回的 doing 占用，配置项是 reclaim.enabled / reclaim.afterMinutes',
  'actor.requirePrefix': '身份前缀仅为建议，不是可配置的校验',
  'dependency.suggestOnCreate': '依赖提示不由此开关控制',
  'skill.targets': '技能功能已彻底移除；旧技能链接由 ptask doctor --repair 清理',
  'version.docDir': '版本文档体检已移除，请使用项目自己的文档流程',
  'import.source': '旧 TODO.md 导入已移除，请用 ptask admin import-file',
  'ui.defaultTab': '旧任务看板已删除；在「插件 → 任务」配置区选择默认视图，无需旧页签开关',
})

/** Report retired and unknown leaf keys in a raw project config file. */
export function configIssues(raw) {
  const retired = []
  const unknown = []
  const visit = (value, prefix) => {
    if (isObject(value)) {
      for (const [key, child] of Object.entries(value)) visit(child, prefix ? `${prefix}.${key}` : key)
      return
    }
    if (!prefix) return
    const reason = RETIRED_CONFIG_KEYS[prefix]
    if (reason) retired.push({ key: prefix, reason })
    else if (!KNOWN_CONFIG_KEYS.has(prefix)) unknown.push({ key: prefix })
  }
  if (isObject(raw)) visit(raw, '')
  return { retired, unknown }
}

/** Merge row config over defaults; unknown and retired values are ignored. */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  let versioning
  try {
    versioning = normalizeVersioningConfig(source.versioning)
  } catch (error) {
    fail('PARSE_ERROR', `配置 versioning 非法：${error && error.message ? error.message : String(error)}`)
  }
  return {
    store: { path: typeof source.store?.path === 'string' && source.store.path ? source.store.path : DEFAULT_STORE },
    milestones: {
      path:
        typeof source.milestones?.path === 'string' && source.milestones.path
          ? source.milestones.path
          : DEFAULT_MILESTONES,
    },
    tags: { path: typeof source.tags?.path === 'string' && source.tags.path ? source.tags.path : DEFAULT_TAGS },
    archive: {
      // Archiving completed work is always explicit; reclaim never archives.
      path: typeof source.archive?.path === 'string' && source.archive.path ? source.archive.path : DEFAULT_ARCHIVE,
    },
    reclaim: {
      // Lease-like recovery of abandoned doing claims. Enabled by default with
      // a deliberately generous six-hour idle window; never completes/archives.
      enabled: source.reclaim?.enabled !== false,
      afterMinutes: number(source.reclaim?.afterMinutes, 360, 1, 525600),
    },
    batch: { claimLimit: number(source.batch?.claimLimit, 3, 1, 20) },
    history: {
      enabled: source.history?.enabled !== false,
      path:
        typeof source.history?.path === 'string' && source.history.path
          ? source.history.path
          : DEFAULT_HISTORY,
      // Optional retention hint for `admin history-prune`: entries older than
      // this many days are eligible. 0 (default) keeps history indefinitely.
      retentionDays: number(source.history?.retentionDays, 0, 0, 3650),
    },
    version: {
      // Automatic git short hash; `require` refuses a completion when neither
      // the hash nor an explicit version is available.
      auto: source.version?.auto !== false,
      require: source.version?.require !== false,
      gitDir: typeof source.version?.gitDir === 'string' ? source.version.gitDir : '',
    },
    versioning,
    ui: { enabled: source.ui?.enabled !== false },
    tag: { strict: source.tag?.strict === true },
    context: {
      maxDecisions: number(source.context?.maxDecisions, 50, 1, 500),
      maxOpenLoops: number(source.context?.maxOpenLoops, 20, 1, 200),
    },
    branchAudit: {
      // Read-only branch-overdue audit (T-0321). Unmerged local branches are
      // graded by how far behind the default branch and how old their tip is;
      // local-only (no upstream) or dirty branches escalate to red. The audit
      // never writes git: `worktree audit`/`doctor` run and cache it, while
      // `status`/`closeout` only read a fresh cache so they stay fast/pure.
      enabled: source.branchAudit?.enabled !== false,
      yellowBehind: number(source.branchAudit?.yellowBehind, 30, 0, 1000000),
      orangeBehind: number(source.branchAudit?.orangeBehind, 70, 0, 1000000),
      redBehind: number(source.branchAudit?.redBehind, 100, 0, 1000000),
      yellowDays: number(source.branchAudit?.yellowDays, 2, 0, 36500),
      orangeDays: number(source.branchAudit?.orangeDays, 5, 0, 36500),
      redDays: number(source.branchAudit?.redDays, 10, 0, 36500),
      cacheSeconds: number(source.branchAudit?.cacheSeconds, 300, 0, 864000),
      maxBranches: number(source.branchAudit?.maxBranches, 300, 1, 10000),
    },
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepMerge(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    if (isObject(value)) {
      target[key] = deepMerge(isObject(target[key]) ? target[key] : {}, value)
    } else if (value !== undefined) {
      target[key] = value
    }
  }
  return target
}

/**
 * Read `docs/ptask/config.json` for one project. Missing file means "{}".
 * A malformed file is a hard error so the CLI and the plugin never silently
 * disagree about the data location.
 */
export function readProjectConfigSync(root) {
  const file = path.join(root, CONFIG_PATH)
  let stat
  try {
    stat = statSync(file)
  } catch {
    configCache.delete(root)
    return {}
  }
  const cached = configCache.get(root)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value
  let value
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail('PARSE_ERROR', `${CONFIG_PATH} 不是合法 JSON：${error.message}`)
  }
  if (!isObject(value)) fail('PARSE_ERROR', `${CONFIG_PATH} 必须是对象`)
  configCache.set(root, { mtimeMs: stat.mtimeMs, size: stat.size, value })
  return value
}

/** Effective config for one project: defaults < file < loader row. */
export function configFor(root, rowConfig) {
  const file = readProjectConfigSync(root)
  return normalizeConfig(deepMerge(deepMerge({}, file), rowConfig || {}))
}

/** Paths the store will use, for diagnostics. */
export function pathsOf(root, config) {
  return {
    root,
    dataDir: path.join(root, DATA_DIR),
    store: path.join(root, config.store.path),
    milestones: path.join(root, config.milestones?.path || DEFAULT_MILESTONES),
    tags: path.join(root, config.tags?.path || DEFAULT_TAGS),
    archive: path.join(root, config.archive.path),
    history: path.resolve(root, config.history.path),
    config: path.join(root, CONFIG_PATH),
  }
}
