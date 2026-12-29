/** Project task-management guides exposed by the MCP service. */
export const GUIDES = Object.freeze({
  usage: {
    title: 'ptask MCP 使用说明',
    text: [
      '# ptask MCP 使用说明',
      '',
      '你通过下面的业务工具管理项目任务、版本、里程碑和老板指令：',
      '- `status`：查看当前版本、就绪任务、阻塞与未读指令，决定下一步。',
      '- `task`：任务查询、创建、更新、开工、完成、阻塞/解除、释放、交接、重开、写回与依赖。',
      '- `version`：版本建议、创建、查询、更新、版本文档/说明与发版。',
      '- `milestone`：里程碑创建、查询、目标与验收更新。',
      '- `inbox`：读取并回执老板指令。',
      '- `guide`：读取使用说明；长规则按需读，不一次全部加载。',
      '',
      '约定：',
      '- 版本号必须由用户确认，先 `version suggest` 再询问用户，禁止自动编号。',
      '- 里程碑创建前先查重，`description` 与 `deliverable` 必填；验收只对照预期目标写实际结果。',
      '- 完成任务必须带真实证据；阻塞必须写清原因与等待对象；写回进度要写清状态、结果、下一步或卡点。',
      '- 任务上下文中的 `project`/`session`/`actor` 只用于定位与记录，是参考信息，不是严格流程约束或授权凭证。',
      '- 复杂需求先方案确认再开发；不编造证据或结果。',
    ].join('\n'),
  },
  versioning: {
    title: '版本与里程碑规则',
    text: [
      '# 版本与里程碑',
      '',
      '- 层级：版本 → 里程碑 → 任务；任务直接挂里程碑，需求池 `default` 不归属任何版本。',
      '- 版本状态：`planning → active → released → archived`，同一时刻仅一个 active；基线 `v0.1.0` 不可删除。',
      '- 新版本：`version suggest` 只读候选 → 用提问工具请用户选择 → `version create <已确认版本号> --name ... --description "目标/范围/验收口径"`。',
      '- 创建里程碑前先查现有里程碑，避免重复；`--description` 与 `--deliverable` 必填，`--criteria` 建议填写。',
      '- 里程碑验收用 `milestone update <M-xxxx> --status done --evidence "..."`；任务全完成不等于里程碑验收。',
      '- 版本文档按里程碑编写（`version note <版本> --milestone <M-xxxx>`），只对照创建时的预期目标写实际结果。',
      '- 发版（`version release`）定稿版本说明并归档里程碑文档；版本域动作不执行 npm publish。',
    ].join('\n'),
  },
  protocol: {
    title: '任务生命周期与写回',
    text: [
      '# 任务生命周期',
      '',
      '- 状态：`open → doing → done`；可 `blocked`、`released`、`reopened`。描述字段用 `task update`，状态变化走专用动作。',
      '- 开工 `task start <id>` 检查就绪并返回简报；被卡用 `task block --reason ...` 写清原因与等待对象。',
      '- 写回用 `task note <id> --kind progress|decision|goal|loop`：进度写清状态、结果、下一步或卡点。',
      '- 完成任务 `task complete <id> --evidence "..." --version ...`：证据必须真实、可复核；发布/部署任务需显式版本。',
      '- 无法继续时用 `task release` 或 `task handoff --note ... --next ...` 交接；收尾前检查 open/doing 与阻塞。',
      '- 依赖用 `task dependency`；只有叶子任务可加依赖，成环会被拒绝；归档的 done 任务仍可满足依赖。',
      '- 父子任务由子任务派生状态；父任务不能单独开始/完成。',
    ].join('\n'),
  },
  blocking: {
    title: '阻塞与交接',
    text: [
      '# 阻塞与交接',
      '',
      '- `task block <id> --reason "..."` 原因必填，可带 `waitingOn`、`owner`、`reviewOn` 方便分组与复核。',
      '- 解除阻塞用 `task unblock <id>`；切换/收工前把未完成原因写清楚，再 `task release`/`task handoff`。',
      '- 收尾时仍有 blocked 项（包括既有遗留）要如实汇报，不得只报完成或说与本次无关。',
    ].join('\n'),
  },
})

export const GUIDE_TOPICS = Object.keys(GUIDES)
export const GUIDE_PREFIX = 'ptask://guide/'

export function guideUri(topic) {
  return `${GUIDE_PREFIX}${topic}`
}

export function listGuideResources() {
  return GUIDE_TOPICS.map((topic) => ({
    uri: guideUri(topic),
    name: `guide/${topic}`,
    description: GUIDES[topic].title,
    mimeType: 'text/markdown',
  }))
}
