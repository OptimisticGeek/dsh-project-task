/**
 * `ptask version ...` and `ptask milestone ...` — the org v2 organisation
 * surface (版本→里程碑→任务; the stage layer is retired, boss decision
 * 2026-12-28). Versions are release trains (`v<major>.<minor>`, the code IS
 * the release number); milestones carry 目标/交付物/验收标准 and hang on a
 * version; the `default` milestone is the version-less inbox.
 */
import { act, getState } from '../service.js'
import { TodoError } from '../model.js'
import { bool, list, one } from './args.mjs'
import { rejectRetiredStageFlag } from './removed.mjs'
import { write, writeJson, resultPayload } from './output.mjs'

function codeOf(ctx, flags, action) {
  const code = one(flags.code) || (ctx.positional && ctx.positional[1])
  if (!code || code === true) throw new TodoError('INVALID', `${action} 需要编码`)
  return String(code)
}

function emit(ctx, flags, action, result) {
  if (bool(flags.json)) writeJson(resultPayload(action, result))
  else write(result.message)
}

/** Text value of a flag, or undefined when absent/boolean-only. */
function textOf(value) {
  return value !== undefined && value !== true ? String(value) : undefined
}

/** `--version` filter (or undefined) for milestone list; validated against the org. */
function versionFilterOf(state, flags) {
  const raw = one(flags.version)
  if (raw === undefined || raw === true) return undefined
  const code = String(raw).trim().toLowerCase()
  if (!state.versions.some((entry) => entry.code === code)) {
    throw new TodoError('NOT_FOUND', `没有版本 ${code}（ptask version list 查看）`)
  }
  return code
}

function milestoneLine(milestone) {
  const label =
    milestone.milestoneLabel && milestone.milestoneLabel !== '收件箱' ? ` · ${milestone.milestoneLabel}` : ''
  const criteria =
    milestone.acceptanceCriteria && milestone.acceptanceCriteria.length ? ` · 标准${milestone.acceptanceCriteria.length}` : ''
  return `${milestone.code} ${milestone.name} [${milestone.status}${
    milestone.effectiveStatus !== milestone.status ? `/${milestone.effectiveStatus}` : ''
  }] ${milestone.progress.done}/${milestone.progress.total}${label}${criteria}`
}

/** Version → milestone grouped listing (inbox last, versions in org order). */
function formatMilestones(state, filterVersion) {
  const groups = new Map()
  for (const milestone of state.milestones) {
    if (filterVersion && milestone.versionCode !== filterVersion) continue
    const key = milestone.versionCode || '__inbox__'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(milestone)
  }
  const lines = []
  for (const version of state.versions) {
    const milestones = groups.get(version.code)
    if (!milestones || !milestones.length) continue
    lines.push(
      `## ${version.code} ${version.name} [${version.status}] 任务 ${version.progress.done}/${version.progress.total} · 里程碑 ${version.doneMilestoneCount}/${version.milestoneCount} 已验收`,
    )
    for (const milestone of milestones.sort((left, right) => left.order - right.order || left.code.localeCompare(right.code))) {
      lines.push(`  ${milestoneLine(milestone)}`)
      if (milestone.dependsOnMilestone.length) {
        lines.push(`    前置：${milestone.dependsOnMilestone.map((dep) => dep.code).join('、')}`)
      }
    }
  }
  const inbox = groups.get('__inbox__')
  if (inbox && inbox.length) {
    lines.push('## 收件箱（不归属版本）')
    for (const milestone of inbox) lines.push(`  ${milestoneLine(milestone)}`)
  }
  if (!lines.length) return filterVersion ? `（版本 ${filterVersion} 下暂无里程碑）` : '（暂无里程碑）'
  return lines.join('\n')
}

export async function milestoneCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'list'
  switch (action) {
    case 'create': {
      rejectRetiredStageFlag(flags, 'milestone create')
      // --name or the first positional after the subcommand.
      const positionalName = ctx.positional && ctx.positional[1]
      const name = one(flags.name) || (positionalName && positionalName !== true ? positionalName : undefined)
      if (!name || name === true) throw new TodoError('INVALID', 'milestone create 需要 --name "名称"（或位置参数名称）')
      // Hard gates enforced by org.js: --description (明确目标) and
      // --deliverable (交付物) are required — missing either is INVALID.
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'milestone_create',
          name: String(name),
          description: textOf(one(flags.description)) || '',
          versionCode: textOf(one(flags.version)) || undefined,
          acceptanceCriteria: flags.criteria !== undefined ? list(flags.criteria) : undefined,
          deliverable: textOf(one(flags.deliverable)) || undefined,
          acceptMode: textOf(one(flags['accept-mode'])) || undefined,
          reason: textOf(one(flags.reason)) || undefined,
          by: ctx.actor,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'milestone_create', result)
      return
    }
    case 'list': {
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const filterVersion = versionFilterOf(state, flags)
      if (bool(flags.json)) {
        const milestones = filterVersion
          ? state.milestones.filter((milestone) => milestone.versionCode === filterVersion)
          : state.milestones
        writeJson({ ok: true, action: 'milestone_list', milestones, versions: filterVersion ? state.versions.filter((entry) => entry.code === filterVersion) : state.versions })
        return
      }
      write(formatMilestones(state, filterVersion))
      return
    }
    case 'get': {
      const code = codeOf(ctx, flags, 'milestone get')
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const milestone = state.milestones.find((entry) => entry.code === code)
      if (!milestone) throw new TodoError('NOT_FOUND', `没有里程碑 ${code}`)
      if (bool(flags.json)) writeJson({ ok: true, action: 'milestone_get', milestone, version: state.versions.find((entry) => entry.code === milestone.versionCode) || null })
      else {
        const lines = [`${milestone.code} ${milestone.name} [${milestone.status}] ${milestone.progress.done}/${milestone.progress.total}`]
        lines.push(
          milestone.versionCode
            ? `版本：${milestone.versionCode}${milestone.versionName ? ` ${milestone.versionName}` : ''}（标签 ${milestone.milestoneLabel || milestone.code}）`
            : '版本：收件箱（不归属版本）',
        )
        if (milestone.description) lines.push(`目标：${milestone.description}`)
        if (milestone.deliverable) lines.push(`交付物：${milestone.deliverable}`)
        if (milestone.acceptanceCriteria && milestone.acceptanceCriteria.length) {
          lines.push(`验收标准：${milestone.acceptanceCriteria.join('；')}`)
        }
        if (milestone.acceptMode && milestone.acceptMode !== 'self') {
          lines.push(`验收方式：${milestone.acceptMode === 'user' ? '用户签收' : '客户签收'}`)
        }
        if (milestone.reason) lines.push(`创建理由：${milestone.reason}`)
        if (milestone.dependsOnMilestone.length) {
          lines.push(`前置：${milestone.dependsOnMilestone.map((dep) => dep.code).join('、')}`)
        }
        write(lines.join('\n'))
      }
      return
    }
    case 'update': {
      rejectRetiredStageFlag(flags, 'milestone update')
      const code = codeOf(ctx, flags, 'milestone update')
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'milestone_update',
          code,
          name: textOf(one(flags.name)) || undefined,
          description: flags.description !== undefined ? textOf(one(flags.description)) || '' : undefined,
          status: textOf(one(flags.status)) || undefined,
          order: flags.order !== undefined ? Number(one(flags.order)) : undefined,
          versionCode: textOf(one(flags.version)) || undefined,
          acceptanceCriteria: flags.criteria !== undefined ? list(flags.criteria) : undefined,
          deliverable: textOf(one(flags.deliverable)) || undefined,
          acceptMode: textOf(one(flags['accept-mode'])) || undefined,
          reason: textOf(one(flags.reason)) || undefined,
          evidence: textOf(one(flags.evidence)) || undefined,
          signOff: textOf(one(flags['sign-off'])) || undefined,
          by: ctx.actor,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'milestone_update', result)
      return
    }
    case 'delete': {
      const code = codeOf(ctx, flags, 'delete')
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'milestone_delete', code, force: bool(flags.force), by: ctx.actor },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'milestone_delete', result)
      return
    }
    case 'dep': {
      const sub = (ctx.positional && ctx.positional[1]) || 'list'
      const code = one(flags.code) || (ctx.positional && ctx.positional[2])
      if (!code || code === true) throw new TodoError('INVALID', `milestone dep ${sub} 需要里程碑编码`)
      if (sub === 'list') {
        const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
        const milestone = state.milestones.find((entry) => entry.code === code)
        if (!milestone) throw new TodoError('NOT_FOUND', `没有里程碑 ${code}`)
        if (bool(flags.json)) writeJson({ ok: true, action: 'milestone_dep_list', milestone })
        else write(milestone.dependsOnMilestone.length ? milestone.dependsOnMilestone.map((dep) => dep.code).join('\n') : '（无前置）')
        return
      }
      const on = one(flags.on) || (ctx.positional && ctx.positional[3])
      if (!on || on === true) throw new TodoError('INVALID', `milestone dep ${sub} 需要 --on`)
      const result = await act(
        ctx.root,
        ctx.config,
        { action: sub === 'add' ? 'milestone_dep_add' : 'milestone_dep_remove', code: String(code), on: String(on), note: textOf(one(flags.note)) || '', by: ctx.actor },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, sub === 'add' ? 'milestone_dep_add' : 'milestone_dep_remove', result)
      return
    }
    default:
      throw new TodoError('INVALID', `未知 milestone 子命令：${action}（create/list/get/update/delete/dep）`)
  }
}

export async function versionCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'list'
  const versionCodeOf = (verb) => {
    const code = one(flags.code) || (ctx.positional && ctx.positional[1])
    if (!code || code === true) throw new TodoError('INVALID', `version ${verb} 需要版本编码（v<主版本>.<次版本>，如 v4.10）`)
    return String(code).trim().toLowerCase()
  }
  switch (action) {
    case 'create': {
      const name = one(flags.name)
      if (!name || name === true) throw new TodoError('INVALID', 'version create 需要 --name "版本名称"')
      // Positional code wins; omitted code auto-numbers (nextVersionCode).
      const positionalCode = ctx.positional && ctx.positional[1]
      const codeFlag = one(flags.code)
      const code =
        positionalCode && positionalCode !== true
          ? String(positionalCode)
          : codeFlag && codeFlag !== true
            ? String(codeFlag)
            : undefined
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'version_create',
          code,
          name: String(name),
          description: textOf(one(flags.description)),
          activate: bool(flags.activate),
          by: ctx.actor,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      if (bool(flags.json)) writeJson(resultPayload('version_create', result))
      else write(result.message)
      return
    }
    case 'list': {
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'version_list', versions: state.versions, currentVersion: state.currentVersion })
        return
      }
      if (!state.versions.length) {
        write('（暂无版本；ptask version create v1.0 --name "..." 新建，版本号即发版号）')
        return
      }
      const lines = []
      for (const version of state.versions) {
        const isCurrent = state.currentVersion && state.currentVersion.code === version.code
        lines.push(
          `${version.code} ${version.name} [${version.status}] 任务 ${version.progress.done}/${version.progress.total} · 里程碑 ${version.doneMilestoneCount}/${version.milestoneCount} 已验收` +
            `${version.releasedAt ? ` · 发版于 ${version.releasedAt}` : ''}${isCurrent ? ' ← 当前版本' : ''}`,
        )
      }
      write(lines.join('\n'))
      return
    }
    case 'get': {
      const code = versionCodeOf('get')
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const version = state.versions.find((entry) => entry.code === code)
      if (!version) throw new TodoError('NOT_FOUND', `没有版本 ${code}`)
      const milestones = state.milestones.filter((entry) => entry.versionCode === code)
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'version_get', version, milestones })
        return
      }
      const lines = [`${version.code} ${version.name} [${version.status}]`]
      if (version.description) lines.push(`说明：${version.description}`)
      lines.push(`任务进度：${version.progress.done}/${version.progress.total} · 里程碑 ${version.doneMilestoneCount}/${version.milestoneCount} 已验收`)
      if (version.releasedAt) lines.push(`发版时间：${version.releasedAt}`)
      if (milestones.length) {
        lines.push(
          `里程碑：${milestones
            .map((entry) => `${entry.code} ${entry.name}${entry.milestoneLabel ? `（${entry.milestoneLabel}）` : ''}[${entry.status}]`)
            .join('、')}`,
        )
      }
      write(lines.join('\n'))
      return
    }
    case 'update': {
      const code = versionCodeOf('update')
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'version_update',
          code,
          name: textOf(one(flags.name)) || undefined,
          description: flags.description !== undefined ? textOf(one(flags.description)) || '' : undefined,
          status: textOf(one(flags.status)) || undefined,
          order: flags.order !== undefined ? Number(one(flags.order)) : undefined,
          by: ctx.actor,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'version_update', result)
      return
    }
    case 'activate': {
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'version_activate', code: versionCodeOf('activate'), by: ctx.actor },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'version_activate', result)
      return
    }
    case 'release': {
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'version_release', code: versionCodeOf('release'), by: ctx.actor },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'version_release', result)
      return
    }
    case 'archive': {
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'version_archive', code: versionCodeOf('archive'), by: ctx.actor },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'version_archive', result)
      return
    }
    case 'delete': {
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'version_delete', code: versionCodeOf('delete'), by: ctx.actor },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, 'version_delete', result)
      return
    }
    default:
      throw new TodoError('INVALID', `未知 version 子命令：${action}（create/list/get/update/activate/release/archive/delete）`)
  }
}
