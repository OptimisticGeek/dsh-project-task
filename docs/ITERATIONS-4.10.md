# 迭代记录 4.10

> v4.10 迭代记录（接续 v4.9.0 发布）。按轮记录改进与验证；版本号在发布时统一 bump。
>
> **历史档案说明**：本文件保留旧迭代编号（4.x/4.10）下的实现与验证事实，不回写历史。现行版本号已统一为 **v0.1.0**（插件 `0.1.0`，ptask 基线版本 `v0.1.0`），版本规则见 [VERSIONING.md](VERSIONING.md)。

### R18 · 快捷回复发散设计 + 第一期任务级回复选项（T-0378 / T-0379） · 2026-12-26

- **本轮要改进的问题**：老板反馈现版 ⚡ composer 预设太死板——预设是类型级硬编码（`templates/progress.js` `BOSS_WRITE_PRESETS`），唯一的「专属」只是编号前缀，与选中哪个任务无关。核心诉求：每个阻塞任务有自己专属的回复项，被阻塞需要决策时老板用快捷指令一键作答。
- **老板拍板**（2026-12-26，提问工具答复）：先发散设计，再「**按推荐路径推进**」——第一期快速赢（D+E+H1+H3，S 级）；约束：不动 task.context schema、不新增写端点、浏览器 storage 仍禁、点选项只填入可编辑 textarea 不直发（R17 原则）。
- **改动内容**：
  - **方案文档**（T-0378 · 3d5549e）：`docs/QUICK-REPLY-DIRECTIONS.md`——死板三根因诊断、核心思路共同骨架（decisionRequest）、七组方向（A 阻塞时决策卡 / B 查看时现生成 / C 历史语料匹配 / D 结构化原因+参数化模板 / E 对话侧闭环 / F 反向解析 / G 待拍板聚合）、非阻塞扩展 H1–H6、对比矩阵、三期推荐路径、六条红线约束。历史语料规模经全局 sqlite 实测（191 任务中 49 个带决策记录、共 67 条），未夸大。
  - **D · 决策标记渲染**（T-0379）：block reason 支持末尾决策标记【决策点：…】【候选：甲｜乙】【推荐：甲】（候选用「｜」或「;」分隔——避开路径斜杠；推荐支持字母/原文/「方案|选项」前缀剥离，空值不误配）；composer 阻塞类型据标记渲染任务专属回复项（决策点行 + 候选 chips + 推荐高亮 + 「先看更多信息」兜底），无标记回退 R17 静态预设；`lib/progress-data.js` reason 截断 200→400 字，保证末尾标记不被截掉。
  - **H1/H3 · 任务状态 chips**：composer 任务类型按 doing 任务状态渲染——静默（stale）任务出「催办写回进度」（H3，高亮），有 progress 写回的出「确认进度并汇报」（H1，tooltip 引用进度摘录），另有「继续推进」；open 任务保持静态预设。
  - **交互修正**：对象切换时重渲染 chips（原 objectSelect change 监听只同步授权按钮——任务级选项依赖选中对象，必须重渲染）；保留 R17 原则：点选项只填入可编辑 textarea、不自动提交。
  - **E · 对话侧纪律**：task-mode persona（`cordis.patch.yml`）增【阻塞任务须带任务专属回复选项】——等拍板的阻塞必须带标记、ask_user_question 选项须任务专属、提问后 note loop 写「待老板拍板：…」让进度页可见、答复后先 note decision 再执行；同步 skill project-task-board §3 与 boss-communication §2（skill 源为 junction 各目标链接，改源即生效）。persona 变更对新会话生效。
- **改动前后对比**：
  - composer 选项：类型级静态 → 任务级专属（带标记阻塞渲染决策 chips；doing 出状态 chips；其余回退静态）。
  - agent 侧：block reason 自由文本 → 决策标记约定 + ask 纪律 + openLoop 桥接（对话决策回流进度页）。
  - 测试：294 → **294**（扩展现有用例，未新增 test 块）。
- **是否新建分支**：**是** —— `ptask/T-0379-quick-reply-p1`（专用任务分支；完成后合入 main）。
- **验证**：`node --test` **294/294** exit 0；浏览器端到端全过：标记 → 决策点行 + 推荐 chip → 填入「阻塞项 T-xxxx：同意按推荐方案 A（加字段）推进」→ 发送落 BOSS-INBOX；doing → 状态 chips + 进度摘录 tooltip；stale → 催办 chip（--warn 样式）；无标记 → 静态预设回退；授权解除不变。
- **下一步**：第二期（方向 A decisionRequest schema + 决策卡、G 待拍板聚合）待老板确认第一期效果后启动；B agent 现生成档暂缓；H2 页面验收需新写端点（route A 模式 + 老板单独批准）；第三期 C/F/H4–H6 按需排期。

### R19 · 第二期：结构化决策卡 decisionRequest + 待你拍板聚合（A+G，T-0380） · 2026-12-26

- **本轮要改进的问题**：老板拍板「立即启动第二期」。第一期（R18）的专属回复选项靠 block reason 里的文本标记（【决策点】【候选】【推荐】）——软约定，依赖 agent 书写纪律，解析失败即回退通用预设。本轮升级为结构化决策卡（A）+ 把「等老板拍板」的事项聚合出来主动呈现（G）。
- **老板拍板**（2026-12-26，提问工具答复）：立即启动第二期；约束不变——不新增写端点（回复走现有 BOSS-INBOX 通道）、点选只填入不直发（R17 原则）、浏览器 storage 仍禁、验收权在老板。
- **改动内容**：
  - **A · 决策卡 schema**：`task.context.decisionRequest`（question + options[label?, sendText, recommended?, why?]）。`lib/model.js` 增 `validateDecisionRequest`（严格：2–4 项、sendText 必填≤500 字、question≤300 字、至多一个推荐；非法整单拒绝——同事务语义，半张卡不落库）与 `normalizeDecisionRequest`（宽松读侧归一，畸形降级 null）。`ptask block --decision '<JSON>'`（cli/task.mjs + schema.mjs）；`unblock`/`release` 清除（阻塞态属性）；`resultPayload` 白名单增 `decisionRequest`（修复输出投影丢字段）。
  - **A · 页面渲染**：composer 阻塞类型优先渲染决策卡 chips（选项名 label + 推荐高亮 + why tooltip + 问题行），回退 R18 标记 → 静态预设；sendText 只存指令正文、页面自动拼接编号（沿用 R16/R17 变量约定，渲染时防御性剥离 agent 误带的编号前缀）；阻塞行增「待拍板」chip。progress-data 暴露 `decisionRequest` + `awaitingDecision` 聚合（决策卡 / waiting-on=boss / 「待老板拍板」loop 三种来源，最久等待在前，上限 10）。
  - **G · 待你拍板聚合**：总览视图卡点区上方新增「待你拍板 (N)」分区——编号/标题链接 + 等待时长 + 问题 + 选项 chips；点分区 chip 打开 composer（type=blocked + 选中对象 + 预填，可编辑不直发）；⚡ FAB 计数角标。
  - **写后即时反映**：`/api/boss-instruction` 与 `/api/task-action` 成功后使进度投影缓存失效——写后页面下一次轮询（≤3s）即反映，读侧仍受 4s TTL 节流（原写后最坏 ~7s 才更新，老板授权后页面像没反应）。
  - **约定同步**：persona【阻塞任务须带任务专属回复选项】升级为 --decision 首选 + reason 标记兜底 + --waiting-on boss；skill project-task-board §3 同步（junction 改源即生效；persona 对新会话生效）。
  - **测试**：新增 `test/block-decision-request.test.mjs`（校验矩阵 6 例非法整单拒绝 + 存储归一 + unblock/release 清除生命周期）与 `test/browser-progress-decision-card.test.mjs`（决策卡 chips 优先于标记 / 推荐填入发送落 BOSS-INBOX / 聚合分区 + 角标 / 分区 chip 联动 composer / 授权后角标回落）。
- **改动前后对比**：
  - 决策载体：reason 文本标记（软约定）→ 结构化 decisionRequest（硬校验、同事务），标记保留为兜底。
  - 可发现性：阻塞项散在卡点区 → 「待你拍板」聚合 + FAB 角标，决策请求主动找老板。
  - 写后反映：授权/下发后页面最坏 ~7s 才更新 → 写失效缓存，≤3s（下一次轮询）反映。
  - 测试：294 → **296**（+2）。
- **是否新建分支**：**是** —— `ptask/t-0380-quick-reply-p2`（专用任务分支；完成后合入 main）。
- **验证**：`node --test` **296/296** exit 0（零回归）；浏览器端到端全过（卡 chips 优先 / 推荐填入 / 发送 / 聚合 / 角标 / 分区 chip 联动 / 授权回落）；retired-cli 的「标签」退役词子串冲突已修（schema 描述改用「选项名」）。
- **下一步**：第三期按需排期——C 历史语料「常用回复/类似案例」、F 规则档解析预览、H2 页面验收卡（需新写端点 + 老板批准）、H4 里程碑级 / H5 编号补全 / H6 个人 pin（文件档）；B agent 现生成档维持暂缓。

### R20 · 第三期：历史语料 + 解析预览 + 里程碑回复 + 编号补全 + 个人 pin（C+F+H4+H5+H6，T-0381） · 2026-12-26

- **本轮要改进的问题**：老板指示「继续开发」——推进第三期（不需要新写端点的范围）。目标：回复更贴合任务、进一步减少老板手动输入。
- **改动内容**：
  - **C · 历史语料**：新增 `lib/reply-history.js`——从存量决策记录 + BOSS-INBOX 历史行（「任务 T-xxxx：<回复正文>」引用行）建本地语料；CJK 双字 + ASCII 词分词；`similarCases`（共享 ≥3 词元才推荐，带可溯源引用 taskId/source/score）+ `commonReplies`（高频 ≥2 次）。progress-data 每阻塞任务暴露 `historySuggestions` + 顶层 `replyCommon`；composer 阻塞类型在选项下方渲染「历史参考」组（案例 chip 引用任务编号、常用 chip tooltip 显示次数），点选填入可编辑框（与其他选项同一机制，不直发）。
  - **F · 规则档解析预览**：composer 输入含完整 T-xxxx 时实时只读预览——同意/挂起/验收结论/通用指令四类识别说明；**仅预览不自动执行**，发送仍原文进 BOSS-INBOX（遵守「不自动建单」拍板，预览措辞不暗示建单）。
  - **H4 · 里程碑级回复**：composer 选里程碑 → 按完成度生成「验收里程碑（完成时高亮）/汇报剩余与风险/暂缓」chips。
  - **H5 · 编号补全**：输入尾部词元为 T-/M- 前缀（≥2 字符）或 ≥2 汉字时联想任务/里程碑编号（上限 5 个），点选把词元补全为完整编号。
  - **H6 · 个人 pin（文件档）**：只读 `docs/ptask/BOSS-TEMPLATES.md`（每行一条；# 标题/注释/空行忽略；列表标记剥离；上限 10 条）→「我的常用」组，点选**原文照填**（老板自己的完整措辞，不加类型/编号前缀）。浏览器 storage 仍禁、无新写端点。
  - **测试**：新增 `test/reply-history.test.mjs`（7 例：分词/共享词元阈值/语料构建/频率聚类/上限/文件解析）与 `test/browser-progress-quick-reply-p3.test.mjs`（历史参考组 + 常用填入 / pin 原文照填 / 预览四态 / 编号补全 / 里程碑 chips / 历史组 blocked-only）。
- **改动前后对比**：
  - 回复参考：只有当前任务状态 → 增加「你过去对类似任务怎么回的」（可溯源引用）+「你的常用回复」（本地语料，存量 67 条决策 + inbox 历史即可冷启动，越用越准）。
  - 手动输入：手打编号/完整指令 → 编号联想补全 + pin 原文照填 + 指令意图四态预览。
  - 里程碑：静态 4 条 → 状态级 chips（完成度感知）。
  - 测试：296 → **304**（+8）。
- **途中修复**：bossTemplates payload 只暴露 exists+lines——文件绝对路径曾进 API payload，触发两个「工作区路径泄漏」守卫测试（browser-progress-workspace-branches / git-workspace-branch-graph），已修。
- **是否新建分支**：**是** —— `ptask/t-0381-quick-reply-p3`（专用任务分支；完成后合入 main）。
- **验证**：`node --test` **304/304** exit 0（零回归）；浏览器端到端全过；合并后 main 树与已验证分支一致；daemon 与 detail 服务以新代码重启。
- **下一步**：第三期（非端点范围）完成。H2 页面验收卡（需新写端点 + 老板批准）与 B agent 现生成档维持暂缓；C 语料随真实使用更准（试用反馈驱动调优）。

### R21 · 里程碑机制调整：从「工作批次容器」回到「对外可验收的交付检查点」（T-0383~T-0389） · 2026-12-26

- **本轮要改进的问题**：老板反馈「里程碑创建逻辑完全成了『为了创建里程碑而创建』，不符合正常项目开发中里程碑的实际应用方式」。基于本仓库真实台账与机制代码分析：12-25 一天创建 19 个里程碑（M-0014~0017 三秒连建 4 个）、5 个单任务里程碑、17 个在 18 秒内被批量标 done、65% 任务仍在 default 收件箱、ITERATIONS 与版本 1:1 且事后补建——里程碑退化为按反馈轮建、用完即弃的工作批次容器。根因是四层激励叠加：提示词强制「先有里程碑再开工」且无「何时不建」；档位允许自由创建（milestones.structure=self）；数据模型零门槛（只要求名字、无验收标准字段、依赖不约束任务、自动造「未分类」阶段）；验收被计数偷换（complete=done===total、closeout 不查里程碑）；进度页给多建里程碑正反馈。
- **老板拍板**（2026-12-26 18:23，提问工具答复）：「按方案启动」——P0 指令层→对账层→数据模型→生命周期→UI→收尾；档位权限调整（milestones.structure 降档）与存量数据治理保留给老板单独拍板，负责人不自行处理；不推送远端、不部署。
- **改动内容**：
  - **指令层（T-0383/T-0384）**：persona 提示词里程碑段重写——里程碑是对外可验收的交付检查点，来自项目计划/合同阶段/发布节点，少而稳定、跨任务长期存在；新工作默认映射既有里程碑（或建阶段/任务），不强制建组织（新任务直接进 default 收件箱完全可以）；新建前必须回答三问（对外可验收的交付物是什么/为何既有里程碑与阶段覆盖不了/达成如何判定）；负面清单（不为单个任务/单条反馈/单个会话/版本号新建；不以「任务全部完成」替代里程碑验收；不批量标记完成）。skill project-task-board §2 同步升 4.3.0（三问+负面清单+验收事件协议+生命周期+里程碑交付文档范式），测试钉扎同步（10 短语 + 版本断言）。
  - **对账层（T-0385）**：新增 lib/milestone-health.js——closeout/status 附三类只读健康警告：single-task（单任务里程碑）/ awaiting-acceptance（任务全 done 仍 active）/ stale（≥14 天无任务或组织更新），advisory 不门禁（仿 branchWarnings 模式）。
  - **数据模型（T-0386）**：milestone 新增 acceptanceCriteria/deliverable/acceptMode(self|user|customer)/reason/doneEvidence/signOff/acceptedAt/acceptedBy；createMilestone 不再自动创建「未分类」阶段（空里程碑是合法的计划检查点），缺验收标准时软警告不阻塞；`milestone update --status done` 必须附 --evidence（缺则 INVALID「任务全部完成不等于验收」），acceptMode≠self 另须 --sign-off 签收凭证，关闭记录 doneEvidence/acceptedAt/acceptedBy；CLI 新增 --criteria/--deliverable/--accept-mode/--reason/--evidence/--sign-off，get 展示新字段、list 显示标准数，schema 同步；normalizeMilestone 向后兼容旧数据。
  - **生命周期（T-0387）**：derive 派生 awaitingAcceptance（active 且叶子任务全 done 且 total>0，只派生不存储——关闭仍是带证据的真实动作）；progress-data/detail-structure 透传；task done 提示重写——从「已全部完成＋归档命令」改为「进入待验收：任务完成不等于验收——对照验收标准逐项核验（未填标准先提示补填）→ milestone update --status done --evidence 关闭（≠self 另需 --sign-off）→ 需用户签收时保持未结束并明确请求确认」，保留归档前询问用户提醒。
  - **UI（T-0388）**：进度页时间轴保守区分（不重构 DOM，既有浏览器断言零破坏）——计划里程碑（有验收标准/交付物/依赖）保持正常权重；其余 mrow--group 视觉弱化（hover 恢复）＋「工作分组」徽标；待验收行加琥珀色「待验收」徽标；i18n 中英＋CSS（沿用 .mnow 徽标模式、color-mix 主题安全）。
  - **fixture 修正**：milestone-status-derived / progress-goal-steps / progress-milestone-task-list 三个浏览器测试 fixture 原依赖已移除的自动「未分类」阶段，改为显式 --stages（测试意图与自动阶段无关）。
  - **测试**：新增 test/milestone-health.test.mjs（9 例）、test/milestone-cli.test.mjs（4 例：创建警告+字段落库 / done 证据门禁 / 签收门禁 / task done 待验收提示）；org.test.mjs +4 例（字段往返与验收方式校验 / done 证据+签收门禁 / legacy 归一化缺省 / awaitingAcceptance 派生；首用例改钉显式阶段+无自动阶段+软警告）；progress-view.test.mjs +1 例（planned/acceptanceCount/awaiting 投影）；project-leader-mode.test.mjs 新增里程碑规则钉扎测试。
- **改动前后对比**：
  - 里程碑定位：工作批次容器（按反馈轮建、用完即弃、版本号容器）→ 对外可验收的交付检查点（少而稳定、源于计划、长期存在）。
  - 创建：只要求名字＋自动阶段＋自由创建 → 三问门槛＋软警告＋不强制建组织＋默认映射既有。
  - 关闭：任务计数 done===total、批量标记、无证据 → 证据门禁＋签收凭证＋待验收派生＋健康警告＋closeout/status 可见。
  - 进度页：所有里程碑都是整体目标「步骤」→ 计划里程碑是项目叙事，工作分组弱化，验收缺口一眼可见。
  - 测试：全量回归 **326/326** exit 0（零回归）。
- **是否新建分支**：**是** —— `feat/milestone-rework`（T-0383~T-0388 各一提交：564f2e1 / 72d0445 / da1f28c / ed97934 / cbb63a7 / a0a7c86，另加本轮收尾提交；完成后合入 main；不推送远端，推送留老板）。
- **验证**：`node --test` **326/326** exit 0（零回归，含浏览器端到端全过）；活体核验：本仓库 closeout milestoneWarnings=0（20 个历史里程碑均已关闭，符合预期）、buildProgressView 计划/待验收标志透传正确（20 个历史里程碑 planned=false 如实反映未填标准）；lib 变更后 ptask daemon restart 同步新代码。
- **下一步**：存量治理与档位决策老板已拍板（2026-12-26）：关联项目台账不处理；本仓库 20 个单日历史里程碑保留现状（ITERATIONS 文档按编号引用、均已 done、新机制治理未来增量）；档位降档未执行（未明示授权，按不明确时更低权限处理——提示词三问门槛＋创建软警告已约束行为）。详情页里程碑视图的新字段展示为可选后续项；提示词/skill 改动需插件重载后对新会话生效（DSH 重启留老板）。

### R22 · 「待你拍板」面板：无决策卡阻塞项的可点推荐选项（T-0391） · 2026-12-26

- **本轮要改进的问题**：老板指出「待你拍板」面板对无决策卡的阻塞项只有纯文本、无法直接操作（关联项目 台账两条已卡 15 小时），要求「应该给我推荐选项，我来直接操作……有时候也只是需要我授权一下就可以了」。根因三条：① 页面仅在带结构化 decisionRequest 时渲染选项 chip；② block 时写不写卡没有强制；③ 无卡项在面板上没有兜底。
- **老板拍板**（2026-12-26 19:20，提问工具答复）：不要动 关联项目 的任务与台账（两次明示）；修法＝插件代码——面板给推荐选项，老板直接操作/授权；不为存量无卡项补写数据。
- **改动内容**：
  - **lib/progress-data.js**：新增 `deriveDecisionOptions`——严格解析理由自由文本中的显式选项（`A)`/`B)`、①②、1.2.、括号内 vs 列表，≥2 项才产出；【推荐：X】标记推荐项；解析不出返回空数组，绝不编造选项）。awaitingDecision 投影新增 `derivedOptions`（仅在无决策卡时填充）。
  - **templates/progress.js**：「待你拍板」chip 来源三级链——决策卡选项 → 解析派生选项 → 通用兜底 chip（按理由收口/再议/暂缓）；点击复用 composer 预填机制（可编辑、绝不自动发送）；中英文案补齐。
  - **lib/service.js** block：等老板拍板但无卡且无【决策点】标记时附 advisory `warning`（只劝不拒；合并为单键，避免重复键遮蔽）；lib/cli/task.mjs 文本模式追加 ⚠ 行（JSON 经 resultPayload 的 warning 白名单自然透出）。
  - **测试**：progress-view +1 用例（字母/ vs 列表/解析不出三种形态＋推荐标记＋无卡时 options 为空）；新增 test/block-boss-warning.test.mjs ×2（有警告但仍阻塞 / 带卡带标记或非老板等待无警告）；browser-progress-decision-card 更新 D2 断言至新行为（无卡行带通用 chip）并新增用例（派生 chip 渲染＋点击预填 composer）。
- **改动前后对比**：无卡阻塞项从「纯文本、只能干看」→「可点推荐选项（解析自理由）或通用动作 chip」，老板在面板上直接操作，不必再跟 agent 沟通一遍；block 无卡从静默 → advisory 警告（不阻断任何既有流程）。
- **验证**：`node --test` 全量 **330/330** exit 0（零回归）；浏览器端到端 2/2；活体核验（关联项目 台账只读、零写入）：T-0355 解析出 3 个模型选项、T-0272 解析出 2 个收口选项——原纯文本两条在面板上已有可点选项。
- **是否新建分支**：**是** —— `feat/awaiting-decision-options`（完成后合入 main；不推送远端，推送留老板）。
- **下一步**：关联项目 两条存量项由老板在面板上自行拍板（负责人不代处理）；派生选项的推荐标记依赖阻塞方在理由中写【推荐：X】或决策卡 recommended。

### R23 · 决策选项：阻断时生成＋待你拍板区域全显示（T-0392、T-0393） · 2026-12-26

- **本轮要改进的问题**：① 老板反馈面板给的通用选项不是问题自身的推荐回答——「这个不应该在生成阻断的时候就生成了吗？」；② 待你拍板区域排版不佳、内容显示不全（派生选项标签 14 字截断、why 藏在 tooltip、chip 拥挤）。老板同轮拍板：**block 不加强制门禁，保持弱警告**。
- **改动内容**：
  - **T-0392 阻断时生成**：新增 lib/decision-options.js 共享解析模块；service block 等老板拍板且无卡无【决策点】标记时返回 `suggestedDecision`（question＋解析出的问题选项），CLI 文本模式附重试指引（--decision 写卡 / composer 发送）；resultPayload 白名单加 suggestedDecision。阻断方写卡既有约束（警告＋提示词首选）又有便利（现成选项一次重试成卡）。
  - **T-0393 排版重设计**：待你拍板区域选项改全宽选项行（.adec-opt：完整标签＋why 内联＋「推荐」标记＋推荐琥珀左边框）；derived 标签去 14 字截断；问题文本完整换行（line-height 1.55）；行距/内边距微调；样式沿用 block-row 设计族（描边＋左强调线＋hover/focus-visible）。截图存 `docs/assets/iteration/awaiting-redesign-{900,390}.png`。
- **改动前后对比**：选项标签 14 字截断＋tooltip → 全文内联；why 仅悬停可见 → 常驻可见；chip 挤一行 → 纵向全宽选项行；900px/390px 双宽度截图自查无截断无遮挡。
- **验证**：browser-progress-decision-card 2/2（新增内联 why、全标签行、点击预填断言）；progress-view/block-boss-warning/block-structured/cli-command-contract 15/15；视觉自查双宽度截图；活体探针证实运行中服务为旧服务端代码（derivedOptions 缺失）——**面板加载新服务端代码需 DSH 重启**。
- **是否新建分支**：**是** —— `feat/awaiting-decision-redesign`（完成后合入 main；不推送远端，推送留老板）。
- **下一步**：硬门禁老板明确不加（保持弱警告三层现状）；关联项目 两条存量项的解析选项待 DSH 重启后由老板在面板上直接拍板。

### R24 · 待你拍板区域：问题块卡片化＋选项默认折叠（T-0394） · 2026-12-26

- **本轮要改进的问题**：老板反馈：选项行样式可以，但问题与问题之间分不清边界；选项改默认折叠、需要时再展开。范围仍限待你拍板区域。
- **改动内容**：每个问题块独立卡片（surface 底＋描边＋琥珀左强调线＋圆角＋行间距），边界一目了然；每行加「▸ 选项 (N)」展开/收起控件（aria-expanded、逐行状态 `state.adecOpen`、点击重渲染），选项默认隐藏（`.adec-opts[hidden]`）；i18n「选项 ({n})／Options ({n})」。截图存 `docs/assets/iteration/awaiting-collapsed-900.png` / `awaiting-expanded-900.png`。
- **验证**：browser-progress-decision-card 2/2（新增默认折叠断言＋展开交互）；折叠/展开双态 900px 截图自查：边界清晰、无截断无遮挡。
- **是否新建分支**：**是** —— `feat/awaiting-decision-collapse`（完成后合入 main；不推送远端，推送留老板）。
- **下一步**：无新增诉求；注意页面模板按请求实时生效（刷新即可见折叠与卡片），但 关联项目 存量项的解析选项依赖服务端代码，仍需 DSH 重启。

### R25 · 待你拍板整卡点击展开＋老板指令栏目重做（T-0395） · 2026-12-26

- **本轮要改进的问题**：老板反馈：① 「一道题是一个卡片，点击卡片会展开选项」（不应只靠小控件）；② 「老板指令的栏目样式太差劲了」——旧版计数挤成一行文本、指令 `nowrap+ellipsis` 截断、状态标记不清。
- **改动内容**：
  - **待你拍板**：整卡 click 切换选项展开/收起（点链接/按钮保留原生行为不误触）；hover 反馈＋cursor pointer；「▸ 选项 (N)」控件保留作键盘可达路径。
  - **老板指令栏目**：卡片容器（surface 底＋描边＋accent 左线＋圆角）；计数改 pill（共/未读/已读/完成，未读琥珀高亮）；未读警告改琥珀横幅；指令行＝状态字形（●未读琥珀/○已读/✓完成绿）＋全文换行（移除截断）＋任务详情链接＋行分隔线。截图存 `docs/assets/iteration/inbox-restyle-900.png`。
- **验证**：browser-progress-decision-card 2/2（新增默认折叠＋卡体点击展开断言）；browser-progress-boss-inbox 1/1（计数 pill 断言替换旧计数行断言）；900px 截图自查无截断无遮挡。
- **是否新建分支**：**是** —— `feat/awaiting-card-toggle-inbox`（完成后合入 main `5920c0c`；不推送远端，推送留老板）。
- **下一步**：无新增诉求；待你拍板的解析选项（关联项目 存量两条）依赖服务端代码，仍需 DSH 重启后生效。

### R26 · 我的指令：改名＋条目补任务名称/全文/下发时间（T-0396） · 2026-12-26

- **本轮要改进的问题**：老板反馈：① 「老板指令」栏目改名「我的指令」，页面标题/文案同步；② 条目只显示任务编号——补任务名称、指令内容全文（或可完整查看）、下发时间。
- **改动内容**：
  - **改名**：页面区标题与 i18n → 「我的指令／My instructions」；CLI 与 skill 保留「老板指令通道」概念措辞不变（改名限页面）。
  - **lib/boss-inbox.js**：appendInboxLine 写入时向侧车盖 `issuedAt`（temp+rename 原子写、失败仅 advisory 不阻断写入）；listInbox 暴露 issuedAt。
  - **lib/progress-data.js**：readInboxProjection 移除 120 字截断（全文）、新增 taskTitle（board 解析）、issuedAt、handledAt（doneAt/ackAt）；buildProgressView 传入 board.tasks。
  - **templates/progress.js**：条目＝字形＋全文 body＋meta 行（→ 任务 id＋标题链接、下发时间、处理时间）；i18n 下发/处理补齐。
  - **CSS**：.inbox-body/.inbox-meta/.inbox-time。截图存 `docs/assets/iteration/inbox-meta-900.png`。
- **验证**：boss-inbox 单测＋浏览器 9/9（新增 issuedAt 盖章测试、改名断言、任务标题与处理时间断言）；全量 `node --test` **331/331** exit 0；900px 截图自查。
- **是否新建分支**：**是** —— `feat/inbox-rename-meta`（完成后合入 main；不推送远端，推送留老板）。
- **下一步**：历史指令（时间戳机制前写入的）无下发时间、仅显示处理时间；此后新指令写入即盖下发时间。

### R27 · 项目总览页拆分：总览(行动)/进度(交付)/协作(协同) 三主 tab（T-0397） · 2026-12-26

- **本轮要改进的问题**：老板：总览内容太多，两个 tab 不够用；要求先梳理全部模块、再给拆分方案（tab 名称/模块归属/与现有总览协作的关系/主次层级/无遗漏无重复），并据此开发。
- **模块梳理与方案**：拆分前总览 9 块（结论/我的指令/正在做/待你拍板/卡点/接下来/里程碑/近期完成/分支）＋协作 5 块。方案＝三主 tab：总览只留行动面（结论/我的指令/正在做/接下来/卡点），进度承载交付叙事（里程碑/近期完成），协作保留不变；待你拍板与分支当时仍留总览（R28 再独立）。二级 tab 本轮不引入，规则＝单主 tab >8 块或 ≥2 独立子域时引入。
- **改动内容**：VIEWS 增 progress 键；renderOverview 瘦身；新增 renderProgress；分发与 URL view 参数接入；17 个布局依赖测试同步更新（goto 加 view 参数、tab 数组、sections 断言、轮询/展开状态跨视图保持等）。
- **验证**：全量回归全绿（与 R28 合并验收 331/331）。
- **是否新建分支**：是 —— 并入 T-0398 分支 `feat/five-tabs-badges`。

### R28 · 待拍板与分支独立 tab＋状态角标（非健康才显示）（T-0398） · 2026-12-26

- **老板要求**：「等待拍板」和「分支」各自独立 tab；tab 上显示数字角标；角标颜色按状态/含义区分；仅当该 tab 下存在非健康/非正常条目时才显示数量，全部健康不显示。
- **改动内容**：
  - VIEWS 增 decision（待拍板）/branches（分支）两键；总览移出待你拍板、进度移出分支面板；新增 renderDecision/renderBranches（空态有提示笔记，不留空白 tab）。
  - **角标规则**：tabBadgeFor——待拍板＝awaitingDecision 数（琥珀 tab-badge--amber）；分支＝unmerged＋local_only 数（红 tab-badge--red）；计数为 0 不渲染角标（健康即无角标）。
  - i18n 与 CSS（.tab-badge 胶囊样式）补齐。
  - 测试：331/331 全绿；新增角标断言（decision tab '2' 琥珀、workspace '分支2' 红、无风险分支时无角标）。
- **模块归属终态（无遗漏无重复）**：页头（项目名/进度/计数/范围开关/fab，tab 外）；总览＝结论/我的指令/正在做/接下来/卡点（5）；进度＝里程碑/近期完成（2）；协作＝协调聚焦/负责人/待接手/需要协调/近期完成·待核验（5）；待拍板＝待你拍板（1）；分支＝分支面板（1）。拆分前总览 9 块＝5+2+1+1 ✓；协作 5 块不变 ✓。
- **验证**：`node --test` **331/331** exit 0；截图 `docs/assets/iteration/tabs-badges-900.png`（五 tab＋琥珀角标 2＋分支无角标）。
- **是否新建分支**：是 —— `feat/five-tabs-badges`（合入 main；不推送，推送留老板）。
- **下一步**：无新增诉求；二级 tab 规则已记录，按需启用。

### R29 · 拍板改名＋总览「全貌」脉冲条（T-0399） · 2026-12-26

- **老板反馈**：① tab「待拍板」改「拍板」、栏目「我的指令」改「我的拍板」——条目本质是决策类行为，不是指令；② 总览重新定位：到底用来做什么、需要看到些什么、可以一眼知全貌。
- **改动内容**：
  - **改名全链路**：VIEWS label/title、i18n（拍板/我的拍板/全貌/在办/近 24 小时/分支风险）、renderBossInbox 标题、renderDecision 空态、警告文案（「未读指令」→「未拍板事项」）、测试断言（boss-inbox/views/workspace/browser-progress/paging）。
  - **总览新增「全貌」脉冲条**：拍板/卡点/在办/待开始/近 24 小时/分支风险 六枚计数 chip——点击跳对应 tab 或滚动到对应位置；零值灰显但常显（全貌不藏零）；琥珀/红配色与 tab 角标同语义。
  - **总览定位（记录）**：一眼知全貌（脉冲条＋页头计数/进度条）＋现在要处理什么（结论卡：卡在哪/下一步；正在做/接下来/卡点队列）；我的拍板留总览（老板输入通道的状态）。
- **验证**：`node --test` **331/331** exit 0；截图 `docs/assets/iteration/pulse-overview-900.png`（五 tab＋拍板角标 2＋全貌脉冲条＋我的拍板栏目）。
- **是否新建分支**：是 —— `feat/pulse-rename`（合入 main；不推送，推送留老板）。
- **下一步**：无新增诉求。

### R30 · 进度页时间显示统一 formatWhen（T-0400） · 2026-12-26

- **老板反馈**：分支 tab 时间显示对齐进度页规则——今天：刚刚/N 分钟前/20:25（以现有规则为准）；昨天：昨天＋时间；前天：前天＋时间；更早：YYYY-MM-DD HH:mm。日期处理统一工具方法，全页涉及时间显示处统一。
- **改动内容**：
  - progress.js 新增单一工具 `formatWhen`：今天→相对（刚刚/N 分钟前/N 小时前）或时钟 HH:mm；昨天/前天→＋HH:mm；更早→YYYY-MM-DD HH:mm。
  - 全部显示点改用：ctxMeta 最近写回、结论卡刚完成、正在做/完成行 now-when/done-when、里程碑 mfig、**分支 bt-when 最新提交与「检测于」扫描时间**、我的拍板 下发/处理。tooltip 保留 dayTime 全精度绝对时间。
  - 删除死代码 clock/agoParts/ago/updatedAgo/shortTime 五个旧时间 helper（多套时间逻辑的根源）；i18n 补 昨天/前天 键；4 处测试正则同步新格式。
- **验证**：`node --test` **331/331** exit 0；node --check 通过；无旧 helper 残留。
- **是否新建分支**：是 —— `feat/unified-time`（合入 main；不推送，推送留老板）。
- **下一步**：无新增诉求。

### R31 · 撤销总览脉冲条：页头计数行可点击化（T-0401） · 2026-12-26

- **老板反馈**：「这个总览下的子 tabs 有点意义都没有。」——全貌脉冲条与页头计数行（在办/待开始/阻塞/已完成/已取消）、tab 角标（拍板/分支风险）信息重复，同一数字出现两三次，是噪音。
- **改动内容**：
  - 撤销 renderPulse 与 .pulse CSS、全貌 i18n 键；总览回归：结论卡＋我的拍板＋正在做＋接下来＋卡点。
  - 页头计数行改为可点击跳转入口（.count-jump）：进行中/待开始/阻塞→滚动到对应队列；已完成→跳进度 tab；已取消保持纯文本（无去处）。一眼知全貌的正确载体＝页头（进度条＋可点击计数）＋结论卡叙事＋tab 角标警报，信息只出现一次。
  - 测试：sections 断言去全貌（views/browser-progress/paging）；新增计数可点击断言（views ≥4 个 .count-jump）。
- **验证**：`node --test` **331/331** exit 0；截图 `docs/assets/iteration/overview-nopulse-900.png`。
- **是否新建分支**：是 —— `feat/remove-pulse`（合入 main；不推送，推送留老板）。
- **下一步**：无新增诉求。

### R32 · 卡点语义澄清：区头提示＋等拍板行「去拍板」跳转（T-0402） · 2026-12-26

- **老板问**：「卡点是什么，这不是待拍板吗？」——卡点＝全部被阻塞项；待拍板＝其中等老板裁决的子集；同一任务出现在总览卡点与拍板 tab 两个 surface 造成困惑。
- **改动内容**：
  - 卡点区头提示（仅 n>0 时显示）：「卡点＝全部被阻塞项；其中 {n} 项等您拍板，在「拍板」tab 一键回复」——把子集关系一次说清，两个列表都不藏。
  - 等拍板的阻塞行加「去拍板 →」按钮跳 decision tab；回复的唯一入口仍在拍板 tab（决策卡 chip → composer）。
  - .block-approve-wrap 改三列 grid（行｜去拍板｜授权解除）单行排布；≤620px 回退堆叠。
  - i18n 补齐；blocked-waiting 测试新增断言（区头提示存在＋跳转按钮 ≥1）。
- **语义记录**：卡点＝被世界卡住（依赖/技术/其他等待＋待核对）；拍板＝您的队列；卡点 ⊇ 拍板。
- **验证**：`node --test` **331/331** exit 0（首跑 1 例 daemon 并发时序负载 flake，单跑 6/6 绿，复跑干净）；截图 `docs/assets/iteration/blockers-hint-900.png`。
- **是否新建分支**：是 —— `feat/blockers-hint`（合入 main；不推送，推送留老板）。
- **下一步**：无新增诉求。

### R33 · 卡点重构：读优先＋单一动作簇＋分诊排序（T-0404） · 2026-12-26

- **老板反馈**：「你这个卡点你觉得现实的对吗？看着真的非常别扭，你有想过要怎么方便用户操作吗？要怎么方便用户查看吗？」——旧版把全部阻塞平铺、每行挂通栏「授权解除」条，读与操作混在一起；另有 CSS 旧两列 grid 规则覆盖新三列规则，导致「授权解除」换行成通栏条的 zigzag（截图根因）。
- **设计模型（记录）**：卡点＝分诊板，不是操作面板。
  - **查看**：行＝读优先——单行省略号＋状态标签（等待：谁／复核／逾期／阻塞）；行本身＝任务详情链接；分诊排序＝等您拍板 → 复核逾期 → 其余；区头一行分诊摘要「等您拍板 n · 等外部 e · 待核对 s」。
  - **操作**：右侧单一动作簇（quiet 文本链接，非按钮条、非通栏）——等您拍板行＝「去拍板 →」（回复在拍板 tab）＋安静「授权解除」覆盖；等外部行＝仅「授权解除」；待核对＝无动作。
- **改动内容**：progress.js（isBossWaiting 助手、renderBlockers 排序＋摘要、makeBlockedApproveRow 动作簇）；progress.css（删冲突两列 grid 与按钮框样式，新增 .block-approve-wrap 两列＋.block-actions 文本链接样式）；i18n 补齐；blocked-waiting 测试新增排序／动作簇／两类行动作差异断言。
- **验证**：`node --test` 全量（首跑 1 例 detail 页负载 flake，单跑 2/2 绿）；659／900 双宽度截图 `docs/assets/iteration/blockers-triage-659.png`／`-900.png`。
- **是否新建分支**：是 —— `feat/blockers-triage`（合入 main；不推送，推送留老板）。
- **下一步**：无新增诉求。

### R34 · 拍板 tab 成为唯一卡点板：总览撤卡点列表（T-0406） · 2026-12-26

- **老板反馈**：「既然已经改为去拍板了，那么是不是应该放在拍板 tab 中，并按照拍板样式显示？」——接 T-0405（行动作统一去拍板＋tab 扩全阻塞），本轮把最后一处重复撤掉：卡点条目只住拍板 tab，按拍板卡片样式呈现。
- **改动内容**：
  - 总览撤 renderBlockers/makeBlockRow/makeBlockedApproveRow/renderAttentionSummary 及全部 .block-* CSS；协作 tab「需要协调」同步退役（阻塞在拍板、待核对在近期完成·待核验）。
  - 拍板 tab（T-0405 已扩全阻塞）成为唯一卡点板：卡片＝id＋标题＋等待标签＋复核/逾期＋问题/理由＋选项（卡选项→派生选项→通用 chips，无推荐时首选项标「默认」）；等您拍板组排最前。
  - projection 补 reviewOn/reviewOverdue 字段，卡片头部渲染复核标记；页头「阻塞」计数 chip 改跳拍板 tab。
  - 修复 splice 误删：bossWrite/BOSS_WRITE_TYPES/BOSS_WRITE_PRESETS 定义补回（用 git c337753 原文核对，顶层定义差异仅余刻意删除的五个渲染函数）。
  - 测试重写：blocked-waiting 改拍板 tab 断言（排序/等待标签/复核逾期/默认标记）；responsive 增 decision 视图溢出检查；views/decision-card/write-controls/browser-progress 同步新结构。
- **验证**：`node --test` **331/331** exit 0；截图 `docs/assets/iteration/single-board-overview-659.png`／`single-board-decision-659.png`。
- **是否新建分支**：是 —— `feat/single-board`（合入 main；不推送，推送留老板）。
- **下一步**：无新增诉求；DSH 重启后生效。

### R35 · 层级模型重构：引入版本层、弃用阶段层（org v2，T-0431~T-0436） · 2026-12-28

- **本轮要改进的问题**：老板提出四项重构要求——①「版本」作为顶层目标单位（独立规划、任务以当前版本清空为目标、发版号以版本为准、收敛编号规则）；②层级由「里程碑-阶段-任务-子任务」改为「版本-里程碑-任务-子任务(可选)」，阶段层完全弃用；③版本与里程碑支持说明字段（目标/范围/验收口径）；④引入敏捷机制并给出建议。配套：已有数据迁移方案（阶段层处理经老板拍板）、文档/命令/模板同步、走通「新建版本→里程碑→任务」全流程、全部 URL 页面适配新版与默认/加载/空/异常状态、提示词/skills/页面/CLI 四处一致。
- **老板拍板**（2026-12-28，T-0431 决策注记）：迁移=一次性完成（先全量备份作回退点）；阶段实体完全丢弃（不转标签、不留迁移日志）；既有 21 里程碑归入归档基线版本 v0.1.0；编号规则=版本 `v<主>.<次>`（版本号即发版号，仅版本递增=发版）、里程碑标签 `<版本号>-M<序>`（内部 M-xxxx 与任务 T-xxxx 不变）、单 active 发布火车；敏捷=版本即迭代/发布火车＋状态流转＋每周轻回顾/版本收尾回顾＋WIP 限制。
- **改动内容**（按提交）：
  - `abe8781` 核心层：org v2（`versions[]`、`milestone.versionCode/versionSeq`、`task.milestoneCode` 直连）；model/org/derive/database/snapshot 全链路；`ptask migrate org-v2 [--dry-run]`（全量备份→单事务改写→幂等）；v1 库 `SCHEMA_OUTDATED` 守卫；`upgradeV1ToV2` 读时内存升级与显式迁移同构。
  - `712cd75` CLI/service：`ptask version` 命令族（create 自动编号/--activate/list/get/update/activate/release/archive/delete）；里程碑硬门槛（--description 目标＋--deliverable 交付物必填，缺 criteria 软警告）；单 active CONFLICT；`--stage`/`ptask stage` 全族退役报错；status 当前版本行；doctor org v2 体检＋v1 库迁移指引。
  - `d1b4dd7` UI/导出：进度页/详情页/看板客户端去阶段增版本（版本分组、状态徽标、M-default 收件箱目标）；xlsx 16 列（阶段→版本、新增里程碑标签）；JSON schema 1→2（旧格式导入忽略阶段列并警告）。
  - `d1b5381` 迁移执行修复：apply 返回值补 `exists`（修复误报「数据库不存在」）＋迁移期守卫标志 `PTASK_MIGRATING`。
  - `a59fbae` detectCycle 回归修复（T-0435 发现：重写丢失完全探索标记，任何依赖边误报成环）。
  - `b080cab` 测试与文档：33 文件测试去阶段化重写＋新增 version-domain 域测试；手册 §2 生命周期按版本重写＋新增 §3.5 编号规则＋§3.6 敏捷机制＋迁移决策附录；SPEC §4/§5/§8/§12/§13/§16/§19；README/HELP/DETAIL/DETAIL-UX/PROJECT-LEADER/INTRO/STANDALONE；skill 4.3.0→4.4.0；presets/task-mode＋cordis.patch.yml persona 版本纪律；三模板改造。
  - `f9625ed` T-0436 收口：`--stages` 退役拒绝；`task create/update --milestone` 编码/标签/名称三形态解析（写操作不猜测）；`version create --activate` 返回激活后快照；schema 补 migrate org-v2 文档；浏览器测试 CDP/fetch/WS 超时护栏。
  - `09609df` detail-server：close 前释放空闲 keep-alive 连接（关停不再被存活页面挂起）。
- **改动前后对比**：层级 里程碑-阶段-任务 → 版本-里程碑-任务-子任务；任务归属 stage_code 间接 → milestone_code 直连；编号 M-xxxx/S-xxxx/T-xxxx → 版本 v<major>.<minor>＋里程碑标签 v4.10-M1＋T-xxxx 不变；命令 stage 族 → version 族＋里程碑门槛；UI 阶段分组 → 版本分组；导出 阶段列 → 版本列＋里程碑标签；存储 user_version 1→2、org v1→v2、快照/JSON schema →2。
- **迁移执行**（T-0434）：15 项目/476 任务重写/82 阶段丢弃/20+7 里程碑归入 v0.1.0/备份 `ptask.sqlite.pre-org-v2-2026-12-27T18-16-41-857Z.bak`（含 wal/shm）；副本演练＋实跑＋二次幂等 no-op；dogfood：真实台账创建并激活 v4.10「层级模型重构」＋M-0030「重构交付」＋T-0431~0435 归入（status 当前版本行 5/5）。
- **是否新建分支**：否 —— 直接提交 main；上一会话 WIP 分支 `ptask/version-hierarchy-refactor` 已清理，提案文档保留为 `docs/VERSION-REFACTOR-PLAN.md`（设计史＋实施状态横幅）。
- **验证**：`node --test --test-concurrency=8` **370/370** exit 0（223s）；`test/org-v2-core.test.mjs` 11/11；CLI 全流程冒烟（version create --activate→milestone 门槛→task create --milestone→start→done→version list）；41739 服务以新代码重启后页面/API 实测（/progress、/detail、/api/progress|structure|detail|projects|health、M-default 200、S-0001 400、空态投影 versions=[]/currentVersion=null）；doctor 全绿；closeout 对账清零。已知限制：裸 `node --test`（本机 32 路并行）在 browser-detail-states 处资源竞争挂起（三次复现、单跑通过、concurrency=8 稳定），已加超时护栏并记录此环境限制。
- **下一步**：DSH 重启后插件进程与 GUI 客户端加载新代码（留老板）；发版决策留老板（package.json 未 bump，发版号以 v4.10 版本单位为准）；基线版本为 v0.1.0（老板消息口述 v0.1，如需改名一条命令可换）；裸并行挂起可另立任务排查 node --test worker 池与 CDP 饱和。
