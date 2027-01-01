/**
 * Entry point for the 0.5.0 `ptask` command.
 *
 * Public surface: 10 top-level commands / 36 actions (see catalog.mjs).
 * Retired commands and actions are rejected with a migration hint; the
 * implementation modules behind them are internal only and are not routed.
 */
import { bool, parseArgs } from './args.mjs'
import { makeContext, resolveRoot } from './context.mjs'
import { NEXT_HANDLERS } from './next-commands.mjs'
import { LEGACY_ACTIONS, actionsOf, findCommand, isRemoved, removedMessage } from './catalog.mjs'
import { newCatalogJson, printNewHelp } from './new-help.mjs'
import { write, writeJson } from './output.mjs'
import { TodoError } from '../model.js'
import { reclaimStaleTasks } from '../service.js'
import { registerCurrentProject } from './register.mjs'
import { warmDetailService } from './detail.mjs'
import { touchHeartbeat } from '../presence.js'
import { writebackReminder } from '../writeback-reminder.js'

async function toolVersion() {
  try {
    const { readFileSync } = await import('node:fs')
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    return pkg.version || null
  } catch {
    return null
  }
}

const DEFAULT_ACTIONS = {
  task: 'list',
  version: 'list',
  milestone: 'list',
  inbox: 'list',
  skills: 'install',
}

function removedError(command, action) {
  const entry = isRemoved(command, action)
  if (!entry) return null
  const target = action ? `${command} ${action}` : command
  // T-0548: replacement/note shaped entries — notes are never nested in 请改用：
  return new TodoError('INVALID', removedMessage(target, entry))
}

function isReadOnly(command, action, flags, args = []) {
  if (bool(flags['dry-run'])) return true
  if (command === 'status' || command === 'doctor') return true
  if (command === 'backup' && action === 'export') return true
  if (command === 'task' && ['list', 'show'].includes(action)) return true
  if (command === 'task' && action === 'dependency') return (args[1] || 'list') === 'list'
  if (command === 'version' && ['list', 'notes', 'suggest'].includes(action)) return true
  if (command === 'milestone' && action === 'list') return true
  if (command === 'inbox' && action === 'list') return true
  return false
}

export async function main(argv) {
  const parsed = parseArgs(argv)
  const flags = parsed.flags
  const version = await toolVersion()

  if (flags.version === true && !parsed.command) {
    write(`ptask ${version || 'unknown'}`)
    return
  }

  if (!parsed.command || parsed.command === 'help' || flags.help === true) {
    const isHelp = parsed.command === 'help'
    const target = isHelp ? parsed.args[0] : parsed.command
    const targetAction = isHelp ? parsed.args[1] : parsed.args[0]
    printNewHelp(target, targetAction, { version, all: bool(flags.all) })
    return
  }

  const commandName = parsed.command
  const command = findCommand(commandName)
  if (!command) {
    const removed = removedError(commandName)
    if (removed) throw removed
    throw new TodoError('INVALID', `未知命令：${commandName}。运行 ptask --help 查看可用命令。`)
  }

  let rest = [...parsed.args]
  let action = null
  if (actionsOf(commandName).length) {
    action = rest[0] && !rest[0].startsWith('--') ? rest[0] : null
    if (action && !actionsOf(commandName).includes(action)) {
      const removed = removedError(commandName, action)
      if (removed) throw removed
      throw new TodoError('INVALID', `未知 ${commandName} 子命令：${action}（可用：${actionsOf(commandName).join('/')}）`)
    }
    if (!action) {
      action = DEFAULT_ACTIONS[commandName] || null
      if (commandName === 'backup') throw new TodoError('INVALID', 'backup 需要子命令：export/import')
      rest = [action, ...rest]
    }
  } else if (rest.length && !rest[0].startsWith('--')) {
    const legacy = LEGACY_ACTIONS[commandName] || null
    const entry = legacy && Object.prototype.hasOwnProperty.call(legacy, rest[0]) ? legacy[rest[0]] : null
    if (entry) throw new TodoError('INVALID', removedMessage(`${commandName} ${rest[0]}`, entry))
    throw new TodoError('INVALID', `${commandName} 不接受子命令：${rest[0]}`)
  }

  if (flags['params-file'] !== undefined) {
    const { applyParamsFile } = await import('./params-file.mjs')
    applyParamsFile(commandName, action, flags)
  }

  // `ptask skills install` only touches the project's .agents/skills links, so
  // it does not need the ledger context, daemon or detail registration.
  if (commandName === 'skills') {
    if (action !== 'install') {
      const removed = removedError(commandName, action)
      if (removed) throw removed
      throw new TodoError('INVALID', 'skills 仅支持 install')
    }
    const { skillsCommand } = await import('./skills.mjs')
    await skillsCommand({ root: resolveRoot(flags), positional: rest }, flags)
    return
  }

  const ctx = makeContext(flags, commandName)
  ctx.positional = rest

  if (ctx.session) {
    try {
      touchHeartbeat(ctx.session, { command: commandName })
    } catch {
      /* advisory only */
    }
  }

  const readOnly = isReadOnly(commandName, action, flags, rest)
  const runProject = async (operation) => {
    if (!readOnly && !bool(flags['no-sweep']) && !['init', 'migrate', 'doctor'].includes(commandName)) {
      try {
        const swept = await reclaimStaleTasks(ctx.root, ctx.config, { cwd: ctx.cwd })
        if (swept.reclaimed && swept.reclaimed.length) {
          process.stderr.write(`↻ 自动回收 ${swept.reclaimed.length} 个长期无写回的任务占用：${swept.reclaimed.map((item) => `${item.id}（原负责人 ${item.previousHolder || '未指派'}）`).join('、')}；已释放回待办，未标记完成或归档。\n`)
        }
      } catch {
        /* lazy maintenance is best-effort */
      }
    }
    await operation()
    // Writeback-staleness advisory: the invoking session's own doing tasks that
    // have not been written to recently get a non-blocking nudge on stderr.
    // Runs after the operation so a fresh write from this very command suppresses
    // the reminder naturally. Best-effort; never affects the command result.
    if (ctx.session) {
      try {
        const advisory = await writebackReminder({ root: ctx.root, config: ctx.config, session: ctx.session, cwd: ctx.cwd })
        if (advisory) process.stderr.write(`⚠ ${advisory}\n`)
      } catch {
        /* best-effort advisory */
      }
    }
    if (!readOnly && !bool(flags['dry-run'])) {
      try {
        const registration = await registerCurrentProject(ctx)
        if (registration.warning) process.stderr.write(`⚠ ${registration.warning}\n`)
      } catch (error) {
        const reason = error && error.message ? error.message : String(error)
        process.stderr.write(`⚠ 项目详情登记失败：${reason}；详情链接暂不可用（不影响本次 ptask 操作）。\n`)
      }
      try {
        await warmDetailService()
      } catch {
        /* best-effort warm-up */
      }
    }
  }

  if (commandName === 'schema') {
    // Kept only as an internal/generated catalog hook; the public `schema`
    // command was retired and is rejected above.
    writeJson(newCatalogJson(version))
    return
  }

  const handler = NEXT_HANDLERS[commandName]
  if (!handler) throw new TodoError('INVALID', `未知命令：${commandName}`)
  if (commandName === 'migrate') {
    await runProject(() => handler(ctx, flags))
    return
  }
  await runProject(() => handler(ctx, flags))
}
