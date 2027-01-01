# DSH 0.4.0-rc.1 发布调研说明

> 调研时间：2026-12-27（Asia/Shanghai）
> 调研对象：DeepSeek Harness（DSH）`0.4.0-rc.1`
> 当前项目：`dsh-project-task`（dsh-project-todo，任务插件 v4.9.0）
> 信息来源：本机运行安装（`D:\aiTools\dsh\resources\app.asar\dsh`）、官方 GitHub Release、随包升级指南（`docs/upgrade-guide/`）、本机 profile 配置与项目源码核对。
>
> **历史调研（0.5.0 前）**：文中项目版本 v4.9.0、任务模式预设与相关评估均为当时口径；任务模式预设、授权档位/负责人策略与 SuperAgent 已随 0.5.0 移除，现行说明见 README/HELP 与 [项目进度页与协作规则](PROJECT-LEADER.md)。

---

## 0. 版本核对（先回答"是否当前使用版本"）

**已确认：当前实际运行版本就是 0.4.0-rc.1**，与原文表述一致，仅写法略有出入：

| 项 | 实际值 | 依据 |
|---|---|---|
| 运行版本 | `0.4.0-rc.1`（注意是 `rc.1` 带点，非 `rc1`） | 本机安装清单 `…\app.asar\dsh\node_modules\@deepseek-ai\dsh\package.json` 第 4 行 `"version": "0.4.0-rc.1"` |
| 官方发布 | GitHub Release `dsh-v0.4.0-rc.1`，2026-12-26 16:14 发布，`prerelease=true` | github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1 |
| 上一个发布 | 紧邻上一版为 `v0.4.0-alpha.3`（12-26 16:13 发布，仅比 rc.1 早 1 分钟）；**官方 rc.1 notes 的对比基线是 `v0.3.0-rc.5`**（notes 原文："汇总了自 v0.3.0-rc.5 以来的主要用户和开发者相关变更"，Full Changelog 链接为 `compare/dsh-v0.3.0-rc.5...dsh-v0.4.0-rc.1`） | 官方 release notes 正文 + GitHub Releases 列表 |

因此下文"主要变更"以**官方 rc.1 release notes（基线 v0.3.0-rc.5）**为准；0.4.0 系列内部 alpha.1→alpha.2→alpha.3→rc.1 的增量已并入该汇总，alpha.3 自身仅 3 条（长会话流畅度、压缩摘要推理档位修复、MessageSourceMap 声明位置），均被 rc.1 覆盖。

---

## 1. 主要变更点（相对 v0.3.0-rc.5，来源：官方 release notes）

### 1.1 新增功能
- **会话全文搜索**：侧边栏可搜索会话标题、正文、思考与工具调用内容，并接入模型搜索工具。（@Magolor）
- **辅助模型配置**：标题、翻译、时间线、自动审查可按任务选择模型；迁移方式见升级指南。（@tianyicui）
- **工作区支持配置多个本地目录**。（@LegGasai）

### 1.2 体验优化（变更）
- 长会话在加载、滚动、输入、输出、切换时的流畅度改善。
- 停止后的排队消息可从输入框主按钮恢复发送。
- 会话面板后台任务列表：隐藏未转后台的前台命令、优先显示任务描述。
- 聊天文本引用：改进引用检测、保留正文 Markdown 格式。
- 新会话沿用智能体团队协作开关状态。
- CUA 键鼠操作改进（新增鼠标相对位移、系统键鼠授权与目标应用激活机制）；等待审批/提问/方案评审时显示暂停状态与状态提示胶囊。
- 插件管理双栏导航、固定搜索框；连接器与自定义 MCP 服务器移入侧栏；Computer Use 详情优化。
- MCP 服务器导入新增 Kimi Code、ZCode、Antigravity 来源。
- 对话输入框统计展示改进（生成速度在首个步骤结束后显示；轮数/步数按会话统计）。
- Forge 大型 diff 悬停交互、侧栏 PDF/Office 预览滚动缩放优化。

### 1.3 废弃与移除（含需按升级指南迁移的接口变更）
- **移除 workflow 与 Ralph 工具**及其执行引擎、实验性 Ralph 组合包；自定义配置需适配。
- **移除子代理结构化输出协议**：调用方改为读取最终回复。
- **移除 `@deepseek-ai/dsh-agent-tool-presentation`**：自定义预设与插件改为直接声明原生或 PTC 工具注册表。
- **Agent 接口重构**：`agents.create` 取代 `AgentLoop.create`；启动接口重构为 `AgentFactory.start`；移除 `agentCarrier`、`parentAgentOptionsForDelegation` 导出。
- **`agent/request-finish` 取代 `agent/request-error`** 事件。
- **Session fork 接口重构**：统一分支会话创建流程，修复崩溃会话 fork 包含崩溃轮次的问题。
- **Cordis 关联服务键分隔符 `.` → `:`**（`remote:<ns>`、`connection:authentication`、`uiSession:sessionStatus`）；旧写法暂兼容，后续破坏性发布移除。
- **Cordis 事件监听选项**：`ctx.on()`/`ctx.once()` 仅接受 `EventOptions` 对象，不再接受布尔 `prepend` 简写。
- **PTC 运行时统一 `scoped-repl`**：弃用其他执行模式配置。
- **上下文压缩与输出上限调整**：推迟压缩时机、触发时直接生成摘要并完整保留工具结果、以检查点替换全部已应答历史并引用近期对话；自定义配置需按升级指南适配。
- **Forge 拆分为六个子服务**（`status`/`actions`/`code`/`review`/`discussion`/`viewer`），工作树逻辑独立；`findByHead` 失败返回失败值而非拒绝。
- **`workspace/session-stop` 参数调整**（携带会话 id 列表），并新增删除指定 Workspace 全部会话的接口。
- **`SessionPersistence` 新增 `capabilities` 与 `reserveDeletion` 接口**（第三方持久化后端需实现）。
- **MessageSourceMap 合并声明来源移至 `@deepseek-ai/dsh-llm/types`**。
- **`workspace` 存储域升 v3**：工作区拥有一个环境（目录列表）而非单个目录，`Workspace.path`、`Workspace.status()` 移除；`schedule` 存储域同步升 v3，定时任务与 webhook 改用 `workspaceId`。
- **`newFilePreview` 字段失效**：代码预览固定为只读 CodeMirror 查看器，设置开关移除。
- **辅助模型设置取代**标题/时间线模型配置与两种付费翻译提供方。
- **pi-ai 依赖升级至 1.11.0**（模型目录有破坏性变更，见第 2 节）。
- **默认 TypeScript 编译器调整为 7.1**，TypeScript 6 作为旧版回退。
- **Cordis `Fiber` 新增 `signal` 与 `task()`**（卸载时中止并等待异步任务）。

### 1.4 问题修复（官方 notes 列出的已修复项，摘要）
- Fork 子代理未包含当次轮次上下文；DeepSeek 模型低像素预算下图片画质损失；自定义模型长截图被拒；修改系统提示词配置触发服务重启。
- Windows CUA 多显示器缩放偏移；macOS 截屏选中 CUA 面板失败；macOS CUA 按键别名报未知键名。
- 自定义 MCP 服务器保存密钥后"测试连接"不可用；QQ/飞书 IM 渠道图片、上传、斜杠命令、流式续写等问题。
- Windows 并发创建 Session 偶发读取失败；Windows 代码评审页读取 GitHub 数据失败（并提示安装 gh/glab）。
- 工作区变更快照误触发 Git 过滤器/钩子/文件监视器；查看智能体工具摘要把根智能体计入子智能体数量。
- 模型流式输出时选择菜单与上下文面板偏移；登录后空白页问候语偶现；右侧栏嵌入页浮窗跟随指针；切换会话时正文重排与阅读位置偏移。
- 桌面端插件长连接导致更新重启超时（确认弹窗列出将被中断的会话与后台任务）；桌面端可能丢失更新渠道订阅。
- Windows Python SDK 从非系统盘启动找不到内置原生模块；路径文本中加号菜单立即关闭。
- LiveShare 支持分享 PTC 会话、输入框上传图片与文件。

### 1.5 其他值得注意的变更
- Computer Use 操作说明改为按需通过 `cua` 技能加载（减少系统提示词长度）。
- PTC `tools:sdk` 提示词结构按工具分节。
- 系统提示词引导编码助手在多步工具任务中简短汇报进展（标准/PTC/创造模式）。
- 创造模式生成的插件自动启用，无需手动启用。
- `run_code` 获得沙箱提权后，程序内工具调用沿用该权限。
- IM 渠道新增 Thread-as-Chat 支持；Web 端同步桌面端产品埋点机制。
- Linux 桌面端支持从应用菜单安装/修复/移除 dsh 终端命令；Windows 桌面端支持 ARM64 原生打包、签名与更新。
- 桌面端凭据文件无效时支持查看原因并重置。
- 侧边栏文件预览切换至 CodeMirror（长文件流畅滚动、文件内查找）。
- 新增侧栏工作区操作与标记渲染插槽（详见第 3 节）。

---

## 2. 存在的问题与风险（逐条附判断依据）

### 2.1 已确认的风险/问题

| # | 风险/问题 | 判断依据 | 影响与处置 |
|---|---|---|---|
| R1 | **rc.1 是预发布候选版**（`prerelease=true`），非最终稳定版 | GitHub Release 元数据 `prerelease: true`；版本名 `0.4.0-rc.1` | 稳定性以最终 0.4.0 为准；生产环境升级前建议等待正式版或在隔离 profile 验证 |
| R2 | **workspace / schedule 存储域升 v3，降级会被拒绝**：旧版本读到 v3 文件以 `version-mismatch` 拒绝，Web 应用无法启动工作区注册表；属于工作区的会话跑过一轮后旧版本打不开 | 升级指南 `v0.4.0-alpha.1/workspace-environment/guide.zh.md`（含迁移第 1 条：升级前备份 `storages/workspace.json` 与 `schedule.json`） | **回退风险**：升级前备份这两份存储；需要回退时先停应用再恢复副本，之后新建的工作区会丢失 |
| R3 | **pi-ai 1.11.0 模型目录破坏性变更**：移除 57 个聊天模型条目、降低 30 个模型容量（26 个 maxTokens、8 个 contextWindow）、2 个模型各取消一个推理档位；已保存 `modelOverrides` 引用被移除 ID 会报"目录条目缺失"并拒绝新增覆盖 | 升级指南 `v0.4.0-alpha.1/pi-ai-1-11-model-catalog/guide.zh.md` | 使用被移除模型（如 `openrouter/z-ai/glm-4.5`、`together/Qwen/Qwen4-Max` 等）或依赖目录默认值的配置需人工替换；DSH 不会自动替换 |
| R4 | **当前 profile 不受 R3 影响**：本机使用 `qwen4-local` 私有路由（`http://10.10.192.238:30082/v1`），显式声明 `contextWindow: 1048576`、`maxTokens: 131072`，不走 pi-ai 目录 | 本机 profile `C:\Users\79127\.dsh\profiles\desktop\cordis.patch.yml` 第 93–111 行 | 无需处置；但若日后切到 openrouter 等目录路由，需重新核对容量与档位 |
| R5 | **Cordis 关联服务键 `.` → `:` 的兼容层是过渡方案**：旧 `.` 键名当前静默兼容（补丁 P19），**将在后续破坏性发布中移除** | 升级指南 `v0.4.0-alpha.1/cordis-associate-colon/guide.zh.md` 第 22 行 | 未来升级的隐性破坏点；建议插件/配置尽早迁移到 `:`。当前项目代码未使用带点关联键（已核对 `index.js`/`client.js`/`cordis.patch.yml`，仅用 `connection`、`webServer`、`agents`、`workingDirectory`、`agentPresets`、`systemPrompt` 等无点键名） |
| R6 | **`ctx.on()`/`ctx.once()` 布尔 `prepend` 简写已移除**：传 `true` 不再前置监听器，监听器按普通顺序注册 | 升级指南 `v0.4.0-alpha.1/cordis-event-options/guide.zh.md` | 当前项目未使用三参布尔写法（已全仓 grep 确认无匹配），不受影响；其他依赖前置监听器的第三方插件需自查 |
| R7 | **timer 服务键改为 `std:timer`**：注入 `timer` 的插件**不再激活**，`ctx.timer` 移除 | 升级指南 `v0.4.0-alpha.2/cordis-std-timer/guide.zh.md` | 当前项目未注入 `timer`（已 grep 确认），不受影响；使用 timer 的第三方插件需迁移 |
| R8 | **当前 profile 存在陈旧配置 `newFilePreview: true`**：该字段在 0.4.0 已失效（代码预览固定 CodeMirror），条目仍接受该字段、profile 仍能加载，但取值不再生效 | 升级指南 `v0.4.0-alpha.1/new-file-preview-removal/guide.zh.md` 第 14 行 + 本机 profile 第 38–41 行 | **非阻塞**，属陈旧配置；建议从 `ui-sidebar-documentpreview` 条目删除该字段（`config` 无其他字段时连 `config` 一并删除） |
| R9 | **辅助模型迁移的启动风险（对带旧配置的 profile）**：保留旧时间线推理等级会导致整个时间线插件无法启动；旧翻译限制与默认值不符时翻译插件停止加载 | 升级指南 `v0.4.0-alpha.1/auxiliary-models/guide.zh.md` 第 16 行 | 当前 profile 无 timeline/translator 旧配置，且已有 `auxiliary-model` 行（profile 第 125–131 行），**不受影响**；其他 profile 升级时需按指南迁移 |
| R10 | **Node 运行要求未变**：`engines.node` 在 v0.3.0-rc.5 与 0.4.0-rc.1 均为 `^24.22.3 \|\| >=26.13.1` | 两版 `apps/cli/package.json` 对比（rc.5 取自 GitHub tag，rc.1 取自本机安装） | 无新增 Node 要求；本项目声明 `node >=24.0.0`，兼容 |
| R11 | **本项目插件在 0.4.0-rc.1 上宿主半边已实际运行**：`engines.dsh: >=0.1.5-rc.2` 覆盖 rc.1；宿主活性文件新鲜（`~/.config/ptask/host-agents.json`，hostPid 76516，含本会话 id） | 本机 `package.json` 第 25–28 行 + `host-agents.json` 内容 | 插件可加载、CLI 与宿主路由可用；这是"已确认"而非推测 |

### 2.2 需核实 / 建议进一步验证（不作推测性结论）

| # | 事项 | 现状与原因 |
|---|---|---|
| V1 | **未修复 bug 清单无法核实** | 官方仓库 `deepseek-ai/deepseek-harness` 未开放 issues（API `has_issues=false`，open_issues=0），无公开 bug 跟踪器可查；rc.1 的修复项以官方 notes 为准，"还有哪些已知未修复问题"无权威来源 |
| V2 | **客户端半边完整 UI 验证** | 本项目 client.js 注册 `conversation.view`、`plugins.bundle.config`、`sidebar.right.pane.tab` 三个 slot，均不在 0.4.0 破坏性变更清单内；宿主半边已确认运行，但客户端 slot 在 rc.1 下的完整渲染（任务视图、设置页、进度 dock）建议在本机 GUI 实测一次确认 |
| V3 | **上下文压缩新默认值的实际表现** | rc.1 调整了压缩时机与检查点策略（`thresholdRatio 0.9`、`headroomTokens 32768` 等）；当时 task-mode 预设使用 `compaction-basic` 默认配置（未显式覆盖；该预设已移除），新默认值自动生效，但对长会话任务的实际压缩行为建议观察几轮真实会话再下结论 |
| V4 | **侧栏工作区新插槽的接口稳定性** | rc.1 notes 提到"添加侧栏工作区操作和标记渲染插槽"，对应 `sidebar.session.row.leading/trailing/hover`、`sidebar.workspaces.session.menu.item`、`sidebar.workspaces.header.action` 等（见 `dsh-client-ui-workspace` README）；这些插槽是否会在后续版本调整，需核实后再决定接入深度 |

---

## 3. 可应用到当前项目（dsh-project-task）的能力

> 当时项目是 DSH 任务插件：里程碑/阶段/任务三层台账 + Web 看板 + 全局 `ptask` CLI + 任务模式预设（该预设已随 0.5.0 移除，现为版本→里程碑→任务 + 项目进度页 + 协作规则）。以下逐条评估 0.4.0-rc.1 能力对本项目的适用性。

### 3.1 适用且建议评估接入

**A. 会话全文搜索（`ctx.sessionSearch` / `session/searchStream`）**
- **能力**：宿主侧提供会话全文索引（标题、正文、思考、工具调用），侧边栏与模型搜索工具共用；旧的 `session/search` 一元端点已被流式 `session/searchStream` 取代。
- **本项目场景**：任务详情页/进度页常需回看"这个任务是哪个会话、哪轮对话产生的"。可在任务详情或进度页加"按内容搜索会话"入口，或把任务关联的 sessionId 反查其正文摘要。
- **接入方式**：宿主半边（`lib/http.js` 路由层）新增一个只读接口，注入并调用 `ctx.sessionSearch`（base/web 组合自带 `session-search-sqlite` 行，通常可用）；客户端在任务详情页调用该接口。
- **预期收益**：从任务板直达相关会话内容，减少手动翻侧边栏；与现有"详情直达"链路互补。
- **成本/风险**：中等（新增路由 + 前端交互 + locale）；风险在于搜索索引依赖 profile 配置与索引建立时机（索引未建好时侧栏会退化为仅元数据搜索），接口需处理"索引未就绪"的降级。
- **判断**：值得做，但建议先确认 `ctx.sessionSearch` 在桌面 profile 的可用性与返回结构（**需核实**）。

**B. 侧栏会话行标记/操作插槽（`sidebar.session.row.*`、`sidebar.workspaces.session.menu.item`、`sidebar.workspaces.header.action`）**
- **能力**：0.4.0 提供会话行前置/尾部/悬停三个 list 子 slot（只接收 `sessionId`）、会话行菜单项插槽、工作区区头 action 列表，以及可复用的 `workspace.picker` 工厂。
- **本项目场景**：在侧栏每个会话行尾部显示该会话所属项目的任务徽标（如"3 待办 / 1 阻塞"），或在会话"…"菜单加"查看任务板"项；区头 action 可扩展"从任务新建会话"类入口。
- **接入方式**：客户端 `ctx.slots.inject(...)` 注册（本项目 client.js 已有同类注册模式，照搬 `sidebar.right.pane.tab` 的写法即可）；宿主侧复用现有台账读取接口。
- **预期收益**：不打开会话即可在侧栏感知项目状态，与现有"右侧进度 dock"形成双入口。
- **成本/风险**：低-中（客户端注册 + locale + 宿主只读接口）；风险是这些插槽属 0.4.0 新增/调整，接口稳定性待核实（V4），建议以"只读徽标"这类浅接入先行。
- **判断**：收益明确、成本可控，建议列入下一轮迭代评估。

**C. `ctx.uiWorkspace.openSession` / `openWorkspace`（会话导航服务）**
- **能力**：客户端服务可同步打开指定会话/工作区空白会话，无需自行拼导航。
- **本项目场景**：任务详情页的"在会话中打开"按钮，从任务直达关联会话对话。
- **接入方式**：客户端注入 `uiWorkspace` 服务后调用 `openSession(sessionId)`。
- **预期收益**：减少"找会话"的手工步骤，任务→会话链路更顺。
- **成本/风险**：低；风险低（服务已存在且文档明确）。
- **判断**：小改动、直接收益，可随手做。

### 3.2 低相关 / 暂不适用（说明原因）

| 能力 | 结论 | 原因 |
|---|---|---|
| 工作区多目录 | 低相关 | 本项目 `resolveProjectRoot` 基于 cwd + 自有 SQLite 项目表解析（`lib/project.js`），不读 `Workspace.path`（该属性已移除），多目录工作区不影响其解析；无需改动 |
| 辅助模型配置 | 不适用（项目侧） | 插件自身不调用 LLM；profile 层已配置 `auxiliary-model` 行（已确认），无需项目动作 |
| CUA 键鼠改进 / 暂停状态 | 不适用 | 插件无 GUI 自动化需求 |
| Thread-as-Chat（IM 渠道） | 不适用 | 插件不涉及 IM 渠道 |
| LiveShare PTC 分享 / 图片上传 | 不适用 | 插件无实时共享需求 |
| Windows ARM64 / Linux 终端命令 | 不适用 | 插件无桌面打包/安装器逻辑 |
| TypeScript 7.1 默认编译器 | 不适用 | 插件为纯 JS（`index.js`/`client.js`/`lib/*.js`），无 TS 编译环节 |
| Cordis `Fiber.signal/task()` | 不适用 | 宿主半边的清理走 `ctx.effect` disposer（`index.js` 第 152–163 行），daemon 是独立 Node 进程，未用 Cordis Fiber 异步任务 |
| `agents.create` / `AgentFactory.start` / `agentCarrier` 移除 / 子代理结构化输出移除 / workflow&Ralph 移除 / tool-presentation 移除 | 不适用 | 插件不创建 Agent、不导出/使用这些接口（已全仓 grep 确认无 `agentCarrier`、`AgentLoop.create`、`parentAgentOptionsForDelegation`、workflow/Ralph 工具引用） |
| PTC `scoped-repl` 统一 | 不适用 | 当时 task-mode 预设未配置 PTC 执行模式（`cordis.patch.yml` 无相关字段；该预设已移除） |
| `run_code` 沙箱提权继承 | 不适用 | 插件不使用 run_code |
| 创造模式插件自动启用 | 边际相关 | 项目有技能/插件安装同步流程（历史任务 T-0221），但插件自身不生成插件，自动启用对其无直接作用 |
| `SessionPersistence.capabilities/reserveDeletion` | 不适用 | 插件使用自有 SQLite 主库，不实现 DSH 的 SessionPersistence 接口 |

---

## 4. 结论

### 已确认
1. 当前运行版本确为 **0.4.0-rc.1**（写法为 `rc.1`），官方 Release 存在且为预发布；紧邻上一版是 0.4.0-alpha.3，官方 notes 基线是 v0.3.0-rc.5。
2. 主要变更（新增/变更/废弃/修复）以官方 release notes 为准，已完整摘录于第 1 节；破坏性接口变更集中在 Agent 创建、Cordis 键名与监听选项、PTC 执行模式、Forge 拆分、workspace/schedule 存储 v3、子代理输出协议、workflow/Ralph 移除等。
3. 对本项目（dsh-project-task）：**宿主半边已在 0.4.0-rc.1 实际运行**（活性文件佐证），插件声明的 `engines.dsh >=0.1.5-rc.2` 覆盖该版本；代码未触碰任何已确认的破坏性 API（Cordis 点键、布尔 prepend、timer 注入、agentCarrier 等均已核对无匹配）。
4. 当前 profile 的两处具体状态：`newFilePreview: true` 为陈旧字段（仍可加载、取值失效，建议清理）；模型走 `qwen4-local` 私有路由，不受 pi-ai 1.11.0 目录变更影响。
5. 升级回退风险真实存在：workspace/schedule 存储 v3 会被旧版本拒绝，升级前应备份 `storages/workspace.json` 与 `schedule.json`。

### 建议进一步验证
1. 客户端半边（任务视图、设置页、进度 dock）在 rc.1 下的完整渲染实测（V2）。
2. `ctx.sessionSearch` 在桌面 profile 的可用性与返回结构，决定"会话全文搜索"接入方案（V3/A）。
3. 侧栏工作区新插槽的接口稳定性，决定徽标/菜单接入深度（V4/B）。
4. 压缩新默认值对长会话任务的实际行为，观察几轮真实会话（V3）。
5. 未修复 bug 清单：官方无公开 issue 跟踪器，无法核实（V1）；如需，只能等 0.4.0 正式版发布说明或社区反馈。

### 一句话建议
0.4.0-rc.1 对本项目**可直接使用**（宿主已验证运行、无破坏性 API 触碰）；若要跟进其新能力，优先评估 **C（会话导航，低成本）** 与 **B（侧栏任务徽标，中低成本）**，**A（会话全文搜索）** 待核实索引可用性后再定；升级/回退前务必备份 workspace 与 schedule 存储。