# ptask-migrate — 初始化 / 迁移 / 备份 / 技能安装 / 版本升级

用法：`ptask-migrate <子命令> [参数] [--project DIR] [--actor NAME] [--json]`

| 子命令 | 用法 |
|---|---|
| `init` | `ptask-migrate init [--project DIR]` 初始化项目任务库（`docs/ptask/` 文件账本）。 |
| `migrate <动作>` | `files`：全局 SQLite 台账 → 文件账本（`--dry-run` 预览）；`org-v2` / `version-v0.1.0` / `default-done`：历史结构迁移。`files` 等动作名可直接作子命令（`ptask-migrate files --dry-run`）。 |
| `backup export` | `ptask-migrate backup export [--out <file>]` 导出整项目备份（stdout 或文件）。 |
| `backup import` | `ptask-migrate backup import <file>` 事务性整项目替换（先导出备份）。 |
| `backup import-file` | `ptask-migrate backup import-file <md|xlsx|json>` 导入任务清单。 |
| `skills install` | `ptask-migrate skills install [--project DIR]` 以符号链接/junction 安装 `ptask-workflow` 到项目 `.agents/skills`（幂等、覆盖旧链接/副本）。 |
| `upgrade` | `ptask-migrate upgrade [--dry-run] [--json]` 将项目文档/台账布局升级到当前版本：补齐版本 `index.md`、检查命名与遗留资源，幂等可重跑。 |

- 迁移前先 `--dry-run` 逐实体对账，确认后再执行；旧库保留并备份。
- 本入口不创建/修改任务状态；日常协调用 `ptask`，文档索引用 `ptask-doc`。
