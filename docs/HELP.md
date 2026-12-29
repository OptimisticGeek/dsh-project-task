# ptask 使用帮助（0.5.0）

> 公开 CLI 为 **10 个顶层命令 / 35 个动作**；`ptask <命令> --help` 或 `ptask --help --all` 查看全部动作。旧 CLI、skills、Git 管理入口已移除。

## 1. 边界

- 项目任务事实保存在项目 `docs/ptask/`（新项目由文件账本承载；旧 SQLite 自动迁移）。DSH「任务」页是只读视图；任务操作由 Agent 通过 `ptask` CLI 或 MCP 完成。
- DSH 插件自己的编排/代理能力（任务模式、policy/limits、delegation、goal/ask、进度页自动展开）保留在插件侧，不走新 CLI / MCP。
- Git 仅保留自动探测（完成版本/证据提示、Git 作者回退、索引快速路径）；分支、worktree、合并、标签、推送等直接使用 `git`，ptask 不再提供工具、字段或门禁。

## 2. 日常流程

```bash
ptask status                               # 身份、当前版本、就绪任务、收口、未读指令
ptask task list --ready                    # 可开工队列
ptask task show T-0007                     # 任务摘要/详情；--full、--context、--link
ptask task create --title "..." --milestone M-0001
ptask task start T-0007                    # 开工；跨会话接管用 --takeover
ptask task note T-0007 --kind progress "已完成接口，正在验证断线状态"
ptask task block T-0007 --reason "等待外部接口" --waiting-on client
ptask task unblock T-0007
ptask task complete T-0007 --evidence "真实交付与验证证据" --version v0.5.0
ptask task handoff T-0007 --note "已做/下一步/等待对象"
ptask task release T-0007
ptask task reopen T-0007
```

- 完成必须带真实、可复核的证据；版本号必须由用户确认（先 `ptask version suggest`，再 `ptask version create <已确认版本号> --name ... --description "目标/范围/验收口径"`）。
- 任务依赖：`ptask task dependency list|add|remove <id> --blocked-by <id> [--type hard|soft]`。
- 老板指令：`ptask inbox list` / `ptask inbox ack <编号|--all>` / `ptask inbox done <编号> --task T-xxxx`。
- 收口：`ptask status --closeout`；会话占用：`ptask status --sessions`；页面链接：`ptask status --links --markdown`。

## 3. 版本与里程碑

```bash
ptask version suggest
ptask version create v0.5.0 --name "版本名" --description "目标/范围/验收口径" --activate
ptask version list
ptask version update v0.5.0 --status active|released|archived
ptask milestone create --name "里程碑" --version v0.5.0 --description "预期目标" --deliverable "可验收交付物" --criteria "验收标准"
ptask milestone list [--version v0.5.0] [--active]
ptask milestone update M-0001 --status done --evidence "已对照验收标准核验"
ptask milestone update M-0001 --blocked-by M-0000
ptask version note v0.5.0 --milestone M-0001 --text "..."
ptask version notes v0.5.0
ptask version compile v0.5.0
ptask version release v0.5.0
```

- 层级：版本 → 里程碑 → 任务；`default` 需求池不归属版本。
- 同一时刻仅一个 `active` 版本；基线 `v0.1.0` 不可删除；归档用 `version update --status archived`。
- 里程碑 `description` 与 `deliverable` 必填，`criteria` 建议填写；任务全完成不等于里程碑验收。

## 4. 运维与 MCP

```bash
ptask init
ptask doctor [--repair]                    # 体检；--repair 安全清理旧 skills 链接/索引等
ptask migrate [--dry-run]                  # 自动迁移旧数据到当前文件账本
ptask backup export [--out backup.json]    # stdout 默认输出可直接导入的备份 JSON
ptask backup import backup.json
ptask mcp serve                            # 启动 stdio + 自动本地 HTTP MCP；配置由 MCP 内部读取
```

- MCP 工具：`status`、`task`、`version`、`milestone`、`inbox`、`guide`（6 工具 / 28 动作）。不暴露 `heartbeat`、页面链接、Git 管理、policy/delegation、配置读取。
- MCP 设置页还支持复制配置片段与同步到外部 agent / DSH；只复制和写入配置，不测试连接、不管理运行时。支持的目标与默认写入路径见 [MCP 配置复制与同步](MCP-SYNC.md)。
- `project` / `session` / `actor` 只作定位与参考，不是严格流程约束、租约或授权凭证。
- 旧顶层短命令（`start`、`done`、`show`、`closeout`、`policy`、`worktree`、`admin`、`skill` 等）会返回“已移除”与迁移提示；旧调用请按 `docs/MCP-REPLACEMENT-PLAN.md` §3.4 迁移。

## 5. 迁移速查

| 旧调用 | 新调用 |
|---|---|
| `ptask start T-0007` | `ptask task start T-0007` |
| `ptask done T-0007 --evidence "..."` | `ptask task complete T-0007 --evidence "..."` |
| `ptask note progress T-0007 "..."` | `ptask task note T-0007 --kind progress "..."` |
| `ptask ready --limit 3` | `ptask task list --ready --limit 3` |
| `ptask closeout` | `ptask status --closeout` |
| `ptask whoami` | `ptask status` |
| `ptask progress link --markdown` | `ptask status --links --markdown` |
| `ptask detail link T-0007` | `ptask task show T-0007 --link` |
| `ptask admin backup-export` | `ptask backup export` |
| `ptask admin backup-import file` | `ptask backup import file` |
| `ptask migrate files --dry-run` | `ptask migrate --dry-run` |
| `ptask skill ...` | 已移除；`ptask doctor --repair` 清理旧链接 |
| `ptask worktree/git ...` | 已移除；直接使用 `git` |
| `ptask policy ...` | 已移出公开 CLI/MCP；由 DSH 插件自身承载 |
| `ptask superagent ...` | 已移除；不再支持 SuperAgent 多主会话派工 |
