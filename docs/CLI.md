# ptask CLI 参考

> 面向 Agent 与高级用户的完整命令参考。日常使用由 Agent 通过 `ptask-workflow` 技能调用，用户不需要背命令。
> 权威入口：`ptask --help`（命令与入口）、`ptask --help --all`（全部 10 命令 / 38 动作）、`ptask <命令> --help`（参数表）。本页是速查摘要，行为以 `--help` 与 [设计规格](../SPEC.md) 为准。

## 全局用法

```bash
ptask <命令> [动作] [参数] [--project DIR] [--actor NAME] [--json]
```

- `--project DIR`：指定项目根（默认从当前目录向上解析已登记项目）。
- `--actor NAME`：操作者身份（默认取配置用户名 / git 身份）。
- `--json`：输出结构化 JSON；错误 JSON 走 stderr。
- **版本号必须由用户确认**：先 `ptask version suggest` 给候选，用户选定后才 `version create`。
- 任务操作默认绑定当前会话（`PTASK_SESSION` / `DSH_SESSION_ID`）；跨会话占用用 `status --sessions` 核实后 `task start <id> --takeover`。

## 命令总览（10 命令 / 38 动作）

| 命令 | 用途 |
|---|---|
| `status` | 只读项目总览：身份、当前版本、就绪任务、收口、未读指令 |
| `task` | 任务生命周期、写回与依赖 |
| `version` | 版本管理：候选、创建、更新、版本文档与发版 |
| `milestone` | 里程碑创建、查询、验收更新与详情链接 |
| `inbox` | 老板指令读取与回执 |
| `init` | 初始化项目任务库 |
| `doctor` | 检查项目、索引与配置 |
| `migrate` | 自动识别并迁移到当前文件账本 |
| `backup` | 整项目备份导出/导入与任务清单导入 |
| `skills` | 一键安装内置 skills |

## status

`ptask status` — 身份、当前版本、就绪任务、收口与未读指令。

| 参数 | 说明 |
|---|---|
| `--closeout` | 输出收口门禁结果（open/doing/blocked） |
| `--sessions` | 输出任务会话占用摘要 |
| `--links` | 生成进度/详情链接 |
| `--markdown` | 与 `--links` 配合输出 Markdown 链接 |

## task

### task list

| 参数 | 说明 |
|---|---|
| `--ready` | 只看就绪任务 |
| `--milestone <编码>` | 按里程碑过滤 |
| `--status <状态>` | `open/doing/blocked/done/cancelled/all` |
| `--query <文本>` | 按任务 ID 与标题模糊匹配（找任务首选） |
| `--limit <N>` | 最多显示条数（默认 20） |
| `--all` | 显示全部条目 |
| `--blocked` | 只看阻塞任务 |
| `--archived` | 查看归档任务 |
| `--full` | JSON 输出完整字段 |

### task show <id>

| 参数 | 说明 |
|---|---|
| `--full` | 全字段 + 历史 + 提交 |
| `--context` | 关联视图：父/子/依赖/前置/资源 |
| `--link` | 本机详情页直达链接 |

### task create

| 参数 | 说明 |
|---|---|
| `--title <标题>` | 必填（也可作第一个位置参数） |
| `--notes <文本>` | 备注：范围/验收/背景 |
| `--goal <文本>` | 目标（简报「下一步」的优先来源） |
| `--priority <P0-P3>` | 优先级（默认 P2） |
| `--parent <id>` | 父任务（容器任务） |
| `--milestone <编码>` | 归属里程碑（不填进需求池，完成前需认领） |
| `--blocked-by <id,...>` | 依赖（逗号分隔；多 ID 含空格请整体引号；默认 hard） |
| `--dep-type <hard|soft>` | 依赖类型（默认 hard；soft=契约先行，不阻塞开工） |
| `--holder <人员>` | 指定持有者（默认当前操作者） |
| `--container` | 建为容器任务 |

### task update <id>

| 参数 | 说明 |
|---|---|
| `--milestone <编码>` | 认领/调整里程碑归属 |
| `--parent <id>` | 调整父任务 |
| `--archived` | 归档/取消归档 |
| `--version <标签>` | 维护完成版本标签 |
| `--evidence <文本>` | 维护完成证据 |
| `--force` | 跳过持有/门禁守卫 |

### task start <id>

| 参数 | 说明 |
|---|---|
| `--takeover` | 接管同一人的其他会话占用的任务（先 `status --sessions` 核实对方已结束） |
| `--full` | 详细开工简报 |

### task complete <id>

| 参数 | 说明 |
|---|---|
| `--evidence <文本>` | 必填：摘要 + 验证/文件/命令/提交 |
| `--version <标签>` | 真实发布标签或提交哈希 |
| `--force` | 强制完成（跳过守卫） |
| `--allow-empty-evidence` | 允许空证据（慎用，审计可见） |
| `--backfill` | 补记完成（跳过 doing 认领校验） |

### task block <id>

| 参数 | 说明 |
|---|---|
| `--reason <文本>` | 必填：阻塞原因（自由文本权威） |
| `--waiting-on <类别>` | 等待对象：`boss`=用户拍板，`client`=外部客户，`tech`=技术/依赖，`other`=其他 |
| `--owner <人员>` | 催办对象（谁该被请示） |
| `--review-on <YYYY-MM-DD>` | 复核日期（过期在 closeout 标记） |
| `--scheduled-for <YYYY-MM-DD>` | 定时等待：到期开工，不属待拍板项 |
| `--decision <JSON>` | 结构化决策卡：question + options 数组 |

### 其他 task 动作

- `task unblock <id>` — 解除阻塞。
- `task release <id>` — 释放任务占用（`--note`、`--force`）。
- `task handoff <id>` — 交接并释放（`--note`、`--next`、`--waiting-on`、`--force`）。
- `task reopen <id>` — 重新打开已完成/取消任务。
- `task note <id> --kind goal|decision|progress|loop [文本]` — 写回（默认 progress）。
- `task heartbeat` — 续租当前会话心跳（仅 CLI）。
- `task dependency list <id>`；`add <id> --blocked-by <id[,id...]> [--dep-type hard|soft] [--note 文本]`；`remove <id> --blocked-by <id[,id...]>`；`update <id> --blocked-by <dep> [--dep-type hard|soft] [--note 文本]`。

## version

- `version suggest` — 只读候选版本号。
- `version create <编码> --name <名称> --description <目标/范围/验收口径> [--activate]` — 创建版本（编码必须由用户确认）。
- `version list` / `version notes <版本>` — 版本列表；查看版本说明与里程碑文档。
- `version update <版本> ...` — 更新字段/状态（归档用 `--status archived`）。
- `version note <版本> --milestone <M-xxxx> --title <标题> --file <草稿>` — 写里程碑级版本文档（整篇覆盖）。
- `version compile <版本> [--notes-file <定稿>]` — 汇总编译版本说明（无 `--notes-file` 为草稿）。
- `version lint <版本>` — 只读校验版本文档（篇幅/固定标题/过程词）。
- `version release <版本>` — 发布版本并归档里程碑文档。

## milestone

- `milestone create --name <名称> --description <目标> --deliverable <交付物> [--criteria <标准>] [--version <版本>] [--accept-mode self|user|customer]`
- `milestone list` — 查看里程碑。
- `milestone update <M-xxxx>` — 更新目标/验收（`--status done --evidence ...`；用户验收另需 `--sign-off`）。
- `milestone link <M-xxxx>` — 生成里程碑详情页直达链接。

## inbox

- `inbox list` — 查看指令（读 `BOSS-INBOX.md`）。
- `inbox ack <编号|--all>` — 标记已读。
- `inbox done <编号> --task <T-xxxx>` — 标记完成并关联任务。

## init / doctor / migrate / backup / skills

- `init` — 初始化项目任务库。
- `doctor [--repair]` — 检查项目、索引与配置；`--repair` 执行安全修复。
- `migrate [--dry-run] [--force]` — 自动识别并迁移到当前文件账本。
- `backup export [--out <file>]` — 导出整项目备份到 stdout/文件。
- `backup import <file>` — 从备份文件导入（事务性整项目替换，先导出备份）。
- `backup import-file <file>` — 从 md/xlsx/json 任务清单导入任务。
- `skills install [--project DIR]` — 软链接安装 `ptask-workflow` 到项目 `.agents/skills`。

## 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 一般错误 |
| 2 | 用法错误 |
| 3 | NOT_FOUND |
| 4 | CONFLICT |
| 5 | INVALID |
| 6 | 解析/IO 错误 |
| 7 | 未找到项目 |
| 8 | 依赖成环 |
| 9 | 标签不存在 |
| 10 | NOT_READY（依赖/前置未满足） |
| 11 | SESSION_HELD（跨会话占用，需核实后 takeover） |
