---
title: CLI 与 Agent 协同更新文件方案（v0.6.0）
summary: 任务文件模板直写+CLI 二次校验/封存、锁粗细分层、index.md 版本资源指针与 /docs 分类、Token 读取契约。
status: draft
version-target: v0.6.0
updated: 2027-01-02
---

# 方案：CLI 与 Agent 协同更新文件（v0.6.0 评估稿）

> 状态：**待评估提案**，不改变现行 v0.5.5 行为与台账状态；本文件为**活文档正本**（单一副本，升级整篇重写，路径不变），各版本 `index.md` 以指针方式引用。
> 范围：`docs/ptask/**` 文件写入、二次校验、锁策略、字段分工、联动同步、版本资料索引（index.md 指针）、/docs 分类与 Token 读取契约。
> 相关实现：`lib/ledger/file-ledger.js`、`lib/index/sync.js`、`lib/lock.js`、`lib/docs/codec.js`、`lib/service.js`、`lib/cli/catalog.mjs`、`skills/ptask-workflow/`。

## 1. 背景与问题

v0.5.5 解决了锁死锁、心跳回收与 daemon 风暴，但写路径仍有三处结构性瓶颈（实测）：

1. **项目级粗锁串行化所有写**：`docs/ptask/.ptask-write.lock` 覆盖任务、里程碑、版本的任何写操作，不同任务也互相排队；20/50 并发写者端到端 p95 为 5.9s / 14.6s，锁平均持有约 160ms/op。
2. **写放大**：每次写都全量读 Markdown → 派生校验 → 写回变更文件 → 在写锁内同步刷新 `_index/hot.sqlite`；索引被耦合进写路径。
3. **全局 ID 分配**：新任务 ID 依赖全项目扫描最大 `T-xxxx + 1`，天然要求全局串行。

v0.6.0 新增两类问题：

4. **Token 消耗过大**：Agent 开工缺少"目录页"，容易全量扫描/整读 docs/ 大文件与长 CLI 输出；方案资料散放导致重复读取、读到旧方案。
5. **资料管理无序**：方案、规划、验收证据散在 docs/ 根目录与 .tmp；版本之间重复维护方案副本，升级后各版本读到旧版内容。

## 2. 目标与非目标

### 目标
- 任务 / 里程碑 / 版本**单实体文件**可并行直写；写一个任务不再阻塞另一个任务的写入。
- 明确字段归属：Agent 写内容，CLI 维护系统字段与状态迁移；CLI 对 Agent 修改后的文件做二次校验，保证格式与不变量正确。
- 粗粒度锁只用于项目级/跨文件全局变更与索引构建，不再出现在单任务写路径。
- 写文件不依赖索引锁；索引只读派生、异步增量、损坏可重建。
- **版本资料单一正本 + index.md 指针**：方案类文档在 `docs/` 下分类存放、只维护一份，各版本通过 `docs/ptask/{version}/index.md` 指向最新，升级不产生版本副本、不读到旧方案。
- **Token 读取契约**：开工默认只读一页 index.md，按指针按需读取；CLI 输出与证据写回遵守预算规则。
- 并发与崩溃下数据一致、无丢失更新、无静默丢文档。

### 非目标
- 不改变 Markdown 即事实源与现有实体语义（schema 仍为 `ptask/v1`）。
- 不实现同文件多写者的自动内容合并（同文件并发以短租约串行，冲突可解释）。
- 不删掉生命周期 CLI（`start/complete/block/accept/release` 等仍由 CLI 维护状态机与证据门禁）。
- 不引入未确认的重机制：不做双链/wiki、不做目录树自动生成、不做指针内容快照/哈希指纹、不大规模迁移存量散文件（迁移清单单独确认）。

## 3. 设计原则

1. **文件即接口**：`docs/ptask/**` Markdown 是唯一事实源；SQLite 只是可重建缓存。
2. **单实体自治**：一个任务/里程碑/版本文件独立可写；跨文件关系靠路径与派生计算表达，不写冗余聚合字段。
3. **意图与确定性分离**：Agent 写语义内容；ID、时间戳、revision、会话、状态迁移、归档标记等确定性字段由 CLI 封存/生成。
4. **写不碰索引**：写文件成功即成功；索引由单写者后台追平，写入路径永不参与索引锁竞争。
5. **锁按作用域分层**：实体级短租约 → 全局操作锁（罕见）→ 索引单写者锁；禁止反向嵌套，锁等待全异步、可超时、可回收。
6. **资料单一正本 + 指针索引**：跨版本方案只维护一份活文档；版本 index.md 只存"路径 + 状态 + 一句话说明"的指针，不存内容副本。
7. **按需读取**：index.md 是 Agent 的默认入口（一页），任何更深读取都必须有指针理由。

## 4. 架构总览

```
Agent（Skills + 模板）
   │  0) 读 docs/ptask/{version}/index.md（默认唯一入口，一页）
   │  1) ptask file lock <id>            → 取实体短租约（per-file lease）
   │  2) 读当前文件 + 模板，改内容字段/正文，原子写（temp + rename）
   │  3) ptask file commit <id> --token   → CLI 二次校验 L1–L3 + 封存 revision/updatedAt + 释放租约
   ▼
docs/ptask/** （事实源：版本 / 里程碑 / 任务 Markdown + index.md 资源索引 + _meta 审计/租约）
   │  FS watcher（250ms 防抖）+ git diff + stat reconcile
   ▼
_index/hot.sqlite （单写者索引器维护；损坏可全量重建；不阻塞读写）
   ▼
读命令（无锁直读 Markdown） / 进度页与详情页投影
```

- **生命周期与复合操作**仍走 CLI：`task start/complete/block/takeover/...`、`milestone update --status done`、`version release/archive`（含 `--force` 逃生门）、任务跨里程碑移动、批量归档、`migrate/init`。这些操作只改目标实体文件，必要时持全局操作锁 + 事务日志，不再全量重写整板、不再同步刷新索引。
- **纯查询**保持无锁直读 Markdown，不依赖索引是否最新。

## 5. 文件与字段分工矩阵

> 字段名与 `lib/docs/codec.js` / `lib/model.js` 保持一致；`schema/kind` 固定值由模板提供，CLI 校验。

### 5.1 任务文件 `<version>/<M-xxxx>/<T-xxxx>.md`

| 字段 / 内容 | 归属 | 规则 |
|---|---|---|
| 文件路径、`milestoneCode` | CLI | `milestoneCode` 由路径派生，**永不写入 frontmatter**；移动任务必须走 CLI（文件移动） |
| `schema`, `kind`, `id` | CLI | 模板固定生成；禁止改；校验路径身份与 id 一致 |
| `title`、正文 Markdown（最终结果/进度说明/证据描述文本）、`priority`、`context`（goal/progress/decision/openLoops/handoff）、`dependsOn`、`parentId`、`preconditions`、`resources`、`causes` | **Agent**（内容字段） | Agent 用模板直写；CLI 校验 L1–L3；禁止改系统字段 |
| `status`、`holder`、`holderSession`、`claimedBy`、`claimedAt`、`statusChangedAt`、`doneBy`、`doneAt`、`doneVersion`、`doneVersionSource`、`doneEvidence`（内容由 Agent 提供）、`releasedBy`、`archived`、`archivedAt`、`archivedBy`、`archiveExempt`、`createdBy`、`createdSession` | CLI | 仅生命周期动作写入；Agent 直写这些字段视为非法修改 |
| `createdAt`、`updatedAt`、`revision` | CLI | 创建时生成；每次 commit/动作封存时递增 `revision`、更新 `updatedAt` |
| 派生状态：有效状态 `effectiveStatus`、阻塞派生、计数、可开工判定、父/子关系校验结果 | 读时/索引计算 | 不落盘 |

### 5.2 里程碑文件 `<version>/<M-xxxx>/info.md`

| 字段 | 归属 | 规则 |
|---|---|---|
| 路径、`versionCode` | CLI | 由目录归属派生，不写入 frontmatter |
| `name`、`description`（目标）、`deliverable`（交付物）、`acceptanceCriteria`、`dependsOnMilestone`、`acceptMode`、`reason`、正文 | **Agent / 负责人** | 内容直写，CLI 校验格式与引用 |
| `doneEvidence`、`signOff` | Agent 提供内容 → CLI 记录 | 通过 `milestone update --status done` 写入 |
| `schema/kind/id/order/versionSeq/status/acceptedAt/acceptedBy/createdAt/updatedAt/revision` | CLI | CLI 维护；`order/versionSeq` 创建时分配 |

### 5.3 版本文件 `<version>/info.md`

| 字段 | 归属 | 规则 |
|---|---|---|
| `name`、`description`（目标/范围/验收口径） | Agent / 负责人 | 内容直写；变更需符合版本约束 |
| `code` | CLI（需用户确认编码） | 目录名与 `id/code` 一致；禁止自动生成 |
| `status`、`order`、`activatedAt`、`releasedAt`、`createdAt`、`updatedAt`、`revision` | CLI | 仅 `version update/activate/release/archive` 维护；单 active 不变量校验 |

### 5.4 版本资源索引 `docs/ptask/{version}/index.md`（新增，v0.6.0）

| 内容 | 归属 | 规则 |
|---|---|---|
| 资源指针条目（路径 + 类型 + 状态 + 一句话说明 + 更新日期） | **Agent / 负责人**（内容） | 只存指针与元信息，**不存内容副本、不存哈希**（避免指针自身过期） |
| 文件存在性与引用完整性 | CLI 校验 | `validate`/`doctor` 检查指针路径存在、可解析、无重复、指向 `docs/` 或本版本目录内 |
| 脚手架 | CLI | `ptask version create` 时生成空骨架（方案/规划/验收证据三个分区） |

**实现注意（防止被实体解析误伤）**：`classifyPath` / `enumerateDocFiles` / `codec` 必须显式忽略 `index.md`（不作为 version/milestone/task 实体解码）；`version notes/compile`、里程碑文档归档不得覆盖或吞并它；索引构建跳过该文件（由 `validate`/`doctor` 负责其引用检查）。

### 5.5 仅 CLI / 系统可写的文件

`_meta/id-leases.json`、`_meta/force-closeouts.json`、`_meta/global.lock`、`_meta/locks/**`、`_meta/journal/**`、`_meta/events.jsonl`（建议新增审计流）、`_index/**`（`hot.sqlite`、`hot.sqlite.lock`、索引状态）、`docs/ptask/.local-project.json`、`~/.config/ptask/**`。

## 6. Agent 直写与 CLI 二次校验协议

### 6.1 模板体系
- 模板位置：`skills/ptask-workflow/references/templates/{task,milestone,version,index}.md`；内容由维护脚本从 `codec.js` 字段集生成或由测试保证**模板可被 codec 解析且往返一致**（防漂移）；`index.md` 模板为指针条目骨架。
- 模板包含：frontmatter 必填字段骨架、允许 Agent 修改的字段清单、正文结构建议、禁止修改字段清单。
- 模板与校验同源：任何字段/枚举变更必须先改 codec + 模板 + 测试。

### 6.2 单文件写入流程（推荐路径：短租约 + 直写 + commit）
1. **取租约**：`ptask file lock <id> [--ttl 30000] --json` → 返回 `{ token, entity, revision, sha256, expiresAt }`，在 `_meta/locks/<id>.lock` 建租约（单文件级，不取项目锁）。
2. **Agent 写文件**：读取当前文件与模板，只改允许字段/正文，**不动系统字段**；原子替换：同目录写 `.tmp-<pid>-<rand>` → `rename`（Windows 遇 `EPERM/EBUSY/EACCES` 做有限退避重试）。
3. **CLI 二次校验 + 封存**：`ptask file commit <id> --token <tok> --json`
   - 校验租约归属（token/pid）与文件当前 `revision` 仍等于取租约时的基线；
   - 执行 L1 格式 → L2 引用 → L3 状态机校验；
   - 通过：用 codec 规范化 frontmatter（不改变语义）+ 写回 `revision+1`、`updatedAt`，原子替换，释放租约，入队索引刷新，返回 `{ok:true, revision}`；
   - 不通过：返回结构化错误列表，**不封存**，租约按 `--keep-lock` 或 TTL 自动释放；Agent 修复后重试或 `--abort` 放弃。
4. **只读预检**：`ptask validate <path> [--json]` 可随时单独跑（不取锁、不写文件），用于写前/写后快速检查。
5. **兼容乐观路径**：`ptask seal <path> --base-revision N --json` 用于单写者场景（如 CLI 外部工具串行写）：校验通过后只更新 `revision/updatedAt`。**同文件多写者禁止省略租约**，否则 OS 级覆盖无法防。

> 说明：租约只锁单个实体文件（毫秒到秒级），不同任务/里程碑/版本使用不同租约文件，天然并行；它不是项目级粗锁。`index.md` 与方案/规划等非实体资料文档按**单写者约定**维护（负责人或当值 Agent），不参与实体租约机制（避免过度设计；若未来需要并发编辑再评估）。

### 6.3 校验分层（CLI 统一实现）
| 层 | 内容 | 失败处理 |
|---|---|---|
| L1 格式 | YAML 子集可解析、必填字段、枚举/类型、`schema/kind/id` 与路径身份一致、`milestoneCode` 等禁写字段未出现、正文规则（如 `notes` 只能正文）、frontmatter 不得夹带 CLI 系统字段的非法修改 | 拒绝封存；`--fix` 可做纯格式规范化（引号/缩进/字段顺序），不猜语义 |
| L2 引用 | 所属版本/里程碑目录存在且有效、`dependsOn/parentId/causes/resources` 引用存在、无环、ID 全局唯一、`versionCode` 与目录一致；**index.md 指针路径存在、可解析、无重复** | 拒绝封存；给出可修复提示 |
| L3 状态机 | 状态迁移合法、证据门禁、holder/session 归属、验收签收条件、`revision` 单调 | 拒绝封存；CLI 生命周期动作仍强制执行 |
| L4 项目不变量 | 单一 active 版本、里程碑归属、版本收口门槛（允许 `--force --reason` 并记审计）、重复文档冲突 | 由 `doctor`/`validate --changed`/全局操作检查；不满足时显式报错 |

### 6.4 坏文档显式化
- 任何 L1 失败文件进入 invalid 列表：`ptask validate --changed`、`ptask status`（stderr 警告或 JSON `invalidDocs`）、`ptask doctor` 均可见，**不得静默从读取结果消失**。
- 索引对 invalid 文档只记录 `sync_errors`，不进入摘要统计；读取命令遇到 invalid 文档在输出附带提示。
- 修复方式：改文件后重新 `validate`；管理器可用 `doctor --repair` 做格式规范化与索引重建。

## 7. 锁策略与冲突处理

### 7.1 锁清单（按粒度分层）
| 锁 | 路径 | 作用域 | 使用场景 | 持有时间 / 回收 |
|---|---|---|---|---|
| 实体短租约 | `_meta/locks/<entityId>.lock` | 单文件 | Agent 直写 / CLI 生命周期动作 / `file commit` | 默认 TTL 30s，可续租；PID 死亡、心跳超时、TTL 到期可回收；释放校验 token |
| ID 分配短锁 / 号段 | `_meta/id-alloc.lock` + `_meta/id-leases.json` | 项目级但极短 | 领取 `T-xxxx` 号段（一次 N 个）；里程碑 `M-xxxx` 序号分配 | 毫秒级；号段按会话发放，ID 永不复用；崩溃最多浪费号段不撞号 |
| 全局操作锁 | `_meta/global.lock` | 项目级 | 版本 `release/archive/--force`、任务跨里程碑移动、批量归档、`migrate/init`、强制收口 | 异步退避，超时 8–15s；token 校验；配合 `_meta/journal/*.json` 事务日志 |
| 索引单写者锁 | `_index/hot.sqlite.lock` | 项目级（仅索引器） | daemon watcher / 手动重建互斥 | 读写路径**不取**；索引损坏/滞后只影响进度页缓存，可用重建恢复 |
| 配置文件锁 | `~/.config/ptask/config.json.lock` | 本机 | 详情登记/全局配置 | 现有实现不变 |
| daemon 启动锁 | `~/.config/ptask/daemon/start.lock` | 本机运行目录 | single-flight 启动 | 现有实现不变 |

### 7.2 锁顺序与死锁排除
严格分层：**全局操作锁 → 实体租约（多实体按 ID 排序）→ 文件读写**；**索引锁永远不嵌套在任何写路径中**（索引器独立异步执行）；读取不取任何写锁。禁止持有实体租约时再去取全局锁，反向嵌套直接视为实现缺陷并由测试断言拦截。

### 7.3 冲突处理
- 同实体并发：后到者 `file lock` 或 `file commit` 得到结构化 `CONFLICT`：`{ retryable:true, retryAfterMs, holder:{pid,session,entity}, expiresAt, hint }`；CLI 自动最多重试 2 次（按 `retryAfterMs`），仍失败即上报，禁止手写重试循环。
- 乐观冲突：`file commit` 发现 `revision` 与基线不一致 → `CONFLICT` 附当前 `revision/sha256`，Agent 需重新读取并重新应用改动，不覆盖他人修改。
- 语义/终端冲突：`retryable:false, terminal:true`（如版本收口门槛、证据不足），附 `commands` 逃生门（`--force --reason` 等）。
- 崩溃恢复：原子写保证不出现半截文件（temp 文件不匹配正式命名，可被清理）；租约由 PID 死亡/心跳超时/TTL 回收；复合操作按 journal 状态幂等重试或回滚；`ptask doctor --lock-status/--lock-reset/--repair` 可查看与清理。
- 操作级硬超时：`PTASK_OP_TIMEOUT_MS` 超时自动释放本进程持有的租约/锁并返回 `TIMEOUT`。

## 8. 同步规则（任务文件 / 项目信息 / 联动状态）

1. **路径即关系**：任务 `milestoneCode`、里程碑 `versionCode` 只由目录派生；移动任务 = CLI 持全局操作锁原子移动文件（旧路径删除 + 新路径写入 + 索引失效事件），禁止同时存在两份。
2. **实时一致（写时事务）**：单实体字段、系统封存字段、单文件内引用与格式；跨文件复合操作在全局操作锁 + journal 下完成，保证要么全部生效、要么可按日志恢复到一致态。
3. **最终一致（异步派生）**：`_index/hot.sqlite`、进度/燃尽/统计、里程碑与版本完成度、依赖阻塞派生、详情页投影全部异步/读时计算；不写回 N 个实体文件，避免联动写放大。
4. **联动状态不落盘**：里程碑/版本的任务计数与完成度、版本可发布度、blocker 派生均不写入 frontmatter；版本 `status/releasedAt` 仅在状态迁移时由 CLI 改一个文件（+ 归档里程碑文档的受控复合操作）。
5. **归档/删除**：Agent 不得直接删除或搬移任务文件；归档与删除走 CLI（写归档标记/审核审计），避免引用悬空；`doctor` 定期对账路径/id/引用/重复。
6. **索引同步**：单写者 watcher 基于 FS 事件（250ms 防抖）+ git diff + stat reconcile 增量更新；索引失败只记录错误并可由重建恢复；写文件成功不等待索引；`index status`/`doctor` 暴露滞后与错误数；读取仍以 Markdown 直读为准。
7. **index.md 与活文档的同步**：被指向的方案/规划升级时**整篇重写活文档本身**（路径不变）；index.md 仅在条目的状态/说明变化时更新对应一行；发版时 index.md 随版本目录自然冻结，后续版本 index.md 重新指向同一活文档——**不存在每版本复制方案**。

## 9. 版本资料索引：index.md 指针机制（v0.6.0 新增）

### 9.1 定位与目标路径
- 目标路径：`docs/ptask/{version}/index.md`，由 `ptask version create` 脚手架生成空骨架。
- 定位：**该版本的资源索引 / 对象指针页**，不是实体文档、不是里程碑版本文档、不是版本说明；Agent 开工时的默认第一入口。
- 解决的问题：方案/规划/证据散放、每版本复制方案、升级后读到旧方案、Agent 全量扫描 docs/ 浪费 Token。

### 9.2 指针语义（保持"永远最新"的关键）
- **指针 = 固定路径的活文档**。方案升级 = 整篇重写活文档（路径不变），所有版本的 index.md 指针继续有效，读到的一定是最新内容。
- 条目只记录：`指针路径（相对 docs/）+ 类型 + 状态 + 一句话说明 + 更新日期`；**不复制内容、不存哈希/时间戳指纹**（哈希会让指针自己变旧，正是要避免的机制）。
- 被替代的方案不删文件：旧文件状态改为 `superseded`（正文首行注明替代者路径），index.md 条目更新指向新路径；保留审计线索，指针不悬空。
- 单一正本原则：同一方案在任何时刻只有一份"当前生效"副本；发现多份生效副本视为缺陷（doctor 对账）。
- **文档分两类，升级策略不同**：
  - **活文档（跨版本方案/设计）**：文件名**永不带版本号**，持续原地整篇重写升级；
  - **冻结快照（版本产物）**：文件名/目录带版本号（`docs/versions/`、`docs/ptask/{version}/` 收口后、`docs/reports/{version}/`），写入后**只读**，要改就出新版本快照。
- **"读到正确版本"的保证**：Agent 开工先 `ptask status` 定位当前 active 版本 → 只读**该版本**的 index.md；跨版本指针指向无版本号活文档（读到即最新正本）；版本自有指针（如 `plan.md`）只存在于当前版本目录，历史版本目录随收口冻结、物理隔离；若某版本必须固定历史版方案（审计/复现），由收口流程生成快照、条目 `status: frozen` 指向快照路径——默认工作指针永远指向活文档。

### 9.3 条目结构（模板骨架）
```markdown
# v0.6.0 资源索引

## 方案与设计（docs/proposals/ 活文档指针）
| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |
|---|---|---|---|---|---|
| CLI/Agent 协同更新文件方案 | 方案 | docs/proposals/cli-agent-file-collab.md | draft | 直写+二次校验+锁分层 | 2027-01-02 |

## 开发规划（版本自有）
| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |
|---|---|---|---|---|---|
| v0.6.0 开发规划 | 规划 | plan.md（本版本目录） | draft | 里程碑/任务/验收口径 | 2027-01-02 |

## 验收与证据
| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |
|---|---|---|---|---|---|
（验收报告/基准 JSON/测试证据按文件路径登记，正文证据写路径不贴内容）
```

### 9.4 维护与校验规则
- 新增资源 = index.md 加一行指针；升级资源 = 整篇重写被指活文档（指针不动），必要时同步改该行的状态/说明/日期。
- 指针必须指向：`docs/proposals/**`、本版本目录内文件、或 `docs/reports/**`（若启用）；禁止指向 `_index`、`.tmp`、项目外路径。
- `ptask validate`/`ptask doctor` 检查：指针文件存在、可读、无重复条目、状态合法；失效指针显式报错。
- index.md 由单写者（负责人/当值 Agent）维护，不参与实体状态机与租约；版本收口/发版时随目录冻结。

### 9.5 命名规则与升级/废弃策略（活文档 vs 快照，明确边界）
| 类别 | 路径 / 命名 | 可否继续修改 | 升级方式 |
|---|---|---|---|
| 活文档（跨版本方案/设计） | `docs/proposals/<topic>.md`，**文件名禁带版本号** | ✅ 持续修改 | 原地整篇重写（更新 frontmatter `updated`），指针不变 |
| 版本自有资料 | `docs/ptask/{version}/<name>.md`（`plan.md`/`index.md` 等） | 版本活跃期可改 | 版本收口/发版后冻结，只读 |
| 版本快照 / 发布产物 | `docs/versions/<code>.md`、`<code>_M-xxxx.md` | ❌ 冻结 | 修改只能通过出新版本快照 |
| 量化证据 | `docs/reports/{version}/...`（若启用） | ❌ 只增不改 | — |

升级 / 废弃流程：
1. **小升级**：原地整篇重写活文档，更新 `updated`；所有版本指针自动读到最新，无需改各版本 index.md。
2. **重设计（推倒重来）**：新建活文档（新 topic 名，不带版本号）→ 旧文档一次性写入 `status: superseded` + `superseded-by: <新路径>` + 正文首行提示 → index.md 条目改指新路径 → 此后旧文件**只读**；doctor 把"superseded 后又被修改"报为违规。
3. **版本号命名约束**：版本号只允许出现在目录名（`docs/ptask/{version}/`、`docs/versions/`、`docs/reports/{version}/`）或 frontmatter `version-target`；`docs/proposals/` 文件名禁止 `v\d`（已修正：`v0.6.0-roadmap-draft.md` → `cli-agent-file-collab-plan.md`）。

### 9.6 版本 / 里程碑 / 任务如何经 index.md 索引资源（三层分工）
| 层 | 资源放哪 | 怎么进 index.md | ptask CLI 结合 |
|---|---|---|---|
| 版本 | 方案/规划/验收证据、版本专属资料 | index.md 三分区（方案/规划/证据）逐条指针 | `version create` 生成骨架；`status`/`version list` 暴露当前版本 index.md 路径；`version release/archive` 冻结 |
| 里程碑 | 里程碑版本文档（验收时写）+ 里程碑级证据 | 验收完成后在版本 index.md「验收与证据」区登记路径；里程碑正文不重复存指针 | `milestone update --status done` 提示登记；`version notes/compile` 汇总 |
| 任务 | 任务相关资料在任务文件 `context.resources`（现有机制） | **不进**版本 index.md（防膨胀） | `doctor` 检查 resources 过期引用；详情页展示 |

原则：**index.md 只索引"版本级"资源**；里程碑细节由里程碑版本文档承载；任务细节由任务文件承载——三层各管各的，避免 index.md 膨胀成第二台账。

### 9.7 与 ptask CLI 的结合点
- 入口发现：`ptask status` / `ptask version list` 输出当前版本及其 index.md 路径（Agent 由此定位"读哪份索引"）。
- 脚手架：`ptask version create` 同步生成 `index.md` 骨架（方案/规划/证据三分区）。
- 对账：`ptask validate <path>` / `--changed`、`ptask doctor --validate` 检查实体文档 + index.md 指针（存在/可解析/无重复/状态合法/无 superseded 引用）。
- 冻结：`ptask version release/archive` 冻结版本目录与 index.md，生成 `docs/versions/` 快照。
- 实体写路径（v0.6.0 实现）：`ptask file lock/commit` 仅作用于实体文件；`index.md` 与方案活文档按单写者约定维护，不走租约。

## 10. /docs/ 分类与存放规则（最小新增）

| 目录 | 放什么 | 生命周期 |
|---|---|---|
| `docs/proposals/` | 跨版本方案/设计/评估稿（**活文档正本**，kebab-case 命名，frontmatter：title/summary/status/version-target/updated） | 持续整篇重写升级；被替代标 `superseded` |
| `docs/ptask/{version}/` | 版本自有资料：`info.md`（实体）、`index.md`（资源索引）、`plan.md`（开发规划，确认建版后从 proposals 草案迁入）、里程碑/任务实体文件、版本专属资料 | 随版本创建与收口 |
| `docs/versions/` | 版本说明与里程碑版本文档（发版产物，现状保留） | 发版时写最终态 |
| `docs/reports/`（可选，待确认） | 验收/基准量化报告与证据文件（如 concurrency-acceptance JSON） | 按版本归档，只增不改 |

**归属判据**：跨版本复用 → `docs/proposals/`；单版本专属 → `docs/ptask/{version}/`；发版产物 → `docs/versions/`；量化证据 → `docs/reports/`（若启用）。
**命名规则**：`docs/proposals/` 文件名禁带版本号（版本适配写 frontmatter `version-target`）；版本号只出现在目录名（`docs/ptask/{version}/`、`docs/versions/`、`docs/reports/{version}/`）与快照文件名；活文档升级原地重写，废弃走 `superseded` 流程（见 §9.5）。
**明确不做**：不为存量 docs 根目录散文件做强制大规模迁移（提供迁移清单逐个确认）；不建双链/自动目录树/内容快照机制；`docs/proposals/` 与 `docs/reports/` 不进入实体解析与统计。

## 11. Token 效率与读取契约（v0.6.0 新增）

目标：在不降低质量（校验/证据/验收口径不变）的前提下，消除非必要 Token 消耗。

### 11.1 读取契约（写入 SKILL/ops-practice，Agent 侧）
1. **默认入口只有一页**：开工先读当前版本 `index.md`（≤80 行），再按指针按需读取；**禁止默认全量扫描 docs/**、禁止整读大文件——用 `grep`/行区间定向读。
2. **方案文档自带摘要**：`docs/proposals/**` frontmatter 必须有 `summary`（≤80 字），决定"要不要读全文"只花几十 Token。
3. **CLI 输出预算**：`task list` 默认限量、找任务用 `--query` 不管道过滤；`--json/--full` 只在脚本或详情需要时用；长输出不整段贴回对话。
4. **证据写路径不贴内容**：`doneEvidence`/里程碑证据写"结论 + 文件路径 + 验证命令"，不粘贴大段日志/文件正文；过程日志留在 `docs/reports/` 或测试日志文件。
5. **文档只写最终态**（既有规则）：里程碑/版本说明只在验收/发版时写；进度写回短句。

### 11.2 结构侧（CLI/文档形态，随 v0.6.0 实现）
- index.md 作为"目录页"：替代对 docs/ 树的扫描，单轮开工上下文从"不确定的多文件"收敛为"1–2KB 一页 + 按需指针"。
- `validate --changed` 只输出变更文件的校验结果；`doctor` 输出保持紧凑。
- 方案/规划单一正本：消除"多版本副本导致重复阅读/读到旧版"的 Token 浪费。
- 不做：上下文自动压缩器、token 计量器等新机制（如需要另行立项）。

## 12. CLI 命令面调整（建议）

新增/调整（实现前按 catalog/测试契约落地，旧命令保留兼容）：

| 命令 | 用途 |
|---|---|
| `ptask validate [path...] [--changed] [--json] [--fix]` | 只读校验 L1–L3 + index.md 指针检查；`--fix` 仅做格式规范化；返回逐条问题与文件/行号 |
| `ptask file lock <id> [--ttl <ms>] [--json]` | 获取实体短租约，返回 token/revision/sha256/expiresAt |
| `ptask file commit <id> --token <tok> [--json]` | 校验租约+基线 revision → 二次校验 → 封存 revision/updatedAt → 释放租约 → 入队索引 |
| `ptask file abort <id> --token <tok>` | 放弃修改并释放租约 |
| `ptask seal <path> --base-revision <N>` | 单写者乐观封存（可选路径） |
| `ptask doctor --rebuild-index` / `--validate` | 索引运维与全量文档体检（含 index.md 指针对账；不给写路径依赖） |

保留不变：`task start/complete/block/unblock/release/handoff/takeover/note/update`、`milestone update`、`version release/archive --force --reason`、`doctor --lock-status/--lock-reset/--repair`、读命令零锁直读。`version create` 脚手架生成 `index.md` 骨架（随 D-15 落地）。

## 13. Skills 与模板落地

- 新增 `skills/ptask-workflow/references/templates/`：`task.md`、`milestone.md`、`version.md`、`index.md`（含字段归属说明与示例）。
- 新增 `references/docs-management.md`：/docs 分类与命名规则、index.md 职责与指针语义、升级/废弃流程、版本/里程碑/任务三层资源索引、CLI 结合点、Token 读取契约（已落地，规划中命令显式标注"未实现禁调"）。
- `SKILL.md` 增补规则：**开工先读版本 index.md；改动实体文件必须走「模板 → file lock → 直写内容 → file commit」；禁止手改系统字段；写完必须 validate；冲突按 retryable 处理；生命周期动作走 CLI；证据写路径不贴内容**。
- `references/ops-practice.md` 增补：并发写入规约、租约参数、禁止事项（不直接编辑 `_meta/_index`、不手写 ID/状态迁移）、index.md 维护规则、/docs 存放判据。
- 测试要求：模板可由 codec 解析且 roundtrip 稳定；SKILL 文档长度/清单测试同步更新。

## 14. 分期路线与验收指标

- **P0 索引解耦与校验底座**：写路径不再取索引锁/同步刷索引；新增 `ptask validate` 与模板；坏文档显式化。验收：持索引锁/索引损坏时写仍成功；非法文档 100% 被检出并上报，不静默消失。
- **P1 单文件直写试点**：ID 号段租约；`file lock/commit` 与单文件租约；`task note/update/create` 支持模板直写，CLI 旧路径保留对照。验收：20/50 并发写不同任务零丢失更新；不同任务端到端 p95 达到新目标（建议 20 写者 p95 ≤ 2s，并作为 M-0072 遗留项复验）；同任务并发零覆盖、冲突可解释。
- **P1.5 资料索引与 Token 契约**：`version create` 生成 index.md 骨架；指针校验进入 validate/doctor；`docs/proposals/` 建目录并迁入本方案两份活文档；SKILL/ops-practice 写入读取契约。验收：指针 100% 有效（doctor 对账为零失效）；开工默认读取 ≤ 一页 index.md；同一方案全项目仅一份生效正本。
- **P2 全局操作收口**：生命周期动作与跨里程碑移动/版本收口改用全局锁 + journal；索引单写者；崩溃恢复与 `doctor --repair` 幂等。验收：杀进程/半写/持锁崩溃后无残留锁、无半截文档、可自动恢复；全量非浏览器测试 100% 通过。

## 15. 风险与待决策项

1. **Agent 写坏 YAML**：模板最小化 + `validate` 强制步骤 + invalid 显式报警；`--fix` 不猜语义。
2. **状态机绕过**：直写无法物理阻止写 `status` 等字段，只能靠 commit 校验拒绝 + doctor 标红；关键状态仍必须走 CLI 动作。
3. **审计历史**：直写丢失现有逐动作 history 事件流；建议新增 `_meta/events.jsonl`（daemon 对比前后哈希记录 actor/session/diff 摘要）或依赖 git diff 审计，需拍板。
4. **Windows 文件共享冲突**：原子替换/租约释放需保留 EPERM/EBUSY 重试；验收包含 Windows 并发用例。
5. **过渡兼容**：现有 494 个测试与旧 CLI 入口保持绿灯；先灰度直写路径再切默认，旧写锁仅保留给全局操作。
6. **index.md 被实体解析误伤**：`classifyPath`/`enumerateDocFiles`/`codec` 必须显式忽略 `index.md`，里程碑文档归档与 `version notes/compile` 不得覆盖；需专项测试。
7. **待确认清单**：
   - 同实体并发必须经单文件短租约（取消纯直写同文件）——是否同意；
   - `file commit` 默认 codec 规范化重写（语义不变）——是否同意；
   - 性能目标：20 写者 p95 ≤ 2s、50 写者 ≤ 5s——是否接受；
   - 审计：`_meta/events.jsonl` + git diff 替代逐动作 history——是否接受；
   - M-0072 p95 遗留处置（并入 v0.6.0 验收 / 重新验收 / 改标准）；
   - `docs/reports/` 是否启用；存量 docs 根目录散文件的迁移清单与节奏。
