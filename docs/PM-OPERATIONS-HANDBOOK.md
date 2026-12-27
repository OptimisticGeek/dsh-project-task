# 项目管理运行手册（单人异步版）

> 适用对象：个人开发项目，单人负责，无真人团队成员协作。
> 目标：用 ptask（任务台账）+ DSH 任务模式，把单人项目的全生命周期管理动作**标准化、模板化、自动化**，减少会议与打断，提升管理生产力。
> 真相源：任务数据由 ptask 管理，实际存储以 `ptask doctor` 为准（本项目为全局 SQLite `~/.config/ptask/ptask.sqlite`，history 永久保留）；`docs/ptask/` 放 `config.json` 与老板指令 `BOSS-INBOX.md`。本手册是"怎么运行"的叙事层，**不复制任务状态**——状态只在台账，文档指向任务。
> 进度页：`ptask progress link --markdown` 生成只读、本机、低频轮询的 URL，是唯一进度展示面。
> 层级模型（org v2，2026-12-28 起）：**版本(version) → 里程碑(milestone) → 任务(task) → 子任务(可选)**。阶段层已弃用，历史阶段数据整体丢弃（见文末「附：2026-12-28 层级迁移决策」）。

## 0. 怎么用本手册

| 场景 | 看哪节 |
|---|---|
| 新项目 / 新版本立项 | §2.1 立项 → §6 落地顺序 |
| 每天干活 | §4.1 每日固定动作 |
| 每周盘点 | §4.2 每周固定动作 |
| 要填模板 | §7 模板索引 → `docs/templates/` |
| 查命令 | §8 命令清单 |
| 查编号规则 | §3.5 编号规则 |
| 判断有没有变快 | §5 指标与衡量 |

## 1. 设计原则（4 条，贯穿全手册）

1. **单一真相源**：任务状态只在 ptask；文档指向任务、不复制状态。避免"文档说做完了、台账说没完"的两处打架。
2. **异步优先**：所有同步靠写回 + 进度页，不开会。老板指令走 `BOSS-INBOX.md` 异步通道，不要求实时在线。
3. **档位即打扰边界**：`ask` 才请示、`notify` 做完告知、`self` 自行处理。当前档位 `outcome-owner`（按结果自主推进）多数权限为 `self`，意味着日常推进不必逐条打扰，只有越界 / 风险 / 不可逆才来请示。
4. **证据闭环**：`done` 必附可复核证据。**完成 = 实际交付已验证 + ptask 状态已写回，缺一不算完成。**

## 2. 全生命周期操作

每个生命周期环节给出：可标准化的动作 → 真实命令 → 关联模板。命令均核对自 `ptask help --all`。

### 2.1 立项（= 建版本）

**标准化动作**
- **立项就是建版本**：版本 = 一次迭代 / 发布火车。立项时把**目标 / 范围 / 验收口径**写进版本 `--description`，作为版本验收的对照依据（缺失会软警告，建议补填）。
- 版本创建自动自带一个「默认里程碑」，立即可规划；任务可直接挂入。
- 里程碑 = 版本内对外可验收检查点。**新建硬门槛**：`--description`（目标与范围）+ `--deliverable`（可验收交付物）必填，缺失直接 INVALID 拦截；`--criteria`（验收标准）建议填写，缺失只软警告。建前必须能回答三问：① 对外可验收的交付物是什么；② 为何既有里程碑覆盖不了；③ 达成如何判定。
- 由**用户**选定授权档位（`ptask policy set`）；保存档位 ≠ 自动开工。

**命令**
```powershell
ptask version create v1.0 --name "..." --description "目标/范围/验收口径" --activate   # 立项：建版本并激活
ptask milestone create --name "..." --description "目标与范围" --deliverable "可验收交付物" [--criteria "标准1,标准2"]
ptask policy show --json                   # 看当前档位与限制
ptask policy set <profile>                 # 由用户选择后保存为项目默认
```

**模板**：[里程碑验收单](templates/milestone-acceptance-form.md)——立项时即填"目标 / 交付物 / 验收标准 + 目标日"。

**单人项目提示**：不为单个任务 / 单条反馈 / 单个会话建里程碑；新任务直接进 default 收件箱完全可以（收件箱不归属任何版本）。里程碑少而稳定、跨任务长期存在。

### 2.2 计划

**标准化动作**
- 计划 = 在版本内排里程碑（带门槛），任务拆分直接挂里程碑。
- 任务拆分模板：标题、验收判据、硬依赖、可写范围。
- 只建**硬依赖**（不开工就卡住的），不硬挂父子；背景、软提示不默认关联。
- 跨里程碑只依赖能力或契约，不依赖对方任务或实现。
- **当前版本清空目标**：active 版本的全部里程碑的叶子任务 done，即版本可发版——这是版本计划的收口判据。

**命令**
```powershell
ptask create --title "..." --notes "做什么+验收标准" --milestone M-xxxx [--blocked-by T-xxxx] [--priority P1]
ptask create-batch ...                     # 批量建单（清单用 milestone 字段，stage 字段已拒绝）
ptask ready                                # 自动算就绪队列
ptask dep ...                              # 依赖管理
ptask suggest                              # 排序建议
```

**模板**：[任务派工契约](templates/task-dispatch-contract.md)——建单、SuperAgent 派工、子代理委派共用同一契约。

### 2.3 执行

**标准化动作（状态机固定：open → doing → done / blocked / cancelled / released）**
- `start` = 声明进行中，拿简报；被另一会话占用时给出占用方与活动证据，不静默抢占。
- 检查点用 `note progress` / `note decision` 写回；进度可轻记，状态必须真实。
- 被卡 `block --reason`（必填），优先带 `--decision` 结构化决策卡。
- 完成 `done --evidence "..." --version <tag>`；发布/部署类任务 `--version` 须为 release tag。
- 版本纪律：同一时刻仅一个 active 版本（发布火车）；新工作默认映射到当前版本的里程碑，不随意开新版本。

**命令**
```powershell
ptask start T-xxxx
ptask note progress T-xxxx "状态/结果/下一步或卡点"
ptask note decision T-xxxx "决定 + 理由"
ptask block T-xxxx --reason "..." --decision '{"question":"...","options":[...]}'
ptask done T-xxxx --evidence "301/302 通过" --version v1.0.191
```

### 2.4 监控

**标准化动作**
- 单一进度面：进度页只读、低频轮询；任务进入进行中时按会话 id 至多自动展开一次。
- `ptask status` 带「当前版本」行（编码 / 状态 / 任务进度），一眼看到发布火车位置。
- 门禁：`closeout` 强制 open/doing 清零才能收口。
- 告警：branchWarnings 自动（分支逾期/仅本地）；`git sync` 后台跟踪交付去向；里程碑健康警告（单任务 / 待验收 / 长期停滞）只提示不门禁。

**命令**
```powershell
ptask status                               # 摘要、当前版本行与下一步
ptask version list                         # 全部版本与进度（当前版本带标记）
ptask progress link --markdown             # 进度页链接
ptask closeout                             # 收口门禁：open/doing 清零
ptask git sync                             # 交付去向同步
ptask timeline                             # 全变更流水
```

### 2.5 收尾复盘（= 版本回顾 + 发版）

**标准化动作**
- 验收是**事件不是计数**：对照里程碑交付物与验收标准逐项核验并附证据；需用户签收时保持 active 并明确请求确认，不批量标记完成。里程碑关闭必须 `--evidence`（非 self 签收方式另需 `--sign-off`）。
- 版本收尾：active 版本全部里程碑叶子任务 done → 对照版本 description 的验收口径核验 → 版本回顾（用 [版本回顾模板](templates/retro-form.md)）→ `ptask version release <code>` 发版（版本号即发版号，盖 releasedAt）。
- 复盘写成 `docs/ITERATIONS-*.md` 式文档（项目已有此先例），证据归档进去。
- 归档：`admin export` / `backup-export`；归档先经同意。

**命令**
```powershell
ptask closeout
ptask milestone update M-xxxx --status done --evidence "..." [--sign-off "..."]
ptask version release v1.0
ptask version archive v1.0                 # 已发版/已废弃版本归档（终态）
ptask admin export ...
ptask admin backup-export ...
```

**模板**：[版本回顾模板](templates/retro-form.md)。

## 3. 结构与流程

### 3.1 信息与文档组织（分层）

| 层 | 位置 | 内容 | 原则 |
|---|---|---|---|
| 机器真相源 | 全局 SQLite + `docs/ptask/` | 任务/历史/归档在 SQLite（`ptask doctor` 报告路径）；`docs/ptask/` 放 `config.json`、`BOSS-INBOX.md` | 状态只在台账 |
| 叙事 / 决策层 | `docs/*.md` | 设计文档、迭代说明、ADR | 人读；指向任务，不复制状态 |
| 模板层 | `docs/templates/` | 可复用模板 | 复制使用，单一出处 |
| 外部产物 | `ptask res add <task> <url/file>` | 文档 / 脚本 / URL 挂到任务 | 任务记录指向产物 |

### 3.2 任务与状态流转

- 状态机：`open → doing → done / blocked / cancelled / released`。
- 写回义务：`start`=doing；`block` 必填原因（优先决策卡）；`done` 必填证据 + 版本；`release` 保留"中断于…"进度并交接。
- 依赖：只建硬依赖；`--dep-type hard` 未完成不能开工。

### 3.3 层级结构与关键节点

- **版本(version)** = 一次迭代 / 发布火车：规划→激活→发版，同一时刻仅一个 active。
- **里程碑(milestone)** = 版本内对外验收检查点，带目标 / 交付物 / 验收标准门槛。
- **任务(task)** 直接挂里程碑（`task.milestoneCode`）；**子任务**为 parentId 可选层（深度 ≤5），父任务是容器、不计叶子进度。
- 验收：对照交付物与验收标准逐项核验附证据；需签收时保持 active 并明确请求确认。
- 自动化评审面：进度页 + `closeout` 门禁 + branchWarnings，让"该不该收口"由规则判定而非感觉。

### 3.4 决策与风险记录

- **日常决策**：`note decision` 写回任务（进度页可见）。
- **重大 / 不可逆决策**：升级为 ADR 式文档（`docs/` 先例：`CONTEXT-COMPRESSION.md`、`exploration-storage-options.md`）。
- **风险 / 阻塞**：`block --reason` + `--decision`（`question` / `options[].sendText` / `recommended` / `why`），进度页聚合"待你拍板"。
- **前置条件**：`pre add/confirm/remove`；**因果**：`cause add/chain` 记录任务间影响因素，便于复盘归因。
- **老板指令通道**：`BOSS-INBOX.md` 追加 → `ptask inbox` 读取（未读最高优先级）→ `ack` / `done` 写回。

### 3.5 编号规则（org v2）

- **版本号** `v<主版本>.<次版本>`（v1.0、v4.10），格式 `/^v\d+\.\d+$/`；**版本号即发版号**——仅版本递增即发版，patch/hotfix 不开新版本。新项目自动编号从 v1.0 起；显式编码永远优先于自动编号。
- **v0.0** = 历史基线版本（archived 终态）：承载 org v2 迁移前的全部里程碑，不可删除。
- **里程碑标签** `<版本号>-M<版本内序号>`（如 v4.10-M1），派生自 versionCode + versionSeq；**内部编码 M-xxxx 全局唯一、永不改变**；任务 T-xxxx 同样不变。
- **子任务** = parentId 可选层，深度 ≤5。
- **版本状态**：planning → active → released；planning/active/released 均可 → archived；archived 为终态。**同一时刻仅一个 active**（版本 = 迭代 / 发布火车）。
- **版本创建自动自带「默认里程碑」**（description 继承版本说明，acceptMode=user），版本立即可规划；**default 收件箱里程碑**不归属任何版本、不可删除。
- **新建里程碑硬门槛**：`--description`（目标与范围）+ `--deliverable`（可验收交付物）必填，缺失 INVALID 拦截；`--criteria`（验收标准）软警告。
- **里程碑关闭门禁**（R21 既有机制保留）：须 `--evidence`；acceptMode 非 self（user/customer）另需 `--sign-off`。
- **任务以「当前版本清空」为目标**：active 版本全部里程碑的叶子任务 done，即版本可发版。

### 3.6 敏捷机制（建议，可调整）

以下为单人异步形态下的敏捷建议，不是硬性门禁；按项目节奏调整即可。

- **迭代节奏**：版本时长 1–2 周；一个版本就是一节发布火车。
- **每周五轻回顾（≤30 分钟）**：进度 vs 计划 / 阻塞盘点 / 下版本范围调整，用 [版本回顾模板](templates/retro-form.md) 的周回顾段。
- **版本收尾回顾**：验收口径核验 + 证据归档进 `docs/ITERATIONS-*.md`，然后发版。
- **WIP 限制**：单人 doing ≤2；agent 层受 policy `maxParallel` 约束。
- **状态流转**：任务 `open → doing → (blocked ⇄) → done`；里程碑 `active → done`（证据门禁）；版本 `planning → active → released`。

## 4. 日常运行（单人异步）

### 4.1 每日固定动作（3 个检查点，每次 ≤ 几分钟）

1. **开工 / 恢复**：`ptask inbox`（读老板指令）→ `ptask status`（含当前版本行）→ `ptask ready`。
2. **推进中**：`start` 拿简报；关键检查点 `note progress` / `note decision`；被卡立即 `block --decision`。
3. **收工 / 切换**：`ptask closeout` 核对 open/doing；做完立即 `done --evidence`，不把收口留到最后补记。

### 4.2 每周固定动作

- **里程碑盘点**：对照交付物与验收标准，验收或写明保留原因。
- **版本节奏**（§3.6 建议）：每周五轻回顾；版本到期则收尾回顾 + 发版。
- **台账卫生**：处置 branchWarnings、`reclaim-stale`、归档已完成。
- **复盘**：看 `timeline`，归纳返工 / 阻塞模式，反哺模板 / 流程 / 档位。
- **指标快照**：更新 §5 基线表（用 [版本回顾模板](templates/retro-form.md)）。

### 4.3 信息获取与跟进节奏（减少会议与打断）

- **异步优先**：状态写回 ptask，进度页可查，不开同步会。
- **决策卡代替来回追问**：阻塞时一次问清（2–4 选项 + 推荐 + 理由），避免碎片化打扰。
- **档位即打扰边界**：只有 `ask` 项来找你；`notify` / `self` 不打扰。
- **批量聚合**：`ptask daemon run` 一条连接跑多条查询，避免 N+1 次打断式进程。
- **老板异步通道**：`BOSS-INBOX.md` 不要求实时在线。

## 5. 指标与衡量

先采 2–3 个核心指标建基线，再扩展。数据源：`ptask admin export --format json`（每任务 `createdAt`/`doneAt`/`doneEvidence`）、`ptask timeline`（事件流水；JSON 输出单次上限 200 条，需 `--q`/`--task` 过滤）、`ptask closeout`（计数）。

| 指标 | 定义 | 数据源 / 采集 |
|---|---|---|
| 交付周期 | 任务前置时间（createdAt→doneAt）中位；里程碑 active→验收时间 | `admin export --format json` |
| 返工率 | reopen 任务数 / done 任务数 | `timeline --q reopen` |
| 跟进耗时 | block→解阻等待；"待你拍板"响应时间 | `timeline` + 决策卡 |
| 台账卫生 | 长期无写回 doing 数、branchWarnings 数、reclaim 次数 | `status` / `closeout` |
| 打断成本 | 同步会议次数（人工，看趋势）；决策卡一次通过率 | 人工 + 进度页 |
| 自主度匹配 | ask / notify / self 占比 vs 档位意图 | `policy` + `timeline` |
| 证据质量 | done 附证据可复核性（命令 / 测试 / 文件 / 提交齐全度） | done 记录抽查 |

**判断标准**：交付周期 ↓ + 返工率不升 + 跟进耗时 ↓ + 打断 ↓，且证据质量不降。任一恶化 → 回头调整模板 / 档位，而不是只追速度。

**基线（2026-12-28 采集，org v2 迁移前快照；阶段结构此后已弃用，见文末附注）**
- 叶子任务 198：done 195、cancelled 2、doing 1（本任务 T-0430）、open / blocked 0。
- 结构：里程碑 21、阶段 41（迁移前口径）；history 1479 条事件、归档 45 条。
- 前置时间（createdAt→doneAt，n=195）：中位 0.1h、均值 0.3h、P90 0.5h；同日完成 98.5%（192/195）→ 低在制品、快流转。
- 返工率：1.5%（reopen 任务 3 / done 195：T-0055、T-0318、T-0403）。
- 证据完备率：100%（195/195 done 均附 `doneEvidence`）。
- 跟进耗时（block→解阻）：当前无活跃阻塞（n=0）；首次周复盘起按 `timeline` 采集回填。
- 采集方式：`ptask admin export --format json --scope active` 取每任务时间戳算前置时间；`ptask timeline --q reopen --json` 数返工；`ptask closeout --json` 取计数。

## 6. 落地顺序（已具备 vs 待建）

**已具备（本项目现状）**
- 档位 `outcome-owner`（`configured=true`）。
- 进度页 + 老板 inbox 异步通道。
- SuperAgent（`enabled=true`、`autoMerge=true`、`cleanupWorktrees=true`、`onFailure=fallback-current`）。
- git 交付跟踪（`git link` / `sync`）。

**落地状态（2026-12-28）**
- [x] 1. 三模板（任务派工契约 / 里程碑验收单 / 版本回顾）→ `docs/templates/`，T-0429 已交付，T-0435 已按 org v2 更新。
- [x] 2. 指标基线表 + 采集命令 → §5，T-0430 已回填真实基线。
- [~] 3. 日常闭环验证：inbox → start → 写回 → done / closeout；T-0429 / T-0430 自身即示范，本轮 closeout 收口即验证。
- [ ] 4. 复盘模板与归档自动化（`admin export`）→ 首次周复盘启用。
- [ ] 5. `res` / `pre` / `cause` 增强 → 用到时按需，不预先堆砌。

## 7. 模板索引（`docs/templates/`）

| 模板 | 文件 | 用途 |
|---|---|---|
| 任务派工契约 | [task-dispatch-contract.md](templates/task-dispatch-contract.md) | 建单 / 派工 / 子代理委派统一契约 |
| 里程碑验收单 | [milestone-acceptance-form.md](templates/milestone-acceptance-form.md) | 立项填目标/交付物/验收标准，验收填证据与结论 |
| 版本回顾模板 | [retro-form.md](templates/retro-form.md) | 每周轻回顾 + 版本收尾回顾，反哺模板与档位 |

## 8. 命令清单（ptask → 管理动作）

| 管理动作 | 命令 |
|---|---|
| 读老板指令 | `ptask inbox` / `inbox ack` / `inbox done` |
| 看全局 | `ptask status`（当前版本行）/ `ptask ready` / `ptask progress link` |
| 立项（建版本） | `ptask version create` / `version activate` / `version list` / `version get` / `version update` |
| 里程碑 | `ptask milestone create`（门槛：--description + --deliverable）/ `milestone update` / `milestone list` |
| 计划 | `ptask create --milestone` / `create-batch` / `dep` / `policy set` |
| 执行 | `ptask start` / `note progress` / `note decision` / `block` / `done` |
| 监控 | `ptask closeout` / `git sync` / `timeline` |
| 收尾发版 | `ptask version release` / `version archive` / `admin export` / `backup-export` |
| 卫生 | `ptask doctor`（org v2 体检）/ `reclaim-stale` / `worktree audit` |
| 迁移 | `ptask migrate org-v2 [--dry-run]`（一次性，自动全量备份） |
| 批量 | `ptask daemon run` / `daemon status` |
| 并行 | `ptask superagent dispatch` / `start` / `report` / `collect` |

## 附：2026-12-28 层级迁移决策（org v2）

老板拍板（2026-12-28），层级模型从「里程碑-阶段-任务-子任务」重构为「版本-里程碑-任务-子任务(可选)」：

- **阶段层完全弃用**：阶段数据整体丢弃——不保留、不转标签、不留迁移日志。`ptask stage` 命令族与 `--stage`/`--stages` 参数退役（遇到即 INVALID 拒绝并指路 `--milestone`/`--version`）。
- **v0.0 = 历史基线版本**（archived 终态）：承载迁移前全部里程碑，不可删除。
- **一次性迁移**：`ptask migrate org-v2 [--dry-run]`——执行前自动全量备份数据库作回退点，单事务改写全部项目（阶段实体丢弃、里程碑归入 v0.0、tasks 表 stage_code → milestone_code）。旧数据读取时也会内存升级（normalizeOrg），但显式迁移才落盘。
- **版本号即发版号**：自当前版本起，版本编码（v1.0、v4.10）就是发版号；仅版本递增即发版，patch/hotfix 不开新版本。

## 附：需要确认 / 可调事项

- 是否把本分支 `ptask/pm-ops-handbook` 合入 `main`（当前未合，待你拍板）。
- 指标基线（交付周期 / 返工率 / 跟进耗时）首次周复盘后回填 §5。
- 档位是否维持 `outcome-owner`，或调整。
- 复盘频率与归档方式偏好。
- §3.6 敏捷机制为建议项（版本时长 / 周五轻回顾 / WIP 限制），按项目节奏调整。