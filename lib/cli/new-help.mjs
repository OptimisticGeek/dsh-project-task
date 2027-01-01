/** Help and machine-readable catalog for the 0.5.0 CLI. */
import { ACTIONS, ACTION_COUNT, COMMAND_COUNT, COMMANDS, findCommand } from './catalog.mjs'
import { write } from './output.mjs'

export function newCatalogJson(version) {
  return {
    name: 'ptask',
    version: version || 'unknown',
    commandCount: COMMAND_COUNT,
    actionCount: ACTION_COUNT,
    commands: COMMANDS.map((command) => ({
      name: command.name,
      summary: command.summary,
      flags: command.flags || [],
      actions: command.actions.map((action) => ({ name: action.name, summary: action.summary, ...(action.params && action.params.length ? { params: action.params } : {}) })),
    })),
    actions: ACTIONS,
  }
}

export function printNewHelp(target, action, { version, all = false } = {}) {
  const heading = `ptask ${version || 'unknown'} — 项目任务管理 CLI`
  if (!target) {
    const lines = [
      heading,
      '',
      '用法：ptask <命令> [动作] [参数] [--project DIR] [--actor NAME] [--json]',
      '',
      '业务命令：',
      ...COMMANDS.filter((command) => command.actions.length && ['task', 'version', 'milestone', 'inbox'].includes(command.name)).map((command) => `  ${command.name.padEnd(10)} ${command.summary}`),
      '  status     只读项目总览：身份、当前版本、就绪任务、收口与未读指令',
      '',
      '运维命令：',
      ...COMMANDS.filter((command) => ['init', 'doctor', 'migrate', 'backup', 'skills'].includes(command.name)).map((command) => `  ${command.name.padEnd(10)} ${command.summary}`),
      '',
      '先查看具体命令：ptask <命令> --help；完整动作目录：--all。',
      '旧 CLI 与 Git 管理入口已移除；新 skill 用 ptask skills install 安装。',
    ]
    if (all) {
      lines.push('', '全部命令与动作：')
      for (const command of COMMANDS) {
        for (const entry of command.actions.length ? command.actions : [{ name: '(无子动作)', summary: command.summary }]) {
          lines.push(`  ${command.name}${entry.name === '(无子动作)' ? '' : ` ${entry.name}`} — ${entry.summary}`)
        }
      }
    }
    write(lines.join('\n'))
    return
  }
  const command = findCommand(target)
  if (!command) {
    write(`${heading}\n\n未知命令：${target}。运行 ptask --help 查看可用命令。`)
    return
  }
  if (action && command.actions.length && !command.actions.some((entry) => entry.name === action)) {
    write(`${heading}\n\n命令 ${target} 没有动作 ${action}。可用：${command.actions.map((entry) => entry.name).join(' / ')}`)
    return
  }
  const lines = [heading, '', `ptask ${command.name}${command.actions.length ? ' <动作>' : ''} — ${command.summary}`]
  if (command.actions.length) {
    lines.push('', '动作：')
    for (const entry of command.actions) lines.push(`  ${entry.name.padEnd(12)} ${entry.summary}`)
  }
  // T-0543: when a specific action is requested, render its param table.
  if (action && command.actions.length) {
    const entry = command.actions.find((candidate) => candidate.name === action)
    if (entry && entry.params && entry.params.length) {
      lines.push('', `ptask ${command.name} ${entry.name} 参数：`)
      for (const param of entry.params) lines.push(`  ${param.name.padEnd(18)} ${param.description}`)
    }
  }
  const flags = command.flags || []
  if (flags.length) {
    lines.push('', '参数：')
    for (const entry of flags) lines.push(`  ${entry.name.padEnd(14)} ${entry.description}`)
  }
  lines.push('', '全局参数：--project DIR  --actor NAME  --json  --params-file FILE')
  lines.push('  --params-file 从 JSON 文件读取本次调用参数（字段名=去 -- 的参数名；命令行同名参数优先）；例：ptask task create --params-file params.json')
  write(lines.join('\n'))
}
