import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

test('task mode is contributed by the current plugin with concrete gear names and no workflow tool', () => {
  assert.match(patch, /- id: dsh-project-task\b/)
  assert.match(patch, /- id: preset-task-mode\b/)
  assert.match(patch, /id: task-mode\b/)
  assert.match(patch, /name: 任务模式\r?\n/)
  assert.match(patch, /- id: preset-task-mode\r?\n\s+name: 'dsh-project-task\/presets\/task-mode'/, 'preset must use own subpath module so Plugin Manager shows its localized title')
  assert.doesNotMatch(patch, /projects\/project-leader-mode|preset-project-leader/)
  for (const name of ['照计划执行', '自选里程碑推进', '自主规划里程碑', '按结果自主推进']) assert.ok(patch.includes(name), name)
  assert.doesNotMatch(patch, /\bL[1-4]\b/)
  assert.doesNotMatch(patch, /name: '@deepseek-ai\/dsh-tool-workflow'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-subagent'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-goal'/)
  assert.match(patch, /id: tool-fs-search[\s\S]*?sampleOverCapGlobResults: false/, 'required fs-search config must be present')
  const zh = JSON.parse(readFileSync(new URL('../presets/task-mode/locale/zh.json', import.meta.url), 'utf8'))
  assert.equal(zh.meta.title, '任务模式')
  assert.match(readFileSync(new URL('../presets/task-mode/index.js', import.meta.url), 'utf8'), /agentPresets\.register/)
})

test('prompt carries user-selected authority, limits, delivery delegation and UI-only messaging', () => {
  for (const phrase of [
    'ptask policy show --json --brief', 'configured=false', '先请示', '一次批准不升级档位',
    'stopAfter', 'autoContinue', 'maxParallel', 'maxAttempts',
    '可用模型与用户的子代理配置', '交付契约', '主代理并行处理独立工作、核验子代理证据',
    '慎重使用工作流', '不后台发送通知', '与用户的交流只能是在当前 DSH 会话正常显示的消息',
    'git 分支', '普通任务不强制绑定分支', '不继承、不预绑定当前分支', '错分支写入拒绝与相关警示已移除',
    '`--branch` 只是可选参考元数据', '仅真实登记的隔离 worktree 保留分支簿记', '`doneBranch` 只记录完成时真实检出的分支作为历史事实',
    '不把任务记录的分支当写入门禁', '工作树分支只作真实检出的簿记与进度呈现，不是写入保护',
    'ptask progress link --markdown',
    'SuperAgent', '多个独立主会话',
    '完成必须同时包含实际交付已验证和 ptask 状态已写回', '收口的判据是台账清零，不是完成一份固定清单',
    '`ptask closeout --json` 对账（同时核对 open 与 doing，不要只查 doing）',
    '运行期间新产生的 open 任务', '绝不默认划出目标范围后停手',
    'doing 卫生细则见 skill project-task-board',
    '结束一轮前用 `ptask closeout` 同时核对 open 与 doing',
    '每次委派都对应一个台账任务', '收口对账（ptask closeout）不会把子代理工作排除在停止条件之外',
    'subagent 子会话是 DSH 原生的首选', 'DSH 没有面向 agent 的「新建独立主会话」工具',
    'cua 模拟鼠标点击 GUI「新建会话」为兜底', 'ptask 只是任务台账工具',
    '把耗时操作挂后台时定期取回输出', '正在等待 X、已 N 分钟、预计还需 M 分钟',
    '持续运行直到任务台账清零——不再存在 open/doing 状态的任务', '或所有需要老板拍板的事项都已列明并交老板确认',
    '绝不绑定在固定的任务清单或任务数量上', '核心不替你核对台账（没有独立评估器',
    'create_goal 之后只要 agent 空闲且目标仍 active 就自动续轮', 'autoContinue 恒为 false 属正常', '别把它误读为可以提前收口',
    // T-0323 去重：逐条核对/doing 卫生/待确认收口细则移入 skill（在下方 skill 测试中钉住）；
    // 提示词保留义务本身并指向 skill。
    '进度写清状态、结果、下一步或卡点', '不要只写“已完成”之类空话',
    '完成证据先写人话摘要', '可复核的命令、测试矩阵、文件清单、提交哈希等技术明细放后面作验收记录',
    '不要把 HEAD、工作区、未提交、未知等低信息占位当版本号',
    '任务进入进行中后右侧实时项目进度页会自动展开并置前', '页面自行定时刷新',
    '普通进展/完成写回不会关闭重开或抢焦点', '用户手动收起/关闭保持到下一次新任务开始',
    // 守护进程复用细则在 skill cli.md（下方钉住）；提示词只留 N+1 义务。
    '批量/循环不要逐条起 ptask 进程（N+1）', '优先单次聚合查询',
    '`ptask daemon run` 一条常驻连接', '`PTASK_DAEMON=0` 可直跑回退', '详见 skill cli.md 与 docs/DAEMON.md',
    '完成后有阻塞，必须主动请示', '包括既有遗留、他人的或看似与本轮无关的',
    // T-0323 去重：四类阻塞的推荐分类细则在 skill §3（下方钉住）；提示词保留请示义务。
    '不得只汇报完成、静默略过或称“与本次无关”', '主动向用户逐条展示阻塞项',
    '给出可执行的推荐推进方案及理由', '询问用户希望如何推进',
    '实际调用提问工具（如 ask_user_question）', '推荐项放首位并用中文标明“推荐”',
    '每个选项用白话写清会发生什么、代价或适用条件',
    '推荐分类细则见 skill project-task-board', '用户选择或输入后，先复述确认并把决定写回台账再行动',
    '跳过、空白、未答复、超时或取消都不是批准', '不自动解除阻塞、不把推荐当已授权', '没有阻塞时才按正常结果汇报即可',
  ]) assert.ok(patch.includes(phrase), `missing key rule: ${phrase}`)
  for (const obsolete of [
    'waitAtCheckpoint', 'maxParallelTasks', 'maxRounds', 'maxParallelMainSessions',
    '每个新任务自动记录创建时的 git 分支', '错分支写入会被 ptask 拒绝', '不要绕过', '永不绕过错分支保护', '项目进度页会自动打开并在写回后定时刷新',
  ]) assert.equal(patch.includes(obsolete), false, `obsolete conflicting key must not remain: ${obsolete}`)
})

test('lazy references retain the detailed versioning, SuperAgent, git, delegation and decision-card rules moved out of the prompt', () => {
  const ref = (name) => readFileSync(new URL(`../skill/project-task-board/references/${name}`, import.meta.url), 'utf8')

  const versioning = ref('versioning.md')
  for (const phrase of [
    '版本文档按里程碑编写', 'ptask version note', '--milestone', '只对照预期目标写实际结果',
    '不重新定义目标', '模式 A', '模式 B', 'ptask version release', 'manifest.json',
    'npm publish', 'done --version', 'docHint', 'coverage', '缺文档只提示不拦截',
  ]) assert.ok(versioning.includes(phrase), `versioning reference missing: ${phrase}`)

  const superagent = ref('superagent.md')
  for (const phrase of [
    '多个独立主会话', 'ptask superagent dispatch', 'git worktree add', 'ptask worktree record',
    'git merge --no-ff', 'git merge --abort', 'ptask superagent conflict', 'git worktree remove',
    'fallback-current', '回退到当前会话继续', 'ptask superagent fallback', 'autoMerge', 'onFailure',
    'cleanupWorktrees', 'maxParallel', 'acceptance.task=ask',
    '自动打开独立主会话以 cua 模拟鼠标点击 GUI「新建会话」为兜底',
  ]) assert.ok(superagent.includes(phrase), `superagent reference missing: ${phrase}`)

  const git = ref('branch-hygiene.md')
  for (const phrase of [
    '`--branch` 只是可选参考元数据', '仅真实登记的隔离 worktree 保留分支簿记', '`doneBranch` 只记录完成时真实检出的分支作为历史事实',
    'annotated tag', '不为里程碑打 git tag', 'release tag', 'ptask worktree mark-merged', 'awaiting-merge-owner', 'cleanup-record',
  ]) assert.ok(git.includes(phrase), `branch-hygiene reference missing: ${phrase}`)

  const blocking = ref('blocking.md')
  for (const phrase of [
    '--decision', 'sendText', '--waiting-on boss', '待老板拍板', 'ask_user_question',
    '跳过、空白、未答复、超时、取消都不是批准', '推荐项放首位',
  ]) assert.ok(blocking.includes(phrase), `blocking reference missing: ${phrase}`)

  const delegation = ref('delegation.md')
  for (const phrase of [
    'provider/model', '交付契约', '每次委派都对应一个台账任务', '不后台发送通知', 'cua', 'ptask 只是任务台账工具',
  ]) assert.ok(delegation.includes(phrase), `delegation reference missing: ${phrase}`)
})

test('project-task-board skill tells a finishing agent to ask about every remaining blocker with a recommended option and reason', () => {
  const skill = readFileSync(new URL('../skill/project-task-board/SKILL.md', import.meta.url), 'utf8')
  // 技能/插件版本统一为插件版本 0.1.0（原 4.x 技能内容版本号随版本规范统一收敛）。
  assert.match(skill, /^version: 0\.1\.0$/m)
  for (const phrase of [
    '完成或收尾时仍有 blocked，必须主动请示', '包括既有遗留与看似非本轮引入的阻塞',
    '不得只汇报完成或称“与本次无关”', '主动询问希望如何推进，并给出推荐方案及理由',
    '有提问工具就实际提问，推荐项放首位标“推荐”', '允许用户另选或自行输入',
    '授权/范围/口径/优先级取舍→先请用户拍板边界', '外部环境/依赖/权限暂缺→保留阻塞',
    '目标过大/信息不足→先拆小或补最小验证', '未获真实答复前不解除阻塞、不把推荐当批准',
    '答复后先记录决定再执行', '有提问工具却只发文字清单不等于已请示',
    // T-0323 从提示词移入 skill 的规则（提示词测试已放开对应钉）：
    '逐项核对自己本轮 start 过、实际做过或负责人为自己的任务',
    '绝不把已经做完的任务留在 doing', '待确认收口',
    '收口汇报把剩余项分类',
  ]) assert.ok(skill.includes(phrase), `skill missing blocker-ask rule: ${phrase}`)
  // cli.md 承接的写回/守护细则（提示词只留义务摘要）。
  const cliDoc = readFileSync(new URL('../skill/project-task-board/references/cli.md', import.meta.url), 'utf8')
  for (const phrase of [
    '写清状态、结果、下一步或卡点，不重复标题或空填「进行中」',
    '普通短命令默认自动把工作交给本机常驻 worker',
    '批量/循环不要 N+1',
  ]) assert.ok(cliDoc.includes(phrase), `cli.md missing operational rule: ${phrase}`)
  const leaderDoc = readFileSync(new URL('../docs/PROJECT-LEADER.md', import.meta.url), 'utf8')
  assert.ok(leaderDoc.includes('完成后有阻塞也必须主动请示并给推荐'))
  assert.ok(leaderDoc.includes('推荐项放首位、标「推荐」并说明理由'))
  assert.ok(leaderDoc.includes('未获真实答复前不解除阻塞、不把推荐当批准'))
})

test('skill pins the milestone creation gate and evidence-based acceptance discipline', () => {
  const skill = readFileSync(new URL('../skill/project-task-board/SKILL.md', import.meta.url), 'utf8')
  for (const phrase of [
    '里程碑是对外可验收的交付检查点',
    '少而稳定、跨任务长期存在',
    '新工作默认映射到既有里程碑',
    '不强制建组织',
    '建前必须能回答三问',
    '不为单个任务、单条反馈、单个会话或版本号新建里程碑',
    '不以「任务全部完成」替代里程碑验收',
    '不批量标记里程碑完成',
    '里程碑验收是事件不是计数',
    '待验收',
  ]) assert.ok(skill.includes(phrase), `skill missing milestone rule: ${phrase}`)
})
