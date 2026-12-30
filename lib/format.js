/**
 * Text projections shared by the CLI and the per-step agent context.
 */
import { STATUS_LABELS, counts, progressOf, rootTasks, sortTasks } from './model.js'
import { shortSession } from './actor.js'

function lineOfTask(board, task, indent) {
  const pad = '  '.repeat(indent)
  const progress = board.tasks.some((candidate) => candidate.parentId === task.id)
    ? ` (${progressOf(board, task).done}/${progressOf(board, task).total})`
    : ''
  const holder = task.holder ? ` — ${task.holder}${task.holderSession ? `@${shortSession(task.holderSession)}` : ''}` : ''
  const note = task.notes ? ` · ${task.notes}` : ''
  const version = task.status === 'done' && task.doneVersion ? ` · 版本 ${task.doneVersion}` : ''
  // org v2: the org tag is the milestone label (v0.1.0-M1 / 需求池); raw (undecorated)
  // boards fall back to the milestone code for non-inbox tasks.
  const org = task.milestoneLabel || (task.milestoneCode && task.milestoneCode !== 'default' ? task.milestoneCode : '')
  const orgTag = org ? ` [${org}]` : ''
  return `${pad}${task.id} [${task.priority}]${orgTag} ${task.title} — ${STATUS_LABELS[task.status]}${progress}${holder}${note}${version}`
}

function renderTree(board, task, indent, out) {
  out.push(lineOfTask(board, task, indent))
  for (const child of sortTasks(board.tasks.filter((candidate) => candidate.parentId === task.id))) {
    renderTree(board, child, indent + 1, out)
  }
}

/** Full board text for `ptask task list`. */
export function formatBoardText(board, options = {}) {
  const summary = counts(board)
  const out = []
  out.push(`任务（${board.project}，revision ${board.revision}）`)
  out.push(
    `进行中 ${summary.doing} · 未开始 ${summary.open} · 阻塞 ${summary.blocked} · 已完成 ${summary.done} · 已取消 ${summary.cancelled}`,
  )
  const roots = rootTasks(board.tasks)
  if (!roots.length) {
    out.push('', '（暂无任务；用 ptask task create 新建）')
    return out.join('\n')
  }
  out.push('')
  // org v2 grouping: 版本 → 里程碑 → 任务 (the stage layer is retired).
  if (options.grouped && options.versions && options.milestones) {
    const milestonesByVersion = new Map()
    for (const milestone of options.milestones) {
      const key = milestone.versionCode || '__inbox__'
      if (!milestonesByVersion.has(key)) milestonesByVersion.set(key, [])
      milestonesByVersion.get(key).push(milestone)
    }
    const versionOrder = [...options.versions].sort((left, right) => left.order - right.order || left.code.localeCompare(right.code))
    const renderMilestoneGroup = (milestone) => {
      const tasks = roots.filter((task) => task.milestoneCode === milestone.code)
      if (!tasks.length && milestone.versionCode) return
      const progress = milestone.progress ? `${milestone.progress.done}/${milestone.progress.total}` : ''
      out.push(`### ${milestone.code} ${milestone.name}${milestone.milestoneLabel && milestone.milestoneLabel !== '需求池' ? `（${milestone.milestoneLabel}）` : ''}${progress ? ` (${progress})` : ''}${milestone.effectiveStatus === 'blocked_by_upstream' ? ' ⚠' : ''}`)
      if (!tasks.length) out.push('  （暂无任务）')
      for (const task of tasks) renderTree(board, task, 1, out)
    }
    for (const version of versionOrder) {
      const milestones = milestonesByVersion.get(version.code) || []
      if (!milestones.length) continue
      out.push(`## ${version.code} ${version.name}${version.effectiveStatus ? `（${version.effectiveStatus}）` : ''}`)
      for (const milestone of milestones.sort((left, right) => left.order - right.order || left.code.localeCompare(right.code))) {
        renderMilestoneGroup(milestone)
      }
      out.push('')
    }
    const inbox = milestonesByVersion.get('__inbox__') || []
    if (inbox.length) {
    out.push('## 需求池（不归属版本）')
      for (const milestone of inbox) renderMilestoneGroup(milestone)
      out.push('')
    }
    return out.join('\n').trimEnd()
  }
  for (const root of roots) renderTree(board, root, 0, out)
  return out.join('\n')
}

/** One task plus parent chain, children, context and recent history. */
export function formatTaskText(board, task, history = [], extra = {}) {
  const out = []
  const parent = task.parentId ? board.tasks.find((candidate) => candidate.id === task.parentId) : null
  out.push(`${task.id} ${task.title}`)
  out.push(
    `状态 ${STATUS_LABELS[task.status]} · 优先级 ${task.priority}` +
      (extra.effectiveStatus && extra.effectiveStatus !== task.status ? ` · 有效状态 ${extra.effectiveStatus}` : ''),
  )
  // org v2: 版本/里程碑 line replaces the retired 阶段 line.
  const orgParts = []
  if (task.versionCode) orgParts.push(`版本 ${task.versionCode}${extra.versionName ? ` ${extra.versionName}` : ''}`)
  if (task.milestoneCode && task.milestoneCode !== 'default') {
    orgParts.push(
      `里程碑 ${task.milestoneCode}${extra.milestoneName ? ` ${extra.milestoneName}` : ''}${task.milestoneLabel ? `（${task.milestoneLabel}）` : ''}`,
    )
  } else if (task.milestoneCode === 'default') {
    orgParts.push('里程碑 需求池（default）')
  }
  if (orgParts.length) out.push(orgParts.join(' · '))
  if (parent) out.push(`父任务 ${parent.id} ${parent.title}`)
  const children = sortTasks(board.tasks.filter((candidate) => candidate.parentId === task.id))
  if (children.length) {
    const progress = progressOf(board, task)
    out.push(`子任务 ${progress.done}/${progress.total}：`)
    for (const child of children) out.push(`  ${child.id} [${STATUS_LABELS[child.status]}] ${child.title}`)
  }
  if (task.holder) out.push(`持有 ${task.holder}`)
  if (task.holderSession) out.push(`持有会话 ${shortSession(task.holderSession)}`)
  out.push(`任务编码 ${task.id}`)
  if (task.createdBy) out.push(`创建人 ${task.createdBy}`)
  if (task.createdSession) out.push(`创建会话 ${shortSession(task.createdSession)}`)
  if (task.claimedBy) out.push(`认领人 ${task.claimedBy}`)
  if (task.doneBy) out.push(`完成人 ${task.doneBy}`)
  if (task.releasedBy) out.push(`释放人 ${task.releasedBy}`)
  out.push(`认领时间 ${task.claimedAt || '—'}`)
  out.push(`状态更新 ${task.statusChangedAt || '—'}`)
  if (task.context?.goal) out.push(`目标：${task.context.goal}`)
  if (task.context?.progress) out.push(`进度：${task.context.progress}`)
  // T-0327: structured block metadata (waiting-on/owner/review-on).
  // T-0542: scheduled-for date renders first; waiting-on may be absent on scheduled waits.
  if (task.blockMeta) {
    const parts = []
    if (task.blockMeta.scheduledFor) parts.push(`定时 ${task.blockMeta.scheduledFor}`)
    if (task.blockMeta.waitingOn) parts.push(`等待 ${task.blockMeta.waitingOn}`)
    if (task.blockMeta.owner) parts.push(`负责人 ${task.blockMeta.owner}`)
    if (task.blockMeta.reviewOn) parts.push(`复核 ${task.blockMeta.reviewOn}`)
    out.push(`阻塞信息：${parts.join(' · ')}`)
  }
  if (task.context?.decisions?.length) {
    out.push(`决策（最近 ${Math.min(3, task.context.decisions.length)} 条）：`)
    for (const entry of task.context.decisions.slice(-3)) out.push(`  - ${entry.text}（${entry.by || '—'}）`)
  }
  if (task.context?.openLoops?.length) {
    out.push('未关闭事项：')
    task.context.openLoops.forEach((entry, index) => out.push(`  ${index + 1}. ${entry.text}`))
  }
  if (task.dependsOn?.length) {
    out.push('依赖：')
    for (const dep of task.dependsOn) out.push(`  - ${dep.id}（${dep.type}）${dep.note ? ` ${dep.note}` : ''}`)
  }
  if (extra.blocking?.length) {
    out.push(`被依赖（${extra.blocking.length}）：`)
    for (const entry of extra.blocking) out.push(`  - ${entry.id}（${entry.type}）`)
  }
  if (task.preconditions?.length) {
    out.push('前置条件：')
    for (const pre of task.preconditions) {
      out.push(`  - ${pre.id} ${pre.type}${pre.required === false ? '（可选）' : ''} ${pre.satisfied ? '✅' : '⏳'}`)
    }
  }
  if (task.resources?.length) {
    out.push('资料：')
    for (const resource of task.resources) out.push(`  - ${resource.id} [${resource.status}] ${resource.title}${resource.url ? ` ${resource.url}` : ''}`)
  }
  if (task.causedBy?.length) {
    out.push('原因：')
    for (const edge of task.causedBy) out.push(`  - ${edge.type}:${edge.ref}${edge.note ? ` ${edge.note}` : ''}`)
  }
  if (task.notes) {
    const limit = Number(extra?.maxNotes) || 0
    const shown = limit > 0 && task.notes.length > limit
      ? `${task.notes.slice(0, limit)}…（共 ${task.notes.length} 字，--full 查看全文）`
      : task.notes
    out.push(`备注：${shown}`)
  }
  if (task.legacyId) out.push(`旧编号：${task.legacyId}`)
  out.push(`创建 ${task.createdAt} · 更新 ${task.updatedAt}`)
  if (task.doneAt) out.push(`完成 ${task.doneAt}${task.doneVersion ? ` · 版本 ${task.doneVersion}` : ''}${task.doneEvidence ? ` · 证据 ${task.doneEvidence}` : ''}`)
  if (extra.relatedCommits?.length) {
    out.push('相关提交：')
    for (const commit of extra.relatedCommits) out.push(`  - ${commit.hash} ${commit.subject}`)
  }
  if (history.length) {
    out.push('', '最近变更：')
    for (const entry of history) out.push(`  ${entry.at} ${entry.action}（${entry.by}${entry.session ? ` · ${shortSession(entry.session)}` : ''}）`)
  }
  return out.join('\n')
}

/** Short summary for the per-step agent context. */
export function formatAgentSummary(board, limit = 3, extra = {}) {
  const summary = counts(board)
  if (!board.tasks.length) return '本项目暂无任务（可用 ptask task create 新建）。'
  const out = []
  out.push(
    `任务：进行中 ${summary.doing}，未开始 ${summary.open}，阻塞 ${summary.blocked}，已完成 ${summary.done}。`,
  )
  const doing = sortTasks(board.tasks.filter((task) => task.status === 'doing' && !hasChildren(board, task)))
  if (doing.length) {
    out.push(`进行中：${doing.map((task) => `${task.id} ${task.title}（${task.holder || '?'}${task.holderSession ? `@${shortSession(task.holderSession)}` : ''}）`).join('；')}`)
  }
  const ready = Array.isArray(extra.ready)
    ? extra.ready
    : sortTasks(board.tasks.filter((task) => task.status === 'open' && !hasChildren(board, task))).slice(0, limit)
  if (ready.length) {
    out.push(
      `建议优先：${ready
        .slice(0, limit)
        .map((task) => `${task.id} [${task.priority}] ${task.title}`)
        .join('；')}`,
    )
  }
  return out.join('\n')
}

function hasChildren(board, task) {
  return board.tasks.some((candidate) => candidate.parentId === task.id)
}

/** Text projection of `getTimeline` data. */
export function formatTimeline(data) {
  if (!data.entries.length) {
    return data.q ? `没有匹配「${data.q}」的日志（全程共 ${data.total} 条）。` : '暂无变更记录。'
  }
  const label = (status) => (status ? STATUS_LABELS[status] || status : '—')
  const header = `最近 ${data.entries.length} 条 · 匹配 ${data.matched} / 总 ${data.total} 条`
  const lines = data.entries.map((entry) => {
    const moves = entry.transitions.length
      ? entry.transitions
          .map(
            (transition) =>
              `${transition.id}${transition.title ? ' ' + transition.title : ''} ${label(transition.from)}→${label(transition.to)}${transition.version ? `（版本 ${transition.version}）` : ''}`,
          )
          .join('；')
      : '（无状态变化）'
    const changes =
      entry.changes && entry.changes.length
        ? ' · ' +
          entry.changes.map((change) => `${change.id}.${change.field}: ${change.from ?? '∅'}→${change.to ?? '∅'}`).join('；')
        : ''
    return `${entry.at} ${entry.action} ${moves}${changes}（${entry.by}）`
  })
  return [header, ...lines].join('\n')
}

/** Text projection of a start brief. Compact by default; `full` opts out. */
export function formatStartBrief(brief, options = {}) {
  const compact = options.full !== true
  const out = []
  out.push(`开工简报：${brief.task.id} ${brief.task.title}`)
  out.push(
    `${brief.milestone ? `${brief.milestone.label || brief.milestone.code} ${brief.milestone.name}` : '需求池'}` +
      `${brief.version ? ` · 版本 ${brief.version.code}${brief.version.name ? ` ${brief.version.name}` : ''}` : ''} · ${brief.task.priority}`,
  )
  if (brief.goal) out.push(`目标：${brief.goal}`)
  if (brief.progress) out.push(`进度：${brief.progress}`)
  // T-0325: the previous holder's structured handoff, verbatim.
  if (brief.handoff && (brief.handoff.note || brief.handoff.next || brief.handoff.waitingOn)) {
    out.push('交接（上一位）：')
    if (brief.handoff.note) out.push(`  已做：${brief.handoff.note}`)
    if (brief.handoff.next) out.push(`  下一步：${brief.handoff.next}`)
    if (brief.handoff.waitingOn) out.push(`  等待：${brief.handoff.waitingOn}`)
    out.push(`  （${brief.handoff.by || '—'}${brief.handoff.at ? ` · ${brief.handoff.at}` : ''}）`)
  }
  const decisions = compact ? brief.decisions.slice(-2) : brief.decisions
  if (decisions.length) {
    out.push('最近决策：')
    for (const entry of decisions) out.push(`  - ${entry.text}（${entry.by || '—'}）`)
  }
  const upstreamDone = compact ? brief.upstreamDone.slice(0, 3) : brief.upstreamDone
  if (upstreamDone.length) {
    out.push('前序已完成：')
    for (const entry of upstreamDone) {
      out.push(`  - ${entry.id} ${entry.title}${entry.version ? ` · 版本 ${entry.version}` : ''}${entry.evidence ? ` · 证据 ${entry.evidence}` : ''}`)
    }
    if (compact && brief.upstreamDone.length > upstreamDone.length) out.push(`  …共 ${brief.upstreamDone.length} 条`)
  }
  const upstreamPending = compact ? brief.upstreamPending.slice(0, 3) : brief.upstreamPending
  if (upstreamPending.length) {
    out.push('前序未完成：')
    for (const entry of upstreamPending) out.push(`  - ${entry.id} ${entry.title}（${STATUS_LABELS[entry.status] || entry.status}）`)
    if (compact && brief.upstreamPending.length > upstreamPending.length) out.push(`  …共 ${brief.upstreamPending.length} 条`)
  }
  const changes = compact ? brief.changes.slice(0, 2) : brief.changes
  if (changes.length) {
    out.push('变更提示：')
    for (const line of changes) out.push(`  ⚠ ${line}`)
  }
  if (!compact) {
    const resources = [...brief.resources.draft, ...brief.resources.approved, ...brief.resources.superseded]
    if (resources.length) {
      out.push('资料：')
      for (const resource of brief.resources.approved) out.push(`  ✅ ${resource.id} ${resource.title}`)
      for (const resource of brief.resources.draft) out.push(`  ⏳ ${resource.id} ${resource.title}`)
      for (const resource of brief.resources.superseded) out.push(`  ♻ ${resource.id} ${resource.title}`)
    }
  }
  const loops = compact ? brief.openLoops.slice(0, 3) : brief.openLoops
  if (loops.length) {
    out.push('未关闭事项：')
    loops.forEach((entry, index) => out.push(`  ${index + 1}. ${entry.text}`))
    if (compact && brief.openLoops.length > loops.length) out.push(`  …共 ${brief.openLoops.length} 条`)
  }
  out.push(`下一步：${brief.nextStep}`)
  if (compact) out.push('（完整背景：ptask task show <id> --full）')
  return out.join('\n')
}
