# 维护、导入导出与迁移（按需）

> 何时读：需要归档/批量维护、显式导入导出、备份恢复，或运行 org v2 / 版本编码一次性迁移时。
> 日常动作见 [cli.md](cli.md)；数据治理与配置细节见 [governance.md](governance.md)。

## admin：显式维护与导入导出

```text
ptask admin archive <id>
ptask admin unarchive <id>
ptask admin archive-batch --ids a,b
ptask admin archive-batch --milestone M-0002
ptask admin archive-batch --version v0.1.0 --include-open
ptask admin delete <id> --cascade
ptask admin delete <id> --purge
ptask admin claim-batch --limit 3
ptask admin release-batch
ptask admin check
ptask admin people
ptask admin repair-people --dry-run
ptask admin timeline-clear --confirm
ptask admin export --format html --scope all --template report
ptask admin templates
ptask admin import-file backlog.json --dry-run
ptask admin import-file backlog.json --create-only
ptask admin backup-export --json
ptask admin backup-import backup.snapshot --json
ptask admin history-prune --older-than-days 90 --dry-run
ptask admin history-prune --older-than-days 90 --confirm
```

- `reopen`、`unblock`、`timeline` 直接使用顶层命令；旧 `admin import` 与旧 `TODO.md` 专用导入已移除，统一用 `import-file`。
- **HTML 报告**：`--template report` 生成单文件离线报告；`admin templates` 列出内置模板绝对路径，可复制后修改。模板数据契约在模板文件头注释中。
- **JSON 合并**：`export --format json` 导出完整记录；`import-file --dry-run` 先预览，正式导入按 id 幂等合并，失败行单独报告并使退出码非零；`--create-only` 用于跨项目复制，不按 id 覆盖。
- 清空时间线、永久删除 `--purge`、批量归档都先取得用户明确同意；时间线可能缺少旁路日志，不作为严格审计。
- 备份：`admin backup-export --json` 输出整项目备份 JSON；`admin backup-import <file>` 覆盖所选项目，导入前先备份。

## 一次性迁移

```text
ptask migrate org-v2 --dry-run
ptask migrate org-v2
ptask migrate version-v0.1.0 --dry-run
ptask migrate version-v0.1.0
ptask migrate default-done --milestone M-0037 --dry-run
ptask migrate default-done --milestone M-0037
```

- `migrate org-v2`：阶段层退役后的一次性数据库迁移：自动全量备份 → 丢弃阶段实体 → 历史里程碑归入基线版本 v0.1.0 → tasks 表 `stage_code` 改 `milestone_code`；`--dry-run` 只读预览；迁移后二次运行幂等返回「无需迁移」；回退＝用备份覆盖全局 SQLite。
- `migrate version-v0.1.0`：旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），里程碑归属随之调整；先全量备份数据库作回退点，幂等，历史任务 `doneVersion`/`doneEvidence` 不改写；与 `org-v2` 是两件独立迁移，按库的实际状态分别运行。
- `migrate default-done`（项目级）：把当前项目需求池 `default` 中状态为 `done` 的任务（活跃与已归档）迁入指定版本里程碑，保持原状态、完成证据与归档标记；先全量备份数据库作回退点，幂等。缺省目标为 `V0.1.0` 下名为「历史已完成需求归档」或「默认里程碑」的里程碑，也可用 `--milestone M-xxxx` 显式指定归属版本的里程碑；`--dry-run` 只输出待迁移数量预览。

## 退出码与错误

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 通用错误；批量 JSON 导入含失败行 |
| 2 | 用法错误 |
| 3 | `NOT_FOUND` |
| 4 | `CONFLICT`（被他人持有、锁占用、重复关系等） |
| 5 | `INVALID`（参数或状态非法） |
| 6 | `PARSE_ERROR` / `IO_ERROR` |
| 7 | `NO_PROJECT` |
| 8 | `DEPENDENCY_CYCLE` |
| 10 | `NOT_READY` |
| 11 | `SESSION_HELD`（同一人的另一会话占用） |
