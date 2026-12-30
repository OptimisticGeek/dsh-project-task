# ptask 使用帮助（0.5.0）

> 公开 CLI 为 **10 个顶层命令 / 35 个动作**；`ptask <命令> --help` 或 `ptask --help --all` 查看全部动作。旧 CLI、旧 skills 与 Git 管理入口已移除；新 skill 用 `ptask skills install` 安装。

## 1. 边界

- 项目任务事实保存在项目 `docs/ptask/`（新项目由文件账本承载；旧 SQLite 自动迁移）。DSH「任务」页是只读视图；任务操作由 Agent 通过 `ptask` CLI 完成（MCP 已移除）。
- DSH 插件自己的编排/代理能力（任务模式、policy/limits、delegation、goal/ask、进度页自动展开）保留在插件侧，不走 CLI。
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

## 4. 运维与 skill 安装

```bash
ptask init
ptask doctor [--repair]                    # 体检；--repair 安全清理旧 skills 链接/索引等
ptask migrate [--dry-run]                  # 自动迁移旧数据到当前文件账本
ptask backup export [--out backup.json]    # stdout 默认输出可直接导入的备份 JSON
ptask backup import backup.json
ptask skills install                       # 以链接安装 ptask-workflow 到当前项目 .agents/skills（优先符号链接，Windows 无权限时 junction）
```

- 唯一 skill：`skills/ptask-workflow/SKILL.md`（CLI-only，正文约 1,190 字）。`ptask skills install` 默认以链接安装到当前项目 `.agents/skills/ptask-workflow`：优先目录符号链接，Windows 无管理员/开发者模式时无法创建符号链接，会回退为 NTFS 目录联接（junction）并明确报告；不复制、不硬链接，源码改动通过链接立即生效；幂等；已有同名副本、旧版本或指向别处的链接会覆盖更新为指向插件源码的链接。
- 插件设置页「任务」分组的「技能一键安装 / 更新」：`GET /settings/skills` 只返回当前项目和本机已安装的 agent 工具目标（Claude Code、Codex、Cursor、Windsurf、Kiro、Junie、Qoder、Qoder CN、CodeBuddy、Kilo Code、OpenClaw、Pi、Factory、WorkBuddy、ZCode、Kimi Code、Trae、DSH、通用 agents 目录；未安装的工具不显示）；每个目标区分未安装、已安装（链接）、版本不一致（需更新/覆盖）、副本（非链接，需转换）、链接指向别处（需重链），并返回当前/已安装版本号与可直接粘贴的 Skill 安装提示词。界面按「未安装 / 已安装」折叠分组：只有链接指向插件源码且 `SKILL.md` 版本与当前 skill 版本一致的项归入「已安装」；未安装、版本不一致、副本、他处链接与同名文件冲突归入「未安装」；默认有未安装项时展开「未安装」、折叠「已安装」，全部已安装时反之。`POST /settings/skills/install` 一键安装/更新到全部显示目标，已有副本/旧版本/他处链接覆盖为链接；同名非目录文件跳过不删除。「复制 Skill 命令」复制带源目录、各目标路径与软链接/ junction 要求的提示词，可直接粘贴给 agent 工具执行。
- 旧顶层短命令（`start`、`done`、`show`、`closeout`、`policy`、`worktree`、`admin`、`skill` 等）会返回“已移除”与迁移提示；新 skill 用 `ptask skills install`。
- MCP 已整体移除：不再有 `ptask mcp serve`、MCP 设置页/同步/工具与 guide 资源；外部 agent 通过 `ptask` CLI + skill 接入（需能执行 shell/CLI）。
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
| `ptask skill ...` | 已移除；新 skill 用 `ptask skills install`；`ptask doctor --repair` 清理旧链接 |
| `ptask worktree/git ...` | 已移除；直接使用 `git` |
| `ptask policy ...` | 已移出公开 CLI；由 DSH 插件自身承载 |
| `ptask superagent ...` | 已移除；不再支持 SuperAgent 多主会话派工 |
