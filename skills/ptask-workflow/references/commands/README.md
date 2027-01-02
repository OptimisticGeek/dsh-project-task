# 分命令文档（ptask 4 入口）

> 面向 Agent 的命令细则。参数权威仍以 `--help` 为准；本目录说明各命令/动作的职责、参数、边界与常见错误。
> 规则总纲见 `../doc-writing.md`、`../ops-practice.md`、`../docs-management.md`。

## 入口

| 入口 | 职责 | 文档 |
|---|---|---|
| `ptask` | 日常协调（6 命令 / 33 动作） | [ptask.md](ptask.md) |
| `ptask-doc` | 版本文档资源索引（`index.md` 指针） | [ptask-doc.md](ptask-doc.md) |
| `ptask-migrate` | 初始化 / 迁移 / 备份 / 技能安装 / 版本升级 | [ptask-migrate.md](ptask-migrate.md) |
| `ptask-web` | 只读进度/详情 HTTP 服务（内部入口） | [ptask-web.md](ptask-web.md) |

## ptask 命令

| 命令 | 文档 |
|---|---|
| `status` | [status.md](status.md) |
| `task` | [task.md](task.md) |
| `version` | [version.md](version.md) |
| `milestone` | [milestone.md](milestone.md) |
| `inbox` | [inbox.md](inbox.md) |
| `doctor` | [doctor.md](doctor.md) |

## 通用约定

- 全局参数：`--project DIR`、`--actor NAME`、`--json`、`--params-file FILE`。
- `--json` 时成功结果走 stdout，错误 JSON 走 stderr；结构化错误含 `retryable` / `retryAfterMs` / `holder` / `hint` / `commands`。
- 不在 `--help --all` 列表内的命令/动作一律按未知处理，没有兼容别名。
- 会话：任务命令默认绑定 `PTASK_SESSION` / `DSH_SESSION_ID`；跨会话占用先 `ptask status --sessions` 核实，再 `ptask task start <id> --takeover`。
