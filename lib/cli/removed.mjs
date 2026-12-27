import { TodoError } from '../model.js'

/** Reject options whose feature was removed from the CLI instead of silently ignoring them. */
export function rejectRemovedFlags(flags, names, command) {
  const used = names.filter((name) => flags[name] !== undefined).map((name) => `--${name}`)
  if (!used.length) return
  throw new TodoError('INVALID', `${command} 不再支持 ${used.join('、')}：标签和紧急度已从 ptask 命令中移除`)
}

/**
 * The stage layer is retired (boss decision 2026-12-28, org v2: 版本→里程碑→
 * 任务). Commands that used to accept `--stage` refuse it loudly instead of
 * silently ignoring it, and point at the milestone replacement.
 */
export function rejectRetiredStageFlag(flags, command) {
  const used = []
  if (flags.stage !== undefined) used.push('--stage')
  // The old `milestone create --stages` (child stages) died with the layer too.
  if (flags.stages !== undefined) used.push('--stages')
  if (!used.length) return
  throw new TodoError(
    'INVALID',
    `${command} 的 ${used.join('、')} 已随阶段层退役（org v2，2026-12-28 决策）：层级改为 版本(version) → 里程碑(milestone) → 任务；请改用 --milestone <里程碑编码>`,
  )
}

/** Top-level commands retired with the stage layer; error text points at the replacement. */
const RETIRED_COMMANDS = new Map([
  [
    'stage',
    '阶段层已随 org v2 退役（2026-12-28 决策）：层级改为 版本(version) → 里程碑(milestone) → 任务。' +
      '请改用 ptask version / ptask milestone；历史阶段数据的一次性迁移运行 ptask migrate org-v2',
  ],
])

/** Reject retired top-level commands (same pattern as rejectRemovedFlags: loud INVALID). */
export function rejectRemovedCommand(command) {
  const reason = RETIRED_COMMANDS.get(String(command || ''))
  if (!reason) return
  throw new TodoError('INVALID', `ptask ${command} 命令不再支持：${reason}`)
}
