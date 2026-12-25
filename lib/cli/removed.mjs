import { TodoError } from '../model.js'

/** Reject options whose feature was removed from the CLI instead of silently ignoring them. */
export function rejectRemovedFlags(flags, names, command) {
  const used = names.filter((name) => flags[name] !== undefined).map((name) => `--${name}`)
  if (!used.length) return
  throw new TodoError('INVALID', `${command} 不再支持 ${used.join('、')}：标签和紧急度已从 ptask 命令中移除`)
}
