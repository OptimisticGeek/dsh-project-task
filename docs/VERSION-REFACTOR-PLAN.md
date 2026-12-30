# ptask 层级重构方案：引入版本层、移除阶段层

> **状态：已实施（历史记录）**。本方案由上一会话于 2026-12-28 提出（待确认状态）；老板随后拍板（记录于任务 T-0431 决策注记）：迁移=一次性完成＋全量备份（而非本方案的分阶段）、阶段实体完全丢弃且不保留迁移日志（比 §7.1 选项 a 更彻底）、既有 21 里程碑归入归档基线版本 `v0.1.0`、编号规则与敏捷建议集采纳。最终实现与规则以 `docs/PM-OPERATIONS-HANDBOOK.md`、`SPEC.md` 与 `docs/ITERATIONS-4.10.md` R35 为准；本文保留作设计起源与决策对照。原实施分支 `ptask/version-hierarchy-refactor`（WIP）已被 main 上的完整实现取代并清理，仅本文档自该分支保留。
>
> **版本编号规则更新（2026-12-28 后续确认）**：现行默认格式为 `v{x.y.z}`（新项目自动 `v0.1.0`，默认次版本递增 `v0.2.0`，修订版显式写 `v0.1.1`；项目 `versioning` 可配），基线版本为 `v0.1.0`，旧历史基线与旧两段式版本合并进唯一 `v0.1.0`；**创建时写清预期目标（不新增字段）**：版本创建 `--description` 必填（目标（一句话价值）/ 范围 / 验收口径），里程碑创建 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、`--criteria`（验收标准）建议填写，交付/发版时只对照预期目标写实际结果、不重新定义目标；里程碑级版本文档、版本说明与发版归档见 [VERSIONING.md](VERSIONING.md)（写作标准与提示词 v1.1 见 [version-notes-prompt.md](templates/version-notes-prompt.md)）。本文原设计中的两段式编号示例已按现行规则替换为 `v0.1.0`/`v0.2.0`/`v0.3.0`，设计叙述保留当时原貌。
>
> **0.5.0 补充（历史说明）**：本文为当时重构方案；其中旧技能路径、`policy` 等旧能力与旧命令口径已随 0.5.0 退场，现行版本规则见 [VERSIONING.md](VERSIONING.md)。
>
> 目标层级：`版本 → 里程碑 → 任务 → 子任务(可选)`，去掉阶段层。
> 本文是设计与迁移方案；确认后据此拆分任务并实施。

## 1. 背景与现状（实测）

- 当前三层：里程碑 `M-xxxx` → 阶段 `S-xxxx` → 任务 `T-xxxx`；`tasks.stage_code` 为 **NOT NULL**，任务经 `stage_code → stage.milestoneCode` 派生到里程碑（`lib/derive.js` `orgOfTask`）。
- 组织格式 **v1**（`milestones[]` + `stages[]`，`nextMilestoneId`/`nextStageId`）；SQLite `user_version=1`；任务 v3、归档 v2。
- `default` 里程碑（重构前显示名「默认」，现行显示名为「需求池」，不归属任何版本、永远不可删除）与 `default` 阶段「未分类」（阶段层已弃用）在重构前始终存在、不可删除。
- "stage" 在 `lib/`+`bin/` 约 **438 处**引用，深度嵌入派生、CLI、UI、xlsx 导出与测试。
- 现有数据：**里程碑 21、阶段 41、任务 198（叶子）**。
- 代码里的 "version"（`lib/version.js`）目前只指**任务完成时盖的 git 短 hash**（`doneVersion`），**不是顶层规划单位**——本方案的「版本」是全新概念。

## 2. 目标模型

### 2.1 层级

```
Version(V) ──< Milestone(M) ──< Task(T) ──< Subtask(parentId，可选)
```

- **去掉阶段层**；任务直接挂里程碑（新增 `milestone_code` 直连），不再经阶段。
- **每个版本默认自带一个里程碑**（自动创建，属于该版本；独立于不归属任何版本、永远不可删除的 `default` 需求池）。
- 子任务沿用现有 `parentId` 机制（深度 ≤ 5、无环）。

### 2.2 版本（Version）字段

| 字段 | 说明 |
|---|---|
| `code` | 版本编号，发版版本号来源（见 §3） |
| `name` | 版本名 |
| `description` | **目标（一句话价值）/ 范围 / 验收口径**（不只是标签）；创建版本时 `--description` 必填，作为版本说明的预期目标（缺失报 `INVALID`） |
| `status` | `planned → active → released`（或 `done`） |
| `order` | 版本排序 |
| `plannedStart` / `plannedEnd` / `releasedAt` | 计划与发布日 |
| `createdAt` / `updatedAt` / `revision` | 元数据 |

### 2.3 里程碑（Milestone）字段

| 字段 | 说明 |
|---|---|
| `code` | 里程碑编号（见 §3，版本作用域后缀） |
| `name` | 里程碑名 |
| `description` | **预期达成什么结果与范围**（`--description` 必填）；配 `--deliverable` 可验收的预期交付物（必填）与 `--criteria` 验收标准（建议填写，缺失只软警告）——三者是里程碑版本文档的预期目标 |
| `status` | `planned → active → done` |
| `order` | 里程碑内排序 |
| `versionCode` | 所属版本 |
| `dependsOnMilestone` | 里程碑依赖（保留现有语义） |
| `createdAt` / `updatedAt` / `revision` | 元数据 |

**新建里程碑门槛（写入规则与模板）**：必须同时给出**明确目标**（`--description`，预期达成什么结果与范围）与**可验收的预期交付物**（`--deliverable`）；缺任一 → 创建被拒绝（`INVALID`）。`--criteria`（验收标准）建议填写，缺失只软警告、不拦截；三者作为里程碑版本文档（模式 A）的预期目标，交付/验收时只对照预期目标写实际结果。模板见 §7 与 `docs/templates/milestone-acceptance-form.md`。

### 2.4 任务（Task）

- `stage_code` → **`milestone_code`**（直连里程碑）；派生链改为 `task → milestone → version`。
- 其余字段（状态机、依赖、前置、上下文、子任务）不变。

## 3. 编号规则（收敛）

| 层 | 规则 | 示例 | 递增时机 |
|---|---|---|---|
| 版本 | 语义化 `v<主>.<次>.<修订>`（现行默认 `v{x.y.z}`，可配置） | `v0.1.0`、`v0.2.0`、`v0.3.0` | **仅在新建版本时递增**（即发版版本号；默认次版本递增，修订版显式写） |
| 里程碑 | 版本内后缀 `v<版本>-M<序>` | `v0.1.0-M1`、`v0.1.0-M2` | 版本内顺序递增，**不全局递增** |
| 任务 | 保留全局 `T-xxxx` | `T-0431` | 全局递增（引用广泛，改动代价大，建议保留） |
| 子任务 | 沿用 `parentId` | — | — |

- **发版**：版本 `released` 时，其 `code`（如 `v0.1.0`）即发版号；发布/部署类任务的 `doneVersion` = 版本 code（而非 git hash 或里程碑号）。
- **既有 ID 兼容**：既有里程碑 `M-xxxx` 与任务 `T-xxxx` **保留内部 ID 不变**（避免破坏任务/历史/依赖中的引用）；通过 `versionCode` 关联版本，**显示层**可用 `v0.1.0-M1` 形式。新里程碑可直接采用版本作用域编码。
  - 这样"版本号递增过快"收敛为：发版号只随版本走；里程碑不再各自占用全局递增号段。

## 4. 描述支持（版本与里程碑）

- 版本与里程碑均用 `description` 写预期目标（版本：目标（一句话价值）/ 范围 / 验收口径，创建版本时 `--description` 必填；里程碑：预期结果与范围，与 `--deliverable` 预期交付物同为必填、`--criteria` 验收标准建议填写）；CLI `create`/`update` 增 `--description`（已实现），简报、详情、进度页展示；版本说明未写时进度页版本页「预期目标（版本说明对照）」与 `version notes` 先展示版本预期目标；交付/发版时只对照预期目标写实际结果、不重新定义目标（见 [VERSIONING.md](VERSIONING.md) §3.4）。
- 与现有任务 `context.goal/progress/decisions` 一致的风格；版本/里程碑描述落在 org 文档，不另立存储。

## 5. 敏捷机制建议（单人异步适配，可按实际调整）

| 机制 | 建议 | 落地 |
|---|---|---|
| 迭代节奏 | **版本即迭代/发布火车**：每版本规划范围，任务以"当前版本清空"为目标；不再要求清所有里程碑才算完成 | 新增"当前版本"概念；`ready`/`closeout` 以当前版本为默认作用域 |
| 状态流转 | 版本 `planned→active→released`；里程碑 `planned→active→done`；任务沿用现有状态机 | org 状态机 + 派生 `effectiveStatus` |
| 定期回顾 | **每周轻回顾** + **每版本发布回顾**；用复盘模板，结论反哺模板/流程/协作方式 | `docs/templates/retro-form.md`（已有）；手册 §4.2 |
| WIP 限制 | 沿用 `maxParallel`；就绪队列驱动每日工作 | 当时 policy/ready（现已移除/改命令） |
| 时间盒（可选） | 单人异步下版本单元已足够；若需固定节奏，可加轻量"迭代"标签，不强制 | 按需 |

## 6. 数据模型与命令变更（高层，确认后细化）

- **org 格式 v1 → v2**：新增 `versions[]`，移除 `stages[]`；新增 `nextVersionId`，移除 `nextStageId`。
- **SQLite**：`tasks` 表 `stage_code` → `milestone_code`（表重建或列重命名 + 回填）；org 文档结构变更；`user_version` 升级并提供迁移。
- **命令**：
  - 移除 `stage` 域（`stage create/list/get/update/reorder/delete/dep`）。
  - 新增 `version` 域（`version create/list/get/update/dep`）。
  - `milestone` 域增 `versionCode` + `description`；`task` 的 `--stage` 改 `--milestone`。
  - `schema`/`help`/兼容别名同步。
- **派生**：`lib/derive.js` `orgOfTask` 改为 `task → milestone → version`；移除 stageMap。
- **UI**：进度页、详情页、看板、xlsx 导出去掉阶段视图，增版本视图/列。
- **模板**：HTML 导出模板、`boss-templates` 同步。
- **测试**：`org-tags`/`v3-schema`/`migrate-v3` 等涉 stage 用例重写；新增 version 用例。
- **文档**：`SPEC.md` §4.2/§5/§13/§16/§17、`docs/PM-OPERATIONS-HANDBOOK.md` §2/§3/§7/§8、旧技能目录（已退场）同步。

## 7. 迁移方案（分阶段， safest first；每阶段可验证、可回退）

> 回退点：阶段 A 的全量备份。阶段 C 为破坏性操作，**须确认影响后执行**。

**阶段 A — 非破坏性准备**
1. 全量备份：`ptask admin backup-export`（并记录 SQLite 路径 `~/.config/ptask/ptask.sqlite`）作为回退点。
2. org 增 `versions[]`（**不删 stage**）；新增 `version` 命令；把既有里程碑归入一个默认版本（见 §7.2）。任务仍用 `stage_code`。验证现有功能不破坏。

**阶段 B — 任务直连里程碑**
3. `tasks` 增 `milestone_code`，从 `stage_code → stage.milestone_code` 回填；任务同时持有 `stage_code` 与 `milestone_code`。验证经 milestone 派生正确、无孤儿任务。

**阶段 C — 移除阶段层【破坏性】**
4. 停用 `stage_code`；org 移除 `stages[]`；移除 stage 命令/UI/导出。
   - 阶段名称/描述/依赖/排序的处理见 §7.1（**待确认**）。
   - 历史 `history` 中涉 stage 的旧条目**原样保留**（只追加、不改写历史）。

**阶段 D — 文档与测试**
5. 更新 SPEC / 手册 / 模板 / 测试；落实版本编号规则；`node --test` 全绿。

### 7.1 阶段层数据处理（待确认）

| 选项 | 做法 | 影响 |
|---|---|---|
| **a（推荐）** | 丢弃阶段实体，但**迁移日志**记录旧 `stage→milestone` 映射（非破坏性存档，可查） | 阶段级组织信息不再活跃使用；任务保留里程碑归属；可追溯 |
| b | 把阶段名/描述折叠进对应里程碑 `description` | 保留上下文，但里程碑描述变长 |
| c | 把阶段保留为任务标签（tag） | 阶段信息转为标签维度 |

无论哪种，**任务与里程碑的归属关系不受影响**；受影响的是 41 个阶段的名称/描述/依赖/排序这些"阶段级"信息。

### 7.2 既有里程碑归入版本（待确认）

| 选项 | 做法 |
|---|---|
| **a（推荐）** | 建一个默认版本（如 `v0.1.0`「历史版本」或当前版本），把既有 21 个里程碑全部归入；后续新里程碑按新版本规划 |
| b | 按你给的规则把既有里程碑分组到多个版本（需你提供分组依据） |

## 8. 实施文件/命令清单（高层，确认后细化到函数级）

- **代码**：`lib/model.js`、`lib/database.js`、`lib/org.js`、`lib/derive.js`、`lib/service.js`、`lib/cli/org.mjs`、`lib/cli/task.mjs`、`lib/cli/schema.mjs`、`lib/cli/help.mjs`、`lib/progress-data.js`、`lib/detail-*.js`、`lib/xlsx-*.js`、`templates/`、`presets/task-mode/`。
- **命令**：新增 `version` 域；移除 `stage` 域；`milestone`/`task` 调整；`schema`/`help` 同步。
- **文档**：`SPEC.md`、`docs/PM-OPERATIONS-HANDBOOK.md`、旧技能目录（已退场）、`docs/templates/`。
- **测试**：`test/` 涉 stage 用例重写 + 新增 version 用例。

## 9. 验证方式

- **走通完整流程**：新建版本（`--description` 必填，写清目标/范围/验收口径）→ 版本下建里程碑（带预期结果与范围/可验收的预期交付物，`--criteria` 验收标准建议填写，验证门槛）→ 里程碑下建任务（临时想法/需求/创意先用 `ptask create --title "..."` 放进 `default` 需求池，不归属任何版本、不计入版本进度/版本清空；版本迭代时用 `ptask update T-xxxx --milestone <M-xxxx>` 选择性认领进当前版本里程碑并推进，明确属于当前版本的新工作可直接挂当前版本里程碑）→ 任务 `start`/`done` → 版本进度汇总 → 对照预期目标写实际结果并定稿版本说明 → 发版（`doneVersion` = 版本 code）。
- **回归**：`node --test` 全绿；`ptask doctor` 通过；`ptask closeout` 干净；进度页/详情页正常显示 版本-里程碑-任务（无阶段）。
- **迁移验证**：迁移前后任务数/里程碑数一致、无孤儿任务、派生正确；阶段数据按 §7.1 所选方式处理并可追溯。

## 10. 待确认决策点

1. **迁移方式**：分阶段（推荐，安全可回退）还是一次性？
2. **阶段层数据处理**（§7.1）：丢弃 + 迁移日志（推荐）/ 折叠进里程碑描述 / 保留为标签？
3. **既有里程碑归版本**（§7.2）：默认版本全归（推荐）/ 按规则分组？
4. **编号规则**（§3）：版本 `v0.1.0/v0.2.0`（现行默认 `v{x.y.z}`，可配置） + 里程碑 `v0.1.0-M1` 后缀 + 任务保留 `T-xxxx`，是否认可？
5. **敏捷机制**（§5）：推荐集是否认可，或要增减？
