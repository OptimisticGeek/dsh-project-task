# 协议：版本-里程碑组织、依赖、就绪、简报与交接

## 1. 版本-里程碑组织（org v2）

```
版本 Version（默认 v0.1.0 / v0.2.0；v0.1.0 为基线）
  └─ 里程碑 Milestone（M-0002 等归属版本；default「需求池」不归属任何版本）
       └─ 任务 Task（T-0001，可嵌套子任务，深度 ≤ 5）
需求池（未归版本）：default 里程碑显示名「需求池」（versionCode=null）；收存临时想法、临时需求或创意，版本迭代时选择性认领进当前版本里程碑
```

- 任务通过 `milestoneCode` 直接归属里程碑；里程碑通过 `versionCode` 归属版本（`versionSeq` 是版本内序号，显示标签 `<版本号>-M<序号>`，如 v0.1.0-M1，派生不落库）。阶段层已弃用（2026-12-28 决策）：`ptask stage` 命令族与 `--stage`/`--stages` 已移除并明确拒绝、指路 `--milestone`/`--version`，历史阶段数据整体丢弃（`ptask migrate org-v2` 一次性迁移）。
- 版本 = 迭代/发布火车：默认编码 `v{x.y.z}`（版本号即发版号），**版本号必须由用户确认，禁止自动编号/自动创建版本**：需要新版本时先 `ptask version suggest` 取带理由的候选，用提问工具让用户选择后再用显式编码 `version create <已确认的版本号>`；省略编码报 `INVALID`。项目可在 `docs/ptask/config.json` 的 `versioning` 节点配置 `format`/`pattern`/`autoIncrement`/`notesDir`/`archiveDir`（可选 `initial`；内置 `v{x.y.z}`/`v{x.y}` 可推导候选，自定义正则或其他模板由用户直接给编码；`autoIncrement` 只决定候选顺序；非法配置 `PARSE_ERROR`）。**创建版本时 `--description` 必填**（目标（一句话价值）/ 范围 / 验收口径），缺失报 `INVALID`（退出码 5，提示“新建版本必须有明确目标”）；它是版本说明的预期目标，版本说明未写时进度页版本页头部「预期目标（版本说明对照）」与 `version notes` 先展示这段预期目标。状态 planning→active→released→archived，**同一时刻仅一个 active**；`v0.1.0` 是保留的基线版本（不可删除）；存量项目由 `ptask migrate version-v0.1.0 [--dry-run]` 把旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除；先全量备份、幂等，历史 `doneVersion` 不改写）。版本创建时不自动创建空里程碑，里程碑按需显式创建。任务以「当前版本清空」为目标。
- **版本文档与版本说明（`docs/versions/`，里程碑级）**：每个里程碑在交付/验收时编写自己的版本文档 `docs/versions/${version}_M-xxxx.md`（完整里程碑内部编码，如 `docs/versions/v0.1.0_M-0031.md`；`version note <code> --milestone <M-xxxx>`，里程碑须归属该版本，`default` 需求池或跨版本里程碑报 `INVALID`、不存在报 `NOT_FOUND`；旧版按任务编写的参数以 `INVALID` 提示改用 `--milestone`）。写前先读创建时的预期目标（版本 `--description`；里程碑 `--description` / `--deliverable` / `--criteria`），**只对照预期目标写实际结果（达成/未达成或偏差），不重新定义目标**；按写作标准与提示词 `docs/templates/version-notes-prompt.md` v1.1 的模式 A 组织（一句话结果 + `关键变更` ≤3 + `验证` ≤2 + `注意` 0–2，约 150–300 字；输入材料必须带预期目标并自检是否兑现）；**任务不再写版本说明**。版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿（模式 B：一句话结论 + `本版重点` ≤3 + `主要变更` 按主题合并 + `使用与验证` + `注意事项`，约 300–600 字），同样只对照版本预期目标写实际结果、不重新定义目标；`version note` 默认同步刷新（`--no-sync` 跳过；`version notes` 查看，先输出“预期目标”并在版本说明缺失时提示交付后对照预期目标写实际结果；`version compile` 自动汇总为 `主要变更`/`使用与验证`/`注意事项` 或按 `--notes-file` 定稿，人工定稿无自动标记时默认保留、`--force` 才覆盖）。`version release` 先对照预期目标定稿版本说明，再把活动里程碑文档复制到 `docs/versions/archive/${version}/` 并写 `manifest.json`，确认副本存在后清理活动里程碑文档（活动目录只留最终 `${version}.md`），最后记 `releasedAt`；归档幂等、副本可恢复；不执行 npm publish、不改 `package.json`、不改任务 `doneVersion`。目录可由 `versioning.notesDir`/`archiveDir` 改路径。
- `default` 里程碑显示名为「需求池」（内部编码 `default` 不变，未归版本），不归属任何版本（`versionCode=null`），**永远不可删除**：文件缺失时读取即合成、`ptask init` 时写入。它用来收存**临时想法、临时需求或创意**，**不是当前版本的范围**：需求池条目**不计入**版本进度/版本清空，也不能写版本文档。
- 新建任务默认 `milestoneCode=default`（进入需求池，不归属任何版本）；`task create --milestone M-0002` 可指定归属当前版本里程碑（编码；list/ready 过滤另接受版本内标签与唯一名称），里程碑不存在 → `NOT_FOUND`。流程：临时想法/需求/创意用 `ptask create --title "..."` 放入需求池（不指定里程碑）；版本迭代时从需求池**选择性认领**——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作直接挂当前版本里程碑（`ptask create --title "..." --milestone <M-xxxx>`）。
- **新建里程碑硬门槛**：`--description`（预期达成什么结果与范围）与 `--deliverable`（可验收的预期交付物）必填，缺失 INVALID 拦截；`--criteria`（验收标准）建议填写、缺失只软警告。三者是里程碑版本文档的预期目标，交付/验收时只对照它们写实际结果、不重新定义目标。里程碑状态：`active|done|archived`；关闭须 `--evidence`，acceptMode 非 self（user/customer）另需 `--sign-off`。
- **组织依赖只影响组织自身**：里程碑依赖未完成时，其 `effectiveStatus=blocked_by_upstream`，但**不会**让任务 `isReady=false`。任务就绪只看任务硬依赖与前置条件。

## 2. 叶子任务状态机

```
create → open
open --ptask start--> doing                  （被他人持有/非 open → NOT_READY；被同一人的另一会话占用 → SESSION_HELD 提醒，takeover 接管；强抢他人用兼容别名 claim --force）
doing | blocked --task release--> open       （写「中断于 …」，可带交接 note）
doing --ptask done--> done                    （非持有者 → CONFLICT；同一人的另一会话持有 → SESSION_HELD，先 takeover；force 才可完成）
open | doing|blocked --ptask takeover--> doing （同一人跨会话接管：先 session 查占用方活动确认已结束；活动新鲜拒绝，--force 兜底；不绕依赖/前置）
open | doing --task block--> blocked         （--reason 追加到 openLoops）
blocked --unblock--> doing | open            （有 holder 回 doing，否则 open）
done | cancelled --reopen--> open
任意非 done --delete/取消--> cancelled       （ptask admin；软删）
```

- 描述字段（title/priority/notes/parentId/milestoneCode）走 `task update`；标签与紧急度字段已退出 CLI/UI，旧数据里的值只作兼容保留；
  状态只能走 `start/release/done/block/unblock/reopen` 等状态动作。
- `doing` 的叶子任务必须有 holder；父任务 holder 恒为 `null`。
- 状态变化才更新 `statusChangedAt`；描述字段变化只更新 `updatedAt`。
- **会话标识与跨会话接管（4.6.0 起，4.7.0 改为引导式）**：每次调用解析会话（`PTASK_SESSION` > DSH 注入的 `DSH_SESSION_ID`），任务记 `createdSession`/`holderSession`。同一项目的多个会话共享台账但各有会话短码。`start/done/release` 遇到**同一人的另一会话**占用 → `SESSION_HELD`(11) **提醒而非死路**：消息给出占用方会话短码、活动证据与下一步。标准流程：`ptask session <短码>`（或 `ptask sessions`）查占用方活动 → 确认对方已结束后 `ptask takeover <id>` 接管（**无需 --force**，历史记 `takeover` 动作与证据快照）。占用方活动新鲜（默认 5 分钟内）时 takeover 拒绝，防两个活会话对抢；`--force` 保留作兜底（会记入历史）。活动信号（ptask 心跳 / DSH 会话日志 / 任务写回）**只作证据不作结论**：长任务静默期所有信号都会变旧，是否接管由你结合项目上下文判断，拿不准就问用户。`list/show/whoami` 显示 `holder@短码`。子代理有自己的会话 ID：进度/决策等**增量写回不受限**且逐条留痕（历史带 `session`），但认领/完成仍按持有会话守卫。旧任务无会话记录时沿用人员级校验。takeover 不跨负责人、不绕过依赖/前置。**4.8.0**：`evaluatePresence` 统一在场策略（takeover 用 5 分钟新鲜窗口、reclaim 用租期窗口；DSH 宿主存活登记权威优先，不可用回退三路证据）；`ptask ping` 只续租心跳；纯读命令不再触发回收清扫（`--no-sweep` 显式跳过），长任务可定期 `ping` 保持在场。

## 3. 依赖与就绪

依赖写在「被依赖方」任务上：`task.dependsOn = [{id, type: hard|soft, note}]`。

| 类型 | 对就绪的影响 |
|---|---|
| `hard` | 未完成即阻塞：任务 `effectiveStatus=blocked`，不可 ready/start |
| `soft` | 只提示，不影响就绪 |

- 依赖目标必须存在（活跃或归档）；不能依赖自己；加边后做全图 DFS，成环 → `DEPENDENCY_CYCLE`（8），**加边回滚、不落盘**。
- 依赖只能加在**叶子任务**上；给父任务 `task dep add` 会报 `INVALID`（父任务由子任务汇总）。
- 归档中的 `done` 任务仍可满足依赖（派生时合并活跃+归档任务表）。
- 「被依赖」= 反向边（`blocking`），只读派生，不落库。

**就绪（isReady）的完整判据**：

1. 是叶子任务（没有子任务）；
2. `status === 'open'`；
3. 所属里程碑未 `archived`；
4. `effectiveStatus === 'open'`，即：所有 `hard` 依赖都 `done`，且所有必填前置条件都满足。

> create 预指派创建者不破坏就绪：指派只是默认负责人，不是执行锁；任何 open 叶子在开工前保持就绪。

> `effectiveStatus` 优先反映硬依赖/前置：`done/cancelled` 原样返回；否则有 blocker 就是 `blocked`，再否则是原状态。

**前置条件（AND 门）**：

| type | 判定 |
|---|---|
| `task_done` | 指定任务 `status=done` |
| `tag_done` | 该标签下所有非 cancelled 任务都 done，且至少一条 |
| `resource_approved` | 本任务指定资料 `status=approved` |
| `commit_exists` | 指定提交在仓库中存在（git 不可用 → 未满足） |
| `manual_confirm` | 人工 `pre confirm` 后满足 |

`required=false` 恒满足（仅提示）。除 `manual_confirm` 外都在读取时实时计算，不会过期。

**派生字段（只读、永不落库）**：

| 字段 | 含义 |
|---|---|
| `effectiveStatus` | 硬依赖/前置后的有效状态 |
| `isReady` | 是否可被 `ptask start` |
| `blocking` | 哪些任务依赖我（反向边） |
| `preconditions[].satisfied` | 前置条件实时判定结果 |
| `staleResources` | 已被替换（`superseded`）的资料 |
| `milestoneCode / milestoneName / milestoneLabel` | 组织归属（标签如 v0.1.0-M1／需求池） |
| `versionCode / versionName` | 经里程碑派生的版本归属 |
| `parentProgress` | 父任务 `done/total` |
| 里程碑 `effectiveStatus/progress/awaitingAcceptance` | `blocked_by_upstream`、完成度与待验收缺口 |
| 版本 `progress/milestoneCount/doneMilestoneCount`、全局 `currentVersion` | 版本完成度与当前发布火车（唯一 active） |
| `counts.ready / counts.blockedEffective` | 就绪数、有效阻塞数 |
| 遗留标签 `usageCount` | 仅兼容旧数据/导出；CLI 不再提供标签命令，界面不展示 |

## 4. 开工简报（ptask start）

```bash
ptask start T-0007
```

`start` 一次完成「检查就绪 → 认领 → 组装简报」，不需要再 `task get`。简报字段：

| 字段 | 内容 |
|---|---|
| `task` | id/title/priority/status/effectiveStatus |
| `milestone` / `version` | 里程碑与版本的编码与名称 |
| `goal` / `progress` | `context.goal` / `context.progress` |
| `decisions` | 最近 3 条决策 |
| `upstreamDone` | 已完成上游：版本、证据、进度（交接） |
| `upstreamPending` | 未完成上游及状态 |
| `changes` | 资料被替换、上游在本任务创建后有更新等提醒 |
| `resources` | 按 draft/approved/superseded 分组 |
| `openLoops` | 未关闭事项 |
| `preconditions` | 全部前置及满足情况 |
| `blocking` | 被依赖任务 |
| `nextStep` | 下一步建议（未满足前置 → 未关闭事项 → 目标 → 已有进度 → 上游证据 → 任务描述/标题；goal 缺失不再死路，提示可用 note goal 补充） |

- 已在本人名下且 `doing` 且**同会话**：**幂等**，只回简报，不重复认领、不报错。被同一人的另一会话占用 → `SESSION_HELD`(11)（不走幂等）：消息含占用方短码 + 活动证据 + `ptask session`/`ptask takeover` 指引；确认对方已结束后用 `takeover` 接管。
- 不就绪：`NOT_READY`（10），消息列出「依赖 X 未完成 / 前置 pc-xxxx 未满足」；若任务被他人持有、非 `open` 或里程碑已归档，也返回 `NOT_READY`（可能没有具体原因，先 `task get` 看 holder）。
- `start` 没有 `--force`：跨会话接管一律走 `takeover`（它同样不绕过就绪——依赖/前置不满足仍 `NOT_READY`，只能先补依赖/前置）。

## 5. 释放与交接（task release）

```bash
ptask release T-0007 --note "等客户确认，下一步跑 probe_citation"
```

- 状态 `doing|blocked → open`，holder/claimedAt 清空，记录 `releasedBy`。
- `context.progress` 改写为 `中断于 <本地时间>：<原进度>`（原进度为空则只写时间）。
- `--note` 追加一条 `context.openLoops`（也会被后续折叠）。
- 返回 `handoff`：`{id, title, progress, openLoops, note, nextStep}`；下一位 `ptask start` 会在简报里看到。
- 非持有者释放 → `CONFLICT`；同一人的另一会话持有 → `SESSION_HELD`(11)：对方已结束就 `takeover` 接管，仅想放回待办池才用 `release --force`。

### 5.1 一站式交接（ptask handoff）

- `handoff <id> --note "已做什么/关键事实" [--next "下一步建议"] [--waiting-on "等待对象"]`：一次完成「释放 + 结构化交接落盘」。交接写入 `context.handoff`（note/next/waitingOn/by/at），进度写「中断于 …：<note>；原进度：…」；未关闭事项仍走 openLoops。
- 下一位 `start` 的简报**逐字包含**交接（已做/下一步/等待/署名时间），且 `nextStep` 优先采用交接的下一步——换手不再依赖 release→start→note 手工串联。
- 守卫与 release 相同：非持有者 `CONFLICT`、另一会话 `SESSION_HELD`（takeover 或 --force）；本就未占用时仅记录交接、不产生占用变化。`reopen` 会清除旧交接（新一轮周期）。

## 6. 完成与解锁（ptask done）

- 仅当前持有者可完成；同一人的另一会话持有 → `SESSION_HELD`(11)：先 `takeover` 接管再完成（`--force` 兜底）；`--evidence` 缺省时用 `git log --grep=<id>` 的前 3 条提交摘要（无 git 则为空）。
- 版本解析顺序：显式 `--version` → `version.gitDir` → 会话 cwd → 项目根；优先直接读 `.git`（不依赖子进程），取不到才尝试 `git`。
- 证据门禁：`--evidence` 与自动证据（git 提交摘要）均为空 → `INVALID` 拒绝完成；确无证据可写时用 `--allow-empty-evidence` 显式放行（done JSON 的 `doneEvidence` 不再静默为 null）。
- 发布/部署门禁：标题含「发布/部署/release/deploy」的任务（标题启发式）必须显式 `--version <release tag>`（如 `v0.1.0`）；git hash 形态的值会被拒绝，拒绝消息附规则说明。
- `done --version` 是任务完成证据的交付版本（发布版本或真实提交哈希），独立于版本域：`done` 不创建/推进版本，版本说明/发版动作也不修改任务 `doneVersion`；历史完成证据不改写。版本号规则见 `docs/VERSIONING.md`。
- `versionSource`（manual/git/none）随 done JSON 输出；版本来自自动 git hash 时附警告，提示发布节点改用显式版本。
- 合并门禁：任务经 `worktree record` 登记了分支/工作树且未合并 → `INVALID` 拒绝完成。两条出路：① 用 git 完成合并后 `worktree mark-merged <id> --into <集成分支> --commit <合并提交>` 登记；② `--awaiting-merge-owner <负责人> --merge-due <YYYY-MM-DD>` 显式登记等待合并后再完成（done 输出带 ⚠ 等待合并提示；后续 mark-merged 会清除等待登记）。ptask 不执行 git、不推断合并状态，只读登记事实。
- `version.require=true`（默认）且两处都取不到版本 → 拒绝完成（`INVALID`，提示显式传版本）。
- 若 `context.progress` 为空，自动写入 `完成于 <ISO>：<证据>`。
- 完成后计算 `unlocked`：所有以本任务为 `hard` 依赖、且自身其余硬依赖都已完成的 `open` 任务；同时追加一条 `dependency_resolved` 历史。

## 7. 阻塞（task block）

- `open|doing → blocked`；`doing` 必须是本人持有。
- `--reason` 必填，写入 `context.openLoops`，并出现在下一次开工简报与 release handoff 里。
- 结构化等待信息（T-0327，全部可选）：`--waiting-on client|boss|tech|other`、`--owner <负责人>`、`--review-on <YYYY-MM-DD>` 写入 `task.blockMeta`；`closeout`/`status` 按等待对象分组 blocked 并对过期复核日标「已逾期」。`unblock` 清除 blockMeta；旧任务无 blockMeta 归「未分类」，不强制回填。reason 仍是自由文本权威，结构只服务分组与复核。
- 解除：`unblock`（顶层，等价 `task unblock`）；有 holder 回 `doing`，无 holder 回 `open`。

## 8. 上下文折叠

- `context.decisions` 上限 `context.maxDecisions`（默认 50）；`openLoops` 上限 `context.maxOpenLoops`（默认 20）。
- 超限时最旧条目被替换为一条 `{by:"system", folded:true, text:"[已折叠 N 条更早决策/未关闭事项，见时间轴]"}`，只保留 1 条摘要 + 最新 `max-1` 条。
- 被折叠的原文仍保留在 SQLite `history` 表对应事件的 `before/after` 快照里（备份包以 JSON 数组导出），可用 `timeline --scope task` 追溯；旧 `history.jsonl` 只在首次导入时读取。
- `goal` 写回：`note goal <id> "目标"`（覆盖）/ `note goal <id> --clear`（清除）；`create --goal` 与 `update --goal`（空字符串清除）写同一字段。goal 是**可选**字段：未设置不阻塞 start/done 任何流程，也不进 doctor 告警（doctor 只在项目已使用 goal 且 open/doing/blocked 任务缺失时提醒）。

## 9. 父子、排序与并发

- 父任务 = 容器：有任意子任务即不可 claim/release/done/block；不能挂到自己的后代下；深度 ≤ 5；禁止环。
- 父任务状态由子任务自底向上派生：全 cancelled → cancelled；非 cancelled 全 done → done（`doneAt` 取最晚）；任一 doing → doing；其余 open。进度按非 cancelled 子任务计算，只在读取时派生。
- Agent 排序：`priority`（P0 最先）→ `createdAt`（最早）→ id。紧急度不再参与 CLI 推荐理由或展示。
- 并发：全局 SQLite 使用 WAL、busy timeout、`BEGIN IMMEDIATE` 事务与进程内写队列；任务按行增量写入，历史同事务。多项目共享同一数据库文件但按项目行隔离，锁忙返回 `CONFLICT`。同一任务只允许一个 holder。

## 10. 需求与验收口径

需求正文、验收口径和修订记录由项目自己的权威需求源或业务确认维护，`ptask` 只保存可执行工作、关键决策、阻塞和交付证据。

- 需求清楚时按已确认的范围推进；口径未定且会影响实现方向时，先用 `block --reason` 写清等什么，不要带着未决问题猜测实现。
- 通用技能不规定任何具体需求目录。项目如需专属登记或三查规则，应在私有环境补充，不写进通用技能稿。
- 复杂需求先给出方案、里程碑和验收供确认，确认后再认领开发；简单明确任务可按轻量流程先做后补记。

## 11. 老板指令通道（ptask inbox）

- 老板直接编辑 `<项目>/docs/ptask/BOSS-INBOX.md` 追加指令：每行一条（支持 `-`/`*`/`1.` 列表前缀，`#` 标题、空行与单行 HTML 注释忽略），ptask 不改写老板的文本。
- agent 的约定检查点：**每轮开始/恢复**与**重要节点**（里程碑验收、收口前）运行 `ptask inbox`；未读指令**最高优先级响应**——能立即执行的执行并建任务跟踪（指令本身不直接改台账），需决策的按「完成后有阻塞必须主动请示」规则处理；处理后 `ptask inbox ack <编号|--all|子串>` / `done` 写回，并尽量 `--task T-xxxx` 记录承接任务（闭合「老板指令→任务」环；进度页把指令链接到该任务）。
- 状态存侧车 `.boss-inbox-state.json`：按指令内容哈希记录已读/完成，重排不丢状态；重复行共享状态（设计如此）。`status`/`closeout` 输出未读数提醒（`bossInboxUnread`），仅提醒不门禁——指令衍生的工作以普通任务身份纳入既有收口判据。
