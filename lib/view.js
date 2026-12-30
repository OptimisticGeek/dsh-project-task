/**
 * Progressive task views for agents and terminals.
 *
 * One task board can be read at five levels. The level is chosen by the
 * command, not by dumping everything and letting the caller cut it down:
 *
 *   V0 summary  counts + the first ready-looking task       (ptask status)
 *   V1 list     ID/status/priority/title/milestone/holder   (ptask task list / task list --ready)
 *   V2 brief    goal/progress/2 decisions/blockers/next      (ptask task show)
 *   V3 context  relations: parent/children/deps/pre/resources (ptask task show --context)
 *   V4 full     every field + history + commits              (ptask task show --full)
 *
 * V0–V3 deliberately truncate with a visible hint. Only `--full` is allowed to
 * print long notes, and `--json` follows the selected view unless `--full` is
 * also present.
 */
import { STATUS_LABELS, counts, isContainer, sortTasks, progressNextStep } from './model.js'
import { shortSession } from './actor.js'

const DEFAULT_SUMMARY_MAX = 160
const DEFAULT_LIST_LIMIT = 20
const DEFAULT_LIST_MAX = 3000
const DEFAULT_BRIEF_MAX = 800
const DEFAULT_CONTEXT_MAX = 2500
const DEFAULT_CONTEXT_ITEM_CAP = 6

function clip(text, max) {
  const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

function truncated(text, max, hint = '--full 查看完整') {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…（${hint}）`
}

function statusLabel(task) {
  return STATUS_LABELS[task.status] || task.status
}

// org v2: a task's org position is its milestone (label v0.1.0-M1 / 需求池)
// and the version that milestone belongs to.
function milestoneOf(task, state) {
  if (task.milestoneLabel) return task.milestoneLabel
  if (task.milestoneName) return task.milestoneName
  const milestone = (state.milestones || []).find((entry) => entry.code === task.milestoneCode)
  return milestone?.milestoneLabel || task.milestoneCode || ''
}

function versionOf(task, state) {
  if (task.versionCode) return task.versionCode
  const milestone = (state.milestones || []).find((entry) => entry.code === task.milestoneCode)
  return milestone?.versionCode || ''
}

function taskMap(state) {
  const map = new Map()
  for (const task of state.board?.tasks || []) map.set(task.id, task)
  for (const task of state.archived || []) if (!map.has(task.id)) map.set(task.id, task)
  return map
}

function dependencyLabel(entry, tasks) {
  const target = tasks.get(entry.id)
  const title = target ? target.title : ''
  const status = target ? statusLabel(target) : '未知'
  return `${entry.id}${title ? ` ${title}` : ''}（${status}${entry.type ? ` · ${entry.type}` : ''}）`
}

function nextStepOf(task) {
  if (task.status === 'done') return '已完成'
  if (task.status === 'cancelled') return '已取消'
  const blockers = task.blockers || []
  const unmet = blockers.filter((entry) => entry.kind === 'precondition')
  const deps = blockers.filter((entry) => entry.kind === 'dependency')
  if (deps.length) return `等待 ${deps[0].id} 完成`
  if (unmet.length) return `先满足前置 ${unmet[0].id}`
  const loop = (task.context?.openLoops || [])[0]
  if (loop) return `先处理未关闭事项：${clip(loop.text, 60)}`
  if (task.context?.goal) return `按目标推进：${clip(task.context.goal, 80)}`
  if (task.context?.progress) {
    // T-0544: an explicit 下一步 section inside the progress wins; the fallback
    // shows the tail (latest state), not the head.
    const explicit = progressNextStep(task.context.progress)
    if (explicit) return explicit
    const progress = String(task.context.progress)
    const tail = progress.length > 60 ? `…${progress.slice(-59)}` : progress
    return `从「${tail}」继续`
  }
  return '按任务描述推进；note goal 可补充目标'
}

/** V0: one short paragraph, safe to inject on every step. */
export function renderSummary(state, options = {}) {
  const max = Number(options.maxChars) || DEFAULT_SUMMARY_MAX
  const limit = Number(options.limit) || 2
  const board = state.board || { tasks: [] }
  if (!board.tasks.length) return '本项目暂无任务（可用 ptask task create 新建）。'
  const summary = state.counts || counts(board)
  const leaves = sortTasks(board.tasks.filter((task) => task.status === 'open' && !isContainer(task, board.tasks)))
  const picks = leaves.slice(0, limit).map((task) => task.id)
  const text =
    `任务：进行中 ${summary.doing} · 待开工 ${summary.open} · 阻塞 ${summary.blocked} · 已完成 ${summary.done}` +
    (picks.length ? `；优先 ${picks.join('、')}` : '')
  return truncated(text, max, '--json 查看完整')
}

/** V1: compact list, no notes, no decisions, no history.
 *  T-0540: active-first ordering (doing/blocked/open before done/cancelled, canonical
 *  order inside each group); an explicit limit/all is honored without a character cap;
 *  the default view truncates by whole lines and always states how many rows were
 *  dropped, so truncation is never silent and never masquerades as a task title. */
export function renderList(tasks, options = {}) {
  const limit = Number(options.limit) || DEFAULT_LIST_LIMIT
  const max = Number(options.maxChars) || DEFAULT_LIST_MAX
  const title = options.title || (options.archived ? '归档任务' : '任务列表')
  const sorted = sortTasks(tasks || [])
  const active = sorted.filter((task) => task.status !== 'done' && task.status !== 'cancelled')
  const terminal = sorted.filter((task) => task.status === 'done' || task.status === 'cancelled')
  const ordered = active.concat(terminal)
  const shown = ordered.slice(0, limit)
  const header = `${title}（${ordered.length} 条${ordered.length > shown.length ? `，显示前 ${shown.length}` : ''}）`
  const rows = shown.map((task) => {
    const org = task.milestoneLabel || task.milestoneName || (task.milestoneCode && task.milestoneCode !== 'default' ? task.milestoneCode : '')
    const holder = task.holder ? ` · ${task.holder}${task.holderSession ? `@${shortSession(task.holderSession)}` : ''}` : ''
    const version = task.status === 'done' && task.doneVersion ? ` · 版本 ${task.doneVersion}` : ''
    const archived = task.archivedAt ? ` · 归档 ${String(task.archivedAt).slice(0, 10)}` : ''
    return (
      `${task.id} [${statusLabel(task)}] ${task.priority} ${task.title}` +
      `${org ? ` — ${org}` : ''}${holder}${version}${archived}`
    )
  })
  const hiddenByLimit = ordered.length - shown.length
  const tailHint = hiddenByLimit > 0 ? `…还有 ${hiddenByLimit} 条（用 --status/--query 缩小范围，或调大 --limit 查看更多）` : null
  const body = [header, ...rows, ...(tailHint ? [tailHint] : [])].join('\n')
  if (options.explicitLimit) return body
  if (body.length <= max) return body
  // Default view over budget: drop whole rows, then state the dropped count explicitly.
  const noticeFor = (dropped) => `…另有 ${dropped} 条因输出长度未显示（用 --status/--query 缩小范围，或 --json 查看完整）`
  let kept = rows
  let dropped = 0
  while (kept.length > 0) {
    const candidate = [header, ...kept, ...(tailHint ? [tailHint] : [])].join('\n')
    if (candidate.length <= max - 80) break
    kept = kept.slice(0, -1)
    dropped++
  }
  if (dropped > 0) return [header, ...kept, noticeFor(dropped)].join('\n')
  // Even a single row overflows the budget: clip it and mark on its own line.
  const first = rows[0] || ''
  return [header, first.slice(0, Math.max(0, max - header.length - 40)) + '…', '…（输出过长已截断，用 --status/--query 缩小范围）'].join('\n')
}

/** V2: one task at a glance; default for `ptask task show`. */
export function renderBrief(state, task, options = {}) {
  const max = Number(options.maxChars) || DEFAULT_BRIEF_MAX
  const lines = []
  lines.push(`${task.id} [${task.priority}] ${task.title}`)
  const milestone = milestoneOf(task, state)
  const version = versionOf(task, state)
  const org = [version ? `版本 ${version}` : '', milestone ? `里程碑 ${milestone}` : ''].filter(Boolean).join(' · ')
  lines.push(
    `状态 ${statusLabel(task)}${task.effectiveStatus && task.effectiveStatus !== task.status ? `（有效 ${task.effectiveStatus}）` : ''}` +
      `${org ? ` · ${org}` : ''} · 持有 ${task.holder || '—'}${task.holderSession ? `（会话 ${shortSession(task.holderSession)}）` : ''}`,
  )
  if (task.context?.goal) lines.push(`目标：${clip(task.context.goal, 120)}`)
  if (task.context?.progress) lines.push(`进度：${clip(task.context.progress, 120)}`)
  const decisions = (task.context?.decisions || []).slice(-2)
  if (decisions.length) {
    lines.push('最近决策：')
    for (const entry of decisions) lines.push(`  - ${clip(entry.text, 100)}${entry.by ? `（${entry.by}）` : ''}`)
  }
  const loops = task.context?.openLoops || []
  if (loops.length) lines.push(`未关闭：${loops.length} 条${loops[0] ? `（首条：${clip(loops[0].text, 60)}）` : ''}`)
  const blockers = task.blockers || []
  if (blockers.length) {
    const deps = blockers.filter((entry) => entry.kind === 'dependency').map((entry) => entry.id)
    const pres = blockers.filter((entry) => entry.kind === 'precondition').map((entry) => entry.id)
    lines.push(`阻塞：${[deps.length ? `依赖 ${deps.join('、')} 未完成` : '', pres.length ? `前置 ${pres.join('、')} 未满足` : ''].filter(Boolean).join('；')}`)
  }
  if (task.status === 'done') {
    lines.push(`完成：${task.doneAt || '—'}${task.doneVersion ? ` · 版本 ${task.doneVersion}` : ''}${task.doneEvidence ? ` · 证据 ${clip(task.doneEvidence, 100)}` : ''}`)
  }
  lines.push(`下一步：${nextStepOf(task)}`)
  return truncated(lines.join('\n'), max)
}

/** V3: relations only; IDs and titles, no long notes. */
export function renderContext(state, task, options = {}) {
  const max = Number(options.maxChars) || DEFAULT_CONTEXT_MAX
  const cap = Number(options.itemCap) || DEFAULT_CONTEXT_ITEM_CAP
  const tasks = taskMap(state)
  const lines = [`${task.id} ${task.title}`, `状态 ${statusLabel(task)} · 版本 ${versionOf(task, state) || '—'} · 里程碑 ${milestoneOf(task, state) || '—'}`]
  // Cap by item count, not only by characters: a character cut lands mid-list and
  // hides how much was dropped, so cost still grows with graph size.
  const pushItems = (header, entries, render) => {
    lines.push(header)
    for (const entry of entries.slice(0, cap)) lines.push(`  - ${render(entry)}`)
    const rest = entries.length - cap
    if (rest > 0) lines.push(`  …还有 ${rest} 条（--full 查看）`)
  }
  const parent = task.parentId ? tasks.get(task.parentId) : null
  if (parent) lines.push(`父：${parent.id} ${parent.title}（${statusLabel(parent)}）`)
  const children = (state.board?.tasks || []).filter((entry) => entry.parentId === task.id)
  if (children.length) {
    pushItems(`子（${children.length}）：`, children, (child) => `${child.id} ${child.title}（${statusLabel(child)}）`)
  }
  const upstream = task.dependsOn || []
  if (upstream.length) pushItems('上游依赖：', upstream, (entry) => dependencyLabel(entry, tasks))
  const downstream = task.blocking || []
  if (downstream.length) pushItems('下游（依赖本任务）：', downstream, (entry) => dependencyLabel(entry, tasks))
  const pre = task.preconditions || []
  if (pre.length) {
    pushItems('前置条件：', pre, (entry) => `${entry.id} ${entry.type} ${entry.required === false ? '（可选）' : ''} ${entry.satisfied ? '✅' : '⏳'}`)
  }
  const resources = task.resources || []
  if (resources.length) pushItems('资料：', resources, (entry) => `${entry.id} [${entry.status}] ${entry.title}`)
  const causes = task.causedBy || []
  if (causes.length) {
    pushItems('原因：', causes, (entry) => `${entry.type}:${entry.ref}${entry.note ? ` ${clip(entry.note, 60)}` : ''}`)
  }
  const loops = task.context?.openLoops || []
  lines.push(`未关闭：${loops.length} 条${loops[0] ? `（首条：${clip(loops[0].text, 60)}）` : ''}`)
  return truncated(lines.join('\n'), max)
}

export { DEFAULT_BRIEF_MAX, DEFAULT_CONTEXT_ITEM_CAP, DEFAULT_CONTEXT_MAX, DEFAULT_LIST_LIMIT, DEFAULT_LIST_MAX, DEFAULT_SUMMARY_MAX }
