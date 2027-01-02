# ptask CLI 速查（入口与约定）

> 面向 Agent 与高级用户的入口速查。**分命令详细文档在技能内**：`skills/ptask-workflow/references/commands/`（从 `references/commands/README.md` 索引进入）。
> 参数权威以 `ptask <命令> --help`、`ptask --help --all` 为准。

## 四个入口

| 入口 | 职责 | 详细文档 |
|---|---|---|
| `ptask` | 日常协调：`status` / `task` / `version` / `milestone` / `inbox` / `doctor`（6 命令 33 动作） | [ptask.md](../skills/ptask-workflow/references/commands/ptask.md) |
| `ptask-doc` | 版本文档资源索引：`list` / `supersede` / `scaffold` | [ptask-doc.md](../skills/ptask-workflow/references/commands/ptask-doc.md) |
| `ptask-migrate` | 初始化 / 台账迁移 / 备份 / 技能安装 / 版本升级（`init` / `migrate` / `backup` / `skills` / `upgrade`） | [ptask-migrate.md](../skills/ptask-workflow/references/commands/ptask-migrate.md) |
| `ptask-web` | 只读进度/详情 HTTP 服务（内部入口，由 `ptask` 写命令与进度页按需自动拉起并常驻） | [ptask-web.md](../skills/ptask-workflow/references/commands/ptask-web.md) |

分命令文档（均在技能内）：

| 命令 | 文档 |
|---|---|
| `ptask` 总览 | [commands/ptask.md](../skills/ptask-workflow/references/commands/ptask.md) |
| `ptask status` | [commands/status.md](../skills/ptask-workflow/references/commands/status.md) |
| `ptask task` | [commands/task.md](../skills/ptask-workflow/references/commands/task.md) |
| `ptask version` | [commands/version.md](../skills/ptask-workflow/references/commands/version.md) |
| `ptask milestone` | [commands/milestone.md](../skills/ptask-workflow/references/commands/milestone.md) |
| `ptask inbox` | [commands/inbox.md](../skills/ptask-workflow/references/commands/inbox.md) |
| `ptask doctor` | [commands/doctor.md](../skills/ptask-workflow/references/commands/doctor.md) |

## 全局约定

- 入口外面没有别名或兼容映射：命令/动作不在 `--help --all` 列表内即为未知。
- `--project DIR`：指定项目根（默认从当前目录向上解析已登记项目）。
- `--actor NAME`：操作者身份（默认取配置用户名 / git 身份）。
- `--json`：输出结构化 JSON（错误 JSON 走 stderr）。
- **版本号必须由用户确认**：先 `ptask version suggest` 给候选，用户选定后才 `version create`。
- 任务操作默认绑定当前会话（`PTASK_SESSION` / `DSH_SESSION_ID`）；跨会话占用先 `ptask status --sessions` 核实，再用 `ptask task start <id> --takeover`。
- 失败返回结构化错误：`code` / `message` / `retryable` / `retryAfterMs` / `holder` / `hint` / `commands`（门槛类给逃生命令）。`retryable: true` 交给 CLI 内置有界重试即可，不手写重试循环；`retryable: false` 直接上报或按 `commands` 处理。
- 索引/锁诊断：`ptask doctor`、`ptask doctor --lock-status`、`ptask doctor --lock-reset`、`ptask doctor --repair`。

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
| 12 | TIMEOUT（操作超过 `PTASK_OP_TIMEOUT_MS`，默认 120s，受持锁已释放） |
