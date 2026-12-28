/** Manage project-leader gears, per-project defaults and autonomous-run limits. */
import { bool, one } from './args.mjs'
import { write, writeJson } from './output.mjs'
import { TodoError } from '../model.js'
import {
  DEFAULT_LIMITS, PERMISSION_ITEMS, PERMISSION_LEVELS, LIMIT_LABELS,
  allProfiles, defineGear, policyPath, projectPolicy, readPolicy, removeGear, saveProjectDefault,
} from '../leader-policy.js'

function emit(flags, value) {
  if (bool(flags.json)) writeJson(value)
  else write(JSON.stringify(value, null, 2))
}

function parseObject(value, label) {
  if (value === undefined) return undefined
  try {
    const parsed = JSON.parse(String(one(value)))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed
  } catch {
    throw new TodoError('INVALID', `${label} 需要 JSON 对象，例如透传 --permissions '{"milestones.select":"self"}'`)
  }
}

export async function policyCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'show'
  const file = policyPath()
  if (action === 'show') {
    const policy = projectPolicy(ctx.root, { file })
    if (bool(flags.brief)) {
      emit(flags, {
        ok: policy.ok,
        configured: policy.configured,
        defaultProfile: policy.defaultProfile,
        profile: policy.profile ? { id: policy.profile.id, name: policy.profile.name } : null,
        permissions: policy.permissions,
        limits: policy.limits,
        superAgent: policy.superAgent,
        fixedBoundaries: policy.fixedBoundaries,
      })
      return
    }
    emit(flags, policy)
    return
  }
  if (action === 'profiles') {
    const policy = readPolicy(file)
    emit(flags, {
      ok: true, action: 'policy_profiles', path: file,
      profiles: Object.values(allProfiles(policy)),
      permissionItems: Object.entries(PERMISSION_ITEMS).map(([key, label]) => ({ key, label, levels: PERMISSION_LEVELS })),
      defaultLimits: DEFAULT_LIMITS, limitLabels: LIMIT_LABELS,
    })
    return
  }
  if (action === 'set') {
    const id = ctx.positional?.[1] || one(flags.profile)
    if (!id || id === true) throw new TodoError('INVALID', 'policy set 需要档位标识，例如 ptask policy set milestone-chooser')
    const limits = {}
    if (flags['stop-after'] !== undefined) limits.stopAfter = String(one(flags['stop-after']))
    if (flags['auto-continue'] !== undefined) limits.autoContinue = bool(flags['auto-continue'])
    for (const [flag, key] of [['max-parallel', 'maxParallel'], ['max-attempts', 'maxAttempts']]) {
      if (flags[flag] !== undefined) limits[key] = Number(one(flags[flag]))
    }
    emit(flags, await saveProjectDefault(ctx.root, String(id), { limits: Object.keys(limits).length ? limits : undefined }, file))
    return
  }
  if (action === 'define') {
    const id = one(flags.id) || ctx.positional?.[1]
    if (!id || id === true) throw new TodoError('INVALID', 'policy define 需要自定义标识，例如 --id fast-prototype')
    const policy = readPolicy(file)
    const input = {}
    if (flags.from !== undefined) input.from = String(one(flags.from))
    if (flags.name !== undefined) input.name = String(one(flags.name))
    if (flags.description !== undefined) input.description = String(one(flags.description))
    const permissions = parseObject(flags.permissions, '--permissions')
    const limits = parseObject(flags.limits, '--limits')
    if (permissions) input.permissions = permissions
    if (limits) input.limits = limits
    const outcome = await defineGear(policy, String(id), input, file)
    emit(flags, outcome.result)
    return
  }
  if (action === 'remove') {
    const id = one(flags.id) || ctx.positional?.[1]
    if (!id || id === true) throw new TodoError('INVALID', 'policy remove 需要自定义档位标识')
    emit(flags, await removeGear(readPolicy(file), String(id), file))
    return
  }
  throw new TodoError('INVALID', `未知 policy 子命令：${action}。可用：show/profiles/set/define/remove`)
}
