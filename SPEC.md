# SPEC：ptask 任务插件设计规格

> **适用范围：** 本文件描述仓库当前 **0.5.0 代码基线**（版本域基线 `v0.1.0`）的数据结构、命令、状态机、界面与迁移契约。本文件保留部分 0.5.0 前的历史设计细节（文中标注为历史/当时口径）；**现行公开 CLI、使用方式与协作规则以当前代码、`ptask --help --all` 与 README/HELP/PROJECT-LEADER/VERSIONING 为准**。
>
> **历史基线（2026-12 早期，已废止）：** 通用技能曾包含 `project-task-board` 与 `boss-communication` 两份旧技能，安装/状态/移除只由旧 `ptask skill` CLI 负责。两份旧技能、旧 `ptask skill`、任务页与任务模式预设均已在 0.5.0 退场；现行只保留唯一跨宿主薄 skill `skills/ptask-workflow`（含 `references/doc-writing.md`），用 `ptask skills install` / 设置页「技能」标签页安装。
>
> **2026-12-30 更新（v0.5.0 改写）：** 当前实现为 `ptask` CLI（**10 命令 / 36 动作**：`mcp` 已移除、新增 `skills install` 与只读 `version lint`）+ 唯一跨宿主 skill `skills/ptask-workflow`（v0.5.1，含文档规则与 `references/doc-writing.md`）。任务模式预设、授权档位/负责人策略（policy/limits）、SuperAgent、任务页与旧双技能均已随 0.5.0 移除；设置页只保留「技能」「内容与索引」「显示与数据」三个分组。本文件部分章节仍保留旧基线描述（如 §8 旧命令面、§15 旧双技能说明、早期代码版本与页面细节），已在相应位置标注历史；以当前代码、CLI 帮助和 README/HELP 为准。
>
> **代码基线回顾：** 当前 0.5.0 代码基线沿用任务依赖与就绪、开工简报、任务上下文、Actor 与（自动探测的）Git、任务库 v4／归档 v3／组织文档 v2／标签 v1 数据版本与扩展退出码。早期 4.0.0 的三层组织（里程碑、阶段、任务，嵌套 ≤ 5）已在 org v2 重构后改为 版本→里程碑→任务（见 §4/§5/§19）；阶段层与旧历史基线仅属兼容口径，现行版本域默认格式为 `v{x.y.z}`、基线版本为 `v0.1.0`（规则见 §4.2 与 §19 第 14 条）。

## 1. 定位与边界

- **项目级**：数据属于项目，不是全局任务池。项目 = 会话工作目录解析出的项目根；同一项目的多个会话共享同一份任务。共享不等于无主：每次调用解析**会话标识**（`PTASK_SESSION` > DSH 注入的 `DSH_SESSION_ID`），任务记录创建/持有会话，认领与完成按会话防护（见 §9「会话标识」）。
- **按需使用的协调工具**：`ptask` 是项目级任务的唯一命令行入口，但不是所有动作都必须登记。纯问答、一次性检查和不需保留的小动作可直接完成；简单明确任务可先做后补记；复杂需求先给方案、里程碑和验收，确认后再开发。`todo_write` 管当前会话计划，`team_task_*` 管多 agent 分工。
- **版本-里程碑组织（org v2）**：版本(version) = 一次迭代/发布火车（默认编码 `v{x.y.z}`，新项目自动 `v0.1.0`，默认次版本递增下一个 `v0.2.0`、修订版显式写如 `v0.1.1`；项目可在 `docs/ptask/config.json` 的 `versioning` 节点自定义格式；版本号即发版号，同一时刻仅一个 active，基线 `v0.1.0` 不可删除）；里程碑是版本内对外可验收的交付检查点——少而稳定，来自项目计划/合同节点/发布节点；关闭须附验收证据，user/customer 签收方式另须签收凭证。任务管可执行叶子，通过 `milestoneCode` 直接归属里程碑（子任务为 parentId 可选层，深度 ≤ 5）；阶段层已弃用（2026-12-28 决策，历史阶段数据整体丢弃）。跨里程碑只依赖能力契约，任务默认独立，不为了形式强挂关系；明确属于当前版本的新工作直接映射当前版本的里程碑，不强制建组织。**无版本归属的 `default` 里程碑保留并统一改名「需求池」**：内部编码不变、永远不可删除、`versionCode=null` 不归属任何版本，显示名为「需求池」，用来收存临时想法、临时需求或创意；临时想法、临时需求或创意用 `ptask task create --title "..."` 放入需求池（不指定里程碑，缺省归 `default`），需求池条目**不计入当前版本进度/版本清空**；版本迭代时从需求池**选择性认领**——`ptask task update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作直接挂当前版本里程碑（`ptask task create --title "..." --milestone <M-xxxx>`）。任务以「当前版本清空」为目标：active 版本全部里程碑的叶子任务 done 即版本可发版。**创建时写清预期目标（不新增字段）**：版本创建 `--description` 必填（目标（一句话价值）/ 范围 / 验收口径）；里程碑创建 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、`--criteria`（验收标准）建议填写（缺失只软警告）；它们是版本说明 / 里程碑版本文档的预期目标，交付/发版时只对照预期目标写实际结果、不重新定义目标（详见 `docs/VERSIONING.md` §3.4）。**版本文档按里程碑编写**：每个里程碑在交付/验收时写 `docs/versions/${version}_M-xxxx.md`（完整里程碑编码，如 `docs/versions/v0.1.0_M-0031.md`，按「关键变更 / 验证 / 注意」组织，写作标准见 `skills/ptask-workflow/references/doc-writing.md`），任务不再写版本说明；版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿，发版时定稿并归档里程碑文档到 `docs/versions/archive/${version}/`（保留可恢复副本与 `manifest.json`，活动目录只留 `${version}.md`，详见 §4.2 与 `docs/VERSIONING.md`）；`ptask version lint [code] [--all]` 只读校验版本文档篇幅/固定标题/过程词，发版前告警。文档只写最终状态、整篇重写、禁用 `--append`、不逐任务追加（见 `skills/ptask-workflow/references/doc-writing.md`）。closeout/status 附里程碑健康警告（单任务/待验收/长期停滞），只提示不门禁。
- **不是**：需求管理、测试用例系统、业务验收或发布审批的替代；也不是 Jira 式多人协作系统（无评论/附件/多人指派）。提示词不产生代码尚未实现的状态或链接能力。

## 2. 交付形态

- 包：`dsh-project-task`（目录 `dsh-plugins/dsh-project-task`），bin 为全局命令 `ptask`。
- Host 半边：项目解析、以项目 `docs/ptask` Markdown 实体文档为事实源的账本（SQLite 仅作热索引/缓存，全局 `~/.config/ptask/ptask.sqlite` 保存项目登记、用户名、设置与旧 SQLite 模式项目数据）、CLI、只读视图 HTTP 与设置／备份操作接口。运行要求 Node.js ≥ 24，使用内置 `node:sqlite`。
- Client 半边：`plugins.bundle.config` 插件页原生配置区（key=`dsh-project-task`）与会话页头部 `conversation.session.header.utilities` 的「项目进度」图标按钮（`id=project-progress`、`order=10`）。按钮点击后解析该会话项目并在右侧栏页内 Browser 标签打开「项目进度」URL 页；已有同链接的 Browser 标签时聚焦复用，不叠开重复页。**不注册** `conversation.view` 任务标签页、`sidebar.panellist` / `main`、`settings.section`、嵌套行配置，也不注册右侧栏页类型/引导胶囊（原 `sidebar.right.pane.tab` 项目进度 dock tab 已移除）。
- **不再注册任何 model-facing `ptask_*` 工具**；CLI 是唯一任务写入入口，项目 `docs/ptask/` Markdown 实体文档为唯一事实源（SQLite 仅索引/缓存）；会话页头部进度按钮只读取 `/progress-link` 的 `detail` 链接信息，进度自动打开观察器只读取 `/progress-watch`（按当前会话 doing，不依赖任何预设）。插件配置区只允许保存技能、活跃索引、用户名与导入／导出 JSON 备份；任务模式/权限/limits 设置分区已随 0.5.0 移除。

## 3. 项目解析

输入是会话或 CLI 的 cwd，输出项目根：

1. 从起点向上最多 9 层，**先逐级查询全局 SQLite `projects.project_key`**，命中最近祖先即返回其规范 `root`；不检查任何快照文件；
2. 未命中时，仅为兼容尚未导入的旧项目，再整条链找旧 `docs/ptask/tasks.json` 标记；它只用于触发首次迁移，成功后即删除；
3. 再未命中，找最近的 `.git` 作为新项目根；都没有则用 cwd。首次初始化只创建 SQLite 数据，不创建任务 JSON 快照。

CLI 可用 `--root DIR` 覆盖；`PTASK_ROOT` 次之。UI 侧由 Host 用 `workingDirectory.get(session)` 解析，浏览器不传路径；解析失败 → `NO_PROJECT`。

## 4. 数据模型

### 4.0 文件为源（docs/ptask Markdown）、SQLite 索引/缓存与显式 JSON 备份

- **事实源（文件账本）**：已有 `docs/ptask` 实体文档的项目，版本 `docs/ptask/<版本>/info.md`、里程碑 `M-xxxx/info.md`、任务 `T-xxxx.md`（需求池 `_pool/default/`）等 Markdown 文件是唯一事实源；`ptask` 写入由 `lib/ledger/file-ledger.js` 落盘实体文档并同步索引。这些文件可直接查看、diff 与提交到 Git。
- **SQLite 只做索引与缓存**：项目级热索引在 `docs/ptask/_index/hot.sqlite`（可重建，供列表与进度页快速读取并做增量同步）；全局 `~/.config/ptask/ptask.sqlite`（可用 `PTASK_DB_PATH` 覆盖用于隔离／测试）保存项目登记、用户名、设置以及尚未迁移到文件账本的旧项目数据；`PRAGMA user_version = 2`（org v2）、WAL、busy timeout、外键开启。全局表结构仍为 `projects`、`tasks`、`history`、`settings`（旧 SQLite 模式与登记/设置使用）。
- `ptask` 的领域校验、状态机和导出仍在服务层；`lib/database.js` 的 `SqliteTodoStore` 代理两种模式：`docs/ptask` 实体文档存在的项目走文件账本（读/写实体文档 + 热索引），其余旧项目走全局 SQLite 行，可用 `ptask migrate files` 迁移为实体文档。
- **项目内不再生成或保留任务 JSON 快照文件。** 原 `docs/ptask/tasks.json`、`archive.json`、`milestones.json`、`tags.json`、`history.jsonl` 仅作为以下两种兼容输入：首次发现旧项目时导入，或用户显式提供备份文件导入。正常 `init`、任务变更、备份导出、备份导入均不写项目快照。§4.1–4.5 的旧文件结构只用于描述旧输入与备份包 `files` 内的兼容载荷。
- **兼容导入与删除**：`ensureProject` 在项目行缺失时读到旧文件，先解析校验全部相关旧文件，再在单一 SQLite 事务写入项目行、任务、归档、组织、遗留标签、时间线；仅在 COMMIT 成功后才逐个删除旧文件。解析、结构校验或写库失败则事务回滚／不提交，原文件一个不删，错误消息追加「旧快照已保留在原位置：…」及明确路径，修复后可重试。删除本身失败不影响已提交数据，也不回滚；遗留文件会留在原处。已有 SQLite 行时不再读取旧文件；`migrate --dry-run` 不写库、不删文件，也不触发自动登记。
- **备份包** `ptask.snapshot` schema 2（org v2）：`{kind, schema, exportedAt, project, revision, files:{"tasks.json":…,"archive.json":…,"milestones.json":…(org v2 文档),…}, history:[…]}`。仅显式导出时由 SQLite 生成并作为下载／stdout 载荷，不写项目文件。导入同时接受完整备份包与裸 `tasks.json`；schema 1 的旧包可导入（阶段字段忽略、组织文档内存升级）。完整包事务性替换任务、归档、组织、标签、历史，裸任务快照只替换活跃任务并保留其余部分。导入不修改输入备份文件，也不生成项目快照。在线历史只在 SQLite。

**schema 版本表（org v2 现状）**：任务库（board）`STORE_VERSION=4`；归档 `ARCHIVE_VERSION=3`；组织文档 `MILESTONE_VERSION=2`；全局 SQLite `user_version=2`；备份包 `schema=2`；JSON 传输（`admin export --format json`）`schema=2`。未来结构变化升版本并提供迁移。

### 4.1 任务记录格式（v4；旧 `tasks.json` 与备份 `files["tasks.json"]`）

```jsonc
{
  "version": 4,
  "project": "demo-project",
  "nextId": 44,
  "revision": 43,
  "updatedAt": "2026-11-04T15:00:00.000Z",
  "tasks": [ /* 见下表 */ ]
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | `T-0001` 起单调分配、不复用；只由内核分配 |
| `legacyId` | string\|null | 外部旧编号（导入保留） |
| `parentId` | string\|null | 父任务；深度 ≤ 5，禁止环 |
| `title` | string | 非空，≤ 200 字 |
| `status` | enum | `open/doing/blocked/done/cancelled` |
| `priority` | enum | `P0..P5`（P0 最高，默认 P2） |
| `urgency` | int | 遗留存储字段 `1..5`（5 最急）；CLI/UI 不再接受或展示，旧数据仍可读取 |
| `holder` | string\|null | 当前持有者；父任务恒 null |
| `milestoneCode` | string | `default`（需求池，未归版本）或 `M-\d{4,}`；org v2 任务直接归属里程碑，阶段层已弃用 |
| `tags` | string[] | 遗留标签编码数组；CLI/UI 不再接受或展示，旧 `group` 读取时仍兼容并入 |
| `notes` / `size` | string / string\|null | 自由备注 / 规模 |
| `context` | object | `{goal, progress, decisions[], openLoops[]}` |
| `dependsOn` | array | `[{id, type: hard\|soft, note}]` |
| `preconditions` | array | `[{id: pc-0001, type, params, required, satisfied, satisfiedBy, confirmedAt}]` |
| `resources` | array | `[{id: res-0001, type, title, url, note, status, supersededBy, approvedBy, approvedAt, ...}]` |
| `causedBy` / `causes` | array | `[{type: task\|feedback\|decision\|resource\|external, ref, note, by, at}]` |
| `createdBy/claimedBy/doneBy/releasedBy` | string\|null | person（git user.name）快照 |
| `createdSession` / `holderSession` | string\|null | 创建/当前持有会话标识（`PTASK_SESSION` > `DSH_SESSION_ID`；UI/宿主写回为 null）。认领/完成/释放的跨会话防护依据；旧任务无记录时沿用人员级校验 |
| `createdAt/updatedAt/statusChangedAt` | ISO string | 状态变化只动 `statusChangedAt` |
| `claimedAt` | ISO\|null | 认领时间 |
| `doneAt/doneVersion/doneEvidence` | — | 完成时间 / 版本 / 证据 |
| `archivedAt/archivedBy/archiveExempt` | — | 归档与解档豁免 |
| `revision` | int | 单任务修订号（每次写入 ++） |

`context` 结构：

```jsonc
{
  "goal": "为什么做/验收目标",
  "progress": "当前做到哪",
  "decisions": [{ "text": "...", "by": "codex:zhangsan", "at": "..." }],
  "openLoops": [{ "text": "...", "by": "...", "at": "..." }]
}
```

### 4.2 组织文档格式（org v2；版本 + 里程碑，无阶段层）

```jsonc
{
  "version": 2, "revision": 0, "updatedAt": "...",
  "nextMilestoneId": 2,
  "versions": [{
    "code": "v0.1.0", "name": "层级重构", "description": "目标（一句话价值）/范围/验收口径",
    "status": "planning|active|released|archived", "order": 0,
    "releasedAt": null,
    "createdAt": "...", "updatedAt": "...", "revision": 0
  }],
  "milestones": [{
    "code": "M-0001", "name": "默认里程碑", "description": "预期达成什么结果与范围",
    "status": "active", "order": 0,
    "versionCode": "v0.1.0", "versionSeq": 1,
    "dependsOnMilestone": [{ "code": "M-0002", "note": "" }],
    "acceptanceCriteria": ["标准一"], "deliverable": "可验收的预期交付物",
    "acceptMode": "self|user|customer", "reason": "",
    "doneEvidence": "", "signOff": "", "acceptedAt": null, "acceptedBy": "",
    "createdAt": "...", "updatedAt": "...", "revision": 0
  }]
}
```

- **版本**：默认编码 `v{x.y.z}`（`/^v\d+\.\d+\.\d+$/`，如 `v0.1.0`、`v0.2.0`），版本号即发版号；状态流转 planning → active → released，planning/active/released 可归档，archived 终态；**同一时刻仅一个 active**（发布火车）。新项目自动编号从 `v0.1.0` 起，之后默认 `autoIncrement=minor` 次版本递增（`v0.1.0` → `v0.2.0`，patch 归零）；任何显式传入且符合项目格式的编码优先（修订版显式写 `v0.1.1`）。项目可在 `docs/ptask/config.json` 的 `versioning` 节点配置 `format`/`pattern`/`autoIncrement`/`notesDir`/`archiveDir`（可选 `initial`；只有内置 `v{x.y.z}` 与 `v{x.y}` 支持自动编号，自定义正则 `pattern` 优先，其他模板/自定义正则须显式编码；非法配置报 `PARSE_ERROR`，详见 §10 与 `docs/VERSIONING.md`）。`v0.1.0` 是保留的基线版本（不可删除）；存量项目由 `ptask migrate version-v0.1.0` 将旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），历史任务 `doneVersion` 证据不改写。**创建版本时 `--description` 必填**（按“目标（一句话价值）/ 范围 / 验收口径”写），缺失报 `INVALID`；它是版本说明“一句话结论 / 本版重点”的预期目标，版本说明未写时进度页版本页头部「预期目标（版本说明对照）」与 `ptask version notes` 先展示这段预期目标。版本创建不自动附带空「默认里程碑」，里程碑按需用 `ptask milestone create` 显式创建。无版本归属的 `default` 里程碑显示名为「需求池」（`versionCode=null`、永远不可删除），用于收存临时想法、临时需求或创意；需求池条目不纳入版本进度/版本清空，版本迭代时经 `ptask task update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 选择性认领进当前版本里程碑并推进，明确属于当前版本的新工作可直接挂当前版本里程碑。
- **里程碑**：内部编码 `M-\d{4,}` 全局唯一永不改变；显示标签 `<版本号>-M<版本内序号>`（如 v0.1.0-M1）派生自 `versionCode` + `versionSeq`。新建硬门槛：`description`（预期达成什么结果与范围）与 `deliverable`（可验收的预期交付物）必填，缺失报 `INVALID`；`acceptanceCriteria`（验收标准，`--criteria`）建议填写、缺失只软警告、不拦截。三者是里程碑版本文档（模式 A）的预期目标。关闭门禁（R21）：`status=done` 必须附 `doneEvidence`，acceptMode 非 self 另需 `signOff`。
- **版本文档与版本说明（文档，不落 SQLite）**：粒度是**里程碑级**——每个里程碑在交付/验收时编写自己的版本文档 `docs/versions/${version}_M-xxxx.md`（完整里程碑内部编码，如 `docs/versions/v0.1.0_M-0031.md`；按「关键变更 / 验证 / 注意」组织（`注意` 可省略，只写限制/迁移/遗留），模式 A 约 150–300 字，写作标准见 `skills/ptask-workflow/references/doc-writing.md`）；任务不再写版本说明，任务交付由 `done --evidence/--version` 留证。里程碑版本文档与版本说明**只对照创建时的预期目标写实际结果**（达成/未达成或偏差），不重新定义目标；编写版本文档时的输入材料必须带预期目标并自检是否兑现。版本说明 `docs/versions/${version}.md` 从本版本里程碑文档汇总提炼或人工定稿（模式 B 约 300–600 字：一句话结论 + 本版重点 ≤3 + 主要变更按主题合并 + 使用与验证 + 注意事项）。`version note <code> --milestone <M-xxxx> [--title "..."] [--text "..."] [--file <path>] [--append] [--no-sync]` 写/追加里程碑文档：里程碑须存在且归属该版本（`default` 需求池或跨版本里程碑报 `INVALID`，不存在报 `NOT_FOUND`；旧版按任务编写的参数以 `INVALID` 提示改用 `--milestone`），默认同步刷新版本说明（`--no-sync` 跳过；已有无自动生成标记的人工定稿默认保留）。`version notes <code> [--json]` 查看版本说明、开发中里程碑文档与归档副本（先输出“预期目标：<版本 description>”，版本说明缺失时提示交付后对照预期目标写实际结果；`--json` 含 `expected`）。`version compile <code> [--notes-file <path>] [--force]` 自动把里程碑文档汇总为 `本版重点` / `主要变更` / `使用与验证` / `注意事项` 四节（标题与首个二级标题之间的前置说明与 `一句话结果`/`摘要` 归入本版重点，`> 一句话结果：…` 去标签转为列表项；`关键变更`/`改了什么`→主要变更，`验证`/`结果与验证`→使用与验证，`注意`/`影响与迁移`/`其他`→注意事项；未识别二级标题仍兼容归入注意事项并告警；同类合并去重，不出现逐里程碑文件名/编码/任务编号）；未带 `--notes-file` 的产物是机械草稿（带草稿横幅与机器标记，进度页标为「自动草稿 · 未定稿（禁止发布）」且不计入发版就绪）；`--notes-file` 以该稿定稿，已有版本说明是无自动生成标记的人工定稿时默认保留、`--force` 才覆盖。`version release` 先定稿版本说明（对照版本预期目标写实际结果），再把活动里程碑文档复制到 `docs/versions/archive/${version}/` 并写 `manifest.json`，确认副本存在后清理活动里程碑文档（活动目录只留最终 `${version}.md`），最后记 `releasedAt`；归档幂等、副本可恢复。`notesDir`/`archiveDir` 可在 `versioning` 中改路径。版本文档与归档只是版本域文档动作，不执行 npm publish、不改 package.json、不修改任务 `doneVersion`（详见 `docs/VERSIONING.md`）。
- **Git 推送标签**：每次 `git push` 代码前按当前 active 版本编码打 annotated tag（如 `v0.1.0`）指向本次推送提交，并随分支一起推送；**不为里程碑打 git tag**（里程碑使用台账内 `M-xxxx` 内部编码与 `<版本号>-M<序号>` 显示标签，git tag 只标记版本快照）。推送前先 `git fetch` 核对本地与远端同名标签：指向同一提交则复用，指向其他提交时不静默覆盖——active 未发版版本确认远端未变后可用 `--force-with-lease` 前移，已 `released`/`archived` 版本标签不可移动、先创建并激活下一版本再推送（详见 `docs/VERSIONING.md` §5.1）。
- **`default` 需求池（未归版本）**：`default` 里程碑显示名为「需求池」，用来收存临时想法、临时需求或创意；内部编码 `default` 不变，始终存在且永远不可删除，`versionCode=null` 不归属任何版本，不计入版本进度/版本清空；文件缺失时**读取即合成**（不写盘）；`ptask init` 写入。临时想法、临时需求或创意用 `ptask task create --title "..."` 放入需求池（不指定里程碑，缺省归 `default`）；版本迭代时从需求池选择性认领——`ptask task update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 将其移入当前版本里程碑并推进；明确属于当前版本的新工作可直接挂当前版本里程碑（`ptask task create --title "..." --milestone <M-xxxx>`）。
- **阶段层已弃用**（2026-12-28 决策）：org v2 文档不含 `stages`/`nextStageId` 字段；含 `stages` 的旧文档被 `validateOrg` 拒绝（`PARSE_ERROR`），由 `normalizeOrg` 读时内存升级或 `ptask migrate org-v2` 显式迁移（阶段实体整体丢弃，任务经旧 stage→milestone 关系改挂 `milestoneCode`）。

### 4.3 标签格式（v1，遗留兼容；仅旧输入与备份载荷）

> CLI 不再提供 `ptask tag` 域，`init` 不再创建本文件，`migrate` 不再登记旧标签；界面和常规 CLI 输出不显示标签。以下结构仅用于读取既有项目数据和兼容导出。

```jsonc
{
  "version": 1, "revision": 3, "updatedAt": "...",
  "tags": [{
    "code": "KB", "name": "知识库", "description": "",
    "aliases": ["knowledge"], "status": "active|draft|deprecated",
    "deprecatedBy": null, "createdAt": "...", "updatedAt": "..."
  }]
}
```

- 标签编码 `^[A-Za-z][A-Za-z0-9._-]{0,31}$`；任务只存编码。
- 未知标签默认自动登记为 `draft`；`tag.strict=true` 时抛 `TAG_NOT_FOUND`。
- `usageCount` 由活跃+归档任务派生，不落库。

### 4.4 归档格式（v3；旧 `archive.json` 与备份载荷）

```jsonc
{ "version": 3, "project": "...", "revision": 5, "updatedAt": "...", "tasks": [ /* 同任务结构 + archivedAt/archivedBy */ ] }
```

### 4.5 时间线（SQLite `history`，旧输入为 `history.jsonl`）

新版本不再写在线 JSONL；下列每条事件对象原样存于 `history.entry_json`，看板/组织/标签共用：

```jsonc
{ "at": "...", "revision": 44, "action": "done", "by": "codex:zhangsan",
  "taskIds": ["T-0007"], "transitions": [{ "id": "T-0007", "from": "doing", "to": "done" }],
  "before": [ /* 快照 */ ], "after": [ /* 快照 */ ] }
```

组织/标签条目用 `entity: "org"|"tag"` + `changes[]`；依赖解锁额外写 `dependency_resolved`。

### 4.6 校验

- 看板：版本必须为 4；`nextId` 正整数、`revision` 非负；任务 ID 唯一且匹配 `^T-\d{4,}$`；`priority`/`urgency`/`status` 枚内；`parentId` 存在、深度 ≤ 5、无环；`doing` 叶子必须有 holder；`milestoneCode` 必须存在于 org。
- 归档：版本 3；任务读取后强制 `status=done` 并补 `archivedAt`。
- 组织：版本 2；版本编码符合项目版本格式（`versioning`）且唯一、**同时最多一个 active**；里程碑编码唯一且除 `default` 外必须显式归属一个存在的版本；`default` 必须存在且不归属任何版本（显示名「需求池」）；含 `stages` 的文档 → `PARSE_ERROR`（提示运行 `ptask migrate org-v2`）；里程碑同类依赖不得自指、目标必须存在、成环 → `DEPENDENCY_CYCLE`。
- 标签：版本 1；编码唯一；`deprecatedBy` 合法。
- 损坏 JSON / 版本不符 → `PARSE_ERROR`，拒绝写入并保留原文件。

## 5. 版本-里程碑组织与派生

```
Version ──< Milestone ──< Task（milestoneCode）──< 子任务（parentId，可选）
```

- 版本是顶层分组（发布火车），里程碑归属版本（`versionCode` + 版本内序号 `versionSeq`）；任务直接挂里程碑，版本经里程碑派生（`decorateTask` 的 `versionCode/versionName/milestoneLabel`）。阶段层已弃用（2026-12-28）。
- 组织依赖：里程碑可依赖里程碑；目标未 `done` → 该节点 `effectiveStatus=blocked_by_upstream`。
- **组织依赖永不阻塞任务就绪**；任务就绪只看任务硬依赖与前置条件。
- 派生字段（只读，每次读取重算、永不落库）：

| 作用域 | 字段 |
|---|---|
| 任务 | `effectiveStatus`、`isReady`、`blocking`、`preconditions[].satisfied`、`staleResources`、`milestoneCode`、`milestoneName`、`milestoneLabel`（v0.1.0-M1／需求池）、`versionCode`、`versionName`、`parentProgress` |
| 里程碑 | `effectiveStatus`、`progress{done,total}`、`milestoneLabel`、`awaitingAcceptance`（叶子全 done 但未关闭） |
| 版本 | `progress{done,total}`（版本内全部里程碑的叶子，含归档 done、除 cancelled）、`milestoneCount`、`doneMilestoneCount`、`awaitingAcceptanceCount` |
| 全局 | `counts.ready`、`counts.blockedEffective`、`counts.archived`、`currentVersion`（唯一 active 版本，无则 null）、标签 `usageCount` |

`effectiveStatus`：`done/cancelled` 原样；否则有未完成硬依赖或未满足必填前置 → `blocked`；否则原状态。

## 6. 状态机、依赖、就绪、简报与交接

### 6.1 状态机

```
create → open
open | blocked --start/claim--> doing      （claim 遇他人持有 → CONFLICT；start 遇他人 doing → NOT_READY）
                                              同一人的**另一会话**占用 → SESSION_HELD(11)：占用方短码 + 活动证据 + takeover 指引；`takeover <id>` 接管（活动新鲜拒绝，--force 兜底）并重打 holderSession
doing --release--> open                     （写「中断于 …」+ openLoop + handoff）
doing --done--> done                        （仅持有者；另一会话 → SESSION_HELD，先 takeover；force 才可越权）
open | doing --block--> blocked             （--reason 必填）
blocked --unblock--> doing | open
done | cancelled --reopen--> open
任意非 done --取消--> cancelled
```

- 父任务 = 容器：不可 claim/release/done/block；状态由子任务自底向上派生，holder 恒 null。
- 子任务：全 cancelled → cancelled；非 cancelled 全 done → done；任一 doing → doing；否则 open。

### 6.2 依赖与就绪

| 类型 | 影响 |
|---|---|
| `hard` | 未完成 → `effectiveStatus=blocked`，不可 ready/start |
| `soft` | 仅提示，不影响就绪 |

`isReady = 叶子 && status=open && 里程碑未 archived && effectiveStatus=open`。（create 预指派创建者不破坏就绪：指派只是默认负责人，不是执行锁。）
`ptask task list --ready` 只返回 `isReady` 的叶子；`ptask task start` 先判 `isReady`，不就绪 → `NOT_READY`（10）。
依赖只能加在叶子任务上；给父任务加依赖 → `INVALID`。加依赖时全图 DFS；成环 → `DEPENDENCY_CYCLE`（8），回滚该边。归档中的 `done` 任务仍可满足依赖。

### 6.3 前置条件

类型：`task_done/tag_done/resource_approved/commit_exists/manual_confirm`；多个 AND；
`required=false` 恒满足。只有 `manual_confirm` 存 `satisfied`，其余读取时实时判定。

### 6.4 开工简报

`start` 返回：任务/里程碑/版本、goal/progress、最近 3 条决策、已完成上游（版本/证据/交接）、未完成上游、变更提示（资料被替换、上游更新）、资料分组、未关闭事项、前置条件、被依赖、`nextStep`。
同持有人且**同会话**重复 `start` 幂等；简报已含 `get` 所需信息，**不需要再 `get`**。被同一人的另一会话占用（`holderSession` 不同）→ `SESSION_HELD`(11)，不进入幂等分支、不静默抢占；`start` 无 `--force`，跨会话接管走 `takeover`。

### 6.5 释放与交接

`release` 把 `doing|blocked → open`，`progress` 写「中断于 <时间>：<原进度>」，`--note` 追加到 `openLoops`，返回 handoff，下一位 `start` 可见。

### 6.6 上下文折叠

`decisions` 上限 50、`openLoops` 上限 20（可配）；超限时最旧条目折叠为一条 `system` 摘要，原文仍在历史日志。

## 7. 排序、并发与存储

- Agent 排序：`priority`（P0 先）→ `createdAt`（早先）→ id。紧急度已从 CLI 建议与展示中移除。
- 面板排序：已认领按 `claimedAt`，未认领在后按 `createdAt`。
- 每次变更：进程内队列 + 进程级异步写锁 → `BEGIN IMMEDIATE` → 在同一连接读取当前项目行 → 校验 → 异步变更回调 → `revision+1` → 仅 UPSERT／DELETE 受影响任务行并写事件 → `COMMIT`；异常回滚。跨进程由 SQLite WAL 与 busy timeout 串行化，锁忙映射 `CONFLICT`。
- 增量集合 = `changedTasks` + 状态转移 + 前后 JSON 差异（覆盖 cause 反向边等跨任务修改）。归档／解档／彻底删除在同一事务移动 `archived` 行并校验双版本。
- SQLite 行缺失且没有旧文件时创建空项目；若发现旧 JSON／JSONL 则一次性事务导入，提交成功才删除原文件，失败保留全部并明确报错。已有项目行时直接读 SQLite、不读旧文件；读取不触发归档，归档由 `admin archive` 显式执行。
- 不生成 Markdown 或项目内 JSON 快照；JSON 仅在显式备份导出时产生、在显式导入时读取。读模型统一走 `ptask task show` 的分级视图。

## 8. 命令契约（0.5.0 现状与历史口径）

> **0.5.0 现行公开 CLI 为 10 命令 / 36 动作**：`status`、`task`（14 动作）、`version`（9 动作，含只读 `lint`）、`milestone`（3）、`inbox`（3）、`init`、`doctor`、`migrate`、`backup`（2）、`skills`（1）。完整动作、参数与示例以 `ptask --help --all`、README 与 HELP 为准。§8.1 已按现行命令更新；§8.2–§8.3 中 `admin/res/pre/cause/git/timeline/detail/daemon/policy/worktree/superagent/schema` 等旧域与短命令属 0.5.0 前历史契约，已移除或合并，保留仅作设计记录。

### 8.1 Agent 动作（现行命令）

| 命令 | 行为 |
|---|---|
| `ptask task list --ready [--limit N] [--milestone M]` | 只列就绪叶子 |
| `ptask task start <id>` | 认领 + 开工简报；不就绪 `NOT_READY`；`--takeover` 接管 |
| `ptask task complete <id> --evidence "..." --version <tag>` | 完成；必须带可复核证据；解锁下游 |
| `ptask task release <id> [--note]` / `ptask task handoff <id>` | 释放 / 交接 |
| `ptask task block <id> --reason "..." [--waiting-on] [--decision]` | 阻塞并把原因写入 openLoops；可带结构化决策卡 |
| `ptask task create --title ... [--milestone M] [--priority P0..P5] [--parent] [--blocked-by] [--notes]` | 新建；编码自动分配；标签/紧急度/`--stage` 参数已移除 |
| `ptask task show <id> [--context|--full] [--link]` | 默认摘要；关系/完整/详情链接按需 |
| `ptask task note <id> --kind decision|progress|loop "..."` | 写回决策/进度/未关闭事项 |
| `ptask task update <id> ... [--archived]` | 更新字段/归属里程碑/归档 |
| `ptask status [--closeout] [--links] [--sessions]` | 总览、收口门禁、进度链接、会话占用 |
| `ptask version lint [code] [--all] [--json]` | 只读校验版本文档篇幅/固定标题/过程词；默认 active 版本，有 error 时退出码 1 |

### 8.2 管理命令（0.5.0 前历史命令面，已移除或合并）

```
status  list|show|update|start|done|block|release|create|dep|suggest|sync-parents
note    get|decision|progress|loop
version create|list|get|update|activate|release|archive|delete|note|notes|compile
milestone create|list|get|update|delete|dep add|remove|list
res       add|approve|supersede|list
pre       add|remove|list|confirm
cause     add|remove|list|chain
git       link | hook install|uninstall
timeline  [--scope project|tag|task] [--type task|dependency|org|context|resource|precondition|cause|admin] [--task id]
whoami | doctor | init [--template simple|standard] | migrate [org-v2] | skill install|status|remove
```

**org v2 命令面（2026-12-28 起；版本编号与版本说明规则以本节及 `docs/VERSIONING.md` 为准）**：`version` 域承载版本生命周期与版本文档——`create [code] --name ... --description "目标/范围/验收口径" [--activate]`（编码可缺省自动编号：新项目自动 `v0.1.0`，之后默认次版本递增 `v0.2.0`；显式编码须符合项目格式且优先；`--description` 必填（目标（一句话价值）/ 范围 / 验收口径），缺失报 `INVALID`（退出码 5），它是版本说明的预期目标，版本说明未写时 `version notes` 与进度页先展示这段预期目标；不自动附带默认里程碑）、`list/get/update/activate/release/archive/delete`（单 active 发布火车；`delete` 要求版本下已无里程碑，`v0.1.0` 基线不可删除；`release` 定稿版本说明、归档里程碑文档保留副本并记 `releasedAt`，可选 `--notes-file <path>`）、`note <code> --milestone <M-xxxx> [--title "..."] [--text "..."] [--file <path>] [--append] [--no-sync]`（按里程碑写/追加版本文档 `docs/versions/${version}_M-xxxx.md`，默认同步刷新版本说明；里程碑须归属该版本，`default` 需求池或跨版本里程碑报 `INVALID`，不存在报 `NOT_FOUND`；旧版按任务的参数以 `INVALID` 提示改用 `--milestone`）、`notes <code> [--json]`（查看版本说明、开发中里程碑文档与归档副本；先输出“预期目标：…”并在版本说明缺失时提示交付后对照预期目标写实际结果，`--json` 含 `expected`）、`compile <code> [--notes-file <path>] [--force]`（合并里程碑文档为版本说明的 `本版重点`/`主要变更`/`使用与验证`/`注意事项` 四节或按稿件定稿；前置一句话结果进本版重点，未识别二级标题归注意事项并告警；未带 `--notes-file` 是机械草稿，进度页标为未定稿且不计入发版就绪；人工定稿默认保留、`--force` 才覆盖）。`milestone create` 硬门槛 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、缺失报 `INVALID`；`--criteria`（验收标准）建议填写、缺失只软警告；三者是里程碑版本文档的预期目标；`--version` 缺省用当前 active 版本。`task create/update/list/ready` 的 `--milestone` 接受编码（M-xxxx/default），list/ready 过滤另接受版本内标签（v0.1.0-M1）与唯一名称；`task create` 不指定 `--milestone` 时任务缺省归 `default`（需求池，不归属任何版本、不计入版本进度/版本清空），版本迭代时从需求池选择性认领——`ptask task update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 移入当前版本里程碑并推进，明确属于当前版本的新工作可直接挂当前版本里程碑。`ptask stage` 命令族与 `--stage`/`--stages` 全部退役：明确 `INVALID`(5) 拒绝并指路 `--milestone`/`--version`。`ptask migrate org-v2 [--dry-run]` 与 `ptask migrate version-v0.1.0 [--dry-run]` 是两个独立的一次性数据库迁移（见 §13）。

页面/脚本动作：`ptask admin archive|archive-batch|unarchive|delete|claim-batch|release-batch|check|timeline-clear|import-file|export|templates|people|repair-people|backup-export|backup-import`（不进技能主流程提示词）。`backup-export [--json]` 从 SQLite 生成备份包输出到 stdout，不写任何项目文件；`backup-import <file>` 是设置页导入的无界面等价入口，不改写输入文件。`reopen`、`unblock`、`timeline` 只保留顶层入口；旧 `admin import` 与专用 `TODO.md` 解析已移除，文件导入统一走 `import-file`。

**已移除的 CLI 能力（2026-12-23）：** 整个 `tag` 域（`tag add/update/deprecate/list/todos`）已从入口、帮助、schema 和实现中删除。`--urgency`、`--tags`、`--tag` 从 `task create/update/list`、旧 `create/update/list/next/continue`、`admin claim-batch/release-batch` 和 `pre add` 移除；传入旧参数明确 `INVALID`(5)，不静默接收。`pre add --type tag_done`、`timeline --type tag` 同样拒绝。CLI 文本输出不再出现优先级之外的“紧急度/紧急”，不再显示任务标签；CLI `--json` 统一剥离遗留 `urgency`、`tags` 字段。`init`/`migrate` 不再创建标签库，`doctor`/`whoami` 不再报告标签路径或草稿统计。底层服务中的旧标签数据结构仅用于兼容既有数据，不是 CLI 入口。

**命令自发现（0.5.0 现行）**：公开命令表为 `lib/cli/catalog.mjs`（10 命令 / 36 动作），帮助由 `lib/cli/new-help.mjs` 渲染；`ptask --help` 列出命令概览，`ptask --help --all` 列出全部命令与动作，`ptask <命令> --help` 查看动作与参数。旧 `lib/cli/schema.mjs` 仅保留给 `test-support/legacy-cli.mjs` 旧测试路径；`ptask schema --json` 子命令已移除。新增能力必须同步 catalog、帮助与契约测试。

**JSON 通道**：`admin export --format json` 输出完整任务记录（`dependsOn` 为 id 数组，`dependsOnDetail` 带 type/note）；`admin import-file <file> [--dry-run] [--create-only]` 按 id 幂等合并——已存在只更新该行给出的字段、`context.decisions` 追加，不存在则新建并把原 id 写进 `legacyId`。导入逐行返回 `created/updated/unchanged/failed` 与原因，依赖找不到单独列出；含失败行时退出码 1。`--create-only` 不做 id 匹配，用于跨项目复制。

**HTML 导出**：`admin export --format html` 由 `lib/html-report.js` 产出数据模型，`templates/report.html` 负责版式（单文件、无 CDN、离线可开）。模板用 `{{ptask_*}}` 占位符，缺 `{{ptask_DATA}}` 报 `PARSE_ERROR`；`--template` 支持内置名或本地路径，`admin templates` 列内置模板。CLI 与 HTTP 共用 `exportData(state, scope, format, config, options)`；HTTP 只接受内置模板名以防路径穿越。

**五项能力补完**：`role: container` 可显式声明（派生容器在 `decorateTask` 里给出有效 role，JSON 导出携带）；`task sync-parents [--dry-run]` 收口子任务已全完成或已归档的父任务并聚合版本/证据；`ptask done --backfill --version` 跳过 doing 校验、时间轴记 `backfill`；`task suggest` 只读给一条建议 + 排序理由（顶层 `next` 的 JSON/文本也带 `reason`）；清除 open 任务残留 holder 记 `holder_fix`，`category=admin`，默认时间轴隐藏，`--all` / `--type admin` 可查看。

**显式 root 守卫**：`--root`/`PTASK_ROOT` 指向既不在全局 SQLite 又没有旧 `docs/ptask/tasks.json` 可迁移快照的目录时，写操作报 `NO_PROJECT`(7) 而非静默新建第二套库；`init/migrate/doctor` 例外。`person` 优先取插件设置的有效用户名（项目 > 全局），未配置时才回落到目标项目的 git `user.name` 等旧规则。

### 8.3 旧兼容别名（0.5.0 已全部移除）

旧顶层短命令与兼容别名（`ready/list/get/next/continue/create/claim/start/done/block/release/handoff/update/admin/closeout/whoami/progress/detail/skill/schema/timeline/daemon/policy/git/worktree/superagent` 等）均已随 0.5.0 CLI 重构移除；调用会返回“已移除”与迁移提示（如 `ptask task complete`、`ptask task list --ready`、`ptask status --closeout`、`ptask status --links`、`ptask task show <id> --link`、`ptask skills install`、`ptask backup export`）。

### 8.4 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 通用错误 |
| 2 | 用法错误 |
| 3 | NOT_FOUND |
| 4 | CONFLICT |
| 5 | INVALID |
| 6 | PARSE_ERROR / IO_ERROR |
| 7 | NO_PROJECT |
| 8 | DEPENDENCY_CYCLE |
| 10 | NOT_READY |
| 11 | SESSION_HELD（被同一人的另一会话占用；引导式提醒，非死路） |

`--json` 时 stdout 恰好一个 JSON；错误 JSON 到 stderr：`{ok:false, code, message}`，带结构化细节时（如 SESSION_HELD）附 `data`：`heldBySession`、活动证据 `evidence`、`next` 指引等。

## 9. Actor

有效人物名（person）：**项目用户名 > 全局用户名 > git `user.name`（本地仓 → 全局）> `--by/PTASK_ACTOR` 去一个 `<工具>:` 前缀 > actor 回退**。显式 `--by` 或 `PTASK_ACTOR` 仍覆盖历史 actor，但配置的用户名作为协作身份优先成为 person；无配置时保持原 actor 优先级（`--by` > `PTASK_ACTOR` > git `user.name` > `DSH_SESSION_ID` > `cli-<用户名>`）。

- 全局用户名存 SQLite `settings(global_username)`，项目用户名存 `projects.username`；首尾空白去除、上限 80 字符、拒绝控制字符；空项目用户名表示继承。**首次初始化全局库时（含旧库首次由本版本打开）若该键缺失，默认取用户全局 git `user.name`**：仅读 `~/.gitconfig`、其次 `~/.config/git/config`，不读仓库本地配置；没有则写空。之后用户清空仍保存显式空值，重新打开不能再次套用默认名称。`whoami --json` 给出 `personSource = project-username | global-username | git | flag | env | …`。配置姓名即使不是 git 作者也可作为当前操作人、负责人与创建人；git 作者仍是可选项。
- **人字段存 `person`**：`holder`、`createdBy/claimedBy/doneBy/releasedBy`、`archivedBy`、`context.*.by` 的“人”语义；历史日志的 `by` 仍记 actor（保留工具区分）。
- **会话标识（4.6.0 起）**：`resolveSession = PTASK_SESSION > DSH_SESSION_ID > null`。DSH 在每次模型 shell 调用注入 `DSH_SESSION_ID`（主会话 `session-<uuid>`，子代理为独立裸 uuid）；守护进程按请求应用调用方 env，因此 daemon 路径同样拿到发起会话的 ID。`service.act` 解析一次并用于：① `create` 记 `createdSession`，`--claim`/给自己的 `--holder` 同时记 `holderSession`；② 跨会话防护（4.7.0 起为**引导式**）——`start` 遇 `holderSession` 不同且同一人 → `SESSION_HELD`(11)：消息给出占用方会话短码、活动证据（见下）与 `session`/`takeover` 指引，不静默抢占；`done`/`release` 同样 `SESSION_HELD` 并指向 takeover；③ 历史条目逐条带 `session`（`mutate` 第四参 meta），`dependency_resolved` 亦带；④ `list/show/whoami/开工简报` 显示 `holder@短码` 与「持有会话/创建会话」。短码 `shortSession`：UUID 取首段 8 位（`session-c3374c31-…`/`f952fd6e-…` → `c3374c31`/`f952fd6e`），非 UUID 原样。
- **在场证据与 takeover（4.7.0）**：`lib/presence.js` 组装三路活动信号——ptask 心跳（每条解析出会话的项目命令 best-effort 写 `~/.config/ptask/sessions/<id>.json`，30 天修剪；`PTASK_PRESENCE_DIR` 可隔离）、DSH 会话日志最新 mtime（`DSH_HOME/sessions/<workspace>/<id>/`，best-effort，无 DSH_HOME/无目录即无信号）、任务自身写回时间。`ptask session <id|短码>`/`ptask sessions` 汇总展示；信号**只作证据不作结论**（长任务静默期全部变旧）。`ptask takeover <id> [--force]`：同一人跨会话接管，无需 --force；占用方证据新鲜（`freshestAgeMs` < `PTASK_TAKEOVER_FRESH_MS`，默认 5 分钟）时拒绝以防活会话对抢；不跨负责人（不同人 → CONFLICT）、不绕过依赖/前置（NOT_READY）；doing 且同负责人直接接管（开工时已就绪）；历史记 `takeover` 动作并附 `{from, evidence}` 快照，进度追加 `[接管]` 说明。`release_batch`/`claim_batch` 跳过他会话持有（跳过原因带 SESSION_HELD 消息）。增量写回（note/决策/进度/资料/因果等）不做会话守卫，子代理可跨会话写回且留痕。Web UI/宿主进程无 `DSH_*` 环境 → session=null：守卫不触发，认领时清空 `holderSession`（人工接管不发明身份）。旧任务 `holderSession=null` 沿用人员级校验，直到一次真实认领转换开始跟踪；`reclaim_stale`（auto+force）与 `--backfill` 不受守卫影响。
- **负责人忽略大小写（统一契约）**：`lib/person.js` 以 `personKey=trim().toLowerCase()` 比较。`assertPersonAllowed` 对 git 作者、`model.claimTask/releaseTask/releaseBatch/completeTask/blockTask` 对 holder、`service.start` 的幂等与预指派判断都用 `samePerson`。新写入和读取投影按身份选一个规范拼写：优先配置用户名（插件设置），其次现有任务中最常见的拼写，再次 git 作者；未知身份保持输入。`whoami`、看板投影、人员列表、筛选统计与新写入共用同一规则，同一人跨表面只呈现一个拼写，避免同一身份被读成两个人。`getState/getTask/getPeople` 展示、筛选、统计同一人只算一次；前端负责人下拉与过滤同样按 key 忽略大小写并兼容旧的混合大小写偏好。`ptask admin repair-people --person <拼写>` 同时修正非法名和有效身份的拼写变体；历史日志里的工具 actor 大小写不改写。
- 新建任务默认负责人：**默认不指派**——`create` 是登记，不是认领，`holder=null`，任务直接进入 `ready`；需要"建了就归自己"时显式 `--claim`（或 `--holder <person>`）。`service` 不自动加 holder，任务视图也不创建或认领任务。
- agent 建议格式 `<agent>:<name>`（`codex:zhangsan`）；`whoami` 显示 `actor/person/session/source/gitName/hasPrefix`（`session` 为 null 时明示未设置）。
- git 名从 `.git/config`（worktree 用 `commondir`）或 `~/.gitconfig` 读取，不 spawn 子进程。

## 10. 配置（`docs/ptask/config.json`，可缺省）

```yaml
store:      { path: docs/ptask/tasks.json }
milestones: { path: docs/ptask/milestones.json }
tags:       { path: docs/ptask/tags.json }
archive:    { path: docs/ptask/archive.json }
history:    { enabled: true, path: docs/ptask/history.jsonl }
version:    { auto: true, require: true, gitDir: "" }
versioning: { format: "v{x.y.z}", autoIncrement: "minor", notesDir: docs/versions, archiveDir: docs/versions/archive }  # 可选 pattern / initial
ui:         { enabled: true }                      # 只读视图挂载开关
tag:        { strict: false }
context:    { maxDecisions: 50, maxOpenLoops: 20 }
batch:      { claimLimit: 3 }
```

优先级：默认值 < 文件 < loader 行配置；一般配置非法值回退默认值，不阻断加载；`versioning` 节点非法（未知 `format` 且无可用 `pattern`、非法正则、`autoIncrement` 不在 `major/minor/patch` 内等）以及配置文件损坏或顶层不是对象是硬错误（`PARSE_ERROR`）。`versioning` 节点说明：`format` 默认 `v{x.y.z}`，只有内置 `v{x.y.z}`、`v{x.y}` 支持自动编号，其他模板（如 `release-{x}`）不支持自动递增、须显式编码；`pattern` 自定义正则，优先于 `format`，配置后 `version create` 必须显式给编码；`autoIncrement` 为 `major|minor|patch`（默认 `minor`），只对内置预设的自动编号生效；`notesDir` 默认 `docs/versions`；`archiveDir` 默认 `docs/versions/archive`（只配 `notesDir` 时默认 `<notesDir>/archive`，两者须为项目内相对路径，越界报 `PATH_INVALID`）；可选 `initial` 为首个自动编号（默认 `v0.1.0`）。项目/用户指定格式以用户格式为准；显式编码只要符合项目格式就优先于自动编号。这里配置的路径只用于定位尚未导入的旧项目文件及兼容旧配置；新版本不会按这些路径生成在线数据或快照文件，在线数据一律在全局 SQLite。归档始终是显式操作，不提供按天数自动归档。`lib/config.js` 的 `KNOWN_CONFIG_KEYS` 是受支持键清单，`configIssues(raw)` 识别已停用与未知键；`ptask doctor` 将二者报告为忽略项而不阻断命令。已停用键：`archive.afterDays`、`dependency.suggestOnCreate`、`actor.requirePrefix`、`skill.targets`、`version.docDir`、`import.source`、`ui.defaultTab`（已停用；首次默认聚焦看板，当前视图偏好由任务页与「插件 → 任务」原生配置区维护）。

## 11. Git 集成

- 完成版本：显式 `--version` → `version.gitDir` → 会话 cwd → 项目根；先纯文件读 HEAD（`.git` 目录/文件、`commondir`、loose refs、`packed-refs`），取不到再尝试 `git rev-parse --short HEAD`。
- `version.require=true` 且取不到 → 拒绝完成；否则版本可空。
- 自动证据：`git log --grep=<taskId>` 前 3 条摘要；`done --evidence` 优先。
- `git link` 写 `config.version.gitDir`（`--dir` 默认当前 shell 目录，不是 `--root`）；`git hook install` 安装 `prepare-commit-msg`，在 `ptask_TASK` 存在时追加 `Refs: T-xxxx`。
- 所有 git 调用 best-effort：非仓库/沙箱拒绝子进程时降级为「无数据」，不阻断 ptask。

## 12. UI 契约（进度入口与插件设置）

**定位：** DSH 任务插件的浏览器侧只保留两类界面：会话页头部的「项目进度」入口与插件配置区（`plugins.bundle.config`，key=`dsh-project-task`）。任务内容与状态仍只由 Agent 通过 `ptask` CLI 写入；界面不提供任务写入按钮，也不展示命令示例或操作步骤。会话页原有的「任务」标签页（`conversation.view`，`id=task`）及其只读视图、前端状态、导出与任务链接逻辑已整体移除，不保留残留入口。

**会话页头部「项目进度」按钮。**

- 注册：`ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({ name: 'conversation.session.header.utilities', id: 'project-progress', order: 10 }, ProgressHeaderButton))`。该列表右对齐，`order=10` 使其位于头部工具区最右端，紧邻更多菜单与右侧侧边栏切换按钮。
- 展示：纯图标按钮（16px 升序柱状图，`currentColor`），无可见文字；`aria-label` 与 `title` 为「项目进度」；遵循宿主主题 token（`--dsw-alias-*`）与紧凑头部按钮尺寸（28px）。
- 行为：组件挂载时即向轻量接口 `GET /progress-link?sessionId=…` 预取该会话的进度链接（`detail.origin` 与 `detail.projectId` 拼出 `<origin>/progress?id=<projectId>&session=<sessionId>`，浏览器内缓存 15 秒；进度自动打开观察器收到进度 URL 时也会刷新缓存）；点击时命中缓存则立即在右侧栏通过 `sidebarRight.openTab('browser', { params: { url } })` 打开该 URL 页并展开右栏，未命中或过期时才等待轻量接口。若右侧栏已存在同 URL 的 Browser 标签，则聚焦复用（`focus`）并在右栏收起时展开，不叠开重复页。右侧栏服务不可用或进度地址不可用时，不打开标签，在按钮下方显示可读错误（`role="alert"`，文案含「打不开项目进度页」）。
- 旧入口清理：右侧栏引导页（guide）的「项目进度」胶囊、进度页类型 `dsh-project-task-progress`（`sidebarRightTabs.register` 的 guide 声明）与 `sidebar.right.pane.tab` 的 dock 本体均已移除，避免与新按钮形成重复入口。
- 自动打开观察器保留：客户端通过 `GET /progress-watch?sessionId=…` 低频观察当前会话的 `doing` 任务（不依赖任何预设）；仅在任务真实进入 `doing` 时自动打开/聚焦进度页，且**每个会话 id 至多自动打开一次**（记忆在浏览器本地）；普通写回、新建/重新加载会话不触发，打开后只能手动点头部按钮；有 doing 时约 4 秒观察，无 doing 时退避 8→16→32→60 秒。详见 [只读详情与进度页](docs/DETAIL.md) 与 [项目进度页与协作规则](docs/PROJECT-LEADER.md)。

**HTTP 接口。** 共享 `/api/dsh-project-task` 通道精确注册以下端点：

- GET `/health` → `{ version, services, hint }`，区分接口缺失与会话服务缺失。
- GET `/sessions/alive?ids=…` → 宿主权威的会话存活查询。
- GET `/progress-link?sessionId=…` → 头部进度按钮使用的轻量接口：只解析项目并返回 `detail`（`origin`/`projectId` 等），不读取完整任务状态、不执行回收清扫；`detail` 由 Host 调用 `prepareDetailLinks` 确保项目登记与只读服务可用。
- GET `/state?sessionId=…` → 当前会话项目实时状态（`board`/`archived`/`milestones`/`versions`/`actor`/`database.id`/`detail`）；兼容保留，头部按钮不再调用它。
- GET `/progress-watch?sessionId=…` → 会话进度自动打开所需的只读投影（`active`、当前会话持有的 doing 任务 id、进度 URL；不含任务标题、进展正文、证据或路径）；按当前会话 `doing` 判定，不依赖任何预设；轻量读取热索引，仅当存在 doing 任务时才触发回收清扫。
- GET `/task?id=…&sessionId=…` → 兼容用的单任务只读投影。
- GET `/settings?projectId=…` → `{globalUsername, projects:[{id,name,username,effectiveUsername,activeCount,archiveCount,updatedAt}], selectedProjectId}`；不暴露根路径。
- POST `/settings/username` → `{scope:"global"|"project", projectId?, username}`；保存后返回最新设置摘要。
- GET `/settings/export?projectId=…` → 从项目资料（文件账本或旧 SQLite 模式）生成完整 `ptask.snapshot` 附件（`application/json`）；不写项目文件。
- POST `/settings/import` → `{projectId, text|dataBase64}`，解析并事务性导入备份，返回任务／归档计数与最新设置。
- GET／POST `/settings/hot-versions`；GET `/settings/skills`、POST `/settings/skills/install`。任务模式设置接口 `/settings/task-mode` 与版本说明提示词接口 `/settings/version-prompt` 已移除。

`/action`、`/import`、`/export`、`/skills`、`/version`、`/timeline`、`/people`、`/session-badges` 等已移除接口不挂载。非声明方法返回 405 `METHOD_NOT_ALLOWED` 与 Allow；POST 仅限设置／备份端点并要求本机插件客户端头 `x-dsh-project-task-client: 1`。`ui.enabled` 控制是否挂载 Web 接口；`ui.defaultTab` 已停用。

**插件 → 任务：原生插件配置区。**

- Client 通过 `slots.inject('plugins.bundle.config', …)` 注册 `{ name:'plugins.bundle.config', key:'dsh-project-task' }`，DSH 插件管理器把该组件直接渲染在插件详情页的描述与组件列表之间（`view:'page'`）。不注册 `settings.section` 或 `plugins.row.config`；不替换根节点，不新增独立页面或服务。
- 分组页签：「技能」「内容与索引」「显示与数据」，默认技能组，只显示当前分组；任务模式/权限/limits 设置分区已随 0.5.0 移除。
  - **技能**（默认）：按本机已安装 agent 目录展示目标，按「未安装」「已安装」折叠分组，支持一键安装/更新为指向插件源码的目录链接（Windows 无权限回退 junction）与复制一句话安装提示词。
  - **内容与索引**：活跃索引版本数 N（0–20）。
  - **显示与数据**：全局用户名与项目用户名（项目优先、空值继承全局）；JSON 备份导出/导入（导入前浏览器确认，按所选项目替换，成功显示任务/归档计数）。
- 任务视图偏好（默认视图/同状态排序、`dsh-project-task-view-prefs-v1`）已随任务标签页移除，设置页不再包含「任务视图」分区。

**文档规范与校验。** 版本文档写作标准见 `skills/ptask-workflow/references/doc-writing.md`（只写最终态、整篇重写、禁用 `--append`、不逐任务追加、证据分层）；`ptask version lint` 只读校验篇幅（模式 A 硬上限 500 字、模式 B 硬上限 800 字）、固定二级标题与过程词，不自动改写文档。

**插件介绍元数据。**

- `locale/zh.json`、`locale/en.json` 的 `meta.title`、`meta.description` 与 `meta.detail` 指向打包内 `docs/INTRO.zh.md`、`docs/INTRO.en.md`，避免插件页回退到 README。
- 中文标题＋描述＋详情原文含 Markdown 和空白须为 200–300 字符；英文本地化允许自然扩展但仍只保留必要说明。`docs/DETAIL.md` 仍是任务详情与进度服务技术文档，不复用为插件介绍。

## 13. 迁移

- **旧 JSON → 全局 SQLite（首次自动、成功后删除）**：某项目在数据库中没有行时，首次 store／org／tag 读取或写入读取原配置路径的 `tasks.json`、`archive.json`、`milestones.json`、`tags.json`、旧 `history.jsonl`，校验后在单个 SQLite 事务内建立项目行、任务行、组织／标签文档和历史。v2→v3 归一只在内存进行；**仅在 COMMIT 成功后删除这些旧文件**（连同旧 `history.jsonl`），不保留项目快照。任何解析、结构校验或写库失败均不提交、不删除，错误明确列出被保留的原路径；`config.json`、`.local-project.json` 等非快照不删除。
- **显式迁移**：`ptask migrate --dry-run` 严格只读，不触发自动导入／登记、不写 SQLite、不删文件。对仅有旧 docs 文件的项目，`migrate` 可为旧版本保存 `docs/ptask/.backup/v2-<时间>/` 回退副本，再由事务导入并删除原位置旧文件；`--keep-legacy` 保留原文件（先保存副本后恢复）。旧 `.dsh` 布局保留 ID/revision/nextId，旧 history 按约定丢弃，成功后默认删旧 `.dsh` 文件。已有 SQLite 行时 `migrate` 幂等返回「无需迁移」，不会用残留旧文件覆盖数据库；目标不同需 `--force` 先备份。
- **org-v2 一次性迁移（`ptask migrate org-v2 [--dry-run]`）**：阶段层弃用（2026-12-28）后的数据库结构迁移。`--dry-run` 输出只读预览（项目数/任务数/阶段归属/待丢弃阶段实体/待建基线版本/列改名计划），不写盘。实际执行：先**全量备份数据库文件作回退点**，再单事务改写全部项目——阶段实体整体丢弃（不转标签）、每个项目的历史里程碑归入保留的基线版本 `v0.1.0`（archived；旧历史基线读取时归一化为 `v0.1.0`）、`tasks` 表列 `stage_code` 改名 `milestone_code` 且每行 `task_json` 重写（`stageCode` → `milestoneCode`，经旧 stage→milestone 关系映射）、org 文档升级 v2、`PRAGMA user_version` 1→2。完成后二次运行幂等返回「无需迁移」。普通入口遇到 v1 库（含 `stage_code` 列）报 `SCHEMA_OUTDATED` 指路本命令；迁移函数自身以进程内标志豁免守卫，不对外泄漏。回退＝用备份文件覆盖回 `~/.config/ptask/ptask.sqlite`。
- **version-v0.1.0 一次性迁移（`ptask migrate version-v0.1.0 [--dry-run]`）**：版本编码规则改为默认 `v{x.y.z}`、基线 `v0.1.0` 后的数据迁移。`--dry-run` 只读预览（待合并的旧历史基线、待并入的旧两段式版本如原 `v4.10`、里程碑归属调整与备份计划），不写盘。实际执行：先**全量备份数据库文件作回退点**，再单事务改写全部项目——旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），原属里程碑改归 `v0.1.0`（版本内序号/标签随之派生），历史任务 `doneVersion`/`doneEvidence` 不改写；完成后二次运行幂等返回「无需迁移」。回退＝用备份文件覆盖回 `~/.config/ptask/ptask.sqlite`。
- `ptask backup import <file>` 或设置页导入可从任意备份包恢复，覆盖当前项目对应数据；`init`、普通任务操作、`ptask backup export`、`ptask backup import`、`migrate` 均不再生成项目快照文件。运行需要 Node 24+；`doctor` 检查 SQLite 数据库、用户名和旧输入状态。

## 14. 历史

- 在线历史为 SQLite `history` 表只追加记录，与业务增量同事务；可清空（`admin timeline-clear --confirm` 只删除该项目历史行，不动任务/归档/revision）。
- 删除任务不回写日志；时间轴可追溯到已删除任务。整项目备份把 `entry_json` 导出为数组并在导入时恢复。
- 不生成旧式任务 JSON 快照；`ptask backup export` 按需生成项目备份包（旧 `admin export`/`timeline` 等命令已随 CLI 精简移除）。

## 15. 技能与提示

- 唯一技能为 `skills/ptask-workflow/SKILL.md`（frontmatter `version: 0.5.1`，正文 1,199 字 ≤1,200 字，description ≤60 字）；同目录 `references/doc-writing.md` 是文档写作细则（五类文档职责/篇幅、硬规则、模板、错误→正确、自检）。旧双技能（`project-task-board` / `boss-communication`）与旧 `skill/` 目录已随 0.5.0 退场，不恢复。
- 安装与状态：`ptask skills install` 把整个 `skills/ptask-workflow` 目录以指向插件源码的目录链接安装到当前项目 `.agents/skills/ptask-workflow`（优先符号链接，Windows 无权限时回退 NTFS junction，不复制、不硬链接，改源码立即生效；幂等；同名副本/旧版本/他处链接覆盖更新）。插件设置页「技能」标签页通过 `GET /settings/skills` 按固定常用 agent 目录清单检测（不遍历用户目录、只显示已安装 agent），`POST /settings/skills/install` 一键安装/更新；按「未安装 / 已安装」折叠分组，版本一致性按已安装 `SKILL.md` 的 `version` 与当前 skill 版本比对；卡片提供一句话「复制 Skill 命令」。旧 `ptask skill`、旧 `/skills` 接口保持移除；`ptask doctor --repair` 只清理指向旧技能目录的链接，不删用户副本或其他技能。
- 技能正文为 7 条周期约束：启动、先问再建、版本与里程碑、任务与写回、完成、收口、文档；第 7 条要求写版本/里程碑/任务文档前先读 `references/doc-writing.md`，只写最终态、整篇重写、禁追加、同一事实只写一次、按模板与篇幅自检。文档只在验收/发版/最终结果变化时重写，不逐任务追加；`ptask version lint` 只读校验篇幅/固定标题/过程词。
- `index.js` 只注入一段有界动态上下文：项目有台账时给根代理附加「原 160 字任务摘要 + ≤600 字符规则指针（先加载 `ptask-workflow` 并按其文档规则只写最终态/整篇重写、收口前 `ptask status --closeout`、非用户明确要求不要 `create_goal` 或无人值守）」，不复制完整文档规则、不写 persona、不依赖任务模式；子代理跳过，普通目录不注入，compact 不重复注册。
- 独立版本说明提示词功能已移除（设置页编辑、模板文件、本机存储与 `version prompt` 子命令均不再提供）；写作规则见 `skills/ptask-workflow/references/doc-writing.md`。`version note` / `version compile` 输出会提醒按文档写作细则整篇重写、不追加。
- 旧任务模式 persona、授权档位/负责人策略（`policy`）与 `boss-communication` 规则均不再提供；老板请示/阻塞汇报/文档规则由 `ptask-workflow`、协作规则（[PROJECT-LEADER.md](docs/PROJECT-LEADER.md)）与 DSH 提问工具承载。
- 不做工具调用拦截或审计。提示词与技能不能替代权限、文件写入、证据校验、真实链接或状态持久化；当前没有独立已交付／已验收状态。任务详情链接与只读本机服务由独立详情模块提供（见第 18 节）。
## 16. 兼容与版本

- **旧数据升级路径（org v1 → v2）**：读取时内存升级（`normalizeOrg`/`upgradeV1ToV2`）与显式迁移（`ptask migrate org-v2`）共用同一套升级逻辑，任何路径产出相同形状——阶段实体丢弃、历史里程碑归入 `v0.1.0` 基线、任务改挂 `milestoneCode`；旧历史基线编码读取时归一化为 `v0.1.0`。读时升级只改内存视图；显式迁移才落盘（含全量备份）。旧备份包（schema 1）与裸旧快照仍可导入：阶段字段忽略、组织文档自动升级。
- **版本编码升级（`ptask migrate version-v0.1.0`）**：一次性把旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），自动全量备份、幂等；历史任务 `doneVersion` 证据不改写。详见 §13。
- 数据版本：全局 SQLite `user_version=2`、备份包 `schema=2`；快照沿用任务 v4、归档 v3、组织 v2、标签 v1、JSON 传输 schema 2。未来结构变化升版本并提供迁移。运行要求 Node.js ≥ 24（内置 `node:sqlite`）。
- 命令面：现行公开 CLI 为 10 命令 / 36 动作（`status`、`task`、`version`、`milestone`、`inbox`、`init`、`doctor`、`migrate`、`backup`、`skills`）；旧 `context/res/pre/cause/git/detail/timeline/admin/policy/worktree/superagent` 等域与短命令已移除，旧调用返回“已移除”与迁移提示；`stage`、`tag` 域已退役（明确拒绝）；发布后不复用旧命令名，新能力只加子命令/可选参数。
- 包代码版本以 `package.json` 为准（当前 0.5.0）；唯一技能 `ptask-workflow` 版本 0.5.1（正文 1,199 字 + `references/doc-writing.md`），旧双技能已退场；安装以指向插件源码的目录链接进行，改源码立即生效，无“复制型技能”同步问题。ptask 版本域基线为 `v0.1.0`，现行版本号/版本说明/文档规则见 `docs/VERSIONING.md` 与 `skills/ptask-workflow/references/doc-writing.md`。
- 不注册 model-facing 工具是刻意设计；工作方式优化目前只发生在提示词层，数据结构与 CLI 行为保持不变。
- 组织依赖不阻塞任务是刻意设计（避免「排期锁死」）；需要严格门禁时用任务前置条件。

## 17. 测试

`node --test`（`test/*.mjs`）覆盖：

- `actor`：五级解析、git 配置读取（含 worktree/commondir）、env 优先级；
- `cli` / `cli-v2`：init/whoami、create→ready→start→done→list、退出码、嵌套仓库根解析、`.dsh` 迁移；
  `cli-v2` 另覆盖 `NOT_READY`(10)、milestone/version/context/pre/res/cause 子命令、stage 退役拒绝、block 必填原因、`timeline --type`；
- `version-domain`：version 命令族全流程（自动编号/`--activate`/单 active CONFLICT/release/archive/delete/非法编码/创建缺 `--description` 报 INVALID 与预期目标展示）、里程碑硬门槛（预期结果/交付物缺失 INVALID、标准缺失软警告）、stage 命令与 `--stage` 退役、`--milestone` 编码/标签/名称解析、`migrate org-v2` CLI（dry-run→apply→备份→二次 no-op）、status 当前版本行；
- `config`：默认路径、文件合并、根解析优先级、纯文件 git 解析；
- `deps-ready`：硬依赖隐藏/解锁、软依赖不阻塞、成环、release 交接、block 原因、start 幂等；
- `org` / `org-progress-archive`：里程碑版本归属与硬门槛、需求池（`default`）不归属版本且不可删、里程碑依赖只标记不阻塞、成环拒绝、验收字段往返、done 证据/签收门禁、awaitingAcceptance 派生、归档与取消对进度的口径；
- `org-v2-core`：emptyOrg/版本编码规则/版本流程/里程碑移动重排/v1→v2 内存升级/派生投影/数据库迁移（dry-run→apply→二次 no-op）；
- `v3-schema` / `migrate-v3`：v2 读取归一化、initOrg、组织校验、首次写备份、缺文件合成、未知字段保留；
  `migrate-v3` 另覆盖 dry-run 不写盘、备份目录、revision/nextId 保留与幂等；
- `store` / `state`：原子写/日志、手动归档与恢复、并发 claim 唯一赢家、坏 JSON 拒绝；
  `state` 另覆盖 getState 派生字段（版本/里程碑/标签）、getTask 前置/里程碑/版本/提交；
- `model`：父状态派生、容器限制、环/深度、group→tags、排序、批量、状态时间、编码分配、完成版本/证据；
- `context-pre-cause`：决策折叠、task_done/manual_confirm 前置、资料替换 stale、因果镜像与链路；
- `view`、`timeline`、`version`、`transfer`、`import`、`plugin`。
- `skill`／`skills`：独立恢复的多技能安装器测试覆盖双技能逐入口一键安装、幂等、旧副本／漂移副本按技能迁移、部分失败继续、陌生目录保护、只移除归属链接与兄弟技能隔离；另检查两份 `SKILL.md` 的 frontmatter、RISEN 结构、内容规则与独立性。
- `sqlite-store`：全局单库多项目行、普通写与显式备份均不生成项目快照、旧 JSON 一次自动导入成功后删除全部旧输入、显式导入不改输入文件、完整备份往返活跃任务／归档／组织（org v2）／标签／历史。
- `transfer-json-schema`：JSON 传输 schema 2 导出携带里程碑组织字段并往返、旧 schema-1 阶段字段导入忽略、扁平行「阶段」列导入警告（STAGE_COLUMN_IGNORED）。
- `project-discovery`：无快照全新 `init/create`、嵌套 cwd SQLite 优先发现、详情登记不要求快照；旧快照升级导入后删除且删除整个 `docs/ptask` 后仍可发现／登记；损坏 JSON 或结构错误保留所有原文件、错误列出保留路径且可修复重试；显式 `migrate --dry-run` 不删除，实际迁移保留隐藏安全副本。
- `global-username-default`：首次打开全局库用 HOME 的 git `user.name` 初始化；`~/.gitconfig` 优先于 `~/.config/git/config`；不读仓库本地配置；显式清空后再次打开仍为空。
- `usernames-settings`：全局回退、项目覆盖、清空回落、非 git 作者配置名可用于 CLI 创建、原生设置 API 用户名保存／备份下载／导入错误、旧 POST 客户端头与只读边界。
- `http-host-half`：精确注册当前插件 API 路由（含只读任务／进度路由与设置／备份 GET／POST 路由）；旧任务写路径 405。`client`：推荐卡／备选／全景叶子与父任务都是原生链接；普通左键调用模拟 `sidebarRight.openTab('browser',{params:{url}})`、`new-tab` 偏好回落 `window.open`、修饰键交还浏览器；旧弹窗 DOM／样式／`/task` 请求消失；设置页视图／排序、用户名、JSON 导出导入交互。
- `detail-server`：登记、端口、只读 API 严格校验与安全、外部备份导入后实时数据更新、后台自启、已移除协议拒绝；新界面回归确认任务链接走右侧栏。

## 18. 任务详情与只读服务

- **全局登记**：所有平台统一为 `~/.config/ptask/config.json`，只含 `version/port/projects` 索引，不含任务正文或凭证。成功项目命令后尽力自动登记；失败只写 stderr 警告，不阻断原命令。**登记校验以 SQLite 为准**：`registerProject` 要求项目根可访问且 SQLite 存在对应行，`board` 只是兼容标签不要求文件存在；`validateProjectEntry` 对全新无快照、升级后已删除快照、迁移完成项目均返回有效，根目录不存在或 SQLite 无行才失效。
- **稳定标识**：随机项目标识保存在项目本地状态（Git 目录 `.git/ptask-detail.json` 或非 Git 的 `docs/ptask/.local-project.json`），不提交、不进入发布包；移动后沿用并更新全局 `root`。
- **并发与损坏**：跨进程锁 + 原子写；损坏的全局配置原样备份为 `config.json.corrupt-*.bak` 后重建并明确告警，非法端口直接报错不静默回退。
- **端口**：`--port` → `PTASK_PORT`（兼容 `PTASK_DETAIL_PORT`）→ 用户配置 `port` → `41739`；严格整数 `1024–65535`，占用时 `CONFLICT`，不静默改端口。
- **只读服务 + 受限写**：Node `http` 仅绑定 `127.0.0.1`，校验回环 Host/Origin；读路由仅 `GET`/`HEAD`：`/detail`、`/assets/detail.css|js`、`/progress`、`/assets/progress.css|js`、`/api/health`、`/api/detail?id=<项目标识>&task=<完整编号>`、`/api/progress?id=<项目标识>`。经老板批准（route A，R16）新增两个**受限本机写**端点：`POST /api/boss-instruction`（向 BOSS-INBOX.md 追加单条老板指令，同源校验 + 拒绝跨站）与 `POST /api/task-action`（仅 `unblock`，走与 CLI 相同的 `service.act()` 守卫路径，actor 记为 `boss-progress-page`）；写路径对非 POST 返回 405。仍无修改、删除、命令执行或路径读取入口；DSH 任务视图（§12）保持纯只读，写面仅限进度页这两个受限端点。
- **页面与数据**：`/detail` 只返回骨架，前端读取 `location.hash` 后请求只读 API；服务每次从全局 SQLite 实时读任务，只发送可读投影，文本仅用 `textContent` 渲染；详情备注/历史/技术信息折叠。归档任务返回归档状态与历史。
- **真实链接与原生打开**：`ptask task show <id> --link [--markdown]` 校验项目登记与任务存在，确保本机只读服务可用后输出唯一最终 HTTP URL / Markdown（旧 `ptask detail link` 已合并）。任务页不在前端拼路径：Host `/state.detail` 提供 origin、项目标识、端口与可用性，客户端据此构造普通链接；普通左键由 DSH 原生 `sidebarRight.openTab('browser',…)` 打开在右侧栏。后台服务在 DSH Desktop 内通过 `ELECTRON_RUN_AS_NODE=1` 启动 CLI。自定义协议、系统级注册与处理器入口不提供；旧命令和参数明确报错。
- **隐私**：代码、文档、示例、测试不包含真实项目标识、私有路径、内部名称或实际端口覆盖；测试使用临时目录、合成数据和隔离 HOME。

## 19. 决策记录

1. **三层而非两层**（已被 2026-12-28 决策取代，见第 13 条）：任务直接挂阶段，阶段挂里程碑；任务不直接挂里程碑，避免归属二义。
2. **default（需求池）不可删**：保证任何新任务都有去处（需求池），不会因缺组织节点而无法创建。
3. **组织依赖只做组织**：milestone 的 `blocked_by_upstream` 只影响组织视图；任务门禁由 `dependsOn` 与前置条件承担。
4. **派生不落库**：`effectiveStatus/isReady/blocking/progress/usageCount` 每次读取重算，避免状态漂移。
5. **start 即认领**：用一条命令完成「检查就绪 + 认领 + 简报」，减少 agent 往返；简报聚合 get/dep/res/pre 的信息。
6. **release 必须留痕**：中断进度与 note 自动进入 context/openLoops/handoff，交接不靠口头。
7. **上下文有界**：决策/未关闭事项超限折叠为 system 摘要，原文留在独立日志。
8. **标签注册表**：任务只存编码，注册表集中管理别名/废弃/替代；未知标签默认 draft（`strict` 可选）。
9. **actor 五级解析**：优先显式 --by，其次环境变量，再 git 名，最后会话/系统；不因缺前缀阻断。
10. **v2/v3 数据升级内建备份**：`migrate` 与首次写入都先备份，迁移可 dry-run。
11. **详情索引不放任务正文**：全局配置只作本机路由索引，链接只能按项目标识解析；登记失败不影响任务命令，不修改系统注册表或桌面协议登记。
12. **只保留直达 HTTP 详情**：浏览器点击自定义协议会强制要求确认启动外部应用（如 Node），应用代码无法消除，会严重损害体验。已移除自定义协议、用户级注册、处理器入口及相关命令/参数；`detail link` 自动确保只读服务后返回最终本机 HTTP 地址。
13. **org v2：版本-里程碑两层组织，阶段层弃用（2026-12-28 老板拍板）**：层级从「里程碑-阶段-任务-子任务」改为「版本-里程碑-任务-子任务(可选)」。版本 = 迭代/发布火车（版本号即发版号，同一时刻仅一个 active，planning→active→released→archived）；任务以「当前版本清空」为目标。阶段数据**整体丢弃**——不保留、不转标签、不留迁移日志；历史里程碑归入保留的基线版本（现行名为 `v0.1.0`，archived 终态时保留，不可删除；旧历史基线编码读取归一化为 `v0.1.0`）。任务直接挂里程碑（`milestoneCode`），版本经里程碑派生。新建里程碑硬门槛：`--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填，`--criteria`（验收标准）建议填写、缺失只软警告；里程碑关闭证据门禁（R21）保留。旧数据升级＝读时内存升级 + `ptask migrate org-v2` 一次性显式迁移（自动全量备份作回退点）。`ptask stage` 与 `--stage`/`--stages` 全部明确拒绝。
14. **版本命名与版本说明规则（2026-12-28 老板确认；版本文档粒度按后续确认改为里程碑级）**：插件代码版本与技能版本统一为 `0.1.0`；ptask 版本域基线改为 `v0.1.0`（旧历史基线并入），存量当前版本（如原 `v4.10`）合并进唯一 `v0.1.0`（active、未发版、不可删除，由 `ptask migrate version-v0.1.0` 一次性完成，先全量备份、幂等，历史 `doneVersion` 不改写）。默认版本格式 `v{x.y.z}`：新项目自动 `v0.1.0`，自动下一个默认次版本递增 `v0.2.0`（patch 归零），修订版显式写 `v0.1.1`；项目 `docs/ptask/config.json` 的 `versioning` 节点可配 `format`/`pattern`/`autoIncrement`/`notesDir`/`archiveDir`（可选 `initial`），项目/用户指定格式以用户格式为准，显式编码优先，只有内置 `v{x.y.z}`/`v{x.y}` 支持自动编号、自定义正则或其他模板须显式编码。**创建时写清预期目标（不新增字段）**：版本创建 `--description` 必填（目标（一句话价值）/ 范围 / 验收口径），缺失报 `INVALID`；里程碑创建 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、`--criteria`（验收标准）建议填写（缺失只软警告）；它们是版本说明 / 里程碑版本文档的预期目标，交付/发版时只对照预期目标写实际结果、不重新定义目标；版本说明未写时进度页版本页头部「预期目标（版本说明对照）」与 `ptask version notes` 先展示预期目标。**版本文档粒度为里程碑级**：里程碑在交付/验收时编写自己的文档 `docs/versions/${version}_M-xxxx.md`（完整里程碑内部编码，如 `docs/versions/v0.1.0_M-0031.md`；按「关键变更 / 验证 / 注意」组织，写作标准见 `skills/ptask-workflow/references/doc-writing.md`（含对照预期目标写结果、带预期目标的输入材料与模式 A/B 输出结构：模式 A 约 150–300 字、模式 B 约 300–600 字））；任务不再写版本说明，任务交付由 `done --evidence/--version` 留证。版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿，`version note` 默认同步刷新（人工定稿不覆盖）；发版时定稿版本说明、归档里程碑文档到 `docs/versions/archive/${version}/`（保留可恢复副本与 `manifest.json`，活动目录只留最终 `${version}.md`）、记 `releasedAt`。`done --version` 仍是任务完成证据的交付版本或真实提交哈希，独立于版本域、不互相改写；版本域动作不执行 npm publish、不真实发版。
15. **需求池（`default`）更名与版本迭代选择性认领（2026-12-28 老板澄清）**：无版本归属的 `default` 里程碑保留并统一改名「需求池」——内部编码 `default` 不变、永远不可删除、`versionCode=null` 不归属任何版本，显示名「需求池」，用来收存临时想法、临时需求或创意（进度页未归版本分组显示「需求池（未归版本）」；详情页 `#M-default` 为需求池视图）。流程：临时想法/需求/创意用 `ptask create --title "..."` 放入需求池（不指定里程碑，缺省归 `default`）；版本迭代时从需求池**选择性认领**——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 将其移入当前版本里程碑并推进；需求池条目**不纳入**当前版本进度/版本清空判据；明确属于当前版本的新工作可直接挂当前版本里程碑（`ptask create --title "..." --milestone <M-xxxx>`）。不改变 `default` 编码、不改变新建任务默认归 `default` 的行为。
