/**
 * Org v2 — 版本(version) → 里程碑(milestone) two-layer organisation.
 *
 * Persisted as the `org` document inside the global SQLite project row. The
 * `default` milestone is the inbox: it is synthesised on read when absent,
 * written by `ptask init`, can never be deleted, and never belongs to a
 * version (versionCode = null).
 *
 * The stage layer is retired completely (boss decision 2026-12-28): stage
 * entities are discarded during the one-time migration — not converted to
 * tags, no migration log. Tasks resolve their milestone directly
 * (task.milestoneCode); `upgradeV1ToV2` maps legacy stageCode → milestoneCode
 * through the old stage→milestone relation and drops everything else.
 *
 * Version semantics (numbering rules, see lib/versioning.js + docs/VERSIONING.md):
 * - default code format `v{x.y.z}` (v0.1.0, v0.2.0); the code IS the release
 *   number — releasing a version cuts the release under that number. Projects
 *   may configure another format in docs/ptask/config.json (`versioning`).
 * - at most one `active` version at a time (the release train); flow is
 *   planning → active → released, with archived as the terminal side-state.
 * - versions start without milestones; acceptance checkpoints are created
 *   explicitly when they have a real deliverable/acceptance scope.
 * - milestone display label derives as `<versionCode>-M<seq>` (e.g. v0.1.0-M1);
 *   internal codes (M-xxxx) and task ids (T-xxxx) never change.
 * - v0.1.0 is the baseline version; legacy v0.0 is read as v0.1.0.
 *
 * Milestone dependencies are organisational only: they drive
 * `effectiveStatus=blocked_by_upstream` on org nodes, never task readiness.
 */
import path from 'node:path'
import {
  DEFAULT_MILESTONE as DEFAULT_MILESTONE_CODE,
  MILESTONE_ACCEPT_MODES,
  MILESTONE_CODE_RE,
  MILESTONE_STATUSES,
  MILESTONE_VERSION,
  VERSION_STATUSES,
  DEFAULT_VERSION,
  fail,
  nowIso,
} from './model.js'
import {
  describeVersionFormat,
  isSafeVersionCode,
  isValidVersionCode,
  nextVersionCode as computeNextVersionCode,
  normalizeVersionCode,
  suggestVersionCodes,
} from './versioning.js'
import { readDocumentSync, writeDocument } from './database.js'
import { isFileLedger, fileReadOrgSync, fileWriteOrgDiff } from './ledger/file-ledger.js'

export const DEFAULT_MILESTONE = DEFAULT_MILESTONE_CODE
const PAD = (number) => String(number).padStart(4, '0')

function defaultMilestone() {
  return {
    code: DEFAULT_MILESTONE,
    name: '需求池',
    description: '需求池：收存临时想法、临时需求、创意或搁置任务（暂不归属任何版本）；只保留未完成或搁置项，已完成需求归入版本里程碑；版本迭代时选择性认领到当前版本的里程碑。',
    status: 'active',
    order: 0,
    versionCode: null,
    versionSeq: null,
    dependsOnMilestone: [],
    createdAt: nowIso(),
    updatedAt: nowIso(),
    revision: 0,
  }
}

/** The reserved baseline version created by the org-v1 → v2 migration. */
export function baselineVersion(at) {
  const stamp = at || nowIso()
  return {
    code: DEFAULT_VERSION,
    name: '历史基线（默认版本）',
    description: 'v2 层级迁移前的全部里程碑归档于此；阶段层已按 2026-12-28 决策整体移除（不保留、不转标签）。版本号默认采用 v{x.y.z}，版本号即发版号。',
    status: 'archived',
    order: 0,
    createdAt: stamp,
    updatedAt: stamp,
    revision: 0,
    releasedAt: null,
  }
}

export function emptyOrg() {
  return {
    version: MILESTONE_VERSION,
    revision: 0,
    updatedAt: nowIso(),
    nextMilestoneId: 1,
    versions: [],
    milestones: [defaultMilestone()],
  }
}

function normalizeDep(entry, regex) {
  if (!entry || typeof entry !== 'object') return null
  const code = String(entry.code || '')
  if (!regex.test(code)) return null
  return { code, note: typeof entry.note === 'string' ? entry.note : '' }
}

/** Acceptance criteria arrive as an array or a delimited string; trim and drop empties. */
function normalizeCriteria(value) {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、;；]/) : []
  return raw.map((item) => String(item).trim()).filter(Boolean)
}

export function normalizeVersionEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  let code = String(entry.code || '').trim()
  // Legacy baseline alias (v0.0) reads as the v0.1.0 baseline until the
  // one-time version-v0.1.0 migration rewrites persisted org documents.
  if (code.toLowerCase() === 'v0.0') code = DEFAULT_VERSION
  if (!isSafeVersionCode(code)) return null
  const status = VERSION_STATUSES.includes(entry.status) ? entry.status : 'planning'
  const releasedAt = typeof entry.releasedAt === 'string' && entry.releasedAt ? entry.releasedAt : null
  const createdAt = typeof entry.createdAt === 'string' ? entry.createdAt : nowIso()
  // Activation time starts the version's working window (used to attribute
  // unpushed commits by time). Legacy rows without activatedAt fall back to
  // createdAt for versions that had already started.
  const activatedAt =
    typeof entry.activatedAt === 'string' && entry.activatedAt
      ? entry.activatedAt
      : status === 'active' || status === 'released' || (status === 'archived' && releasedAt)
        ? createdAt
        : null
  return {
    code,
    name: String(entry.name == null ? '' : entry.name).trim() || code,
    description: typeof entry.description === 'string' ? entry.description : '',
    status,
    order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : 0,
    releasedAt,
    activatedAt,
    createdAt,
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : nowIso(),
    revision: Number.isInteger(entry.revision) && entry.revision >= 0 ? entry.revision : 0,
  }
}

export function normalizeMilestoneEntry(entry) {
  if (!entry || typeof entry !== 'object') return null
  const code = String(entry.code || '')
  if (!MILESTONE_CODE_RE.test(code)) return null
  const versionSeq = Number.isInteger(entry.versionSeq) && entry.versionSeq > 0 ? entry.versionSeq : null
  let versionCode = typeof entry.versionCode === 'string' && entry.versionCode.trim()
    ? entry.versionCode.trim()
    : null
  if (versionCode && versionCode.toLowerCase() === 'v0.0') versionCode = DEFAULT_VERSION
  return {
    code,
    name: String(entry.name == null ? '' : entry.name).trim() || code,
    description: typeof entry.description === 'string' ? entry.description : '',
    status: MILESTONE_STATUSES.includes(entry.status) ? entry.status : 'active',
    order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : 0,
    versionCode,
    versionSeq,
    dependsOnMilestone: Array.isArray(entry.dependsOnMilestone)
      ? entry.dependsOnMilestone.map((dep) => normalizeDep(dep, MILESTONE_CODE_RE)).filter(Boolean)
      : [],
    // T-0386: acceptance-checkpoint fields. Legacy org documents lack them;
    // the defaults keep normalization backward compatible.
    acceptanceCriteria: Array.isArray(entry.acceptanceCriteria)
      ? entry.acceptanceCriteria.map((value) => String(value).trim()).filter(Boolean)
      : [],
    deliverable: typeof entry.deliverable === 'string' ? entry.deliverable : '',
    acceptMode: MILESTONE_ACCEPT_MODES.includes(entry.acceptMode) ? entry.acceptMode : 'self',
    reason: typeof entry.reason === 'string' ? entry.reason : '',
    doneEvidence: typeof entry.doneEvidence === 'string' ? entry.doneEvidence : '',
    signOff: typeof entry.signOff === 'string' ? entry.signOff : '',
    acceptedAt: typeof entry.acceptedAt === 'string' ? entry.acceptedAt : null,
    acceptedBy: typeof entry.acceptedBy === 'string' ? entry.acceptedBy : '',
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : nowIso(),
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : nowIso(),
    revision: Number.isInteger(entry.revision) && entry.revision >= 0 ? entry.revision : 0,
  }
}

/**
 * One-time in-memory upgrade of org-v1 data to org-v2. Shared by the explicit
 * migration command, snapshot import and read-time normalization, so every
 * path produces the identical shape.
 *
 * Stage handling (boss decision 2026-12-28, overriding the earlier
 * "keep stages as tags" note): stage entities are discarded outright — names,
 * descriptions, dependencies and order are all thrown away. Tasks keep only
 * the milestone they resolved through their old stage.
 *
 * Mutates and returns `{ board, archive, org }` with stats in `stats`.
 */
export function upgradeV1ToV2(data = {}) {
  const stats = { versionCreated: false, milestonesAssigned: 0, stagesDropped: 0, tasksRemapped: 0 }
  let org = data.org && typeof data.org === 'object' ? data.org : null
  const stageToMilestone = new Map()
  if (org && Array.isArray(org.stages)) {
    for (const stage of org.stages) {
      if (stage && typeof stage === 'object' && stage.code) {
        stageToMilestone.set(String(stage.code), String(stage.milestoneCode || DEFAULT_MILESTONE))
      }
    }
    stats.stagesDropped = org.stages.length
  }
  const remapTasks = (tasks) => {
    if (!Array.isArray(tasks)) return tasks
    for (const task of tasks) {
      if (!task || typeof task !== 'object') continue
      const hadStage = task.stageCode !== undefined
      const hasMilestone = typeof task.milestoneCode === 'string' && task.milestoneCode.trim()
      if (hadStage || !hasMilestone) {
        task.milestoneCode = stageToMilestone.get(String(task.stageCode || ''))
          || (hasMilestone ? task.milestoneCode.trim() : DEFAULT_MILESTONE)
        delete task.stageCode
        stats.tasksRemapped += 1
      }
    }
    return tasks
  }
  const board = data.board && typeof data.board === 'object' ? { ...data.board, tasks: remapTasks(data.board.tasks) } : data.board
  const archive = data.archive && typeof data.archive === 'object' ? { ...data.archive, tasks: remapTasks(data.archive.tasks) } : data.archive
  const orgNeedsUpgrade = Boolean(org && (org.version !== MILESTONE_VERSION || Array.isArray(org.stages)))
  if (!org || !orgNeedsUpgrade) return { board, archive, org, stats }
  const upgraded = { ...org }
  delete upgraded.stages
  delete upgraded.nextStageId
  const existingVersions = Array.isArray(upgraded.versions) ? upgraded.versions : []
  const milestones = (Array.isArray(upgraded.milestones) ? upgraded.milestones : []).map(normalizeMilestoneEntry).filter(Boolean)
  const needsVersion = milestones.some((entry) => entry.code !== DEFAULT_MILESTONE && !entry.versionCode)
  let versions = existingVersions.map(normalizeVersionEntry).filter(Boolean)
  if (needsVersion && !versions.some((entry) => entry.code === DEFAULT_VERSION)) {
    versions.push(baselineVersion())
    stats.versionCreated = true
  }
  // Assign the baseline version to every unassigned milestone; seq follows the
  // milestone's legacy order so the v0.1.0-M<n> labels stay stable and readable.
  const ordered = [...milestones]
    .filter((entry) => entry.code !== DEFAULT_MILESTONE)
    .sort((left, right) => left.order - right.order || left.code.localeCompare(right.code))
  let seq = versions.filter((entry) => entry.code === DEFAULT_VERSION).length
    ? ordered.filter((entry) => entry.versionCode === DEFAULT_VERSION).length
    : 0
  for (const entry of ordered) {
    if (!entry.versionCode) {
      entry.versionCode = DEFAULT_VERSION
      stats.milestonesAssigned += 1
    }
    if (entry.versionCode === DEFAULT_VERSION && !entry.versionSeq) {
      seq += 1
      entry.versionSeq = seq
    }
  }
  for (const entry of milestones) {
    if (entry.code === DEFAULT_MILESTONE) {
      entry.versionCode = null
      entry.versionSeq = null
      entry.name = '需求池'
      if (!String(entry.description || '').trim()) {
        entry.description = '需求池：收存临时想法、临时需求、创意或搁置任务（暂不归属任何版本）；只保留未完成或搁置项，已完成需求归入版本里程碑；版本迭代时选择性认领到当前版本的里程碑。'
      }
    }
  }
  upgraded.versions = versions
  upgraded.milestones = milestones
  upgraded.version = MILESTONE_VERSION
  return { board, archive, org: upgraded, stats }
}

/** Fill defaults, migrate old shapes and guarantee the default inbox exists. */
export function normalizeOrg(org) {
  if (!org || typeof org !== 'object') return emptyOrg()
  const isV1 = !Array.isArray(org.versions) && (Array.isArray(org.stages) || Number(org.version) === 1)
  if (isV1) org = upgradeV1ToV2({ org }).org
  const normalizedVersions = (Array.isArray(org.versions) ? org.versions : []).map(normalizeVersionEntry).filter(Boolean)
  const versions = []
  const seenVersions = new Set()
  for (const entry of normalizedVersions) {
    if (seenVersions.has(entry.code)) continue
    seenVersions.add(entry.code)
    versions.push(entry)
  }
  const milestones = (Array.isArray(org.milestones) ? org.milestones : []).map(normalizeMilestoneEntry).filter(Boolean)
  let milestone = milestones.find((entry) => entry.code === DEFAULT_MILESTONE)
  if (!milestone) {
    milestone = defaultMilestone()
    milestones.unshift(milestone)
  }
  // Rename legacy inbox wording to 需求池 on read so every surface agrees.
  milestone.name = '需求池'
  if (!String(milestone.description || '').trim()) {
    milestone.description = '需求池：收存临时想法、临时需求、创意或搁置任务（暂不归属任何版本）；只保留未完成或搁置项，已完成需求归入版本里程碑；版本迭代时选择性认领到当前版本的里程碑。'
  }
  milestone.versionCode = null
  milestone.versionSeq = null
  let nextMilestoneId = 1
  for (const entry of milestones) {
    if (entry.code !== DEFAULT_MILESTONE) {
      nextMilestoneId = Math.max(nextMilestoneId, Number(entry.code.slice(2)) + 1)
    }
  }
  const rawMilestoneNext = Number(org.nextMilestoneId)
  if (Number.isInteger(rawMilestoneNext) && rawMilestoneNext > nextMilestoneId) nextMilestoneId = rawMilestoneNext
  return {
    version: MILESTONE_VERSION,
    revision: Number.isInteger(org.revision) && org.revision >= 0 ? org.revision : 0,
    updatedAt: typeof org.updatedAt === 'string' ? org.updatedAt : nowIso(),
    nextMilestoneId,
    versions,
    milestones,
  }
}

/** Throws DEPENDENCY_CYCLE when a kind-local graph contains a cycle. */
function detectCycle(codes, edgesOf) {
  const state = new Map()
  const stack = []
  const visit = (code) => {
    if (state.get(code) === 1) {
      const at = stack.indexOf(code)
      return [...stack.slice(at), code]
    }
    if (state.get(code) === 2) return null
    state.set(code, 1)
    stack.push(code)
    for (const next of edgesOf(code)) {
      if (!codes.has(next)) continue
      const hit = visit(next)
      if (hit) return hit
    }
    stack.pop()
    // Mark fully-explored: without this, an already-visited node still reads
    // as state=1 on revisit and every dependency edge looks like a cycle.
    state.set(code, 2)
    return null
  }
  for (const code of codes) {
    const hit = visit(code)
    if (hit) return hit
  }
  return null
}

/** Validate a whole org file; throws TodoError. */
export function validateOrg(org) {
  if (!org || typeof org !== 'object') fail('PARSE_ERROR', '里程碑文件不是对象')
  if (org.version !== MILESTONE_VERSION) {
    fail('PARSE_ERROR', `不支持的里程碑文件版本 ${String(org.version)}（期望 ${MILESTONE_VERSION}）`)
  }
  if (!Array.isArray(org.versions)) fail('PARSE_ERROR', 'org.versions 必须是数组')
  if (!Array.isArray(org.milestones)) fail('PARSE_ERROR', 'org.milestones 必须是数组')
  if (org.stages !== undefined) fail('PARSE_ERROR', 'org v2 不再包含 stages（阶段层已弃用）；请运行 ptask migrate org-v2')
  const versions = new Map()
  let activeCount = 0
  for (const entry of org.versions) {
    if (!isSafeVersionCode(entry.code)) fail('INVALID', `版本编码非法：${entry.code}`)
    if (versions.has(entry.code)) fail('INVALID', `版本编码重复：${entry.code}`)
    versions.set(entry.code, entry)
    if (entry.status === 'active') activeCount += 1
  }
  if (activeCount > 1) {
    const actives = org.versions.filter((entry) => entry.status === 'active').map((entry) => entry.code)
    fail('INVALID', `同时存在多个进行中版本：${actives.join('、')}；版本是发布火车，同一时刻只允许一个 active`)
  }
  const milestones = new Map()
  for (const entry of org.milestones) {
    if (milestones.has(entry.code)) fail('INVALID', `里程碑编码重复：${entry.code}`)
    milestones.set(entry.code, entry)
  }
  if (!milestones.has(DEFAULT_MILESTONE)) fail('INVALID', '缺少需求池里程碑（default）')
  if (milestones.get(DEFAULT_MILESTONE).versionCode !== null) {
    fail('INVALID', '需求池里程碑（default）不能挂在任何版本下')
  }
  for (const entry of org.milestones) {
    if (entry.code === DEFAULT_MILESTONE) continue
    if (!entry.versionCode) {
      fail('INVALID', `里程碑 ${entry.code} 未归属版本：org v2 要求每个里程碑显式归属一个版本（迁移或创建时指定 --version）`)
    }
    if (!versions.has(entry.versionCode)) {
      fail('INVALID', `里程碑 ${entry.code} 指向不存在的版本：${entry.versionCode}`)
    }
  }
  for (const entry of org.milestones) {
    for (const dep of entry.dependsOnMilestone) {
      if (dep.code === entry.code) fail('INVALID', `里程碑 ${entry.code} 不能依赖自己`)
      if (!milestones.has(dep.code)) fail('INVALID', `里程碑 ${entry.code} 的前置不存在：${dep.code}`)
    }
  }
  const milestoneCycle = detectCycle(new Set(milestones.keys()), (code) =>
    (milestones.get(code)?.dependsOnMilestone || []).map((dep) => dep.code),
  )
  if (milestoneCycle) fail('DEPENDENCY_CYCLE', `里程碑依赖成环：${milestoneCycle.join(' → ')}`)
  if (!Number.isInteger(org.nextMilestoneId) || org.nextMilestoneId < 1) fail('PARSE_ERROR', 'nextMilestoneId 非法')
  return org
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * Suggestion helper only (never used to auto-create a version): computes the
 * next code of the configured series. Version numbers must be confirmed by
 * the user before `createVersion` is called.
 */
export function nextVersionCode(versions, config) {
  return computeNextVersionCode(versions, config || {})
}

/** Display label of a milestone inside its version: `v0.1.0-M1`. */
export function milestoneVersionLabel(milestone, version) {
  if (!milestone) return null
  if (milestone.code === DEFAULT_MILESTONE) return '需求池'
  if (!version || !milestone.versionSeq) return milestone.versionCode || null
  return `${version.code}-M${milestone.versionSeq}`
}

/** Allowed version status transitions (release-train flow). */
const VERSION_TRANSITIONS = {
  planning: ['active', 'archived'],
  active: ['released', 'archived'],
  released: ['archived'],
  archived: [],
}

export class MilestoneStore {
  constructor(root, config) {
    this.root = root
    this.config = config || {}
    this.file = path.join(root, this.config.milestones?.path || 'docs/ptask/milestones.json')
    this.queue = Promise.resolve()
  }

  async read() {
    if (isFileLedger(this.root)) return validateOrg(normalizeOrg(fileReadOrgSync(this.root, this.config) || undefined))
    return validateOrg(normalizeOrg(readDocumentSync(this.root, this.config, 'org') || undefined))
  }

  readSync() {
    try {
      if (isFileLedger(this.root)) return validateOrg(normalizeOrg(fileReadOrgSync(this.root, this.config) || undefined))
      return validateOrg(normalizeOrg(readDocumentSync(this.root, this.config, 'org') || undefined))
    } catch {
      return null
    }
  }

  enqueue(operation) {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async mutate(action, by, mutator) {
    if (isFileLedger(this.root)) {
      return this.enqueue(async () => {
        const org = normalizeOrg(fileReadOrgSync(this.root, this.config) || undefined)
        const before = clone(org)
        const result = (await mutator(org)) || {}
        org.revision += 1
        org.updatedAt = nowIso()
        validateOrg(org)
        await fileWriteOrgDiff(this.root, this.config, before, org)
        return { org, result }
      })
    }
    return this.enqueue(async () => {
      const org = normalizeOrg(readDocumentSync(this.root, this.config, 'org') || undefined)
      const before = clone(org)
      const result = (await mutator(org)) || {}
      org.revision += 1
      org.updatedAt = nowIso()
      validateOrg(org)
      const entry = {
        at: nowIso(),
        revision: org.revision,
        action,
        by: by || 'system',
        entity: 'org',
        taskIds: [],
        changes: summarizeOrgChanges(before, org),
      }
      await writeDocument(this.root, this.config, 'org', org, entry)
      return { org, result }
    })
  }

  /* ------------------------------------------------------------- versions */

  async createVersion(input, by) {
    return this.mutate('version_create', by, (org) => {
      const name = String(input.name || '').trim()
      if (!name) fail('INVALID', '版本名称不能为空')
      // 前置版本说明的预期目标（boss 确认）：创建版本时必须写清目标/范围/验收口径。
      const description = typeof input.description === 'string' ? input.description.trim() : ''
      if (!description) {
        fail('INVALID', '新建版本必须有明确目标：--description "目标/范围/验收口径"（写清这一版给谁带来什么价值、如何验收，作为版本说明的预期目标）')
      }
      // Boss decision 2026-12-29: version numbers belong to the user. Never
      // auto-number or auto-create a version; ask the user to pick from
      // suggested candidates first, then pass that explicit code here.
      const rawCode = String(input.code == null ? '' : input.code).trim()
      if (!rawCode) {
        const candidates = suggestVersionCodes(org.versions, this.config)
        const hints = candidates.length
          ? candidates.map((entry) => `${entry.code}（${entry.reason}）`).join('；')
          : '当前版本格式无法推导候选，请让用户直接给出符合格式的版本号'
        fail(
          'INVALID',
          `版本号必须由用户确认，禁止自动编号创建版本：请先向用户提问并给出候选（${hints}），等用户选定后再执行 ptask version create <已确认的版本号> --name ... --description ...`,
        )
      }
      const code = normalizeVersionCode(rawCode, this.config)
      if (!isValidVersionCode(code, this.config)) {
        fail('INVALID', `版本编码非法：${input.code}（格式：${describeVersionFormat(this.config)}；版本号即发版号）`)
      }
      if (org.versions.some((entry) => entry.code === code)) fail('CONFLICT', `版本已存在：${code}`)
      const version = {
        code,
        name,
        description,
        status: 'planning',
        order: Math.max(-1, ...org.versions.map((entry) => entry.order)) + 1,
        releasedAt: null,
        activatedAt: null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        revision: 0,
      }
      org.versions.push(version)
      // No implicit placeholder milestone: empty milestones would otherwise
      // look like unaccepted checkpoints and block release readiness.
      return { changed: [code], version, warning: '' }
    })
  }

  async updateVersion(code, patch, by) {
    return this.mutate('version_update', by, (org) => {
      const normalizedCode = normalizeVersionCode(code, this.config)
      const version = org.versions.find((entry) => entry.code === normalizedCode)
      if (!version) fail('NOT_FOUND', `没有版本 ${code}`)
      if (patch.name !== undefined) {
        const name = String(patch.name).trim()
        if (!name) fail('INVALID', '版本名称不能为空')
        version.name = name
      }
      if (patch.description !== undefined) version.description = String(patch.description)
      if (patch.order !== undefined) version.order = Number(patch.order) || 0
      if (patch.status !== undefined) {
        const status = String(patch.status)
        if (!VERSION_STATUSES.includes(status)) fail('INVALID', `版本状态非法：${status}（可选 ${VERSION_STATUSES.join('/')}）`)
        if (status !== version.status) {
          const allowed = VERSION_TRANSITIONS[version.status] || []
          if (!allowed.includes(status)) {
            fail('INVALID', `版本 ${version.code} 不能从 ${version.status} 流转到 ${status}（允许：planning→active→released，active/released 可归档；archived 为终态）`)
          }
          if (status === 'active') {
            const current = org.versions.find((entry) => entry.status === 'active' && entry.code !== version.code)
            if (current) {
              fail('CONFLICT', `版本 ${current.code} 正在进行中：版本是发布火车，同一时刻只允许一个 active；请先对其执行 release 或 archive`)
            }
          }
          const transitionAt = nowIso()
          if (status === 'active' && !version.activatedAt) version.activatedAt = transitionAt
          if (status === 'released') {
            if (!version.releasedAt) version.releasedAt = transitionAt
            if (!version.activatedAt) version.activatedAt = version.createdAt || transitionAt
          }
          version.status = status
        }
      }
      version.updatedAt = nowIso()
      version.revision += 1
      return { changed: [version.code], version }
    })
  }

  async activateVersion(code, by) {
    return this.updateVersion(code, { status: 'active' }, by)
  }

  async releaseVersion(code, by) {
    return this.updateVersion(code, { status: 'released' }, by)
  }

  async archiveVersion(code, by) {
    return this.updateVersion(code, { status: 'archived' }, by)
  }

  async deleteVersion(code, by) {
    return this.mutate('version_delete', by, (org) => {
      const normalized = normalizeVersionCode(code, this.config)
      if (normalized === DEFAULT_VERSION) fail('INVALID', `历史基线版本 ${DEFAULT_VERSION} 不能删除`)
      const version = org.versions.find((entry) => entry.code === normalized)
      if (!version) fail('NOT_FOUND', `没有版本 ${code}`)
      const children = org.milestones.filter((entry) => entry.versionCode === normalized)
      if (children.length) {
        fail('CONFLICT', `版本 ${normalized} 下还有 ${children.length} 个里程碑（${children.map((entry) => entry.code).join('、')}）；先移走或删除里程碑，或归档该版本`)
      }
      org.versions = org.versions.filter((entry) => entry.code !== normalized)
      return { changed: [normalized] }
    })
  }

  /* ----------------------------------------------------------- milestones */

  async createMilestone(input, by) {
    return this.mutate('milestone_create', by, (org) => {
      const name = String(input.name || '').trim()
      if (!name) fail('INVALID', '里程碑名称不能为空')
      // 门槛（boss 2026-12-28）：新建里程碑必须有明确目标与交付物，缺失直接拦截。
      const description = typeof input.description === 'string' ? input.description.trim() : ''
      if (!description) {
        fail('INVALID', '新建里程碑必须有明确目标：--description "预期达成什么结果与范围"（作为里程碑版本文档的预期目标与验收对照依据）')
      }
      const deliverable = typeof input.deliverable === 'string' ? input.deliverable.trim() : ''
      if (!deliverable) {
        fail('INVALID', '新建里程碑必须有明确交付物：--deliverable "可验收的预期成果"（作为里程碑版本文档的预期目标，而非工作描述）')
      }
      let versionCode = normalizeVersionCode(input.versionCode || '', this.config)
      if (!versionCode) {
        const active = org.versions.find((entry) => entry.status === 'active')
        if (!active) {
          fail('INVALID', '当前没有进行中（active）版本：请显式指定 --version <版本号>，或先与用户确认版本号后创建并激活版本（ptask version create <已确认的版本号> --name ... --description "目标/范围/验收口径" --activate）')
        }
        versionCode = active.code
      }
      if (!org.versions.some((entry) => entry.code === versionCode)) {
        fail('NOT_FOUND', `没有版本 ${versionCode}：里程碑必须归属一个版本（ptask version list 查看）`)
      }
      const code = `M-${PAD(org.nextMilestoneId)}`
      org.nextMilestoneId += 1
      const versionSeq = org.milestones
        .filter((entry) => entry.versionCode === versionCode && Number.isInteger(entry.versionSeq))
        .reduce((max, entry) => Math.max(max, entry.versionSeq), 0) + 1
      const acceptanceCriteria = normalizeCriteria(input.acceptanceCriteria)
      const milestone = {
        code,
        name,
        description,
        status: MILESTONE_STATUSES.includes(input.status) ? input.status : 'active',
        order: Math.max(-1, ...org.milestones.map((entry) => entry.order)) + 1,
        versionCode,
        versionSeq,
        dependsOnMilestone: [],
        acceptanceCriteria,
        deliverable,
        acceptMode: MILESTONE_ACCEPT_MODES.includes(input.acceptMode) ? input.acceptMode : 'self',
        reason: typeof input.reason === 'string' ? input.reason : '',
        doneEvidence: '',
        signOff: '',
        acceptedAt: null,
        acceptedBy: '',
        createdAt: nowIso(),
        updatedAt: nowIso(),
        revision: 0,
      }
      org.milestones.push(milestone)
      const warning = acceptanceCriteria.length
        ? ''
        : `未填验收标准：验收与里程碑版本文档将缺少对照依据，建议 milestone update ${code} --criteria "标准1,标准2" 补填`
      return { changed: [code], milestone, warning }
    })
  }

  async updateMilestone(code, patch, by) {
    return this.mutate('milestone_update', by, (org) => {
      const milestone = org.milestones.find((entry) => entry.code === code)
      if (!milestone) fail('NOT_FOUND', `没有里程碑 ${code}`)
      if (patch.name !== undefined) {
        const name = String(patch.name).trim()
        if (!name) fail('INVALID', '里程碑名称不能为空')
        milestone.name = name
      }
      if (patch.description !== undefined) milestone.description = String(patch.description)
      if (patch.acceptanceCriteria !== undefined) milestone.acceptanceCriteria = normalizeCriteria(patch.acceptanceCriteria)
      if (patch.deliverable !== undefined) milestone.deliverable = String(patch.deliverable)
      if (patch.acceptMode !== undefined) {
        if (!MILESTONE_ACCEPT_MODES.includes(patch.acceptMode)) {
          fail('INVALID', `验收方式非法：${patch.acceptMode}（可选 ${MILESTONE_ACCEPT_MODES.join('/')}）`)
        }
        milestone.acceptMode = patch.acceptMode
      }
      if (patch.reason !== undefined) milestone.reason = String(patch.reason)
      if (patch.status !== undefined) {
        if (!MILESTONE_STATUSES.includes(patch.status)) fail('INVALID', `里程碑状态非法：${patch.status}`)
        // T-0386: acceptance is an event, not a count. Closing a milestone
        // requires real evidence; user/customer sign-off modes additionally
        // require the actual confirmation record. Task totals never satisfy
        // this gate on their own.
        if (patch.status === 'done' && milestone.status !== 'done') {
          const evidence = String(patch.evidence ?? patch.doneEvidence ?? '').trim()
          if (!evidence) {
            fail('INVALID', `关闭里程碑 ${code} 必须附验收证据（--evidence "交付物与验证方式"）；任务全部完成不等于验收，不得无证据或批量标 done`)
          }
          if (milestone.acceptMode !== 'self') {
            const signOff = String(patch.signOff ?? '').trim()
            if (!signOff) {
              fail('INVALID', `里程碑 ${code} 验收方式为 ${milestone.acceptMode}，关闭前必须附用户签收凭证（--sign-off "老板确认原文或记录"）；未获真实答复前不视为签收`)
            }
            milestone.signOff = signOff
          }
          milestone.doneEvidence = evidence
          milestone.acceptedAt = nowIso()
          milestone.acceptedBy = by || 'system'
        }
        milestone.status = patch.status
      }
      if (patch.versionCode !== undefined && patch.versionCode !== milestone.versionCode) {
        if (milestone.code === DEFAULT_MILESTONE) fail('INVALID', '需求池里程碑（default）不能移动到版本下')
        const target = normalizeVersionCode(patch.versionCode || '', this.config)
        if (!org.versions.some((entry) => entry.code === target)) fail('NOT_FOUND', `没有版本 ${patch.versionCode}`)
        milestone.versionCode = target
        // Exclude the milestone itself: its previous versionSeq belongs to the
        // old version and must not inflate the target version's numbering.
        milestone.versionSeq = org.milestones
          .filter((entry) => entry !== milestone && entry.versionCode === target && Number.isInteger(entry.versionSeq))
          .reduce((max, entry) => Math.max(max, entry.versionSeq), 0) + 1
      }
      if (patch.order !== undefined) milestone.order = Number(patch.order) || 0
      milestone.updatedAt = nowIso()
      milestone.revision += 1
      return { changed: [code], milestone }
    })
  }

  async deleteMilestone(code, options = {}, by) {
    return this.mutate('milestone_delete', by, (org) => {
      if (code === DEFAULT_MILESTONE) fail('INVALID', '需求池里程碑（default）不能删除')
      const milestone = org.milestones.find((entry) => entry.code === code)
      if (!milestone) fail('NOT_FOUND', `没有里程碑 ${code}`)
      // Tasks pointing at this milestone are the caller's (service layer) to
      // move first; org storage only owns org entities.
      org.milestones = org.milestones.filter((entry) => entry.code !== code)
      for (const entry of org.milestones) {
        entry.dependsOnMilestone = entry.dependsOnMilestone.filter((dep) => dep.code !== code)
      }
      return { changed: [code] }
    })
  }

  async addMilestoneDep(code, on, note, by) {
    return this.mutate('milestone_dep_add', by, (org) => {
      const milestone = org.milestones.find((entry) => entry.code === code)
      const target = org.milestones.find((entry) => entry.code === on)
      if (!milestone) fail('NOT_FOUND', `没有里程碑 ${code}`)
      if (!target) fail('NOT_FOUND', `没有里程碑 ${on}`)
      if (code === on) fail('INVALID', '里程碑不能依赖自己')
      if (milestone.dependsOnMilestone.some((dep) => dep.code === on)) {
        fail('CONFLICT', `里程碑 ${code} 已依赖 ${on}`)
      }
      milestone.dependsOnMilestone.push({ code: on, note: note ? String(note) : '' })
      milestone.updatedAt = nowIso()
      milestone.revision += 1
      validateOrg(org)
      return { changed: [code] }
    })
  }

  async removeMilestoneDep(code, on, by) {
    return this.mutate('milestone_dep_remove', by, (org) => {
      const milestone = org.milestones.find((entry) => entry.code === code)
      if (!milestone) fail('NOT_FOUND', `没有里程碑 ${code}`)
      const before = milestone.dependsOnMilestone.length
      milestone.dependsOnMilestone = milestone.dependsOnMilestone.filter((dep) => dep.code !== on)
      if (milestone.dependsOnMilestone.length === before) fail('NOT_FOUND', `里程碑 ${code} 没有依赖 ${on}`)
      milestone.updatedAt = nowIso()
      milestone.revision += 1
      return { changed: [code] }
    })
  }
}

function summarizeOrgChanges(before, after) {
  const changes = []
  const beforeVersions = new Map((before.versions || []).map((entry) => [entry.code, entry]))
  const afterVersions = new Map((after.versions || []).map((entry) => [entry.code, entry]))
  for (const [code, entry] of afterVersions) {
    const previous = beforeVersions.get(code)
    if (!previous) changes.push({ entity: 'version', code, action: 'created' })
    else if (JSON.stringify(previous) !== JSON.stringify(entry)) changes.push({ entity: 'version', code, action: 'updated' })
  }
  for (const [code] of beforeVersions) {
    if (!afterVersions.has(code)) changes.push({ entity: 'version', code, action: 'deleted' })
  }
  const beforeMilestones = new Map(before.milestones.map((entry) => [entry.code, entry]))
  const afterMilestones = new Map(after.milestones.map((entry) => [entry.code, entry]))
  for (const [code, entry] of afterMilestones) {
    const previous = beforeMilestones.get(code)
    if (!previous) changes.push({ entity: 'milestone', code, action: 'created' })
    else if (JSON.stringify(previous) !== JSON.stringify(entry)) changes.push({ entity: 'milestone', code, action: 'updated' })
  }
  for (const [code] of beforeMilestones) {
    if (!afterMilestones.has(code)) changes.push({ entity: 'milestone', code, action: 'deleted' })
  }
  return changes
}

const orgStores = new Map()
export function orgStoreFor(root, config) {
  const key = `${path.resolve(root)}|${JSON.stringify(config || {})}`
  let store = orgStores.get(key)
  if (!store) {
    store = new MilestoneStore(path.resolve(root), config)
    orgStores.set(key, store)
  }
  return store
}

/** Persist the default organization in SQLite during `ptask init`. */
export async function initOrg(root, config) {
  const org = emptyOrg()
  validateOrg(org)
  await writeDocument(root, config, 'org', org)
  return org
}
