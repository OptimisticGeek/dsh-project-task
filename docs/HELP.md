# ptask 使用帮助（0.6.0）

> 公开 CLI 为 **4 个入口**：`ptask`（6 命令 / 33 动作，日常协调）、`ptask-doc`（文档资源索引）、`ptask-migrate`（初始化 / 迁移 / 备份 / 技能安装 / 版本升级）、`ptask-web`（只读 web 服务，内部入口）。`ptask <命令> --help` 或 `ptask --help --all` 查看全部动作；入口与全局约定见 [CLI 速查](CLI.md)，**分命令详细文档在技能内**：`skills/ptask-workflow/references/commands/`。
>
> **文档纪律**：任务/里程碑/版本文档只写最终状态，更新一律整篇重写，禁用 `--append`，只在验收/发版/最终结果变化时重写、不逐任务追加；写前先读技能内 [文档写作细则](../skills/ptask-workflow/references/doc-writing.md)。`/docs` 分类与 `index.md` 指针规则见 [文档管理](../skills/ptask-workflow/references/docs-management.md)。

## 0. 定位与分档

ptask 是项目级开发协调工具：用「版本 → 里程碑 → 任务」把立项、推进、阻塞、交接、验收和发版串起来，让人和 Agent 跨会话共享同一份真实状态。**它不是每个动作的入场券**，按复杂度分档：

- 纯查询 / 解释 / 一次性只读检查：直接做，不建项，也不需要加载 skill。
- 轻量快车道：清晰、低风险、一次可完成的小改动 → 先做再补记（`task complete --backfill`）或直接说明。
- 标准协作：跨多步、跨会话、需要接手 → 轻量拆分，建/领任务，按检查点写回进度与证据。
- 复杂受控：需求模糊、影响重大或不可逆 → 先提方案，用户确认后再建项开发。

## 1. 边界

- 项目任务事实保存在项目 `docs/ptask/` 的 Markdown 实体文档（唯一事实源；SQLite 只作索引/缓存；已有 SQLite 台账用 `ptask-migrate files` 迁移）。DSH 的「项目进度」页与任务/里程碑详情页是只读视图；任务操作由 Agent 通过 `ptask` CLI 完成。
- DSH 插件侧保留只读进度展示与自动打开（按当前会话持有的 `doing` 判定，每会话 id 至多自动打开一次）、头部「项目进度」入口与设置页（技能 / 内容与索引 / 显示与数据）。
- Git 仅保留自动探测（完成版本/证据提示、Git 作者回退、索引快速路径）；分支、worktree、合并、标签、推送直接使用 `git`。进度页「分支」tab 为只读分支视图（按需增量投影：合并状态、任务关联、未推送提交），不 fetch、不写入、不门禁，详见 [BRANCH-OVERVIEW.md](BRANCH-OVERVIEW.md)。

## 2. 日常流程

```bash
ptask status                               # 身份、当前版本、就绪任务、收口、未读指令
ptask task list --ready                    # 可开工队列
ptask task show T-0007                     # 任务摘要/详情；--full、--context、--link
ptask task create --title "..." --milestone M-0001
ptask task start T-0007                    # 开工；跨会话接管用 --takeover
ptask task note T-0007 --kind progress "已完成接口，验证结论：断线状态通过"   # 默认覆盖；只写最终结果
ptask task block T-0007 --reason "等待外部接口" --waiting-on client
ptask task unblock T-0007
ptask task complete T-0007 --evidence "完成分页导出；验证：分页与越界用例通过" --version v0.6.0
ptask task handoff T-0007 --note "已做/下一步/等待对象"
ptask task release T-0007
ptask task reopen T-0007
```

- 完成必须带真实、可复核的证据；版本号必须由用户确认（先 `ptask version suggest`，再 `ptask version create <已确认版本号> --name ... --desc "目标/范围/验收口径"`）。
- 任务台账只写最终态：`progress` 默认覆盖写最终结果/验证结论/遗留；完成时用最终结果覆盖 `notes`/`progress`；已解决的 `openLoops` 关闭。
- 任务依赖：`ptask task dependency list|add|remove <id> --blocked-by <id> [--dep-type hard|soft]`。
- 老板指令：`ptask inbox list` / `ptask inbox ack <编号|--all>` / `ptask inbox done <编号> --task T-xxxx`。
- 收口：`ptask status --closeout`；会话占用：`ptask status --sessions`；页面链接：`ptask status --links --markdown`。

## 3. 版本与里程碑

```bash
ptask version suggest
ptask version create v0.6.0 --name "版本名" --desc "目标/范围/验收口径" --activate
ptask version list
ptask version update v0.6.0 --status active|released|archived
ptask milestone create --name "里程碑" --version v0.6.0 --desc "预期目标" --deliv "可验收交付物" --crit "验收标准"
ptask milestone list [--version v0.6.0] [--active]
ptask milestone update M-0001 --status done --evidence "已对照验收标准核验"
ptask milestone update M-0001 --blocked-by M-0000
ptask version note v0.6.0 --milestone M-0001 --file draft-M-0001.md   # 整篇重写后覆盖
ptask version notes v0.6.0
ptask version lint v0.6.0                      # 只读校验：篇幅/固定标题/过程词
ptask version compile v0.6.0 --notes-file docs/versions/v0.6.0.md   # 定稿整篇覆盖
ptask version release v0.6.0                   # 发版前建议先跑 version lint
```

- 层级：版本 → 里程碑 → 任务；`default` 需求池不归属版本。
- 同一时刻仅一个 `active` 版本；归档用 `version update --status archived` 或 `ptask version archive`。
- 里程碑 `description` 与 `deliverable` 必填，`criteria` 建议填写；任务全完成不等于里程碑验收。
- **文档节奏**：任务完成只更新任务台账最终态，不写版本文档；里程碑验收时对照预期目标整篇重写其版本文档；版本发版前整篇重写版本说明。证据分层——测试日志/断言/计数/文件清单/源码路径/提交哈希留任务 `doneEvidence` 或提交记录，版本文档只留可复核入口、命令与结论。
- `version lint` 只读报告问题不改写文档；有 error 时退出码 1。

## 4. 运维与文档入口

```bash
ptask-migrate init                         # 初始化项目任务库
ptask doctor [--repair]                    # 体检；--repair 安全修复索引/锁/旧技能链接
ptask doctor --lock-status | --lock-reset  # 查看或回收 stale 锁（不碰活锁）
ptask-migrate files [--dry-run]            # 全局 SQLite 台账迁移到文件账本
ptask-migrate backup export [--out b.json] # stdout 默认输出可直接导入的备份 JSON
ptask-migrate backup import backup.json
ptask-migrate skills install               # 链接安装 ptask-workflow 到当前项目 .agents/skills
ptask-migrate upgrade [--dry-run]          # 升级项目文档/台账布局到当前版本（幂等）
ptask-doc list [--version v0.6.0] [--query] # 版本文档资源指针（不指定版本合并去重全部版本）
ptask-doc supersede <旧稿> <新稿> --reason  # 方案废弃与各版本 index.md 指针重定向
ptask-doc scaffold <版本>                  # 生成该版本 index.md 骨架
```

- 唯一 skill：`skills/ptask-workflow/SKILL.md`；分命令文档在 `references/commands/`，规则细节在 `references/`（`doc-writing.md`、`docs-management.md`、`ops-practice.md`、`testing.md`、`acceptance.md`、`team-parallel.md`）。
- `ptask-migrate skills install`：以链接安装到当前项目 `.agents/skills/ptask-workflow`（优先符号链接，Windows 无权限时回退 NTFS junction），幂等；已有同名副本/旧链接会覆盖为指向插件源码的链接。
- 插件设置页「技能」标签页支持技能一键安装/更新与状态检测（未安装 / 已安装 / 版本不一致 / 副本 / 他处链接）。
- 进度页/详情页只读服务由 `ptask-web` 提供，写命令与进度页访问（`prepareDetailLinks`）会自动拉起并保持常驻；代码升级后首次访问/命令会换新为新代码实例。
- `ptask-migrate upgrade`：识别项目当前台账与文档布局，按版本补齐 `docs/ptask/{version}/index.md`、检查命名与遗留资源；`--dry-run` 只预览不写盘，可重复执行。
