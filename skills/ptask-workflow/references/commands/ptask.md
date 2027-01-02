# ptask — 日常协调入口（6 命令 / 33 动作）

用法：`ptask <命令> [动作] [参数] [--project DIR] [--actor NAME] [--json]`

- 业务命令：`status`、`task`、`version`、`milestone`、`inbox`
- 运维命令：`doctor`
- 命令/动作之外没有兼容别名；未知命令返回 INVALID（退出码 5）。
- `ptask --help --all` 列出全部命令与动作；`ptask <命令> <动作> --help` 查看参数。

## 全局参数

| 参数 | 说明 |
|---|---|
| `--project DIR` | 指定项目根（默认从 cwd 向上解析已登记项目） |
| `--actor NAME` | 操作者身份（默认配置用户名 / git 身份） |
| `--json` | 结构化输出；错误 JSON 走 stderr |
| `--params-file FILE` | 从 JSON 文件读取参数，命令行同名参数优先 |

## 常用流程

```bash
ptask status
ptask task list --ready
ptask task start T-0007
ptask task note T-0007 --kind progress "最终结果/验证结论/卡点"
ptask task complete T-0007 --evidence "摘要 + 验证命令/文件/提交" --version v0.6.0
ptask status --closeout
```

## 失败语义

- `retryable: true`（如 CONFLICT 锁占用）：CLI 自动有界重试（默认最多 2 次），不要手写重试循环。
- `retryable: false` / `terminal: true`：直接上报；门槛类错误按 `commands` 字段给出的逃生命令处理（如版本强制收口）。
- 操作硬超时：`PTASK_OP_TIMEOUT_MS`（默认 120000ms），超时退出码 12 并释放本进程所持锁。

## 各命令文档

[status](status.md) · [task](task.md) · [version](version.md) · [milestone](milestone.md) · [inbox](inbox.md) · [doctor](doctor.md)
