/**
 * Public action catalog for the 0.5.0 CLI.
 *
 * Exactly 10 top-level commands and 36 actions: 5 business domains (30
 * actions) + 5 operations commands (6 actions). Help derives from this table;
 * retired commands/actions are never routable.
 */
export const GLOBAL_FLAGS = ['--project', '--actor', '--json']

const flag = (name, description, value = false) => ({ name, description, value })

export const COMMANDS = [
  {
    name: 'status',
    summary: '只读项目总览：身份、当前版本、就绪任务、收口与未读指令',
    actions: [],
    flags: [
      flag('--closeout', '输出收口门禁结果'),
      flag('--sessions', '输出任务会话占用摘要'),
      flag('--links', '生成进度/详情链接（页面辅助）'),
      flag('--markdown', '与 --links 配合输出 Markdown 链接'),
    ],
  },
  {
    name: 'task',
    summary: '任务生命周期、写回与依赖',
    actions: [
      { name: 'list', summary: '任务列表（可 --ready / --milestone / --status）' },
      { name: 'show', summary: '任务详情（可 --full / --context / --link）' },
      { name: 'create', summary: '新建任务' },
      { name: 'update', summary: '更新任务字段或归档' },
      { name: 'start', summary: '开工并取得简报（--takeover 接管）' },
      { name: 'complete', summary: '完成任务（必须带证据）' },
      { name: 'block', summary: '标记阻塞（必须带原因）' },
      { name: 'unblock', summary: '解除阻塞' },
      { name: 'release', summary: '释放任务占用' },
      { name: 'handoff', summary: '交接并释放' },
      { name: 'reopen', summary: '重新打开已完成/取消任务' },
      { name: 'note', summary: '写回 goal/decision/progress/loop' },
      { name: 'dependency', summary: '查询/增删任务依赖' },
      { name: 'heartbeat', summary: '续租当前会话心跳（仅 CLI）' },
    ],
  },
  {
    name: 'version',
    summary: '版本管理：候选、创建、更新、版本文档与发版',
    actions: [
      { name: 'suggest', summary: '只读候选版本号' },
      { name: 'create', summary: '创建版本（编码必须由用户确认）' },
      { name: 'list', summary: '版本列表' },
      { name: 'update', summary: '更新版本字段/状态（归档用 --status archived）' },
      { name: 'note', summary: '写里程碑级版本文档' },
      { name: 'notes', summary: '查看版本说明与里程碑文档' },
    { name: 'compile', summary: '汇总编译版本说明' },
    { name: 'lint', summary: '校验版本文档（篇幅/固定标题/过程词）' },
    { name: 'release', summary: '发布版本并归档里程碑文档' },
    ],
  },
  {
    name: 'milestone',
    summary: '里程碑创建、查询与验收更新',
    actions: [
      { name: 'create', summary: '创建里程碑' },
      { name: 'list', summary: '查看里程碑' },
      { name: 'update', summary: '更新目标、验收或依赖' },
    ],
  },
  {
    name: 'inbox',
    summary: '老板指令读取与回执',
    actions: [
      { name: 'list', summary: '查看指令' },
      { name: 'ack', summary: '标记已读' },
      { name: 'done', summary: '标记完成' },
    ],
  },
  {
    name: 'init',
    summary: '初始化项目任务库',
    actions: [],
    flags: [],
  },
  {
    name: 'doctor',
    summary: '检查项目、索引与配置',
    actions: [],
    flags: [flag('--repair', '执行安全修复')],
  },
  {
    name: 'migrate',
    summary: '自动识别并迁移到当前文件账本',
    actions: [],
    flags: [flag('--dry-run', '只预览'), flag('--force', '允许覆盖/强制迁移')],
  },
  {
    name: 'backup',
    summary: '整项目备份导出/导入',
    actions: [
      { name: 'export', summary: '导出备份到 stdout' },
      { name: 'import', summary: '从备份文件导入' },
    ],
  },
  {
    name: 'skills',
    summary: '一键安装内置 skills（软连接到当前项目 .agents/skills）',
    actions: [{ name: 'install', summary: '软连接安装 ptask-workflow 到项目 .agents/skills' }],
  },
]

/** Every command/action pair in the public surface. */
export const ACTIONS = COMMANDS.flatMap((command) =>
  command.actions.length ? command.actions.map((action) => ({ command: command.name, action: action.name })) : [{ command: command.name, action: null }],
)

export const COMMAND_COUNT = COMMANDS.length
export const ACTION_COUNT = ACTIONS.length

/** Retired top-level commands with their migration target. */
export const LEGACY_COMMANDS = {
  ready: 'ptask task list --ready',
  show: 'ptask task show <id>',
  get: 'ptask task show <id> --full',
  start: 'ptask task start <id>',
  takeover: 'ptask task start <id> --takeover',
  done: 'ptask task complete <id> --evidence "..."',
  block: 'ptask task block <id> --reason "..."',
  unblock: 'ptask task unblock <id>',
  reopen: 'ptask task reopen <id>',
  release: 'ptask task release <id>',
  handoff: 'ptask task handoff <id> --note "..."',
  create: 'ptask task create --title "..."',
  update: 'ptask task update <id> ...',
  list: 'ptask task list',
  suggest: 'ptask status',
  dep: 'ptask task dependency',
  'create-batch': '已移除，无直接替代；请逐条 ptask task create',
  'sync-parents': '已移除，无直接替代',
  note: 'ptask task note <id> --kind progress "..."',
  session: 'ptask status --sessions',
  sessions: 'ptask status --sessions',
  ping: 'ptask task heartbeat',
  closeout: 'ptask status --closeout',
  whoami: 'ptask status',
  progress: 'ptask status --links',
  detail: 'ptask status --links / ptask task show <id> --link',
  timeline: '已移除；旧历史只读保留在升级前备份',
  schema: '已移除；运行 ptask --help --all 查看完整动作目录',
  index: '已移除；ptask doctor / ptask doctor --repair',
  daemon: '已移除；常驻 worker 仍由内部自动管理',
  skill: '旧技能入口已移除；新技能用 ptask skills install 安装',
  res: '已移除；旧数据只读保留',
  pre: '已移除；保留任务依赖',
  cause: '已移除；旧数据只读保留',
  git: '已移除；请直接使用 git',
  worktree: '已移除；请直接使用 git',
  policy: '已移除；负责人策略随任务模式退场，不再提供',
  admin: '已移除；备份用 ptask backup export/import，检查用 ptask doctor',
  backup: 'ptask backup export / ptask backup import <file>',
  archive: '已移除；任务归档用 ptask task update <id> --archived',
  delete: '已移除；不提供破坏性删除入口',
  purge: '已移除；不提供破坏性清理入口',
  people: '已移除',
  templates: '已移除',
  export: '已移除；备份用 ptask backup export',
}

/** Retired actions inside retained commands. */
export const LEGACY_ACTIONS = {
  task: {
    ready: 'ptask task list --ready',
    done: 'ptask task complete <id> --evidence "..."',
    takeover: 'ptask task start <id> --takeover',
    dep: 'ptask task dependency',
    'create-batch': '已移除',
    'sync-parents': '已移除',
    suggest: 'ptask status',
    status: 'ptask status',
  },
  version: {
    get: 'ptask version list / ptask version notes <code>',
    activate: 'ptask version update <code> --status active',
    archive: 'ptask version update <code> --status archived',
    delete: '已移除；不提供版本删除',
    prompt: '已移除；版本说明写作规则见 ptask-workflow skill 的 references/doc-writing.md',
  },
  milestone: {
    get: 'ptask milestone list',
    delete: '已移除；不提供里程碑删除',
    dep: 'ptask milestone update <code> --blocked-by <M-xxxx>',
  },
  migrate: {
    files: 'ptask migrate',
    'org-v2': 'ptask migrate（旧 schema 自动识别）',
    'version-v0.1.0': 'ptask migrate（旧版本自动基线化）',
    'default-done': 'ptask migrate（自动识别旧已完成任务）',
    'file-ledger': 'ptask migrate',
  },
}

export function findCommand(name) {
  return COMMANDS.find((command) => command.name === name) || null
}

export function actionsOf(name) {
  const command = findCommand(name)
  return command ? command.actions.map((action) => action.name) : []
}

export function isRemoved(command, action) {
  if (Object.prototype.hasOwnProperty.call(LEGACY_COMMANDS, command) && !findCommand(command)) return LEGACY_COMMANDS[command]
  if (LEGACY_ACTIONS[command] && action && Object.prototype.hasOwnProperty.call(LEGACY_ACTIONS[command], action)) return LEGACY_ACTIONS[command][action]
  return null
}
