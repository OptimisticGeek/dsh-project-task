/**
 * Help rendering, driven by the command registry in `schema.mjs`.
 *
 * Progressive disclosure:
 *   ptask --help                 daily workflow and discovery commands only
 *   ptask help --all             full command index, including maintenance
 *   ptask task --help            every action of `task`
 *   ptask task update --help     one action: usage, flags, example
 */
import { ALIASES, COMMANDS, GLOBAL_FLAGS, TASK_SHORT, findAction, findCommand } from './schema.mjs'

const HEADER = `ptask — 任务（项目任务台账，数据 docs/ptask/tasks.json）`

function globalSection() {
  const lines = ['全局参数：']
  for (const flag of GLOBAL_FLAGS) {
    const head = flag.boolean ? flag.name : `${flag.name} ${flag.value}`
    lines.push(`  ${head.padEnd(18)} ${flag.desc}`)
  }
  return lines.join('\n')
}

function overview(all = false) {
  const lines = [
    HEADER,
    '',
    '用法：',
    '  ptask <命令> [参数] [--root DIR] [--by ACTOR] [--json]',
    '',
    '先掌握日常动作即可；里程碑、资料、因果、导入导出等能力按需再查：',
    '  status                                  # 摘要与下一步',
    '  closeout [--json]                       # 收口门禁：open/doing 清零才能结束本轮',
    '  ready [--limit N]                       # 可开工的队列（默认 3 条）',
    '  show <id> [--context|--full]            # 摘要 / 关系 / 完整，默认摘要',
    '  start <id> [--full]                     # 开工并拿简报；被另一会话占用时给出占用方与活动证据，不静默抢占',
    '  takeover <id>                           # 确认对方会话已结束后接管其占用（无需 --force）',
    '  session <id> / sessions                 # 查会话活动证据与占用（接管前先看这里）',
    '  done <id> --evidence "..."              # 完成必须带证据',
    '  block <id> --reason "..."               # 标记阻塞，原因必填',
    '  unblock <id> / reopen <id>              # 解除阻塞 / 重新打开 done|cancelled 任务',
    '  note decision|progress|loop <id> "..."  # 写回上下文',
    '  create --title "..."                    # 登记新任务',
    '  inbox [--json]                          # 老板指令：未读最高优先级响应（检查点必读；ack/done 写回）',
  ]
  if (all) {
    lines.push('', '完整命令目录（详细用法：ptask <命令> --help）：')
    for (const command of COMMANDS) {
      const names = command.actions.map((entry) => entry.name).filter((name) => name !== '(default)')
      const list = names.length ? names.join('|') : ''
      lines.push(`  ${list ? `${command.name} ${list}` : command.name}`)
      lines.push(`      ${command.summary}`)
    }
    lines.push('', `兼容别名（仅供旧脚本，不建议新用）：${ALIASES.join('/')}`)
    lines.push('', `任务域顶层短命令（与 ptask task <动作> 完全等价，日常推荐顶层形态）：${[...TASK_SHORT.keys()].join(' / ')}`)
  } else {
    lines.push(
      '',
      '按需查看：',
      '  ptask help --all          # 全部命令与维护入口',
      '  ptask <命令> --help       # 该命令的子命令、参数与示例',
      '  ptask schema --json       # 完整机器可读目录',
      '  ptask daemon --help       # 常驻守护进程：状态、启停与批量会话',
    )
  }
  lines.push('')
  lines.push(globalSection())
  lines.push('')
  lines.push('示例：')
  lines.push('  ptask ready --limit 3')
  lines.push('  ptask show T-0007 --context')
  lines.push('  ptask done T-0007 --evidence "301/302 通过" --version v1.0.191')
  lines.push('  ptask schema --json')
  return lines.join('\n')
}

function commandHelp(command) {
  const lines = [`${HEADER}`, '', `ptask ${command.name} — ${command.summary}`, '']
  if (command.notes) lines.push(command.notes, '')
  lines.push('子命令：')
  for (const entry of command.actions) {
    lines.push(`  ${entry.usage}`)
    lines.push(`      ${entry.summary}`)
  }
  const examples = command.actions.filter((entry) => entry.example)
  if (examples.length) {
    lines.push('')
    lines.push('示例：')
    for (const entry of examples.slice(0, 3)) lines.push(`  ${entry.example}`)
  }
  lines.push('')
  lines.push('查看单个子命令的参数：ptask ' + command.name + ' <子命令> --help')
  lines.push('')
  lines.push(globalSection())
  return lines.join('\n')
}

function actionHelp(command, entry) {
  const lines = [`ptask ${entry.usage}`, '', entry.summary, '']
  const own = (entry.flags || []).filter((flag) => flag.name !== '--json')
  if (own.length) {
    lines.push('参数：')
    for (const flag of own) lines.push(`  ${flag.name.padEnd(16)} ${flag.desc || ''}`)
    lines.push('')
  }
  if (entry.example) {
    lines.push('示例：')
    lines.push(`  ${entry.example}`)
    lines.push('')
  }
  lines.push('通用：--json 输出单个 JSON 文档；--root/--by 为全局参数。')
  return lines.join('\n')
}

/**
 * @param {string} [command] first positional (`task`)
 * @param {string} [action] second positional (`update`)
 */
export function printHelp(command, action, options = {}) {
  if (!command || command === 'help') {
    if (action) return printHelp(action, undefined)
    process.stdout.write(`${overview(options.all === true)}\n`)
    return
  }
  // R2: worktree/policy/progress/superagent are schema registry entries now —
  // the generic findCommand path renders them (commandHelp shows the entry's
  // notes), so the hand-written blocks above are gone and help/schema cannot
  // drift apart for these commands.
  const found = findCommand(command)
  if (!found) {
    process.stdout.write(`${HEADER}\n\n未知命令：${command}。运行 ptask --help 查看全部命令。\n`)
    process.exitCode = 2
    return
  }
  const entry = action ? findAction(command, action) : null
  if (action && entry) {
    process.stdout.write(`${actionHelp(found, entry)}\n`)
    return
  }
  if (action && !entry) {
    const names = found.actions.map((item) => item.name).filter((name) => name !== '(default)')
    process.stdout.write(
      `${HEADER}\n\nptask ${command} 没有子命令「${action}」。可用：${names.join('/') || '（无）'}\n`,
    )
    process.exitCode = 2
    return
  }
  process.stdout.write(`${commandHelp(found)}\n`)
}
