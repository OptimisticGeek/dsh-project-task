/**
 * `ptask version ...` and `ptask milestone ...` — the org v2 organisation
 * surface (版本→里程碑→任务; the stage layer is retired, boss decision
 * 2026-12-28). Versions are release trains (default `v{x.y.z}`, the code IS
 * the release number); milestones carry 目标/交付物/验收标准 and hang on a
 * version; the `default` milestone is the version-less inbox.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, getState } from '../service.js'
import { TodoError } from '../model.js'
import { normalizeVersionCode, suggestVersionCodes } from '../versioning.js'
import { bool, list, one } from './args.mjs'
import { sanitizeEdgeText, warnSanitized } from './text-sanitize.mjs'
import { rejectRetiredStageFlag } from './removed.mjs'
import { write, writeJson, resultPayload } from './output.mjs'

/** Reminder shown with version-note/compile writes: whole-document rewrite, never append. */
const DOC_REWRITE_HINT = '按 ptask-workflow skill 的 references/doc-writing.md 整篇重写，不追加（禁用 --append）'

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

/** Read a user-supplied notes file, resolved against the invocation cwd. */
function readNotesFile(ctx, flags, label) {
  const file = textOf(one(flags['notes-file']))
  if (file === undefined) return undefined
  const resolved = path.resolve(ctx.cwd || ctx.root, file)
  try {
    return readFileSync(resolved, 'utf8')
  } catch (error) {
    throw new TodoError('NOT_FOUND', `${label} 无法读取 notes 文件 ${file}：${error.message}`)
  }
}

/** `--version` filter (or undefined) for milestone list; validated against the org. */
function versionFilterOf(state, flags, config) {
  const raw = one(flags.version)
  if (raw === undefined || raw === true) return undefined
  const code = normalizeVersionCode(String(raw).trim(), config)
  if (!state.versions.some((entry) => entry.code === code)) {
    throw new TodoError('NOT_FOUND', `没有版本 ${code}（ptask version list 查看）`)
  }
  return code
}

function milestoneLine(milestone) {
  const label =
    milestone.milestoneLabel && milestone.milestoneLabel !== '需求池' ? ` · ${milestone.milestoneLabel}` : ''
  const criteria =
    milestone.acceptanceCriteria && milestone.acceptanceCriteria.length ? ` · 标准${milestone.acceptanceCriteria.length}` : ''
  return `${milestone.code} ${milestone.name} [${milestone.status}${
    milestone.effectiveStatus !== milestone.status ? `/${milestone.effectiveStatus}` : ''
  }] ${milestone.progress.done}/${milestone.progress.total}${label}${criteria}`
}

/** Version → milestone grouped listing (inbox last, versions in org order). */
function formatMilestones(state, filterVersion, activeOnly = false) {
  const groups = new Map()
  for (const milestone of state.milestones) {
    if (filterVersion && milestone.versionCode !== filterVersion) continue
    if (activeOnly && milestone.status !== 'active') continue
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
    lines.push('## 需求池（不归属版本）')
    for (const milestone of inbox) lines.push(`  ${milestoneLine(milestone)}`)
  }
  if (!lines.length) {
    if (filterVersion) return `（版本 ${filterVersion} 下暂无${activeOnly ? '进行中的' : ''}里程碑）`
    return activeOnly ? '（暂无进行中的里程碑）' : '（暂无里程碑）'
  }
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
      const nameSan = sanitizeEdgeText(String(name))
      if (nameSan.cleaned) warnSanitized('里程碑名称')
      const deliverableRaw = one(flags.deliv !== undefined ? flags.deliv : flags.deliverable)
      const deliverableSan = deliverableRaw && deliverableRaw !== true ? sanitizeEdgeText(String(deliverableRaw)) : null
      if (deliverableSan && deliverableSan.cleaned) warnSanitized('里程碑交付物')
      // Hard gates enforced by org.js: --description (明确目标) and
      // --deliverable (交付物) are required — missing either is INVALID.
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'milestone_create',
          name: nameSan.value,
          description: textOf(one(flags.desc !== undefined ? flags.desc : flags.description)) || '',
          versionCode: textOf(one(flags.version)) || undefined,
          acceptanceCriteria: flags.crit !== undefined ? list(flags.crit) : (flags.criteria !== undefined ? list(flags.criteria) : undefined),
          deliverable: deliverableSan ? deliverableSan.value : textOf(one(flags.deliverable)) || undefined,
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
      const filterVersion = versionFilterOf(state, flags, ctx.config)
      const activeOnly = bool(flags.active)
      if (bool(flags.json)) {
        const milestones = state.milestones.filter(
          (milestone) => (!filterVersion || milestone.versionCode === filterVersion) && (!activeOnly || milestone.status === 'active'),
        )
        const versions = filterVersion
          ? state.versions.filter((entry) => entry.code === filterVersion)
          : activeOnly
            ? state.versions.filter((entry) => entry.status === 'active')
            : state.versions
        writeJson({ ok: true, action: 'milestone_list', milestones, versions })
        return
      }
      write(formatMilestones(state, filterVersion, activeOnly))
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
            : '版本：需求池（不归属版本）',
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
      const updNameRaw = one(flags.name)
      const updNameSan = updNameRaw && updNameRaw !== true ? sanitizeEdgeText(String(updNameRaw)) : null
      if (updNameSan && updNameSan.cleaned) warnSanitized('里程碑名称')
      const updDelivRaw = one(flags.deliv !== undefined ? flags.deliv : flags.deliverable)
      const updDelivSan = updDelivRaw && updDelivRaw !== true ? sanitizeEdgeText(String(updDelivRaw)) : null
      if (updDelivSan && updDelivSan.cleaned) warnSanitized('里程碑交付物')
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'milestone_update',
          code,
          name: updNameSan ? updNameSan.value : textOf(one(flags.name)) || undefined,
          description: (flags.desc !== undefined ? flags.desc : flags.description) !== undefined ? textOf(one(flags.desc !== undefined ? flags.desc : flags.description)) || '' : undefined,
          status: textOf(one(flags.status)) || undefined,
          order: flags.order !== undefined ? Number(one(flags.order)) : undefined,
          versionCode: textOf(one(flags.version)) || undefined,
          acceptanceCriteria: flags.crit !== undefined ? list(flags.crit) : (flags.criteria !== undefined ? list(flags.criteria) : undefined),
          deliverable: updDelivSan ? updDelivSan.value : textOf(one(flags.deliverable)) || undefined,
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
    if (!code || code === true) throw new TodoError('INVALID', `version ${verb} 需要版本编码（v<主版本>.<次版本>.<修订>，如 v0.1.0）`)
    return normalizeVersionCode(String(code), ctx.config)
  }
  const requireVersion = async (code) => {
    const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
    const version = state.versions.find((entry) => entry.code === code)
    if (!version) throw new TodoError('NOT_FOUND', `没有版本 ${code}`)
    return { state, version }
  }
  const fallbackTextFor = (version) => {
    const lines = [`# ${version.code} 版本说明`, '']
    if (version.description) lines.push(version.description)
    else lines.push(`${version.name || version.code}：暂无版本说明。`)
    return lines.join('\n')
  }
  const readContentFile = (value) => {
    const file = textOf(value)
    if (file === undefined) return undefined
    try {
      return readFileSync(path.resolve(ctx.cwd || ctx.root, file), 'utf8')
    } catch (error) {
      throw new TodoError('NOT_FOUND', `version ${action} 无法读取文件 ${file}：${error.message}`)
    }
  }
  switch (action) {
    case 'suggest': {
      // Read-only candidate list for the user-confirmation question. Never
      // creates a version and never fills in a version number automatically.
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const candidates = suggestVersionCodes(state.versions || [], ctx.config)
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'version_suggest', autoCreate: false, candidates })
      } else if (!candidates.length) {
        write('当前版本格式无法推导候选版本号；请让用户直接给出符合项目格式的版本号，再用 ptask version create <版本号> --name ... --description ... 创建。')
      } else {
        write('候选版本号（只供向用户提问选择，不会自动创建版本）：')
        for (const entry of candidates) write(`  ${entry.code} — ${entry.reason}`)
        write('用户选定后：ptask version create <已确认的版本号> --name "..." --description "目标/范围/验收口径"')
      }
      return
    }
    case 'create': {
      const name = one(flags.name)
      if (!name || name === true) throw new TodoError('INVALID', 'version create 需要 --name "版本名称"')
      // Version numbers are user-confirmed: an omitted code is rejected by
      // orgStore.createVersion with candidate hints (never auto-numbered).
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
          description: textOf(one(flags.desc !== undefined ? flags.desc : flags.description)),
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
        write('（暂无版本；ptask version create v0.1.0 --name "..." --description "目标/范围/验收口径" 新建，版本号即发版号）')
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
          description: (flags.desc !== undefined ? flags.desc : flags.description) !== undefined ? textOf(one(flags.desc !== undefined ? flags.desc : flags.description)) || '' : undefined,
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
      const code = versionCodeOf('release')
      const notesContent = readNotesFile(ctx, flags, 'version release')
      const { lintVersionDocs, lintVersionDocText, formatDocLintReport } = await import('../doc-lint.js')
      const lint = lintVersionDocs(ctx.root, ctx.config, { versionCode: code })
      if (typeof notesContent === 'string' && notesContent.trim()) {
        const inline = lintVersionDocText(notesContent, 'version')
        for (const issue of inline.issues) {
          lint.issues.push({ ...issue, file: '<notes-file>' })
        }
        lint.errors = lint.issues.filter((issue) => issue.severity === 'error').length
        lint.warnings = lint.issues.filter((issue) => issue.severity === 'warn').length
        lint.ok = lint.errors === 0
      }
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'version_release', code, notesContent, by: ctx.actor, force: bool(flags.force), reason: textOf(one(flags.reason)) },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      if (!lint.ok || lint.warnings > 0) {
        result.docLint = { ok: lint.ok, errors: lint.errors, warnings: lint.warnings, issues: lint.issues }
        if (!bool(flags.json)) {
          result.message = `${result.message}\n\n⚠ 发版前文档校验：${lint.errors} 个错误 / ${lint.warnings} 个警告（未拦截；请按 ptask-workflow skill 的 references/doc-writing.md 整篇重写后再发版）\n${formatDocLintReport(lint)}`
        }
      }
      emit(ctx, flags, 'version_release', result)
      return
    }
    case 'archive': {
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'version_archive', code: versionCodeOf('archive'), by: ctx.actor, force: bool(flags.force), reason: textOf(one(flags.reason)) },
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
    case 'note': {
      const code = versionCodeOf('note')
      const { state, version } = await requireVersion(code)
      if (textOf(one(flags.task)) !== undefined) {
        throw new TodoError('INVALID', 'version note 不再按任务编写：任务不再写版本说明，请改用 --milestone <M-xxxx>（版本文档按里程碑编写）')
      }
      const milestoneCode = textOf(one(flags.milestone))?.trim()
      if (!milestoneCode) throw new TodoError('INVALID', 'version note 需要 --milestone <M-xxxx>（版本文档按里程碑编写）')
      const milestone = state.milestones.find((entry) => entry.code === milestoneCode || entry.code === milestoneCode.toUpperCase())
      if (!milestone) throw new TodoError('NOT_FOUND', `没有里程碑 ${milestoneCode}`)
      if (!milestone.versionCode) throw new TodoError('INVALID', `里程碑 ${milestone.code} 是需求池默认里程碑，未归属任何版本，不能写版本文档`)
      if (milestone.versionCode !== code) {
        throw new TodoError('INVALID', `里程碑 ${milestone.code} 属于版本 ${milestone.versionCode}，不属于 ${code}`)
      }
      let content = readContentFile(flags.file)
      if (content === undefined) content = textOf(one(flags.text))
      if (content === undefined || !content.trim()) {
        throw new TodoError('INVALID', 'version note 需要 --text "说明内容" 或 --file <路径>（内容不能为空）')
      }
      const title = textOf(one(flags.title)) || milestone.name || milestone.code
      const { writeVersionNote, compileVersionNotes, isDraftVersionNotes } = await import('../version-notes.js')
      const append = bool(flags.append)
      const note = writeVersionNote(ctx.root, ctx.config, {
        versionCode: code,
        milestoneCode: milestone.code,
        milestoneLabel: milestone.milestoneLabel || undefined,
        title,
        content,
        append,
      })
      let synced = null
      let syncNote = '已跳过版本说明同步（--no-sync）'
      if (!bool(flags['no-sync'])) {
        synced = compileVersionNotes(ctx.root, ctx.config, code, {
          fallbackText: fallbackTextFor(version),
        })
        if (synced.written) syncNote = `版本说明 ${synced.fileName} 已同步${isDraftVersionNotes(synced) ? '（机械草稿，禁止直接发布；请用 --notes-file 整篇重写定稿）' : ''}`
        else if (synced.source === 'existing') syncNote = `版本说明 ${synced.fileName} 为${isDraftVersionNotes(synced) ? '自动草稿（禁止直接发布），未覆盖' : '人工定稿，未覆盖'}`
        else syncNote = '版本说明未变更'
      }
      const rewriteHint = append
        ? '--append 仅兼容旧调用，不用于正式文档；请按 ptask-workflow skill 的 references/doc-writing.md 整篇重写覆盖'
        : DOC_REWRITE_HINT
      const message = `已写入里程碑版本文档 ${note.fileName}；${syncNote}；${rewriteHint}`
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'version_note', version: code, note, synced, message })
      } else {
        write(`已写入里程碑版本文档 ${note.fileName}（里程碑 ${milestone.code}${note.created ? '，新建' : '，更新'}）；${syncNote}\n提示：${rewriteHint}`)
      }
      return
    }
    case 'notes': {
      const code = versionCodeOf('notes')
      const { version } = await requireVersion(code)
      const { readVersionDocs } = await import('../version-notes.js')
      const docs = readVersionDocs(ctx.root, ctx.config, code)
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'version_notes', version: version.code, expected: version.description || '', notes: docs.notes, milestoneDocs: docs.milestoneDocs, archived: docs.archived })
        return
      }
      const lines = [`${version.code} ${version.name} [${version.status}] · 版本说明 / 里程碑版本文档`]
      lines.push(`预期目标：${String(version.description || '').trim() || '（未填写）'}`)
      if (docs.notes.exists) {
        lines.push('--- 版本说明 ---', docs.notes.content.trim())
      } else lines.push(`（暂无版本说明文档；交付后对照预期目标写实际结果，运行 ptask version compile 生成或写入 docs/versions/${code}.md）`)
      if (docs.milestoneDocs.length) {
        lines.push(`--- 开发中里程碑版本文档 ${docs.milestoneDocs.length} 份 ---`)
        for (const entry of docs.milestoneDocs) lines.push(`  ${entry.fileName} · ${entry.title} · 更新 ${entry.updatedAt}`)
      } else lines.push('（当前没有开发中里程碑版本文档）')
      if (docs.archived.exists) {
        lines.push(`--- 已归档里程碑版本文档 ${docs.archived.milestoneDocs.length} 份（归档位置 ${docs.archived.dir}）---`)
        for (const entry of docs.archived.milestoneDocs) lines.push(`  ${entry.fileName} · ${entry.title} · 归档于 ${entry.archivedAt || docs.archived.archivedAt || '—'}`)
      }
      write(lines.join('\n'))
      return
    }
    case 'compile': {
      const code = versionCodeOf('compile')
      const { version } = await requireVersion(code)
      const notesContent = readNotesFile(ctx, flags, 'version compile')
      const { compileVersionNotes, isDraftVersionNotes } = await import('../version-notes.js')
      const compiled = compileVersionNotes(ctx.root, ctx.config, code, {
        notesContent,
        force: bool(flags.force),
        fallbackText: fallbackTextFor(version),
      })
      const message = compiled.written
        ? isDraftVersionNotes(compiled)
          ? `已写入版本说明 ${compiled.fileName}（来源：${compiled.source}；机械草稿，禁止直接发布）；请按 ptask-workflow skill 的 references/doc-writing.md 整篇重写后用 --notes-file 定稿`
          : `已写入版本说明 ${compiled.fileName}（人工定稿）；${DOC_REWRITE_HINT}`
        : compiled.source === 'existing'
          ? isDraftVersionNotes(compiled)
            ? `版本说明 ${compiled.fileName} 已存在且为机械草稿（禁止直接发布），未覆盖；请用 --notes-file 整篇重写定稿（强制重编译加 --force 也仍是草稿）`
            : `版本说明 ${compiled.fileName} 已存在且为人工定稿，未覆盖（需要强制重编译请加 --force）；${DOC_REWRITE_HINT}`
          : `版本说明 ${compiled.fileName} 未变更；${DOC_REWRITE_HINT}`
      const warnings = Array.isArray(compiled.warnings) ? compiled.warnings : []
      const messageWithWarnings = warnings.length ? `${message}\n警告：\n${warnings.map((item) => `- ${item}`).join('\n')}` : message
      if (bool(flags.json)) writeJson({ ok: true, action: 'version_compile', version: code, ...compiled, message })
      else write(messageWithWarnings)
      return
    }
    case 'lint': {
      const all = bool(flags.all)
      const rawCode = one(flags.code) || (ctx.positional && ctx.positional[1])
      let code = null
      if (!all) {
        if (rawCode && rawCode !== true) code = normalizeVersionCode(String(rawCode), ctx.config)
        else {
          const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
          const active = (state.versions || []).find((entry) => entry.status === 'active')
          if (!active) throw new TodoError('NOT_FOUND', '没有 active 版本可校验；用 --all 或指定版本编码')
          code = active.code
        }
      }
      const { lintVersionDocs, formatDocLintReport } = await import('../doc-lint.js')
      const result = lintVersionDocs(ctx.root, ctx.config, all ? { all: true } : { versionCode: code })
      if (bool(flags.json)) writeJson({ ok: result.ok, action: 'version_lint', ...result })
      else write(formatDocLintReport(result))
      if (!result.ok) process.exitCode = 1
      return
    }
    default:
      throw new TodoError('INVALID', `未知 version 子命令：${action}（create/list/get/update/activate/release/archive/delete/note/notes/compile/lint）`)
  }
}
