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
    lines.push('  progress link [--markdown] [--session <会话id|短码>]', '      项目进度只读网页的本机链接（任意浏览器；DSH 中可在右侧打开并携带当前会话）')
    lines.push('  policy show|profiles|set|define|remove', '      [可选 DSH 任务模式] 负责人自主档位、项目默认与运行限制')
    lines.push('  worktree status|record|mark-merged|cleanup-record', '      [可选 DSH 任务模式] 登记 Agent 自行完成的 worktree、合并与清理事实（不直接操作 git）')
  lines.push('  git sync [--no-fetch] [--watch --interval 300]', '      后台同步任务交付去向到 SQLite（fetch 只更新远端跟踪引用；详情页不运行 git；--no-fetch 用于离线只读核验；detail serve 已内置启动即刷新并默认每5分钟自动刷新，--watch 仅供无常驻详情服务时手动运行）')
    lines.push('  superagent status|dispatch|start|report|collect|fallback|conflict', '      [可选 DSH 任务模式] 多主会话派工、报告、Agent 合并登记与回退')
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
  const lines = [`${HEADER}`, '', `ptask ${command.name} — ${command.summary}`, '', '子命令：']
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
  if (command === 'policy') {
    process.stdout.write([
      HEADER, '', 'ptask policy — 项目负责人授权档位与自主运行限制', '',
      '  ptask policy profiles                      列出内置档位、权限项与限制项',
      '  ptask policy show [--json]                 查看本项目默认档位与有效权限',
      '  ptask policy set <档位标识> [--stop-after task|milestone|goal] [--auto-continue true|false]',
      '      [--max-parallel 1-8] [--max-attempts 1-20]',
      '  ptask policy define <自定义标识> --name "..." [--from <内置标识>]',
      '      [--permissions JSON] [--limits JSON]   创建或补充自定义档位',
      '  ptask policy remove <自定义标识>            删除未被项目使用的自定义档位', '',
      '保存项目默认档位不等于自动开工；档位不替代 DSH 权限审批。', '',
    ].join('\n'))
    return
  }
  if (command === 'progress') {
    process.stdout.write([
      HEADER, '', 'ptask progress — 项目进度只读网页', '',
      '  ptask progress link [--markdown] [--port N] [--session <会话id|短码>] [--json]',
      '      确保本机 ptask 只读服务运行并输出当前项目的进度页 HTTP 地址。',
      '      页面可见时每 3 秒、后台每 10 秒同步已提交的 ptask 状态，不提供任何写入操作；可在任意浏览器打开。',
      '      在 DSH 会话中默认附带 DSH_SESSION_ID 作为 session 参数（也可用 --session 指定会话 id 或短码，--session "" 关闭）；',
      '      页面右上角可用「仅当前会话」「仅当前执行人」筛选当前会话/执行人的任务。', '',
    ].join('\n'))
    return
  }
  if (command === 'worktree') {
    process.stdout.write([
      HEADER, '', 'ptask worktree — 任务分支与独立工作树', '',
      '  ptask worktree status                         只读查看已登记的任务分支/工作树/合并状态',
      '  ptask worktree audit [--no-cache] [--json]     只读分支逾期审计：分类已合并/补丁等价/未合并，按落后+年龄分级红/橙/黄并写缓存；status/closeout 读取缓存，doctor 自动刷新',
      '  ptask worktree record <任务> --branch <任务分支> --path <已创建目录> --base <集成分支>',
      '      只登记 Agent 已经用 git worktree add 创建并验证存在的检出，不运行 git',
      '  ptask worktree mark-merged <任务> --into <集成分支> --commit <合并提交> [--worktree-removed] [--branch-deleted]',
      '      只登记 Agent 已完成的真实合并/清理结果；--cleaned 等价两项清理均为真',
      '  ptask worktree cleanup-record <任务> [--worktree-kept] [--branch-kept]',
      '      登记后续清理实际结果；git 操作由调用它的 Agent 执行', '',
    ].join('\n'))
    return
  }
  if (command === 'superagent') {
    process.stdout.write([
      HEADER, '', 'ptask superagent — 一个 SuperAgent 协调多个独立主会话', '',
      '  ptask superagent status                       查看派工与结果',
      '  ptask superagent dispatch <任务> [--base <分支>]',
      '      在插件设置启用后记录派工计划并返回交付契约；分支/worktree 由 Agent 自己运行 git 创建后 worktree record',
      '  ptask superagent start <SA编号> [--session <ID>]',
      '  ptask superagent report <SA编号> --status ready|blocked|failed --summary "..."',
      '  ptask superagent collect <SA编号> [--commit <合并提交>] [--into <分支>]',
      '      任务 done 且 ready 后返回 Agent 应执行的 git 合并/清理指引；拿到真实提交后登记 merged',
      '  ptask superagent conflict <SA编号> --reason "..."   记录 Agent 已中止的 git 冲突',
      '  ptask superagent fallback <SA编号> --reason "..."   仅当 onFailure=fallback-current 时把创建失败的派工交回当前会话', '',
    ].join('\n'))
    return
  }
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
