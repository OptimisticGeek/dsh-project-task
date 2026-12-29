/**
 * Project leader autonomy policy.
 *
 * Two independent layers are stored together in a gear (档位):
 *  - permissions: which project decisions the user lets the leader make alone;
 *  - limits: how an autonomous run is bounded (stop point, checkpoints, WIP).
 * Built-in gears are readable presets. Custom gears are combinations of the
 * same fine-grained permission atoms. A project stores which gear is its
 * default; saving one never starts a run or grants tool permissions.
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fail } from './model.js'
import { writeAtomic } from './fs-store.js'

export const PERMISSION_LEVELS = ['ask', 'notify', 'self']
export const PERMISSION_LABELS = { ask: '先请示', notify: '可决定，但要说明', self: '自行处理' }
export const STOP_AFTER = ['task', 'milestone', 'goal']

/** Each atom is a project decision, not a low-level tool permission. */
export const PERMISSION_ITEMS = {
  'milestones.select': '选择推进哪些已认可的里程碑',
  'milestones.order': '决定多个里程碑的先后与并行',
  'milestones.structure': '在用户目标内新增、合并、拆分或调整里程碑（不删用户固定的项）',
  'scope.adjust': '调整中间交付范围或暂缓低价值工作',
  'tasks.plan': '拆分、新建任务并调整先后与优先级',
  'tasks.start': '直接认领并开始工作（否则只提出建议）',
  'tasks.switch': '受阻后改做同目标下的其他任务或里程碑',
  'approach.choose': '自行选择或更换实现方法',
  'approach.shared': '引入新依赖或改变他人依赖的公共接口',
  'acceptance.task': '按既定验收标准完成任务',
  'acceptance.milestone': '既定标准都满足且用户未保留签收时结束里程碑',
  // Key name stays `criteria.stage` for backward compatibility with stored
  // leader-policy configs; the wording follows the org v2 milestone wording.
  'criteria.stage': '制定或调整里程碑内的具体验收标准',
}

export const PERMISSION_GROUPS = [
  { key: 'milestone', label: '里程碑安排', items: ['milestones.select', 'milestones.order', 'milestones.structure'] },
  { key: 'scope', label: '交付范围', items: ['scope.adjust'] },
  { key: 'task', label: '任务安排与开工', items: ['tasks.plan', 'tasks.start', 'tasks.switch'] },
  { key: 'approach', label: '做法和取舍', items: ['approach.choose', 'approach.shared'] },
  { key: 'acceptance', label: '验收', items: ['acceptance.task', 'acceptance.milestone', 'criteria.stage'] },
]

export const LIMIT_LABELS = {
  stopAfter: '一次自主推进到哪里停',
  autoContinue: '到任务/里程碑边界后是否汇报并继续（需用户已启动持续目标）',
  maxParallel: '并行上限：单负责人时为自己在办任务数，启用 SuperAgent 后为主会话数',
  maxAttempts: '同一问题最多尝试次数',
}

export const DEFAULT_LIMITS = {
  stopAfter: 'milestone',
  autoContinue: false,
  maxParallel: 1,
  maxAttempts: 3,
}

export const SUPERAGENT_DEFAULTS = {
  enabled: false,
  onFailure: 'pause',
}

const P = (overrides) => Object.fromEntries(Object.keys(PERMISSION_ITEMS).map((key) => [key, overrides[key] || 'ask']))

export const BUILTIN_PROFILES = {
  'plan-follower': {
    name: '照计划执行',
    description: '里程碑、顺序和验收标准由用户定好；负责人把当前安排做成。',
    permissions: P({
      'tasks.plan': 'notify', 'tasks.start': 'self', 'approach.choose': 'self',
      'acceptance.task': 'self', 'approach.shared': 'notify',
    }),
    limits: { ...DEFAULT_LIMITS, stopAfter: 'task', autoContinue: false },
  },
  'milestone-chooser': {
    name: '自选里程碑推进',
    description: '最终目标、验收及认可的里程碑已定；负责人选择先攻哪个、怎么拆、怎么做。',
    permissions: P({
      'milestones.select': 'self', 'milestones.order': 'self', 'tasks.plan': 'self',
      'tasks.start': 'self', 'tasks.switch': 'self', 'approach.choose': 'self',
      'approach.shared': 'notify', 'acceptance.task': 'self', 'acceptance.milestone': 'notify',
    }),
    limits: { ...DEFAULT_LIMITS, stopAfter: 'milestone', autoContinue: false },
  },
  'milestone-planner': {
    name: '自主规划里程碑',
    description: '用户给最终目标、验收与限制；负责人自行规划设计、调整里程碑路线。',
    permissions: P({
      'milestones.select': 'self', 'milestones.order': 'self', 'milestones.structure': 'self',
      'scope.adjust': 'notify', 'tasks.plan': 'self', 'tasks.start': 'self', 'tasks.switch': 'self',
      'approach.choose': 'self', 'approach.shared': 'notify', 'acceptance.task': 'self',
      'acceptance.milestone': 'self', 'criteria.stage': 'self',
    }),
    limits: { ...DEFAULT_LIMITS, stopAfter: 'milestone', autoContinue: true },
  },
  'outcome-owner': {
    name: '按结果自主推进',
    description: '用户给结果与硬性边界；负责人可调整中间交付、范围和里程碑成功标准。',
    permissions: P({
      'milestones.select': 'self', 'milestones.order': 'self', 'milestones.structure': 'self',
      'scope.adjust': 'self', 'tasks.plan': 'self', 'tasks.start': 'self', 'tasks.switch': 'self',
      'approach.choose': 'self', 'approach.shared': 'notify', 'acceptance.task': 'self',
      'acceptance.milestone': 'self', 'criteria.stage': 'self',
    }),
    limits: { ...DEFAULT_LIMITS, stopAfter: 'goal', autoContinue: false },
  },
}

/** These are never relaxed by a custom gear. */
export const FIXED_BOUNDARIES = [
  '最终目标和用户保留的验收权不能由负责人自行改变或代替签收',
  '不得伪造进度或证据、抢占他人持有的任务、绕过 DSH 权限与沙箱或泄露秘密',
  '花费、对外承诺、发布部署、安装插件和修改权限仍须用户明确授权',
]

function allowedKeys(table) {
  return new Set(Object.keys(table))
}

export function normalizePermissions(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID', 'permissions 必须是对象')
  const known = allowedKeys(PERMISSION_ITEMS)
  return Object.fromEntries(Object.entries(input).map(([key, value]) => {
    if (!known.has(key)) fail('INVALID', `未知权限项：${key}`)
    if (!PERMISSION_LEVELS.includes(value)) fail('INVALID', `${key} 的权限值只能是 ${PERMISSION_LEVELS.join(' / ')}`)
    return [key, value]
  }))
}

export function normalizeLimits(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID', 'limits 必须是对象')
  const canonical = { ...input }
  // Backward compatibility for policies saved by the first draft. `waitAtCheckpoint`
  // overlapped autoContinue and stopAfter; maxRounds duplicated DSH's own goal-round
  // budget; maxParallelTasks and maxParallelMainSessions were two names for maxParallel.
  if (canonical.maxParallel === undefined && canonical.maxParallelTasks !== undefined) canonical.maxParallel = canonical.maxParallelTasks
  delete canonical.maxParallelTasks
  delete canonical.waitAtCheckpoint
  delete canonical.maxRounds
  const known = allowedKeys(DEFAULT_LIMITS)
  const out = {}
  for (const [key, value] of Object.entries(canonical)) {
    if (!known.has(key)) fail('INVALID', `未知运行限制：${key}`)
    if (key === 'stopAfter') {
      if (!STOP_AFTER.includes(value)) fail('INVALID', `stopAfter 只能是 ${STOP_AFTER.join(' / ')}`)
      out[key] = value
    } else if (key === 'autoContinue') {
      if (typeof value !== 'boolean') fail('INVALID', `${key} 必须是布尔值`)
      out[key] = value
    } else if (key === 'maxParallel' || key === 'maxAttempts') {
      if (!Number.isInteger(value) || value < 1 || value > (key === 'maxParallel' ? 8 : 20)) fail('INVALID', `${key} 的取值超出允许范围`)
      out[key] = value
    }
  }
  // Reaching the final goal always ends the run; automatic continuation only
  // describes what happens at intermediate task/milestone checkpoints.
  if (out.stopAfter === 'goal') out.autoContinue = false
  return out
}

export function normalizeGear(input, partial = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID', '自定义档位必须是对象')
  const out = {}
  if (!partial || input.name !== undefined) {
    const name = String(input.name || '').trim()
    if (!name || name.length > 40) fail('INVALID', '档位名称必填，且不超过 40 字')
    out.name = name
  }
  if (input.description !== undefined) out.description = String(input.description).slice(0, 300)
  if (input.permissions !== undefined) out.permissions = normalizePermissions(input.permissions)
  if (input.limits !== undefined) out.limits = normalizeLimits(input.limits)
  if (input.from !== undefined) {
    const base = BUILTIN_PROFILES[input.from]
    if (!base) fail('NOT_FOUND', `内置档位不存在：${input.from}`)
    out.permissions = { ...base.permissions, ...(out.permissions || {}) }
    out.limits = { ...base.limits, ...(out.limits || {}) }
  }
  return out
}

/** Runtime policy for one SuperAgent coordinating independent main Sessions. */
export function normalizeSuperAgent(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID', 'superAgent 必须是对象')
  const canonical = { ...input }
  // Parallelism is one project-level limit (limits.maxParallel); this legacy
  // duplicate is ignored rather than allowed to disagree with that limit.
  delete canonical.maxParallelMainSessions
  const out = {}
  for (const [key, value] of Object.entries(canonical)) {
    // Git merge/worktree options are retired; old saved policies are ignored
    // rather than rejected so existing profiles keep loading.
    if (key === 'autoMerge' || key === 'cleanupWorktrees') continue
    if (!(key in SUPERAGENT_DEFAULTS)) fail('INVALID', `未知 SuperAgent 配置：${key}`)
    if (key === 'enabled') {
      if (typeof value !== 'boolean') fail('INVALID', `superAgent.${key} 必须是布尔值`)
      out[key] = value
    } else if (key === 'onFailure') {
      if (!['pause', 'continue', 'fallback-current'].includes(value)) fail('INVALID', "superAgent.onFailure 只能是 'pause'、'continue' 或 'fallback-current'")
      out[key] = value
    }
  }
  return out
}

export function profileIdOf(value) {
  const id = String(value || '').trim()
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(id)) fail('INVALID', '档位标识须为 2–40 位小写字母、数字或连字符，且以字母开头')
  return id
}

export function policyPath(env = process.env) {
  return env.PTASK_LEADER_POLICY_PATH || path.join(os.homedir(), '.config', 'ptask', 'leader-policy.json')
}

export function emptyPolicy() {
  return { version: 1, gears: {}, projects: {} }
}

export function readPolicy(file = policyPath()) {
  if (!existsSync(file)) return emptyPolicy()
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || parsed.version !== 1 || typeof parsed.gears !== 'object' || typeof parsed.projects !== 'object') {
      fail('PARSE_ERROR', `负责人策略文件格式不正确：${file}`)
    }
    return parsed
  } catch (error) {
    if (error.code === 'PARSE_ERROR') throw error
    fail('PARSE_ERROR', `负责人策略文件无法读取：${error.message}`)
  }
}

export async function writePolicy(policy, file = policyPath()) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeAtomic(file, `${JSON.stringify(policy, null, 2)}\n`)
}

export function allProfiles(policy) {
  const builtin = Object.fromEntries(Object.entries(BUILTIN_PROFILES).map(([id, gear]) => [id, { ...gear, id, builtin: true }]))
  const custom = Object.fromEntries(Object.entries(policy.gears || {}).map(([id, gear]) => [id, { ...gear, id, builtin: false }]))
  return { ...builtin, ...custom }
}

/** Effective policy for one project: default gear plus run limits and help. */
export function projectPolicy(root, options = {}) {
  const file = options.file || policyPath()
  const policy = options.policy || readPolicy(file)
  const project = policy.projects[root] || null
  const profiles = allProfiles(policy)
  const profile = project ? profiles[project.defaultProfile] : null
  const rawLimits = { ...DEFAULT_LIMITS, ...(project?.limits || profile?.limits || {}) }
  // The first draft stored the SuperAgent parallelism separately. When that
  // mode was enabled it was the active bound, so migrate that value into the
  // unified maxParallel instead of silently reducing the user's concurrency.
  if (project?.limits?.maxParallel === undefined && project?.superAgent?.enabled && Number.isInteger(project.superAgent.maxParallelMainSessions)) rawLimits.maxParallel = project.superAgent.maxParallelMainSessions
  return {
    ok: true,
    projectRoot: root,
    path: file,
    configured: Boolean(profile),
    defaultProfile: project?.defaultProfile || null,
    profile: profile || null,
    permissions: profile?.permissions || P({}),
    limits: normalizeLimits(rawLimits),
    superAgent: { ...SUPERAGENT_DEFAULTS, ...normalizeSuperAgent(project?.superAgent || {}) },
    profiles: Object.values(profiles).map(({ id, name, description, builtin, permissions, limits }) => ({ id, name, description, builtin, permissions, limits })),
    groups: PERMISSION_GROUPS.map((group) => ({
      ...group,
      items: group.items.map((key) => ({ key, label: PERMISSION_ITEMS[key], level: profile?.permissions?.[key] || 'ask' })),
    })),
    permissionLabels: PERMISSION_LABELS,
    limitLabels: LIMIT_LABELS,
    fixedBoundaries: FIXED_BOUNDARIES,
    notice: profile ? '已加载项目默认档位；保存档位或限制不等于自动开工。' : '该项目尚未选择默认档位，请由用户选择后再自主推进。',
  }
}

export function setProjectDefault(root, profileId, options = {}, file = policyPath()) {
  const id = profileIdOf(profileId)
  const policy = options.policy || readPolicy(file)
  const profiles = allProfiles(policy)
  if (!profiles[id]) fail('NOT_FOUND', `档位不存在：${id}`)
  const previous = policy.projects[root]
  const sameProfile = previous?.defaultProfile === id
  // Switching gears must start from the new gear's limits. Otherwise choosing a
  // more conservative gear while overriding one limit could silently retain
  // the old gear's wider autonomous-run permissions.
  const rawBase = { ...DEFAULT_LIMITS, ...(sameProfile && previous?.limits ? previous.limits : profiles[id].limits) }
  if (sameProfile && previous?.limits?.maxParallel === undefined && previous?.superAgent?.enabled && Number.isInteger(previous.superAgent.maxParallelMainSessions)) rawBase.maxParallel = previous.superAgent.maxParallelMainSessions
  const baseLimits = normalizeLimits(rawBase)
  const limits = options.limits !== undefined ? normalizeLimits({ ...baseLimits, ...options.limits }) : baseLimits
  const next = { ...policy, projects: { ...policy.projects, [root]: { ...(previous || {}), defaultProfile: id, limits, superAgent: { ...SUPERAGENT_DEFAULTS, ...normalizeSuperAgent(previous?.superAgent || {}) }, updatedAt: new Date().toISOString() } } }
  return { policy: next, result: { ok: true, action: 'policy_set', projectRoot: root, defaultProfile: id, profile: profiles[id], limits: next.projects[root].limits, notice: '已保存项目默认档位；需用户发起本次推进，默认档位不会自动开工。' } }
}

export async function saveProjectDefault(root, profileId, options = {}, file = policyPath()) {
  const { policy, result } = setProjectDefault(root, profileId, options, file)
  await writePolicy(policy, file)
  return result
}

function withSuperAgent(policy, root, input) {
  const normalized = normalizeSuperAgent(input)
  const previous = policy.projects[root] || {}
  const next = { ...policy, projects: { ...policy.projects, [root]: { ...previous, superAgent: { ...SUPERAGENT_DEFAULTS, ...normalizeSuperAgent(previous.superAgent || {}), ...normalized }, updatedAt: new Date().toISOString() } } }
  return next
}

/**
 * Atomic save used by the plugin settings form: optional default gear, run
 * limits, fine-grained permission override and SuperAgent orchestration config.
 * A permission override becomes a project-specific custom gear cloned from the
 * chosen gear, so built-ins stay immutable and the mode reads the same policy
 * file when it next checks `ptask policy show`.
 */
export async function saveTaskModeSettings(root, input = {}, file = policyPath(), options = {}) {
  let policy = readPolicy(file)
  const previous = policy.projects[root] || {}
  const chosen = input.defaultProfile || previous.defaultProfile
  const limits = input.limits !== undefined ? normalizeLimits(input.limits) : undefined
  if (input.permissions !== undefined || limits !== undefined) {
    if (!chosen) fail('INVALID', '保存任务模式权限前需要先选择档位')
    const profiles = allProfiles(policy)
    if (!profiles[chosen]) fail('NOT_FOUND', `档位不存在：${chosen}`)
    if (input.permissions !== undefined) {
      const normalized = normalizePermissions(input.permissions)
      const customId = options.customId || 'project-custom'
      const existing = policy.gears?.[customId]
      policy = { ...policy, gears: { ...(policy.gears || {}), [customId]: {
        name: existing?.name || options.customName || '项目自定义档位',
        description: existing?.description || `在「${profiles[chosen].name}」基础上按项目细化`,
        permissions: { ...profiles[chosen].permissions, ...normalized },
        limits: normalizeLimits({ ...profiles[chosen].limits, ...(limits || {}) }),
      } } }
      policy = setProjectDefault(root, customId, { policy, limits: limits || {} }, file).policy
    } else {
      policy = setProjectDefault(root, chosen, { policy, limits }, file).policy
    }
  } else if (input.defaultProfile) {
    const profiles = allProfiles(policy)
    if (!profiles[chosen]) fail('NOT_FOUND', `档位不存在：${chosen}`)
    policy = setProjectDefault(root, chosen, { policy }, file).policy
  }
  if (input.superAgent !== undefined) policy = withSuperAgent(policy, root, input.superAgent)
  if (!input.permissions && !limits && !input.defaultProfile && input.superAgent === undefined) fail('INVALID', '没有可保存的任务模式设置')
  await writePolicy(policy, file)
  return projectPolicy(root, { policy, file })
}

export async function defineGear(policy, idValue, input, file = policyPath()) {
  const id = profileIdOf(idValue)
  if (BUILTIN_PROFILES[id]) fail('CONFLICT', `不能覆盖内置档位：${id}；请另起自定义标识`)
  const existing = policy.gears?.[id] || {}
  const partial = Boolean(existing.name)
  const patch = normalizeGear(input, partial)
  if (!existing.name && !patch.name) fail('INVALID', '新建自定义档位需要 --name')
  if (!existing.name && !patch.permissions && !patch.from) fail('INVALID', '新建自定义档位需要 --from <内置档位> 或 --permissions <JSON>')
  const gear = {
    name: patch.name || existing.name,
    description: patch.description ?? existing.description ?? '',
    permissions: { ...P({}), ...(existing.permissions || {}), ...(patch.permissions || {}) },
    limits: { ...DEFAULT_LIMITS, ...(existing.limits || {}), ...(patch.limits || {}) },
  }
  const next = { ...policy, gears: { ...(policy.gears || {}), [id]: gear } }
  await writePolicy(next, file)
  return { policy: next, result: { ok: true, action: 'policy_define', profile: { ...gear, id, builtin: false } } }
}

export async function removeGear(policy, idValue, file = policyPath()) {
  const id = profileIdOf(idValue)
  if (BUILTIN_PROFILES[id]) fail('CONFLICT', '内置档位不可删除')
  if (!policy.gears?.[id]) fail('NOT_FOUND', `自定义档位不存在：${id}`)
  const users = Object.entries(policy.projects || {}).filter(([, project]) => project.defaultProfile === id).map(([root]) => root)
  if (users.length) fail('CONFLICT', `自定义档位正被项目用作默认档位：${users.join('、')}；先切换项目默认档位`)
  const gears = { ...policy.gears }
  delete gears[id]
  const next = { ...policy, gears }
  await writePolicy(next, file)
  return { ok: true, action: 'policy_remove', id }
}

/** Hard scope check used by tests and future hosts; prompt rules cover softer items. */
export function mayDo(permissions, key) {
  const level = permissions?.[key]
  if (!PERMISSION_LEVELS.includes(level || '')) fail('INVALID', `没有可用的自主权限项：${key}`)
  return level
}
