/**
 * Command registry — the single source of truth for `--help` and `ptask schema`.
 *
 * Why a registry instead of hand-written help strings: help text used to be one
 * global blob printed for every command, so `ptask task update --help` and
 * `ptask --help` were byte-identical and callers had to read the parser source
 * (or trigger an error) to learn which flags an action accepts. Adding an action
 * here makes it self-documenting for humans and machine-discoverable for agents.
 *
 * Keep `actions[].flags` in sync with the CLI parser: it is documentation, not
 * validation.
 */

/** Flags accepted by every command. */
export const GLOBAL_FLAGS = [
  { name: '--root', value: 'DIR', desc: '项目根目录（默认从当前目录向上找 docs/ptask）' },
  { name: '--by', value: 'ACTOR', desc: '记录到时间轴的工具身份，如 wb:zhangsan' },
  { name: '--json', boolean: true, desc: '输出单个 JSON 文档，诊断信息走 stderr' },
  { name: '--no-sweep', boolean: true, desc: '跳过本次命令前的惰性自动回收清扫（纯读命令默认已跳过；reclaim 仍可由写命令或进度轮询触发）' },
  { name: '--config', value: 'FILE', desc: '读取指定配置文件（相对项目根）' },
  { name: '--help', boolean: true, desc: '查看该命令/子命令的用法' },
]

/** Reusable flag descriptions, keyed by flag name without dashes. */
export const FLAG_DOCS = {
  id: '任务 ID（也可作为位置参数）',
  title: '任务标题',
  parent: '父任务 ID；父任务因此成为容器，由子任务汇总状态',
  priority: '优先级 P0~P5（P0 最高；非法值 INVALID 拒绝，不静默降级）',
  notes: '任务描述：只写「做什么 + 验收标准」，超过 300 字会提示',
  goal: '任务目标（可选；写入 context.goal：create --goal / note goal / update --goal，--clear 清除）',
  milestone: '里程碑编码（M-xxxx；default 为需求池（临时想法/需求/创意，不归属版本）；也可用版本内标签如 v0.1.0-M1 或唯一名称）',
  criteria: '验收标准，逗号分隔（软性：缺省只警告不拦截）',
  deliverable: '交付物：对外可验收的成果（milestone create 必填）',
  'accept-mode': '验收方式：self 自检 | user 用户签收 | customer 客户签收',
  holder: '创建时直接指派负责人',
  claim: '创建时认领给自己（等价 --holder 自己）',
  'blocked-by': '依赖的任务 ID，可重复；表示「本任务依赖该任务」',
  'dep-type': '依赖类型 hard|soft（默认 hard，hard 未完成不能开工）',
  branch: '可选参考分支（只作说明，不限制创建/开工/写入；update 传空字符串可清除）',
  type: '依赖类型 hard|soft',
  'no-history': '不输出时间轴',
  full: '不截断长文本；show 时输出完整详情',
  context: 'show 时输出关系视图（父/子/依赖/前置/资料）',
  brief: 'show 时输出摘要（默认）',
  query: '按 ID/标题模糊搜索',
  all: '不限制条数（默认 ready 3 条、list 20 条）',
  status: '按状态过滤：open|doing|done|blocked|cancelled|all',
  blocked: '只列有效状态为 blocked 的任务',
  ready: '只列就绪任务',
  flat: '不按版本/里程碑分组',
  archived: '查询归档而不是当前看板',
  limit: '最多返回条数',
  reason: '阻塞原因',
  'waiting-on': '阻塞等待对象：client|boss|tech|other（可选，结构化分组；缺省归 other）',
  'review-on': '阻塞复核日期 YYYY-MM-DD（可选；早于今天标记逾期）',
  decision: '结构化决策卡 JSON（可选）：{"question":"一句话问题","options":[{"label":"选项名","sendText":"指令正文（页面自动拼接编号）","recommended":true,"why":"理由"}]}——2–4 项、sendText 必填、至多一个推荐；非法整单拒绝；进度页据此渲染任务专属回复选项，unblock/release 清除',
  note: '备注（释放说明 / 依赖说明）',
  next: '交接的下一步建议（handoff --next）',
  'waiting-on': '交接的等待对象（handoff --waiting-on）',
  evidence: '完成证据：命令输出、测试结果、验证结论',
  'evidence-file': '从文件读取完成证据（UTF-8 去 BOM，内容原样含换行；与 --evidence 互斥；适合长/多行证据）',
  version: '证据对应的上线版本号',
  'allow-empty-evidence': '显式放行「无证据完成」：仅当确实没有证据可写时使用；默认显式与自动证据均为空时拒绝完成',
  'awaiting-merge-owner': '登记了工作树分支但 done 时尚未合并的负责人；与 --merge-due 一起显式登记等待合并',
  'merge-due': '等待合并的截止日期（YYYY-MM-DD），与 --awaiting-merge-owner 搭配使用',
  force: '跳过校验（谨慎使用）',
  name: '名称',
  code: '编码',
  description: '说明',
  aliases: '别名，逗号分隔',
  order: '排序值',
  text: '文本内容（也可作为位置参数）',
  close: '关闭第 N 条未关闭事项（从 1 开始）',
  append: '追加到现有内容之后，而不是覆盖',
  backfill: '补登记历史完成项：跳过 doing 校验，必须显式给 --version',
  container: '把任务显式标记为容器（未挂子任务时也不能开工）',
  role: 'container|task，设置任务角色',
  file: '文件路径',
  format: '导出格式：md|xlsx|json|html',
  scope: '导出范围：active|archive|all（默认 active）',
  'dry-run': '只预览，不写盘',
  'older-than-days': '仅用于 admin history-prune：清理早于 N 天前的历史条目（N>0）',
  before: '仅用于 admin history-prune：清理早于该 ISO 时间的历史条目',
  'create-only': '不做 id 匹配，全部按新建导入（跨项目复制时用，原 id 存进 legacyId）',
  template: 'HTML 导出模板：内置名 report，或自定义 .html 文件路径',
  cascade: '级联处理子任务',
  purge: '同时物理删除',
  ids: '任务 ID 列表，逗号分隔',
  confirm: '确认执行危险操作',
  'include-open': '批量归档时包含未完成任务',
  person: '人员名称',
  close_loop: '关闭指定序号的未关闭事项',
  port: '详情服务端口，整数 1024–65535；优先级高于环境和用户配置',
  markdown: '输出可直接使用的 Markdown 链接',
  web: '输出直达本机网页地址（默认行为；保留用于兼容）',
}

/**
 * Top-level short verbs of the task domain: `ptask start T-1` is exactly
 * `ptask task start T-1`. Single source of truth — the CLI router (main.mjs)
 * dispatches with this map and help/schema derive their listings from it, so
 * a verb taught by the skill can never drift away from the router again.
 */
export const TASK_SHORT = new Map([
  ['ready', 'ready'],
  ['show', 'show'],
  ['get', 'get'],
  ['start', 'start'],
  ['takeover', 'takeover'],
  ['done', 'done'],
  ['block', 'block'],
  ['unblock', 'unblock'],
  ['reopen', 'reopen'],
  ['release', 'release'],
  ['handoff', 'handoff'],
  ['create', 'create'],
  ['update', 'update'],
  ['list', 'list'],
  ['status', 'status'],
  ['suggest', 'suggest'],
  ['dep', 'dep'],
  ['create-batch', 'create-batch'],
  ['sync-parents', 'sync-parents'],
])

function doc(name) {
  return FLAG_DOCS[name] || ''
}

function action(name, summary, usage, flags = [], example = '') {
  // String entries resolve through FLAG_DOCS; object entries override inline
  // (used when one flag name, e.g. --title, means different things per command
  // and FLAG_DOCS cannot hold duplicate keys).
  return {
    name,
    summary,
    usage,
    flags: flags.map((flag) => (typeof flag === 'string' ? { name: `--${flag}`, desc: doc(flag) } : flag)),
    example,
  }
}

export const COMMANDS = [
  {
    name: 'task',
    summary: '任务域：查询、建单、状态流转、依赖',
    actions: [
      action('ready', '列出可立即开工的任务（默认 3 条）', 'ready [--limit N] [--all] [--milestone M]', ['limit', 'all', 'milestone'], 'ptask ready --limit 3'),
      action('start', '开始任务：置 doing 并占用负责人；默认返回摘要简报。被同一人的另一会话占用时提醒占用方会话与活动证据（SESSION_HELD），不静默抢占', 'start <id> [--full]', ['full'], 'ptask start T-0007'),
      action('takeover', '接管被同一人另一会话占用的任务：先用 session <短码> 确认对方已结束；接管无需 --force，对方活动新鲜（默认 5 分钟内）时拒绝，--force 兜底并记入历史', 'takeover <id> [--full] [--force]', ['full', 'force'], 'ptask takeover T-0081'),
      action('done', '完成任务：必须附证据（显式 --evidence 或 --evidence-file，缺省尝试 git 提交摘要；均为空则拒绝，--allow-empty-evidence 显式放行）；发布/部署任务须显式 release tag 版本；登记了工作树分支但未合并时须用 --awaiting-merge-owner + --merge-due 显式登记等待合并（或先 mark-merged）；关闭里程碑时会提示归档', 'done <id> (--evidence "..." | --evidence-file F) [--version v] [--allow-empty-evidence] [--awaiting-merge-owner X --merge-due YYYY-MM-DD] [--force] [--backfill]', ['evidence', 'evidence-file', 'version', 'allow-empty-evidence', 'awaiting-merge-owner', 'merge-due', 'force', 'backfill'], 'ptask done T-0007 --evidence "12/12 通过" --version v0.1.0'),
      action('release', '释放占用：doing/blocked 回到 open 并保留交接进度；任务本就未被占用（open 且无持有者）时为 no-op，不写库', 'release <id> [--note "..."] [--force]', ['note', 'force'], 'ptask release T-0007 --note "等客户确认"'),
      action('handoff', '一站式交接：释放占用并持久化结构化交接（已做/下一步/等待谁/未关闭），下一位 start 简报直接包含；持有者/会话守卫与 release 相同', 'handoff <id> --note "..." [--next "..."] [--waiting-on "..."] [--force]', ['note', 'next', 'waiting-on', 'force'], 'ptask handoff T-0007 --note "完成解析层" --next "跑回归" --waiting-on "客户确认口径"'),
      action('block', '标记阻塞，必须写原因；可选 --waiting-on client|boss|tech|other / --owner / --review-on 结构化等待信息（closeout/status 按等待对象分组并标逾期）；--decision JSON 写结构化决策卡——进度页渲染任务专属回复选项（至多一个推荐；unblock/release 清除；非法整单拒绝）', 'block <id> --reason "..." [--waiting-on client|boss|tech|other] [--owner X] [--review-on YYYY-MM-DD] [--decision JSON]', ['reason', 'waiting-on', 'owner', 'review-on', 'decision'], 'ptask block T-0007 --reason "等 GPU 到货" --waiting-on tech --review-on 2027-01-15'),
      action('unblock', '解除阻塞（不影响进行中状态）', 'unblock <id>', [], 'ptask unblock T-0007'),
      action('reopen', '把已完成/已取消任务重新打开', 'reopen <id>', [], 'ptask reopen T-0007'),
      action('create', '新建任务。默认归属当前用户与当前会话（负责人），状态仍未开始且进入 ready；未开始时任何人可直接认领，无需释放或接管；不会自动绑定 git 分支', 'create --title "..." [--parent id] [--priority P] [--notes "..."] [--goal "..."] [--milestone M] [--holder X | --claim] [--container] [--blocked-by id] [--branch 参考分支]', ['title', 'parent', 'priority', 'notes', 'goal', 'milestone', 'holder', 'claim', 'container', 'blocked-by', 'dep-type', 'branch'], 'ptask create --title "PDF 解析接入" --parent T-0075 --priority P0 --notes "做什么 + 验收标准"'),
      action('create-batch', '按清单批量建单：JSON 文件或含 ```json 围栏块的 md；临时 key 映射新 ID，parent/blocked-by/milestone 一次校验、单事务提交，任一条非法整批拒绝；--dry-run 只预览', 'create-batch <file> [--format json|md] [--dry-run]', [{ name: '--format', desc: '清单格式：json（默认）| md（需含 ```json 围栏块）' }, 'dry-run'], 'ptask create-batch plan.json --dry-run'),
      action('list', '按条件列任务；文本默认 20 条，不含备注/决策；--full 返回完整任务', 'list [--status S] [--milestone M] [--blocked] [--ready] [--query Q] [--limit N] [--all] [--archived] [--full]', ['status', 'milestone', 'blocked', 'ready', 'query', 'limit', 'all', 'archived', 'full'], 'ptask list --status open --limit 20'),
      action('show', '查看单条任务：默认摘要，--context 关系，--full 完整', 'show <id> [--brief|--context|--full] [--json]', ['brief', 'context', 'full'], 'ptask show T-0007 --context'),
      action('get', '兼容旧名：查看单条任务全貌（含历史、决策、依赖）', 'get <id> [--no-history] [--full]', ['no-history', 'full'], 'ptask get T-0007'),
      action('update', '修改字段；改 notes 是覆盖式；--goal 空字符串清除目标；--milestone 移动任务到其他里程碑；--evidence/--evidence-file 更新已完成任务的证据；分支仅为可选参考元数据', 'update <id> [--title] [--priority] [--notes] [--goal] [--parent] [--milestone M] [--role] [--branch <参考分支|空字符串清除>] [--version] [(--evidence "..." | --evidence-file F)] [--force]', ['title', 'priority', 'notes', 'goal', 'parent', 'milestone', 'role', 'branch', 'version', 'evidence', 'evidence-file', 'force'], 'ptask update T-0007 --notes "做什么 + 验收标准"'),
      action('dep', '依赖管理：add/remove/list。方向是「前者依赖后者」', 'dep add|remove <id> --blocked-by <id> [--type hard|soft] [--note "..."]\n  dep list <id>', ['blocked-by', 'type', 'note'], 'ptask dep add T-0091 --blocked-by T-0090'),
      action('status', '摘要：计数 + 少量待开工建议', 'status', [], 'ptask status'),
      action('suggest', '只读推荐一条最该开工的任务，并给出排序理由与备选', 'suggest', [], 'ptask suggest --json'),
      action('sync-parents', '收口子任务已全部完成的父任务（含子任务已归档的场景），聚合版本与证据', 'sync-parents [--dry-run]', ['dry-run'], 'ptask sync-parents --dry-run'),
    ],
  },
  {
    name: 'session',
    summary: '会话在场查询：占用方活动证据（ptask 心跳 / DSH 会话日志 / 任务写回）与其在本项目的占用',
    actions: [
      action('show', '查询一个会话（完整 ID 或短码）的活动证据与本项目占用；信号非结论，长任务静默期所有信号都会变旧', 'session <id|短码> [--json]', [], 'ptask session c3374c31'),
      action('list', '列出最近调用过 ptask 的会话及其占用（含本项目有持有任务但无心跳的会话）', 'sessions [--json]', [], 'ptask sessions'),
    ],
  },
  {
    name: 'inbox',
    summary: '老板指令通道：读取/已读/完成老板在 docs/ptask/BOSS-INBOX.md 追加的指令；每轮开始/恢复与重要检查点必读，未读最高优先级响应',
    actions: [
      { name: '(default)', summary: '列出指令与状态（未读/已读/完成）；无文件时给出创建指引', usage: 'inbox [--file F] [--json]', flags: [{ name: '--file', desc: '指令文件路径（默认 <项目>/docs/ptask/BOSS-INBOX.md）' }], example: 'ptask inbox' },
      { name: 'ack', summary: '标记指令已读（编号、--all 或文本子串）；--task 记录承接任务', usage: 'inbox ack <编号|--all|子串> [--task T-xxxx]', flags: [{ name: '--all', desc: '全部标记已读' }, { name: '--task', desc: '承接该指令的任务编号（如 T-0042）' }], example: 'ptask inbox ack --all' },
      { name: 'done', summary: '标记指令已完成（编号、--all 或文本子串）；--task 记录承接任务', usage: 'inbox done <编号|--all|子串> [--task T-xxxx]', flags: [{ name: '--all', desc: '全部标记完成' }, { name: '--task', desc: '承接该指令的任务编号（如 T-0042）' }], example: 'ptask inbox done 2 --task T-0042' },
    ],
  },
  {
    name: 'ping',
    summary: '轻量续租当前会话心跳（只写心跳、不写任务内容），供长任务主动保持在场；纯读，不触发回收清扫',
    actions: [
      action('(default)', '刷新当前会话的 ptask 心跳（需要 PTASK_SESSION 或 DSH_SESSION_ID）；退出即可看到 lastSeenAt', 'ping [--json]', [], 'ptask ping --json'),
    ],
  },
  {
    name: 'closeout',
    summary: '收口门禁：核对 open/doing 是否清零，判断能否结束本轮或标记目标完成',
    actions: [
      action('(default)', '台账清零判定：无 open/doing 叶子任务才可收口；blocked 须各自带待拍板原因', 'closeout [--json]', [], 'ptask closeout --json'),
    ],
  },
  {
    name: 'note',
    summary: '任务笔记：目标、决策流水、进度、未关闭事项',
    actions: [
      action('get', '查看全部上下文', 'note get <id>', [], 'ptask note get T-0075'),
      action('decision', '追加一条决策（追加式，永不覆盖）', 'note decision <id> "文本"', [], 'ptask note decision T-0075 "PDF 用 pdfplumber 抽文本层"'),
      action('progress', '写进度快照。默认覆盖，--append 才是追加', 'note progress <id> "文本" [--append]', ['append'], 'ptask note progress T-0075 "已完成解析器" --append'),
      action('goal', '记录任务目标（context.goal，可选字段）；--clear 清除', 'note goal <id> "目标文本" | note goal <id> --clear', ['clear'], 'ptask note goal T-0075 "交付可验收的 CLI 门禁"'),
      action('loop', '登记或关闭未关闭事项', 'note loop <id> "文本" | note loop <id> --close N', ['close'], 'ptask note loop T-0075 --close 1'),
    ],
  },
  {
    name: 'version',
    summary: '版本（发布火车）：默认 v{x.y.z}（v0.1.0、v0.2.0），版本号即发版号；同一时刻仅一个 active',
    notes: '状态流转：planning → active → released；planning/active/released 可归档，archived 为终态。版本号必须由用户确认，禁止自动编号或自动创建版本：需要新建版本时先运行 ptask version suggest 获取带理由的候选版本号，用提问工具询问用户（推荐项放首位，并允许另选或自行输入），等用户选定后再以显式编码执行 version create <已确认的版本号>。版本创建时不自动创建空里程碑，里程碑按需显式创建，避免空默认里程碑阻塞验收/发版。v0.1.0 是基线版本，承载历史/基线里程碑，不可删除。项目可在 docs/ptask/config.json 的 versioning 配置 format / pattern / autoIncrement / notesDir / archiveDir / notesPrompt。创建版本时 --name 与 --description 必填（目标/范围/验收口径；页面按标签分块列表展示），创建里程碑时先列出现有里程碑查重（内容重叠？能否调整既有里程碑适配？是否确有必要新建？），--description（预期结果与范围）+ --deliverable（预期交付物）必填、--criteria 建议填写：它们分别是版本说明与里程碑版本文档的预期目标，交付时只对照写实际结果；版本预期目标与里程碑目标后续可随时用 version update / milestone update 修改。任务可先放入不归属任何版本的 default 需求池（收存临时想法、临时需求或创意），版本迭代时用 task update --milestone 选择性认领到当前版本里程碑。版本文档按里程碑编写：docs/versions/${version}_M-xxxx.md，任务不再写版本说明；版本说明 docs/versions/${version}.md 随里程碑文档同步刷新（简洁明了、先讲重点，写作标准与提示词见 docs/templates/version-notes-prompt.md；提示词在 DSH 插件配置→「提示词」中查看/编辑/保存/恢复默认，本机保存后立即生效，进度页不再显示提示词，ptask version prompt 查看当前生效内容）；发版时定稿版本说明并把里程碑文档归档到 docs/versions/archive/${version}/（保留可恢复副本），活动目录只保留最终 ${version}.md。',
    actions: [
      action('suggest', '只读：输出带理由的候选版本号供向用户提问（不会创建版本、不会自动编号）', 'version suggest [--json]', [], 'ptask version suggest'),
      action('create', '新建版本：必须显式给出经用户确认的版本号（位置参数或 --code），缺省编码直接 INVALID 并给出候选提示；禁止自动编号/自动创建。--name 与 --description（目标/范围/验收口径）必填，--description 即版本说明的预期目标；不自动创建空里程碑，需要时用 milestone create 显式创建；--activate 创建后立即激活（当前已有 active 版本时拒绝激活并保留为 planning）', 'version create <已确认的版本号> --name "..." --description "目标/范围/验收口径" [--activate]', [{ name: '--name', desc: '版本名称（必填）' }, { name: '--description', desc: '预期目标（必填）：按“目标（一句话价值）/ 范围 / 验收口径”写，作为版本说明的预期目标' }, { name: '--code', desc: '版本编码（必填，等价于位置参数）：必须由用户先确认，如 v0.4.0、v0.4.1；不会自动补全' }, { name: '--activate', boolean: true, desc: '创建后立即激活为当前版本' }], 'ptask version create v0.4.0 --name "下一迭代" --description "目标：.../范围：.../验收口径：..." --activate'),
      action('list', '列出全部版本与进度（当前 active 版本带标记）', 'version list', [], 'ptask version list'),
      action('get', '查看单个版本：说明/进度/发版时间/里程碑清单', 'version get <code>', [], 'ptask version get v0.1.0'),
      action('update', '修改版本名称/说明/状态（状态流转校验：planning→active→released，可归档；archived 终态）', 'version update <code> [--name "..."] [--description "..."] [--status planning|active|released|archived] [--order N]', [{ name: '--name', desc: '版本名称' }, { name: '--description', desc: '版本说明' }, { name: '--status', desc: '目标状态（等价 activate/release/archive）' }, 'order'], ''),
      action('activate', '激活为当前版本（唯一 active 发布火车；已有其他 active 时 CONFLICT）', 'version activate <code>', [], 'ptask version activate v0.2.0'),
      action('release', '发版：版本号即发版号，盖 releasedAt 时间戳；定稿版本说明 ${version}.md，归档同版本里程碑文档到 archive/${version}/ 并保留可恢复副本', 'version release <code> [--notes-file <path>]', [{ name: '--notes-file', desc: '用该文件的定稿内容写入版本说明（可选）' }], 'ptask version release v0.1.0'),
      action('note', '由里程碑编写/更新版本文档 docs/versions/${version}_M-xxxx.md（任务不再写版本说明）；默认同步刷新版本说明（人工定稿不覆盖）', 'version note <code> --milestone <M-xxxx> [--title "..."] [--text "..."] [--file <path>] [--append] [--no-sync]', [{ name: '--milestone', desc: '编写版本文档的里程碑编码（必填，如 M-0031，须归属该版本）' }, { name: '--title', desc: '文档标题（缺省用里程碑名称）' }, { name: '--text', desc: '说明正文（Markdown；与 --file 二选一；多行内容建议用 --file）' }, { name: '--file', desc: '从文件读取说明正文（多行 Markdown 推荐）' }, { name: '--append', boolean: true, desc: '追加到已有里程碑文档末尾' }, { name: '--no-sync', boolean: true, desc: '不自动同步版本说明文档' }], 'ptask version note v0.1.0 --milestone M-0031 --title "版本规范" --file docs/versions/draft.md'),
      action('notes', '查看版本的版本说明与里程碑版本文档列表（含归档文档）', 'version notes <code> [--json]', [], 'ptask version notes v0.1.0'),
      action('prompt', '查看版本说明生成提示词的生效内容与来源（在 DSH 插件配置→「提示词」中编辑/保存/恢复默认；项目 notesPrompt 仅作默认文件回退）', 'version prompt [--json]', [], 'ptask version prompt'),
      action('compile', '将同版本里程碑文档按主题合并为精简版本说明 ${version}.md；--notes-file 写入定稿，--force 覆盖人工定稿', 'version compile <code> [--notes-file <path>] [--force]', [{ name: '--notes-file', desc: '定稿文件路径（写入并覆盖版本说明）' }, { name: '--force', boolean: true, desc: '强制重写现有版本说明（含人工定稿）' }], 'ptask version compile v0.1.0'),
      action('archive', '归档版本（终态，不可再流转）', 'version archive <code>', [], ''),
      action('delete', '删除版本：其下必须已无里程碑（否则 CONFLICT）；v0.1.0 基线不可删除', 'version delete <code>', [], ''),
    ],
  },
  {
    name: 'milestone',
    summary: '里程碑（归属版本；含目标/交付物/验收标准与进度汇总）',
    notes: '新建里程碑硬门槛（2026-12-28 拍板）：--description（明确目标）与 --deliverable（交付物）必填，缺失 INVALID 拦截；--criteria 缺失只软警告。需求池（default）不归属任何版本、不可删除，用于收存临时想法、临时需求或创意；版本迭代时用 task update --milestone 选择性认领到当前版本里程碑。显示标签 <版本号>-M<序号>（如 v0.1.0-M1）派生自版本归属，内部编码 M-xxxx 不变。',
    actions: [
      action('create', '新建里程碑。创建前先列出现有里程碑（milestone list --version）查重：内容重叠？能否调整既有里程碑适配？是否确有必要新建？能调整用 milestone update，不重复建。硬门槛：--description（预期达成什么结果与范围）与 --deliverable（可验收的预期交付物）必填，缺失 INVALID 拦截；--criteria（验收标准）建议填写、缺失软警告。三者作为里程碑版本文档的预期目标，后续可用 milestone update 修改。缺省归属当前 active 版本', 'milestone create --name "..." --description "预期结果与范围" --deliverable "可验收的预期交付物" [--version v0.1.0] [--criteria a,b] [--accept-mode self|user|customer] [--reason "..."]', [{ name: '--name', desc: '里程碑名称（必填，也可用位置参数）' }, { name: '--description', desc: '预期目标（必填）：达成什么结果与范围，作为里程碑版本文档的预期目标' }, { name: '--deliverable', desc: '预期交付物（必填）：可验收的成果' }, { name: '--version', desc: '归属版本编码（默认 v{x.y.z}，如 v0.1.0；缺省用当前 active 版本）' }, { name: '--criteria', desc: '验收标准（建议填写）：怎么判断达成' }, 'accept-mode', 'reason'], 'ptask milestone create --name "里程碑甲" --version v0.1.0 --description "预期结果与范围" --deliverable "预期交付物" --criteria "标准1,标准2"'),
      action('list', '按 版本→里程碑 分组列出（--version 只看某版本；--active 只看进行中的里程碑）', 'milestone list [--version v0.1.0] [--active]', [{ name: '--version', desc: '只列该版本下的里程碑' }, { name: '--active', desc: '只列进行中（active）的里程碑；默认输出不变' }], 'ptask milestone list --active'),
      action('get', '查看单个里程碑：版本归属/标签/目标/交付物/验收标准/前置', 'milestone get <code>', [], 'ptask milestone get M-0002'),
      action('update', '修改名称/说明/验收字段/状态/归属版本（--version 移动到其他版本并重排版本内序号）；done 必须 --evidence，user/customer 签收另需 --sign-off', 'milestone update <code> [--name] [--description] [--criteria a,b] [--deliverable "..."] [--accept-mode M] [--version v0.1.0] [--reason "..."] [--status S] [--evidence "..."] [--sign-off "..."]', ['name', 'description', 'criteria', 'deliverable', 'accept-mode', { name: '--version', desc: '目标版本编码：把里程碑移动到其他版本' }, 'reason', 'status', 'evidence', 'sign-off'], ''),
      action('delete', '删除里程碑；仍有任务时须 --force（任务移入需求池 default 后删除）；default 需求池不可删除', 'milestone delete <code> [--force]', ['force'], ''),
      action('dep', '里程碑之间的前后置关系', 'milestone dep add|remove <code> --blocked-by <code>', ['blocked-by'], ''),
    ],
  },
  {
    name: 'res',
    summary: '资源：把外部产物（文档、脚本、URL）挂到任务上',
    actions: [
      action('add', '登记资源', 'res add <id> --title "..." [--type T] [--url U] [--note "..."]', [{ name: '--title', desc: '资源标题（必填）' }, { name: '--type', desc: '资源类型（默认 doc）' }, { name: '--url', desc: '资源 URL' }, { name: '--note', desc: '备注' }], ''),
      action('approve', '确认资源已可用', 'res approve <id> <资源ID> [--note "..."]', [{ name: '--resource', desc: '资源 ID（也可用位置参数）' }, 'note'], ''),
      action('supersede', '标记资源被取代', 'res supersede <id> <资源ID> --by-resource <新资源ID>', [{ name: '--resource', desc: '资源 ID（也可用位置参数）' }, { name: '--by-resource', desc: '取代它的新资源 ID' }], ''),
      action('list', '列出资源', 'res list <id> [--status S]', [{ name: '--status', desc: '资源状态过滤：draft|approved|superseded' }], ''),
    ],
  },
  {
    name: 'pre',
    summary: '前置条件：外部输入是否到位',
    actions: [
      action('add', '登记前置条件', 'pre add <id> --name "..." [--required]', ['name', 'required'], ''),
      action('confirm', '确认前置已满足', 'pre confirm <id>', [], ''),
      action('remove', '移除前置', 'pre remove <id>', [], ''),
      action('list', '列出前置', 'pre list <id>', [], ''),
    ],
  },
  {
    name: 'cause',
    summary: '因果关系：记录任务之间的影响因素',
    actions: [
      action('add', '登记原因（纯叙事，不影响排期）', 'cause add <id> --type <类型> --ref <目标ID> [--note "..."]', [{ name: '--type', desc: '原因类型（如 task）' }, { name: '--ref', desc: '原因指向的任务/资源 ID' }, 'note'], ''),
      action('remove', '移除原因', 'cause remove <id> --type <类型> --ref <目标ID>', [{ name: '--type', desc: '原因类型' }, { name: '--ref', desc: '原因指向的任务/资源 ID' }], ''),
      action('list', '列出原因', 'cause list <id>', [], ''),
      action('chain', '查看因果链', 'cause chain <id> [--depth N]', [{ name: '--depth', desc: '链深度（默认 3）' }], ''),
    ],
  },
  {
    name: 'git',
    summary: 'Git 集成：关联仓库、提交钩子，以及后台交付去向同步',
    actions: [
      action('link', '把当前提交关联到任务', 'git link <id>', [], ''),
      action('hook', '安装/卸载提交钩子', 'git hook install|uninstall', [], ''),
      action('sync', '后台同步任务交付提交相对主分支/活跃分支的状态到 SQLite；详情页只读快照', 'git sync [--no-fetch] [--active-window-days N] [--limit N] [--risk-hours N] [--main-branch NAME] [--watch --interval SECONDS]', ['no-fetch', 'active-window-days', 'limit', 'risk-hours', 'main-branch', 'watch', 'interval'], 'ptask git sync --no-fetch --json'),
    ],
  },
  {
    name: 'admin',
    summary: '管理操作：归档、导入导出、批量修正',
    actions: [
      action('archive', '归档已完成任务', 'admin archive <id>', [], ''),
      action('unarchive', '取消归档', 'admin unarchive <id>', [], ''),
      action('archive-batch', '按版本/里程碑/ID 批量归档（--version 展开为该版本全部里程碑）', 'admin archive-batch [--ids a,b] [--milestone M] [--version v0.1.0] [--include-open]', ['ids', 'milestone', { name: '--version', desc: '按版本批量归档：展开为该版本全部里程碑下已完成的任务' }, 'include-open'], ''),
      action('delete', '删除任务', 'admin delete <id> [--cascade] [--purge]', ['cascade', 'purge'], ''),
      action('claim-batch', '批量领取未开始的叶子任务', 'admin claim-batch [--limit N] [--force]', ['limit', 'force'], ''),
      action('release-batch', '批量释放当前负责人持有的任务', 'admin release-batch', [], ''),
      action('reclaim-stale', '自动回收长期无写回的进行中任务占用（释放回未开始，不完成/不归档）', 'admin reclaim-stale [--dry-run]', ['dry-run'], ''),
      action('check', '校验看板一致性', 'admin check', [], 'ptask admin check'),
      action('people', '列出人员与在办数量', 'admin people', [], ''),
      action('repair-people', '修正无效的人员字段', 'admin repair-people [--person X] [--dry-run]', ['person', 'dry-run'], ''),
      action('timeline-clear', '清空时间轴（危险）', 'admin timeline-clear --confirm', ['confirm'], ''),
      action('history-prune', '清理项目历史变更日志的旧条目：默认只预览，--confirm 才删除；可配 history.retentionDays 作为默认保留天数', 'admin history-prune --older-than-days N | --before ISO [--confirm] [--dry-run]', ['older-than-days', 'before', 'confirm', 'dry-run'], 'ptask admin history-prune --older-than-days 90'),
      action('export', '导出看板为 md / xlsx / json / html（单文件离线报告）', 'admin export [--format md|xlsx|json|html] [--scope active|archive|all] [--template NAME|PATH] [--title "..."]', ['format', 'scope', 'template', { name: '--title', desc: 'HTML 导出报告标题' }], 'ptask admin export --format html --scope all'),
      action('templates', '列出内置 HTML 模板及其绝对路径（复制出去即可自定义）', 'admin templates', [], 'ptask admin templates'),
      action(
        'import-file',
        '从文件导入任务。json 格式按 id 幂等合并（存在则更新，不存在则新建），逐条给结果',
        'admin import-file <file> [--format md|xlsx|json] [--dry-run] [--create-only]',
        ['format', 'dry-run', 'create-only'],
        'ptask admin import-file backlog.json --dry-run',
      ),
      action('backup-export', '导出整项目备份 JSON 到 stdout（不写项目快照文件）', 'admin backup-export [--json]', [], 'ptask admin backup-export --json'),
      action('backup-import', '从备份 JSON 导入（覆盖所选项目；导入前先备份）', 'admin backup-import <file> | --file <file> [--json]', ['file'], 'ptask admin backup-import backup.snapshot --json'),
    ],
  },
  {
    name: 'detail',
    summary: '任务详情：本机只读服务、全局项目登记、直达 HTTP 链接与失效检查',
    actions: [
      action('serve', '启动仅监听 127.0.0.1 的只读详情服务；端口优先级 --port → PTASK_PORT → 已持久化的全局配置 port → 41739；实际监听端口写回全局配置 port，首选端口被占用/不可用时自动改用下一个可用端口（更新持久化记录）', 'detail serve [--port N]', ['port'], 'ptask detail serve'),
      action('status', '检查本机详情服务状态、端口与代码指纹（端口取持久化记录；codeStale 表示服务是旧代码进程）', 'detail status [--port N] [--json]', ['port'], 'ptask detail status --json'),
      action('projects', '查看本机全局登记（别名 list）', 'detail projects', [], 'ptask detail projects'),
      action('check', '检查已登记项目的根目录和任务库路径是否仍然有效', 'detail check', [], 'ptask detail check --json'),
      action('remove', '移除本机索引中的一个项目登记；不删除任务数据和本地标识', 'detail remove <项目标识>', [], ''),
      action('link', '确保当前代码的只读服务在持久化端口可用（旧代码服务自动重启；端口被占用/不可用时回退到可用端口并更新持久化记录），输出最终 HTTP 详情链接', 'detail link <任务编号> [--markdown] [--web] [--port N] [--root DIR]', ['markdown', 'web', 'port'], 'ptask detail link T-0007 --markdown'),
    ],
  },
  {
    name: 'timeline',
    summary: '时间轴：全部变更流水',
    actions: [
      { name: '(default)', summary: '按时间倒序列出变更；holder_fix 等管理类事件默认隐藏', usage: 'timeline [--scope project|tag|task] [--type task|dependency|org|context|resource|precondition|cause|admin] [--all] [--task id] [--q 关键词] [--limit N]', flags: [{ name: '--scope', desc: '范围：project|tag|task' }, { name: '--type', desc: '只看某一类事件；admin 只看管理类' }, { name: '--all', desc: '包含管理类事件' }, { name: '--task', desc: '只看某条任务' }, { name: '--q', desc: '关键词过滤' }, { name: '--limit', desc: '最多返回条数' }], example: 'ptask timeline --task T-0075 --all' },
    ],
  },
  {
    name: 'schema',
    summary: '输出命令与参数结构（Agent 自发现用）',
    actions: [
      { name: '(default)', summary: '打印全部命令的机器可读结构', usage: 'schema [command] [--json]', flags: [{ name: '--json', desc: 'JSON（默认就是 JSON）' }], example: 'ptask schema --json' },
    ],
  },
  {
    name: 'migrate',
    summary: '数据格式迁移',
    actions: [
      { name: '(default)', summary: '把旧版本数据升级到当前 schema', usage: 'migrate [--dry-run]', flags: [{ name: '--dry-run', desc: '' }], example: '' },
      {
        name: 'org-v2',
        summary: '一次性 org v2 迁移：阶段层整体丢弃、既有里程碑归入 v0.1.0 基线、tasks.stage_code→milestone_code（执行前全量备份；幂等）',
        usage: 'migrate org-v2 [--dry-run]',
        flags: [{ name: '--dry-run', desc: '只输出迁移预览，不写盘' }],
        example: '',
      },
      {
        name: 'version-v0.1.0',
        summary: '一次性版本号规范化迁移：旧基线版本与旧两段版本（如 v4.10）并入 v0.1.0 基线并重排里程碑序号（执行前全量备份；幂等）',
        usage: 'migrate version-v0.1.0 [--dry-run]',
        flags: [{ name: '--dry-run', desc: '只输出迁移预览，不写盘' }],
        example: 'ptask migrate version-v0.1.0 --dry-run',
      },
      {
        name: 'default-done',
        summary: '项目级需求池清理：把 default 需求池中的已完成任务（含已归档）迁入指定版本里程碑，默认选 V0.1.0 的历史已完成需求归档/默认里程碑；先全量备份，幂等',
        usage: 'migrate default-done [--milestone M-xxxx] [--dry-run]',
        flags: [
          { name: '--milestone', desc: '迁移目标里程碑编码（必须归属版本且不能是 default；缺省选 V0.1.0 下的历史已完成需求归档或默认里程碑）' },
          { name: '--dry-run', desc: '只输出迁移预览，不写盘' },
        ],
        example: 'ptask migrate default-done --milestone M-0037 --dry-run',
      },
      {
        name: 'files',
        summary: '一次性迁移：把旧 SQLite 台账（版本/里程碑/任务，活跃+归档）导出为 docs/ptask 下的 Markdown（唯一事实源）并逐实体往返对账，成功后冷启动新索引；不改旧库、不导出历史流水',
        usage: 'migrate files [--dry-run] [--force] [--json]',
        flags: [
          { name: '--dry-run', desc: '只输出计划与往返对账结果，不写文件、不备份、不建索引' },
          { name: '--force', desc: '目标已有内容不同的同名文档时允许覆盖（默认 CONFLICT 拒绝）' },
        ],
        example: 'ptask migrate files --dry-run',
      },
    ],
  },
  {
    name: 'doctor',
    summary: '环境自检：仓库、git 身份、数据完整性',
    actions: [{ name: '(default)', summary: '体检并给出修复建议', usage: 'doctor', flags: [], example: 'ptask doctor' }],
  },
  {
    name: 'skill',
    summary: '把多技能清单分别安装到 agent 技能目录',
    actions: [
      {
        name: 'install',
        summary: '为每个目标入口分别软链选定技能；逐个技能报告 linked/conflict/failed',
        usage: 'skill install [--targets all|project,agents,dsh,zcode,workbuddy,claude,codex,trae] [--skills all|project-task-board,boss-communication] [--force]',
        flags: [
          { name: '--targets', value: 'LIST', desc: '目标入口，逗号分隔；默认所有入口（all）' },
          { name: '--skills', value: 'LIST', desc: '技能名，逗号分隔；默认两个技能都安装；--skill 为同义别名' },
          { name: '--force', boolean: true, desc: '仅覆盖不是本插件所管内容的同名陌生目标' },
          { name: '--home', value: 'DIR', desc: '用户主目录（默认当前用户；隔离测试可指定）' },
        ],
        example: 'ptask skill install --targets all --skills project-task-board,boss-communication',
      },
      {
        name: 'status',
        summary: '逐入口列出每个技能的来源和 linked/copy/drift/foreign/missing 状态',
        usage: 'skill status [--targets LIST] [--skills LIST]',
        flags: [
          { name: '--targets', value: 'LIST', desc: '目标入口，逗号分隔；默认所有入口（all）' },
          { name: '--skills', value: 'LIST', desc: '要检查的技能，逗号分隔；默认全部' },
          { name: '--home', value: 'DIR', desc: '用户主目录（默认当前用户）' },
        ],
        example: 'ptask skill status --targets all',
      },
      {
        name: 'remove',
        summary: '只移除指向本插件对应技能源目录的软链接，不删除副本、陌生目录或其他技能',
        usage: 'skill remove [--targets LIST] [--skills LIST]',
        flags: [
          { name: '--targets', value: 'LIST', desc: '目标入口，逗号分隔；默认所有入口（all）' },
          { name: '--skills', value: 'LIST', desc: '只移除指定技能，逗号分隔；默认全部技能' },
          { name: '--home', value: 'DIR', desc: '用户主目录（默认当前用户）' },
        ],
        example: 'ptask skill remove --targets all --skills boss-communication',
      },
    ],
  },
  {
    name: 'init',
    summary: '初始化任务库',
    actions: [{ name: '(default)', summary: '创建 docs/ptask 与需求池（default 里程碑）', usage: 'init [--template simple|standard]', flags: [{ name: '--template', desc: 'simple|standard' }], example: 'ptask init --template standard' }],
  },
  {
    name: 'whoami',
    summary: '查看当前解析出的 actor / person',
    actions: [{ name: '(default)', summary: '显示身份来源', usage: 'whoami', flags: [], example: 'ptask whoami --json' }],
  },
  {
    name: 'daemon',
    summary: '本机常驻守护进程：自动启动、复用同一 PID、状态/启停与常驻批量会话（由轻量 launcher 直接处理）',
    actions: [
      { name: 'status', summary: '查看常驻进程 PID、端口、版本、请求数、队列与耗时', usage: 'daemon status [--json]', flags: [], example: 'ptask daemon status --json' },
      { name: 'start', summary: '确保兼容的常驻进程在运行；已有则复用', usage: 'daemon start [--json]', flags: [], example: 'ptask daemon start --json' },
      { name: 'restart', summary: '优雅停止当前常驻进程并启动新的', usage: 'daemon restart [--json]', flags: [], example: 'ptask daemon restart --json' },
      { name: 'stop', summary: '优雅停止常驻进程并清理运行状态', usage: 'daemon stop [--json]', flags: [], example: 'ptask daemon stop --json' },
      { name: 'run', summary: '一条常驻连接从 stdin 读 JSONL、逐条执行并输出 NDJSON（每行一个命令）', usage: 'daemon run', flags: [], example: 'ptask daemon run < commands.jsonl' },
    ],
  },
  {
    name: 'worktree',
    summary: '[可选 DSH 任务模式] 任务分支/工作树登记：登记 Agent 已用 git 完成的分支、工作树、合并与清理事实（不直接操作 git）',
    notes: 'record 校验检出目录已存在（只登记事实，不代建）；done 对已登记未合并分支要求 mark-merged 或显式 --awaiting-merge-owner+--merge-due 登记等待。',
    actions: [
      { name: 'status', summary: '只读查看已登记的任务分支/工作树/合并状态（含 awaiting-merge 与分支审计缓存提示）', usage: 'worktree status', flags: [], example: 'ptask worktree status' },
      { name: 'audit', summary: '只读分支逾期审计：分类已合并/补丁等价/未合并，按落后+年龄分级红/橙/黄并写缓存（status/closeout 读缓存，doctor 刷新）', usage: 'worktree audit [--no-cache] [--json]', flags: [{ name: '--no-cache', desc: '忽略缓存强制重新扫描' }], example: 'ptask worktree audit' },
      { name: 'record', summary: '登记 Agent 已用 git worktree add 创建的工作树', usage: 'worktree record <任务> --branch <任务分支> --path <已创建目录> --base <集成分支>', flags: [{ name: '--branch', desc: '任务分支' }, { name: '--path', desc: '已创建的 worktree 目录' }, { name: '--base', desc: '集成分支（--from 同义）' }], example: 'ptask worktree record T-0007 --branch ptask/t-0007-x --path ../wt/t-0007 --base main' },
      { name: 'mark-merged', summary: '登记 Agent 已完成的真实合并（可含清理事实）', usage: 'worktree mark-merged <任务> --into <集成分支> --commit <合并提交> [--worktree-removed] [--branch-deleted] [--cleaned]', flags: [{ name: '--into', desc: '合入的集成分支（缺省用登记的基线）' }, { name: '--commit', desc: '合并提交哈希' }, { name: '--worktree-removed', desc: '工作树已清理' }, { name: '--branch-deleted', desc: '分支已删除' }, { name: '--cleaned', desc: '两项清理均为真' }], example: 'ptask worktree mark-merged T-0007 --into main --commit abc1234 --cleaned' },
      { name: 'cleanup-record', summary: '登记后续清理实际结果（git 操作由 Agent 执行）', usage: 'worktree cleanup-record <任务> [--worktree-kept] [--branch-kept]', flags: [{ name: '--worktree-kept', desc: '工作树保留未删' }, { name: '--branch-kept', desc: '分支保留未删' }], example: '' },
    ],
  },
  {
    name: 'policy',
    summary: '[可选 DSH 任务模式] 项目负责人授权档位与自主运行限制',
    notes: '保存项目默认档位不等于自动开工；档位不替代 DSH 权限审批。只有用户能升级或改默认档位。',
    actions: [
      { name: 'show', summary: '查看本项目默认档位与有效权限；--brief 只输出启动所需的关键字段', usage: 'policy show [--json] [--brief]', flags: [{ name: '--brief', desc: '轻量输出：仅 ok/configured/defaultProfile/profile{id,name}/permissions/limits/superAgent/fixedBoundaries' }], example: 'ptask policy show --json --brief' },
      { name: 'profiles', summary: '列出内置档位、权限项与限制项', usage: 'policy profiles [--json]', flags: [], example: 'ptask policy profiles' },
      { name: 'set', summary: '设置项目默认档位与自主运行限制', usage: 'policy set <档位标识> [--stop-after task|milestone|goal] [--auto-continue true|false] [--max-parallel 1-8] [--max-attempts 1-20]', flags: [{ name: '--stop-after', desc: '一次自主推进到哪里停：task|milestone|goal' }, { name: '--auto-continue', desc: '到任务/里程碑边界后是否自动续跑' }, { name: '--max-parallel', desc: '并行上限（1-8）' }, { name: '--max-attempts', desc: '同一问题最多尝试次数（1-20）' }], example: 'ptask policy set milestone-chooser' },
      { name: 'define', summary: '从模板创建或补充自定义档位', usage: 'policy define <自定义标识> --name "..." [--from <内置标识>] [--permissions JSON] [--limits JSON]', flags: [{ name: '--id', desc: '自定义标识（也可用位置参数）' }, { name: '--from', desc: '复制模板的内置档位标识' }, { name: '--name', desc: '档位名称' }, { name: '--description', desc: '档位说明' }, { name: '--permissions', desc: '权限 JSON 对象' }, { name: '--limits', desc: '限制 JSON 对象' }], example: 'ptask policy define fast-prototype --name "快速原型" --from plan-follower' },
      { name: 'remove', summary: '删除未被项目使用的自定义档位', usage: 'policy remove <自定义标识>', flags: [{ name: '--id', desc: '自定义标识（也可用位置参数）' }], example: '' },
    ],
  },
  {
    name: 'index',
    summary: '热库索引：以 docs/ptask 的 Markdown 为唯一事实源，只维护一个可删除重建的 SQLite 热库（只收录当前激活版本 + N 个最近活跃版本 + 需求池，即 1+N+1）',
    notes: '唯一热库位于 docs/ptask/_index/hot.sqlite（不入 git，可随时删除重建）；N 默认 3、范围 0–20，可在插件设置“活跃索引版本数”或环境变量 PTASK_HOT_VERSIONS 调整。表只做路径映射与进度摘要：files/versions/milestones/tasks/meta/dirty_paths/sync_errors，不存 JSON、正文/说明/证据、标签/依赖、FTS 或统计表；详情按 files.path 直接读 Markdown。冷版本不建库、没有任何行，仍直接读文件；新写入活动或成为 active 的版本在下次同步/对账时晋升并整版本冷建，跌出范围的版本被淘汰。增量同步信号：文件事件（index watch）、git 树差异（index sync --git / git pull 后）与启动/异常后的 stat 对账（index reconcile）；热集合/N/active 变化时自动从 Markdown 冷重建热库。解析失败、重复 ID 等写入 files.invalid 与 sync_errors；所有修复只改索引、不改源文件。',
    actions: [
      action('status', '查看热库状态：路径、已初始化、热库范围（active/N/收录版本）、各表计数、git 记录树与当前树、待处理脏路径、解析/冲突错误', 'index status [--json]', [], 'ptask index status'),
      action('init', '显式初始化热库（已初始化则按当前 N 校验热集合，必要时重建；--force 强制冷重建）。只解析热范围内的 Markdown', 'index init [--force] [--json]', [{ name: '--force', boolean: true, desc: '强制冷启动重建' }], 'ptask index init'),
      action('sync', '增量同步：带路径只处理热范围内的这些路径；--git 比较记录的 HEAD 树与当前 HEAD 树只处理 diff 中的热路径；不带参数排空待处理脏队列（未初始化时冷启动热库）', 'index sync [--git] [--path <仓库相对路径>]... [--json]', [{ name: '--git', boolean: true, desc: '用 git 树差异同步（git pull/checkout/merge/rebase 后）' }, { name: '--path', desc: '只同步指定路径（可重复；仓库相对、docs 相对或绝对路径）' }], 'ptask index sync --git'),
      action('reconcile', 'stat 对账：O(N) 次 stat 对比热范围内的 files 表，只解析 stat 变化/racy/冲突文件，删除失效行；先按当前 active/N 重算热集合（晋升/淘汰）再对账', 'index reconcile [--json]', [], 'ptask index reconcile'),
      action('verify', '深度校验：全量读取并哈希热范围内的 Markdown，重新解析并与 files 指纹及任务标题等摘要行比对，不一致则从 Markdown 重建热库；可发现保留 mtime 的离线篡改与手改摘要行', 'index verify [--deep] [--json]', [{ name: '--deep', boolean: true, desc: '启用深度校验（当前为默认行为）' }], 'ptask index verify'),
      action('rebuild', '丢弃热库并从 Markdown 冷启动重建（只解析当前热范围内的文档，单事务；任何索引异常都可安全执行）', 'index rebuild [--json]', [], 'ptask index rebuild'),
      action('watch', '前台启动同步监听：递归监听 docs/ptask（防抖排空脏队列）+ 轮询 git HEAD 树变化；Ctrl+C 退出', 'index watch [--debounce ms] [--git-poll ms] [--json]', [{ name: '--debounce', desc: '文件事件防抖毫秒数（默认 250）' }, { name: '--git-poll', desc: 'git HEAD 树轮询间隔毫秒（默认 3000；0 关闭）' }], 'ptask index watch'),
    ],
  },
  {
    name: 'progress',
    summary: '项目进度只读网页的本机链接（任意浏览器；DSH 中可在右侧打开并携带当前会话）',
    notes: '页面可见时每 3 秒、后台每 10 秒同步已提交的 ptask 状态，不提供任何写入操作；DSH 会话中默认附带 DSH_SESSION_ID 作为 session 参数（--session "" 关闭），页面右上角可按当前会话/执行人筛选。',
    actions: [
      { name: 'link', summary: '确保本机 ptask 只读服务可用并输出当前项目进度的最终 HTTP 链接', usage: 'progress link [--markdown] [--port N] [--session <会话id|短码>] [--json]', flags: [{ name: '--markdown', desc: doc('markdown') }, { name: '--port', desc: '详情服务端口' }, { name: '--session', desc: '链接携带的会话 id 或短码（--session "" 关闭）' }], example: 'ptask progress link --markdown' },
    ],
  },
  {
    name: 'superagent',
    summary: '[可选 DSH 任务模式] SuperAgent 多主会话派工、报告、合并登记与回退',
    actions: [
      { name: 'status', summary: '查看派工与结果', usage: 'superagent status [--json]', flags: [], example: 'ptask superagent status' },
      { name: 'dispatch', summary: '为任务记录派工计划并返回交付契约（git worktree add 由 Agent 自己执行后 worktree record 登记）', usage: 'superagent dispatch <任务> [--base <集成分支>] [--dir <工作树根>]', flags: [{ name: '--base', desc: '集成分支' }, { name: '--dir', desc: '工作树根目录' }], example: 'ptask superagent dispatch T-0007 --base main' },
      { name: 'start', summary: '主会话接手派工（queued→running）', usage: 'superagent start <SA编号> [--session <会话id>]', flags: [{ name: '--session', desc: '当前会话 id（缺省用 DSH_SESSION_ID）' }], example: '' },
      { name: 'report', summary: '报告派工结果（ready|blocked|failed）', usage: 'superagent report <SA编号> --status ready|blocked|failed --summary "..."', flags: [{ name: '--status', desc: '结果状态：ready|blocked|failed' }, { name: '--summary', desc: '交付摘要' }], example: '' },
      { name: 'collect', summary: '任务 done 且 ready 后返回 Agent 应执行的 git 合并/清理指引；拿到真实提交后用 --commit 登记 merged', usage: 'superagent collect <SA编号> [--commit <合并提交>] [--into <集成分支>] [--merge]', flags: [{ name: '--commit', desc: 'Agent 执行合并后得到的提交哈希' }, { name: '--into', desc: '集成分支' }, { name: '--merge', desc: '显式请求合并方案' }], example: '' },
      { name: 'fallback', summary: '仅 onFailure=fallback-current 时把创建失败的派工交回当前协调会话', usage: 'superagent fallback <SA编号> --reason "..."', flags: [{ name: '--reason', desc: '具体失败原因' }], example: '' },
      { name: 'conflict', summary: '记录已中止的 git 合并冲突（保留工作树、暂停自动合并）', usage: 'superagent conflict <SA编号> --reason "..."', flags: [{ name: '--reason', desc: '冲突路径或原因' }], example: '' },
    ],
  },
]

/** Compatibility aliases kept for old scripts; intentionally hidden from help. */
export const ALIASES = ['status', 'list', 'get', 'next', 'continue', 'create', 'claim', 'unclaim', 'release', 'block', 'done', 'update']

export function findCommand(name) {
  return COMMANDS.find((command) => command.name === name) || null
}

export function findAction(commandName, actionName) {
  const command = findCommand(commandName)
  if (!command) return null
  return command.actions.find((entry) => entry.name === actionName) || null
}

/** Machine-readable structure for `ptask schema --json`. */
export function schemaJson(version) {
  return {
    ok: true,
    action: 'schema',
    tool: 'ptask',
    version: version || null,
    globalFlags: GLOBAL_FLAGS,
    topLevelTaskVerbs: [...TASK_SHORT.keys()],
    commands: COMMANDS.map((command) => ({
      name: command.name,
      summary: command.summary,
      actions: command.actions.map((entry) => ({
        name: entry.name,
        summary: entry.summary,
        usage: entry.usage,
        flags: entry.flags,
        example: entry.example || undefined,
      })),
    })),
    aliases: ALIASES,
  }
}
