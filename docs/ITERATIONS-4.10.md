# 迭代记录 4.10

> v4.10 迭代记录（接续 v4.9.0 发布）。按轮记录改进与验证；版本号在发布时统一 bump。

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