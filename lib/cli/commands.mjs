/**
 * Core agent-facing commands. Every mutation goes through `service.act()`;
 * every read through `getState`/`getTask`/`getTimeline`, so the CLI, the Web
 * view and (historically) the removed tools always agreed.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import {
  act,
  getState,
  getTask,
  getTimeline,
} from '../service.js'
import { storeFor, writeAtomic } from '../store.js'
import { globalDatabasePath, initializeProject, projectExists } from '../database.js'
import { emptyBoard, isContainer, sortTasks, TodoError } from '../model.js'
import { formatAgentSummary, formatBoardText, formatTaskText, formatTimeline } from '../format.js'
import { evaluateCloseout, formatCloseout } from '../closeout.js'
import { milestoneHealthWarnings, formatMilestoneWarnings } from '../milestone-health.js'
import { readBranchAuditCache } from '../branch-audit.js'
import { listInbox } from '../boss-inbox.js'
import { normalizeConfig, pathsOf } from '../config.js'
import { initOrg } from '../org.js'
import { one, list, bool } from './args.mjs'
import { rejectRemovedFlags } from './removed.mjs'
import { touchHeartbeat } from '../presence.js'
import { write, writeJson, resultPayload, doneMilestoneHint } from './output.mjs'
import { noteWarnings } from './note-guard.mjs'
import { rejectRetiredStageFlag } from './removed.mjs'

function pick(task) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    holder: task.holder,
    parentId: task.parentId,
  }
}

function leaves(board, status) {
  return sortTasks(board.tasks.filter((task) => task.status === status && !isContainer(task, board.tasks)))
}

function requireId(ctx, flags, action) {
  const id = one(flags.id) || (ctx.positional && ctx.positional[0])
  if (!id || id === true) throw new TodoError('INVALID', `${action} 需要任务 ID，例如 T-0007`)
  return String(id)
}

export async function status(ctx, flags) {
  const state = await getState(ctx.root, ctx.config)
  const doing = leaves(state.board, 'doing')
  const ready = sortTasks(state.board.tasks.filter((task) => task.isReady === true))
  const next = ready.slice(0, 3)
  const summary = formatAgentSummary(state.board, 2, { ready })
  // org v2: milestone health resolves tasks directly via task.milestoneCode.
  const milestoneWarnings = milestoneHealthWarnings(state.milestones, state.board.tasks, state.archived)
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'status',
      root: ctx.root,
      actor: ctx.actor,
      revision: state.board.revision,
      counts: state.counts,
      currentVersion: state.currentVersion,
      doing: doing.map(pick),
      ready: ready.map(pick),
      next: next.map(pick),
      summary,
      milestoneWarnings,
    })
    return
  }
  const lines = [summary]
  if (state.currentVersion) {
    const current = state.currentVersion
    lines.push(
      `当前版本：${current.code}${current.name ? ` ${current.name}` : ''} [${current.status}] 任务 ${current.progress.done}/${current.progress.total}（ptask version list 查看全部版本）`,
    )
  }
  const advisory = formatMilestoneWarnings(milestoneWarnings)
  if (advisory) lines.push('', advisory)
  write(lines.join('\n'))
}

/**
 * Closeout gate: is the ledger clear (no leaf open/doing) enough to end an
 * autonomous run? Read-only; never claims or mutates. The task-mode prompt runs
 * this before finishing a round or marking the DSH goal complete so `open` is
 * reconciled alongside `doing` instead of being forgotten.
 */
export async function closeoutCommand(ctx, flags) {
  const state = await getState(ctx.root, ctx.config, { cwd: ctx.cwd })
  const result = evaluateCloseout(state.board)
  // T-0385: milestone health advisories (read-only; never gate closeout, same
  // posture as branchWarnings — surface org-layer misuse for the agent to fix).
  const milestoneWarnings = milestoneHealthWarnings(state.milestones, state.board.tasks, state.archived)
  // T-0321: cached branch-overdue warnings ride along (closeout stays git-free
  // and fast); refresh via `ptask worktree audit` or `ptask doctor`.
  const cachedAudit = ctx.config.branchAudit?.enabled === false ? null : await readBranchAuditCache(ctx.root, ctx.config)
  const audit = cachedAudit?.fresh ? cachedAudit.data : null
  // Boss instruction channel: unread instructions are an advisory reminder
  // (they never gate closeout; instruction work becomes ordinary tasks).
  let inboxUnread = 0
  try {
    inboxUnread = listInbox(ctx.root).unread || 0
  } catch {
    /* advisory only */
  }
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'closeout',
      root: ctx.root,
      revision: state.board.revision,
      ...result,
      bossInboxUnread: inboxUnread,
      milestoneWarnings,
      branchWarnings: audit ? audit.warnings : null,
      branchAudit: audit
        ? { generatedAt: audit.generatedAt, bySeverity: audit.summary.bySeverity }
        : { available: false, hint: '运行 ptask worktree audit 或 ptask doctor 刷新分支审计缓存' },
    })
    return
  }
  const textLines = [formatCloseout(result)]
  if (inboxUnread) {
    textLines.push(`⚠ 老板指令 ${inboxUnread} 条未读（ptask inbox）；收口前确认已响应或已转任务跟踪。`)
  }
  if (audit && audit.warnings.length) {
    textLines.push(
      `⚠ 分支逾期警告 ${audit.warnings.length} 条（红 ${audit.summary.bySeverity.red} / 橙 ${audit.summary.bySeverity.orange} / 黄 ${audit.summary.bySeverity.yellow}）；ptask worktree audit 查看明细。收口前请逐条处置或说明保留原因。`,
    )
  }
  const milestoneAdvisory = formatMilestoneWarnings(milestoneWarnings)
  if (milestoneAdvisory) textLines.push(milestoneAdvisory)
  write(textLines.join('\n'))
}

export async function listCommand(ctx, flags) {
  rejectRemovedFlags(flags, ['tag', 'tags'], 'list')
  const state = await getState(ctx.root, ctx.config)
  if (bool(flags.archived)) {
    const tasks = state.archived
    if (bool(flags.json)) {
      writeJson({ ok: true, action: 'list', archived: true, root: ctx.root, tasks })
      return
    }
    if (!tasks.length) {
      write('归档里没有符合条件的任务。')
      return
    }
    const lines = [`已归档 ${tasks.length} 条（${state.archivePath}）`]
    for (const task of tasks) {
      lines.push(
        `${task.id} [${task.priority}] ${task.title} — 完成 ${task.doneAt || '—'} · 版本 ${task.doneVersion || '—'} · 归档 ${task.archivedAt || '—'}`,
      )
    }
    write(lines.join('\n'))
    return
  }

  const statusFilter = one(flags.status) || 'all'
  const matches = state.board.tasks.filter((task) => {
    if (statusFilter !== 'all' && statusFilter !== true && task.status !== String(statusFilter)) return false
    return true
  })
  const keep = new Set()
  for (const task of matches) {
    keep.add(task.id)
    let parentId = task.parentId
    while (parentId) {
      keep.add(parentId)
      const parent = state.board.tasks.find((candidate) => candidate.id === parentId)
      parentId = parent ? parent.parentId : null
    }
  }
  const tasks = state.board.tasks.filter((task) => keep.has(task.id))
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'list',
      root: ctx.root,
      revision: state.board.revision,
      counts: state.counts,
      tasks,
    })
    return
  }
  write(formatBoardText({ ...state.board, tasks }))
}

export async function getCommand(ctx, flags) {
  const id = one(flags.id) || (ctx.positional && ctx.positional[0])
  if (!id || id === true) throw new TodoError('INVALID', 'get 需要任务 ID，例如 ptask get T-0007')
  const detail = await getTask(ctx.root, ctx.config, String(id))
  const history = flags['no-history'] === true ? [] : detail.history
  if (bool(flags.json)) {
    writeJson({ ok: true, action: 'get', task: detail.task, parent: detail.parent, children: detail.children, history, archived: detail.archived })
    return
  }
  write(formatTaskText(detail.board, detail.task, history))
}

export async function nextCommand(ctx, flags) {
  rejectRemovedFlags(flags, ['tag', 'tags'], 'next')
  // Boss instruction channel (R6): `next`/`continue` is the zero-context "what
  // do I do now" command the skill points at. Unread instructions are the
  // contract's top priority, so surface them here too (advisory — they never
  // gate the claim; instruction work becomes ordinary tasks). Matches the
  // status/closeout advisory pattern.
  let inboxUnread = 0
  try {
    inboxUnread = listInbox(ctx.root).unread || 0
  } catch {
    /* advisory only */
  }
  const inboxAdvice = inboxUnread
    ? `⚠ 老板指令 ${inboxUnread} 条未读（ptask inbox）；最高优先级响应——先确认是否响应指令，再继续任务。`
    : null
  const parsed = Number(one(flags.limit))
  const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(20, Math.floor(parsed)) : 1
  const result = await act(
    ctx.root,
    ctx.config,
    { action: 'claim_batch', by: ctx.actor, person: ctx.person, limit, force: bool(flags.force) },
    ctx.actor,
    { cwd: ctx.cwd },
  )
  if (!result.claimed || !result.claimed.length) {
    if (bool(flags.json)) writeJson({ ok: true, action: 'next', claimed: [], bossInboxUnread: inboxUnread, message: result.message })
    else {
      const lines = ['当前没有可领取的任务（未开始叶子任务）。']
      if (inboxAdvice) lines.push(inboxAdvice)
      write(lines.join('\n'))
    }
    return
  }
  // R7: pass cwd so relatedCommits/gitAuthors resolve from the current
  // checkout (subdir/worktree) like every other getTask caller — previously
  // this was the only getTask call without {cwd}, silently falling back to root.
  const detail = await getTask(ctx.root, ctx.config, result.claimed[0], { cwd: ctx.cwd })
  const reason =
    `${detail.task.priority} · 硬依赖与前置条件已满足 · 未被指派；` +
    '按 优先级 → 创建时间 取队列首位（只读建议见 ptask task suggest）'
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'next',
      claimed: result.claimed,
      skipped: result.skipped,
      available: result.available,
      task: detail.task,
      reason,
      bossInboxUnread: inboxUnread,
      message: result.message,
    })
    return
  }
  const lines = [`已领取 ${result.claimed.join('、')}`, `选择理由：${reason}`]
  if (result.skipped && result.skipped.length) lines.push(`跳过 ${result.skipped.map((item) => item.id).join('、')}`)
  if (inboxAdvice) lines.push(inboxAdvice)
  lines.push('', formatTaskText(detail.board, detail.task, detail.history))
  write(lines.join('\n'))
}

/**
 * Zero-context "continue development": claim the next batch (3 by default).
 * This is the one command the skill points at for 「继续开发」.
 */
export async function continueCommand(ctx, flags) {
  const limit = flags.limit === undefined ? 3 : flags.limit
  return nextCommand(ctx, { ...flags, limit })
}

export async function createCommand(ctx, flags) {
  rejectRemovedFlags(flags, ['urgency', 'tags', 'tag'], 'create')
  rejectRetiredStageFlag(flags, 'create')
  // --title or the first positional (`ptask create "标题"`).
  const positionalTitle = ctx.positional && ctx.positional[0]
  const title = one(flags.title) || (positionalTitle && positionalTitle !== true ? positionalTitle : undefined)
  if (!title || title === true) throw new TodoError('INVALID', 'create 需要 --title')
  const holder = one(flags.holder)
  const claim = bool(flags.claim)
  const notes = one(flags.notes)
  const noteHints = noteWarnings(notes)
  const result = await act(
    ctx.root,
    ctx.config,
    {
      action: 'create',
      title: String(title),
      parentId: one(flags.parent) || undefined,
      priority: one(flags.priority) || undefined,
      notes: typeof notes === 'string' ? notes : undefined,
      milestoneCode: one(flags.milestone) && one(flags.milestone) !== true ? String(one(flags.milestone)) : undefined,
      branch: one(flags.branch) && one(flags.branch) !== true ? String(one(flags.branch)) : undefined,
      by: ctx.actor,
      person: ctx.person,
      // New tasks default to the current person/session as owner, remain open
      // and ready, and may be claimed directly by anyone before work starts.
      holder: holder && holder !== true ? String(holder) : ctx.person,
    },
    ctx.actor,
    { cwd: ctx.cwd },
  )
  if (bool(flags.json)) writeJson({ ...resultPayload('create', result), noteWarnings: noteHints })
  else {
    write(result.message + (result.warning ? `\n⚠ ${result.warning}` : ''))
    for (const hint of noteHints) write(`⚠ ${hint}`)
  }
}

export async function claimCommand(ctx, flags) {
  const id = requireId(ctx, flags, 'claim')
  const result = await act(
    ctx.root,
    ctx.config,
    { action: 'claim', id, by: ctx.actor, person: ctx.person, force: bool(flags.force) },
    ctx.actor,
    { cwd: ctx.cwd },
  )
  if (bool(flags.json)) writeJson(resultPayload('claim', result))
  else write(result.message + (result.warning ? `\n⚠ ${result.warning}` : ''))
}

export async function releaseCommand(ctx, flags) {
  const id = requireId(ctx, flags, 'release')
  const result = await act(
    ctx.root,
    ctx.config,
    { action: 'release', id, by: ctx.actor, person: ctx.person, force: bool(flags.force) },
    ctx.actor,
    { cwd: ctx.cwd },
  )
  if (bool(flags.json)) writeJson(resultPayload('release', result))
  else write(result.message + (result.warning ? `\n⚠ ${result.warning}` : ''))
}

export async function blockCommand(ctx, flags) {
  const id = requireId(ctx, flags, 'block')
  const result = await act(
    ctx.root,
    ctx.config,
    { action: 'block', id, by: ctx.actor, person: ctx.person },
    ctx.actor,
    { cwd: ctx.cwd },
  )
  if (bool(flags.json)) writeJson(resultPayload('block', result))
  else write(result.message + (result.warning ? `\n⚠ ${result.warning}` : ''))
}

export async function doneCommand(ctx, flags) {
  const id = requireId(ctx, flags, 'done')
  const result = await act(
    ctx.root,
    ctx.config,
    {
      action: 'done',
      id,
      by: ctx.actor,
      person: ctx.person,
      version: one(flags.version) || undefined,
      evidence: one(flags.evidence) || undefined,
      force: bool(flags.force),
    },
    ctx.actor,
    { cwd: ctx.cwd },
  )
  if (bool(flags.json)) writeJson(resultPayload('done', result))
  else write(result.message + (result.warning ? `\n⚠ ${result.warning}` : '') + doneMilestoneHint(result) + (result.docHint ? `\n${result.docHint}` : ''))
}

export async function updateCommand(ctx, flags) {
  rejectRemovedFlags(flags, ['urgency', 'tags', 'tag'], 'update')
  rejectRetiredStageFlag(flags, 'update')
  const id = requireId(ctx, flags, 'update')
  const payload = { action: 'update', id, by: ctx.actor, person: ctx.person }
  let changed = false
  for (const [flag, field] of [
    ['title', 'title'],
    ['priority', 'priority'],
    ['notes', 'notes'],
    ['milestone', 'milestoneCode'],
    ['branch', 'branch'],
  ]) {
    if (flags[flag] !== undefined) {
      payload[field] = String(one(flags[flag]))
      changed = true
    }
  }
  if (flags.parent !== undefined) {
    payload.parentId = one(flags.parent) === '' ? null : String(one(flags.parent))
    changed = true
  }
  if (!changed) throw new TodoError('INVALID', 'update 至少需要一个字段：--title/--priority/--notes/--parent/--milestone/--branch')
  const result = await act(ctx.root, ctx.config, payload, ctx.actor, { cwd: ctx.cwd })
  if (bool(flags.json)) writeJson(resultPayload('update', result))
  else write(result.message + (result.warning ? `\n⚠ ${result.warning}` : ''))
}

export async function whoami(ctx, flags) {
  const paths = pathsOf(ctx.root, ctx.config)
  const board = storeFor(ctx.root, ctx.config).readSync()
  const info = ctx.actorInfo || { actor: ctx.actor, source: 'flag', gitName: '', hasPrefix: ctx.actor.includes(':') }
  const person = ctx.person || info.person || info.gitName || info.actor || ctx.actor
  const personSource = info.personSource || (info.gitName ? 'git' : info.source)
  // T-0317: make the session identity (and its absence) explicit — external
  // tools need PTASK_SESSION for cross-session lock protection.
  const sessionSource = ctx.session ? (String(process.env.PTASK_SESSION || '').trim() ? 'PTASK_SESSION' : 'DSH_SESSION_ID') : 'none'
  const data = {
    ok: true,
    root: ctx.root,
    actor: ctx.actor,
    actorSource: info.source,
    person,
    personSource,
    gitName: info.gitName,
    hasPrefix: info.hasPrefix,
    tool: ctx.tool,
    session: ctx.session || null,
    sessionSource,
    revision: board ? board.revision : null,
    tasks: board ? board.tasks.length : 0,
    paths: { ...paths, tags: undefined },
    config: {
      batch: ctx.config.batch,
      archive: ctx.config.archive,
      version: ctx.config.version,
      history: ctx.config.history,
      context: ctx.config.context,
    },
  }
  if (bool(flags.json)) {
    writeJson(data)
    return
  }
  const personLabel = { git: 'git user.name', 'project-username': '项目用户名', 'global-username': '全局用户名', flag: '--by', env: '环境变量', session: '会话', fallback: '系统回退' }[personSource] || personSource
  const lines = [
    `root     ${ctx.root}`,
    `actor    ${ctx.actor} (${info.source}, ${ctx.tool})`,
    `person   ${person}（${personLabel}）`,
    `session  ${ctx.session ? `${ctx.session}（${sessionSource}）` : '（无：PTASK_SESSION/DSH_SESSION_ID 均未设置）⚠ 跨会话锁定保护不生效；外部工具请设置 PTASK_SESSION（见 skill tools.md）'}`,
    `git name ${info.gitName || '（未配置）'}`,
    `prefix   ${info.hasPrefix ? '有工具前缀' : `缺少 ${'<agent>:'} 前缀（建议设置 PTASK_ACTOR）`}`,
    `database ${globalDatabasePath()}`,
    `config   ${paths.config}${existsSync(paths.config) ? '' : '（使用默认值）'}`,
    'snapshots 不在项目内保留；备份使用「插件 → 任务」配置区或 admin backup-export/import',
    `revision ${board ? board.revision : '—'} · tasks ${board ? board.tasks.length : 0}`,
  ]
  write(lines.join('\n'))
}

/** Lightweight lease renewal: refreshes only the session heartbeat, never task content. */
export async function pingCommand(ctx, flags) {
  const record = ctx.session ? touchHeartbeat(ctx.session, { command: 'ping' }) : null
  if (bool(flags.json)) {
    writeJson({
      ok: true,
      action: 'ping',
      session: ctx.session || null,
      heartbeat: record ? { id: record.id, lastSeenAt: record.lastSeenAt, lastCommand: record.lastCommand || 'ping' } : null,
      message: record ? `已续租会话心跳 ${ctx.session}` : '当前没有会话标识（未设置 PTASK_SESSION / DSH_SESSION_ID），未写心跳',
    })
    return
  }
  write(record ? `已续租会话心跳：${ctx.session}（${record.lastSeenAt}）` : '当前没有会话标识（未设置 PTASK_SESSION / DSH_SESSION_ID），未写心跳。')
}

export async function initCommand(ctx, flags) {
  const paths = pathsOf(ctx.root, ctx.config)
  const template = one(flags.template) === 'standard' ? 'standard' : 'simple'
  if (projectExists(ctx.root)) {
    write(`已存在任务库：${globalDatabasePath()}（项目 ${path.resolve(ctx.root)}）`)
    return
  }
  const board = emptyBoard(ctx.root.split(/[\\/]/).filter(Boolean).pop() || 'project')
  initializeProject(ctx.root, ctx.config, board)
  await initOrg(ctx.root, ctx.config)
  const lines = [`已初始化任务：${globalDatabasePath()}（项目 ${path.resolve(ctx.root)}）`]
  if (template === 'standard') {
    await writeAtomic(paths.config, `${JSON.stringify(normalizeConfig({}), null, 2)}\n`)
    lines.push(`已写入配置：${paths.config}`)
  }
  write(lines.join('\n'))
}

export async function timelineCommand(ctx, flags) {
  rejectRemovedFlags(flags, ['tag', 'tags'], 'timeline')
  if (String(one(flags.type) || '') === 'tag') throw new TodoError('INVALID', 'timeline 的 tag 事件类型已随标签功能移除')
  const data = await getTimeline(ctx.root, ctx.config, {
    scope: one(flags.scope) || 'project',
    taskId: one(flags.task) || undefined,
    q: one(flags.q) || undefined,
    type: one(flags.type) || undefined,
    includeAdmin: bool(flags.all) || one(flags.type) === 'admin',
    limit: Number(one(flags.limit)) || 20,
  })
  if (bool(flags.json)) {
    writeJson({ ok: true, action: 'timeline', ...data })
    return
  }
  write(formatTimeline(data))
}
