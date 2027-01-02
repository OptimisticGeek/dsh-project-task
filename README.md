# ptask

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4B6BFB)](#安装与启用)

> **项目级开发协调工具 · DeepSeek Harness 插件**

用户理解理念和边界，Agent 掌握 Skill 和 CLI，状态落在可读可审计的 Markdown 事实源里，页面负责让人只读查看。

ptask 用 `版本 → 里程碑 → 任务` 一条主线，把立项、推进、阻塞、交接、验收和发版串起来，让人和 Agent 在跨会话工作中共享同一份真实状态。**你不需要学命令行**——用自然语言表达意图即可，Agent 会按约定推进并写回。

## 它解决什么问题

- **跨会话丢状态**：会话会结束、上下文会压缩；目标、任务、依赖、阻塞与交接需要在会话之外有同一份真实状态。
- **交付没有证据**：完成不是口头说完成——必须有可复核的验证证据与版本标签。
- **里程碑失控**：版本写清目标/范围/验收口径，里程碑定义交付物与验收标准，发版对照预期目标核验。
- **人和 Agent 各看各的**：DSH 进度/详情页与 Agent 读同一份项目资料，不靠转述。

## 核心理念：分档协作，不是每个动作的入场券

ptask **不强制**你为每个动作建项。是否登记、走多重的流程，由任务复杂度和风险决定：

| 档位 | 适用 | 做法 |
|---|---|---|
| **纯查询 / 解释 / 一次性只读检查** | 看状态、查任务、解释概念、一次性检查 | 直接做，不建项、不加载技能 |
| **轻量快车道** | 清晰、低风险、一次可完成的小改动 | 先做再补记，或直接说明；不强制登记 |
| **标准协作** | 跨多步、跨会话、需要接手 | 建/领任务，按检查点写回进度与证据 |
| **复杂受控** | 需求模糊、影响重大或不可逆 | 先提方案，用户确认后再建项开发 |

需要登记的判断很简单：**这件事是否需要在这一次会话结束之后仍然被记住、被接手、被验收？** 不需要，就直接做。

## 核心模型：版本 → 里程碑 → 任务

```
版本 (version)  →  里程碑 (milestone)  →  任务 (task)  →  子任务（可选）
```

- **版本**：迭代/发布火车，默认编码 `v{x.y.z}`，同一时刻仅一个 active。**版本号由你确认**：Agent 先给出候选，你选定后才创建。
- **里程碑**：版本内可验收的交付检查点，必须写明目标与交付物；不为单任务建。
- **任务**：最小可执行单元，直接挂里程碑；没想清楚的想法先放「需求池」，迭代时再认领。
- **任务全完成 ≠ 验收**：里程碑要对照交付物与验收标准逐项核验并附证据；需要你签收的，必须你确认后才关闭。
- 项目台账落在 `docs/ptask/` 的 Markdown；初始化用 `ptask-migrate init`，已有 SQLite 台账用 `ptask-migrate files` 迁移。

## 人和 Agent 怎么分工

| 角色 | 主要交互面 | 需要掌握的东西 |
|---|---|---|
| **用户** | 自然语言 + DSH「项目进度」页 + `docs/ptask/` Markdown | 理念、生命周期模型、分档原则、何时需要确认、去哪看证据 |
| **Agent** | `ptask-workflow` Skill + `ptask` CLI | 触发规则、分档判断、命令用法、写回与收口规则 |
| **事实源** | `docs/ptask/` 下的 Markdown | 唯一事实源，人类可读、可 diff、可审计 |
| **索引** | SQLite | 缓存/查询索引，不作为唯一事实 |

Agent 在背后执行经验证的 CLI（入口与约定见 [CLI 速查](docs/CLI.md)，分命令文档在 [ptask-workflow 技能](skills/ptask-workflow/SKILL.md) 内），但那是它的执行接口，不是你需要背的操作。

## 什么时候 Agent 会停下来问你

- **建版本号**：先给出候选版本号，由你选定后才创建版本。
- **复杂或模糊需求**：先给方案，你确认后再建项开发。
- **发版 / 不可逆 / 对外 / 付费**：必须拿到你的真实答复；沉默、超时不算同意。
- **里程碑验收与签收**：关闭要有证据；用户验收要你签收（任务全完成不等于验收）。
- **接管被占用的任务**：先核实另一个会话是否已结束，确认后再接管——不硬抢。
- **范围收窄**：不纳入、不开放、延后等决定，先向你确认再落账。

## 你可以这样对 Agent 说

> “帮我建个 v1.2.0 版本，规划登录重构的里程碑。”

Agent 会先确认版本号，创建版本与里程碑，再把任务拆到里程碑下（背后：`version suggest` → 你选定 → `version create` → `milestone create` → `task create`）。

> “这个任务被另一个会话占着，先确认一下再接管。”

Agent 会查会话占用与活动证据，确认对方已结束后再接管（背后：`status --sessions` → `task start <id> --takeover`）。

> “v1.2 还差哪些任务？里程碑能关吗？证据补一下。”

Agent 会汇总版本/里程碑状态，对照验收标准补齐证据后再关闭（背后：`status` / `task list --milestone` → `milestone update --status done --evidence ...`）。

> “把这个会话的中断点交接出去，下个会话继续。”

Agent 会留下「中断于…」的上下文并释放任务，下个会话可直接接手（背后：`task handoff --note ... --next ...`）。

> “这个想法先记一下，下个版本再看。”

Agent 会把它放进需求池，不占用当前版本进度（背后：`task create` 不带里程碑）。

> “把 v1.2 的版本说明写一下。”

Agent 会对照预期目标整篇重写版本说明，校验后按流程发版（背后：`version note` / `version compile` / `version lint` / `version release`）。

## 在哪里看结果

- **DSH「项目进度」页**：会话页头部入口，只读查看状态、进度、决策与验收证据，并可进入任务/里程碑详情；任务真实进入进行中时自动打开（每个会话至多一次）。
- **`docs/ptask/` 下的 Markdown**：版本、里程碑、任务与归档的唯一事实源，可直接打开、diff、提交到 Git，透明可审计。
- **SQLite**：只作查询索引/缓存，可重建，不作为唯一事实。

## 安装与启用

```bash
# 通过 DSH 插件管理安装（安装后完全退出并重启 DSH）
dsh plugin --profile desktop add github:OptimisticGeek/dsh-project-task
```

- 要求：Node.js ≥ 24（内置 `node:sqlite`，无需原生依赖）、DSH ≥ 0.1.5-rc.2。
- 技能 `ptask-workflow`：在插件设置页「技能」一键安装/更新，或在项目内运行 `ptask-migrate skills install`。
- CLI 入口：`ptask`（日常协调）、`ptask-doc`（版本文档索引）、`ptask-migrate`（初始化/迁移/备份/技能/升级）、`ptask-web`（只读进度服务）。
- 本地源码开发：`dsh plugin --profile desktop add /absolute/path/to/dsh-project-task`，或 `npm link && ptask doctor`。更多见 [安装与兼容性](docs/INSTALL.md)。

## 生命周期一览

| 环节 | 做什么 | Agent 背后的命令 |
|---|---|---|
| 立项 | 建版本，写清目标/范围/验收口径 | `version suggest` → `version create` |
| 规划 | 建里程碑，定义交付物与验收标准 | `milestone create` |
| 推进 | 认领/开工，写回进度/决策/阻塞 | `task start` / `task note` / `task block` |
| 交接 | 释放任务，留下「中断于…」的上下文 | `task handoff` / `task release` |
| 验收 | 对照里程碑交付物与验收标准逐项核验 | `milestone update --status done --evidence ...` |
| 发版 | 写里程碑版本文档、定稿版本说明、发版归档 | `version note` / `version compile` / `version release` |

## 文档

| 文档 | 内容 |
|---|---|
| [CLI 速查](docs/CLI.md) | 4 个入口、全局约定与退出码；分命令文档在技能内 |
| [使用帮助](docs/HELP.md) | 日常用法、写回、证据与排障 |
| [安装与兼容性](docs/INSTALL.md) | 环境矩阵、安装、技能安装与升级 |
| [版本规则与版本说明](docs/VERSIONING.md) | 版本号、里程碑/版本文档、发版与归档 |
| [项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md) | 立项到发版的全生命周期运营动作 |
| [项目进度页与协作规则](docs/PROJECT-LEADER.md) | 进度页、协作/请示/收口规则、子代理分工 |
| [设计规格](SPEC.md) | 数据、状态机、命令与接口契约 |
| [测试与验证策略](docs/TESTING.md) · [真实浏览器测试](docs/BROWSER-TESTS.md) | 分级测试、按改动选测与浏览器层边界 |
| [ptask-workflow 技能](skills/ptask-workflow/SKILL.md) | 面向 Agent 的触发与执行规则 |
| [历史迭代](docs/ITERATIONS.md) | 早期版本的功能迭代档案 |

## 开发

```bash
npm test                        # 快速核心回归（CLI/skill 契约、启动预算、skill 安装）
npm run test:scope              # 查看本次改动关联的非浏览器测试与浏览器组
npm run test:scope -- --run     # 只跑关联的非浏览器测试
npm run test:full               # 全量（不含真实浏览器）；仅发版/里程碑验收/用户要求时
```

按改动范围选测；真实浏览器测试独立分层、默认不跑，规则见 [测试与验证策略](docs/TESTING.md)。

## 许可

MIT + NO CLAUDE License 1.0（**MITNC-1.0**，非 OSI 开源许可）。权利范围、排除方与历史版本见 [LICENSE](LICENSE)。
