# ptask 使用帮助（0.5.0）

> 公开 CLI 为 **10 个顶层命令 / 38 个动作**（含只读文档校验 `ptask version lint`）；`ptask <命令> --help` 或 `ptask --help --all` 查看全部动作；完整参数速查见 [CLI 参考](CLI.md)。旧 CLI、旧 skills、任务模式预设与负责人策略、Git 管理入口已移除；新 skill 用 `ptask skills install` 安装。
>
> **文档纪律**：任务/里程碑/版本文档只写最终状态，更新一律整篇重写，禁用 `--append`，只在验收/发版/最终结果变化时重写、不逐任务追加；写前先读 skill 的 [文档写作细则](../skills/ptask-workflow/references/doc-writing.md)。

## 0. 定位与分档

ptask 是项目级开发协调工具：用「版本 → 里程碑 → 任务」把立项、推进、阻塞、交接、验收和发版串起来，让人和 Agent 跨会话共享同一份真实状态。**它不是每个动作的入场券**，按复杂度分档：

- 纯查询 / 解释 / 一次性只读检查：直接做，不建项，也不需要加载 skill。
- 轻量快车道：清晰、低风险、一次可完成的小改动 → 先做再补记（`task complete --backfill`）或直接说明。
- 标准协作：跨多步、跨会话、需要接手 → 轻量拆分，建/领任务，按检查点写回进度与证据。
- 复杂受控：需求模糊、影响重大或不可逆 → 先提方案，用户确认后再建项开发。

## 1. 边界

- 项目任务事实保存在项目 `docs/ptask/` 的 Markdown 实体文档（唯一事实源；SQLite 只作索引/缓存；旧 SQLite/旧数据自动迁移）。DSH 的「项目进度」页与任务/里程碑详情页是只读视图；任务操作由 Agent 通过 `ptask` CLI 完成（MCP 已移除）。
- DSH 插件侧保留只读进度展示与自动打开（按当前会话持有的 `doing` 判定，不依赖任何预设，每会话 id 至多自动打开一次）、头部「项目进度」入口与设置页（技能/内容与索引/显示与数据）；delegation、goal/ask 属 DSH 自身能力。任务模式预设、负责人策略（policy/权限/limits）与 SuperAgent 已随 0.5.0 移除，不再由插件或 CLI 提供。
- Git 仅保留自动探测（完成版本/证据提示、Git 作者回退、索引快速路径）；分支、worktree、合并、标签、推送等直接使用 `git`，ptask 不再提供工具、字段或门禁。

## 2. 日常流程

```bash
ptask status                               # 身份、当前版本、就绪任务、收口、未读指令
ptask task list --ready                    # 可开工队列
ptask task show T-0007                     # 任务摘要/详情；--full、--context、--link
ptask task create --title "..." --milestone M-0001
ptask task start T-0007                    # 开工；跨会话接管用 --takeover
ptask task note T-0007 --kind progress "已完成接口，验证结论：断线状态通过"   # 默认覆盖；只写最终结果，不加 --append
ptask task block T-0007 --reason "等待外部接口" --waiting-on client
ptask task unblock T-0007
ptask task complete T-0007 --evidence "完成分页导出；验证：分页与越界用例通过" --version v0.5.0
ptask task handoff T-0007 --note "已做/下一步/等待对象"
ptask task release T-0007
ptask task reopen T-0007
```

- 完成必须带真实、可复核的证据；证据先写人话摘要，再列可复核命令/文件/提交（技术明细留 `doneEvidence`）；版本号必须由用户确认（先 `ptask version suggest`，再 `ptask version create <已确认版本号> --name ... --description "目标/范围/验收口径"`）。
- 任务台账只写最终态：`progress` 默认覆盖写最终结果/验证结论/遗留；完成时用最终结果覆盖 `notes`/`progress`；已解决的 `openLoops` 关闭。任务完成不写版本文档、不逐任务追加。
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
ptask version note v0.5.0 --milestone M-0001 --file draft-M-0001.md   # 整篇重写后覆盖；禁用 --append
ptask version notes v0.5.0
ptask version lint v0.5.0                      # 只读校验：篇幅/固定标题/过程词；默认 active 版本，--all 全部，--json 机器可读
ptask version compile v0.5.0 --notes-file docs/versions/v0.5.0.md   # 定稿整篇覆盖（不带 --notes-file 仅为机械草稿）
ptask version release v0.5.0                   # 发版前建议先跑 version lint 处理告警
```

- 层级：版本 → 里程碑 → 任务；`default` 需求池不归属版本。
- 同一时刻仅一个 `active` 版本；基线 `v0.1.0` 不可删除；归档用 `version update --status archived`。
- 里程碑 `description` 与 `deliverable` 必填，`criteria` 建议填写；任务全完成不等于里程碑验收。
- **文档节奏**：任务完成只更新任务台账最终态，不写版本文档；里程碑验收时对照预期目标整篇重写其版本文档（模式 A）；版本发版前整篇重写版本说明（模式 B）。文档只在验收/发版/最终结果变化时重写，不逐任务追加；更新一律整篇重写覆盖，禁用 `--append`（仅兼容旧调用）；证据分层——测试日志/断言/计数/文件清单/源码路径/提交哈希留任务 `doneEvidence` 或提交记录，版本文档只留可复核入口、命令与结论。
- `version lint` 只读报告问题不改写文档；有 error 时退出码 1，按问题清单整篇重写对应文档后再校验。

## 4. 运维与 skill 安装

```bash
ptask init
ptask doctor [--repair]                    # 体检；--repair 安全清理旧 skills 链接/索引等
ptask migrate [--dry-run]                  # 自动迁移旧数据到当前文件账本
ptask backup export [--out backup.json]    # stdout 默认输出可直接导入的备份 JSON
ptask backup import backup.json
ptask skills install                       # 以链接安装 ptask-workflow 到当前项目 .agents/skills（优先符号链接，Windows 无权限时 junction）
```

- 唯一 skill：`skills/ptask-workflow/SKILL.md`（CLI-only，正文 1,304 字，frontmatter `version: 0.5.2`；写文档前读 `references/doc-writing.md`，只写最终态、整篇重写、禁用 `--append`、不逐任务追加）。`ptask skills install` 默认以链接安装到当前项目 `.agents/skills/ptask-workflow`：优先目录符号链接，Windows 无管理员/开发者模式时无法创建符号链接，会回退为 NTFS 目录联接（junction）并明确报告；不复制、不硬链接，源码改动通过链接立即生效；幂等；已有同名副本、旧版本或指向别处的链接会覆盖更新为指向插件源码的链接。
- 插件设置页独立「技能」标签页的「技能一键安装 / 更新」：`GET /settings/skills` 按固定常用 agent 目录清单逐个检测（不遍历用户目录），未安装的 agent 不显示；当前项目目标仅在所选项目已初始化且 `.agents/skills` 存在时显示。每个目标区分未安装、已安装（链接）、版本不一致（需更新/覆盖）、副本（非链接，需转换）、链接指向别处（需重链），并返回当前/已安装版本号与一句话安装提示词。界面按「未安装 / 已安装」折叠分组：只有链接指向插件源码且 `SKILL.md` 版本与当前 skill 版本一致的项归入「已安装」；未安装、版本不一致、副本、他处链接与同名文件冲突归入「未安装」；默认有未安装项时展开「未安装」、折叠「已安装」，全部已安装时反之。`POST /settings/skills/install` 一键安装/更新到全部显示目标，已有副本/旧版本/他处链接覆盖为链接；同名非目录文件跳过不删除。「复制 Skill 命令」复制一句话提示词，让当前 agent 将插件 `skills/` 下每个 skill 子目录以目录软链接安装到其用户级 skills 目录，替换同名旧链接、跳过同名非目录文件，不改源目录、不删其他 skill，完成后确认各 `SKILL.md` 可读并告知安装路径。
- 旧顶层短命令（`start`、`done`、`show`、`closeout`、`policy`、`worktree`、`admin`、`skill`、`daemon`、`progress`、`version prompt` 等）会返回“已移除”与迁移提示；新 skill 用 `ptask skills install`。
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
| `ptask policy ...` | 已移除；负责人策略随任务模式退场 |
| `ptask version prompt` | 已移除；版本说明写作规则见 ptask-workflow skill 的 `references/doc-writing.md` |
| `ptask daemon ...` | 已移除；常驻 worker 仍由内部自动管理 |
| `ptask superagent ...` | 已移除；不再支持 SuperAgent 多主会话派工 |
