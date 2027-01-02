/**
 * `ptask task ...` — the agent-facing task domain.
 *
 * Six verbs are taught by the skill (create/ready/start/done/release/block);
 * the rest are management commands (list/get/update/dep/...).
 */
import { act, getState, getTask, taskNotFoundMessage } from '../service.js'
import { TodoError } from '../model.js'
import { formatStartBrief, formatTaskText } from '../format.js'
import { renderBrief, renderContext, renderList, renderSummary } from '../view.js'
import { milestoneHealthWarnings, formatMilestoneWarnings } from '../milestone-health.js'
import { listInbox } from '../boss-inbox.js'
import { readFileSync } from 'node:fs'
import { bool, list, one } from './args.mjs'
import { write, writeJson, resultPayload, doneMilestoneHint } from './output.mjs'
import { noteWarnings } from './note-guard.mjs'
import { sanitizeEdgeText, warnSanitized } from './text-sanitize.mjs'
import { rejectRemovedFlags, rejectRetiredStageFlag } from './removed.mjs'

/**
 * T-0326: long evidence belongs in a file, not inline shell quoting (real
 * doneEvidence ran to ~1000 chars; quoting/encoding mangled it). The file is
 * read verbatim except for a leading UTF-8 BOM; internal newlines are kept.
 * Oversized content is refused rather than silently truncated.
 */
const MAX_EVIDENCE_CHARS = 50_000

function readEvidenceFile(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new TodoError('NOT_FOUND', `--evidence-file 读取失败：${file}：${error.message}`)
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  if (text.length > MAX_EVIDENCE_CHARS) {
    throw new TodoError('INVALID', `--evidence-file 内容超过 ${MAX_EVIDENCE_CHARS} 字（当前 ${text.length}）：请精简或拆分证据`)
  }
  return text
}

/** Resolve --evidence / --evidence-file into one value; mutual exclusion is an error. */
function evidenceOf(flags) {
  const inline = one(flags.evidence)
  const file = one(flags['evidence-file'])
  const hasInline = inline !== undefined && inline !== true
  const hasFile = file !== undefined && file !== true
  if (hasInline && hasFile) throw new TodoError('INVALID', '--evidence 与 --evidence-file 互斥：长证据写文件，避免 shell 引号/编码问题')
  if (hasFile) return readEvidenceFile(String(file))
  return hasInline ? String(inline) : undefined
}

function viewPick(task) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    effectiveStatus: task.effectiveStatus,
    priority: task.priority,
    holder: task.holder,
    holderSession: task.holderSession || null,
    createdSession: task.createdSession || null,
    role: task.role,
    milestoneCode: task.milestoneCode || 'default',
    milestoneLabel: task.milestoneLabel || null,
    versionCode: task.versionCode || null,
    versionName: task.versionName || null,
    milestoneName: task.milestoneName,
    legacyId: task.legacyId,
    doneVersion: task.doneVersion,
    doneEvidence: task.doneEvidence,
    doneAt: task.doneAt,
    archivedAt: task.archivedAt,
    blockMeta: task.blockMeta || null,
  }
}

function findTask(state, id) {
  return state.board.tasks.find((task) => task.id === id) || state.archived.find((task) => task.id === id) || null
}

function idOf(ctx, flags, action) {
  const id = one(flags.id) || (ctx.positional && ctx.positional[1])
  if (!id || id === true) throw new TodoError('INVALID', `${action} 需要任务 ID，例如 T-0007`)
  return String(id)
}

/**
 * T-0317: claim-state mutations without a session identity silently lose the
 * cross-session lock (holderSession stays null, so SESSION_HELD/takeover can
 * never fire — real boards had a week of untracked writes). External tools
 * inject no DSH_SESSION_ID, so make the loss loud on stderr. Diagnostics never
 * touch the stdout JSON contract, and the command still succeeds: this is a
 * visibility fix, not a new gate.
 */
function warnNoSession(ctx, action, flags) {
  if (ctx.session) return
  process.stderr.write(
    `⚠ ${action} 正在无会话标识下执行（PTASK_SESSION/DSH_SESSION_ID 均未设置）：本次占用不记录 holderSession，跨会话锁定（SESSION_HELD/takeover）不会生效。` +
      `外部工具请为当前会话设置稳定的 PTASK_SESSION 标签（接入方法见 skill tools.md），设置后用 ptask status 验证。\n`,
  )
}

function milestoneOf(flags) {
  const milestone = one(flags.milestone)
  return milestone && milestone !== true ? String(milestone) : undefined
}

/**
 * Strict --milestone resolution for writes (create/update): milestone code
 * (M-xxxx/default), version-internal label (v0.1.0-M1) or a unique milestone
 * name. Unlike the read-side filter (unknown values pass through as empty
 * results), writes must fail loudly instead of guessing.
 */
async function resolveMilestoneArg(ctx, value, command) {
  if (value === undefined) return undefined
  const text = String(value).trim()
  if (!text) return undefined
  const state = await getState(ctx.root, ctx.config)
  if (state.milestones.some((milestone) => milestone.code === text)) return text
  const byLabel = state.milestones.filter((milestone) => milestone.milestoneLabel === text)
  if (byLabel.length === 1) return byLabel[0].code
  const byName = state.milestones.filter((milestone) => milestone.name === text)
  if (byName.length === 1) return byName[0].code
  throw new TodoError(
    'INVALID',
    `${command} 的 --milestone 无法唯一解析：${text}。可用：里程碑编码（M-xxxx/default）、版本内标签（如 v0.1.0-M1）或唯一里程碑名称；ptask milestone list 查看`,
  )
}

/**
 * Resolve a `--milestone` filter value to a milestone code. Accepts the code
 * (M-xxxx/default), the version-internal label (v0.1.0-M1) or a unique
 * milestone name; anything else passes through so the filter simply yields
 * no results rather than guessing.
 */
function resolveMilestoneFilter(state, value) {
  if (!value) return undefined
  const text = String(value).trim()
  if (state.milestones.some((milestone) => milestone.code === text)) return text
  const byLabel = state.milestones.filter((milestone) => milestone.milestoneLabel === text)
  if (byLabel.length === 1) return byLabel[0].code
  const byName = state.milestones.filter((milestone) => milestone.name === text)
  if (byName.length === 1) return byName[0].code
  return text
}

function emit(ctx, flags, action, result, text) {
  if (bool(flags.json)) writeJson(resultPayload(action, result))
  else write(text === undefined ? result.message : text)
}

const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4, P5: 5 }

/** Rank the ready queue and explain the first pick. Read-only, never claims. */
function recommend(state) {
  const ready = state.board.tasks.filter((task) => task.isReady)
  const sorted = [...ready].sort(
    (left, right) =>
      (PRIORITY_RANK[left.priority] ?? 9) - (PRIORITY_RANK[right.priority] ?? 9) ||
      String(left.createdAt || '').localeCompare(String(right.createdAt || '')) ||
      String(left.id).localeCompare(String(right.id)),
  )
  const task = sorted[0]
  if (!task) return { task: null, reasons: [], alternatives: [], queueSize: 0 }
  const reasons = [
    `${task.priority}：当前就绪队列中优先级最高`,
    '同优先级下先创建的任务优先',
    '硬依赖与必填前置条件均已满足',
    task.holder ? `默认负责人 ${task.holder}；未开始时其他人仍可直接认领` : '未指定负责人，可直接开工',
    sorted.length === 1 ? '就绪队列仅此一条' : `队列共 ${sorted.length} 条，取排序首位`,
  ]
  return {
    task,
    reasons,
    queueSize: sorted.length,
    alternatives: sorted.slice(1, 3).map((entry) => ({ id: entry.id, title: entry.title, priority: entry.priority })),
  }
}

export async function taskCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'list'
  if (action === 'create' || action === 'update') rejectRemovedFlags(flags, ['urgency', 'tags', 'tag'], `task ${action}`)
  if (action === 'list') rejectRemovedFlags(flags, ['tag', 'tags', 'urgency'], 'task list')
  // The stage layer is retired (org v2): --stage is a loud error, never ignored.
  if (['create', 'update', 'list', 'ready'].includes(action)) rejectRetiredStageFlag(flags, `task ${action}`)
  switch (action) {
    case 'create': {
      // --title or the first positional after the subcommand (`ptask task create "标题"`).
      const positionalTitle = ctx.positional && ctx.positional[1]
      const title = one(flags.title) || (positionalTitle && positionalTitle !== true ? positionalTitle : undefined)
      if (!title || title === true) throw new TodoError('INVALID', 'task create 需要 --title')
      const titleSan = sanitizeEdgeText(String(title))
      if (titleSan.cleaned) warnSanitized('task title')
      const holder = one(flags.holder)
      const notes = one(flags.notes)
      const noteHints = noteWarnings(notes)
      const goalFlag = one(flags.goal)
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'create',
          title: titleSan.value,
          parentId: one(flags.parent) || undefined,
          priority: one(flags.priority) || undefined,
          notes: typeof notes === 'string' ? notes : undefined,
          goal: goalFlag && goalFlag !== true ? String(goalFlag) : undefined,
          milestoneCode: await resolveMilestoneArg(ctx, milestoneOf(flags), 'task create'),
          role: bool(flags.container) ? 'container' : undefined,
          by: ctx.actor,
          person: ctx.person,
          // New tasks default to the current user/session as owner, but stay
          // open and ready. --holder assigns someone else; --claim stays as a
          // compatibility spelling for the same default.
          holder: holder && holder !== true ? String(holder) : ctx.person,
          // T-0319: --blocked-by deps are created atomically with the task in
          // one transaction. The old two-step (create, then dep_add per id)
          // could orphan the task when a dep id did not exist, and printed
          // the success JSON before the deps failed.
          dependsOn: list(flags['blocked-by']).length
            ? list(flags['blocked-by']).map((depId) => ({ id: depId, type: one(flags['dep-type']) || 'hard' }))
            : undefined,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      if (bool(flags.json)) writeJson({ ...resultPayload('create', result), noteWarnings: noteHints })
      else {
        write(`${result.message}${result.warning ? `\n⚠ ${result.warning}` : ''}`)
        for (const hint of noteHints) write(`⚠ ${hint}`)
      }
      return
    }
    case 'create-batch': {
      // T-0324: batch planning registration — the whole list validates first,
      // then commits in one transaction (service create_batch).
      const file = (ctx.positional && ctx.positional[1]) || one(flags.file)
      if (!file || file === true) throw new TodoError('INVALID', 'create-batch 已移除（无直接替代）：请逐条 ptask task create')
      let raw
      try {
        raw = readFileSync(String(file), 'utf8')
      } catch (error) {
        throw new TodoError('NOT_FOUND', `清单读取失败：${file}：${error.message}`)
      }
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
      const format = one(flags.format) === 'md' ? 'md' : 'json'
      let payloadText = raw
      if (format === 'md') {
        const fence = /```json\s*([\s\S]*?)```/i.exec(raw)
        if (!fence) throw new TodoError('INVALID', 'md 清单需要包含一个 ```json 围栏块（结构化任务数组）')
        payloadText = fence[1]
      }
      let parsed
      try {
        parsed = JSON.parse(payloadText)
      } catch (error) {
        throw new TodoError('PARSE_ERROR', `清单解析失败 ${file}（${format}）：${error.message}`)
      }
      const tasks = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.tasks) ? parsed.tasks : null
      if (!tasks) throw new TodoError('INVALID', '清单格式：JSON 数组或 { "tasks": [...] }')
      const dryRun = bool(flags['dry-run'])
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'create_batch', tasks, dryRun, by: ctx.actor, person: ctx.person, session: ctx.session || undefined },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      if (bool(flags.json)) {
        writeJson({
          ok: true,
          action: 'create_batch',
          dryRun,
          created: result.created || null,
          keyMap: result.keyMap || null,
          plan: result.plan || null,
          message: result.message,
        })
        return
      }
      write(result.message)
      const rows = result.plan || result.created || []
      for (const row of rows) {
        const deps = row.dependsOn && row.dependsOn.length ? ` 依赖 ${row.dependsOn.join('、')}` : ''
        const parent = row.parentId ? ` 父 ${row.parentId}` : row.parent ? ` 父 ${row.parent}` : ''
        const milestone = row.milestoneName ? ` [${row.milestoneName}]` : ''
        write(`  ${row.key} → ${row.id || '（未分配）'} ${row.title}${milestone}${parent}${deps}`)
      }
      if (dryRun) write('未写库；去掉 --dry-run 执行。')
      return
    }
    case 'list': {
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const archived = bool(flags.archived)
      const status = one(flags.status)
      const milestoneFilter = resolveMilestoneFilter(state, milestoneOf(flags))
      const query = String(one(flags.query) || '').trim().toLowerCase()
      let tasks = archived ? state.archived : state.board.tasks
      tasks = tasks.filter((task) => {
        if (status && status !== true && status !== 'all' && task.status !== String(status)) return false
        if (milestoneFilter && task.milestoneCode !== milestoneFilter) return false
        if (bool(flags.blocked) && task.effectiveStatus !== 'blocked') return false
        if (bool(flags.ready) && !task.isReady) return false
        if (query && !`${task.id} ${task.title}`.toLowerCase().includes(query)) return false
        return true
      })
      const requested = Number(one(flags.limit))
      const limit = bool(flags.all) ? tasks.length : Number.isFinite(requested) && requested > 0 ? requested : 20
      // T-0540: an explicit --limit/--all means "show this many rows" — renderList then
      // honors the count without a character cap (the old silent 3000-char cut made
      // large ledgers look like their first ~30 rows were the whole ledger).
      const explicitLimit = bool(flags.all) || (Number.isFinite(requested) && requested > 0)
      if (bool(flags.json)) {
        writeJson({
          ok: true,
          action: 'list',
          root: ctx.root,
          revision: state.board.revision,
          counts: state.counts,
          archived,
          view: 'list',
          tasks: (bool(flags.full) ? tasks.slice(0, limit) : tasks.slice(0, limit).map(viewPick)),
          total: tasks.length,
        })
        return
      }
      write(renderList(tasks, { limit, archived, explicitLimit, title: archived ? '归档任务' : '任务列表' }))
      return
    }
    case 'get':
    case 'show': {
      const id = idOf(ctx, flags, action === 'get' ? 'get' : 'show')
      const view = action === 'get' ? 'full' : bool(flags.full) ? 'full' : bool(flags.context) ? 'context' : 'brief'
      if (view === 'full') {
        const detail = await getTask(ctx.root, ctx.config, id, { cwd: ctx.cwd })
        if (bool(flags.json)) {
          writeJson({
            ok: true,
            action: 'show',
            view,
            task: detail.task,
            parent: detail.parent,
            children: detail.children,
            history: flags['no-history'] === true ? [] : detail.history,
            archived: detail.archived,
            version: detail.version,
            milestone: detail.milestone,
            preconditions: detail.preconditions,
            blocking: detail.blocking,
            blockers: detail.task.blockers,
            relatedCommits: detail.relatedCommits,
          })
          return
        }
        write(
          formatTaskText(detail.board, detail.task, flags['no-history'] === true ? [] : detail.history, {
            effectiveStatus: detail.task.effectiveStatus,
            milestoneName: detail.milestone?.name,
            versionName: detail.version?.name,
            blocking: detail.blocking,
            relatedCommits: detail.relatedCommits,
            maxNotes: bool(flags.full) ? 0 : 300,
          }),
        )
        return
      }
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const task = findTask(state, id)
      // T-0546: carry the global-SQLite migration hint when legacy store remnants exist.
      if (!task) throw new TodoError('NOT_FOUND', taskNotFoundMessage(ctx.root, id))
      const text = view === 'context' ? renderContext(state, task) : renderBrief(state, task)
      if (bool(flags.json)) {
        const payload = {
          ok: true,
          action: 'show',
          view,
          root: ctx.root,
          revision: state.board.revision,
          task: viewPick(task),
          text,
        }
        if (view === 'brief') {
          payload.goal = task.context?.goal || null
          payload.progress = task.context?.progress || null
          payload.decisions = (task.context?.decisions || []).slice(-2)
          payload.openLoops = (task.context?.openLoops || []).length
          payload.blockers = task.blockers || []
        } else {
          const tasks = new Map([...state.board.tasks, ...state.archived].map((entry) => [entry.id, entry]))
          payload.parent = task.parentId && tasks.get(task.parentId) ? viewPick(tasks.get(task.parentId)) : null
          payload.children = state.board.tasks.filter((entry) => entry.parentId === task.id).map(viewPick)
          payload.dependsOn = (task.dependsOn || []).map((entry) => ({
            ...entry,
            title: tasks.get(entry.id)?.title || null,
            status: tasks.get(entry.id)?.status || null,
          }))
          payload.blocking = (task.blocking || []).map((entry) => ({
            ...entry,
            title: tasks.get(entry.id)?.title || null,
            status: tasks.get(entry.id)?.status || null,
          }))
          payload.preconditions = task.preconditions || []
          payload.resources = task.resources || []
          payload.causedBy = task.causedBy || []
          payload.openLoops = (task.context?.openLoops || []).length
        }
        writeJson(payload)
        return
      }
      write(text)
      return
    }
    case 'update': {
      const id = idOf(ctx, flags, 'update')
      const payload = { action: 'update', id, by: ctx.actor, person: ctx.person }
      let changed = false
      for (const [flag, field] of [
        ['title', 'title'],
        ['priority', 'priority'],
        ['notes', 'notes'],
        ['status', 'status'],
        ['role', 'role'],
        ['goal', 'goal'],
      ]) {
        if (flags[flag] !== undefined) {
          let value = String(one(flags[flag]))
          if (field === 'title') {
            const san = sanitizeEdgeText(value)
            if (san.cleaned) warnSanitized('task title')
            value = san.value
          }
          payload[field] = value
          changed = true
        }
      }
      if (flags.milestone !== undefined) {
        payload.milestoneCode = await resolveMilestoneArg(ctx, milestoneOf(flags), 'task update')
        changed = true
      }
      if (flags.parent !== undefined) {
        payload.parentId = one(flags.parent) === '' ? null : String(one(flags.parent))
        changed = true
      }
      if (flags.force !== undefined) payload.force = bool(flags.force)
      if (flags.version !== undefined) payload.version = String(one(flags.version))
      if (flags.evidence !== undefined || flags['evidence-file'] !== undefined) {
        const evidence = evidenceOf(flags)
        if (evidence !== undefined) {
          payload.evidence = evidence
          changed = true
        }
      }
      if (!changed) throw new TodoError('INVALID', 'task update 至少需要一个字段：--title/--priority/--notes/--parent/--milestone/--role/--goal')
      const result = await act(ctx.root, ctx.config, payload, ctx.actor, { cwd: ctx.cwd })
      if (!bool(flags.json) && result.warning) result.message = `${result.message || ''}\n⚠ ${result.warning}`
      emit(ctx, flags, 'update', result)
      return
    }
    case 'ready': {
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const milestoneFilter = resolveMilestoneFilter(state, milestoneOf(flags))
      const requested = Number(one(flags.limit))
      const limit = bool(flags.all) ? 0 : Number.isFinite(requested) && requested > 0 ? requested : 3
      const explicitLimit = bool(flags.all) || (Number.isFinite(requested) && requested > 0)
      let tasks = state.board.tasks.filter((task) => task.isReady)
      if (milestoneFilter) tasks = tasks.filter((task) => task.milestoneCode === milestoneFilter)
      if (bool(flags.json)) {
        writeJson({
          ok: true,
          action: 'ready',
          counts: state.counts,
          view: 'list',
          tasks: (limit > 0 ? tasks.slice(0, limit) : tasks).map(viewPick),
          total: tasks.length,
        })
        return
      }
      if (!tasks.length) {
        write('当前没有就绪任务（ptask task list --ready 为空）。')
        return
      }
      write(renderList(tasks, { limit: limit > 0 ? limit : tasks.length, explicitLimit, title: '就绪任务' }))
      return
    }
    case 'start': {
      const id = idOf(ctx, flags, 'start')
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'start', id, by: ctx.actor, person: ctx.person, session: ctx.session || undefined },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      warnNoSession(ctx, 'start', flags)
      if (bool(flags.json)) writeJson(resultPayload('start', result))
      else {
        write(formatStartBrief(result.brief, { full: bool(flags.full) }))
        if (result.versionActivation && result.versionActivation.text) write(result.versionActivation.text)
      }
      return
    }
    case 'takeover': {
      const id = idOf(ctx, flags, 'takeover')
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'takeover', id, by: ctx.actor, person: ctx.person, session: ctx.session || undefined, force: bool(flags.force) },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      warnNoSession(ctx, 'takeover', flags)
      if (bool(flags.json)) writeJson(resultPayload('takeover', result))
      else {
        write(result.message)
        write(formatStartBrief(result.brief, { full: bool(flags.full) }))
      }
      return
    }
    case 'done': {
      const id = idOf(ctx, flags, 'done')
      const evidence = evidenceOf(flags)
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'done',
          id,
          by: ctx.actor,
          person: ctx.person,
          version: one(flags.version) || undefined,
          evidence,
          force: bool(flags.force),
          backfill: bool(flags.backfill),
          allowEmptyEvidence: bool(flags['allow-empty-evidence']),
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      warnNoSession(ctx, 'done', flags)
      if (bool(flags.json)) writeJson(resultPayload('done', result))
      else {
        write(
          result.message +
            (result.versionWarning ? `\n⚠ ${result.versionWarning}` : '') +
            (result.warning ? `\n⚠ ${result.warning}` : '') +
            (result.unlocked.length ? `\n被解锁：${result.unlocked.join('、')}` : '') +
            doneMilestoneHint(result) +
            (result.docHint ? `\n${result.docHint}` : ''),
        )
      }
      return
    }
    case 'release': {
      const id = idOf(ctx, flags, 'release')
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'release', id, by: ctx.actor, person: ctx.person, note: one(flags.note) || undefined, force: bool(flags.force) },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      warnNoSession(ctx, 'release', flags)
      if (bool(flags.json)) writeJson(resultPayload('release', result))
      else {
        // T-0320: a no-op release (nothing was held) prints just the message —
        // no handoff lines echoing untouched state.
        if (result.noop) {
          write(result.message)
          return
        }
        const handoff = result.handoff
        write(
          [
            result.message || `已释放 ${id}`,
            handoff?.progress ? `进度：${handoff.progress}` : '',
            handoff?.openLoops?.length ? `未关闭：${handoff.openLoops.map((entry) => entry.text).join('；')}` : '',
            `下一步：${handoff?.nextStep || 'task start'}`,
          ]
            .filter(Boolean)
            .join('\n'),
        )
      }
      return
    }
    case 'handoff': {
      // T-0325: one-shot hand-off — release + persisted structured handoff.
      const id = idOf(ctx, flags, 'handoff')
      const note = one(flags.note)
      if (!note || note === true) throw new TodoError('INVALID', 'handoff 需要 --note "交接内容"')
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'handoff',
          id,
          note: String(note),
          next: one(flags.next) || undefined,
          waitingOn: one(flags['waiting-on']) || undefined,
          force: bool(flags.force),
          by: ctx.actor,
          person: ctx.person,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      warnNoSession(ctx, 'handoff', flags)
      if (bool(flags.json)) writeJson(resultPayload('handoff', result))
      else {
        const handoff = result.handoff
        write(
          [
            result.message,
            handoff?.note ? `已做：${handoff.note}` : '',
            handoff?.next ? `下一步：${handoff.next}` : '',
            handoff?.waitingOn ? `等待：${handoff.waitingOn}` : '',
            handoff?.openLoops?.length ? `未关闭：${handoff.openLoops.map((entry) => entry.text).join('；')}` : '',
            `下一位：ptask task start ${id}（简报含完整交接）`,
          ]
            .filter(Boolean)
            .join('\n'),
        )
      }
      return
    }
    case 'block': {
      const id = idOf(ctx, flags, 'block')
      const reason = one(flags.reason)
      if (!reason || reason === true) throw new TodoError('INVALID', 'task block 需要 --reason')
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: 'block',
          id,
          by: ctx.actor,
          person: ctx.person,
          reason: String(reason),
          // T-0327: optional structured block metadata.
          waitingOn: one(flags['waiting-on']) || undefined,
          owner: one(flags.owner) || undefined,
          reviewOn: one(flags['review-on']) || undefined,
          // T-0542: scheduled-wait subtype (date-driven block, not decision-driven).
          scheduledFor: one(flags['scheduled-for']) || undefined,
          // T-0380 (R19): optional structured decision request (JSON string).
          decision: one(flags['decision']) || undefined,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      // T-0391: surface the service advisory in text mode (JSON carries it via
      // the `warning` field whitelist in resultPayload).
      if (result.warning && !flags.json) result.message = `${result.message || ''}\n⚠ ${result.warning}`
      if (result.suggestedDecision && !flags.json) {
        result.message = `${result.message || ''}\n建议问题选项：${result.suggestedDecision.options.map((option) => option.label).join(' / ')}；核实后用 --decision 写卡重试，或经 composer 直接发送指令。`
      }
      emit(ctx, flags, 'block', result)
      return
    }
    case 'unblock': {
      const id = idOf(ctx, flags, 'unblock')
      const result = await act(ctx.root, ctx.config, { action: 'unblock', id, by: ctx.actor, person: ctx.person }, ctx.actor, { cwd: ctx.cwd })
      emit(ctx, flags, 'unblock', result)
      return
    }
    case 'reopen': {
      const id = idOf(ctx, flags, 'reopen')
      const result = await act(ctx.root, ctx.config, { action: 'reopen', id, by: ctx.actor, person: ctx.person }, ctx.actor, { cwd: ctx.cwd })
      emit(ctx, flags, 'reopen', result)
      return
    }
    case 'dep': {
      const sub = (ctx.positional && ctx.positional[1]) || 'list'
      const id = one(flags.id) || (ctx.positional && ctx.positional[2])
      if (!id || id === true) throw new TodoError('INVALID', `task dep ${sub} 需要任务 ID`)
      // T-0550: dep subcommands reject unknown flags loudly. The old surface
      // silently ignored e.g. --dep-type on `dep add` (the type flag was --type),
      // so a dependency could be added with the wrong type and no warning.
      // `by` is a long-standing test-harness convention appended to every call;
      // production identity flows through --actor, so `by` stays accepted-but-inert.
      const DEP_GLOBAL_FLAGS = ['project', 'root', 'actor', 'by', 'json', 'dry-run', 'config']
      const DEP_SUB_FLAGS = {
        list: ['id'],
        add: ['id', 'blocked-by', 'on', 'type', 'dep-type', 'note'],
        remove: ['id', 'blocked-by', 'on'],
        update: ['id', 'blocked-by', 'on', 'type', 'dep-type', 'note'],
      }
      if (!DEP_SUB_FLAGS[sub]) throw new TodoError('INVALID', `task dep 子命令：list / add / remove / update（收到：${sub}）`)
      const unknownDepFlags = Object.keys(flags).filter((name) => !DEP_GLOBAL_FLAGS.includes(name) && !DEP_SUB_FLAGS[sub].includes(name))
      if (unknownDepFlags.length) throw new TodoError('INVALID', `task dep ${sub} 不支持 ${unknownDepFlags.map((name) => `--${name}`).join('、')}——旗标不再被静默忽略，请检查拼写`)
      if (sub === 'list') {
        const detail = await getTask(ctx.root, ctx.config, String(id), { cwd: ctx.cwd })
        if (bool(flags.json)) {
          writeJson({ ok: true, action: 'dep_list', id: detail.task.id, dependsOn: detail.task.dependsOn, blocking: detail.blocking })
          return
        }
        const lines = [`${detail.task.id} 依赖：`]
        if (!detail.task.dependsOn.length) lines.push('  （无）')
        for (const dep of detail.task.dependsOn) lines.push(`  - ${dep.id}（${dep.type}）${dep.note ? ` ${dep.note}` : ''}`)
        lines.push('被依赖：')
        if (!detail.blocking.length) lines.push('  （无）')
        for (const entry of detail.blocking) lines.push(`  - ${entry.id}（${entry.type}）`)
        write(lines.join('\n'))
        return
      }
      // T-0550: comma/repeated --blocked-by (parity with create); the single
      // positional form (`dep add <id> <dep>`) still works for one edge.
      const depIds = list(flags['blocked-by'])
      if (!depIds.length && one(flags.on) && one(flags.on) !== true) depIds.push(String(one(flags.on)))
      if (!depIds.length && ctx.positional && ctx.positional[3] && ctx.positional[3] !== true) depIds.push(String(ctx.positional[3]))
      if (!depIds.length) throw new TodoError('INVALID', `task dep ${sub} 需要 --blocked-by <ID[,ID...]>`)
      const depType = one(flags['dep-type']) || one(flags.type)
      const depAction = sub === 'add' ? 'dep_add' : sub === 'update' ? 'dep_update' : 'dep_remove'
      const result = await act(
        ctx.root,
        ctx.config,
        {
          action: depAction,
          id: String(id),
          dependsOn: depIds,
          ...(depType ? { type: String(depType) } : {}),
          ...(flags.note !== undefined && flags.note !== true ? { note: String(flags.note) } : {}),
          by: ctx.actor,
        },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      emit(ctx, flags, depAction, result)
      return
    }
    case 'suggest': {
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const pick = recommend(state)
      // R9: unread boss instructions are top priority — surface them at this
      // "what should I work on?" decision point too (advisory, never gates the
      // recommendation), consistent with status/closeout/next/continue.
      let inboxUnread = 0
      try {
        inboxUnread = listInbox(ctx.root).unread || 0
      } catch {
        /* advisory only */
      }
      const inboxAdvice = inboxUnread
        ? `⚠ 老板指令 ${inboxUnread} 条未读（ptask inbox）；最高优先级——建议先响应指令，再开工下方任务。`
        : null
      if (bool(flags.json)) {
        writeJson({ ok: true, action: 'suggest', bossInboxUnread: inboxUnread, ...pick })
        return
      }
      if (!pick.task) {
        const lines = ['当前没有就绪任务；先处理阻塞项或新建可开工任务。']
        if (inboxAdvice) lines.push(inboxAdvice)
        write(lines.join('\n'))
        return
      }
      const lines = [`建议开工：${pick.task.id} [${pick.task.priority}] ${pick.task.title}`]
      if (inboxAdvice) lines.push(inboxAdvice)
      lines.push('理由：', ...pick.reasons.map((reason) => `  - ${reason}`))
      if (pick.alternatives.length) lines.push(`备选：${pick.alternatives.map((entry) => `${entry.id} ${entry.title}`).join('；')}`)
      write(lines.join('\n'))
      return
    }
    case 'sync-parents': {
      const result = await act(
        ctx.root,
        ctx.config,
        { action: 'sync_parents', dryRun: bool(flags['dry-run']), by: ctx.actor, person: ctx.person },
        ctx.actor,
        { cwd: ctx.cwd },
      )
      if (bool(flags.json)) {
        writeJson({
          ok: true,
          action: 'sync_parents',
          count: result.count,
          dryRun: result.dryRun,
          changes: result.changes,
          message: result.message,
        })
        return
      }
      const lines = [result.message]
      for (const change of result.changes) {
        lines.push(`  ${change.id} ${change.title}：${change.from} → ${change.to}（${change.children} 子，归档 ${change.archivedChildren}）`)
      }
      if (result.dryRun) lines.push('未写盘；去掉 --dry-run 执行。')
      write(lines.join('\n'))
      return
    }
    case 'status': {
      const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
      const summary = renderSummary(state, { limit: 2, maxChars: 400 })
      // Boss instruction channel: surface unread instructions (advisory,
      // never gates — work spawned by instructions becomes ordinary tasks).
      let inboxUnread = 0
      try {
        inboxUnread = listInbox(ctx.root).unread || 0
      } catch {
        /* advisory only */
      }
      // T-0327: blocked tasks grouped by who/what they wait on.
      const blockedTasks = state.board.tasks.filter((task) => task.status === 'blocked')
      // T-0542: date-driven scheduled waits form their own group (not 待拍板).
      const waitingCounts = { client: 0, boss: 0, tech: 0, other: 0, scheduled: 0, unclassified: 0 }
      for (const task of blockedTasks) waitingCounts[task.blockMeta?.scheduledFor ? 'scheduled' : (task.blockMeta?.waitingOn || 'unclassified')] += 1
      if (bool(flags.json)) {
        writeJson({
          ok: true,
          action: 'status',
          root: ctx.root,
          actor: ctx.actor,
          revision: state.board.revision,
          counts: state.counts,
          currentVersion: state.currentVersion,
          view: 'summary',
          summary,
          blockedByWaiting: blockedTasks.length ? waitingCounts : null,
          bossInboxUnread: inboxUnread,
          milestoneWarnings: milestoneHealthWarnings(state.milestones, state.board.tasks, state.archived),
        })
        return
      }
      const textLines = [summary]
      if (state.currentVersion) {
        const current = state.currentVersion
        textLines.push(
          `当前版本：${current.code}${current.name ? ` ${current.name}` : ''} [${current.status}] 任务 ${current.progress.done}/${current.progress.total}（ptask version list 查看全部版本）`,
        )
      }
      if (inboxUnread) {
        textLines.push(`⚠ 老板指令 ${inboxUnread} 条未读（ptask inbox 查看；最高优先级响应，处理后 ack/done）`)
      }
      if (blockedTasks.length) {
        const label = { client: '客户', boss: '老板/决策', tech: '技术/依赖', other: '其他', scheduled: '定时等待', unclassified: '未分类' }
        const parts = Object.entries(waitingCounts).filter(([, count]) => count > 0).map(([key, count]) => `${label[key]} ${count}`)
        textLines.push(`阻塞按等待对象：${parts.join(' · ')}（block --waiting-on/--owner/--review-on/--scheduled-for 细化）`)
      }
      // org v2: milestone health advisories ride along (read-only; never gate).
      const milestoneAdvisory = formatMilestoneWarnings(milestoneHealthWarnings(state.milestones, state.board.tasks, state.archived))
      if (milestoneAdvisory) textLines.push(milestoneAdvisory)
      write(textLines.join('\n'))
      return
    }
    default:
      throw new TodoError('INVALID', `未知任务子命令：${action}（create/list/show/update/ready/start/done/release/block/dep/suggest/sync-parents）`)
  }
}
