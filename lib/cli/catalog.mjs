/**
 * Public action catalog for the ptask CLI.
 *
 * Exactly 6 top-level commands and 33 actions (status/task/version/milestone/inbox/doctor).
 * Help derives from this table; commands outside this catalog do not exist.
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
      // T-0543: per-action param tables — help renders them on `ptask task <action> --help`.
      { name: 'list', summary: '任务列表（可 --ready / --milestone / --status）', params: [
        flag('--ready', '只看就绪任务'),
        flag('--milestone <编码>', '按里程碑过滤'),
        flag('--status <状态>', '按状态过滤：open/doing/blocked/done/cancelled/all'),
        flag('--query <文本>', '按任务 ID 与标题模糊匹配——找任务首选，勿管道过滤列表输出'),
        flag('--limit <N>', '最多显示条数（默认 20）'),
        flag('--all', '显示全部条目'),
        flag('--blocked', '只看阻塞任务'),
        flag('--archived', '查看归档任务'),
        flag('--full', 'JSON 输出完整字段'),
      ] },
      { name: 'show', summary: '任务详情（可 --full / --context / --link）', params: [
        flag('--full', '全字段 + 历史 + 提交'),
        flag('--context', '关联视图：父/子/依赖/前置/资源'),
        flag('--link', '本机详情页直达链接'),
      ] },
      { name: 'create', summary: '新建任务', params: [
        flag('--title <标题>', '必填（也可作第一个位置参数）'),
        flag('--notes <文本>', '备注：范围/验收/背景'),
        flag('--goal <文本>', '目标（简报「下一步」的优先来源）'),
        flag('--priority <P0-P3>', '优先级（默认 P2）'),
        flag('--parent <id>', '父任务（容器任务）'),
        flag('--milestone <编码>', '归属里程碑（不填进需求池，完成前需认领）'),
        flag('--blocked-by <id,...>', '依赖（逗号分隔；多 ID 含空格请整体引号；默认 hard）'),
        flag('--dep-type <hard|soft>', '依赖类型（默认 hard；soft=契约先行，不阻塞开工）'),
        flag('--holder <人员>', '指定持有者（默认当前操作者）'),
        flag('--container', '建为容器任务'),
      ] },
      { name: 'update', summary: '更新任务字段或归档', params: [
        flag('--milestone <编码>', '认领/调整里程碑归属'),
        flag('--parent <id>', '调整父任务'),
        flag('--archived', '归档/取消归档'),
        flag('--version <标签>', '维护完成版本标签'),
        flag('--evidence <文本>', '维护完成证据'),
        flag('--force', '跳过持有/门禁守卫'),
      ] },
      { name: 'start', summary: '开工并取得简报（--takeover 接管；soft 依赖不阻塞开工）', params: [
        flag('--takeover', '接管同一人的其他会话占用的任务'),
        flag('--full', '详细开工简报'),
      ] },
      { name: 'complete', summary: '完成任务（必须带证据）', params: [
        flag('--evidence <文本>', '必填：摘要 + 验证/文件/命令/提交'),
        flag('--version <标签>', '真实发布标签或提交哈希'),
        flag('--force', '强制完成（跳过守卫）'),
        flag('--allow-empty-evidence', '允许空证据（慎用，审计可见）'),
      ] },
      { name: 'block', summary: '标记阻塞（必须带原因）', params: [
        flag('--reason <文本>', '必填：阻塞原因（自由文本权威）'),
        flag('--waiting-on <类别>', '等待对象：boss=用户/老板拍板，client=外部客户，tech=技术/依赖，other=其他'),
        flag('--owner <人员>', '催办对象（谁该被请示）'),
        flag('--review-on <YYYY-MM-DD>', '复核日期（过期在 closeout 标记）'),
        flag('--scheduled-for <YYYY-MM-DD>', '定时等待：到期开工，不属待拍板项'),
        flag('--decision <JSON>', '结构化决策卡：question + options 数组（进度页渲染回复选项）'),
      ] },
      { name: 'unblock', summary: '解除阻塞', params: [] },
      { name: 'release', summary: '释放任务占用', params: [
        flag('--note <文本>', '释放说明'),
        flag('--force', '强制释放'),
      ] },
      { name: 'handoff', summary: '交接并释放', params: [
        flag('--note <文本>', '交接说明'),
        flag('--next <文本>', '接手者的下一步'),
        flag('--waiting-on <类别>', '交接后的等待对象'),
        flag('--force', '强制交接'),
      ] },
      { name: 'reopen', summary: '重新打开已完成/取消任务', params: [] },
      { name: 'note', summary: '写回 goal/decision/progress/loop', params: [
        flag('--kind <类型>', 'goal/decision/progress/loop（默认 progress）'),
        flag('--text <文本>', '正文（也可作位置参数）'),
      ] },
      { name: 'dependency', summary: '查询/增删/修改任务依赖', params: [
        flag('list <id>', '列出依赖与被依赖'),
        flag('add <id> --blocked-by <id[,id...]>', '增加依赖；逗号/重复旗标多 ID 原子添加（含空格整体引号）；--dep-type（或 --type）<hard|soft>（soft=契约先行，不阻塞开工）、--note <文本>'),
        flag('remove <id> --blocked-by <id[,id...]>', '移除依赖；逗号多 ID 原子移除'),
        flag('update <id> --blocked-by <dep>', '改已有依赖的类型/备注：--dep-type <hard|soft> 和/或 --note <文本>（至少一项）'),
      ] },
      { name: 'heartbeat', summary: '续租当前会话心跳（仅 CLI）', params: [] },
    ],
  },
  {
    name: 'version',
    summary: '版本管理：候选、创建、更新、版本文档与发版',
    actions: [
      { name: 'suggest', summary: '只读候选版本号' },
      { name: 'create', summary: '创建版本（编码必须由用户确认）', params: [
        flag('--code <编码>', '版本编码（必须显式指定且经用户确认；候选见 version suggest）'),
        flag('--name <名称>', '版本名称'),
        flag('--description <文本>', '目标/范围/验收（短写 --desc）'),
        flag('--desc <文本>', '同 --description'),
        flag('--activate', '创建后立即激活'),
      ] },
      { name: 'list', summary: '版本列表' },
      { name: 'update', summary: '更新版本字段/状态（归档用 --status archived）', params: [
        flag('--name <名称>', '版本名称'),
        flag('--description <文本>', '目标/范围/验收（短写 --desc）'),
        flag('--desc <文本>', '同 --description'),
        flag('--status <状态>', 'planning/active/released/archived'),
        flag('--order <N>', '排序'),
      ] },
      { name: 'note', summary: '写里程碑级版本文档', params: [
        flag('--milestone <编码>', '目标里程碑（必填）'),
        flag('--title <标题>', '文档标题（默认里程碑名称）'),
        flag('--file <路径>', '定稿文件，整篇覆盖（禁追加）'),
      ] },
      { name: 'notes', summary: '查看版本说明与里程碑文档' },
    { name: 'compile', summary: '汇总编译版本说明' },
    { name: 'lint', summary: '校验版本文档（篇幅/固定标题/过程词）' },
    { name: 'release', summary: '发布版本并归档里程碑文档', params: [flag('--force', '强制收口：跳过未收口门槛，blocked 任务 park 到需求池并记录审计'), flag('--reason <文本>', '强制收口原因（--force 必填）')] },
    { name: 'archive', summary: '归档版本（终态，不可再流转）', params: [flag('--force', '强制收口：park blocked 任务到需求池并记录审计'), flag('--reason <文本>', '强制收口原因（--force 必填）')] },
    ],
  },
  {
    name: 'milestone',
    summary: '里程碑创建、查询、验收更新与详情链接',
    actions: [
      { name: 'create', summary: '创建里程碑', params: [
        flag('--name <名称>', '里程碑名称（或第一个位置参数）'),
        flag('--description <文本>', '目标（必填，短写 --desc）'),
        flag('--desc <文本>', '同 --description'),
        flag('--deliverable <文本>', '交付物（必填，短写 --deliv）'),
        flag('--deliv <文本>', '同 --deliverable'),
        flag('--version <版本>', '归属版本（不填进需求池）'),
        flag('--criteria <标准>', '验收标准（重复旗标/逗号分隔，短写 --crit）'),
        flag('--crit <标准>', '同 --criteria'),
        flag('--accept-mode <方式>', 'self/user/customer'),
        flag('--reason <文本>', '创建理由'),
      ] },
      { name: 'list', summary: '查看里程碑' },
      { name: 'update', summary: '更新目标、验收或依赖', params: [
        flag('--name <名称>', '里程碑名称'),
        flag('--description <文本>', '目标（短写 --desc）'),
        flag('--desc <文本>', '同 --description'),
        flag('--status <状态>', 'active/done'),
        flag('--order <N>', '排序'),
        flag('--version <版本>', '归属版本'),
        flag('--criteria <标准>', '验收标准（短写 --crit）'),
        flag('--crit <标准>', '同 --criteria'),
        flag('--deliverable <文本>', '交付物（短写 --deliv）'),
        flag('--deliv <文本>', '同 --deliverable'),
        flag('--accept-mode <方式>', 'self/user/customer'),
        flag('--reason <文本>', '创建理由'),
        flag('--evidence <文本>', '验收证据（关闭时必填）'),
        flag('--sign-off <人员>', '用户签收人'),
        flag('--blocked-by <M-xxxx>', '前置里程碑'),
      ] },
      { name: 'link', summary: '生成里程碑详情页直达链接（T-0552）' },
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
    name: 'doctor',
    summary: '检查项目、索引与配置',
    actions: [],
    flags: [flag('--repair', '执行安全修复（含 stale 锁回收、孤儿 worker 清理）'), flag('--lock-status', '仅查看锁状态（索引/台账/配置/daemon 启动锁）'), flag('--lock-reset', '回收 stale 锁（仅 PID 死亡/心跳超时/超龄；不碰活锁）')],
  },
]

/** Every command/action pair in the public surface. */
export const ACTIONS = COMMANDS.flatMap((command) =>
  command.actions.length ? command.actions.map((action) => ({ command: command.name, action: action.name })) : [{ command: command.name, action: null }],
)

export const COMMAND_COUNT = COMMANDS.length
export const ACTION_COUNT = ACTIONS.length

export function findCommand(name) {
  return COMMANDS.find((command) => command.name === name) || null
}

export function actionsOf(name) {
  const command = findCommand(name)
  return command ? command.actions.map((action) => action.name) : []
}
