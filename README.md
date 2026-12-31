# dsh-project-task · ptask

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

> 一个项目一份任务台账：人在 DSH 里通过会话页头部的「项目进度」按钮查看进度，Agent 通过 `ptask` 推进跨会话工作。
>
> 代码版本 **0.5.0**；**旧 skills 已退场，仅保留 1 个跨宿主薄 skill（`skills/ptask-workflow`，用 `ptask skills install` 以指向插件源码的链接安装；优先符号链接，Windows 无权限时回退 NTFS junction，不复制）；MCP 已移除，能力层只有 `ptask` CLI**；公开 CLI 为 10 命令 / 36 动作（含只读文档校验 `ptask version lint`），Git 管理功能已移除（仅保留自动探测）。版本域默认命名 `v{x.y.z}`，基线版本 **v0.1.0**；版本号规则、里程碑级版本文档与版本说明见 [版本规则与版本说明](docs/VERSIONING.md)，写作标准与自检见 [doc-writing.md](skills/ptask-workflow/references/doc-writing.md)：只写最终状态、整篇重写、禁用 `--append`、不逐任务追加。

> **项目进度页**：会话页头部右侧侧边栏按钮左侧的「项目进度」图标按钮（`conversation.session.header.utilities`，`id=project-progress`）是唯一页面入口；点击后在右侧栏页内 Browser 标签打开本机只读 URL 页（`/progress?id=…`），已有同链接的 Browser 标签时聚焦复用、不叠开。页面只读、本机运行、低频轮询（可见 3 秒 / 后台 10 秒，恢复可见或联网即刷），展示总览、版本与里程碑、按「进行中 → 待开始 → 阻塞 → 已完成」排序的任务、项目决策与分支，较早完成的历史任务默认收起；加载失败与空台账都有明确反馈。目标已完成但缺证据/版本、长期无写回的 doing 会如实提示，页面不会自动改状态。**进度自动打开**：客户端观察器按当前会话持有的 `doing` 任务判断（不依赖任何预设），仅在任务真实进入进行中时自动展开并置前进度页；**每个会话 id 至多自动打开一次**（记忆保存在当前浏览器，跨 GUI 刷新生效）：新建、重新加载或进入会话不弹出，普通写回不抢焦点，打开过后只能手动点头部按钮再次打开；用户手动关闭/收起保持到下一条新任务开始。**信息入口**：任务详情页顶部「关键决策」卡展示决策结论/原因（含记录人与时间）与交付物；项目进度页与侧边栏面板聚合「项目决策」并链接来源任务。**普通任务不绑定 git 分支**，可选 `--branch` 仅作参考元数据，`doneBranch` 如实记录完成时实际检出的分支。
>
> **协作规则**：每个项目由一位主代理对用户结果负责；只有边界独立、可单独验收的交付才交给子代理，并写清交付物、输入/文件范围、验收判据与回报格式。影响目标、范围、授权、验收或发布的未决项必须用提问工具给出选项与推荐，并取得用户真实答复；沉默、空白、跳过、超时不是同意。完成 = 实际交付已验证 + `ptask` 状态与最终证据已写回，结束前用 `ptask status --closeout` 核对 open/doing。写任务、里程碑或版本文档前先加载 `ptask-workflow` skill 并读其 `references/doc-writing.md`：只写最终状态、整篇重写、禁用 `--append`、同一事实只写一次，只在验收/发版/最终结果变化时重写、不逐任务追加。任务模式预设、授权档位/负责人策略（policy、limits、权限）与 SuperAgent 多主会话派工已随 0.5.0 移除；设置页只保留「技能」「内容与索引」「显示与数据」三个分组。历史配置取舍见 [配置冲突审计（历史）](docs/CONFIG-AUDIT.md)；完整协作规则见 [项目进度页与协作规则](docs/PROJECT-LEADER.md)。

> **4.1.0 · 详情导航与全链路体验（M-0018，历史）**：只读详情从单任务简报扩展为**项目总览、里程碑、阶段、任务**四类视图，支持面包屑/图谱归属节点/阶段胶囊/任务列表下钻、浏览器前进后退与页面内返回/前进，并按视图恢复滚动位置。任务页聚焦看板新增项目总览与当前归属直达，全景的总览/里程碑/阶段标题可点；实时进度页的里程碑卡、任务标题与项目总览也可打开对应详情。归档完成项现在稳定计入派生阶段/里程碑进度，不再因归档回落。缺陷与优化台账、真实浏览器验收证据见 [迭代说明](docs/ITERATIONS.md)，页面与接口约定见 [只读详情](docs/DETAIL.md)。

> **4.2.0 · 根据反馈修正自动进度、全景层级与任务结论（M-0019，历史）**：当时任务模式会话在右侧栏自动打开「项目进度」，由低频轮询发现任务写回并刷新自己打开的进度标签；进度页改为可见每 5 秒、后台每 30 秒同步，也可用 `ptask progress link` 的普通网址在浏览器查看。任务全景把**阶段**提升为里程碑内的独立蓝色分组卡，任务明确缩进在「阶段内任务」之下。任务详情结论改为按状态回答对应问题：进行中先说实际进展或诚实说明尚未写回、已完成优先最终交付结果与验收证据、阻塞说明卡点、未开始说明计划、取消说明原因或缺失。详见 [4.2.0 反馈迭代说明](docs/ITERATIONS-4.2.md)。

> **4.3.0 · 自动回收、独立身份、解耦与交付可读性（M-0020，历史）**：长期无写回的 `doing` 占用现由**租约式惰性回收**自动释放回 `open`：默认 6 小时、可配置/关闭，保留真实进展并追加 `[自动回收]` 交接记录与历史，绝不自动完成/归档/阻塞；任何普通 ptask 命令、进度轮询与 Host 观察都会触发，另可用 `ptask admin reclaim-stale [--dry-run]` 查看。进度页固定**可见 3000ms / 后台 10000ms**周期且**不显示任何同步状态文案或状态指示**。已完成任务的交付内容改为**短答 + 分点结果/验证要点**，不再是一整段粗体技术墙；证据断句不拆坏括号/引号且独立提交哈希不作为结果要点。**ptask 独立于 DSH 上层（当时含任务模式）**：身份固定在目标项目而非调用目录，全局 git 身份与作者仅大小写差异按同一人，新贡献者未出现在历史作者中也可建单/开工；核心 CLI 不加载 DSH 适配模块，已在无 `DSH_*` 环境完成全流程实测，详见 [ptask 独立使用](docs/STANDALONE.md) 与 [4.3.0 迭代说明](docs/ITERATIONS-4.3.md)。

> **4.4.0 · 无强制分支、任务开始时自动展示右侧看板与进度减负（M-0022，历史）**：普通任务**默认不继承、不绑定 git 分支**，错分支拒绝写入和进度页红警示全部移除；可选 `--branch` 只是参考元数据，可 `update --branch ""` 清除。旧自动继承/预绑定在读取时归一化为未绑定，真实登记的工作树保留分支簿记，`doneBranch` 仍如实记录完成时实际检出的分支。DSH 当时的右侧观察器（任务模式已移除，现行按会话 doing 自动打开）改为**只有任务进入进行中才自动展开并置前实时看板**（挂载时已有进行中任务也会显示）；普通进展、决策、完成写回不再关闭重开或抢占其他标签，用户手动收起/关闭会保持到下一次新任务开始。实时进度固定按**进行中 → 待开始 → 阻塞 → 已完成**排序（已取消置后，依赖阻塞归阻塞），并以最近一次任务开始时间为基线，把**严格早于该基线已完成**的历史任务默认折叠为“展开历史已完成 N 项”，可按需展开/收起，静默刷新保留展开与手动详情状态。详见 [4.4.0 迭代说明](docs/ITERATIONS-4.4.md)。

> **4.5.0 · ptask 常驻守护进程与批量调用复用（M-0023，历史）**：首次普通 `ptask` 调用自动启动本机常驻 worker，后续命令由轻量 launcher 转交**同一个 PID** 执行，不再每次重新加载整套 CLI 模块；`ptask daemon status|start|restart|stop` 可查看/管理，`PTASK_DAEMON=0` 可直跑回退，版本/协议不匹配自动替换旧进程。透明单次调用仍有很小的 launcher 启动成本；对循环/批量，`ptask daemon run` 用**一个 client 进程、一条常驻连接**经由 stdin JSONL 连续执行 N 条命令并逐条输出 NDJSON 结果，真正消除每条命令的 N+1 进程启动。真实项目基准：单次 `whoami` 直跑平均366.3ms→薄 CLI复用258.3ms（约1.42倍）；120条批量命令共用同一PID、总墙钟21.35秒、平均177.9ms/条，较逐次直跑约2倍。详见 [常驻守护进程架构与使用](docs/DAEMON.md)。

> **4.6.0 · 会话标识与跨会话认领防护（历史）**：同一项目的多个 DSH 会话共享台账，但此前所有写回都记为同一个 git 身份，会话之间互相看不见对方持有/创建了什么，出现误认领、误完成与错误归因。现在每次调用解析会话标识（`PTASK_SESSION` > DSH 注入的 `DSH_SESSION_ID`），任务记录 `createdSession`/`holderSession`：`start`/`done`/`release` 遇到**同一人的另一会话**持有会拒绝（CONFLICT，指明持有会话短码），`--force` 才显式接管；`list`/`show`/`whoami`/开工简报显示 `持有者@会话短码`；历史记录逐条带 `session`，事后可审计每个写回出自哪个会话。子代理有自己的会话 ID，进度/决策等增量写回不受限；旧任务（无会话记录）沿用人员级校验，首次真实认领后开始跟踪。Web UI/宿主进程的写回不带会话，视为人工操作。

> **4.7.0 · 跨会话接管改为引导式提醒 + takeover（历史）**：4.6.0 的硬 CONFLICT+`--force` 对「会话已结束」的场景摩擦太大（占用方死了，接手方还得记得用 --force）。现在 `start`/`done`/`release` 遇同一人另一会话占用 → `SESSION_HELD`（退出码 11）**提醒而非死路**：消息给出占用方会话短码、三路活动证据（ptask 心跳 / DSH 会话日志最新写入 / 任务写回时间）与下一步指引，绝不静默抢占。`ptask session <短码>` / `ptask sessions` 查询占用方活动；确认对方已结束后 `ptask takeover <id>` **无需 --force** 直接接管（历史记 `takeover` 动作与证据快照，进度追加 `[接管]` 说明）。占用方活动新鲜（默认 5 分钟内，`PTASK_TAKEOVER_FRESH_MS` 可调）时 takeover 拒绝，防两个活会话对抢；`--force` 保留作兜底并记入历史。心跳由每条解析出会话的命令 best-effort 写入（`~/.config/ptask/sessions/`，30 天修剪）。**活动信号只作证据不作结论**：长任务静默期所有信号都会变旧，接管与否由 Agent 结合项目上下文判断。takeover 不跨负责人、不绕过依赖/前置；`start --force` 移除（由 takeover 取代）。

> **4.8.0 · 稳定性、进度可见性与体验优化（历史）**：修复 Node 22 下 `node:sqlite` 实验警告污染 `--json` stderr 错误契约的问题；自动回收改为**在场感知**（持有会话心跳/DSH 日志仍活跃则保留），纯读命令默认不再触发清扫并新增 `--no-sweep`；常驻 daemon 通过 `lib/` 代码指纹自检并在代码已更新时提示 restart（`daemon status`/`doctor` 可见）；进度页新增「**正在做**」与「**接下来**」两段，需求池任务与折叠里程碑下的进行中/待开始任务直接可见，显示 `负责人@会话短码` 与最新进展，结论卡给出真实下一步；详情页/任务页同步显示 `holder@短码`；新增 `ptask ping` 轻量心跳续租；新增 `ptask session` 在场查询的宿主权威存活端点增强、`admin history-prune`、`doctor` 历史体积与 daemon 新鲜度检查、`--older-than-days` 等；文档与技能版本同步。

> **4.9.0 · 老板指令通道、交付封装与分支治理（历史）**：新增 `BOSS-INBOX.md` 老板指令通道与 `ptask inbox`（检查点最高优先级响应、指令→任务关联闭环、next/continue/suggest 与进度页未读提醒）；进度页新增 ⚡ 快捷下发 composer（类型筛选、分类型预设、可编辑填充）与阻塞项一键「授权解除」，配套本地服务受限写接口（老板批准）；新增 `ptask handoff` 一站式交接、`create-batch` 批量规划建单、`done --evidence-file` 标准证据模板与发布 tag 交付门禁；`block` 支持结构化等待对象/负责人/复核日，`closeout`/`status` 按等待对象分组；只读分支逾期审计与进度页分支合并状态着色/时间轴；导出/导入测试覆盖对称闭合、负载敏感 flaky 测试清理（老板批准）。本轮全量测试 294 项全部通过；详见 [4.9.0 迭代说明](docs/ITERATIONS-4.9.md)。

> **说明：** 以上 `4.1.0`–`4.9.0` 段落保留为历史功能迭代表述（版本号与测试数字是当时事实，不回写）；其中任务模式预设、任务页、授权档位与负责人策略已随 0.5.0 移除。当前发布版本为 **0.5.0**，ptask 版本域基线为 **v0.1.0**；版本规则、里程碑级版本文档与版本说明流程见 [版本规则与版本说明](docs/VERSIONING.md)，现行协作与进度页规则见 [项目进度页与协作规则](docs/PROJECT-LEADER.md)。

ptask 是项目级协调工具，不是每个动作的入场券。它保存跨会话的目标、任务、依赖、决策、阻塞、交接和完成证据；是否登记、走多重的流程，由任务复杂度和风险决定。

## 先掌握什么

日常只需要六个动作，其他能力按需再查：

| 目的 | 命令 |
|---|---|
| 看摘要与下一步 | `ptask status` |
| 看可开工队列 | `ptask task list --ready --limit 3` |
| 看某条任务 | `ptask task show <id>`（`--context` 看关系，`--full` 看全貌） |
| 开工并拿简报 | `ptask task start <id>` |
| 完成并留证据 | `ptask task complete <id> --evidence "验证结果" --version <版本>` |
| 写回决策、进度、未解决事项 | `ptask task note <id> --kind decision|progress|loop "内容"` |

新建用 `ptask task create --title "..."`；阻塞、释放分别用 `ptask task block <id> --reason "..."`、`ptask task release <id> --note "..."`。只读查看不会认领任务。工作方式按复杂度分档：纯查询直接做，小改可先做后补记，跨会话工作标准协作，影响重大或方向未定的需求先确认方案。

**默认不要求掌握的能力：** 里程碑依赖、归属调整、备份导出/导入、版本说明校验属于按需能力。不建这些关系也能正常使用任务台账。`ptask --help` 只列命令与入口；`ptask --help --all` 看全部 10 命令 / 36 动作。

## 快速开始

要求 Node.js ≥ 24（使用内置 `node:sqlite`，无需安装原生数据库依赖）。

```bash
ptask init
ptask version create v0.1.0 --name "当前迭代" --description "目标/范围/验收口径" --activate   # --description 必填：写清目标（一句话价值）/ 范围 / 验收口径，作为版本说明的预期目标
ptask milestone create --name "导出接口" --description "预期结果与范围" --deliverable "可验收的预期交付物" --criteria "分页与越界用例通过"
ptask task create --title "导出接口支持分页" --priority P1 --milestone M-0002   # 明确属于当前版本的新工作直接挂当前版本里程碑
ptask task list --ready --limit 3
ptask task start T-0001
ptask task note T-0001 --kind decision "选择分页导出，避免一次性占用过多内存"
ptask task complete T-0001 --evidence "接口测试通过，覆盖分页越界用例" --version v0.1.0
# 需求池（default，不归属任何版本）：临时想法/需求/创意不指定里程碑即进需求池，不计入版本进度/版本清空
ptask task create --title "导出结果支持压缩" --priority P2
# 版本迭代时从需求池选择性认领：移入当前版本里程碑并推进
ptask task update T-0002 --milestone M-0002
# 里程碑交付/验收时写里程碑版本文档：只在验收/最终结果变化时整篇重写（用草稿文件配合 --file <路径>；禁用 --append、不逐任务追加）
ptask version note v0.1.0 --milestone M-0002 --title "导出接口" --file docs/versions/draft-v0.1.0_M-0002.md
ptask version lint v0.1.0                       # 发版前只读校验版本文档（篇幅/固定标题/过程词）
ptask version compile v0.1.0 --notes-file docs/versions/v0.1.0.md
ptask version release v0.1.0
# 每次 git push 代码按当前 active 版本打 annotated tag 并随分支推送（不为里程碑打 git tag）
git tag -a v0.1.0 -m "v0.1.0 版本快照"
git push origin <分支> refs/tags/v0.1.0
ptask status
```

层级模型（org v2）：**版本(version) → 里程碑(milestone) → 任务(task) → 子任务(可选)**。版本 = 迭代/发布火车，默认编码 `v{x.y.z}`（**版本号必须由用户确认，禁止自动编号或自动创建版本**：先运行 `ptask version suggest` 获取带理由的候选版本号，用提问工具让用户选择后再以显式编码执行 `ptask version create <已确认的版本号> ...`；项目可在 `docs/ptask/config.json` 的 `versioning` 节点自定义格式），版本号即发版号，同一时刻仅一个 active；基线版本 `v0.1.0` 不可删除。任务直接挂里程碑，以「当前版本清空」为目标；阶段层已弃用（2026-12-28 决策），旧库/旧版本编码迁移运行 `ptask migrate [--dry-run]` 自动识别（先全量备份、幂等）。无版本归属的 `default` 里程碑显示名为「需求池」（内部编码 `default` 不变、`versionCode=null`、永远不可删除），用来收存临时想法、临时需求或创意：`ptask task create --title "..."` 不指定里程碑即进入需求池，条目不计入版本进度/版本清空；版本迭代时从需求池**选择性认领**——`ptask task update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作可直接 `ptask task create --title "..." --milestone <M-xxxx>` 挂当前版本里程碑。**创建即写清预期目标**：版本创建 `--description` 必填（按“目标（一句话价值）/ 范围 / 验收口径”写），里程碑创建 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填、`--criteria`（验收标准）建议填写（缺失只软警告）；不新增字段，它们是版本说明 / 里程碑版本文档的预期目标，交付/发版时只对照预期目标写实际结果、不重新定义目标。版本说明未写时，进度页版本页头部「预期目标（版本说明对照）」与 `ptask version notes <版本>` 先展示版本预期目标。**版本文档按里程碑编写**：每个里程碑在验收/最终结果变化时用 `ptask version note <版本> --milestone M-xxxx --file <重写后的整篇草稿>` 整篇重写自己的版本文档 `docs/versions/${version}_M-xxxx.md`（如 `docs/versions/v0.1.0_M-0031.md`），任务不再写版本说明；版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿，发版时定稿并把里程碑文档归档到 `docs/versions/archive/${version}/`（保留可恢复副本与 `manifest.json`，活动目录只留最终版本说明）。**Git 推送标签**：每次 `git push` 代码都按当前 active 版本编码打 annotated tag（如 `v0.1.0`）并与分支一起推送；**不为里程碑打 git tag**（里程碑用台账内 `M-xxxx` / `<版本号>-M<序号>` 标签，git tag 只标记版本快照；标签冲突与已发版不可移动规则见 [版本规则与版本说明](docs/VERSIONING.md) §5.1）。写作标准、模式 A/B 模板示例见 [doc-writing.md](skills/ptask-workflow/references/doc-writing.md)；`ptask version note/notes/compile/release` 与 `ptask migrate version-v0.1.0 [--dry-run]` 见 [版本规则与版本说明](docs/VERSIONING.md)。编号规则、敏捷机制与生命周期详见[项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md)。

- 会话页不再提供「任务」只读标签页（`conversation.view` / `id=task` 及其组件、筛选与视图偏好、任务链接与导出逻辑均已删除）；任务事实与详情通过会话页头部「项目进度」按钮打开的进度页、任务/里程碑详情页与 `ptask` CLI 查看。所有任务操作由 Agent 通过 `ptask` CLI 完成。负责人识别、持有校验、展示与统计全部忽略大小写；可在「插件 → 任务」配置区配置全局用户名和项目用户名，项目用户名优先，未配置时回落到 git 身份。改完插件代码后按 DSH 的插件机制重载；若页面仍在运行旧版，请完全退出并重启 DSH。
- 任务编号 `T-0001` 起单调分配，不复用；新建默认不指派负责人。
- 完成必须带可复核证据；非 git 项目需显式传 `--version`。简单任务可直接补记：`ptask task complete <id> --backfill --version <版本> --evidence "..."`（跳过 doing 校验，不伪造认领过程）。
- 轻量流程、阻塞、交接、验收证据和归档口径见 [使用帮助](docs/HELP.md)；参数细节用 `ptask <命令> --help`，完整行为以 [设计规格](SPEC.md) 为准。
- **设置页分组**：「插件 → 任务」的插件配置页按「技能」「内容与索引」「显示与数据」三个分组页签展示，默认打开技能组，只显示当前分组；技能安装、活跃索引、身份/备份分别归入对应分组；任务模式/权限设置已随 0.5.0 移除，任务视图偏好已随任务标签页一起移除。
- **跨宿主 skill**：唯一 skill 为 `skills/ptask-workflow/SKILL.md`（CLI-only，正文 1,199 字；frontmatter 声明 `version: 0.5.1`；写文档前读 `references/doc-writing.md`，只写最终状态、整篇重写、禁用 `--append`、不逐任务追加）；`ptask skills install` 把它以指向插件源码的链接安装到当前项目 `.agents/skills/ptask-workflow`。插件设置页「技能」标签页提供「技能一键安装 / 更新」：只按固定常用 agent 目录清单（Claude Code、Codex、Cursor、Windsurf、Kiro、Junie、Qoder、Qoder CN、CodeBuddy、Kilo Code、OpenClaw、Pi、Factory、WorkBuddy、ZCode、Kimi Code、Trae、DSH、通用 agents 目录）逐个检测，不遍历用户目录；未安装的 agent 不显示。当前项目目标只在所选项目属于已初始化任务项目且 `.agents/skills` 存在时显示，设置页默认优先选择已初始化项目并隐藏未初始化的自动登记与缺失目录。结果按「未安装」「已安装」两个折叠分组展示：只有链接指向插件源码且已安装 `SKILL.md` 版本与当前 skill 版本一致的项归入「已安装」；未安装、版本不一致、副本（非链接）、链接指向别处与同名文件冲突归入「未安装」。卡片提供「一键安装 / 更新」与「复制 Skill 命令」：后者复制一句话提示词，让当前 agent 把插件 `skills/` 下每个 skill 子目录以目录软链接安装到其用户级 skills 目录，替换同名旧链接、跳过同名非目录文件，不改源目录、不删其他 skill，完成后确认各 `SKILL.md` 可读并告知安装路径。目标始终是指向插件源码的链接（优先目录符号链接；Windows 无管理员/开发者模式时无法创建符号链接，会回退为 NTFS 目录联接 junction，并在结果中说明；不复制、不硬链接），改源码立即生效；已有同名副本、旧版本或指向别处的链接会显示为「版本不一致（需更新/覆盖）」「副本（非链接，需转换）」「链接指向别处（需重链）」，一键安装/更新时覆盖为链接。旧 `ptask skill` 入口保持移除，MCP 服务与配置同步已移除。

## 安装与更新

```bash
# DSH 页面与 CLI；安装后完全退出并重启 DSH
dsh plugin --profile desktop add github:OptimisticGeek/dsh-project-task

# 本地源码开发安装
npm link
ptask doctor
```

**skills：** 0.5.0 的旧 skills（`project-task-board` / `boss-communication`）保持退场，不沿用旧内容；新方案只提供 `ptask-workflow` 一个薄 skill，用 `ptask skills install` 或插件设置页「技能」标签页的「技能一键安装 / 更新」安装。旧 `ptask skill` 与旧 `/skills` 接口保持移除；新设置页「技能」标签页使用 `/settings/skills`，按固定常用 agent 目录清单检测（不遍历用户目录）、只显示已安装的 agent 目标；项目目标仅在所选项目已初始化且 `.agents/skills` 存在时显示；按「未安装 / 已安装」折叠分组（默认有待处理项时展开「未安装」并折叠「已安装」；全部已链接且版本一致时反之），版本一致性按已安装 `SKILL.md` 的 `version` 与当前 skill 版本比对；卡片还提供「复制 Skill 命令」，复制可直接发给当前 agent 的提示词，由该 agent 把插件 `skills/` 下的每个 skill 子目录软链接到自己的用户级 skills 目录并回报安装结果。`ptask doctor --repair` 仍只清理指向旧技能目录的链接（不删除用户副本、其他技能或任务数据）。MCP 服务/配置同步/相关设置页也已移除，外部 agent 通过 `ptask` CLI + skill 接入。

## 数据与边界

**项目资料（版本、里程碑、任务、归档）以项目内 `docs/ptask/` 下的 Markdown 文件为唯一事实源**：版本 `docs/ptask/<版本>/info.md`、里程碑 `docs/ptask/<版本>/M-xxxx/info.md`、任务 `docs/ptask/<版本>/M-xxxx/T-xxxx.md`（需求池在 `_pool/default/`）。`ptask` 的写入先更新这些实体文档，再把变更应用到索引；这些文件可直接查看、diff 与提交到 Git。

**SQLite 只做索引与缓存**：项目级热索引在 `docs/ptask/_index/hot.sqlite`（可重建，供列表与进度页快速读取并做增量同步）；全局 `~/.config/ptask/ptask.sqlite`（可用 `PTASK_DB_PATH` 覆盖用于隔离／测试）保存项目登记、用户名、设置以及仍处于旧 SQLite 模式项目的数据。两者都不是需要手工编辑或作为交接资料保存的“主库”；旧 SQLite 模式项目可用 `ptask migrate files` 迁移为 `docs/ptask` 实体文档。

- **备份只在显式操作时产生。**`ptask backup export` 会导出一个 `ptask.snapshot` JSON 备份包到 stdout（`--out <file>` 可写入文件），设置页也可导出下载；它包含旧文件形状的 `tasks.json`、`archive.json`、`milestones.json`、`tags.json` 和时间线 `history`，但不会写回项目。恢复使用设置页「导入备份」或 `ptask backup import <file>`；也可导入裸 `tasks.json`（旧版本自动归一）。完整备份导入是事务性的整项目替换，会覆盖当前任务、归档、组织、标签与历史，请先导出备份；输入备份文件保持原样。
- **兼容性升级只发生一次。** 旧 `docs/ptask/{tasks,archive,milestones,tags}.json`、旧 `history.jsonl` 或旧 SQLite 行会在首次读取／显式迁移时校验并转换；失败会保留原文件并报告错误。旧数据库/旧版本编码迁移统一用 `ptask migrate [--dry-run]` 自动识别（先全量备份、幂等；阶段层弃用后旧历史里程碑归入基线版本 `v0.1.0`，旧两段式版本合并进唯一 `v0.1.0`，历史任务 `doneVersion` 不改写）；详见[项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md)与[版本规则与版本说明](docs/VERSIONING.md)。
- **项目发现**：项目根由全局登记的规范根路径解析（从 cwd 向上匹配）；未登记时回退到包含 `docs/ptask` 实体文档或 `.git` 的目录。详情登记只校验根目录可访问并读取项目本地标识（Git 目录 `.git/ptask-detail.json` 或非 Git 的 `docs/ptask/.local-project.json`）。
- **用户名**：同页可设全局用户名（所有项目默认）和项目用户名（覆盖全局）。**数据库首次初始化（或旧库升级后首次打开）时，若全局用户名键不存在，默认读取用户全局 git 配置的 `user.name`**（`~/.gitconfig`，其次 `~/.config/git/config`；不读取某个仓库的本地 `user.name`）；用户全局未配置则保持空。此后清空全局用户名会显式保存为空，重新打开不会再次按默认值覆盖。清空项目用户名即继承全局；两者都为空时才使用原有 git／环境回退。配置用户名即使不是 git 提交作者也可作为当前操作人、负责人和创建人。
- CLI 是唯一任务写入入口；DSH 页面只读同一份项目资料（进度页经本机只读服务读取，头部入口／设置页经 Host 接口读取）。**不要把 `docs/ptask/_index` 或 SQLite 缓存当在线数据手改，也不要另建第二份任务台账。**
- 归档由用户确认后显式执行，不会按天数自动发生。项目配置只保留实际生效的项：`store/milestones/tags/archive.path`、`batch.claimLimit`、`history.*`、`version.auto|require|gitDir`、`versioning.*`、`ui.enabled`、`tag.strict`、`context.maxDecisions|maxOpenLoops`、`reclaim.*`。已停用或未知的键会被忽略，`ptask doctor` 会列出（非法的 `versioning` 配置会直接报错，不静默回退）；`ui.defaultTab` 已停用。任务标签和紧急度已从界面与 CLI 命令中移除；旧任务行里的兼容字段只作历史数据保留。
- 当前存储状态只有 `open / doing / blocked / done / cancelled`。开发完成、已交付、已验收、可发布仍须在汇报中区分；没有独立验收状态、多执行者资源锁或里程碑租约。
- 这是本地优先、项目级的协调工具，不替代需求管理、测试用例系统、业务验收或发布审批；跨机器团队协作不是当前目标。

## 文档地图

| 文档 | 用途 |
|---|---|
| [使用帮助](docs/HELP.md) | 面向人和代理的日常用法、证据与排障 |
| [测试与验证策略](docs/TESTING.md) | 按改动范围分级（T0 文档 / T1 单点 / T2 跨模块 / T3 大改）、子代理测试证据复用规则、`npm run test:scope` 工具；只跑与改动关联的非浏览器测试，真实浏览器独立分层、默认不跑，全量只在发版/里程碑验收/用户要求时 |
| [真实浏览器测试清单与取舍](docs/BROWSER-TESTS.md) | 浏览器层 30 个旧文件合并为 6 个组（53 个用例）、哪些必须真实浏览器、哪些已改轻量或删除、浏览器不计入全量的执行边界 |
| [跨项目测试分级细则](skills/ptask-workflow/references/testing.md) | 随 `ptask-workflow` skill 分发给其他项目/外部 agent：T0–T3 分级、子代理证据复用、真实浏览器触发条件/反例/编写与执行规则、**发版前必须全量测试通过**的硬门槛与证据格式 |
| [版本规则与版本说明](docs/VERSIONING.md) | 版本号规则（`v{x.y.z}`、`v0.1.0` 基线、项目 `versioning` 配置）、里程碑级版本文档与版本说明写法、发版汇总与归档恢复、与 `done --version` 的区别 |
| [文档写作细则](skills/ptask-workflow/references/doc-writing.md) | 五类文档职责/篇幅、硬规则、模板、错误→正确示例与输出前自检（写文档前先读） |
| [项目进度页与协作规则](docs/PROJECT-LEADER.md) | 进度页与自动打开、协作/请示/收口规则、子代理分工、文档节奏与 git 分支关系 |
| [安装指南](docs/INSTALL.md) | 安装、skill 一键安装、兼容性与升级 |
| [只读详情](docs/DETAIL.md) | 本机只读服务、项目总览/里程碑/任务视图、跳转/回调、链接与隐私边界 |
| [Git 交付去向后台监测（历史设计）](docs/GIT-DELIVERY-MONITOR.md) | 完成快照、SQLite 五态判定、活跃分支/遗漏补查、24h 提醒与详情展示；进度页“分支”以分支为主体，每个仓库面板内用**一条扁平分支列表**把默认分支（main）与全部独立分支（未进入主分支且无任何下游接续合并的终点分支，含其已并入的旧分支）合并、按最新提交时间倒序（最新在前），默认最多 5 条、支持展开/收起——无分组展示与时间轴；独立分支只是尚未合并、并非错误，故用紫罗兰色而非表示异常的红色标识；已合并进主分支的分支不再显示（读者无需对其采取行动，API 仍保留 `normal` 字段）；每张卡片不重复状态徽标或通用合并去向，只保留最新提交与分支特有事实；有远端时在分支卡片上标注本地与远端的同步状态（领先/落后/仅本地未推送，与远端同步则不显示），领先分支（含默认分支）还会以独立分支归属块同样的样式列出未推送的任务与提交记录；独立卡片标注分支内已确认任务、归属待核对项与未关联任务的提交记录，支持非 Git 根目录下的嵌套 Git 仓库按仓库分块展示 |
| [项目进度页信息架构](docs/PROGRESS-INFO-ARCHITECTURE.md) | 收敛为「总览 / 协作」两个视角：总览负责现状与交付（里程碑仅摘要、分支仅在近期完成后），协作负责人员、接手与核验 |
| [迭代说明（4.1.0，历史记录）](docs/ITERATIONS.md) | 历史迭代档案：4.1.0 当时的任务模式 UI/详情导航迭代的缺陷与优化台账、验证矩阵、剩余边界；其中的任务模式、阶段等描述是当时事实，现行规则以本 README、SPEC 与手册为准 |
| [4.2.0 反馈迭代说明（历史记录）](docs/ITERATIONS-4.2.md) | 历史迭代档案：自动打开进度、低频刷新、全景层级重构、状态化结论的根因、方案、证据与边界 |
| [4.3.0 迭代说明（历史记录）](docs/ITERATIONS-4.3.md) | 历史迭代档案：自动回收机制与配置、3000/10000无状态刷新、结构化交付、git身份修复、ptask独立与解耦验证 |
| [4.4.0 迭代说明（历史记录）](docs/ITERATIONS-4.4.md) | 历史迭代档案：移除强制分支绑定、任务开始时右侧看板自动呈现与收起/关闭规则、状态分组排序、历史已完成折叠基线与真实浏览器证据 |
| [4.5.0 迭代说明（历史记录）](docs/ITERATIONS-4.5.md) | 历史迭代档案：守护进程可行性、协议/安全/回退、批量会话、可靠性测试与真实性能对比 |
| [4.9.0 迭代说明（历史记录）](docs/ITERATIONS-4.9.md) | 历史迭代档案：backlog 清零（14 项 CLI/skill 任务+3 项测试加固）、实测优化对比（批量 9.6×/交接 4.2×/审计缓存 10.5×/输出 -88%）、老板指令通道与进度页结构化投影的落地与取舍 |
| [4.10 迭代记录（历史记录）](docs/ITERATIONS-4.10.md) | 历史迭代档案：org v2 层级重构（版本→里程碑→任务、阶段层弃用）全轮次与验证；其后版本规则改为默认 `v{x.y.z}`、基线 `v0.1.0`（旧历史基线与旧两段式版本合并入 `v0.1.0`），现行规则见 VERSIONING.md |
| [常驻守护进程](docs/DAEMON.md) | 常驻 worker 架构与内部协议、历史 `daemon` 命令说明、禁用/隔离、性能与限制（0.5.0 公开 `daemon` 子命令已移除） |
| [启动成本评估（历史）](docs/EVALUATION-AGENT-OVERHEAD.md) | 历史评估：2026-12-30 当时任务模式会话的工具 schema 占比与启动优化结论；任务模式/档位已移除 |
| [ptask 独立使用](docs/STANDALONE.md) | 其他 AI 工具接入、核心层/DSH可选适配边界、身份规则与独立环境实测 |
| [插件简介（中文）](docs/INTRO.zh.md) · [English](docs/INTRO.en.md) | DSH 插件页展示的极简说明；完整使用方式仍看本 README |
| [设计规格](SPEC.md) | 数据、状态机、命令与接口契约 |
| [项目周期约束 skill](skills/ptask-workflow/SKILL.md) | 唯一跨宿主薄 skill 的规则正文（CLI-only；用 `ptask skills install` 安装） |
| [项目管理运行手册](docs/PM-OPERATIONS-HANDBOOK.md) | 单人异步项目的立项、计划、执行、监控、发版与编号规则/模板 |

## 开发与许可

```bash
npm test
```

`npm test` 只运行 CLI/skill 契约、启动预算与 skill 安装的快速核心回归；日常开发按改动选测：`npm run test:scope` 查看映射（非浏览器测试 + 关联浏览器组，后者默认不跑）、`npm run test:scope -- --run` 只跑映射的非浏览器测试、`npm run test:scope -- --browser` 仅在真实渲染/交互必要时显式跑关联浏览器组。`npm run test:full` 是全量测试 = 108 个非浏览器文件（并行，约 2–3 分钟，**不含真实浏览器**），只在发版前、里程碑验收、用户明确要求时执行；浏览器层单独用 `npm run test:browser`（6 个组，串行，按需，不计入全量）；`npm run test:all` 显式两者都跑。源码可用，许可证为 **MIT + NO CLAUDE License 1.0（MITNC-1.0）**，并非 OSI 开源许可；权利范围、排除方与历史版本见 [LICENSE](LICENSE)。
