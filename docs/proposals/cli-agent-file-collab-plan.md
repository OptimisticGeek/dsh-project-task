---
title: v0.6.0 开发规划草案（CLI/Agent 协同文件更新 + 资料索引 + Token 契约）
summary: 候选版本 v0.6.0 的里程碑/任务/验收草案；确认建版后迁入 docs/ptask/v0.6.0/plan.md 并由 index.md 指针管理。
status: draft
version-target: v0.6.0
updated: 2027-01-02
---

# v0.6.0 开发规划草案（CLI/Agent 协同更新文件）

> 状态：**草案，仅供评估**。不修改 `docs/ptask` 台账，不创建版本 / 里程碑 / 任务 / 里程碑文档。
> 对应设计：`docs/proposals/cli-agent-file-collab.md`（活文档正本，本规划升级时整篇重写该文件，指针不变）。
> 版本号：**v0.6.0**（用户已建议；正式编码仍走 `ptask version suggest` → 用户选定 → `version create` 流程）。
> 归属说明：按命名规则（`docs/proposals/` 文件名禁带版本号），本文已由 `v0.6.0-roadmap-draft.md` 更名为 `cli-agent-file-collab-plan.md`，版本适配写 frontmatter `version-target`。**确认建版后**内容迁入 `docs/ptask/v0.6.0/plan.md`（版本自有资料），由该版本 `index.md` 以指针管理，本文转为 `superseded`。
> 本文使用候选编号 M-A..M-E / D-01..D-18，**不是台账 ID**，避免与现有 M-xxxx / T-xxxx 混淆。

## 0. 与现有台账的关系（需拍板）

- 当前 active 版本 `v0.5.5`：15/15 任务完成，M-0073 / M-0074 / M-0075 / M-0076 已验收；**M-0072 保留 active**，未验收原因是「并发写基准 p95 等待 < 2s」未达（20 写者端到端 p95 ≈ 5.9s，50 写者 ≈ 14.6s）。
- 建议：**不自动关闭或迁移 v0.5.5 / M-0072**；待 v0.6.0 正式创建后由用户决定：
  1. 将 M-0072 的 p95 复验并入 v0.6.0 性能验收（推荐）；或
  2. 以新基准重新验收 M-0072；或
  3. 明确接受粗锁现状并修改该验收标准。
- 新版本创建前不执行任何 `ptask` 写操作；本草案确认后再逐项落账。

## 1. 版本目标 / 范围 / 验收口径（草案）

**目标**：把 ptask 从「CLI 持项目级粗锁统一写文件」升级为「Skills + 模板直写单实体文件 + CLI 二次校验/封存 + 生命周期 CLI 兜底 + 索引异步只读派生」，并建立「版本 index.md 资源指针 + /docs 分类 + Token 读取契约」的资料与上下文管理体系，消除不同任务互相排队、方案副本漂移与非必要 Token 消耗。

**范围**：
- 写路径：任务 / 里程碑 / 版本单文件内容直写；任务生命周期与跨文件操作保留 CLI。
- 校验：新增 `ptask validate`（L1–L3 + index.md 指针检查）与 `ptask file lock/commit/abort`（单文件租约 + 校验封存）。
- 同步：写文件路径去索引锁/去同步刷新；索引单写者异步增量；坏文档显式化。
- 并发：ID 号段租约、单文件租约 + revision CAS、全局操作锁 + journal 仅用于全局/跨文件变更。
- 资料：`docs/ptask/{version}/index.md` 指针机制、`docs/proposals/` 分类（可选 `docs/reports/`）、方案单一正本与升级规则。
- Token：读取契约写入 SKILL/ops-practice；CLI 输出预算规则；index.md 作为开工默认入口。
- 文档：模板目录、`SKILL.md` 与 `ops-practice.md` 更新、并发验收脚本升级。

**验收口径（Version 级）**：
1. 写任务文件不再获取项目级写锁；不同实体并发写互不排队（测试断言锁文件/路径）。
2. 20/50 并发写者零丢失更新；20 写者端到端 p95 ≤ 2s、50 写者 ≤ 5s（目标值待最终确认）。
3. 同实体并发写零覆盖（租约/revision CAS 生效），冲突返回结构化 `CONFLICT`（retryable/retryAfterMs/holder/revision）。
4. 非法/格式错误文档 100% 被 `validate` / `doctor` / `status` 显式检出，不进入统计、不静默消失。
5. 索引锁持有或索引损坏不影响写与读；重建索引后与 Markdown 完全一致。
6. 崩溃/半写/持锁进程被杀后无残留锁、无半截正式文件，可自动或 `doctor --repair` 幂等恢复。
7. 资料索引：每个 active 版本有 `index.md`；指针 100% 有效（doctor 对账零失效）；同一方案全项目仅一份生效正本；方案升级不产生版本副本。
8. Token 契约：SKILL/ops-practice 固化"index.md 先行、定向读取、输出预算、证据写路径"；技能与文档测试通过。
9. 全量非浏览器测试 100% 通过；新增测试覆盖直写、校验、冲突、崩溃恢复、并发基准与指针完整性；模板与 codec 漂移测试通过。

## 2. 里程碑划分（草案）

### M-A 索引解耦与校验底座（P0）
- 目标：写路径从索引中解耦；建立模板与二次校验基础能力；坏文档不再静默。
- 交付物：无索引参与的写路径、单写者索引器与异步队列、`ptask validate`、模板目录与漂移测试、invalid 显式化。
- 验收标准：
  - 持 `_index/hot.sqlite.lock` 或删除/损坏 `hot.sqlite` 时，写任务与读命令仍成功；
  - 写文件成功不等待任何索引锁（测试断言）；
  - 坏 YAML/缺字段/路径 id 不一致文档 100% 被检出并上报；
  - 模板可被 `codec.js` 解析且往返一致。

### M-B 模板直写与单文件租约（P0）
- 目标：任务内容可由 Agent 按模板直写，CLI 二次校验并封存系统字段；同文件并发安全。
- 交付物：`ptask file lock/commit/abort`、`ptask seal`（可选路径）、`ptask validate --changed/--fix`、ID 号段租约、任务直写试点、Skills 文档。
- 验收标准：
  - 取租约 → 直写内容 → `file commit` 校验封存闭环可用；禁止字段被改时拒绝封存；
  - 同任务并发写零覆盖、零丢失；不同任务不共享锁文件；
  - 新任务 ID 并发创建唯一、无撞号；号段领用不阻塞单文件写；
  - 模板/SKILL 更新通过 skills/doc 测试。

### M-C 全局操作锁与事务收口（P1）
- 目标：把粗锁收窄到只服务项目级/跨文件操作；复合操作可恢复。
- 交付物：生命周期动作改单实体租约、跨里程碑移动与归档的 journal 事务、版本收口/强制逃生门改全局锁 + 审计保持、锁顺序断言测试。
- 验收标准：
  - 单任务写路径不出现 `_meta/global.lock`（测试断言）；
  - 移动/版本 release/archive/force 在中断后可幂等重试或回滚，无半迁移；
  - 锁顺序固定为「全局锁 → 实体租约（按 ID 排序）」，索引锁不嵌套于写路径；无死锁测试；
  - 版本门槛终端错误与 `--force --reason` 逃生门/审计行为保持兼容。

### M-D 并发验收与性能门槛（P1/P2）
- 目标：用可重复的量化验收证明新模型达标，并补齐回归保护。
- 交付物：升级 `tools/concurrency-acceptance.mjs`（不同任务直写并行度、同文件冲突、坏文档注入、崩溃恢复、索引滞后/损坏、全量对照）、全量回归、文档/README/CLI help 同步。
- 验收标准：
  - 20/50 写者零丢失更新；20 写者 p95 ≤ 2s、50 写者 ≤ 5s（待确认）；
  - 同任务并发冲突可解释可重试，无覆盖；
  - 坏文档/索引损坏/崩溃恢复场景全部 PASS；
  - 全量非浏览器测试 100% 通过并留证。

### M-E 版本资料索引与 Token 契约（P1，新增）
- 目标：建立 `docs/ptask/{version}/index.md` 指针机制与 `/docs` 分类，落地 Token 读取契约；方案单一正本、升级不漂移、开工上下文最小化。
- 交付物：index.md 脚手架与模板、validate/doctor 指针对账、`docs/proposals/` 分类迁移、SKILL/ops-practice 读取契约与证据写法、（可选）`docs/reports/` 启用。
- 验收标准：
  - `version create` 生成 index.md 骨架；`classifyPath/codec` 显式忽略 index.md（专项测试防误解析）；
  - 指针完整性：validate/doctor 检查路径存在/可解析/无重复/状态合法，失效指针显式报错；
  - 方案升级演练：整篇重写活文档后，各版本指针仍读到最新（无副本、无旧版读取）；
  - 读取契约进入 SKILL/ops-practice 并通过技能/文档测试；
  - 开工默认上下文 = 一页 index.md + 按需指针（人工抽查 + 技能断言）。

## 3. 任务草案（18 项）

| 候选ID | 里程碑 | 优先级 | 标题 | 范围 / 验收要点 | 涉及文件 |
|---|---|---|---|---|---|
| D-01 | M-A | P0 | 写文件路径移除索引锁与同步刷新 | 写成功即返回；索引更新入队异步；持索引锁/损坏时写成功测试 | `lib/ledger/file-ledger.js`、`lib/index/sync.js` |
| D-02 | M-A | P0 | 单写者索引器与增量事件队列 | watcher 独占 `hot.sqlite.lock`；事件队列有界、可恢复；滞后可观测 | `lib/index/sync.js`、`lib/daemon/worker.mjs`、`lib/cli/index.mjs`（内部） |
| D-03 | M-A | P0 | 坏文档显式化与 lint 入口 | invalid 文档在 validate/doctor/status 显式上报；读命令提示；不静默跳过 | `lib/ledger/file-ledger.js`、`lib/cli/doctor.mjs` |
| D-04 | M-A | P1 | 模板体系与 codec 漂移测试 | `references/templates/*.md`（含 index.md 模板）；模板解析+往返一致；字段/枚举变更同步测试 | `skills/ptask-workflow/references/templates/`、`test/` |
| D-05 | M-A | P0 | `ptask validate`（L1–L3） | `[path...] [--changed] [--json] [--fix]`；逐条错误含文件/行；退出码契约 | `lib/cli/catalog.mjs`、新增 validate 模块、`lib/docs/codec.js` |
| D-06 | M-B | P0 | 实体短租约 `file lock/commit/abort` | 单文件租约（TTL/token/PID/心跳）；commit 校验基线 revision+租约归属后封存 `revision/updatedAt`；拒绝非法修改 | `lib/lock.js`、新增 file 命令模块、`lib/ledger/file-ledger.js` |
| D-07 | M-B | P0 | ID 号段租约 | `_meta/id-leases.json` + 短锁分配 T 号段；ID 永不复用；并发创建唯一 | `lib/ledger/file-ledger.js`、`lib/index/sync.js` |
| D-08 | M-B | P0 | 任务直写试点（create/note/update 内容字段） | Skill 模板直写闭环；CLI 旧路径保留对照；禁止字段拒绝；与生命周期 CLI 协作 | `skills/ptask-workflow/SKILL.md`、`ops-practice.md`、`lib/cli/task.mjs` |
| D-09 | M-B | P1 | `ptask seal` 单写者乐观封存（可选） | 基线 revision 校验后封存；冲突返回当前 revision/hash | `lib/lock.js`、`lib/cli/` |
| D-10 | M-C | P0 | 生命周期动作改单实体租约 | start/complete/block/release/handoff/takeover 只锁目标实体；不取全局锁（移动/归档除外） | `lib/service.js`、`lib/ledger/file-ledger.js` |
| D-11 | M-C | P0 | 跨里程碑移动/归档 journal 事务 | 全局操作锁 + `_meta/journal/`；幂等重试/回滚；无半迁移 | `lib/ledger/file-ledger.js`、`lib/service.js` |
| D-12 | M-C | P1 | 版本收口/强制逃生门接入全局锁 + 审计保持 | release/archive/--force 仅全局操作；force-closeouts 审计兼容；锁顺序测试 | `lib/service.js`、`lib/org.js`、`lib/cli/org.mjs` |
| D-13 | M-D | P0 | 并发验收套件升级 | 新增不同任务并行度、同文件冲突、坏文档注入、索引滞后/损坏、崩溃恢复场景与量化报告 | `tools/concurrency-acceptance.mjs`、`test/` |
| D-14 | M-D | P1 | 全量回归与文档收口 | README/CLI help/方案落地状态同步；全量非浏览器测试通过并留证 | `docs/`、`README.md`、全量测试 |
| D-15 | M-E | P0 | index.md 脚手架与解析隔离 | `version create` 生成骨架；`classifyPath/codec/enumerateDocFiles` 显式忽略 index.md；防误解析专项测试 | `lib/docs/layout.js`、`lib/docs/codec.js`、`lib/index/build.js`、`lib/cli/org.mjs` |
| D-16 | M-E | P0 | 指针校验与 doctor 对账 | validate/doctor 检查指针存在/可解析/无重复/状态合法；失效显式报错；superseded 规则 | `lib/cli/doctor.mjs`、validate 模块、`docs/proposals/` |
| D-17 | M-E | P0 | docs 分类落地与存量迁移清单 | `docs/proposals/` 启用并迁入本方案两份活文档；存量散文件迁移清单逐项确认（不强制大批量迁移）；可选 `docs/reports/` | `docs/proposals/`、`docs/` 根散文件 |
| D-18 | M-E | P1 | Token 读取契约与文档管理规约写入技能 | SKILL/ops-practice 固化 index.md 先行、定向读取、输出预算、证据写路径；新增 `references/docs-management.md`（/docs 分类命名、index.md 职责、升级/废弃流程、CLI 结合点）；技能/文档测试同步 | `skills/ptask-workflow/SKILL.md`、`ops-practice.md`、`references/docs-management.md`、`test/` |

## 4. 里程碑验收证据建议（草案）

- M-A：测试断言写路径不触碰 `_index/hot.sqlite.lock`；在持索引锁/删除索引库条件下写读成功记录；坏文档夹具检出率 100%；模板与 codec 漂移测试通过。
- M-B：租约冲突与 commit 校验用例通过；并发创建 ID 唯一性数据；直写闭环演示（模板 → lock → 写 → commit → 读回一致）；Skills 文档与技能测试通过。
- M-C：锁顺序/无死锁测试；中断移动/归档后的幂等恢复用例；版本 release/archive/--force 原回归保持全绿。
- M-D：`concurrency-acceptance` 新报告（含 20/50 写者 p95 与零丢失更新）；坏文档/索引/崩溃场景 PASS；`npm run test:full` 通过日志路径与耗时。
- M-E：index.md 生成与防误解析测试；指针完整性对账报告（失效=0）；方案升级演练记录（重写活文档后指针仍最新、无副本）；读取契约技能断言通过。

## 5. 开放问题（确认后才能建正式台账）

1. 是否同意「同实体并发必须经单文件短租约；不允许无租约覆盖直写」？
2. `file commit` 是否默认用 codec 规范化 frontmatter 重写（建议：是，语义不变，只规范格式）？
3. 性能目标数值：20 写者 p95 ≤ 2s、50 写者 ≤ 5s 是否接受？
4. 直写路径的审计历史是否接受「daemon 哈希对比 + `_meta/events.jsonl` + git diff」替代现有逐动作 history？
5. M-0072 的 p95 遗留如何处置（并入 v0.6.0 验收 / 重新验收 / 改标准）？
6. index.md 机制确认：指针条目只存路径+状态+说明（不存哈希/快照）；`version create` 自动生成骨架；`classifyPath/codec` 显式忽略 index.md——是否同意？
7. `/docs` 分类确认：新增 `docs/proposals/`（本轮两份活文档已迁入）；`docs/reports/` 是否启用；存量 docs 根目录散文件是否按清单逐步迁移？
8. 命名规则确认：活文档（proposals）文件名禁带版本号、原地升级；版本号只出现在目录名/快照名；版本规划确认建版后迁 `docs/ptask/{version}/plan.md`——是否同意？
9. 确认以上后执行：`ptask version suggest` → 用户选定版本号 → `version create`（生成 index.md 骨架）→ `milestone create`（M-A..M-E）→ `task create`（D-01..D-18）。
