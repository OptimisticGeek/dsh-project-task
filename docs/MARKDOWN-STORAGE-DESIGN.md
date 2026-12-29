# ptask 存储与 Git 同步方案（Markdown 为源 · SQLite 为索引）

> 状态：**已定稿**（2026-12-29 用户确认）。确认结论：D1 采用"事件 + git 树差异为主、stat 对账兜底"；D2/D4/D5 随方案一并确认；D3 决定**不保留逐条事件流水，只靠 git 提交记录看变化**（`_history/` 不纳入方案，原先依赖 `history` 表的时间线/燃尽/活动统计需改为从 git 记录推导或调整，见 §11）。本文只做分析与设计；命令、表名、文件名按实现实际情况调整。
>
> **实现进度（2026-12-29，v0.4.0，已完成并验收）**：P1 文档层（`lib/docs/layout.js`、`codec.js`）、P2 索引库与冷启动/单文件事务（`lib/index/db.js`、`apply.js`、`build.js`、`fsutil.js`、`git.js`）、P3 增量同步引擎与 `ptask index` 命令（`lib/index/sync.js`、`lib/cli/index.mjs`；测试见 `test/index-sync.test.mjs`、`test/index-cli.test.mjs`）、旧库一次性导出对账（`lib/index/migrate.js`，`ptask migrate files`）及版本号确认治理已完成，里程碑 M-0047/M-0048/M-0049 已验收。P4–P6 读写路径切换与守护集成（`lib/ledger/file-ledger.js`、`lib/daemon/worker.mjs` 常驻监听、T-0478/T-0479/T-0480，M-0050）也已完成并验收；真实台账已执行 `ptask migrate files`：338 个文档（6 版本 / 40 里程碑 / 292 任务，含 45 条归档任务显式 `archived: true`）往返校验通过，索引位于 `.git/ptask/index.sqlite`，旧全局 SQLite 保留为只读备份（迁移前备份 `ptask.sqlite.pre-files-*.bak`）。回滚方式：移除 `docs/ptask` 下实体文档即回到旧 SQLite 读取（隔离 world 已演练）。
>
> 基线：当前仓库 4.x 代码。当前实现在全局 SQLite（`lib/database.js`）里保存主数据：`projects.state_json` 存 `org`（版本、里程碑）、`board`/`archive`（任务），`tasks` 表是任务投影，`history` 表是事件日志，`git_task_state`/`git_repo_sync` 是 git 投递快照。本方案把**主存储**换成 `docs/ptask/` 下的 Markdown，SQLite 降级为可丢弃的索引。

---

## 0. 结论摘要

1. **`docs/ptask/**` 里的 Markdown 是唯一事实源。** 版本、里程碑、任务各一个文件；git 只提交/合并/拉取这些文本文件。SQLite 索引是**每工作树一份、不入库的本机缓存**，删掉可重建，因此仓库里不会再有二进制数据库冲突。
2. **索引只为"发生变化的路径"写行。** 变更发现不靠 mtime：mtime 只用于拿到候选路径后判断"要不要重读"。发现变更靠三个信号——运行中的文件事件、git 树差异、启动/异常后的 stat 对账。**只靠 mtime 遍历目录，既无法在不遍历全树的前提下发现删除/重命名，也无法发现被保留 mtime 的修改**，所以 mtime 不能作为唯一机制。
3. **身份与位置分离。** 实体身份来自 frontmatter 的 `id`（必须等于文件名/目录名），归属来自路径（任务在哪个版本、哪个里程碑目录下）。重命名/移动 = `id` 不变、路径变；跨里程碑移动即改归属。删除 = 文件（或目录）消失。
4. **同步"宽进严查"、永不改源文件。** 单文件解析失败、ID 冲突不阻塞其他文件，错误可见；业务不变量（唯一 active 版本、必须有 default 里程碑等）由 ptask 命令在写入时严格校验。所有"修复"都是校正或重建索引，绝不自动改写 Markdown。
5. **冷启动全量一次，热路径只碰变更文件。** 索引为空、首次克隆、索引 schema 升级时全量建一次索引；日常改一个文件或 `git pull` 只处理变更文件。守护进程不在线期间的改动，靠一次 O(N) 的 stat 对账兜底（只 `stat`，不读不变文件内容）；代价与残余风险见 §5.4。

---

## 1. 现状与目标

### 1.1 现状到目标的映射

| 现在的数据 | 现在的存放 | 目标位置 |
|---|---|---|
| 版本 `org.versions[]` | `projects.state_json` → SQLite | `docs/ptask/{version}/info.md` |
| 里程碑 `org.milestones[]` | 同上 | `docs/ptask/{version}/{M-xxxx}/info.md` |
| 需求池里程碑 `default`（不属于任何版本） | 同上 | `docs/ptask/_pool/default/info.md` |
| 任务（活跃 + 归档） | `board.tasks` / `archive.tasks` + `tasks` 投影表 | `docs/ptask/{version}/{M-xxxx}/{T-xxxx}.md`（归档只改 `archived` 字段，不换目录） |
| 标签注册表 | `state_json.tags` | 由任务 frontmatter 的 `tags` 汇总；需要治理字段时放 `_meta/tags.json` |
| 历史事件 `history` | SQLite `history` 表 | **不迁移（D3 已确认）**：不再保留逐条事件流水，也不写入文件；需要看变化直接看 git 提交记录。现有 1738 条只留在旧库只读备份中，不进索引、不进 git |
| git 投递监控 `git_task_state` / `git_repo_sync` | SQLite | 保留在 SQLite：纯派生运行态，按 `task_id` 关联，不随索引重建而丢失也无妨 |
| 项目登记、全局设置、在线状态、会话、守护进程状态、老板收件箱 | 全局 SQLite / 全局配置 / `docs/ptask/` 下现有杂项文件 | 原样保留，不属于"三实体文档域" |

**范围**：版本、里程碑、任务三类文档及其增量索引。`docs/ptask/config.json`、`BOSS-INBOX.md`、`.boss-inbox-state.json` 不是实体文档，同步白名单不包含它们（建议后续挪到 `docs/ptask/_meta/`，本次不动）。

**当前项目体量参考**（设计基线快照）：4 个版本、35 个里程碑 + default、约 265 个任务、1738 条历史；定稿当日台账又新增了 `v0.0.0`「需求池」特殊版本与 `M-0046`。迁移后约 300 个实体文件，量级很小；设计按"上千任务仍从容"来约束，但不需要分布式方案。

### 1.2 技术选型（建议）

| 关注点 | 建议 | 说明 |
|---|---|---|
| 索引库 | Node 内置 `node:sqlite`（沿用） | 已是运行时依赖，零新增原生模块 |
| 全文检索 | SQLite FTS5；宿主未编译时退化为 `LIKE` | 索引可重建，退化不影响正确性 |
| 文档格式 | YAML frontmatter + Markdown 正文 | 受限 YAML 子集（映射、序列、标量、块标量）；不接受锚点/自定义标签，避免歧义 |
| 文件监听 | `fs.watch` 递归（Windows/macOS 原生支持）；Linux 每目录 watch 或轮询兜底 | 监听只负责"更快发现"，漏了有对账兜底 |
| git 差异 | `git diff --name-status -z -M <oldTree> <newTree> -- docs/ptask` | plumbing 只读，不改 git 状态 |
| 解析/序列化 | 自研受限 YAML 编解码或引入 `yaml` 库 | 本项目当前零运行时依赖；关键要求是**同一套编解码 + 确定性序列化 + 往返测试** |

---

## 2. 目录、命名与归属

```text
docs/ptask/
├── _pool/                          # 保留前缀：不归属版本的需求池
│   └── default/                    # 需求池里程碑（versionCode = null）
│       ├── info.md                 # id: default
│       └── T-0123.md               # 归档任务也留在所属里程碑目录，archived: true
├── v0.3.1/
│   ├── info.md                     # 版本元信息，id: v0.3.1，等于目录名
│   ├── M-0045/
│   │   ├── info.md                 # 里程碑元信息，id: M-0045，等于目录名
│   │   ├── T-0451.md
│   │   └── T-0452.md
│   └── M-0046/
│       ├── info.md
│       └── T-0456.md
├── v1.0.0/
│   └── ...
├── config.json                     # 既有项目配置，实体同步忽略
└── BOSS-INBOX.md                   # 既有文件，实体同步忽略
```

规则：

1. **任务文件名就是任务 ID**：`T-` 加至少 4 位数字（沿用当前 `T-\d{4,}`），如 `T-0123.md`。ID 全局唯一（跨所有版本/里程碑），不是示例里每个里程碑各自从 T001 编号——跨目录移动、依赖引用都要求 ID 全局稳定。
2. **里程碑目录名 = 里程碑 ID**（`M-` + 至少 4 位数字，或 `default`），`info.md` 里的 `id` 必须与之相同。样例中的 `M1` 可读，但真实 ID 用 `M-0009` 这类全局编号更稳。
3. **版本目录名 = 版本编码**（默认 `v{x.y.z}`，受项目 `versioning.pattern` 约束），且必须通过现有 `isSafeVersionCode`（无路径分隔符、无 `..`、≤64 字符）。目录名与 `info.md` 的 `id` 相同。
4. **保留名**：以 `_` 开头的目录/文件不当作版本（`_pool`、`_meta` 专用）；`info.md` 固定小写；`default` 是保留里程碑 ID。
5. **归属只由路径决定，不在子文档里重复**：任务 frontmatter 不写 `milestoneCode`/`versionCode`，里程碑不写 `version`。索引里由路径推导 `milestone_id`、`version_id`；改归属就是把文件移到另一个里程碑目录（或整批移动）。
6. **同步白名单**（唯一分类函数 `classifyPath(relPath)`，监听、git diff、对账三处共用）：
   - `{version}/info.md` → version
   - `{version}/{M-xxxx|default}/info.md` → milestone
   - `{version}/{M-xxxx|default}/{T-xxxx}.md` → task
   - `_pool/default/info.md`、`_pool/default/{T-xxxx}.md` → milestone / task（`version_id = NULL`）
   - 其它一律忽略。里程碑目录里出现不认识名字的 `.md`（既不是 `info.md` 也不匹配 `T-xxxx.md`）时，不索引，但在 `sync_errors` 里报"未识别文档"，避免改名后任务悄悄消失。
7. **大小写**：ID 比较区分大小写；在大小写不敏感的卷上，额外检测"仅大小写不同"的 ID/路径冲突并报错。索引里的路径统一为仓库相对 POSIX 路径（`/` 分隔）。
8. **归档**：任务完成归档只把 `archived` 改为 `true` 并写 `archivedAt/archivedBy`，文件不搬家——避免每次归档产生一次 git 重命名，也让历史引用稳定。默认查询 `archived = 0` 由索引过滤。
9. **基线实体**：`v0.1.0`（不可删）与 `default` 里程碑是业务必需，但它们也必须是真实文件，不搞"虚拟默认值"。只有显式 `ptask init` / 迁移会创建这两个文件；同步过程**永不创建或补写**文件（缺了就报健康问题）。

---

## 3. 文档格式

### 3.1 通用外壳

三类文档共享同一个外壳：**YAML frontmatter 放全部结构化字段，正文放该实体唯一的长文本字段**。一事实只出现一处，不做 frontmatter 与正文双写。

| 通用字段 | 类型 | 说明 |
|---|---|---|
| `schema` | 字符串 `ptask/v1` | 文档格式版本；解析器据此做兼容归一化，不改写未知字段 |
| `kind` | `version` \| `milestone` \| `task` | 必须与路径推导出的类型一致，否则视为无效文档 |
| `id` | 字符串 | 版本编码 / 里程碑 ID / 任务 ID；必须等于目录名或文件名（不含 `.md`） |
| `status` | 枚举（各类型不同） | 见 §3.2–3.4 |
| `createdAt`、`updatedAt` | ISO 8601 UTC 毫秒 | 业务时间，沿用当前 `nowIso()` 格式；与文件 mtime 无关 |
| `revision` | 非负整数 | 经 ptask 命令每次写入 +1；手改可不改，索引不把它当并发凭证 |

正文与字段的映射（v1 刻意保持 1:1，保证从现有模型无损往返）：

| 文档 | 正文 = 哪个现有字段 | 说明 |
|---|---|---|
| 版本 `info.md` | `description` | 约定用 `## 目标` / `## 范围` / `## 验收口径` 组织，但解析器不拆标题，整段正文即 `description` |
| 里程碑 `info.md` | `description` | 同上，正文整段即 `description` |
| 任务 `T-xxxx.md` | `notes` | 正文整段即 `notes`；可自由使用 Markdown 标题 |

其它长文本（`doneEvidence`、`deliverable`、`signOff`）仍是 frontmatter 里的多行字符串（YAML 块标量 `|-`）。这样正文不需要任何标题切分约定，**不存在"notes 里自带 `##` 导致切错"的问题**。后续若想把证据/进展搬进正文分节，作为文档格式 v2 单独演进。

**解析宽松、序列化确定**：

- 未知字段保留在 `doc.extra`（原样写回）；新版本写入的新字段，旧索引能忽略但不丢。
- 缺省字段按当前 `normalizeTask`/`normalizeVersion`/`normalizeMilestone` 的默认值在内存归一化，**不因读取而改写文件**。
- 序列化固定键序（按 kind 的规范顺序）、2 空格缩进、UTC 时间统一毫秒、数组多行；内容未变的字段不会因重新保存而变化 → git diff 只显示真实改动。
- 所有 ptask 写入都是同目录临时文件 + `fsync` + 原子重命名；文件名只落在 `T-xxxx.md` / `info.md` 上，临时名（如 `.T-0123.md.tmp-<pid>`）以 `.` 开头，被分类函数忽略。

### 3.2 版本 `v{code}/info.md`

```markdown
---
schema: ptask/v1
kind: version
id: v1.0.0
name: 存储可移植
status: active
order: 5
activatedAt: 2026-12-29T02:00:00.000Z
releasedAt: null
createdAt: 2026-12-29T02:00:00.000Z
updatedAt: 2026-12-29T02:00:00.000Z
revision: 1
---
# v1.0.0 存储可移植

## 目标
...

## 范围
...

## 验收口径
...
```

| 差异字段 | 类型 | 说明 |
|---|---|---|
| `name` | 字符串 | 显示名，缺省为 `id` |
| `status` | `planning` \| `active` \| `released` \| `archived` | 版本是发布火车，同一时刻只允许一个 `active`（写入校验；同步若见到多个只报健康问题） |
| `order` | 整数 | 展示顺序 |
| `activatedAt` | ISO/null | 进入工作窗口时间，用于按时间归属未推送提交 |
| `releasedAt` | ISO/null | 发版时间 |
| 正文 | Markdown | 即 `description`（目标 / 范围 / 验收口径） |

### 3.3 里程碑 `{M-xxxx|default}/info.md`

```markdown
---
schema: ptask/v1
kind: milestone
id: M-0046
name: Markdown 源与增量索引
status: active
order: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 修改或新增一个 .md 后只更新该文件对应的索引条目
  - git 拉取后只扫描变更文件即可补齐状态
deliverable: 可运行的同步引擎与验证记录
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-29T02:00:00.000Z
updatedAt: 2026-12-29T02:00:00.000Z
revision: 1
---
# M-0046 Markdown 源与增量索引

做什么、为什么、边界在哪里。
```

| 差异字段 | 类型 | 说明 |
|---|---|---|
| `id` | `M-\d{4,}` 或 `default` | 必须等于目录名 |
| `name` | 字符串 | 显示名 |
| `status` | `active` \| `done` \| `archived` | 里程碑完成后不搬家，留在所属版本下 |
| `order` | 整数 | 版本内顺序 |
| `acceptMode` | `self` \| `user` \| `customer` | 验收方式（自验/老板/客户） |
| `dependsOnMilestone` | `[{ code, note }]` | 里程碑间依赖；不允许自依赖与成环 |
| `acceptanceCriteria` | 字符串数组 | 验收标准（门禁读取，留 YAML 保证精确往返） |
| `deliverable` | 字符串 | 可验收交付物 |
| `reason` | 字符串 | 归档/状态变更原因 |
| `doneEvidence` | 字符串 | 验收证据（人话摘要 + 可复核明细） |
| `signOff` | 字符串 | 签收结论/签署人 |
| `acceptedAt`、`acceptedBy` | ISO/null、字符串 | 签收时间与签收人 |
| 正文 | Markdown | 即 `description` |
| （不写）`versionCode`、`versionSeq` | — | 归属版本由路径决定；版本内顺序用 `order`，`versionSeq` 不再作为权威字段 |

### 3.4 任务 `{M-xxxx|default}/T-xxxx.md`

```markdown
---
schema: ptask/v1
kind: task
id: T-0123
title: 索引对账可观测性
status: doing
priority: P2
urgency: 3
size: null
holder: OptimisticGeek
tags: [storage, sqlite]
archived: false
archiveExempt: false
parentId: null
role: null
blockMeta: null
dependsOn:
  - { id: T-0121, type: hard, note: "" }
preconditions: []
resources: []
causedBy: []
causes: []
context:
  goal: 让索引自愈过程可观测
  progress: null
  decisions: []
  openLoops: []
  handoff: null
  decisionRequest: null
branch: null
branchSource: unbound
doneBranch: null
worktreePath: null
worktreeBase: null
mergedInto: null
mergedAt: null
mergeCommit: null
awaitingMerge: null
doneVersion: null
doneVersionSource: null
deliveredCommit: null
deliveryCapturedAt: null
createdBy: OptimisticGeek
claimedBy: OptimisticGeek
doneBy: null
releasedBy: null
holderSession: sess-abc
createdSession: sess-abc
createdAt: 2026-12-29T02:10:00.000Z
updatedAt: 2026-12-29T02:30:00.000Z
claimedAt: 2026-12-29T02:12:00.000Z
statusChangedAt: 2026-12-29T02:12:00.000Z
doneAt: null
archivedAt: null
archivedBy: null
legacyId: null
revision: 7
---
做什么：……

验收：……
```

| 分组 | 字段 | 说明 |
|---|---|---|
| 身份 | `id`、`title`、`legacyId`、`role`（`container` 时可省）、`parentId` | `id` = 文件名；`parentId` 指向父任务 |
| 位置（派生） | ~~`milestoneCode`~~、~~`versionCode`~~ | **不落盘**；由所在目录推导，索引存为列 |
| 状态 | `status`（open/doing/blocked/done/cancelled）、`priority`（P0–P5）、`urgency`、`size`、`holder`、`tags`、`archived`、`archiveExempt`、`blockMeta`（`{waitingOn, owner, reviewOn, since}` 或 null） | 与现模型同构 |
| 人员/会话 | `createdBy`、`claimedBy`、`doneBy`、`releasedBy`、`holderSession`、`createdSession` | 会话字段可为 null |
| 关系 | `dependsOn`（`{id,type,note}`）、`preconditions`、`resources`、`causedBy`、`causes`、`context`（`goal/progress/decisions/openLoops/handoff/decisionRequest`） | 结构沿用当前 normalizer；长日志放 YAML 以保无损，后续可演进到正文分节 |
| 分支/树 | `branch`、`branchSource`、`doneBranch`、`worktreePath`、`worktreeBase`、`mergedInto`、`mergedAt`、`mergeCommit`、`awaitingMerge` | 沿用当前归一化规则（未显式登记/无 worktree 时 `branch` 归一为 null、`branchSource: unbound`） |
| 交付 | `doneVersion`、`doneVersionSource`、`deliveredCommit`（40 位 SHA 或 null）、`deliveryCapturedAt`、`doneEvidence` | 完成时写入；`doneEvidence` 为多行 YAML 字符串 |
| 时间 | `createdAt`、`updatedAt`、`claimedAt`、`statusChangedAt`、`doneAt`、`archivedAt`、`archivedBy` | 业务时间，与 mtime 无关 |
| 正文 | `notes` | 整段正文即 `notes` |
| 元信息 | `revision` | 每次命令写入 +1 |

> `nextId`、`nextMilestoneId` 不再持久化为权威字段：新建时取索引里同类 ID 的最大序号 + 1，并以独占创建（`wx`）占位、冲突重试；索引丢了也能从文件重新算出。

---

## 4. SQLite 索引设计

### 4.1 位置与生命周期

- **每工作树一份缓存**：git 仓库放 `<git-dir>/ptask/index.sqlite`（`git rev-parse --git-dir`；linked worktree 的 git-dir 各自独立，正好按工作树区分）。非 git 目录退化为用户缓存目录下按规范化根路径哈希命名的文件。**绝不提交进仓库**。
- 现有全局库 `~/.config/ptask/ptask.sqlite` 继续承载：项目登记、全局设置、用户、presence/会话、`git_repo_sync`/`git_task_state`。这些不是三实体文档的索引。`history` 表自切换后不再追加（D3：不保留流水账），旧数据仅作只读备份保留。
- 索引随时可删：`rm index.sqlite` → 下次打开冷启动重建。索引与 Markdown 不一致时，错的永远是索引。
- WAL 模式、`busy_timeout`；**一个工作树同一时刻只允许一个同步写者**（守护进程独占；CLI 通过守护进程同步，守护不在时用 `<git-dir>/ptask/sync.lock` 文件锁自己跑）。

### 4.2 表结构（建议 DDL 摘要）

```sql
PRAGMA user_version = 1;              -- 索引 schema 版本；不匹配 = 丢弃重建
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- engine_ver, initialized, last_git_tree, last_reconcile_at, last_sync_at

CREATE TABLE files (
  path TEXT PRIMARY KEY,              -- 仓库相对 POSIX 路径
  kind TEXT NOT NULL,                 -- version | milestone | task
  doc_id TEXT,                        -- 解析出的 id；解析失败为 NULL
  mtime_ns TEXT NOT NULL,             -- fs.stat bigint 的十进制字符串（避免 JS number 精度丢失）
  size INTEGER NOT NULL,
  ino TEXT NOT NULL,                  -- 文件 ID（Windows 上为 file index）
  sha256 TEXT NOT NULL,               -- 内容哈希
  racy INTEGER NOT NULL DEFAULT 0,    -- 时间戳落在同刻窗口，下次对账重读
  indexed_at TEXT NOT NULL
);
CREATE INDEX files_doc ON files(kind, doc_id);

CREATE TABLE versions (
  id TEXT PRIMARY KEY, name TEXT, status TEXT, order_no INTEGER,
  activated_at TEXT, released_at TEXT, created_at TEXT, updated_at TEXT, revision INTEGER,
  path TEXT NOT NULL, data_json TEXT NOT NULL, invalid INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE milestones (
  id TEXT PRIMARY KEY, version_id TEXT,           -- default 在 _pool 下：version_id 为 NULL
  name TEXT, status TEXT, order_no INTEGER, accept_mode TEXT,
  deliverable TEXT, accepted_at TEXT, accepted_by TEXT,
  created_at TEXT, updated_at TEXT, revision INTEGER,
  path TEXT NOT NULL, data_json TEXT NOT NULL, invalid INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, milestone_id TEXT NOT NULL, version_id TEXT,   -- 需求池任务 version_id 为 NULL
  title TEXT, status TEXT, priority TEXT, urgency INTEGER, size TEXT,
  holder TEXT, archived INTEGER NOT NULL DEFAULT 0, archive_exempt INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT, created_at TEXT, updated_at TEXT, claimed_at TEXT, status_changed_at TEXT,
  done_at TEXT, done_version TEXT, delivered_commit TEXT,
  path TEXT NOT NULL, data_json TEXT NOT NULL, invalid INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX tasks_board ON tasks(archived, status, priority);
CREATE INDEX tasks_holder ON tasks(archived, holder);
CREATE INDEX tasks_org ON tasks(version_id, milestone_id, archived);
CREATE INDEX tasks_parent ON tasks(parent_id);

CREATE TABLE task_tags (task_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (task_id, tag));
CREATE TABLE task_deps (task_id TEXT NOT NULL, dep_id TEXT NOT NULL, type TEXT, note TEXT,
                        PRIMARY KEY (task_id, dep_id));
-- 其余关系（preconditions/resources/causes）放 data_json；需要反查时再建关系表
CREATE VIRTUAL TABLE tasks_fts USING fts5(title, notes, evidence, tokenize='unicode61');
-- 普通 FTS5 表（便于按 rowid 直接删除）；rowid 与 tasks 的 rowid 对齐；宿主未编译 FTS5 时 meta.fts=0 并跳过写入

CREATE TABLE dirty_paths (path TEXT PRIMARY KEY, seq INTEGER NOT NULL, reason TEXT, at TEXT);
CREATE TABLE sync_errors (path TEXT PRIMARY KEY, code TEXT, message TEXT, detail TEXT, at TEXT);
```

设计约束：

- **只存来自本文件的事实**。任务行不冗余里程碑名、版本名；需要时 JOIN。进度百分比、就绪状态、父任务汇总、标签计数等全部在查询时用 SQL/视图计算，不落列。否则改了里程碑 `info.md` 就得回写 N 个任务行，直接违背验收要点。
- `data_json` 是整份解析后的文档（规范化后的对象，含 `extra`），供服务层保持现有返回结构；标量列只是为筛选/排序/连接建的索引列，二者由同一解析结果生成。
- 索引可以比文件"宽松"：路径合法但引用缺失（如 `dependsOn` 指向不存在的 T-9999、里程碑目录缺 `info.md`）照样入索引，由健康检查暴露悬空引用。不因为业务校验失败而拒收整个文件。
- FTS 行与实体行在同一事务里更新，只针对发生变化的实体。

### 4.3 单文件事务

**upsert 一个文档**（一个事务）：

1. 按 `(kind, id)` 清掉旧的关系行（`task_tags`、`task_deps`、FTS 行）；若该 id 之前挂在另一路径，一并删除旧 `files` 行。
2. upsert 实体行（`versions`/`milestones`/`tasks`）。
3. 插入新的关系行、FTS 行（仅 task）。
4. upsert `files` 行（新路径、kind、doc_id、mtime_ns、size、ino、sha256、racy）。
5. 清掉该路径的 `sync_errors`，提交。

**删除一个路径**：删实体行（按 `files.doc_id` + kind）及其关系行/FTS 行，删 `files` 行。若删的是目录（版本/里程碑目录整体消失），先按路径前缀删子文件，再删目录自身实体。**移动**（同 id 换路径）：等价于一次 upsert——只更新实体行的 `path` 与路径派生列（`milestone_id`/`version_id`），FTS 内容不变可不动。

一个文件一个事务，批量变更 = 多个小事务；单个文件失败只回滚它自己。验收测试用连接级 `total_changes()` 或写入计数断言"只动了这一条"。

---

## 5. 增量同步

### 5.1 三个变更信号：mtime 的准确定位

| 信号 | 覆盖场景 | 做法 | 局限 |
|---|---|---|---|
| **S1 文件事件**（守护进程） | 运行中的本地编辑、CLI 写入、编辑器保存、stash/checkout 改工作树 | 监听 `docs/ptask` 递归；事件路径经分类函数过滤后写入持久 `dirty_paths`；防抖 200–500ms 合并同路径；溢出/出错入队 `*` 对账哨兵 | 守护不在线时没有事件；网络盘/特殊工具可能事件丢失或延迟 |
| **S2 git 树差异** | `git pull`、`checkout`、`merge`、`rebase`、`reset`、分支切换 | 比较索引记录的 `meta.last_git_tree` 与当前 `HEAD^{tree}`；有变化则 `git diff --name-status -z -M <old> <new> -- docs/ptask` 得到 A/M/D/R 路径集并入队；全部处理完才推进 `last_git_tree` | 旧树对象被 gc/强推丢失时无法 diff → 退回 S3；只看提交树，未提交的工作树改动靠 S1/S3 |
| **S3 stat 对账** | 冷启动、守护中断后恢复、事件溢出、显式校验、定期兜底 | 按白名单枚举候选路径，逐个 `stat` 与 `files` 行比较四元组 `(mtime_ns, size, ino)`；不一致才入队解析；索引里有而磁盘没有的路径 → 删除/级联；能匹配的**不读内容** | 需要遍历目录条目（O(N) 次 stat）；发现不了"mtime、size、ino 全保持不变"的篡改，交给深度校验 |

**因此 mtime 的角色是过滤器，不是发现器**：

- 拿到候选路径后重读文件并算 `sha256`；哈希与索引一致（如 `touch`、git checkout 仅改 mtime、文件被改回原样）→ 只更新 `files` 的 stat 列，不动实体行与 FTS。
- 哈希不一致 → 执行 §4.3 单文件 upsert。
- **不能只靠 mtime**：删除/重命名后没有文件可 stat；`unzip`/`robocopy`/`rsync -t` 会保留 mtime；文件系统时间戳粒度与同刻写入可能掩盖修改。这些场景分别由 S1/S2 与深度校验覆盖。

**何时跑 S3**：

- 每次 CLI 命令需要最新读时，若守护在线则请求它先排空队列；守护不在线时，CLI 自己成为同步者：先看 git 树是否变化（S2），排空 `dirty_paths`；若自上次对账以来进程从未在监听（新进程启动），跑一次 S3。守护进程常驻时，启动时跑一次 S3，之后由 S1/S2 驱动；可配置低频（如 5 分钟）对账作为兜底。
- 结论要诚实：**"改一个文件不触发全量扫描"成立的前提是守护在线或 CLI 自己知道改了哪个文件**；进程停机期间的外部改动，下次启动必然有一次 O(N) stat 对账才能发现，但不会重读/重写未变化的文件。这属于"元数据遍历"，不是"全量重建索引"。

### 5.2 单文件处理管线

```text
path 出队
  → classifyPath(path)                 # 非法/忽略 → 丢弃
  → stat_before
  → 不存在 → 处理删除（含目录前缀级联）
  → readFile → parse frontmatter + body → validate(kind,id,路径一致)
  → sha256(content) 与 files.sha256 比较
      相同 → 只更新 stat 列（若 stat 变了）
      不同 → 单文件事务 upsert（§4.3）
  → stat_after；若与 stat_before 不一致（读期间又被改）→ 重新入队重试
  → 记录 stat_after 作为该内容的 stat；若 mtime 落在同刻窗口 → racy=1（下次对账重读并清标记）
  → 删除 dirty 行：DELETE ... WHERE path=? AND seq=?（若期间有新事件推高了 seq，则保留待下一轮）
```

解析失败/校验失败：写 `sync_errors`，不触碰实体表；若该 id 此前有有效行，则保留旧行但置 `invalid=1`（查询默认排除，界面可显示"文档失效"），不拿旧数据冒充最新。若是新文件则只有错误记录。文件修好后下次同步自动清错恢复。

### 5.3 新增、修改、删除、重命名

| 情形 | 识别 | 索引处理 |
|---|---|---|
| **新增** | 白名单路径不在 `files` 中（事件/git A/对账发现）；或同路径原有 id 被换成新 id | 解析并插入实体行 + 关系行 + FTS + `files`；若 id 已被另一现存路径占用 → 见"重复 ID" |
| **修改** | 事件/ git M/对账 stat 不一致 | 哈希变化 → 单文件 upsert；内容中 `id` 被改 → 旧 id 删除 + 新 id 插入（同一事务） |
| **删除** | 事件 unlink、git D、对账发现 `files` 有记录而路径不存在；目录消失按前缀级联 | 删实体行 + 关系行 + FTS + `files` 行；引用它的其它文件**不改**，悬空依赖由查询暴露。即使被删的是 done 任务也照删（文件为准） |
| **重命名/移动（同 id）** | git R 直接给出 old→new；文件系统事件则在一个防抖批次内把消失路径 D 与新路径 A 按 **id** 配对（不是按内容哈希） | 视为移动：更新实体行 `path` 与 `milestone_id`/`version_id`（跨目录即改归属），更新 `files` 行；内容哈希没变则不需要重写 FTS/关系行。跨里程碑移动只是归属变了，不要求目标里程碑 `info.md` 先存在（缺失只报健康问题） |
| **改名同时改 id** | 新文件解析出 id2，旧 id1 消失 | 删除 id1 + 插入 id2（两个实体，本质是新任务），同一批次内完成 |
| **重命名/删除里程碑或版本目录** | 目录名就是 ID：git 表现为目录内 `info.md` 与所有任务的 R/D/A；fs 表现为成批事件 | 先按任务 ID 配对成"移动"并逐条改归属，**级联删除只作用于本批次中没有配对到新路径的剩余行**。新目录 `info.md` 的 `id` 必须等于新目录名：相等则是"旧里程碑删除 + 新里程碑新增 + 任务批量移动"；不等则新 `info.md` 无效，其下任务若仍能找到新路径就继续以路径为归属（父里程碑缺失只报健康问题），找不到新路径的按前缀级联删除。整目录消失且无新路径即全部按前缀级联删除 |
| **重复 ID**（两个现存文件同一 id，如复制任务文件到另一里程碑） | 解析时发现 id 已存在于另一存活路径 | 不做"谁赢"的猜测：该 id 标为冲突，两个文件都不进入正常查询（`sync_errors` 列出两条路径 + id）；解决其一后自动恢复 |
| **文件名 ≠ frontmatter id** | 校验 | 不按错误 id 索引：错误记录 + 旧行标记失效；提供显式命令（如 `ptask index fix-names`）建议重命名，同步本身不自动改文件 |
| **仅 mtime 变（touch / checkout）** | 事件或 git M | 重读后哈希相同 → 只更新 stat 列，实体行/FTS 不写，进度与业务时间不跳动 |
| **mtime 不变但内容变** | 事件/git 能抓到则正常处理；两者都没有（守护停机期间被保留时间戳的工具改写） | 只有 `ptask index verify --deep` 能发现；见 §5.4 残余风险 |

**批次内顺序**：先处理消失路径（D / 旧路径 R），再处理新增与修改；同一 id 的移动在一次事务内完成，避免主键/唯一约束冲突。文件系统事件按"防抖窗口"聚合后再配对，避免把一次保存拆成删除+新增误判。

### 5.4 不漏扫的保障与边界

1. **三信号互补**：S1 管实时、S2 管版本切换、S3 管停机与异常；S3 同时是"索引有、磁盘无"的唯一可靠发现者（事件丢失时）。
2. **持久脏队列**：事件先落 `dirty_paths` 再处理；处理期间的新事件用自增 `seq` 覆盖更新，成功时按 `seq` 条件删除，保证"处理中又来一次修改"不会丢；进程崩溃后队列仍在。S1 溢出、锁失败、I/O 失败 → 入队 `*`，升级为 S3 对账。
3. **git 游标后推进**：`meta.last_git_tree` 只在本次 diff 的所有路径都已"处理完成"（成功写索引，或已明确记为解析错误）后才推进；中途崩溃则下次从同一 diff 重来，幂等。
4. **读一致性**：读前读后各 stat 一次，变化则重试；记录的 stat 必须是所读内容对应的那次。**racy 窗口**：文件 mtime 距读取时刻不足 2 个时间戳刻度时标 `racy=1`，下次 S3 强制重读，防止"同一刻度内又写了一次、mtime 没变"。
5. **深度校验兜底**：`ptask index verify --deep` 读取并哈希全部文件、重解析并逐字段/逐行与索引比对（也覆盖有人手改索引库、索引代码 bug 导致的字段漂移），比中即修正。可在空闲时低频自动跑，也可手动。这是 mtime、watcher、git 都覆盖不到的"保留时间戳的离线篡改"的唯一发现手段。**残余风险明确写进文档：守护停机 + 非 git 变更 + 工具保留 mtime，且未运行深度校验时，可能漏一次修改直到下次深度校验。**
6. **分类函数唯一**：S1、S2（paths `docs/ptask`）、S3 共用 `classifyPath`；临时文件、编辑器 swap、非白名单 md 一律忽略，不会因临时文件触发误删/误报。
7. **git 边界**：diff 用树对象而非提交范围（`oldTree..newTree` 的普通 diff 即可，合并/rebase/强推同样成立）；旧树对象不存在 → S3。`stash`/`discard` 只改工作树不改 HEAD，由 S1/S3 覆盖。
8. **工作树隔离**：索引按工作树根定位；在哪个工作树里运行就只索引那个工作树的 `docs/ptask`。
9. **多写者互斥**：文件写入加项目级写锁；同步索引单写者；ID 分配用索引最大值 + 独占创建，避免两个进程拿到同一新 ID。
10. **对账频率**：常驻守护低频 S3（如 5 分钟）只是兜底成本（N 次 stat，千级文件毫秒级），不读内容；可配置关闭，靠启动/显式校验。

### 5.5 git pull 后只扫描变更文件（时序）

```text
（拉取前）索引已记录 last_git_tree = T0
用户/代理执行 git pull / merge / rebase / checkout
HEAD^{tree} 变为 T1（≠ T0）
  → old = meta.last_git_tree（缺失则 S3 全量对账）
  → git diff --name-status -z -M T0 T1 -- docs/ptask
       输出示例：M\0docs/ptask/v0.3.1/M-0045/info.md\0
                A\0docs/ptask/v0.3.1/M-0046/T-0456.md\0
                R100\0…/M-0045/T-0410.md\0…/M-0046/T-0410.md\0
                D\0docs/ptask/v0.2.0/M-0033/T-0310.md\0
  → 每条路径入 dirty_paths；按 §5.2 从工作树读最终内容并应用（不是从 git show 读旧 blob）
  → 全部处理完：meta.last_git_tree = T1
```

- 拉取后索引只解析 diff 里出现的文件；其它文件不动一行。
- 读工作树的最终内容：若该路径还有未提交的本地修改，索引反映的就是眼前这份文件（文件为源），而不是刚刚提交的版本；本地未提交修改由 S1（监听）或 CLI 写入时的定向入队覆盖。
- 触发方式：推荐 git hooks（`post-merge`、`post-checkout`、`post-rewrite`）调用 `ptask sync --git` 非阻塞入队；没有安装 hook 时，守护进程轮询 `.git/HEAD` 与引用变化，或下次任意 ptask 命令在打开索引前检测树变化并执行上述流程。
- 首次克隆/缓存丢失时没有 T0，只能冷启动全量（§6）；`git pull` 的增量保证以"该工作树之前建过索引"为前提。

---

## 6. 首次建立与空索引初始化

触发条件：索引文件不存在、表为空、`PRAGMA user_version`/`engine_ver` 不匹配、被标记损坏、或显式 `ptask index rebuild`。**"索引为空"绝不等于"所有文件都删了"**，两者走不同路径：

```text
打开索引，检查 meta.initialized
├─ 未初始化 / 版本不匹配
│   ├─ 仓库里有旧的 SQLite 主数据（当前 4.x 的 tasks/state_json）且 docs/ptask 无实体文件
│   │     → 不自动开工：提示先执行一次性迁移 `ptask migrate files`
│   ├─ docs/ptask 有候选文件 → 冷启动全量建索引（一次）
│   └─ docs/ptask 不存在或为空
│         ├─ 显式 ptask init：物化 v0.1.0/info.md 与 _pool/default/info.md（同步自身不写文件），再建索引
│         └─ 其它命令：空索引 + 提示尚未初始化，不静默补文件
└─ 已初始化 → 正常增量：S2 树差异 → 排空 dirty → 必要时 S3 对账
```

**冷启动步骤**：

1. 取写锁，`BEGIN IMMEDIATE` 开单个事务（或建临时库后原子替换；事务更简单，失败即回滚，不留下"半初始化"状态）。
2. 记 `T0 = now` 与当前 `HEAD^{tree}`（unborn 分支则记空，首次提交后再补）。
3. 按白名单枚举全部候选路径，逐个解析、校验、生成行，写 `files`（stat 取读取后的值 + sha256）。
4. 对 mtime 距 `T0` 不足 2 个刻度的文件标 `racy=1`，提交后立即再读一轮，兜住"扫描期间又被写"的文件；建索引期间到达的监听事件保留在 `dirty_paths`，提交后排空。
5. 写 `meta.initialized=1`、`last_git_tree`，提交。全程任一步失败回滚，下次仍是"未初始化"。
6. 同步启动前先启动监听并记录事件，再枚举，避免"开始扫描之后才发生的改动"漏事件。

**冷启动成本**：O(N) 次解析，当前项目约 300 文件，预计远小于 1 秒；以后即使数千任务也只在建库/升级时付一次。首次克隆后第一次运行同理。

**一次性迁移（从现有 SQLite 主存 → 文件）**：

1. 停写（停守护进程与所有 ptask 写命令），对现有全局库做快照备份。
2. 导出：`state_json.org.versions → vX/info.md`；`org.milestones → {version}/M-xxxx/info.md`，`default → _pool/default/info.md`；`board.tasks + archive.tasks → {version}/{milestone}/T-xxxx.md`（`milestoneCode` 换为路径、`archived` 保留为字段）；`tags` 汇总。**`history` 不导出（D3：不保留流水账）**，旧库只读备份里仍可查到切换前的记录。
3. 干跑对账：把生成的文件用正式解析器读回，与备份库逐实体逐字段比较（规范化后深度相等）、数量/ID/引用一致；再用文件冷启动建一份新索引，抽样跑现有只读命令比对返回结构。
4. 切换：写入方改为"写文件 → 同步单文件"，新索引成为读路径；旧库保留只读备份，回退 = 回滚提交 + 恢复旧库。
5. 历史 `revision`/`nextId`：实体 `revision` 带入 frontmatter；全局计数器废弃，按索引最大值重新推导。

---

## 7. 文件与索引不一致时的判定与修复（文件为准）

**不变量**：`索引 = f(文件集合与内容)`。任何不一致都是索引错，修复只动索引，不动文件。

| 症状 | 发现方式 | 处理 |
|---|---|---|
| 文件在、索引无行 | 事件/ git A / S3 枚举 / 深度校验 | 解析并插入（§4.3） |
| 索引有行、文件已不存在 | 事件 unlink / git D / S3 枚举（关键：事件丢失时只有 S3 能发现） | 删除实体 + 关系 + FTS + `files`；目录消失按前缀级联 |
| stat 变了（被 touch/checkout/真实修改） | 事件 / git / S3 | 重读：哈希同 → 只更新 stat；哈希异 → upsert |
| stat 没变但内容变了 | 事件或 git 能抓到；都抓不到时仅深度校验 | upsert；并把 `files` 的 stat 更新为新值 |
| 索引行字段与文件不一致（索引 bug、手改索引库、旧 engine） | 深度校验（重解析并与行比对）；`engine_ver` 升级 | 按文件重建该行；版本整体不匹配则 `rebuild` |
| FTS 与实体不符 | 深度校验 / 重建 | 按实体行重写 FTS |
| 解析失败（YAML 坏、kind/id 与路径不符、重复 ID） | 单文件解析 | 入 `sync_errors`；旧行置 `invalid=1` 且查询排除；新文件只有错误；其余文件照常同步；文件修复后自动恢复 |
| 父实体缺失（任务所在里程碑/版本目录没有合法 `info.md`；`default` 或 `v0.1.0` 文件被删） | 校验/健康检查 | 任务仍按路径入索引（`milestone_id`/`version_id` 为目录名），JOIN 时父信息为空；`ptask doctor` 报缺；不自动补文件 |
| 悬空引用（依赖/前置/父任务指向已删 ID；里程碑依赖成环；多个 active 版本） | 查询/健康检查 | 索引照实反映，`doctor`/进度数据告警；写入命令仍严格拒绝制造新的违规 |
| 索引库损坏 / 无法打开 / schema 版本过高或过低 | 打开时 | 丢弃重建（冷启动）；损坏文件改名留作诊断 |
| 工作树根解析错（在非项目目录误开索引） | 打开前校验根 | 拒绝执行，避免把"路径不对"误判为"文件全删" |

**修复入口**（均为显式命令，自动增量修复是默认行为）：

- `ptask sync` / 任何命令的读前 ensure：排空队列 + git 差异；必要时 S3。
- `ptask index reconcile [--deep]`：S3 stat 对账；`--deep` 额外全量哈希 + 重解析比对。
- `ptask index rebuild`：删索引表/文件 → 冷启动。
- `ptask index status` / `ptask doctor --index`：已索引文件数、待处理脏路径、解析错误、重复 ID、上次对账/上次 git 树。
- 修改源文件的"修复"（如按 id 重命名文件）单独提供、显式执行，**同步永不自动做**。

**为什么同步"宽进严查"**：文件可能正处于合并冲突、手改中途或刚被 git 恢复到旧版本；若因某文件违反业务规则就拒绝同步，会让整个索引停在旧状态、更难发现。所以同步只保证"索引如实反映每个可解析文件"，业务不变量由写入命令把关，健康问题由 doctor 暴露。

---

## 8. 写入路径与落地要点

1. **读路径**：所有查询先 ensure fresh（守护在线则等它排空到当前；否则自己按 §5.1 执行），再从索引 JOIN 读取；返回结构保持现有 `--json`/HTTP 形状（从 `data_json` + 派生列拼装）。
2. **写路径**（每条 ptask 命令）：用当前索引做业务校验 → 生成新文档对象 → 确定性序列化 → 原子写文件（**文件落盘即提交点**）→ 入队该路径并同步/异步应用索引 → 返回。索引应用失败不回滚文件，命令可提示"索引待修复"，下次读取自愈。
3. **多文件操作**（如删里程碑要连带处理任务、批量归档）：没有跨文件事务。用项目写锁串行化，并把操作意图写入 `<git-dir>/ptask/ops/` 日志：写完一个文件记一步，崩溃后下次启动按日志重放剩余步骤（幂等：写入内容由操作参数确定）。操作设计成尽力幂等的；部分完成时文件仍是事实，索引最终收敛。
4. **纯单文件操作尽量多**：建任务（1 个新文件）、改状态/备注/完成（1 个文件）、任务跨里程碑移动（重命名 1 个文件）、版本/里程碑字段修改（各自 `info.md` 1 个文件）。
5. **ID 分配**：`SELECT max(序号)` 自索引推导 + 目标文件独占创建（`flag: 'wx'`）占位；冲突则重试下一个。删除版本/里程碑不回收序号。
6. **模块落点（建议）**：
   - `lib/docs/layout.js`：`classifyPath`、路径 ↔ 实体位置、路径安全校验。
   - `lib/docs/codec.js`：frontmatter 编解码、三类文档的 parse/serialize/normalize/validate（复用 `model.js`、`org.js` 的归一化与校验规则）。
   - `lib/index/schema.sql` + `lib/index/db.js`：建库、打开、版本检查、meta。
   - `lib/index/apply.js`：单文件事务 upsert/delete/move（§4.3）。
   - `lib/index/sync.js`：脏队列、防抖、S1 监听、S2 树差异、S3 对账、冷启动、racy 处理、锁。
   - `lib/index/verify.js`：深度校验与修复。
   - `lib/daemon/`：成为工作树同步引擎的宿主；CLI 无守护时复用同一库。
   - `lib/database.js`、`lib/service.js`、`lib/org.js`、`lib/tags.js`：主存读写改走文档层；全局登记与 git 监控表保留，`history` 表停止追加。
   - `lib/cli/`：新增 `index` 子命令组与 `sync --git`；`ptask doctor` 增加索引健康项。
7. **服务层返回值与业务时间**：`updatedAt`/`revision` 仍由命令写入决定，不因索引重建变化。原先进度页时间线、燃尽图、活动统计依赖 `history` 事件流；D3 已决定不保留流水账，这些读取需改为从 git 提交记录推导（提交时间、改动文件、提交说明）或调整/下线对应展示，作为 P4 读路径切换的明确工作项，不能沿用旧口径。

---

## 9. 验收与测试矩阵

验收口径：**"只更新该条目"= 不枚举全树、不读其它文件内容、不写其它实体的行与 FTS；索引按变更路径写入。**

| # | 场景 | 期望（可断言） |
|---|---|---|
| 1 | 冷启动，N 个文档 | 解析 N 个文件；N 条实体行；`meta.initialized=1`；二次运行 0 次解析 |
| 2 | 修改一个任务文件（如改 status） | `files` 读计数 = 1；`tasks` 更新 1 行；`task_tags`/`task_deps`/FTS 只重写该 id；其它 行不变；写入计数远小于 N |
| 3 | 新增一个任务文件 | 仅该路径解析；仅新增 1 条任务行 + 关系/FTS + `files` 行；列表/就绪查询立即可见 |
| 4 | `touch` 一个文件（内容不变） | 解析 1 次、哈希相同；只更新 `files` 的 stat 列；实体行/FTS 0 写入；`updatedAt/revision` 不变 |
| 5 | 删除一个任务文件 | 事务内只删该实体行/关系/FTS/`files`；依赖它的任务在就绪/健康查询里显示悬空，不被自动改写 |
| 6 | 文件系统重命名（同 id，同目录/跨里程碑） | 按 id 配对为移动；无新增实体；跨里程碑时仅 `milestone_id`/`version_id`/`path` 变化；FTS 不重写 |
| 7 | git 拉取改了 k 个文件 | 只解析 diff 列出的 k 条路径；`meta.last_git_tree` 推进；未列文件无 stat/解析/行写入 |
| 8 | git 重命名（R）与删除（D） | R 按移动处理；D 删除实体并级联；整目录重命名按 §5.3 |
| 9 | 拉取中途失败/进程崩溃 | `last_git_tree` 未推进；重启后从同一 diff 幂等重放；无漏、无重复行 |
| 10 | 解析期间文件又被写 | 前后 stat 不一致 → 重试；最终索引等于磁盘最终内容（以收尾时的重读为准） |
| 11 | 事件到达时正在处理同路径 | 旧 seq 处理完不删新脏行；下一轮再处理；最终一致 |
| 12 | 监听溢出/守护停机后出现修改与删除 | 启动 S3 对账全部补齐（含仅删除、无事件的情况） |
| 13 | 保留 mtime 的离线修改（守护停机） | S3 不保证发现；`verify --deep` 哈希比中并修正（文档写明残余风险） |
| 14 | 坏 YAML / id 与文件名不符 / 两个文件同 id | 其它文件正常同步；违规项进 `sync_errors`，旧行失效标记；修复文件后自动恢复 |
| 15 | 删掉索引文件或升级 `user_version` | 下次打开冷启动重建，结果与原始索引逐行等价（除 `indexed_at` 等时间戳） |
| 16 | 只手改索引库某字段 | `verify --deep` 重解析比对发现并修正；日常增量不保证发现（非威胁模型） |
| 17 | 业务不变量破坏（两个 active 版本、删掉 `_pool/default/info.md`） | 同步不拒收，索引照实；`ptask doctor`/写入命令报错 |
| 18 | 多进程并发写同一工作树 | 写锁串行；ID 不撞号；索引单写者；无 `SQLITE_BUSY` 泄漏为数据错误 |
| 19 | `git pull` 前未建过索引（新克隆） | 首次全量冷启动；第二次起增量 |
| 20 | 性能基线（合成 2000 任务） | 单文件修改：解析 1、写行 ~1；S3 对账：2000 次 stat、0 次读取；冷启动 < 数秒 |

测试用外部观测断言"为什么没扫别的文件"：在 `readFile`、parse、事务入口包计数钩子（测试注入），并核对 SQLite `total_changes()`；另设一组集成测试用真实 `git` 临时仓库跑 pull/merge/rename/delete 五种历史形状。

---

## 10. 分阶段实施建议（设计确认后）

| 阶段 | 内容 | 出口判据 |
|---|---|---|
| P0 | 本方案确认；定下 §11 决策 | 决策记录写回台账 |
| P1 | 文档层：`layout.js` + `codec.js`（三类 parse/serialize/validate/normalize） | 用当前真实库导出的黄金样例做"对象 → Markdown → 对象"逐字段往返全等；序列化两次字节一致 |
| P2 | 索引层：schema、冷启动、单文件事务 | 测试矩阵 #1、#3、#5、#15 通过 |
| P3 | 同步引擎：脏队列、S1 监听、S2 git 树差异、S3 对账、racy、锁 | #2、#4、#6–#14、#18、#20 通过 |
| P4 | 读路径切到索引 + `index` 命令 + doctor 健康项 | 现有只读命令/页面返回结构与快照一致；#16 通过 |
| P5 | 写路径切到文件 + 迁移命令 + 对账报告 | 迁移干跑逐字段一致；写后立即可查；回滚演练通过 |
| P6 | git hooks、守护常驻监听、清理旧主存写入路径与文档/技能更新 | 端到端：改文件/`git pull` 后无需手动操作即最新 |

---

## 11. 待确认决策点

| # | 决策 | 建议 | 备选与代价 |
|---|---|---|---|
| D1 | 增量变更发现机制 | ✅ **已确认**：事件 + git 树差异为主，启动/异常时 stat 对账兜底（本文方案） | 每次同步遍历全树 stat 对比：无需常驻监听也能发现任何增删改，但每次读取/写入都有 O(N) 目录遍历；纯 mtime 扫目录：无法可靠发现删除/重命名与保时间戳修改，不推荐 |
| D2 | 需求池与归档位置 | ✅ **已确认**：`_pool/default/` 承载不归属任何版本的 `default` 里程碑；归档任务留在原里程碑目录只改 `archived` 字段。另：台账已按老板 2026-12-29 决定新增 `v0.0.0`「需求池」特殊版本（planning，不激活）及其里程碑 `M-0046 待排期评估项`，其下任务按普通版本目录 `v0.0.0/M-0046/…` 存放 | 归档搬到 `_archive/` 目录：多一次重命名与历史路径变动；若把 `default` 里程碑也并入特殊版本，则需同步改 `_pool/default` 的落盘位置并使 `default` 不再是版本外里程碑（业务规则变更，本次不做） |
| D3 | 历史/时间线归属 | ✅ **已确认（2026-12-29）**：不保留逐条事件流水，只靠 git 提交记录看变化；`_history/` 不纳入白名单，`history` 表停止追加，现有记录留在旧库只读备份。影响：依赖事件流的进度时间线/燃尽/活动统计在 P4 改为从 git 记录推导或调整/下线 | ~~`_history/YYYY-MM.ndjson` 追加文件~~、~~v1 暂留 SQLite 辅助~~ 均未采纳 |
| D4 | 直接改文件 / git 删除 done 任务的效力 | ✅ **已确认**：文件为准，删了就从索引消失；不变量只由 `ptask` 命令守住，`doctor` 暴露违规 | 给 done 任务加"删除保护"：需定义删除墓碑与例外清单，违背"文件为唯一来源"的简单性 |
| D5 | 任务身份与归属 | ✅ **已确认**：`id` = frontmatter = 文件名；里程碑/版本归属 = 路径，frontmatter 不重复写 | 在 frontmatter 也写 `milestoneCode` 并由其决定归属：与目录冲突时还要裁决，双来源 |
