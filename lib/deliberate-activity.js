/**
 * Shared interpretation of deliberate task activity.
 *
 * Used by the read-only progress projection (to show “正在更新” versus
 * “待核对收口”) and by lease reclamation (to decide whether a doing task has
 * really gone quiet). Pure functions over committed history and task fields.
 */

function text(value, max = 600) {
  const clean = typeof value === 'string' ? value.trim() : ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function snapshots(entry, id) {
  return {
    before: (entry.before || []).find((task) => task.id === id) || null,
    after: (entry.after || []).find((task) => task.id === id) || null,
  }
}

/**
 * Only deliberate, human-useful updates. Raw tool calls, before/after blobs,
 * transcript text and hidden reasoning are never part of this projection.
 */
export function importantUpdate(entry, id, task, cursors) {
  const { before, after } = snapshots(entry, id)
  void before
  const next = after || {}
  const context = task.context || {}
  let label = ''
  let message = ''
  switch (entry.action) {
    case 'start':
      label = '开工'
      message = `开始处理${next.holder ? ` · 负责人 ${next.holder}` : ''}${next.branch && next.branchSource === 'worktree' ? ` · 工作树分支 ${next.branch}` : ''}`
      break
    case 'claim':
      label = '认领'
      message = `由 ${next.holder || entry.by || '成员'} 认领`
      break
    case 'context_progress': {
      if (cursors.progressUsed) return null
      cursors.progressUsed = true
      const value = text(context.progress)
      if (!value) return null
      label = '进展'
      message = value
      break
    }
    case 'context_decision': {
      const list = Array.isArray(context.decisions) ? context.decisions : []
      const value = list[cursors.decision--]
      if (!value || !text(value.text)) return null
      label = '决策'
      message = text(value.text)
      break
    }
    case 'context_loop': {
      const list = Array.isArray(context.openLoops) ? context.openLoops : []
      const value = list[cursors.loop--]
      if (!value || !text(value.text)) return null
      label = '待决'
      message = text(value.text)
      break
    }
    case 'context_loop_close':
      label = '已关闭事项'
      message = '已关闭一项待决事项'
      break
    case 'block': {
      const loops = Array.isArray(context.openLoops) ? context.openLoops : []
      label = '阻塞'
      message = text(loops[loops.length - 1]?.text) || '任务被标记为阻塞，尚未记录原因'
      break
    }
    case 'unblock':
      label = '解除阻塞'
      message = '阻塞已解除，恢复推进'
      break
    case 'done':
      label = '完成'
      message = `${next.doneVersion ? `版本 ${next.doneVersion} · ` : ''}${text(next.doneEvidence) || '未记录完成证据'}`
      break
    case 'release':
      label = '交班'
      message = text(context.progress) || '已释放任务，等待接手'
      break
    case 'reopen':
      label = '重新打开'
      message = '任务重新进入待推进状态'
      break
    default:
      return null
  }
  return { at: text(entry.at, 40), kind: entry.action, label, text: message, by: text(entry.by, 80) || null }
}

/**
 * Deliberate updates for one task, newest first. `historyNewestFirst` must be
 * ordered newest → oldest (the projection reverses the stored append log).
 */
export function deliberateUpdatesFor(task, historyNewestFirst) {
  const context = task.context || {}
  const cursors = {
    progressUsed: false,
    decision: (Array.isArray(context.decisions) ? context.decisions.length : 0) - 1,
    loop: (Array.isArray(context.openLoops) ? context.openLoops.length : 0) - 1,
  }
  return (historyNewestFirst || [])
    .filter((entry) => (entry.taskIds || []).includes(task.id) || (entry.transitions || []).some((item) => item.id === task.id))
    .map((entry) => importantUpdate(entry, task.id, task, cursors))
    .filter(Boolean)
}

/** Latest deliberate activity time, falling back to statusChangedAt. */
export function lastDeliberateActivityAt(task, updates) {
  const times = (updates || []).map((item) => Date.parse(item.at)).filter(Number.isFinite)
  if (!times.length && task && task.statusChangedAt) {
    const changed = Date.parse(task.statusChangedAt)
    if (Number.isFinite(changed)) times.push(changed)
  }
  return times.length ? new Date(Math.max(...times)).toISOString() : null
}
