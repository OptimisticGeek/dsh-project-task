# ptask

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

**项目级开发协调工具。** 用 `版本 → 里程碑 → 任务` 一条主线，把立项、推进、阻塞、交接、验收和发版串起来，让人和 Agent 在跨会话工作中共享同一份真实状态。

- **人**：在 DSH 的「项目进度」页只读查看状态、进度、决策和验收证据。
- **Agent**：通过 `ptask` CLI 推进任务、写回证据、交接阻塞。
- **边界**：不是每个动作都必须登记；按复杂度分档使用。

## 它解决什么问题

- **跨会话丢状态**：会话会结束、上下文会压缩，目标、任务、依赖、阻塞与交接需要在会话之外有同一份真实状态。
- **交付没有证据**：完成不是口头说完成——必须有可复核的验证证据与版本标签。
- **里程碑失控**：版本写清目标/范围/验收口径，里程碑定义交付物与验收标准，发版对照预期目标核验。
- **人和 Agent 各看各的**：DSH 进度/详情页与 `ptask` CLI 读同一份项目资料，不靠转述。

## 核心模型：版本 → 里程碑 → 任务

**版本(version) → 里程碑(milestone) → 任务(task) → 子任务(可选)**。阶段层已弃用（2026-12-28 决策），旧数据用 `ptask migrate [--dry-run]` 迁移。

- **版本** = 迭代/发布火车，默认编码 `v{x.y.z}`，同一时刻仅一个 active；版本号必须由用户确认（先 `ptask version suggest` 给候选，用户选定后才 `version create`）。版本号即发版号；基线版本 `v0.1.0` 不可删除。
- **里程碑** = 版本内可验收的交付检查点：新建必须填 `--description`（预期达成什么结果与范围）与 `--deliverable`（可验收的预期交付物），`--criteria`（验收标准）建议填写；不为单任务建。
- **任务** = 最小可执行单元，直接挂里程碑；不指定里程碑的新条目进「需求池」（`default`，不计入版本进度），迭代时用 `task update <id> --milestone <M-xxxx>` 选择性认领。
- **文档对照预期目标**：里程碑验收/最终结果变化时整篇重写里程碑版本文档（`ptask version note <版本> --milestone M-xxxx --file <草稿>`）；发版前整篇重写版本说明（`ptask version compile` + `version release`）；规则见 [版本规则与版本说明](docs/VERSIONING.md)，写作标准见 [doc-writing.md](skills/ptask-workflow/references/doc-writing.md)。

## 工作方式：四档复杂度，不搞一刀切

| 档位 | 适用 | 做法 |
|---|---|---|
| **纯查询 / 解释 / 一次性只读检查** | 看状态、查任务、解释概念、一次性检查 | 直接做，不建项，不需要加载 skill |
| **轻量快车道** | 清晰、低风险、一次可完成的小改动 | 先做再补记（`ptask task complete <id> --backfill --evidence ... --version ...`）或直接说明；不强制登记 |
| **标准协作** | 跨多步、跨会话、需要接手 | 轻量拆分；建/领任务，按检查点写回进度与证据 |
| **复杂受控** | 需求模糊、影响重大或不可逆 | 先提方案，用户确认后再建项开发 |

**ptask 是项目级开发协调工具，不是每个动作的入场券。** 是否登记、走多重的流程，由任务复杂度和风险决定。

## 六个日常动作

| 目的 | 命令 |
|---|---|
| 看摘要与下一步 | `ptask status` |
| 看可开工队列 | `ptask task list --ready --limit 3` |
| 看某条任务 | `ptask task show <id>`（`--context` 看关系，`--full` 看全貌） |
| 开工并拿简报 | `ptask task start <id>` |
| 完成并留证据 | `ptask task complete <id> --evidence "验证结果" --version <版本>` |
| 写回决策、进度、未解决事项 | `ptask task note <id> --kind decision|progress|loop "内容"` |

新建用 `ptask task create --title "..."`；阻塞、释放分别用 `ptask task block <id> --reason "..."`、`ptask task release <id> --note "..."`。只读查看不会认领任务。

## 生命周期：立项 → 推进 → 交接 → 验收 → 发版

| 环节 | 做什么 | 核心命令 |
|---|---|---|
| 立项 | 建版本，写清目标/范围/验收口径 | `ptask version create` |
| 规划 | 建里程碑，定义交付物与验收标准 | `ptask milestone create` |
| 推进 | 认领/开工，写回进度/决策/阻塞 | `ptask task start` / `task note` / `task block` |
| 交接 | 释放任务，留下「中断于…」的上下文 | `ptask task handoff` / `task release` |
| 验收 | 对照里程碑交付物与验收标准逐项核验 | `ptask milestone update <M> --status done --evidence ...` |
| 发版 | 写里程碑版本文档、定稿版本说明、发版归档 | `ptask version note` / `version compile` / `version release` |

## 快速开始

要求 Node.js ≥ 24（使用内置 `node:sqlite`，无需安装原生数据库依赖）。

```bash
ptask init
ptask version create v0.1.0 --name "当前迭代" --description "目标/范围/验收口径" --activate   # 版本号须用户确认；--description 必填
ptask milestone create --name "导出接口" --description "预期结果与范围" --deliverable "可验收的预期交付物" --criteria "分页与越界用例通过"
ptask task create --title "导出接口支持分页" --priority P1 --milestone M-0002   # 明确属于当前版本的新工作直接挂当前版本里程碑
ptask task list --ready --limit 3
ptask task start T-0001
ptask task note T-0001 --kind decision "选择分页导出，避免一次性占用过多内存"
ptask task complete T-0001 --evidence "接口测试通过，覆盖分页越界用例" --version v0.1.0
# 需求池（default，不归属任何版本）：临时想法/需求不指定里程碑即进需求池，不计入版本进度
ptask task create --title "导出结果支持压缩" --priority P2
# 版本迭代时从需求池选择性认领：移入当前版本里程碑并推进
ptask task update T-0002 --milestone M-0002
# 里程碑交付/验收时写里程碑版本文档：只在验收/最终结果变化时整篇重写（草稿文件配合 --file；禁用 --append、不逐任务追加）
ptask version note v0.1.0 --milestone M-0002 --title "导出接口" --file docs/versions/draft-v0.1.0_M-0002.md
ptask version lint v0.1.0                       # 发版前只读校验版本文档（篇幅/固定标题/过程词）
ptask version compile v0.1.0 --notes-file docs/versions/v0.1.0.md
ptask version release v0.1.0
# 每次 git push 代码按当前 active 版本打 annotated tag 并随分支推送（不为里程碑打 git tag）
git tag -a v0.1.0 -m "v0.1.0 版本快照"
git push origin <分支> refs/tags/v0.1.0
ptask status
```

## 什么时候用 / 什么时候不用

- **用**：跨会话推进同一件事；需要版本/里程碑目标与验收；需要交接给其他会话或 Agent；需要可复核的交付证据；继续上次工作。
- **不用**：一次性的问答/解释/只读检查；孤立且低风险、一次就能完成的小改动；不产生跨会话状态的临时操作。
- 任务编号 `T-0001` 起单调分配、不复用；新建默认不指派负责人。完成必须带可复核证据；非 git 项目需显式传 `--version`。

## 命令参考

`ptask --help` 只列命令与入口；`ptask --help --all` 看全部 **10 命令 / 38 动作**。

- 业务命令：`status`（总览/收口/未读指令）、`task`（生命周期/写回/依赖）、`version`（版本/版本文档/发版）、`milestone`（里程碑/验收/详情链接）、`inbox`（老板指令）。
- 运维命令：`init`、`doctor`、`migrate`、`backup`、`skills`。
- 按需能力：依赖（`task dependency`）、备份导出/导入（`backup`）、版本说明校验（`version lint`）、任务清单导入（`backup import-file`）。
- 公开 CLI 为 10 命令 / 38 动作；MCP 已移除，能力层只有 `ptask` CLI；Git 管理功能已移除（仅保留自动探测）。

## 与 skill 的关系

唯一跨宿主薄 skill 为 `skills/ptask-workflow/SKILL.md`，用 `ptask skills install` 或插件设置页「技能」一键安装到项目 `.agents/skills/ptask-workflow`（指向插件源码的链接，优先符号链接、Windows 无权限时回退 NTFS junction，不复制）。

- **description 负责「要不要进来」**：在立项、里程碑、推进/阻塞/交接、验收、发版、查看进度或继续上次工作时触发；纯查询、解释或一次性只读检查不加载。
- **正文负责「进来之后怎么做」**：启动先 `ptask status` / `ptask task list --ready`；写回、完成、收口规则见 [SKILL.md](skills/ptask-workflow/SKILL.md)。写文档前读 [doc-writing.md](skills/ptask-workflow/references/doc-writing.md)；测试读 [testing.md](skills/ptask-workflow/references/testing.md)；验收读 [acceptance.md](skills/ptask-workflow/references/acceptance.md)；多代理并行读 [team-parallel.md](skills/ptask-workflow/references/team-parallel.md)。

## 数据与边界

**项目资料（版本、里程碑、任务、归档）以项目内 `docs/ptask/` 下的 Markdown 文件为唯一事实源**：版本 `docs/ptask/<版本>/info.md`、里程碑 `docs/ptask/<版本>/M-xxxx/info.md`、任务 `docs/ptask/<版本>/M-xxxx/T-xxxx.md`（需求池在 `_pool/default/`）。`ptask` 的写入先更新这些实体文档，再把变更应用到索引；这些文件可直接查看、diff 与提交到 Git。

**SQLite 只做索引与缓存**：项目级热索引在 `docs/ptask/_index/hot.sqlite`（可重建，供列表与进度页快速读取并做增量同步）；全局 `~/.config/ptask/ptask.sqlite`（可用 `PTASK_DB_PATH` 覆盖用于隔离／测试）保存项目登记、用户名、设置以及仍处于旧 SQLite 模式项目的数据。两者都不是需要手工编辑或作为交接资料保存的“主库”；旧 SQLite 模式项目可用 `ptask migrate files` 迁移为 `docs/ptask` 实体文档。

- **备份只在显式操作时产生。**`ptask backup export` 会导出一个 `ptask.snapshot` JSON 备份包到 stdout（`--out <file>` 可写入文件），设置页也可导出下载；它包含旧文件形状的 `tasks.json`、`archive.json`、`milestones.json`、`tags.json` 和时间线 `history`，但不会写回项目。恢复使用设置页「导入备份」或 `ptask backup import <file>`；也可导入裸 `tasks.json`（旧版本自动归一）。完整备份导入是事务性的整项目替换，会覆盖当前任务、归档、组织、标签与历史，请先导出备份；输入备份文件保持原样。
- **兼容性升级只发生一次。** 旧 `docs/ptask/{tasks,archive,milestones,tags}.json`、旧 `history.jsonl` 或旧 SQLite 行会在首次读取／显式迁移时校验并转换；失败会保留原文件并报告错误。旧数据库/旧版本编码迁移统一用 `ptask migrate [--dry-run]` 自动识别（先全量备份、幂等；阶段层弃用后旧历史里程碑归入基线版本 `v0.1.0`，旧两段式版本合并进唯一 `v0.1.0`，历史任务 `doneVersion` 不改写）；详见[项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md)与[版本规则与版本说明](docs/VERSIONING.md)。
- **项目发现**：项目根由全局登记的规范根路径解析（从 cwd 向上匹配）；未登记时回退到包含 `docs/ptask` 实体文档或 `.git` 的目录。详情登记只校验根目录可访问并读取项目本地标识（Git 目录 `.git/ptask-detail.json` 或非 Git 的 `docs/ptask/.local-project.json`）。
- **用户名**：同页可设全局用户名（所有项目默认）和项目用户名（覆盖全局）。**数据库首次初始化（或旧库升级后首次打开）时，若全局用户名键不存在，默认读取用户全局 git 配置的 `user.name`**（`~/.gitconfig`，其次 `~/.config/git/config`；不读取某个仓库的本地 `user.name`）；用户全局未配置则保持空。此后清空全局用户名会显式保存为空，重新打开不会再次按默认值覆盖。清空项目用户名即继承全局；两者都为空时才使用原有 git／环境回退。配置用户名即使不是 git 提交作者也可作为当前操作人、负责人和创建人。
- CLI 是唯一任务写入入口；DSH 页面只读同一份项目资料（进度页经本机只读服务读取，头部入口／设置页经 Host 接口读取）。**不要把 `docs/ptask/_index` 或 SQLite 缓存当在线数据手改，也不要另建第二份任务资料。**
- 归档由用户确认后显式执行，不会按天数自动发生。项目配置只保留实际生效的项：`store/milestones/tags/archive.path`、`batch.claimLimit`、`history.*`、`version.auto|require|gitDir`、`versioning.*`、`ui.enabled`、`tag.strict`、`context.maxDecisions|maxOpenLoops`、`reclaim.*`。已停用或未知的键会被忽略，`ptask doctor` 会列出（非法的 `versioning` 配置会直接报错，不静默回退）；`ui.defaultTab` 已停用。任务标签和紧急度已从界面与 CLI 命令中移除；旧任务行里的兼容字段只作历史数据保留。
- 当前存储状态只有 `open / doing / blocked / done / cancelled`。开发完成、已交付、已验收、可发布仍须在汇报中区分；没有独立验收状态、多执行者资源锁或里程碑租约。
- 这是本地优先、项目级的协调工具，不替代需求管理、测试用例系统、业务验收或发布审批；跨机器团队协作不是当前目标。

## 安装与更新

```bash
# DSH 页面与 CLI；安装后完全退出并重启 DSH
dsh plugin --profile desktop add github:OptimisticGeek/dsh-project-task

# 本地源码开发安装
npm link
ptask doctor
```

**skills：** 只提供 `ptask-workflow` 一个薄 skill，用 `ptask skills install` 或插件设置页「技能」标签页的「技能一键安装 / 更新」安装。旧 `project-task-board` / `boss-communication` 已退场；旧 `ptask skill` 与 `/skills` 接口保持移除；新设置页「技能」标签页使用 `/settings/skills`，按固定常用 agent 目录清单检测（不遍历用户目录）、只显示已安装的 agent 目标；项目目标仅在所选项目已初始化且 `.agents/skills` 存在时显示；按「未安装 / 已安装」折叠分组，版本一致性按已安装 `SKILL.md` 的 `version` 与当前 skill 版本比对；卡片还提供「复制 Skill 命令」，复制可直接发给当前 agent 的提示词，由该 agent 把插件 `skills/` 下的每个 skill 子目录软链接到自己的用户级 skills 目录并回报安装结果。`ptask doctor --repair` 仍只清理指向旧技能目录的链接（不删除用户副本、其他技能或任务数据）。MCP 服务/配置同步/相关设置页也已移除，外部 agent 通过 `ptask` CLI + skill 接入。

## 文档地图

| 文档 | 用途 |
|---|---|
| [使用帮助](docs/HELP.md) | 面向人和代理的日常用法、证据与排障 |
| [测试与验证策略](docs/TESTING.md) | 按改动范围分级（T0 文档 / T1 单点 / T2 跨模块 / T3 大改）、子代理测试证据复用规则、`npm run test:scope` 工具；只跑与改动关联的非浏览器测试，真实浏览器独立分层、默认不跑，全量只在发版/里程碑验收/用户要求时 |
| [真实浏览器测试清单与取舍](docs/BROWSER-TESTS.md) | 浏览器层 30 个旧文件合并为 6 个组（53 个用例）、哪些必须真实浏览器、哪些已改轻量或删除、浏览器不计入全量的执行边界 |
| [跨项目测试分级细则](skills/ptask-workflow/references/testing.md) | 随 `ptask-workflow` skill 分发给其他项目/外部 agent：T0–T3 分级、子代理证据复用、真实浏览器触发条件/反例/编写与执行规则、**发版前必须全量测试通过**的硬门槛与证据格式 |
| [版本规则与版本说明](docs/VERSIONING.md) | 版本号规则（`v{x.y.z}`、`v0.1.0` 基线、项目 `versioning` 配置）、里程碑级版本文档与版本说明写法、发版汇总与归档恢复、与 `done --version` 的区别 |
| [文档写作细则](skills/ptask-workflow/references/doc-writing.md) | 五类文档职责/篇幅、硬规则、模板、错误→正确示例与输出前自检（写文档前先读） |
| [项目进度页与协作规则](docs/PROJECT-LEADER.md) | 进度页与自动打开、协作/请示/收口规则、子代理分工、文档节奏与 git 分支关系 |
| [安装指南](docs/INSTALL.md) | 安装、skill 一键安装、兼容性与升级 |
| [只读详情](docs/DETAIL.md) | 本机只读服务、项目总览/里程碑/任务视图、跳转/回调、链接与隐私边界 |
| [项目进度页信息架构](docs/PROGRESS-INFO-ARCHITECTURE.md) | 收敛为「总览 / 协作」两个视角：总览负责现状与交付（里程碑仅摘要、分支仅在近期完成后），协作负责人员、接手与核验 |
| [常驻守护进程](docs/DAEMON.md) | 常驻 worker 架构与内部协议、历史 `daemon` 命令说明、禁用/隔离、性能与限制（0.5.0 公开 `daemon` 子命令已移除） |
| [ptask 独立使用](docs/STANDALONE.md) | 其他 AI 工具接入、核心层/DSH可选适配边界、身份规则与独立环境实测 |
| [插件简介（中文）](docs/INTRO.zh.md) · [English](docs/INTRO.en.md) | DSH 插件页展示的极简说明；完整使用方式仍看本 README |
| [设计规格](SPEC.md) | 数据、状态机、命令与接口契约 |
| [项目周期约束 skill](skills/ptask-workflow/SKILL.md) | 唯一跨宿主薄 skill 的规则正文（CLI-only；用 `ptask skills install` 安装） |
| [项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md) | 单人异步项目的立项、计划、执行、监控、发版与编号规则/模板 |

## 历史迭代记录

4.1.0–4.9.0 的功能迭代说明保留在各迭代档案中（当时的任务模式、阶段、授权档位、负责人策略等描述为历史事实；任务模式、任务页、授权档位与负责人策略已随 0.5.0 移除，现行以本 README、SPEC 与手册为准）：

- [4.1.0 详情导航与全链路体验](docs/ITERATIONS.md)
- [4.2.0 反馈迭代](docs/ITERATIONS-4.2.md)
- [4.3.0 自动回收、独立身份、解耦与交付可读性](docs/ITERATIONS-4.3.md)
- [4.4.0 无强制分支、任务开始时自动展示右侧看板](docs/ITERATIONS-4.4.md)
- [4.5.0 常驻守护进程与批量调用复用](docs/ITERATIONS-4.5.md)
- [4.9.0 老板指令通道、交付封装与分支治理](docs/ITERATIONS-4.9.md)
- [4.10 org v2 层级重构](docs/ITERATIONS-4.10.md)
- [历史功能迭代总览](docs/ITERATIONS.md)

当前公开 CLI 为 10 命令 / 38 动作；代码版本见 `package.json`，版本号规则与当前版本以 `ptask version list` 为准。

## 开发与许可

```bash
npm test
```

`npm test` 只运行 CLI/skill 契约、启动预算与 skill 安装的快速核心回归；日常开发按改动选测：`npm run test:scope` 查看映射（非浏览器测试 + 关联浏览器组，后者默认不跑）、`npm run test:scope -- --run` 只跑映射的非浏览器测试、`npm run test:scope -- --browser` 仅在真实渲染/交互必要时显式跑关联浏览器组。`npm run test:full` 是全量测试 = 非浏览器全部文件（并行，约 2–3 分钟，**不含真实浏览器**），只在发版前、里程碑验收、用户明确要求时执行；浏览器层单独用 `npm run test:browser`（6 个组，串行，按需，不计入全量）；`npm run test:all` 显式两者都跑。源码可用，许可证为 **MIT + NO CLAUDE License 1.0（MITNC-1.0）**，并非 OSI 开源许可；权利范围、排除方与历史版本见 [LICENSE](LICENSE)。
