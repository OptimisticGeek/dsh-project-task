# ptask task — 任务生命周期、写回与依赖

`ptask task <动作> [参数]`

| 动作 | 用途 |
|---|---|
| `list` | 任务列表（`--ready` / `--milestone` / `--status` / `--query` / `--limit` / `--all` / `--blocked` / `--archived` / `--full`） |
| `show <id>` | 任务详情（`--full` / `--context` / `--link`） |
| `create` | 新建任务 |
| `update <id>` | 更新字段/归档（`--milestone` / `--parent` / `--archived` / `--version` / `--evidence` / `--force`） |
| `start <id>` | 开工并取得简报（`--takeover` 接管；`--full` 详细简报） |
| `complete <id>` | 完成任务（`--evidence` 必填、`--version`、`--force`、`--allow-empty-evidence`；`--backfill` 补记） |
| `block <id>` | 标记阻塞（`--reason` 必填、`--waiting-on`、`--owner`、`--review-on`、`--scheduled-for`、`--decision`） |
| `unblock <id>` | 解除阻塞 |
| `release <id>` | 释放占用（`--note` / `--force`） |
| `handoff <id>` | 交接并释放（`--note` / `--next` / `--waiting-on` / `--force`） |
| `reopen <id>` | 重新打开已完成/取消任务 |
| `note <id>` | 写回 `--kind goal|decision|progress|loop`（默认 progress），`--text` 或位置参数 |
| `dependency` | `list <id>` / `add <id> --blocked-by <id[,id...]> [--dep-type hard|soft] [--note]` / `remove <id> --blocked-by ...` / `update <id> --blocked-by <dep> [--dep-type] [--note]` |
| `heartbeat` | 续租当前会话心跳（仅 CLI） |

## create 参数

`--title`（必填，可作第一个位置参数）、`--notes`（范围/验收/背景）、`--goal`、`--priority P0-P3`（默认 P2）、`--parent`、`--milestone`（不填进需求池）、`--blocked-by`、`--dep-type hard|soft`、`--holder`、`--container`。

## 关键约定

- 只从 `doing` 完成；先 `start` 再 `complete`。补记历史完成用 `--backfill --version <版本>`。
- `complete` 证据 = 人话摘要 + 可复核验证/文件/命令/提交；禁止编造。
- 任务跨版本/跨里程碑调整可能触发版本门槛（`gate: version-closure`，`retryable: false`）：按 `commands` 提示先收口或走强制逃生门，不要重复重试。
- `block --waiting-on`：`boss` 用户拍板 / `client` 外部客户 / `tech` 技术依赖 / `other`；`--scheduled-for` 到期自动可开工，不属待拍板。
- `note` 默认覆盖写最终态，不追加；同一事实只写一次。
