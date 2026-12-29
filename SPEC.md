# SPEC：ptask 任务插件设计规格

> **适用范围：** 本文件描述仓库当前 **0.1.0 代码基线**（版本域基线 `v0.1.0`）的数据结构、命令、状态机、界面与迁移契约。实现与 CLI 帮助以本文件为准。
>
> **2026-12 文档更新：** 通用技能清单包含 `project-task-board`（0.1.0，ptask 使用范式）与独立的 `boss-communication`（0.1.0，向老板汇报与请示）。两者都采用 RISEN 结构；`project-task-board` 明确“用户习惯优先／默认边界”、按复杂度分档、写回有据与真实任务链接，并同步版本规则、里程碑级版本文档（写作标准与提示词）与发版归档；`boss-communication` 负责结果先行的汇报、用提问工具给可行选项与推荐、未获真实答复不当作同意。技能安装、状态与移除只由 `ptask skill` CLI 负责，按“目标入口 × 技能”分别形成链接与状态；任务页不再承载技能引导或安装；详见两份技能源稿。文档已移除项目专属流程、旧版 G0–G4 强制阶段、内部导出和过时版本日志；不再保留第二套行为规范。
>
> **代码基线回顾：** 当前 0.1.0 代码基线沿用任务依赖与就绪、开工简报、任务上下文、前置条件/资料/因果、Actor 与 Git、任务库 v4／归档 v3／组织文档 v2／标签 v1 数据版本与扩展退出码。早期 4.0.0 的三层组织（里程碑、阶段、任务，嵌套 ≤ 5）已在 org v2 重构后改为 版本→里程碑→任务（见 §4/§5/§19）；阶段层与旧历史基线仅属兼容口径，现行版本域默认格式为 `v{x.y.z}`、基线版本为 `v0.1.0`（规则见 §4.2 与 §19 第 14 条）。

## 1. 定位与边界

- **项目级**：数据属于项目，不是全局任务池。项目 = 会话工作目录解析出的项目根；同一项目的多个会话共享同一份任务。共享不等于无主：每次调用解析**会话标识**（`PTASK_SESSION` > DSH 注入的 `DSH_SESSION_ID`），任务记录创建/持有会话，认领与完成按会话防护（见 §9「会话标识」）。
- **按需使用的协调工具**：`ptask` 是项目级任务的唯一命令行入口，但不是所有动作都必须登记。纯问答、一次性检查和不需保留的小动作可直接完成；简单明确任务可先做后补记；复杂需求先给方案、里程碑和验收，确认后再开发。`todo_write` 管当前会话计划，`team_task_*` 管多 agent 分工。
- **版本-里程碑组织（org v2）**：版本(version) = 一次迭代/发布火车（默认编码 `v{x.y.z}`，新项目自动 `v0.1.0`，默认次版本递增下一个 `v0.2.0`、修订版显式写如 `v0.1.1`；项目可在 `docs/ptask/config.json` 的 `versioning` 节点自定义格式；版本号即发版号，同一时刻仅一个 active，基线 `v0.1.0` 不可删除）；里程碑是版本内对外可验收的交付检查点——少而稳定，来自项目计划/合同节点/发布节点；关闭须附验收证据，user/customer 签收方式另须签收凭证。任务管可执行叶子，通过 `milestoneCode` 直接归属里程碑（子任务为 parentId 可选层，深度 ≤ 5）；阶段层已弃用（2026-12-28 决策，历史阶段数据整体丢弃）。跨里程碑只依赖能力契约，任务默认独立，不为了形式强挂关系；明确属于当前版本的新工作直接映射当前版本的里程碑，不强制建组织。**无版本归属的 `default` 里程碑保留并统一改名「需求池」**：内部编码不变、永远不可删除、`versionCode=null` 不归属任何版本，显示名为「需求池」，用来收存临时想法、临时需求或创意；临时想法、临时需求或创意用 `ptask create --title "..."` 放入需求池（不指定里程碑，缺省归 `default`），需求池条目**不计入当前版本进度/版本清空**；版本迭代时从需求池**选择性认领**——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作直接挂当前版本里程碑（`ptask create --title "..." --milestone <M-xxxx>`）。任务以「当前版本清空」为目标：active 版本全部里程碑的叶子任务 done 即版本可发版。**创建时写清预期目标（不新增字段）**：版本创建 `--description` 必填（目标（一句话价值）/ 范围 / 验收口径）；里程碑创建 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、`--criteria`（验收标准）建议填写（缺失只软警告）；它们是版本说明 / 里程碑版本文档的预期目标，交付/发版时只对照预期目标写实际结果、不重新定义目标（详见 `docs/VERSIONING.md` §3.4）。**版本文档按里程碑编写**：每个里程碑在交付/验收时写 `docs/versions/${version}_M-xxxx.md`（完整里程碑编码，如 `docs/versions/v0.1.0_M-0031.md`，按「关键变更 / 验证 / 注意」组织，写作标准见 `docs/templates/version-notes-prompt.md`），任务不再写版本说明；版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿，发版时定稿并归档里程碑文档到 `docs/versions/archive/${version}/`（保留可恢复副本与 `manifest.json`，活动目录只留 `${version}.md`，详见 §4.2 与 `docs/VERSIONING.md`）。closeout/status 附里程碑健康警告（单任务/待验收/长期停滞），只提示不门禁。
- **不是**：需求管理、测试用例系统、业务验收或发布审批的替代；也不是 Jira 式多人协作系统（无评论/附件/多人指派）。提示词不产生代码尚未实现的状态或链接能力。

## 2. 交付形态

- 包：`dsh-project-task`（目录 `dsh-plugins/dsh-project-task`），bin 为全局命令 `ptask`。
- Host 半边：项目解析、全局 SQLite 存储（任务、归档、组织、遗留标签、时间线、用户名）、CLI、只读视图 HTTP 与设置／备份操作接口。运行要求 Node.js ≥ 24，使用内置 `node:sqlite`。
- Client 半边：`conversation.view` 标签页「任务」与 `plugins.bundle.config` 插件页原生配置区（key=`dsh-project-task`）；**不注册** `sidebar.panellist` / `main`、`settings.section` 或嵌套行配置。右侧栏仅注册一个页类型与引导胶囊（`sidebar.right.pane.tab`）：点击后本体解析会话项目并改开右侧栏页内 Browser 标签承载「项目进度」URL 页（唯一进度展示面），本体打开后即关闭自身。任务项通过 DSH 的 `sidebarRight.openTab('browser', { params: { url } })` 在右侧栏打开只读链接，与正文消息链接使用同一原生入口并遵循 Chat 的链接打开位置偏好。
- **不再注册任何 model-facing `ptask_*` 工具**；CLI 是唯一任务写入入口，通过 `service.act()` 变更 SQLite；Web 任务视图只调用只读投影 `getState/getTask/getPeople` 与导出。插件配置区只允许保存用户名、导入／导出 JSON 备份。

## 3. 项目解析

输入是会话或 CLI 的 cwd，输出项目根：

1. 从起点向上最多 9 层，**先逐级查询全局 SQLite `projects.project_key`**，命中最近祖先即返回其规范 `root`；不检查任何快照文件；
2. 未命中时，仅为兼容尚未导入的旧项目，再整条链找旧 `docs/ptask/tasks.json` 标记；它只用于触发首次迁移，成功后即删除；
3. 再未命中，找最近的 `.git` 作为新项目根；都没有则用 cwd。首次初始化只创建 SQLite 数据，不创建任务 JSON 快照。

CLI 可用 `--root DIR` 覆盖；`PTASK_ROOT` 次之。UI 侧由 Host 用 `workingDirectory.get(session)` 解析，浏览器不传路径；解析失败 → `NO_PROJECT`。

## 4. 数据模型

### 4.0 全局 SQLite 主库与显式 JSON 备份

- **主库**：用户全局 `~/.config/ptask/ptask.sqlite`（可用 `PTASK_DB_PATH` 覆盖用于隔离／测试），单文件保存所有项目；`PRAGMA user_version = 2`（org v2：tasks 表 `stage_code` 列已改名 `milestone_code`，v1 库由 `ptask migrate org-v2` 一次性迁移）、WAL、busy timeout、外键开启。
- 表：`projects(id, project_key=规范化根路径, root, name, username, state_json, created_at, updated_at)`；`tasks(project_id, task_id, parent_id, status, priority, holder, milestone_code, archived, position, updated_at, task_json)`，主键 `(project_id,task_id)` 并有状态／负责人／更新时间索引；`history(seq, project_id, at, revision, action, actor, entry_json)`；`settings(key,value)` 保存 `global_username`。
- 任务按行增量写入。`task_json` 保留完整领域对象与旧兼容字段；索引列是投影。`state_json` 保存 board/archive 头部、org v2 组织文档（versions + milestones）、遗留 tags 文档。SQLite 事务同时覆盖任务增量与时间线，消除跨文件半写。
- `ptask` 的领域校验、状态机和导出仍在服务层；`lib/database.js` 的 `SqliteTodoStore` 是唯一在线存储，`lib/store.js` 的旧 `TodoStore` 仅保留作 `.dsh` 旧版迁移读取器和隔离契约测试。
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

- **版本**：默认编码 `v{x.y.z}`（`/^v\d+\.\d+\.\d+$/`，如 `v0.1.0`、`v0.2.0`），版本号即发版号；状态流转 planning → active → released，planning/active/released 可归档，archived 终态；**同一时刻仅一个 active**（发布火车）。新项目自动编号从 `v0.1.0` 起，之后默认 `autoIncrement=minor` 次版本递增（`v0.1.0` → `v0.2.0`，patch 归零）；任何显式传入且符合项目格式的编码优先（修订版显式写 `v0.1.1`）。项目可在 `docs/ptask/config.json` 的 `versioning` 节点配置 `format`/`pattern`/`autoIncrement`/`notesDir`/`archiveDir`（可选 `initial`；只有内置 `v{x.y.z}` 与 `v{x.y}` 支持自动编号，自定义正则 `pattern` 优先，其他模板/自定义正则须显式编码；非法配置报 `PARSE_ERROR`，详见 §10 与 `docs/VERSIONING.md`）。`v0.1.0` 是保留的基线版本（不可删除）；存量项目由 `ptask migrate version-v0.1.0` 将旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），历史任务 `doneVersion` 证据不改写。**创建版本时 `--description` 必填**（按“目标（一句话价值）/ 范围 / 验收口径”写），缺失报 `INVALID`；它是版本说明“一句话结论 / 本版重点”的预期目标，版本说明未写时进度页版本页头部「预期目标（版本说明对照）」与 `ptask version notes` 先展示这段预期目标。每个版本创建时自动自带一个「默认里程碑」（description 继承版本预期目标，acceptMode=user）。无版本归属的 `default` 里程碑显示名为「需求池」（`versionCode=null`、永远不可删除），用于收存临时想法、临时需求或创意；需求池条目不纳入版本进度/版本清空，版本迭代时经 `ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 选择性认领进当前版本里程碑并推进，明确属于当前版本的新工作可直接挂当前版本里程碑。
- **里程碑**：内部编码 `M-\d{4,}` 全局唯一永不改变；显示标签 `<版本号>-M<版本内序号>`（如 v0.1.0-M1）派生自 `versionCode` + `versionSeq`。新建硬门槛：`description`（预期达成什么结果与范围）与 `deliverable`（可验收的预期交付物）必填，缺失报 `INVALID`；`acceptanceCriteria`（验收标准，`--criteria`）建议填写、缺失只软警告、不拦截。三者是里程碑版本文档（模式 A）的预期目标。关闭门禁（R21）：`status=done` 必须附 `doneEvidence`，acceptMode 非 self 另需 `signOff`。
- **版本文档与版本说明（文档，不落 SQLite）**：粒度是**里程碑级**——每个里程碑在交付/验收时编写自己的版本文档 `docs/versions/${version}_M-xxxx.md`（完整里程碑内部编码，如 `docs/versions/v0.1.0_M-0031.md`；按「关键变更 / 验证 / 注意」组织，模式 A 约 150–300 字，写作标准见 `docs/templates/version-notes-prompt.md`）；任务不再写版本说明，任务交付由 `done --evidence/--version` 留证。里程碑版本文档与版本说明**只对照创建时的预期目标写实际结果**（达成/未达成或偏差），不重新定义目标；生成提示词 v1.1 的输入材料必须带预期目标并自检是否兑现。版本说明 `docs/versions/${version}.md` 从本版本里程碑文档汇总提炼或人工定稿（模式 B 约 300–600 字：一句话结论 + 本版重点 ≤3 + 主要变更按主题合并 + 使用与验证 + 注意事项）。`version note <code> --milestone <M-xxxx> [--title "..."] [--text "..."] [--file <path>] [--append] [--no-sync]` 写/追加里程碑文档：里程碑须存在且归属该版本（`default` 需求池或跨版本里程碑报 `INVALID`，不存在报 `NOT_FOUND`；旧版按任务编写的参数以 `INVALID` 提示改用 `--milestone`），默认同步刷新版本说明（`--no-sync` 跳过；已有无自动生成标记的人工定稿默认保留）。`version notes <code> [--json]` 查看版本说明、开发中里程碑文档与归档副本（先输出“预期目标：<版本 description>”，版本说明缺失时提示交付后对照预期目标写实际结果；`--json` 含 `expected`）。`version compile <code> [--notes-file <path>] [--force]` 自动把里程碑文档汇总为 `主要变更` / `使用与验证` / `注意事项` 三节（`关键变更`/`改了什么`→主要变更，`验证`/`结果与验证`→使用与验证，`注意`/`影响与迁移`/`其他`→注意事项；同类合并去重，不出现逐里程碑文件名/编码/任务编号）；`--notes-file` 以该稿定稿，已有版本说明是无自动生成标记的人工定稿时默认保留、`--force` 才覆盖。`version release` 先定稿版本说明（对照版本预期目标写实际结果），再把活动里程碑文档复制到 `docs/versions/archive/${version}/` 并写 `manifest.json`，确认副本存在后清理活动里程碑文档（活动目录只留最终 `${version}.md`），最后记 `releasedAt`；归档幂等、副本可恢复。`notesDir`/`archiveDir` 可在 `versioning` 中改路径。版本文档与归档只是版本域文档动作，不执行 npm publish、不改 package.json、不修改任务 `doneVersion`（详见 `docs/VERSIONING.md`）。
- **Git 推送标签**：每次 `git push` 代码前按当前 active 版本编码打 annotated tag（如 `v0.1.0`）指向本次推送提交，并随分支一起推送；**不为里程碑打 git tag**（里程碑使用台账内 `M-xxxx` 内部编码与 `<版本号>-M<序号>` 显示标签，git tag 只标记版本快照）。推送前先 `git fetch` 核对本地与远端同名标签：指向同一提交则复用，指向其他提交时不静默覆盖——active 未发版版本确认远端未变后可用 `--force-with-lease` 前移，已 `released`/`archived` 版本标签不可移动、先创建并激活下一版本再推送（详见 `docs/VERSIONING.md` §5.1）。
- **`default` 需求池（未归版本）**：`default` 里程碑显示名为「需求池」，用来收存临时想法、临时需求或创意；内部编码 `default` 不变，始终存在且永远不可删除，`versionCode=null` 不归属任何版本，不计入版本进度/版本清空；文件缺失时**读取即合成**（不写盘）；`ptask init` 写入。临时想法、临时需求或创意用 `ptask create --title "..."` 放入需求池（不指定里程碑，缺省归 `default`）；版本迭代时从需求池选择性认领——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 将其移入当前版本里程碑并推进；明确属于当前版本的新工作可直接挂当前版本里程碑（`ptask create --title "..." --milestone <M-xxxx>`）。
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
`ptask ready` 只返回 `isReady` 的叶子；`ptask start` 先判 `isReady`，不就绪 → `NOT_READY`（10）。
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
- 不生成 Markdown 或项目内 JSON 快照；JSON 仅在显式备份导出时产生、在显式导入时读取。读模型统一走 `ptask show` 的分级视图。

## 8. 命令契约

### 8.1 Agent 六个动作

| 命令 | 行为 |
|---|---|
| `ptask ready [--limit N] [--milestone M]` | 只列就绪叶子 |
| `ptask start <id>` | 认领 + 开工简报；不就绪 `NOT_READY` |
| `ptask done <id> [--evidence] [--version] [--force]` | 完成；自动证据/版本；解锁下游 |
| `ptask release <id> [--note] [--force]` | 释放 + 交接 |
| `ptask block <id> --reason` | 阻塞并把原因写入 openLoops |
| `ptask create --title ... [--milestone M] [--priority P0..P5] [--parent] [--blocked-by] [--notes]` | 新建；编码自动分配；标签/紧急度/`--stage` 参数已移除（`--stage` 明确 INVALID） |
| `ptask show <id> [--context|--full]` | 默认摘要；关系/完整按需 |
| `ptask note decision|progress|loop <id> ...` | 写回决策/进度/未关闭事项 |

### 8.2 管理命令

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

**org v2 命令面（2026-12-28 起；版本编号与版本说明规则以本节及 `docs/VERSIONING.md` 为准）**：`version` 域承载版本生命周期与版本文档——`create [code] --name ... --description "目标/范围/验收口径" [--activate]`（编码可缺省自动编号：新项目自动 `v0.1.0`，之后默认次版本递增 `v0.2.0`；显式编码须符合项目格式且优先；`--description` 必填（目标（一句话价值）/ 范围 / 验收口径），缺失报 `INVALID`（退出码 5），它是版本说明的预期目标，版本说明未写时 `version notes` 与进度页先展示这段预期目标；自动附带默认里程碑）、`list/get/update/activate/release/archive/delete`（单 active 发布火车；`delete` 要求版本下已无里程碑，`v0.1.0` 基线不可删除；`release` 定稿版本说明、归档里程碑文档保留副本并记 `releasedAt`，可选 `--notes-file <path>`）、`note <code> --milestone <M-xxxx> [--title "..."] [--text "..."] [--file <path>] [--append] [--no-sync]`（按里程碑写/追加版本文档 `docs/versions/${version}_M-xxxx.md`，默认同步刷新版本说明；里程碑须归属该版本，`default` 需求池或跨版本里程碑报 `INVALID`，不存在报 `NOT_FOUND`；旧版按任务的参数以 `INVALID` 提示改用 `--milestone`）、`notes <code> [--json]`（查看版本说明、开发中里程碑文档与归档副本；先输出“预期目标：…”并在版本说明缺失时提示交付后对照预期目标写实际结果，`--json` 含 `expected`）、`compile <code> [--notes-file <path>] [--force]`（合并里程碑文档为版本说明的 `主要变更`/`使用与验证`/`注意事项` 三节或按稿件定稿，人工定稿默认保留、`--force` 才覆盖）。`milestone create` 硬门槛 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、缺失报 `INVALID`；`--criteria`（验收标准）建议填写、缺失只软警告；三者是里程碑版本文档的预期目标；`--version` 缺省用当前 active 版本。`task create/update/list/ready` 的 `--milestone` 接受编码（M-xxxx/default），list/ready 过滤另接受版本内标签（v0.1.0-M1）与唯一名称；`task create` 不指定 `--milestone` 时任务缺省归 `default`（需求池，不归属任何版本、不计入版本进度/版本清空），版本迭代时从需求池选择性认领——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 移入当前版本里程碑并推进，明确属于当前版本的新工作可直接挂当前版本里程碑。`ptask stage` 命令族与 `--stage`/`--stages` 全部退役：明确 `INVALID`(5) 拒绝并指路 `--milestone`/`--version`。`ptask migrate org-v2 [--dry-run]` 与 `ptask migrate version-v0.1.0 [--dry-run]` 是两个独立的一次性数据库迁移（见 §13）。

页面/脚本动作：`ptask admin archive|archive-batch|unarchive|delete|claim-batch|release-batch|check|timeline-clear|import-file|export|templates|people|repair-people|backup-export|backup-import`（不进技能主流程提示词）。`backup-export [--json]` 从 SQLite 生成备份包输出到 stdout，不写任何项目文件；`backup-import <file>` 是设置页导入的无界面等价入口，不改写输入文件。`reopen`、`unblock`、`timeline` 只保留顶层入口；旧 `admin import` 与专用 `TODO.md` 解析已移除，文件导入统一走 `import-file`。

**已移除的 CLI 能力（2026-12-23）：** 整个 `tag` 域（`tag add/update/deprecate/list/todos`）已从入口、帮助、schema 和实现中删除。`--urgency`、`--tags`、`--tag` 从 `task create/update/list`、旧 `create/update/list/next/continue`、`admin claim-batch/release-batch` 和 `pre add` 移除；传入旧参数明确 `INVALID`(5)，不静默接收。`pre add --type tag_done`、`timeline --type tag` 同样拒绝。CLI 文本输出不再出现优先级之外的“紧急度/紧急”，不再显示任务标签；CLI `--json` 统一剥离遗留 `urgency`、`tags` 字段。`init`/`migrate` 不再创建标签库，`doctor`/`whoami` 不再报告标签路径或草稿统计。底层服务中的旧标签数据结构仅用于兼容既有数据，不是 CLI 入口。

**命令自发现**：`lib/cli/schema.mjs` 是命令/参数/示例的唯一注册表。`ptask --help` 默认只展示日常动作与按需查看入口；`ptask help --all` 展示完整命令目录与兼容别名；域和子命令帮助给出具体动作与参数。`ptask schema --json` 始终返回全部 action 与参数。新增命令必须同时更新注册表。

**JSON 通道**：`admin export --format json` 输出完整任务记录（`dependsOn` 为 id 数组，`dependsOnDetail` 带 type/note）；`admin import-file <file> [--dry-run] [--create-only]` 按 id 幂等合并——已存在只更新该行给出的字段、`context.decisions` 追加，不存在则新建并把原 id 写进 `legacyId`。导入逐行返回 `created/updated/unchanged/failed` 与原因，依赖找不到单独列出；含失败行时退出码 1。`--create-only` 不做 id 匹配，用于跨项目复制。

**HTML 导出**：`admin export --format html` 由 `lib/html-report.js` 产出数据模型，`templates/report.html` 负责版式（单文件、无 CDN、离线可开）。模板用 `{{ptask_*}}` 占位符，缺 `{{ptask_DATA}}` 报 `PARSE_ERROR`；`--template` 支持内置名或本地路径，`admin templates` 列内置模板。CLI 与 HTTP 共用 `exportData(state, scope, format, config, options)`；HTTP 只接受内置模板名以防路径穿越。

**五项能力补完**：`role: container` 可显式声明（派生容器在 `decorateTask` 里给出有效 role，JSON 导出携带）；`task sync-parents [--dry-run]` 收口子任务已全完成或已归档的父任务并聚合版本/证据；`ptask done --backfill --version` 跳过 doing 校验、时间轴记 `backfill`；`task suggest` 只读给一条建议 + 排序理由（顶层 `next` 的 JSON/文本也带 `reason`）；清除 open 任务残留 holder 记 `holder_fix`，`category=admin`，默认时间轴隐藏，`--all` / `--type admin` 可查看。

**显式 root 守卫**：`--root`/`PTASK_ROOT` 指向既不在全局 SQLite 又没有旧 `docs/ptask/tasks.json` 可迁移快照的目录时，写操作报 `NO_PROJECT`(7) 而非静默新建第二套库；`init/migrate/doctor` 例外。`person` 优先取插件设置的有效用户名（项目 > 全局），未配置时才回落到目标项目的 git `user.name` 等旧规则。

### 8.3 兼容别名（隐藏，不教给 agent）

`status/list/get/next/continue/create/claim/release/block/done/update/admin`，以及 `unclaim`（= release）。
`next`/`continue` 是 v1 的批量认领入口（默认 1/3 条），保留给旧脚本；v2 技能只教 `ptask ready/start`。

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

## 12. UI 契约（只读：聚焦看板 + 任务全景）

**定位：** DSH「任务」页是只读视图，用来回答“现在最该关注什么”和“整体做到哪了”。任务、组织、标签、技能或配置的变更全部由 Agent 使用 `ptask` CLI；页面不接收任务内容输入、不展示命令示例或操作指引，只显示任务事实、视图内导航、显示筛选所需的状态单选与负责人筛选，以及导出和刷新。默认视图与任务全景的同状态排序属于低频全局偏好，放在 DSH「插件 → 任务」插件页的原生配置区调整；插件设置页按「任务 / 内容与索引 / MCP 服务 / 显示与数据」四个分组页签展示，默认任务组，只显示当前分组。用户只需告诉 Agent 想做什么，或让 Agent 自主推进。页面是 `conversation.view`，`id="task"`，label 走 locale（zh 任务 / en Tasks）。

**HTTP 接口。** 共享 `/api/dsh-project-task` 通道精确注册以下端点：

- GET `/health` → `{ version, services, hint }`，区分接口缺失与会话服务缺失。
- GET `/state?sessionId=…` → SQLite 实时读取的 tasks/派生字段、归档、版本/里程碑、标签、counts、actor，并附 `database.id` 与 `detail` 链接信息。为任务链接确保登记和只读服务可用。
- GET `/task?id=…&sessionId=…` → 兼容用的单任务只读投影；新 UI 不再请求它，详情由独立 link 页读取。
- GET `/export?…` → 只读导出 md/xlsx/json/html；只接受内置 HTML 模板名。
- GET `/settings?projectId=…` → `{globalUsername, projects:[{id,name,username,effectiveUsername,activeCount,archiveCount,updatedAt}], selectedProjectId}`；不暴露根路径。
- POST `/settings/username` → `{scope:"global", username}` 或 `{scope:"project", projectId, username}`；保存后返回最新设置摘要，并刷新已打开任务页的身份。
- GET `/settings/export?projectId=…` → 从 SQLite 生成完整 `ptask.snapshot` 附件（`application/json`）；不写项目文件。
- POST `/settings/import` → `{projectId, text|dataBase64}`，解析并事务性导入备份，返回任务／归档计数与最新设置；导入后刷新任务页。
- GET `/settings/mcp` → 返回设置页可编辑的 MCP 配置字段（`mcp.json`；token 只返回 `tokenSet`，不显式回显）、`mcp-state.json` 运行状态及 `mcpManagerAvailable` 降级标记；配置读取仅用于本地设置页编辑。
- POST `/settings/mcp` → 只写入 `mcp.json`（保留未知字段与未修改 token，token 可显式清除）；MCP 运行时在内部读取、校验并应用，运行/失败状态由 `mcp-state.json` 提供，不在该 POST 中校验或启动服务，也不通过 MCP 工具/资源或 CLI 参数暴露配置读取。

`/action`、`/import`、`/skills`、`/version`、`/timeline`、`/people` 等旧任务写接口不挂载。非声明方法返回 405 `METHOD_NOT_ALLOWED` 与 Allow；POST 仅限设置／备份端点并要求本机插件客户端头 `x-dsh-project-task-client: 1`。设置写入是插件自己的配置／备份能力，不是任务编辑。`ui.defaultTab` 已停用；`ui.enabled` 仍控制是否挂载视图。CLI 的 `admin people` 等能力不受影响。

**统一头部与导航。** 「聚焦看板」与「任务全景」两个只读视图切换按钮，加导出、刷新。首次使用默认打开聚焦看板，之后沿用最近一次选择的视图；该选择也会在设置的默认视图中同步显示。标题区只显示“任务／只读视图”或加载状态，不显示路径、revision、命令或操作步骤。主界面只在任务全景保留负责人筛选下拉，不提供自由输入框、排序下拉、技能按钮、校验按钮或任务写入按钮。

### 12.1 聚焦看板（初始默认主视图）

- **目的：** 先告诉用户当前最值得关注或推进的一件事，不承担全量管理。
- **主任务选择：** 先选负责人是当前 `actor.person`（大小写不敏感）的 `doing` 任务；否则选 `isReady` 就绪叶子。顺序与 CLI `suggest` 一致：优先级 P0→P5、紧急度降序、创建时间升序、ID 升序。
- **主卡内容：** 仅任务事实：眉标“正在推进”或“建议优先关注”、ID、优先级、负责人（有则显示）、标题、目标或备注摘要（最多 180 字）和一个只读“详情”按钮。**不渲染 `ptask` 命令、参数、证据/版本模板、操作提示或代码块。**
- **备选：** 最多两条“其他可开始的任务”，只显示 ID、标题、优先级，整行可点开详情。已完成、已取消不进入推荐。
- **统计与空态：** 只显示进行中／可开始／已阻塞计数。没有可推进任务时显示等待或“这里还没有任务”，可写“想做什么，直接告诉 Agent 即可”；没有命令示例或输入。底部只保留非命令的只读说明，不得出现 `ptask`、CLI 或操作参数。

### 12.2 任务全景（次入口）

**任务全景**是唯一的完整只读查看视图，也是导出之外的只读盘点入口。它覆盖活跃与归档任务，展示范围、状态、进度和下一步所需的完整任务事实。

**密度。** 整体基准字号 12px／行高 1.4，页面内边距 14px 18px 32px，内容最大宽度 1400px；全景标题 15px，版本名 12.5px，里程碑名 12.5px，叶子标题 11.5px，元信息与状态 10.5px；叶子行最小高度 27px、上下内边距 3px、行间距 2px，列表/卡片间距 6px。保持同等信息量的同时让单屏能显示更多任务。聚焦看板同步收敛字号、头部和卡片间距。

**层级与排序。**

- 组织顺序（org v2）：版本 → 里程碑 → 父任务（容器）→ 子任务／叶子任务。未归版本的里程碑（`default` 需求池／历史遗留）置底单独成组（进度页分组显示为「需求池（未归版本）」）；未知里程碑由任务数据合成显示，不丢任务。版本框头部显示版本编码/名称/生命周期状态标签（规划中/进行中/已发版/已归档），active 版本高亮。
- 具有子任务或 `role=container` 的任务是汇总父任务，递归展示子级；普通叶子任务直接列在里程碑下。
- 叶子状态顺序固定为 **进行中 `debug` > 可开始 `info` > 受阻 `warn` > 已完成 `success` > 已取消 `error`**。父任务按其可见后代的最早状态排序。始终先按状态排序，再按设置中选择的同状态排序方式：`priority`（默认，P0→P5 再最近更新）、`updated`（最近更新在前）或 `created`（最近创建在前），同值按 ID。界面不展示紧急度，也不将其作为前端排序展示项。
- 里程碑、父任务行可点击折叠/展开（版本是静态分组头，不可折叠），折叠状态保存在当前页面内存；点击里程碑行内 ID/标题或叶子和父任务行可打开只读详情。任务行的版本 chip 只是信息展示——版本没有独立页面。

**文字状态只属于叶子任务。** 只有可执行叶子任务显示颜色一致的胶囊标签；父任务、里程碑、版本不显示任何文字状态、状态徽标或流转标签，只显示标题与进度条／完成数（版本框的生命周期状态标签是版本自身的流转事实，不是任务状态）。

| 叶子状态（按派生后） | 标签 | 语义色键 |
|---|---|---|
| `done`（含归档完成） | 已完成 | `success` |
| `doing` 且未被阻塞 | 进行中 | `debug` |
| 有未完成硬依赖或未满足必填前置（有效状态 blocked） | 受阻 | `warn` |
| `open` 且 `isReady`（或同一 info 类的未开始开放任务） | 可开始（不就绪时文字为未开始） | `info` |
| `cancelled` | 已取消 | `error` |

**颜色、筛选与进度条。**

- 在 `.dsh-project-task` 上定义一组语义变量：`--dpt-tone-success:#3fb950`、`--dpt-tone-debug:#a371f7`、`--dpt-tone-warn:#d29922`、`--dpt-tone-error:#f85149`、`--dpt-tone-info:#58a6ff`。`.dpt-tone--<key>` 映射为 `--tone`。
- 叶子状态胶囊文字/边框/底色、图例圆点、分段进度条和详情中的主状态 chip 共用同一组色键；不得为同一状态另起颜色。
- 每个版本、里程碑和父任务的进度条是多段颜色条：按 `success → debug → warn → info → error` 排列，每段宽度＝该语义状态的叶子任务数／总叶子数。旁边只显示数字如 `39/48`，不写状态文字。进度只统计其下最底层叶子，不把父任务再计一次。
- 全景顶部显示“任务全景”、简短说明、总体进度（全部叶子的多段条与完成数/总数）。进度始终统计完整范围，不随显示筛选缩减。
- **状态筛选行：** 在全景英雄区下方放一行紧凑工具栏。左侧是单选状态颜色按钮：活跃（默认，中性色，显示进行中／可开始／受阻）、进行中（debug）、可开始（info）、受阻（warn）、已完成（success）、已取消（error）、全部（中性色）。按钮圆点与选中态使用同一 `--tone`，同一时刻仅一个 `aria-checked=true`；任务可见性依此筛选。右侧同一行只保留“按负责人筛选”下拉（全部负责人／未指派／任务负责人，归档完成取完成人）；排序下拉移到设置，不占用全景工具栏。
- **全局偏好：** 当前视图、筛选状态、负责人和同状态排序保存在浏览器 `localStorage` 的全局键 `dsh-project-task-view-prefs-v1`（JSON `{view,status,owner,sort}`），跨项目共享并在重启/重新打开后恢复；读取时校验枚举值并回退默认，旧版缺少 `view` 的存储仍打开聚焦看板。控件只写当前浏览器的显示偏好，不调用任务写接口。筛选后没有匹配任务时显示“没有符合条件的任务”说明，不显示命令。没有任务时只显示“还没有任务／告诉 Agent 想做什么”。

**叶子行信息（只读）。** 状态胶囊、ID、标题、P0–P5 优先级徽标、负责人（归档完成取完成人）、更新时间、完成版本（done 且有版本）。**移除标签和紧急程度展示**：不渲染标签名、紧急度数字/文字或相应空占位；详情头部也只保留优先级徽标，不显示紧急度或标签。其余上下文、依赖、证据等通过只读详情查看。

**详情与导出。**

- **旧 UI 详情弹窗已删除**：不再有 `detailId/detail` 状态、`/task` 前端请求、详情弹窗 DOM、关系图／流转图组件或对应样式。聚焦看板任务卡、备选行、全景叶子和父任务项统一为 `<a href="http://127.0.0.1:<全局端口>/detail?id=<项目标识>#<完整任务编号>" target="_blank" rel="noopener noreferrer">`；父任务行仅折叠箭头不是链接，点击题名／行主体进入详情。
- **链接点击由 DSH 原生打开**：普通左键按 Chat 同一规则读取 `ui-chat.linkOpening`；为 `sidebar` 且 DSH 注册了 Browser 类型时调用 `ctx.sidebarRight.openTab('browser', { params: { url } })`，在当前会话右侧栏显示 link 详情；`new-tab` 时调用 `window.open(url,'_blank','noopener,noreferrer')`；Ctrl／Shift／Alt 等修饰点击保留浏览器原生行为。任务插件不自行创建窗口、iframe 或改写侧栏，也不修改 DSH 的原生处理器。`/state.detail` 不可用时条目降级为非链接事实显示。
- `/state` 由 Host 调用 `prepareDetailLinks`：登记项目、解析全局端口并复用 `ensureDetailService` 唤醒只读服务，使普通锚点无需再发 JS 请求。DSH 重启后首次打开任务页会重新确保服务可用。
- 导出仍从只读 GET `/export` 下载：HTML 为单文件离线报告；XLSX 纯 JS 生成 `总览`（KPI、分布与 4 张图表）和 `任务明细`（配色、隔行、冻结、筛选、打印设置），失败返回错误 JSON。此导出是表格／报告快照；整项目备份导出走插件配置区 GET `/settings/export`。

**视图边界：** 只提供上述两个只读视图、只读详情与导出。全景主界面只保留状态单选与负责人筛选；默认视图与同状态排序在插件页原生配置区调整，四类显示偏好均只写浏览器全局存储；不提供任务写入、标签/关键字筛选、旧标签页、自定义布局、快速新建、技能检测与安装入口。不要为已移除能力保留残留路由、按钮、提示或文档说明。

### 12.3 插件 → 任务：原生插件配置区

- Client 通过 `slots.inject('plugins.bundle.config', …)` 注册 `{ name:'plugins.bundle.config', key:'dsh-project-task' }`，DSH 插件管理器把该组件直接渲染在插件包「任务」详情页的描述与组件列表之间（`view:'page'`）。**不要注册 `settings.section` 或 `plugins.row.config`**，否则用户会被迫多点一层「插件 → 任务 → 组件行」才能看到配置；插件自有配置按 DSH 约定放回插件页，而不是全局设置弹窗。不替换根节点，不新增独立页面或服务。
- **显示偏好：** 默认视图（聚焦看板／任务全景）和任务全景排序（状态 → 优先级／最近更新／创建时间）。写浏览器 `localStorage`，所有项目共享；改变即时同步已打开任务页。
- **身份：** 全局用户名输入＋保存；首次初始化默认显示用户全局 git 名称，用户可修改或清空（显式清空持久保持，不再重置为默认）。项目下拉选择（显示数据库项目列表及当前项目用户名／继承占位）、项目用户名输入＋保存。项目空值＝继承全局；Host 通过原生用户名 API 持久化到 SQLite，保存后触发任务页刷新 `actor`，无需重启。输入最多 80 字符。
- **备份与恢复：** 「导出备份」以下载附件方式取得完整 JSON 备份包，不写任何项目快照；「导入备份」使用隐藏文件选择器接收 `.json`，先调用浏览器确认，再提交所选项目；成功后显示任务／归档数量并刷新任务页。JSON 错误、缺项目、无效备份均显示可读错误；导入事务失败不会部分覆盖，输入备份保持原样。项目选择默认取最近打开的任务页对应行，否则取数据库最近更新项目。
- **不放这里的功能：** 状态单选与负责人筛选随当前项目、查看目的而变，留在全景；刷新和打开详情是任务上下文操作，仍在任务页。任务内容／状态仍只由 CLI 写入。

### 12.4 插件介绍元数据

- `locale/zh.json`、`locale/en.json` 的 `meta.title`、`meta.description` 与 `meta.detail` 指向打包内 `docs/INTRO.zh.md`、`docs/INTRO.en.md`，避免插件页回退到 README。
- 采用「标准版极简」：说明插件是什么、聚焦看板／任务全景与只读链接详情、Agent 代办任务与管理能力（优先级、依赖、进展、决策、证据）、全局 SQLite 主库与显式 JSON 备份、插件配置区及用户名优先级。中文标题＋描述＋详情原文含 Markdown 和空白须为 200–300 字符（当前约 243，去格式空白约 223）；英文本地化允许自然扩展但仍只保留必要说明。`docs/DETAIL.md` 仍是任务详情服务技术文档，不复用为插件介绍。

## 13. 迁移

- **旧 JSON → 全局 SQLite（首次自动、成功后删除）**：某项目在数据库中没有行时，首次 store／org／tag 读取或写入读取原配置路径的 `tasks.json`、`archive.json`、`milestones.json`、`tags.json`、旧 `history.jsonl`，校验后在单个 SQLite 事务内建立项目行、任务行、组织／标签文档和历史。v2→v3 归一只在内存进行；**仅在 COMMIT 成功后删除这些旧文件**（连同旧 `history.jsonl`），不保留项目快照。任何解析、结构校验或写库失败均不提交、不删除，错误明确列出被保留的原路径；`config.json`、`.local-project.json` 等非快照不删除。
- **显式迁移**：`ptask migrate --dry-run` 严格只读，不触发自动导入／登记、不写 SQLite、不删文件。对仅有旧 docs 文件的项目，`migrate` 可为旧版本保存 `docs/ptask/.backup/v2-<时间>/` 回退副本，再由事务导入并删除原位置旧文件；`--keep-legacy` 保留原文件（先保存副本后恢复）。旧 `.dsh` 布局保留 ID/revision/nextId，旧 history 按约定丢弃，成功后默认删旧 `.dsh` 文件。已有 SQLite 行时 `migrate` 幂等返回「无需迁移」，不会用残留旧文件覆盖数据库；目标不同需 `--force` 先备份。
- **org-v2 一次性迁移（`ptask migrate org-v2 [--dry-run]`）**：阶段层弃用（2026-12-28）后的数据库结构迁移。`--dry-run` 输出只读预览（项目数/任务数/阶段归属/待丢弃阶段实体/待建基线版本/列改名计划），不写盘。实际执行：先**全量备份数据库文件作回退点**，再单事务改写全部项目——阶段实体整体丢弃（不转标签）、每个项目的历史里程碑归入保留的基线版本 `v0.1.0`（archived；旧历史基线读取时归一化为 `v0.1.0`）、`tasks` 表列 `stage_code` 改名 `milestone_code` 且每行 `task_json` 重写（`stageCode` → `milestoneCode`，经旧 stage→milestone 关系映射）、org 文档升级 v2、`PRAGMA user_version` 1→2。完成后二次运行幂等返回「无需迁移」。普通入口遇到 v1 库（含 `stage_code` 列）报 `SCHEMA_OUTDATED` 指路本命令；迁移函数自身以进程内标志豁免守卫，不对外泄漏。回退＝用备份文件覆盖回 `~/.config/ptask/ptask.sqlite`。
- **version-v0.1.0 一次性迁移（`ptask migrate version-v0.1.0 [--dry-run]`）**：版本编码规则改为默认 `v{x.y.z}`、基线 `v0.1.0` 后的数据迁移。`--dry-run` 只读预览（待合并的旧历史基线、待并入的旧两段式版本如原 `v4.10`、里程碑归属调整与备份计划），不写盘。实际执行：先**全量备份数据库文件作回退点**，再单事务改写全部项目——旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），原属里程碑改归 `v0.1.0`（版本内序号/标签随之派生），历史任务 `doneVersion`/`doneEvidence` 不改写；完成后二次运行幂等返回「无需迁移」。回退＝用备份文件覆盖回 `~/.config/ptask/ptask.sqlite`。
- `admin backup-import` 或设置页导入可从任意备份包恢复，覆盖当前项目对应数据；`init`、普通任务操作、`backup-export`、`backup-import`、`migrate` 均不再生成项目快照文件。运行需要 Node 24+；`doctor` 检查 SQLite 数据库、用户名和旧输入状态。

## 14. 历史

- 在线历史为 SQLite `history` 表只追加记录，与业务增量同事务；可清空（`admin timeline-clear --confirm` 只删除该项目历史行，不动任务/归档/revision）。
- 删除任务不回写日志；时间轴可追溯到已删除任务。整项目备份把 `entry_json` 导出为数组并在导入时恢复。
- 不生成任务 Markdown 快照；`admin export` 按需生成报告，`admin backup-export` 生成项目备份包。

## 15. 技能与提示

- 技能清单为 `SKILLS`：`project-task-board → skill/project-task-board/`、`boss-communication → skill/boss-communication/`（每个条目包含 `name`、仓库相对 `dir` 与绝对 `source`）。`skillTargets(root, home)` 返回“入口名 → 技能名 → 绝对链接路径”的二级映射：每个入口两个链接，例如 `~/.dsh/skills/project-task-board` 与 `~/.dsh/skills/boss-communication`，项目入口为 `<root>/.agents/skills/project-task-board` 与 `<root>/.agents/skills/boss-communication`。入口包括 project、agents、dsh、zcode、workbuddy、claude、codex、trae。
- `ptask skill install`、`ptask skill status`、`ptask skill remove`（可带 `--targets`、`--skills`／`--skill`、`--home`，安装还可带 `--force`）与「插件 → 任务」配置区的技能面板共用 `lib/skills.js` 的逐技能逻辑；CLI 额外支持卸载，面板只负责查看状态、安装／同步及显式强制替换。每个入口的每个技能只创建指向其自身源目录的软链接：Windows 用目录 junction，其他系统用目录符号链接；不提供硬链接、复制副本或 `--copy`。`skillState(target, skill)` 按技能自身源目录与 frontmatter `name` 判断 `linked`／`copy`／`drift`／`foreign`／`missing`；某技能名目录里放着另一技能的旧副本属于 `foreign`，不会串认。
- `installSkill(target, skill)` 只操作一个技能路径；`installSkills`、`skillStatus`、`removeSkills` 的结果按入口 × 技能逐条给出，单个技能冲突或链接失败不阻断其余技能。旧版遗留的该技能 `copy`／`drift` 在同步时自动替换为软链接；`foreign` 需 `--force`。`removeSkills` 仅删除解析到本插件对应技能源目录的 `linked` 链接，不删除 `copy`／`drift`／`foreign`、陌生同名目录、其他技能或任务数据。
- 技能管理只在插件配置区，不在任务只读视图或首次运行弹窗。Host 为配置区提供 `GET /skills?projectId=…` 与 `POST /skills/install`（需插件客户端头）：GET 返回所选项目的目标路径、检测状态、逐技能 `linked/missing/copy/drift/foreign/conflict/failed`；POST 仅接受 `SKILL_TARGETS` 与 `SKILL_NAMES` 白名单、目标数组及 `force` 布尔值，调用与 CLI 相同的 `installSkills`，返回逐条结果及刷新后的状态。普通同步永不覆盖 `foreign`；界面仅在目标存在冲突／旧副本／失败项时显示「强制替换」，点击必须经浏览器确认；安装到文件系统的仅此显式操作，GET 只读。Claude/Codex 等未检测工具仍可显式安装。CLI JSON、doctor、配置区与状态文案使用同一技能清单和逐技能结果。
- `project-task-board` 主稿现为 `0.1.0`，采用 RISEN 单结构：Role → Instructions → Steps → End goal → Narrowing。它是 ptask 使用范式：默认非硬规矩、当前指示与用户习惯优先；按复杂度选不用／轻量先做后补记／标准协作／复杂先确认；只在真实推进时认领、状态真实写回、证据切题；发送任务编号必须附真实任务链接，仅链接失败或无环境时退回纯文本短名且不编造；同时说明版本号规则（默认 `v{x.y.z}`、基线 `v0.1.0`、可配置）、里程碑级版本文档（里程碑编写、任务不再写版本说明、按写作标准与提示词组织、默认同步版本说明）、发版定稿归档（不真实发布）、`done --version` 与版本域的区别，以及 `version note/notes/compile/release`、`migrate version-v0.1.0` 命令。
- `boss-communication` 为 `0.1.0`，同样采用 RISEN 结构且独立于 ptask 可单独加载：汇报先讲结果、差距与下一步；需要老板定取舍时用提问工具给出可行选项、结果代价与推荐理由；真实选择或授权才算决定，跳过、空白、超时、取消、报错都不是同意。
- 参考文档只保留通用 CLI、协议、治理、外部工具与详情说明。项目专属需求或审批规则由私有层维护，不进入通用技能。
- `index.js` 仍只注入一段动态会话摘要（≤160 字，仅根 agent、仅项目有看板时），不是完整用户回复；展示层应按技能规则给出白话结论和任务概要。
- 不做工具调用拦截或审计。提示词与技能不能替代权限、文件写入、证据校验、真实链接或状态持久化；当前没有独立已交付／已验收状态。任务详情链接与只读本机服务由独立详情模块提供（见第 18 节）。

## 16. 兼容与版本

- **旧数据升级路径（org v1 → v2）**：读取时内存升级（`normalizeOrg`/`upgradeV1ToV2`）与显式迁移（`ptask migrate org-v2`）共用同一套升级逻辑，任何路径产出相同形状——阶段实体丢弃、历史里程碑归入 `v0.1.0` 基线、任务改挂 `milestoneCode`；旧历史基线编码读取时归一化为 `v0.1.0`。读时升级只改内存视图；显式迁移才落盘（含全量备份）。旧备份包（schema 1）与裸旧快照仍可导入：阶段字段忽略、组织文档自动升级。
- **版本编码升级（`ptask migrate version-v0.1.0`）**：一次性把旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），自动全量备份、幂等；历史任务 `doneVersion` 证据不改写。详见 §13。
- 数据版本：全局 SQLite `user_version=2`、备份包 `schema=2`；快照沿用任务 v4、归档 v3、组织 v2、标签 v1、JSON 传输 schema 2。未来结构变化升版本并提供迁移。运行要求 Node.js ≥ 24（内置 `node:sqlite`）。
- 命令面：`task/milestone/version/context/res/pre/cause/git` 域、全局 `detail` 管理域 + 兼容别名；`stage` 域与 `tag` 域已退役（明确拒绝）；发布后不复用旧命令名，新能力只加子命令/可选参数。
- 包代码版本以 `package.json` 为准（当前 0.1.0）；通用技能稿版本独立维护（当前 project-task-board 0.1.0、boss-communication 0.1.0），因此会出现代码未变而技能已更新的情况。升级代码或同步复制型技能后应重启目标工具。ptask 版本域基线为 `v0.1.0`，现行版本号/版本说明规则见 `docs/VERSIONING.md`。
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
- **真实链接与原生打开**：`ptask detail link` 校验项目登记与任务存在，确保本机只读服务可用后输出唯一最终 HTTP URL / Markdown。任务页不在前端拼路径：Host `/state.detail` 提供 origin、项目标识、端口与可用性，客户端据此构造普通链接；普通左键由 DSH 原生 `sidebarRight.openTab('browser',…)` 打开在右侧栏。后台服务在 DSH Desktop 内通过 `ELECTRON_RUN_AS_NODE=1` 启动 CLI。自定义协议、系统级注册与处理器入口不提供；旧命令和参数明确报错。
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
14. **版本命名与版本说明规则（2026-12-28 老板确认；版本文档粒度按后续确认改为里程碑级）**：插件代码版本与技能版本统一为 `0.1.0`；ptask 版本域基线改为 `v0.1.0`（旧历史基线并入），存量当前版本（如原 `v4.10`）合并进唯一 `v0.1.0`（active、未发版、不可删除，由 `ptask migrate version-v0.1.0` 一次性完成，先全量备份、幂等，历史 `doneVersion` 不改写）。默认版本格式 `v{x.y.z}`：新项目自动 `v0.1.0`，自动下一个默认次版本递增 `v0.2.0`（patch 归零），修订版显式写 `v0.1.1`；项目 `docs/ptask/config.json` 的 `versioning` 节点可配 `format`/`pattern`/`autoIncrement`/`notesDir`/`archiveDir`（可选 `initial`），项目/用户指定格式以用户格式为准，显式编码优先，只有内置 `v{x.y.z}`/`v{x.y}` 支持自动编号、自定义正则或其他模板须显式编码。**创建时写清预期目标（不新增字段）**：版本创建 `--description` 必填（目标（一句话价值）/ 范围 / 验收口径），缺失报 `INVALID`；里程碑创建 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、`--criteria`（验收标准）建议填写（缺失只软警告）；它们是版本说明 / 里程碑版本文档的预期目标，交付/发版时只对照预期目标写实际结果、不重新定义目标；版本说明未写时进度页版本页头部「预期目标（版本说明对照）」与 `ptask version notes` 先展示预期目标。**版本文档粒度为里程碑级**：里程碑在交付/验收时编写自己的文档 `docs/versions/${version}_M-xxxx.md`（完整里程碑内部编码，如 `docs/versions/v0.1.0_M-0031.md`；按「关键变更 / 验证 / 注意」组织，配套 `docs/templates/version-notes-prompt.md` v1.1 的写作标准 9 条（含对照预期目标写结果）、带预期目标的输入材料与模式 A/B 输出结构：模式 A 约 150–300 字、模式 B 约 300–600 字）；任务不再写版本说明，任务交付由 `done --evidence/--version` 留证。版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿，`version note` 默认同步刷新（人工定稿不覆盖）；发版时定稿版本说明、归档里程碑文档到 `docs/versions/archive/${version}/`（保留可恢复副本与 `manifest.json`，活动目录只留最终 `${version}.md`）、记 `releasedAt`。`done --version` 仍是任务完成证据的交付版本或真实提交哈希，独立于版本域、不互相改写；版本域动作不执行 npm publish、不真实发版。
15. **需求池（`default`）更名与版本迭代选择性认领（2026-12-28 老板澄清）**：无版本归属的 `default` 里程碑保留并统一改名「需求池」——内部编码 `default` 不变、永远不可删除、`versionCode=null` 不归属任何版本，显示名「需求池」，用来收存临时想法、临时需求或创意（进度页未归版本分组显示「需求池（未归版本）」；详情页 `#M-default` 为需求池视图）。流程：临时想法/需求/创意用 `ptask create --title "..."` 放入需求池（不指定里程碑，缺省归 `default`）；版本迭代时从需求池**选择性认领**——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 将其移入当前版本里程碑并推进；需求池条目**不纳入**当前版本进度/版本清空判据；明确属于当前版本的新工作可直接挂当前版本里程碑（`ptask create --title "..." --milestone <M-xxxx>`）。不改变 `default` 编码、不改变新建任务默认归 `default` 的行为。
