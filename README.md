# ptask

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![DSH plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4B6BFB)](#安装)

> **项目级开发协调工具 · DeepSeek Harness 插件**

ptask 用 `版本 → 里程碑 → 任务` 一条主线，把立项、推进、阻塞、交接、验收和发版串起来，让人和 Agent 在跨会话工作中共享同一份真实状态。

- **人**在 DSH 的「项目进度」页只读查看状态、进度、决策和验收证据；
- **Agent** 通过 `ptask` CLI 推进任务、写回证据、交接阻塞；
- **边界**：ptask 不是每个动作的入场券——按复杂度分档使用。

## 特性

- **跨会话共享真实状态**：版本、里程碑、任务、依赖、阻塞、交接与验收证据落在项目内 `docs/ptask/` 的 Markdown（唯一事实源），SQLite 只作索引/缓存。
- **覆盖完整生命周期**：立项（版本）→ 规划（里程碑）→ 推进（任务/写回）→ 交接/接管 → 验收（对照交付物与标准）→ 发版（版本文档与说明）。
- **人和 Agent 看同一份数据**：DSH 只读进度/详情页与 `ptask` CLI 读取同一份项目资料；Agent 侧用 `ptask-workflow` 技能接入。
- **分档使用，不搞一刀切**：纯查询直接做，小改可先做后补记，跨会话工作才走标准流程。
- **可复核的交付**：完成必须带证据与版本标签；里程碑验收与发版有确认门槛。
- **本地优先、项目级**：单机运行；跨机器团队协作不是当前目标。

## 核心模型

```
版本 (version)  →  里程碑 (milestone)  →  任务 (task)  →  子任务（可选）
```

- **版本**：迭代/发布火车，默认编码 `v{x.y.z}`，同一时刻仅一个 active；版本号必须由用户确认。
- **里程碑**：版本内可验收的交付检查点，必须写明目标与交付物；不为单任务建。
- **任务**：最小可执行单元，直接挂里程碑；未挂里程碑的条目进入「需求池」，按需认领。
- 阶段层已弃用；旧数据运行 `ptask migrate [--dry-run]` 迁移。

## 工作方式：四档复杂度

| 档位 | 适用 | 做法 |
|---|---|---|
| **纯查询 / 解释 / 一次性只读检查** | 看状态、查任务、解释概念、一次性检查 | 直接做，不建项，不加载技能 |
| **轻量快车道** | 清晰、低风险、一次可完成的小改动 | 先做再补记，或直接说明；不强制登记 |
| **标准协作** | 跨多步、跨会话、需要接手 | 建/领任务，按检查点写回进度与证据 |
| **复杂受控** | 需求模糊、影响重大或不可逆 | 先提方案，用户确认后再建项开发 |

**ptask 是项目级开发协调工具，不是每个动作的入场券。** 是否登记、走多重的流程，由任务复杂度和风险决定。

## 安装

```bash
# 通过 DSH 插件管理安装（安装后完全退出并重启 DSH）
dsh plugin --profile desktop add github:OptimisticGeek/dsh-project-task
```

- **要求**：Node.js ≥ 24（内置 `node:sqlite`，无需原生依赖）、DSH ≥ 0.1.5-rc.2。
- **本地源码开发**：`dsh plugin --profile desktop add /absolute/path/to/dsh-project-task`，或 `npm link && ptask doctor`。
- **安装技能**：`ptask skills install`，或在插件设置页「技能」中一键安装/更新 `ptask-workflow`。
- 兼容性、升级与排障见 [安装与兼容性](docs/INSTALL.md)。

## 快速开始

```bash
ptask init
ptask version create v0.1.0 --name "当前迭代" --description "目标/范围/验收口径" --activate
ptask milestone create --name "导出接口" --description "预期结果与范围" --deliverable "可验收的交付物" --criteria "分页与越界用例通过"
ptask task create --title "导出接口支持分页" --priority P1 --milestone M-0002
ptask task list --ready --limit 3
ptask task start T-0001
ptask task note T-0001 --kind decision "选择分页导出，避免一次性占用过多内存"
ptask task complete T-0001 --evidence "接口测试通过，覆盖分页越界用例" --version v0.1.0
```

### 六个日常动作

| 目的 | 命令 |
|---|---|
| 看摘要与下一步 | `ptask status` |
| 看可开工队列 | `ptask task list --ready --limit 3` |
| 看某条任务 | `ptask task show <id>`（`--context` 看关系，`--full` 看全貌） |
| 开工并拿简报 | `ptask task start <id>` |
| 完成并留证据 | `ptask task complete <id> --evidence "验证结果" --version <版本>` |
| 写回决策/进度/遗留 | `ptask task note <id> --kind decision "内容"`（进度用 `progress`，遗留用 `loop`） |

阻塞用 `ptask task block <id> --reason "..."`，交接/释放用 `ptask task handoff` / `task release`。只读查看不会认领任务。完整用法见 [使用帮助](docs/HELP.md)。

## 生命周期

| 环节 | 做什么 | 核心命令 |
|---|---|---|
| 立项 | 建版本，写清目标/范围/验收口径 | `ptask version create` |
| 规划 | 建里程碑，定义交付物与验收标准 | `ptask milestone create` |
| 推进 | 认领/开工，写回进度/决策/阻塞 | `ptask task start` / `task note` / `task block` |
| 交接 | 释放任务，留下「中断于…」的上下文 | `ptask task handoff` / `task release` |
| 验收 | 对照里程碑交付物与验收标准逐项核验 | `ptask milestone update <M> --status done --evidence ...` |
| 发版 | 写里程碑版本文档、定稿版本说明、发版归档 | `ptask version note` / `version compile` / `version release` |

版本号规则、里程碑版本文档与版本说明请见 [版本规则与版本说明](docs/VERSIONING.md)。

## Skill 与 CLI

`ptask-workflow` 是唯一的跨宿主薄技能（[SKILL.md](skills/ptask-workflow/SKILL.md)）：`description` 负责触发——立项/建版本、规划里程碑、推进/阻塞/交接/接管、验收/关闭里程碑/补证据/签收、发版/版本说明/changelog、查看进度、继续上次工作；正文负责加载后的执行规则。**纯查询或一次性只读检查不加载。**

技能内参考：[文档写作](skills/ptask-workflow/references/doc-writing.md) · [测试分级](skills/ptask-workflow/references/testing.md) · [验收纪律](skills/ptask-workflow/references/acceptance.md) · [多代理并行](skills/ptask-workflow/references/team-parallel.md)。

CLI 共 10 命令 / 38 动作：`ptask --help` 查看入口，`ptask --help --all` 查看全部。业务命令 `status` / `task` / `version` / `milestone` / `inbox`，运维命令 `init` / `doctor` / `migrate` / `backup` / `skills`。

## 数据与边界

- **事实源**：版本、里程碑、任务与归档以项目内 `docs/ptask/` 的 Markdown 为准（`<版本>/info.md`、`M-xxxx/info.md`、`T-xxxx.md`，需求池在 `_pool/default/`）；可直接查看、diff 与提交 Git。
- **索引**：`docs/ptask/_index/hot.sqlite` 与全局 `~/.config/ptask/ptask.sqlite` 都是可重建的索引/缓存，不是主库；不要手改。
- **写入**：CLI 是唯一任务写入入口；DSH 页面只读。备份通过 `ptask backup export/import` 显式进行，完整恢复是事务性的整项目替换。
- **边界**：状态只有 `open / doing / blocked / done / cancelled`；不替代需求管理、测试用例系统、业务验收或发布审批。

完整契约见 [设计规格](SPEC.md)；项目运营动作见 [项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [使用帮助](docs/HELP.md) | 日常用法、写回、证据与排障 |
| [安装与兼容性](docs/INSTALL.md) | 环境矩阵、安装、技能安装与升级 |
| [版本规则与版本说明](docs/VERSIONING.md) | 版本号、里程碑/版本文档、发版与归档 |
| [项目进度页与协作规则](docs/PROJECT-LEADER.md) | 进度页、协作/请示/收口规则、子代理分工 |
| [项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md) | 立项到发版的全生命周期运营动作 |
| [设计规格](SPEC.md) | 数据、状态机、命令与接口契约 |
| [测试与验证策略](docs/TESTING.md) · [真实浏览器测试](docs/BROWSER-TESTS.md) | 分级测试、按改动选测与浏览器层边界 |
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
