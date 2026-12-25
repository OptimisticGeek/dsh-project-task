# 4.3.0 反馈迭代：自动回收、独立身份、解耦与交付可读性

> 对应里程碑 `M-0020`（4.3.0：自动回收、独立身份、解耦与交付可读性）· 包版本 **4.3.0** · 2026-12-23
>
> 起点：4.2.0 / M-0019 已完成，当时全量自动化 120/120。本轮处理用户六条反馈：长期无写回为何不自动回收及方案；进度页固定 3000/10000ms 且不显示状态文案；已完成任务交付内容观感差；自设明确优化目标持续迭代；ptask 建单身份与调用目录/gitconfig 大小写历史反馈；ptask 与 DSH 任务模式解耦。

## 1. 交付结论

| 反馈 | 处理结果 | 主要证据 |
|---|---|---|
| 1. 长期无写回为何未自动回收，判断并补方案 | 查明此前只有只读告警和人工归档，没有回收器；4.3.0 实现可配置租约式惰性回收：只把长期静默的 `doing` 占用释放回 `open`，保留进展、追加交接、不自动完成/归档/阻塞。默认启用、默认 6 小时 | `test/reclaim-stale.test.mjs` 4 项；真实 T-0224 被普通 `ptask show` 自动回收；本文件第 2 节 |
| 2. 3000ms/后台 10000ms，不显示状态文案 | `POLL_VISIBLE=3000`、`POLL_HIDDEN=10000`；删除整个同步状态 eyebrow、状态点、上次同步 chip 及 JS 写入；成功刷新静默更新，仅真实错误保留错误卡片。CLI refresh 元数据同步 | `test/progress-view.test.mjs`；真实 Edge `browser-detail.test.mjs` 断言无状态节点/文案；提交 `0795696` |
| 3. 已完成交付内容观感差 | 结论卡从“大段粗体原始证据墙”改为**短答 + 分点交付/验证要点**；独立提交哈希不作为结果要点；证据断句尊重括号/引号/花括号；卡片只展示前 4 条，其余到“更多验收记录”，同一证据不再上下重复 | 真实 T-0256 652px 截图 [real-delivery-T-0256.png](assets/iteration-4.3/real-delivery-T-0256.png)；`test/detail-conclusion.test.mjs`、`test/delivery-format.test.mjs`、真实浏览器断言；提交 `82433cf` |
| 4. 自设优化目标持续迭代 | 设立 4.3.0 明确目标并建立 M-0020 四阶段；实际交付回收、身份、解耦、进度、交付可读性、浏览器/独立环境验证与文档 | `ptask milestone get M-0020`；本文件与代码提交 |
| 5. ptask 建单身份依赖调用目录、全局 gitconfig 大小写被拒 | 核实当前大小写不敏感比较已存在且标准路径通过；但继续挖出两个残留根因：非 git 项目在无可配置用户名时 actor 取自 `process.cwd()` 的其他仓库 local user；未出现在历史提交作者中的当前 git 身份不能开工。已修复为身份固定目标 root，并把当前目标 git/全局 git 用户纳入合法执行者，仍拒绝陌生指派；建单只校验显式 holder | `test/identity-independence.test.mjs` 真实临时 git 仓矩阵；提交 `e6fb59b`；第 3 节 |
| 6. ptask 与 DSH 任务模式解耦，其他 AI 工具可用 | 核心 CLI 不再静态加载 DSH 专属适配模块，默认帮助只展示通用核心；新增独立使用文档；在显式移除全部 DSH 环境、模拟 CODEX/Claude 环境变量的最小环境中真实子进程完成全生命周期与普通浏览器进度访问 | `test/standalone-cli.test.mjs`；[STANDALONE.md](STANDALONE.md)；提交 `ec20c58` |

最终全量 `node --test`：**134 tests / 134 pass / 0 fail**。其中本轮自身新增/扩充净增 9 项（4.2 的 120 → 本轮代码 129）；同时集成的并行任务 T-0268「精简任务全景与聚焦看板」新增 5 项 calm-list 测试，合并后全量 134 全部通过。本轮运行中的独立只读服务最终重启为 **4.3.0**，真实项目输出、真实 T-0256 页面和自动回收历史均已核对。

## 2. 长期无写回任务：当前机制、原因、判断与实现

### 2.1 调整前的真实机制

1. `lib/progress-data.js` 对 `doing` 任务，从历史里取 start/claim/context_progress/context_decision/context_loop/context_loop_close/block/unblock/release/reopen 等有意活动；超过 `PTASK_DOING_STALE_MS`（默认 30 分钟）没有活动就设置 `stale=true`。这是**读时只读标记**。
2. 进度页把 stale 任务折叠并显示“长期无写回 · 待核对收口”，明确“可能已完成却忘记 done，页面不会自动改状态”。它没有写回、释放或归档。
3. 唯一归档入口是 `ptask admin archive` / `archive-batch`，事务只允许 `status=done` 且无子任务的叶子；`archive.afterDays` 已停用并提示“自动归档从未实现”。
4. 没有任何定时器、租约到期动作或命令在读/写时自动回收，因此长期 doing 即使远超 30 分钟也一直保留 holder 和 doing；这就是用户观察到的“没有自动回收”。

### 2.2 为什么此前没有自动做，以及为何现在要补

- 此前设计只把 stale 当“可疑信号”而非事实：超过 30 分钟没写回不等于任务完成，更不能自动伪造 `doneEvidence` 送入归档；自动阻塞也可能误伤仍在思考的长任务。所以只提示人工核对。
- 但长期占用不释放会让 ready 池看不到可接手工作，责任人字段持续失真，进度页长期出现“待核对收口”噪音。**应补的是过期占用回收，而不是自动验收/归档。** 默认启用且租期显著长于告警阈值（告警默认30分钟，回收默认6小时），让人工有充分时间写回；可配置/关闭，并保留可审计交接，兼顾自动与安全。

### 2.3 已实现的规则

| 项目 | 行为 |
|---|---|
| 配置 | `docs/ptask/config.json`：`reclaim.enabled` 默认 `true`；`reclaim.afterMinutes` 默认 `360`（6 小时，1–525600）。环境 `PTASK_RECLAIM=0/false/off/no` 临时关闭；`PTASK_RECLAIM_AFTER_MS` 仅供测试/高级调参覆盖毫秒阈值；显式 options 优先 |
| 判定对象 | 仅活动看板 `status === 'doing'` 的叶子任务。`open/done/cancelled/blocked` 永不被此动作改动；不归档/不完成/不阻塞 |
| 最后活动时间 | `lib/deliberate-activity.js` 与进度页 stale 判定共用同一套有意活动解释，取最新有意活动时间；无历史时用 `statusChangedAt`，并保守参考 `updatedAt` 作为任何写回心跳。`now - lastActivity >= afterMs` 才候选 |
| 回收动作 | `model.releaseTask(...,'auto',force)` → `status=open`、`holder=null`、`claimedAt=null`、`releasedBy='auto'`；原 `context.progress` **原样保留**；追加 openLoop：`[自动回收] 原负责人 X 已超过 N 分钟没有写回实际进展，任务自动释放回待办；已有进展已保留，请核实后重新认领。`；写 `reclaim_stale` 历史、`by=auto`。不设置 doneAt/doneVersion/doneEvidence |
| 并发/幂等 | 读候选时保存 holder/updatedAt/statusChangedAt 快照；事务内重新读板并核对，期间有任何新写回就跳过该任务，不回收刚被触碰的任务；已是 open 后再次 sweep 无候选、不增历史 |
| 自动触发 | **懒式**，不新增常驻守护进程：① 任何普通 ptask 项目命令在真正执行前 `runProject` 先 sweep（`show` 等只读命令也触发，`init/migrate/doctor` 与显式 `admin reclaim-stale` 除外）；② `/api/progress` 只读投影 `buildProgressView` 每次轮询在建视图前 sweep；③ DSH Host `/state` 与 `/progress-watch` 读取前也 sweep。因此无论用 CLI、普通浏览器进度页或 DSH，都会机会自动回收 |
| 显式检查 | `ptask admin reclaim-stale --dry-run [--json]` 只预览候选/静默时长；`ptask admin reclaim-stale` 立即执行。普通命令回收成功时 stdout 保持原命令输出，stderr 给一行 `↻ 自动回收 ...` 通知 |
| 失败隔离 | 回收检查失败静默不影响主命令；畸形旧快照的 JSON 错误输出保持纯净（全量测试真实抓到并修复） |

### 2.4 真实生效记录

真实项目唯一长期 doing 的 T-0224（上次活动 14:01，本机约 21:00 已静默约 421 分钟）在下一次普通 `ptask show T-0224 --json` 时被自动回收。复核：`status=open`、`holder=null`、`releasedBy=auto`、`context.progress` 保持原值（原本为空，未伪造进展）、`openLoops` 新增一条 `[自动回收] 原负责人 optimisticGeek 已超过 421 分钟没有写回实际进展，任务自动释放回待办；已有进展已保留…`、历史 action=`reclaim_stale`；没有 done/archive 记录。它现在回到未开始池，需要重新认领，而不是被当作交付完成。

## 3. ptask 身份问题核实与修复

### 3.1 对旧反馈的核实

- “全局 gitconfig `OptimisticGeek` 与提交作者 `optimisticGeek` 仅大小写不同会被拒”：当前代码 `samePerson/personKey` 已做大小写无关比较并在读写时规范显示，本轮真实临时仓库验证全局 camel、作者 lower 的建单、start 均成功。若老版本报错，是早期身份校验未统一的遗留；4.3.0 回归锁定不再复发。
- “建单认调用目录的 git 身份”：标准 `--root` 指向 git 项目路径已有保护，但**仍未完全解耦**。实测/源码发现：当目标项目不是 git 仓且没有配置用户名时，`lib/cli/context.mjs` 回退 `process.cwd()` 读取调用者仓库的 local `user.name`；在 `caller-repo` 仓 local user=`callerLocalUser` 中操作一个普通目录项目，旧逻辑会把这个名字作为 actor/createdBy。调用目录换了，记录的人就变了。
- “必须出现在历史 git 作者列表”：`assertPersonAllowed` 原只允许历史作者 + 配置用户名。新贡献者/全局身份尚未作为作者提交过代码时，可以建单（创建者本就不校验），但 `start/claim` 会因“负责人必须是 git 记录中的人员”被拒；这同样是不合理的身份耦合。

### 3.2 修复

1. `lib/cli/context.mjs` 的 actor 解析始终以目标 `root` 作为身份目录；Host `actorFor` 同样以 root，不再传会话调用目录。任意其他仓库的 local user 不会污染目标项目。
2. `assertPersonAllowed` 的合法人员 = 目标仓库历史作者 ∪ 显式配置用户名 ∪ 目标 git `user.name` ∪ 全局 git `user.name`；大小写不敏感、去重。完全陌生 `GhostPerson` 仍拒绝，防止随意指派。
3. `create` 不要求创建者是历史作者，只在显式 `--holder` 时校验被指派人；`start/claim/done` 等按当前目标/全局身份判定，允许尚未提交过代码的新贡献者认领自己的工作。
4. `test/identity-independence.test.mjs`：最小隔离 HOME 写全局 `OptimisticGeek`；真实 git init/commit 作者 lower；另造 local user=`callerLocalUser`、作者 `somebody-else` 的调用仓；分别验证纯非 git 项目从自身/其他仓库/无关目录 `whoami/create` 的 actor 与 createdBy 相同且不是 callerLocalUser；大小写不同可建单/start；历史作者只有 SomebodyElse 时新贡献者仍可建单/start；乱指派 GhostPerson 失败。

## 4. ptask 与 DSH 任务模式解耦

检查结论：ptask 核心实现本来就基于 Node/SQLite/标准 HTTP，不调用 DSH API；但 `lib/cli/main.mjs` 静态导入了只服务 DSH 任务模式的 policy/worktree/superagent，帮助也把进度页描述成只在 DSH 右侧打开，使“工具能力边界”和文档显得强绑定。

调整：

- 核心入口不再静态加载 DSH 适配模块；仅当显式执行 `ptask policy|worktree|superagent` 时才动态 `import()`。核心 `status/create/start/note/done/archive/export/detail/progress/...` 的调用链不依赖这些模块。
- 默认 `ptask --help` 只呈现通用台账动作；`help --all` 才列可选 DSH 能力并标注 `[可选 DSH 任务模式]`。`progress --help` 说明普通浏览器、可见3s/后台10s。
- 新增 [ptask 独立使用](STANDALONE.md)：核心层/只读网页/DSH呈现/任务模式四层边界、其他 AI 工具接入示例、目标项目身份规则、`PTASK_ACTOR=<tool>:<name>` 建议和实测。
- `test/standalone-cli.test.mjs` 启动真实 CLI，子进程环境仅操作系统必要变量 + HOME/USERPROFILE + `CODEX_HOME`/`CLAUDE_CODE_ENTRYPOINT`，断言无 `DSH_*`/`ELECTRON_RUN_AS_NODE`。完成 `init→whoami(tool=codex)→create→start→note progress→note decision→done→ready→show full→archive→再建→policy show（显式可选）→progress link→/api/health、/api/progress、/progress HTML` 全通过。输出 URL 为普通 loopback HTTP，与 DSH 右侧栏无关。

边界：任务模式的提示词、档位、SuperAgent/worktree 登记和自动右侧打开仍只由 DSH 提供，这是有意的可选上层，不再进入 ptask 核心运行前提。

## 5. 进度页节奏与状态文案

- `templates/progress.js`：`POLL_VISIBLE=3000`、`POLL_HIDDEN=10000`；`visibilitychange` 恢复可见与 `online` 立刻补一次；失败仍显示错误卡片，不清空成最新数据。成功刷新静默更新，无状态文案或状态点变化。
- `templates/progress.html`：删除整个 `.eyebrow`（`syncDot`/`syncText`）及 `updatedText` 上次同步 chip；头部只保留项目名、分支 chip、可选项目总览入口。
- `lib/cli/progress.mjs` refresh 返回 `{visibleMs:3000,hiddenMs:10000,mode:'poll'}`；Markdown 标签“项目进度”。
- 测试：`progress-view.test.mjs` 静态参数/无状态字段/无状态文案；真实浏览器断言头部无 syncText/syncDot/updatedText 且可见文字不含“已同步/定时刷新/正在连接/上次同步/连接中断”，主流程仍通过。

## 6. 已完成任务交付内容的可读性重构

用户截图中的问题：`.conclusion` 用 23px/630 粗体把整段原始证据（配置参数、英文 JSON、测试命令）堆成一块；事实真实但难扫读；旧断句还会把括号里的分号拆成碎片。

调整：

1. **结论与证据分层**：`buildConclusion` 对 done 返回 `brief.lead`（短句“已完成/已完成并归档「任务名」。”）、`brief.points`（实际交付/验证事实数组）、`brief.basis`；字符串 `task.conclusion` 仍保留完整真实答复供 API 消费者。缺失证据时仍走诚实缺失提示。
2. **证据到要点的格式化**：新 `lib/delivery-format.js` 的 `splitEvidencePoints` 做标点感知扫描，括号（中英文）、方括号、花括号、中英文引号内的分隔符不拆；句号/分号/换行才断点。`deliveryPointsOf` 过滤独立提交元数据（如“提交1781eda”）但保留含真实验证信息且提及提交的句子。终态证据优先，早期 progress 只在无可用最终要点时回退。
3. **页面排版**：交付卡首行短答正常字重与舒适行高；要点用 14.5px/1.68 正常字重、中文友好行距、强调色小圆点，每条一条事实；最多在卡片展示 4 条，其余显示“另有 N 项……详见下方验收记录”。下方验收区只列尚未在卡片显示的剩余记录（含提交元数据等），全部已在卡片时隐藏该区，避免同一事实上下重复。版本/完成时间仍在卡片内紧凑展示。进行中等其他状态保留紧凑答案，不再用超大粗体。
4. **效果**：真实 T-0256 在新版页面显示问题“这项任务交付了什么？”，短答“已完成「进度页降低刷新频率并明确多端查看与同步状态」。”，下面 3 条真实要点（轮询参数调整、状态与CLI元数据/标记调整、24/24 测试通过），不再是一段粗体技术墙；提交哈希只在“更多验收记录”一条元数据，版本条显示 1781eda。652px 视口无横向溢出。证据见 [真实截图](assets/iteration-4.3/real-delivery-T-0256.png) 与隔离夹具刷新后的 [detail-task.png](assets/iteration/detail-task.png)。

## 7. 本轮缺陷/优化台账

| 编号 | 类型/严重度 | 状态 | 根因与修复 | 验证 |
|---|---|---|---|---|
| P-01 | 缺陷/体验，P0 | 已修复 | 长期 doing 无写回只有 stale 告警、无回收；新增租约式惰性回收、交接、配置、dry-run、页面/CLI/Host触发 | reclaim tests 4/4；真实 T-0224 |
| P-02 | 缺陷，P1 | 已修复 | 自动回收错误/通知处理最初在诊断失败时向 stderr 打 ⚠，破坏畸形旧快照的纯 JSON 错误输出；改为检查失败静默，主命令错误原样返回 | project-discovery 4/4；全量回归发现的真实集成缺陷 |
| P-03 | 缺陷，P0 | 已修复 | actor 对非 git 目标在清空配置用户名时仍取调用目录仓库 local user；固定目标 root | identity 测试 callerLocalUser 不泄漏 |
| P-04 | 缺陷，P0 | 已修复 | 合法人员仅历史作者+配置，未提交过的新贡献者不能 start；加入目标/全局 git 身份仍拒绝陌生人 | identity 测试真实 git 仓库 |
| P-05 | 优化，P0 | 已修复 | 进度页状态文案/状态点/上次同步过多且间隔偏频；固定3000/10000并全部移除状态显示 | progress-view、真实浏览器 |
| P-06 | 缺陷/观感，P0 | 已修复 | done 大段粗体证据墙、旧断句拆坏括号、证据与结论重复；结构化短答+要点+去重+元数据分离 | delivery-format 2、detail-conclusion 6、真实浏览器及真实截图 |
| P-07 | 回归缺陷，P2 | 已修复 | 4.3 回归发现截图模式下历史滚动恢复偶发回到顶部：浏览器测试程序化滚动后立即返回，scroll 事件尚未送达或后台计时延后；改为渲染完成后同步恢复并在 popstate 最后捕获滚动，测试等待事件送达 | 截图模式连续4次通过；真实浏览器全流程保持 |
| P-08 | 架构耦合，P1 | 已修复 | 核心入口静态导入 DSH适配、帮助措辞 DSH 中心；动态按需加载、默认帮助只通用核心、独立文档与无DSH实测 | standalone-cli、policy/superagent/worktree 既有测试全量通过 |

## 8. 验证与剩余边界

- 全量 `node --test`：**134/134 通过**。本轮自身新增/扩充 9 项：reclaim 4、身份 1、delivery-format 2、standalone 1、detail-conclusion 扩充1（120→129）；并行集成的 T-0268 calm-list 任务页另加 5 项（→134）。两批变更均由同一全量套件验证。
- 真实浏览器：`test/browser-detail.test.mjs` 覆盖新交付卡（doing 短答、归档完成短答+1条要点、验收区去重、版本条）、进度页无状态文案、原导航/历史/滚动/窄屏/错误；截图模式连续多次稳定，产物更新到 `docs/assets/iteration`，真实项目 T-0256 截图在 `docs/assets/iteration-4.3`。
- 真实项目：只读服务重启为4.3.0；T-0256/T-0253/T-0254/T-0248 的 brief 分层输出人工核对；T-0224 被真实自动回收并带交接，未改 done/archive；登记健康 total=1 invalid=0。
- 边界：自动回收是**惰性**的，需要至少一次 CLI 命令或进度/宿主轮询触发；没有常驻调度器故完全无访问时不会在后台准点执行。默认 6 小时是保守选择，可按团队节奏配置；回收不是绩效或质量判断。被回收的任务保留进展/交接但不再属于原负责人，需要重新认领。
- DSH 运行中的 Host 代码仍需重启加载新增/改动路由与行为；独立只读服务已重启为4.3.0，普通浏览器/独立 ptask 不受 DSH 重启影响。
