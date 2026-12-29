# 下一版本规划：本地 MCP 双传输 + 新精简 CLI，彻底移除 skills 与旧 CLI

> 状态：规划草案 v8（已收敛：MCP 服务只提供项目任务管理能力，DSH 插件编排/代理功能保留但不通过 MCP 对外暴露；旧 CLI 全部移除、保留新精简任务管理 CLI；**skills 彻底移除、不恢复；后续如需要 skills 将重新编写，不沿用旧技能内容**；**除自动 Git 探测外，Git 其余功能连同代码/配置/页面/数据/测试全部移除**；MCP 同时支持 stdio 与 streamable-http 且运行时自动启用本地 HTTP，配置读取由 MCP 内部负责；会话/身份参数只作参考、不作严格流程约束）。
> 暂定版本号：`v0.5.0`（版本号与发布节奏待确认；当前版本记录最新为 v0.4.1）。
> 规划日期：2026-12-29。
> 事实基线：本仓库当前实现与 `docs/versions/` 版本记录；本机安装的 DSH 0.4.0-rc.1 中 `dsh-mcp-client` / `dsh-mcp-resources` / `dsh-mcp-manager` 的 README 与包信息。其他 DSH 版本差异待确认。
>
> **实施后记（2026-12-30，T-0497）**：SuperAgent 已整体移除（设置页、`leader-policy.json` 字段与保存/迁移逻辑、任务模式提示词、派工台账、旧 CLI handler/schema、专项测试和 `docs/SUPERAGENT.md`）。下文凡写“保留 SuperAgent / 多主会话派工 / 派工与回退”的段落均为规划时口径，已不再生效；当前任务模式只保留单负责人、子代理、policy/limits 等通用能力。

## 0. 已确认方向与结论摘要

已确认：

- **彻底移除 skills（不恢复）**：删除 `skill/project-task-board`、`skill/boss-communication` 及任何 skill 安装/加载入口，不再以旧技能内容/旧目录恢复；后续如需要 skills，将作为全新设计重新编写，不从旧 skill 迁移/恢复。
- **旧版 CLI 全部移除**：现有 27 个顶层命令、131 个动作全部下线，不保留旧命令、旧短命令或隐藏别名；下一版存在的是**新精简 CLI**。
- **保留 MCP + CLI 双入口，但二者只做项目任务管理**：MCP 与新 CLI 共用同一任务管理核心动作和校验；MCP 按业务场景暴露；**编排与代理类能力（subagent/delegation、policy/limits、goal/ask/决策卡、进度自动展示、插件配置与生命周期等）只属于 DSH 插件**，不进入 MCP，也不进入新 CLI。SuperAgent 多主会话派工随后于 T-0497 整体移除。
- **DSH 插件独有能力与项目任务管理接口隔离**：DSH 插件可调用/组合项目任务管理核心，但其编排/代理能力通过 DSH 插件自身的工具/preset/提示词/设置页提供，绝不复用 MCP 工具名或新 CLI 命令；MCP/新 CLI 也不得反向暴露或代理这些编排动作。
- **MCP 同时支持 stdio 与 streamable-http，且 MCP 服务运行时自动启用 HTTP**：不需要单独启动/打开 HTTP；stdio 或插件 Host 的 MCP 服务一运行，本地 HTTP 端点随即可用；端口、路径、监听地址、token 等细节仍由插件配置统一管理。
- **MCP 与 HTTP 默认本地运行**：stdio 是进程内标准输入输出；HTTP 只监听 `127.0.0.1`；页面 HTTP 服务同样默认本地回环。
- **MCP 从业务场景设计**：只暴露项目状态、任务、版本、里程碑、老板指令和使用指南；内部实现、运维命令与高级编排不进入默认 MCP 面。
- **DSH 插件功能保留、不通过 MCP 对外暴露**：DSH 插件的编排/代理功能（policy/limits、delegation、task-mode、goal/ask、进度页自动展示等）保留在 DSH 插件自身接口/preset/提示词/设置页；外部 MCP 系统看不到、调不到这些能力。SuperAgent 多主会话派工已随 T-0497 移除。
- **除自动 Git 探测外，Git 功能全量移除**：仅保留自动 Git 探测（如版本/完成证据所需的仓库 hash 等自动读取）；worktree、分支、合并、标签、推送、钩子、分支审计/交付追踪/合并门禁等其余 Git 功能连同相关代码、配置、页面、数据和测试全部移除；Git 用法仅由 DSH 插件提示词引导，不由插件/MCP 代做。
- **无效资源与页面一并移除**：因 Git/旧 CLI/旧 skills 退场而失效的页面、路由、静态资源、设置项、API、文案、导出数据和测试全部删除，不保留死页面/死接口。
- **会话/身份参数只作参考**：MCP/CLI 暴露 `session`/`actor`/`project` 等参数入口，如何传递由外部工具自行决定；这些参数只作参考信息，不作为严格流程约束/强制门禁/租约失败条件（不等于对外授权系统）。
- **配置读取是 MCP 内部功能**：用户/插件设置只负责写入配置；MCP 服务在内部读取、校验、应用配置（监听/端口/路径/token/超时/工具加载等）；不把配置读取、解析或内部配置项暴露为 MCP 工具/资源/外部接口；`ptask mcp serve` 只启动服务，配置由 MCP 内部读取。
- **页面接口继续可用**：保留的任务/进度/详情/设置页面及 HTTP 接口继续兼容，并新增 MCP 配置/状态展示；因 Git 能力退场而无效的页面/视图/路由/静态资源/文案/测试一并删除并同步调整验证矩阵。

目标规模：

| 项目 | 现状 | 目标 |
|---|---|---|
| CLI 顶层命令 | 27（旧版全部移除） | **10（新版：项目任务管理 CLI，不含编排/代理/Git 工具）** |
| CLI 动作 | 131 | **35**（29 个业务动作 + 6 个运维动作） |
| MCP 工具 | — | **6 个**（5 个业务工具 `status`/`task`/`version`/`milestone`/`inbox` + 1 个使用说明兜底 `guide`）；无可选/高级编排工具 |
| MCP 暴露业务动作 | — | **28 个**（`status` 1 + task 13 + version 8 + milestone 3 + inbox 3；`guide` 的 list/read 不计入业务动作） |
| Skills | 2 个技能、约 45.7KB 文档 | **0（彻底移除、不恢复；后续如需要将重新编写）** |
| MCP 传输 | — | **stdio + streamable-http；MCP 服务启动时自动启用本地 HTTP** |

> 规模统计以即将建立的动作注册表为准；实现前用生成器冻结快照，避免文档与代码漂移。

---

## 1. 目标与背景

### 1.1 为什么改

当前代理入口是“skill 文档 + `ptask` CLI”：`project-task-board` 有 SKILL.md 3,393 字符与 11 份 references 40,886 字符，`boss-communication` 1,421 字符；task-mode persona 4,269 字符重复写了大量 CLI 语法。CLI 有 27 个顶层命令、131 个动作，存在顶层短命令与 `task` 域重复、旧迁移、已删除标签/阶段遗留、低频资源/前置/因果链、批量维护、历史流水、运维/破坏性 `admin` 等大量冗余。

同时，CLI 对终端用户、脚本、运维和故障恢复仍有价值，因此不删除 CLI，而是**清空旧 CLI 接口，重建一套精简动作目录**；代理在 DSH 等宿主中使用 MCP，在终端/自动化中使用新 CLI，两者走同一核心。

### 1.2 新版应达到的状态

- **零 skills**：仓库与发布包删除 `skill/`；不再有 `ptask skill`；旧安装链接由升级清理/`doctor --repair` 处理；agent 说明使用 MCP instructions、工具描述和 `ptask://guide/*` resources。**skills 不恢复；后续如重新引入 skills，从零重新编写，不复用旧技能内容与入口。**
- **新 CLI 只有一套公开面**：10 个顶层命令、35 个动作，只做项目任务管理与必要运维；旧 CLI 的名字全部不存在（执行旧命令得到明确的“已移除/请查看迁移映射”错误，而不是静默兼容）。
- **MCP 业务面简单、可预测**：6 个工具、28 个业务动作；输入是业务参数，输出是简短业务摘要/ID/下一步（不含页面链接、插件配置与运维信息）；不暴露内部字段、页面功能、插件功能、编排/代理能力、Git 工具、运维命令、底层文件/索引/端口细节。
- **Git 仅保留自动探测**：仅保留现有自动 Git 探测（版本/完成证据所需的仓库信息读取）；worktree、分支、合并、标签、推送、钩子、分支审计/交付追踪/合并门禁等其余 Git 功能全部移除，相关代码、配置、页面、数据和测试一并删除。Git 用法仅通过 DSH 插件提示词引导 Agent 直接使用，不提供工具、命令、字段、校验或登记接口。
- **双传输默认本地**：MCP 服务运行时自动启用 HTTP；stdio 与 streamable-http 都可用；HTTP 由插件配置管理、默认只绑定回环；页面 HTTP 服务也由插件配置管理、默认本地。
- **页面与 MCP 并行工作**：保留页面接口继续可用；通过 MCP 或新 CLI 的写入，页面刷新即可见；通过页面设置修改的配置由 MCP 内部读取采用。
- **业务数据主体保持兼容**：`docs/ptask/**`、旧全局 SQLite 兼容模式、版本/里程碑/任务编号、版本文档、索引、保留的详情/进度 URL 可继续使用；Git 相关的字段/数据/页面按本轮确认移除，需一次性迁移/清理或读写时剔除旧字段。

### 1.3 非目标

- 不改变任务/版本/里程碑的核心业务模型与存储方式；不把 ledger 改为远程数据库。**本轮例外**：Git 相关字段/数据/页面/配置随 Git 功能退场被移除（自动 Git 探测所需配置除外）。
- 不把 Git 自身能力包装成插件、MCP 或新 CLI 的工具/命令/接口/门禁；仅保留自动 Git 探测，Agent 直接使用 git，插件只在提示词/说明中引导。页面仍是只读页面；MCP 不做 UI 点击操作。
- 不提供公网多租户/远程认证平台；HTTP 只允许本机回环为默认安全边界。
- 不实现 MCP prompts、资源订阅（本机 DSH MCP 客户端明确不支持）。
- 不保留旧 CLI 兼容别名或旧 skills 双轨/旧命令文档；迁移靠映射表和升级说明。旧 skills 不恢复；后续如需要新 skills 另行从零设计。
- 不在本版做动态数据 resources；数据查询走工具，resources 先承载使用指南。

---

## 2. 现状基线（已核实）

| 项目 | 现状 |
|---|---|
| CLI 规模 | 27 个顶层命令、131 个动作；顶层任务短命令 19 个；全局参数 `--root/--by/--json/--no-sweep/--config/--help` |
| 技能内容 | `project-task-board` SKILL 3,393 字符 + 11 份 references 40,886 字符；`boss-communication` 1,421 字符 |
| DSH persona | task-mode persona 4,269 字符；大量 CLI 命令示例与重复规则 |
| 运行依赖 | 当前插件 `dependencies` 为空，Node.js ≥ 24；DSH engines 当前 `>=0.1.5-rc.2` |
| DSH MCP 能力（0.4.0-rc.1） | `dsh-mcp-client`：stdio / streamable-http、工具名 `mcp__<serverName>__<rawName>`、服务器 instructions 进入系统提示、工具调用超时默认 60s、可按需加载工具、自动重连；`dsh-mcp-resources`：显式读取资源，不支持订阅；`dsh-mcp-manager`：插件可通过 `ctx.mcpManager.register(name, entry)` 在插件生命周期内注册服务 |
| DSH MCP 已知限制 | prompt templates 不支持；资源订阅不支持；服务器 instructions 默认上限 32,768 UTF-8 字节；stdio 启动先探测再启动服务进程；`toolLoading: on-demand` 加载出的工具不受 tool restrictions 过滤 |
| DSH 0.4.0-rc.1 MCP 包 | 客户端依赖 `@modelcontextprotocol/client@2.2.0` / `core@2.2.0`，README 注明协议 2026-07-28 优先、兼容旧版；cua 包另带 `@modelcontextprotocol/server@2.2.0` |
| 现状入口 | `index.js` 注释明确“Model-facing tools are intentionally absent”；代理能力依赖 CLI + skill；`cordis.patch.yml` 的 task-mode persona 直接引用 `ptask ...` 与 references |
| 关键限制 | DSH MCP 桥只把 `tools/call` 的 name + arguments 传给服务；**不转发 `DSH_SESSION_ID`、Agent id、当前会话 cwd/项目根**。`PTASK_SESSION`/`--root` 不能理解为 MCP 进程环境自动存在 |

---

## 3. CLI 清理：保留与删除清单

### 3.1 精简与重建原则

1. **先删能力，再合并接口**：删除低频/历史遗留/破坏性/重复能力，再把常用能力按领域合并成动作；不是把 131 个动作改名后塞进 MCP。
2. **一个能力只有一个入口**：删除顶层短命令与 `task` 域重复；CLI 统一为 `ptask <领域> <动作>`；MCP 工具名与领域同名。
3. **新 CLI 是纯新面**：旧 CLI 的 27 个顶层命令/131 个动作全部移除，不保留旧别名；名称相同的新动作也按新动作目录重新实现和测试。
4. **运维与业务分层**：`init/doctor/migrate/backup/mcp serve` 属于运维 CLI，不进入 MCP 默认工具面；MCP 只暴露业务场景。
5. **规则不丢**：版本号用户确认、里程碑创建硬门槛、证据/合并/发布门禁、会话锁、需求池、旧库兼容、索引一致性全部保留，且由 CLI 与 MCP 共用。

### 3.2 新 CLI 保留清单（10 个顶层命令、35 个动作）

#### A. 业务命令（29 个动作；其中 28 个为 MCP 默认业务动作，heartbeat 1 仅 CLI/内部）

| 新 CLI | 动作 | 用途 |
|---|---|---|
| `ptask status` | 无子动作 | 只读项目总览：whoami、当前版本、就绪任务摘要、closeout、未读 inbox；`--closeout` 输出收口门禁，`--sessions` 输出任务会话占用摘要，`--links` 返回进度/详情链接（页面辅助，仅 CLI） |
| `ptask task` | `list`（含 `--ready`）、`show`（含 `--link`）、`create`、`update`、`start`（含 `--takeover`）、`complete`、`block`、`unblock`、`release`、`handoff`、`reopen`、`note`、`dependency`、`heartbeat` | 14 个；任务全生命周期（原 create/start/done/block/release/handoff/note/ping 等合并） |
| `ptask version` | `suggest`、`create`、`list`、`update`、`note`、`notes`、`compile`、`release` | 8 个；版本管理（`get` 并入 `list/notes`，状态/归档并入 `update`，`delete`/`prompt` 移除） |
| `ptask milestone` | `create`、`list`、`update` | 3 个；里程碑创建/查看/目标与验收更新（`get` 并入 `list`，`delete/dep` 移除；依赖通过 `update --blocked-by`） |
| `ptask inbox` | `list`、`ack`、`done` | 3 个；老板指令读取与回执 |

#### B. 运维命令（6 个动作；仅 CLI，不进入 MCP）

| 新 CLI | 动作 | 用途 |
|---|---|---|
| `ptask init` | 无子动作 | 初始化项目/旧项目基础信息 |
| `ptask doctor` | 无子动作（`--repair` 可选） | 检查项目/索引/旧 skill 链接/MCP 与 HTTP 配置；`--repair` 做安全修复（索引重建校验、清理旧技能链接、重建服务登记） |
| `ptask migrate` | 无子动作（`--dry-run`/`--force`） | 自动识别旧全局 SQLite/旧 schema，迁移到文件账本；不再暴露 5 个子命令 |
| `ptask backup` | `export`、`import` | 整项目备份导出/导入（替代 `admin backup-export/import`） |
| `ptask mcp` | `serve` | 只启动 MCP 服务；传输/端口/路径/鉴权等由 MCP 内部读取服务级配置并自动启用 HTTP；不通过 CLI 参数暴露配置细节 |

> 新 CLI：5 个业务命令 + 5 个运维命令 = **10 个顶层命令**；业务动作 29 + 运维动作 6 = **35 个动作**。其中 MCP 默认业务动作 28 个；`heartbeat` 1 不进入 MCP（仅 CLI 便利动作，不是强制租约/流程约束）；`guide` 是 MCP 特有的使用说明兜底工具（不属于业务动作）。`policy` 与一切通用编排/代理能力不属于新 CLI 或 MCP：功能保留在 DSH 插件自身接口，不通过 MCP 对外暴露（见 §3.2C/§4.1）；`superagent` 已整体移除（T-0497）。Git 除自动探测外全部移除（代码/配置/页面/数据/测试）；Agent 直接使用 git，插件仅以提示词引导。

#### C. DSH 插件独有（既不进新 CLI，也不进 MCP）

以下属于编排/代理与插件宿主能力，由 DSH 插件自己的工具/preset/提示词/设置页提供，接口和边界不得与项目任务管理 CLI/MCP 混用：

- task-mode preset/persona、会话项目上下文注入（含子代理）；
- subagent/delegation 委派与主代理交付；
- policy/profiles/levels、`limits`、授权与请示规则；
- goal 集成、ask-user 决策卡/阻塞请示、进度页自动展开/详情链接与页面交互；
- 插件设置、MCP/HTTP 服务配置/启停/状态、安装卸载、技能清理、daemon/索引等插件宿主运维；
- **Git 使用提示词（非工具）**：在 task-mode persona/提示词中引导 Agent 直接使用 git worktree、分支、合并、标签、推送等；不提供对应工具、命令、字段、门禁或审计接口。Git 相关代码/配置/页面/数据/测试除自动探测外全部移除。

**这些 DSH 插件能力全部保留，只是不通过 MCP 对外暴露**：插件内部可以调用项目任务管理核心来登记/读取任务事实，但对外提供的编排工具、提示词与设置接口由 DSH 插件自身定义；MCP 服务与新 CLI 不得暴露这些编排能力，也不得把插件配置/状态塞进任务管理接口。外部 MCP 客户端只能看到项目任务管理工具。

### 3.3 删除清单（旧 CLI 全部移除）

以下为旧 CLI 的 27 个顶层命令/131 个动作处置；**旧命令一律不保留兼容别名**。重名的新命令（如 `version create`）是新接口，语义按 §3.2 重新约定。

| 旧命令/动作 | 处置 | 说明 |
|---|---|---|
| 顶层任务短命令 19 个（`ready/show/get/start/takeover/done/block/unblock/reopen/release/handoff/create/update/list/status/suggest/dep/create-batch/sync-parents`） | **删除** | 合并到新 `ptask task <action>` 与新 `ptask status`；`suggest` 并入 `status`，`ready` 变为 `task list --ready` |
| `task` 域（19 个动作，与短命令重复） | **删除/重建** | 新 `ptask task` 仅保留 §3.2 的 14 个动作；`create-batch`、`sync-parents` 不再公开 |
| `note`（5） | **删除** | 并入 `ptask task note` 的 kind 参数（decision/progress/goal/loop） |
| `session`（2） | **删除** | 会话字段并入 `status`/`task show`；不再单独提供会话管理命令 |
| `ping`（1） | **删除** | 并入 `task heartbeat` |
| `closeout`（1） | **删除** | 并入 `status --closeout` |
| `version` 的 `get/activate/archive/delete/prompt`（5） | **删除/合并** | 新 `version` 8 个动作；版本归档用 `update --status archived`，删除与提示词管理不再公开 |
| `milestone` 的 `get/delete/dep`（3） | **删除/合并** | 新 `milestone` 3 个动作；依赖用 `update --blocked-by` |
| `res`（4） | **删除** | 资源/资料治理不再公开；旧数据只读保留（见 §6） |
| `pre`（4） | **删除** | 前置条件不再公开；保留任务依赖 `dependency` 的常用门禁 |
| `cause`（4） | **删除** | 因果链分析不再公开 |
| `git`（3） | **删除** | 仅保留自动 Git 探测（版本/证据等内部读取）；其余 Git 功能（link/hook/sync 等）全部移除，不作为新 CLI/MCP/插件工具或接口 |
| `admin`（17） | **大部删除** | `backup-export/import` → 新 `backup export/import`；`check` → `doctor`；`archive/unarchive` → 新 `task update --archived`（建议）；其余删除：`delete/purge`、`archive-batch`、`claim-batch/release-batch/reclaim-stale`、`timeline-clear/history-prune`、`people/repair-people`、`export/templates/import-file` |
| `detail`（6） | **删除/合并** | `link` 并入 `status --links` / `task show --link`；服务自动预热、登记与检查归 `doctor`/内部实现；不再公开 `serve/projects/check/remove` |
| `progress`（1） | **删除** | `progress link` 并入 `status --links` |
| `timeline`（1） | **删除** | 文件账本无历史流水；旧库历史仅升级前备份保留 |
| `schema`（1） | **删除** | MCP `tools/list`/动作目录替代；仅维护者内部使用 |
| `migrate` 的 5 个子命令 | **删除/合并** | 收敛为新 `ptask migrate` 自动识别；旧库不导出历史 |
| `index`（7） | **删除/合并** | `status/verify` 进 `doctor` 摘要；`rebuild/sync/reconcile/watch` 自动或 `doctor --repair` |
| `doctor`（1） | **重建** | 新 `ptask doctor` 保留并扩展 `--repair` |
| `skill`（3） | **彻底删除** | skills 彻底移除、不恢复；后续如需要 skills 将重新编写；旧链接由 `doctor --repair`/升级步骤清理 |
| `init`（1） | **重建** | 保留为新 `ptask init` |
| `whoami`（1） | **删除/合并** | 并入 `status` |
| `daemon`（4） | **删除** | 常驻 worker 继续内部存在/自动管理；`PTASK_DAEMON=0` 仍可直跑，`doctor` 显示状态并修复 |
| `worktree`（5） | **删除** | worktree 属于 Git 自身能力；连同相关代码/配置/页面/数据/测试全部移除，不由插件/MCP/新 CLI 登记/校验；仅提示词引导 Agent 直接使用 git |
| `policy`（5） | **移除旧 CLI/MCP 入口；功能保留在 DSH 插件** | 授权档位、limits、profiles 属于 DSH 插件编排/代理能力，不再属于新 CLI 或 MCP；由 DSH 插件自身 preset/设置/上下文保留，不对外部 MCP 暴露 |
| `superagent`（7） | **移除旧 CLI/MCP 入口；能力已整体移除（T-0497）** | 设置项、策略字段、提示词、派工台账、handler/schema 与专项测试全部删除；不再提供 SuperAgent 多主会话派工 |
| `backup`（新） | 新增 | 对应旧 `admin backup-export/import` |
| `mcp`（新） | 新增 | MCP 服务启动入口 |

> 被删能力在详情页/导出/旧数据中的字段不自动删除；见 §6 兼容说明。若用户需要其中某项，应在发布前显式加回并重新计算动作数，而不是留一个隐藏旧命令。

### 3.4 旧 CLI → 新 CLI 迁移映射（脚本用）

| 旧调用（示例） | 新调用 |
|---|---|
| `ptask start T-0007` | `ptask task start T-0007` |
| `ptask done T-0007 --evidence "..." --version ...` | `ptask task complete T-0007 --evidence "..." --version ...` |
| `ptask note progress T-0007 "..."` | `ptask task note T-0007 --kind progress "..."` |
| `ptask ready --limit 3` | `ptask task list --ready --limit 3` |
| `ptask progress link --markdown` | `ptask status --links --markdown` |
| `ptask detail link T-0007 --markdown` | `ptask task show T-0007 --link --markdown` |
| `ptask version note ...` | `ptask version note ...`（新动作目录同形，参数按新 schema） |
| `ptask admin backup-export --json` | `ptask backup export --json` |
| `ptask admin backup-import file` | `ptask backup import file` |
| `ptask migrate files --dry-run` | `ptask migrate --dry-run` |
| `ptask index rebuild` / `verify` | `ptask doctor --repair` / `ptask doctor` |
| `ptask skill install/remove` | 移除；旧链接由 `ptask doctor --repair` 清理 |
| `ptask admin delete/purge`、`timeline`、`res/pre/cause`、`git` | 无直接替代；确认下线或按 D1 确认；Git 能力不得加回为插件/MCP/CLI 工具，只能由 Agent 直接使用 git |
| `ptask policy ...` | 不在新 CLI/MCP 中；授权档位保留在 DSH 插件设置与插件侧接口（仅供 DSH 内部/用户，不通过 MCP 对外暴露） |
| `ptask superagent ...` | 已移除；不再支持 SuperAgent 多主会话派工 |
| `ptask worktree ...`、`ptask git ...` | 无替代工具；相关 Git 功能全移除（仅自动 Git 探测保留），由 Agent 直接使用 git，插件仅提示词引导 |

---

## 4. MCP 业务场景设计

### 4.1 边界原则：只暴露 agent 实际使用的业务能力

MCP 是给 agent 执行任务用的协议面，不是页面、插件或运维的管理面。能力边界如下：

| 类别 | 内容 | 是否进入 MCP | 承载方式 |
|---|---|---|---|
| Agent 核心项目任务管理业务 | 任务管理、版本管理、里程碑管理、老板指令、使用指南 | **是（6 工具 / 28 业务动作）** | MCP tools + `ptask://guide/*` |
| DSH 插件编排与代理能力（独有，**保留**；SuperAgent 除外） | subagent/delegation；task-mode preset/persona；policy/profiles/limits/授权；goal 集成、ask-user/决策卡/阻塞请示；进度页自动展开/详情链接/页面交互；会话/项目上下文注入（含子代理）；插件设置、MCP/HTTP 服务配置/生命周期。SuperAgent 多主会话派工已于 T-0497 移除 | **否** | **DSH 插件自身接口**（插件工具/preset/提示词/设置页/宿主服务）；**功能保留，仅供 DSH 内部/用户使用，不向外部 MCP 暴露**；不进入新 CLI，不与项目任务管理接口混用 |
| Git 功能（除自动探测外全部移除） | 自动 Git 探测（版本/完成证据内部读取）保留；worktree、分支、合并、标签、推送、钩子、分支审计、交付追踪等全部移除 | **否（且不作为插件/MCP/CLI 工具或接口）** | 仅自动探测内部保留；代码/配置/页面/数据/测试全部清理；Agent 直接使用 git，插件只在 task-mode 提示词中引导用法 |
| 页面功能 | 任务页、进度页、详情页、设置页的视图/筛选/排序/图表、详情/进度/总览链接、`/api/dsh-project-task/*`、`/progress`、`/api/progress`、`/api/detail`、`/api/structure` 等页面 HTTP 接口 | **否** | 页面/插件 HTTP 层；继续独立可用并单独验证 |
| 插件基础设施 | 插件设置、MCP/HTTP 服务配置/启停/状态、安装/启用/卸载、daemon、技能清理、MCP 配置展示 | **否** | DSH 插件设置页/宿主、新 CLI 运维命令 |
| 运维/数据维护 | `init`、`doctor`、`migrate`、`backup`、`mcp serve`、`index`、`daemon`、旧数据处理 | **否** | 新 CLI 运维命令 / 内部自动机制 |
| 内部实现 | 锁、索引/热库同步、数据库/文件路径、原始状态字段、堆栈、MCP 内部配置读取/解析 | **否** | 服务内部自动处理；MCP 只返回业务摘要；session/actor/project 仅参考参数 |

补充边界：

- **页面链接不进入 MCP**：`status`/`task show` 不返回进度页/详情页 URL；用户可见链接由保留的页面/插件运行环境或新 CLI 的页面辅助能力负责。MCP 只返回任务编号、业务状态与下一步。
- **编排/代理与 policy/limits 不进入 MCP（也不进入新 CLI），但 DSH 插件功能保留**：subagent/delegation、task-mode preset/persona、授权档位/limits、goal/ask/决策卡等保留在 DSH 插件自身接口与上下文注入中（SuperAgent 已随 T-0497 移除）；不提供 MCP 工具/资源，不在 MCP `status` 回传，也不作为新 CLI 命令；不向外部 MCP 系统暴露。插件不能把编排接口伪装成任务管理工具，MCP/CLI 也不能反向代理编排动作。
- **Git 除自动探测外全部移除**：仅保留自动 Git 探测（版本/完成证据所需仓库信息内部读取，保留 `version.auto`/`version.require`/`version.gitDir` 等自动探测相关配置）；worktree、分支、合并、标签、推送、钩子、分支审计、交付追踪、`git link/hook/sync`、worktree/merge 登记与门禁等全部移除，且**相关代码、配置、页面、数据字段、路由、静态资源和测试一并删除**，不做只读兼容页面。仅 DSH 插件提示词中保留 Git 用法引导文本，不提供工具/命令/接口/门禁。
- **会话/身份参数只作参考，不作严格约束**：MCP/CLI 提供可选的 `session`/`actor`/`project` 参数入口（`DSH_SESSION_ID` 可由外部工具自行决定如何传入/映射），服务端仅记录/参考，不因缺失或不一致拒绝流程，不设置强制会话租约/TTL/身份校验门禁。`heartbeat` 不作为 MCP 工具暴露；新 CLI 仍可保留 `task heartbeat` 作为便利动作，但不是强制流程约束。
- **页面/插件验证独立**：保留页面接口可用性不等于 MCP 能力；无效页面/视图/路由/资源随 Git/旧入口退场删除，MCP 验证与保留页面验证分别进行（验证矩阵见 §6）。

设计原则：

- **业务场景优先**：工具按“项目现状、任务管理、版本管理、里程碑管理、老板指令、使用指南”组织；不给模型看运维命令、内部表结构、索引同步、文件路径、锁实现细节。
- **复杂度外收内藏**：MCP 只公开动作、业务参数、必要前置条件、结果摘要和下一步；内部 flags（`--force/--json/--no-sweep/--config/...`）、退出码、状态机实现字段、错误堆栈不出现在工具入参/默认输出中。保留稳定的业务错误语义（如 `NOT_FOUND/CONFLICT/INVALID/NOT_READY/SESSION_HELD`）供自动化判断，但不要求模型解析 CLI 文本。
- **同一核心**：MCP 与 CLI 调用同一动作目录；不允许 MCP 单独一套业务规则，也不允许 MCP 绕过锁、证据、发布、版本号确认等门禁。
- **安全边界**：MCP 不提供强制绕过（`force`）、不提供破坏性维护动作；需要运维强制操作时走新 CLI（并需用户明确授权）。工具调用本身不等于用户批准；涉及发布/删除/扩范围等仍按原规则请示用户。

### 4.2 MCP 工具面：默认 6 个工具、28 个业务动作

| MCP 工具 | 业务定位 | 动作 | 默认可见 |
|---|---|---|---|
| `status` | 我现在该做什么 | 无子动作（只读任务上下文：当前版本、就绪任务摘要、进行中/阻塞摘要、closeout 状态、未读 inbox 计数；不含 whoami、policy/limits、页面链接、健康检查） | P0 |
| `task` | 任务管理与生命周期 | `list`、`show`、`create`、`update`、`start`、`complete`、`block`、`unblock`、`release`、`handoff`、`reopen`、`note`、`dependency`（13；`heartbeat` 不暴露；`session/actor/project` 仅作参考参数） | P0 |
| `version` | 版本规划、说明、发版 | `suggest`、`create`、`list`、`update`、`note`、`notes`、`compile`、`release`（8） | P0 |
| `milestone` | 里程碑创建、目标、验收 | `create`、`list`、`update`（3；验收通过 `update --status done --evidence ...`） | P0 |
| `inbox` | 老板指令读取与回执 | `list`、`ack`、`done`（3） | P0 |
| `guide` | 使用方法与规则说明 | `list`、`read`（按主题读取 `ptask://guide/<topic>` 的兜底；它属于 agent 使用说明，不是页面/插件功能，也不计入 28 个业务动作；默认工具数 = 5 个业务工具 + 1 个 `guide`） | P0 |

**明确不进入 MCP（也不进入新 CLI 的编排面）**：

- **DSH 插件编排/代理能力（保留在 DSH 插件，不向外部 MCP 暴露；SuperAgent 已移除）**：subagent/delegation、task-mode preset/persona、policy/profiles/limits/授权、goal/ask/决策卡/阻塞请示、会话/项目上下文编排、进度页自动展开与页面交互、插件设置与 MCP/HTTP 生命周期、daemon/安装卸载等；
- **Git 功能（除自动探测外全部移除）**：worktree、分支、合并、标签、推送、钩子、分支审计、worktree 登记/合并登记/清理登记、交付追踪等；不提供工具/命令/接口/页面/数据/测试，仅提示词引导 Agent 直接用 git；自动 Git 探测保留在内部；
- 页面/视图/链接：保留任务页、进度页、详情页、设置页及其有效视图/链接/HTTP 接口；移除因 Git/旧入口退场而无效的页面/视图/路由/静态资源；
- 插件功能：插件设置、MCP/HTTP 配置与启停/状态、安装/卸载、daemon、索引/热库、doctor/migrate/backup、skill 清理；配置读取/校验由 MCP 内部完成，不作为 MCP 工具/资源暴露；
- `policy`（由 DSH 插件上下文提供权限和 limits）、`heartbeat`（不暴露 MCP；仅 CLI 便利动作，不是流程强制约束）；
- 全部运维命令（`init/doctor/migrate/backup/mcp serve`）与强制/破坏性动作（`force`、`delete/purge` 等）。

> 任务 `complete` 只保留业务证据、发布/部署版本等任务管理门禁（自动 Git 探测仍可用于版本/证据读取）；不再基于 worktree/分支登记执行 Git 合并门禁，相关 Git 数据/配置/页面/测试全部移除。Agent 自行使用 git 完成 worktree/分支/合并，并在证据中写清真实交付结果与验证。

### 4.3 业务场景与调用覆盖（仅 MCP 范围）

| 业务场景 | MCP 调用（示例） | 结果/约束 |
|---|---|---|
| 接班/开始工作 | `status` → `task list --ready` → `task show` / `task start` | 返回当前版本、下一步、未读 inbox、阻塞摘要；`start` 仍检查就绪/锁；不返回页面链接/权限配置 |
| 任务推进与写回 | `task note`（progress/decision/loop/goal）；长任务无需调用心跳 | 只接受业务文本与 kind；不接受内部字段；进度必须写清状态/结果/下一步或卡点；session/actor/project 仅作参考，不构成强制租约/流程约束 |
| 被卡与交接 | `task block --reason ... --waitingOn ...` → `task unblock` / `task release` / `task handoff` | 阻塞原因必填；交接内容进入下次开工上下文；不自动解除阻塞 |
| 完成任务 | `task complete <id> --evidence ... --version ...` | 保留证据门禁、发布/部署版本要求；不再依赖 worktree/分支登记；证据为空/不合规返回 `INVALID` 类错误；不提供 MCP 强制绕过 |
| 需求池与迭代认领 | `task create --title ...`（默认需求池）→ `task update --milestone ...` | 需求池不归属版本、不计入版本进度 |
| 版本规划与发版 | `version suggest` → `version create`（用户确认版本号后）→ `version update` → `version note` / `notes` / `compile` → `version release` | 版本号必须用户确认；`--description` 必填；发布不执行 npm publish；缺文档只提示 |
| 里程碑创建与验收 | `milestone create`（`--description`/`--deliverable` 必填、`--criteria` 建议）→ `milestone list` → `milestone update`（目标/验收证据） | 保留三问/查重规则与验收证据；不自动创建空里程碑 |
| 老板指令 | `inbox list` → `inbox ack` / `done` | 指令来自项目 `BOSS-INBOX.md`；处理后回执并可绑定任务 |
| 了解用法 | `guide list` → `guide read <topic>` 或直接读取 `ptask://guide/<topic>` | 长规则按需读，不进入首轮工具描述 |
### 4.4 MCP 输入/输出抽象约定

- **输入**：只使用业务字段（如 `id`、`title`、`milestone`、`priority`、`evidence`、`version`、`reason`、`waitingOn`、`owner`、`reviewOn`、`status`、`blockedBy`、`kind`、`text`、`project`、`session`、`actor` 等）；不暴露 `force`、`allowEmptyEvidence`、`noSweep`、`json`、`config`、`root`、页面链接/进度视图/设置/运维等参数。`project` 用作业务项目定位，`session`/`actor` 仅作参考信息，均不作为严格流程约束或授权凭证（见 §5.4）。危险与运维动作不在 MCP 暴露；仍保留的业务约束通过工具描述和错误消息说明。
- **输出**：统一 `{ ok, summary, data?, nextStep? }`；失败 `{ ok:false, error:{ code, message, hint? } }` + MCP `isError`。不返回页面 URL/进度页/详情页链接、插件配置/服务状态、文件路径、索引/热库细节、原始 JSON 快照、堆栈、环境变量；`show` 才返回必要业务详情；长文本有界截断并给后续读取方式。`code` 保留稳定业务语义供自动化处理。
- **工具描述**：只写“何时用、动作是什么、必要参数/限制、返回什么”；长规则放 `ptask://guide/*`；工具描述不重复整篇 references。`guide` 与 resources 同源，避免两套文档。
- **默认上下文**：MCP 服务/插件配置提供项目默认值、操作者默认值与会话默认值；调用方可显式传 `project`、`session`、`actor`（见 §5.4）。DSH 插件在每会话 systemPrompt context 注入当前项目标识与根路径，模型调用 MCP 时可传递；参数如何传入由外部工具自行决定，服务端只记录/参考。policy/limits 等插件策略由 DSH 插件上下文注入，不作为 MCP 字段，也不当作服务端授权。
- **MCP 不提供**：MCP prompts、资源订阅、动态数据 resources、页面/插件/编排/代理/运维动作、强制绕过、内部调试字段、配置读取/解析接口。`guide` 只承载项目任务管理的使用说明；DSH 插件编排/代理规则（task-mode、delegation、policy、请示决策卡等）由插件自身维护，不进入 `ptask://guide/*`。`guide` 是 resources 不可用宿主的兜底。

---

## 5. 接口、传输与插件配置

### 5.1 传输（均为一等本地服务）

- **stdio**：宿主按需启动 `ptask mcp serve`（或插件用 Node 可执行文件启动 bin），由 MCP 服务内部决定传输配置；JSON-RPC over stdio，无端口/网络暴露。DSH `mcp-client` 会先探测再启动服务进程；启动时间需实测。**不通过 CLI 参数暴露传输/端口/配置细节**，配置读取由 MCP 内部完成。
- **自动启用 HTTP**：MCP 服务运行（插件 Host 启动、stdio 进程被宿主拉起、或 `ptask mcp serve` 运维启动）时**自动启用本地 HTTP 端点**，默认仅 `127.0.0.1`、端点默认 `/mcp`；不提供独立的“仅 stdio / 关闭 HTTP”开关。HTTP 端点的生命周期跟随 MCP 服务：MCP 启动即启动 HTTP，MCP 关闭/卸载即停止 HTTP。DSH 通过插件配置 `mcp.dshTransport` 选择注册 stdio 或 `transport: streamable-http` + `url`；其他宿主可使用该 HTTP 地址或 stdio。
- **单实例与端口**：MCP 服务（含其自动启用的 HTTP 端点）按本机用户单实例管理，插件 Host 为默认唯一 owner；独立 CLI `ptask mcp serve` 作为非 DSH/运维入口，启动时用本机单实例锁探测并复用同用户已有健康服务，不重复绑定端口。端口被其他程序占用时按 MCP 内部配置策略回退并记录实际端口；**实际监听地址必须回写插件状态并用于 DSH 注册 URL**，若端口回退后无法同步更新注册地址，则拒绝启动而不是留下失效 URL。多 DSH 进程/多项目的复用与冲突策略、HTTP owner 归属由原型验证（D5）。
- **默认本地与鉴权**：HTTP 始终回环绑定为默认（stdio 是进程内管道）；非回环绑定是显式 opt-in，**必须同时配置允许远程的开关和非空 Bearer token，缺任一拒绝启动**；不允许把 0.0.0.0 作为默认值。HTTP 始终校验 Origin/Host（含 IPv6/跨站 CORS）、Bearer token 以密文保存、日志与错误脱敏；默认端口建议与详情端口 41739 分离（建议 41740，待 D4 确认）。
- **多客户端/多会话**：stdio 每宿主一个连接，HTTP 可多连接；不允许把“同一连接/进程”当作同一任务会话或同一项目；`project/session/actor` 仅作参考/定位参数，不构成严格流程约束或授权凭证；缺失或不一致不阻断流程（§5.4）。
- **进程模型**：MCP 服务（以及随它自动启用的 HTTP）默认由插件 Host 托管；stdio 由宿主拉起独立进程或插件进程内提供；独立 CLI 为运维/外部宿主模式。所有写走现有核心、文件/DB 锁与索引更新，不绕过 daemon/worker。最终进程所有权与跨进程复用由原型压测与锁测试决定（D5）。

### 5.2 插件配置（MCP 与 HTTP 细节统一管理）

**配置文件读取、解析、校验与生效是 MCP 服务内部功能**：用户通过新版插件设置页写入服务级配置（监听地址/端口/路径、鉴权、超时/重连、工具加载方式等，属于宿主/本机服务级配置，不写入项目的 `docs/ptask/config.json`）；MCP 服务启动/重载时在内部读取并应用这些配置。外部代理、页面 API 或其他宿主不能通过 MCP 工具/资源读取或修改配置内部细节；`ptask mcp serve` 只负责启动 MCP 服务，具体配置由 MCP 内部读取，不接受/不暴露配置细节参数。项目级配置（版本号规则、文档目录等）继续使用现有机制，二者不能混为一份配置。现有详情/页面 HTTP 配置归页面服务，进程所有权仍归现有 detail 服务机制。MCP 服务运行时**自动启用 HTTP**，不提供单独 HTTP 启用开关。建议配置分组（键名/默认值待实现前冻结）：

| 配置组/键（建议） | 默认 | 说明 |
|---|---|---|
| `mcp.enabled` | `true` | 是否启用 MCP 服务；启用时随服务运行自动启用本地 HTTP，关闭时一并停止 HTTP（不影响新 CLI/页面） |
| `mcp.http.host` | `127.0.0.1` | MCP 自动启用的 HTTP 地址；默认回环；非回环需显式 `allowRemote` 且强制 Bearer token，缺一拒绝启动 |
| `mcp.http.port` | 建议 `41740`（待定） | 与页面/详情端口分开；端口占用按策略回退并记录实际端口，实际地址同步到 DSH 注册 |
| `mcp.http.path` | `/mcp` | MCP HTTP 端点路径 |
| `mcp.http.token` | 空（仅回环可用；非回环必填） | Bearer 凭证；以密文保存，不在日志/页面明文回显 |
| `mcp.dshTransport` | `stdio` | DSH 自动注册采用的传输；`stdio` 或 `http`（同 serverName 不重复注册两个，避免工具重复） |
| `mcp.toolLoading` | 待实测（建议默认 `on-demand` 或 `eager` 由预算定） | 仅影响 DSH 注册；按预算/评测选择 |
| `mcp.toolCallTimeoutMs` / `mcp.startupTimeoutMs` | 沿用宿主默认/待定 | 由插件配置传给 DSH mcp 配置；长运维操作不走 MCP |
| `http.enabled` | `true` | 页面只读 HTTP/详情服务开关（保留现有页面能力） |
| `http.host` / `http.port` | `127.0.0.1` / `41739`（现有详情默认） | 页面/详情服务仅本地；兼容现有 `--port`/环境变量/全局配置的读取作为回退（迁移策略待确认） |

- 默认配置下：**MCP 服务启动即自动启用本地 HTTP 端点**（stdio 连接与 HTTP 端点同时可用，不存在仅 stdio 模式）；DSH 插件自动注册选择 `mcp.dshTransport` 指定的一个（默认 stdio），其他宿主可连本地 HTTP 端点。MCP 关闭/插件卸载时自动停止其 HTTP 端点；页面/详情 HTTP 服务继续独立本地运行，事务上不与 MCP HTTP 共用端口。
- 设置页修改配置：保存后由 MCP 内部校验（端口 1024–65535；host 仅回环，非回环必须同时显式开启远程开关并提供非空 token；token 不明文回显）；重载/重启受影响服务并在宿主状态中显示运行/失败状态（不向外部代理暴露配置解析接口）；配置非法时明确报错，不静默回退到危险值。
- 配置优先级（建议，MCP 内部处理）：服务级默认值 < 插件设置/本机持久服务配置 < DSH loader 行配置（如需覆盖）；不再由 CLI/外部环境变量读取或覆盖 MCP 服务配置；项目配置不得覆盖服务级监听/鉴权安全选项；运维诊断只显示健康状态/实际端口，不暴露内部配置读取接口。

### 5.3 页面接口与兼容（不属于 MCP 能力面）

页面接口是插件/页面 HTTP 层的能力，不是 MCP 工具；本版保持其继续可用并单独验证，不将其路由、视图、链接或配置功能暴露给 MCP。

- 保留现有任务页（`/api/dsh-project-task/...`）、进度页（`/progress`、`/api/progress`）、详情页（`/detail`、`/api/detail`、`/api/structure`）、设置页中仍然有效的页面/接口与字段；**因 Git/旧入口退场而无效的页面、视图、路由、静态资源与文案全部删除**（分支页/分支图/交付卡、详情 Git/工作树信息、相关 API/资产/locale/测试），不保留死页面。
- 页面服务配置归页面/详情服务管理；MCP/HTTP 服务端口与页面/详情端口互不抢占；`doctor`/运维状态可报告实际端口与健康状态。
- 页面设置页可提供 MCP 启用状态/配置编辑入口（用户可编辑服务级配置），但配置读取/校验/应用由 MCP 内部完成，不向外部代理暴露配置读取接口；设置页只配置本机服务，不提供远程地址默认值。
- 通过 MCP/新 CLI 的写入与保留页面读取走同一项目数据/核心：写入后刷新页面或下一次轮询即可见；详情/进度链接仍由保留的只读服务生成；无效页面不纳入验证矩阵。

### 5.4 项目、身份与会话参数（只暴露入口，参数只作参考）

- **项目定位**：工具/CLI 提供可选 `project`/`root` 参数入口（以已存在项目解析，缺省用服务/会话上下文或配置默认项目）；找不到返回 `NO_PROJECT`，不猜测/越界。项目参数只用于定位数据，不作为严格权限/身份校验。新 CLI 统一使用 `--project` 与 `--actor`（`--json` 保留作机器输出），**不保留旧 `--root`/`--by` 别名**；参数名最终由 D12 确认。
- **身份与会话**：MCP/CLI 只负责暴露 `actor`、`session`（可承接外部工具传入的 `DSH_SESSION_ID` 或其他标签）参数入口；具体如何生成/传递/是否传由外部工具自行决定。参数只记录/参考，**不作为严格流程约束、强制会话锁、租约失败条件或授权凭证**；缺失或不一致不阻断正常任务流程。现有任务持有/并发写等核心规则不由这些自报参数强化；若需要授权/权限判断，由 DSH 插件自身上下文/宿主策略负责，不通过 MCP 参数强制。
- **心跳/租约**：`heartbeat` 不作为 MCP 工具暴露；新 CLI 的 `task heartbeat` 只是可选便利动作，不构成强制租约/过期门禁。`session` 参数仅作参考记录。
- **不泄露**：工具输出不返回服务器内部路径、端口、token、索引/热库细节或原始状态快照；需要诊断用 `doctor` 或新 CLI（并遵循授权）。

### 5.5 启动开销与文档体积约束

现有约束（`test/cli-startup-cost.test.mjs`、`project-leader-mode.test.mjs`、`doc-contract.test.mjs` 等）需要转型，不能直接删掉：

- 现状硬上限：task-mode persona ≤ 4,300 字符；`SKILL.md` ≤ 3,400；`references/cli.md` ≤ 4,550；`boss-communication` ≤ 1,500、description ≤ 40；技能/persona 还有措辞断言与 CLI 语法断言。
- 新版本对应门禁：MCP server instructions 上限、guide 单篇/总量上限、MCP 6 工具 schema/描述总量、MCP 业务动作快照、CLI 10 命令/35 动作快照、task-mode persona 上限与 MCP 规则断言、实际首轮 token 测量；旧 skill/CLI 文档从发布包移除后不再保留其专门上限，但等价预算必须存在；后续若重新编写新 skills，再为新 skills 设计独立门禁。
- 旧口径：v0.2.0 记录启动估算约 5,554 tokens（基线 15,005，降幅 63%）；**必须在 v0.4.1 上重新测当前基线**，不得拿旧数字代替。
- 建议门槛（待原型实测后定稿）：MCP instructions ≤ 8 KB（DSH 默认上限 32,768 bytes，必须留余量）；单 guide ≤ 6 KB、guide 总量 ≤ 50 KB（按需读取）；6 个工具在 on-demand 下的工具目录 ≤ 2 KB 量级；eager 全量工具定义与首轮上下文不得高于当前 skill+CLI 基线；长规则不进工具描述，参数规则写进 schema；`guide` 与 resources 同源生成校验。

---

## 6. 页面接口与 MCP 验证方式

| 验证面 | 必须验证的内容 | 验证方式/测试 |
|---|---|---|
| 页面/HTTP 接口回归 | **仅保留有效页面**：任务页 API、进度页 `/progress`+`/api/progress`（去掉分支/交付等随 Git 移除的视图）、详情页 `/detail`+`/api/detail`+`/api/structure`（去掉 Git/工作树信息）、设置页保留接口；i18n/响应式不回归；**无效页面/路由/静态资源已删除** | **先按退场清单删除 Git/旧入口相关页面测试及无效视图**；保留并跑有效部分的 `client.test.mjs`、`http-host-half.test.mjs`、`progress-*.test.mjs`、`detail-*.test.mjs`、`i18n-pages.test.mjs`、`browser-progress*.test.mjs`、`browser-detail*.test.mjs`、`browser-theme-default.test.mjs` 等；新增设置页 MCP 配置往返/隐藏 token/删除无效路由测试 |
| 页面与 MCP 数据一致性 | MCP 写入（建项/开工/写回/阻塞/完成/版本/里程碑）后保留页面/接口刷新可见；新 CLI 写入后 MCP 读取可见；页面只读控制仍不提供写入口 | 新 `test/page-mcp-integration.test.mjs`：同一临时项目用 MCP 调用写入，再请求保留的 `/api/progress`、`/api/detail`、`/api/structure` 断言状态/证据/里程碑；真实浏览器 smoke 打开保留的进度/详情页；已删除页面不纳入 |
| MCP stdio 协议 | 握手、instructions、`tools/list`、`guide`、resources 读取（若宿主支持）、错误/超时、取消、重连、并发调用；**工具清单中不得出现 SuperAgent/policy/subagent/delegation 等编排/代理能力，也不得出现 worktree/分支/合并/标签/推送等 Git 工具，也不得暴露配置读取接口**（SuperAgent 已整体移除） | 新 `test/mcp-stdio.test.mjs`：启动 `ptask mcp serve`（传输配置由 MCP 内部读取），官方 SDK/DSH 客户端驱动，覆盖 6 默认工具/28 业务动作的业务流及非法参数；断言工具/资源清单与 DSH 插件独有能力、Git 自身能力隔离；检查 instructions/资源体积 |
| MCP streamable-http 协议与自动启用 | MCP 服务经插件 Host/stdio/独立 CLI 任一入口启动时自动启用本地 HTTP；关闭 MCP/卸载插件同步停止 HTTP；无可单独关闭 HTTP 的态；端点路径、回环绑定、Origin/Host（含 IPv6/非回环拒绝）、token 存储与脱敏、端口被占/回退并更新 DSH 注册 URL、单实例 owner、多 DSH 进程复用/冲突、并发连接、超时、codeStale 重启、配置热重载（配置读取/解析由 MCP 内部） | 新 `test/mcp-http.test.mjs`：分别通过插件 Host、插件拉起的 stdio 服务、`ptask mcp serve` 启动，断言 HTTP 端点自动出现；DSH `dsh-mcp-client`（streamable-http）与独立 HTTP 客户端调用；MCP 关闭/卸载后断言 HTTP 端口释放；占端口/无效配置/重启/鉴权失败/双开冲突用例；确认非回环默认拒绝且非回环必须显式开启+非空 token；确认无外部配置读取接口 |
| CLI 新旧契约 | 新 10 命令/35 动作全部可路由、参数/错误/JSON 结果符合新 schema；旧 CLI 的 131 个动作及旧调用形态（顶层短命令、已删子动作、旧全局参数 `--root/--by`）全部不可用并提示迁移；**同名新命令（如 status/task/version）按新契约有效，不能按顶层名称一刀切断言**；新 CLI 不含 `worktree/git` 命令；**相关旧测试用例按退场清单移除** | 新 `test/cli-actions-contract.test.mjs`：按动作快照逐项 `--help`/dry 调用；对旧动作/旧调用形态快照断言非零且错误包含“已移除/查看迁移映射”；同名新命令按新 schema 正例断言；`--json` envelope 与 MCP 结构 parity；动作快照断言无 Git 工具；检查测试清理矩阵无遗漏旧 Git/skill/CLI 测试 |
| 双入口 parity | 同一业务动作经 MCP、HTTP、新 CLI 执行后：状态/证据/索引一致，错误码语义一致；并发写不丢/不双写 | 新 `test/parity-mcp-cli.test.mjs`：同一临时世界分别走三条路径；并发 start/done/block 与索引更新断言；文件账本与旧全局 SQLite 模式各跑一次 |
| 插件配置与自动注册 | 用户可在插件设置页编辑服务级配置；MCP 内部负责读取/校验/应用（不暴露外部配置读取接口）；DSH 插件按配置自动注册；设置保存后服务重启/端口/状态正确；无 mcpManager 的旧 DSH 有明确降级提示；配置损坏/越权 host 拒绝 | 新 `test/plugin-settings-mcp.test.mjs`/`test/mcp-host-reload.test.mjs` 与 `test/client.test.mjs`；DSH 实机设置页保存后观察实际监听与工具列表；MCP 内部配置文件读取/优先级单测；断言 MCP 工具/资源/外部页面 API 无配置读取入口 |
| DSH 真实会话集成 | task-mode 会话中 MCP 工具发现/调用；进度页自动展开与详情/进度链接（插件/页面侧行为，不由 MCP 返回）；子代理与 goal/policy 等 DSH 插件独有能力保留并正常注入（SuperAgent 已移除）；升级后新工具发现；**真实 DSH 中 MCP 写入后页面轮询能读到** | 新 `test/dsh-mcp-integration.test.mjs`（可复用的桥夹具）+ 手动 DSH 实机清单；DSH 插件独有编排接口（policy/delegation/task-mode）继续跑现有/改写后的插件侧测试，**不经 MCP**（SuperAgent 已移除）；保留 `project-leader-mode` 断言改为插件侧新 persona/MCP 版本 |
| 外部宿主 | 至少一个非 DSH MCP 客户端按通用 stdio 与 HTTP 配置成功调用 6 工具/资源；工具命名/输出/错误可读；session/actor/project 仅作参考输入 | 按 D7 清单在真实宿主（如 Codex/Claude）做配置冒烟，记录配置片段与结果；验证不传/错传参考参数不阻断流程，不涉及 DSH 插件编排能力 |
| 旧入口/迁移 | `skill/` 不再存在于发布包与加载列表；旧 skill 链接被安全清理（不删副本）；旧 CLI 脚本无兼容别名；**除自动 Git 探测外的 Git 代码/配置/页面/数据/测试已删除**；旧项目/旧 SQLite 的保留业务数据可读，MCP/CLI 写入索引一致；回退旧版可读回新数据（Git 字段清理策略按迁移结果） | 新 `test/skills-removed.test.mjs`：扫描包内无 `skill/`、加载目录无旧技能；旧链接/副本夹具测试；升级/回退演练记录；`ptask migrate` 与 `migrate files` 回归；新增 Git 退场扫描（无 branchAudit/worktree/git hook/分支页面/相关测试引用，自动探测保留）；自定义 preset/旧会话引用旧技能与旧 CLI 的扫描断言 |

页面接口与 MCP 是两条独立验收线：页面验证证明页面/HTTP 功能正常（不是 MCP 能力）；MCP 验证证明 agent 业务工具与双传输正常。`MCP 写入→页面可见` 只用于验证同一数据核心，不把页面功能纳入 MCP 工具面。

补充必测用例（按本轮确认口径）：①`session`/`actor`/`project` 参数缺失、错传、不同值均不阻断正常流程（只记录/参考，不作为严格租约或身份约束）；②**MCP/新 CLI 工具/资源/命令清单永远不出现 SuperAgent/policy/subagent/delegation 等编排/代理能力，也不出现 worktree/分支/合并/标签/推送/钩子/分支审计等 Git 工具，也不出现配置读取接口**；③`guide` 与 `ptask://guide/*` 内容一致性（只含任务管理使用说明；Git 用法引导在 DSH 插件提示词中）；④端口被占回退后 DSH 实际连接地址与设置页显示一致、旧 URL 不残留；⑤多项目/多 DSH 进程端口/单实例锁；⑥旧版插件回退读取 v0.5 写入的保留业务数据与热库重建；⑦**DSH 插件独有编排/代理接口（policy、delegation、task-mode、进度页自动展开）保留且与项目任务管理 MCP/新 CLI 分开验收，不通过 MCP 对外暴露**（SuperAgent 已移除，仅保留“不得出现”的边界断言）；⑧Git 相关代码/配置/页面/数据/测试退场扫描通过，仅自动 Git 探测保留；⑨无效页面/路由/静态资源/文档/预设旧引用已删除，相关旧测试已移除，无 CI 残留引用。

验证命令统一纳入 CI；涉及真实浏览器/DSH/外部宿主的测试需在发布记录中给出实机证据，不能用单元测试代替声称“页面/MCP 正常”。

---

## 7. 兼容、迁移与回退

### 7.1 skills 彻底移除（不恢复；后续需要时重新编写）

1. 删除 `skill/project-task-board/**` 与 `skill/boss-communication/**`、从 `package.json.files` 移除并更新 README/安装文档/版本记录；**旧 skills 不恢复，不作为后续 skills 的来源**。`project-task-board` 中属于项目任务管理的必要使用说明可放入 `ptask://guide/*`；编排/代理部分（task-mode、delegation、policy/请示等）和 `boss-communication` 内容归 DSH 插件自身提示词/资源维护（归属见 D11），不进入 MCP guide。后续如重新引入 skills，将按新设计从零编写，不沿用旧技能文件/入口/规则。
2. 删除 `ptask skill` 域与所有 skill 安装/加载入口；`ptask doctor --repair` 或升级清理只删除解析到本插件旧技能源目录的链接/junction，不删除用户复制目录、其他技能或任务数据；无法自动清理的副本报告路径给用户。后续若新增 skills，使用新设计的新入口，不恢复旧 `ptask skill` 行为。
3. DSH 技能目录不再出现旧技能；已打开会话需新会话/刷新技能列表。task-mode persona 同步切换为 MCP/新 CLI 规则，不再引用 skill 路径或旧 CLI 语法。

### 7.2 旧 CLI 全部移除的影响

- v0.5.0 起旧 CLI 的 131 个动作及旧调用形态全部不可用，**不保留隐藏别名**；执行旧动作/旧参数返回明确错误并指向迁移映射（错误信息不伪造成功）；同名的新命令（如 `status`/`task`/`version`）按新契约有效。
- 新 CLI 10 命令/35 动作是唯一 CLI 面（只含项目任务管理与运维，不含 Git 工具）；脚本按 §3.4 映射改造。旧 `policy` 脚本不再有 CLI/MCP 替代：通用授权档位保留在 DSH 插件自身接口，非 DSH 宿主无法使用；`superagent` 已随 T-0497 整体移除、无替代；旧 `worktree/git` 脚本不再有插件/MCP/CLI 替代，Git 功能除自动探测外全部移除，Agent 直接使用 git。被删除且无替代的旧能力（`res/pre/cause`、`timeline`、`admin` 破坏/批量动作等）按 D1 确认；除明确移除的 Git 相关数据外，旧数据字段只读保留，不自动改写。
- 回退：v0.5.0 出问题可回退到上一插件版本，仅作紧急回滚（旧版本自带旧 CLI/skills，不属于本方案的 skills 恢复路径；本方案仍为彻底移除、不恢复旧 skills）；**Git 相关字段/数据/页面/配置清理后旧版无法恢复这些 Git 数据**，升级前必须备份并记录回退差异；非 Git 业务数据保持兼容。回退不会自动恢复已删除的旧技能链接，用户需按旧版重新安装。

### 7.3 已有项目与用户迁移步骤

1. 备份/记录当前版本、项目台账位置；如为旧全局 SQLite，先备份全局库；Git 相关的受控数据/配置如仍需留档，升级前另行备份。
2. 升级到 v0.5.0；运行 `ptask doctor` 清理旧 skill 链接/无效页面配置（不动用户副本/保留业务数据）；执行 Git 退场数据清理/迁移（移除 branchAudit/worktree/merge/交付/分支相关字段、配置、表、页面与测试；自动 Git 探测配置保留）。
3. DSH 中确认 MCP 工具出现并调用 `status`；检查设置页 MCP 配置与保留页面/详情服务端口；外部宿主按 MCP 配置接入 stdio 或 streamable-http。
4. 将脚本从旧 CLI 按 §3.4 迁移到新 CLI 或 MCP；旧命令不可用是预期行为；DSH 插件编排/代理功能保留并由插件自身接口承接。
5. 需要文件账本的旧项目执行 `ptask migrate --dry-run` 后 `ptask migrate`；已有 Markdown 文件账本项目不需要迁移；Git 字段清理另行按迁移脚本执行并校验。
6. 走验收矩阵：保留页面回归、MCP 双传输、CLI 新面、DSH 插件侧能力、parity、Git 退场/无效资源删除扫描、升级/回退。

### 7.4 数据兼容

- 任务/版本/里程碑主体数据、ID、完成证据、版本文档、归档、旧全局 SQLite 兼容模式、索引文件、详情/进度 URL、端口配置继续兼容；仅自动 Git 探测所需配置保留。
- **Git 相关数据全部移除**：任务/模型/存储中的 branch、worktree、merge、awaitingMerge、交付/分支审计/Git 同步等字段、表、配置、页面、路由、静态资源与测试按退场清单删除；旧项目需运行一次性迁移/清理，读取旧文档时剔除旧 Git 字段；不再保留只读 Git 页面/字段（D10 仅适用于 `res/pre/cause` 等非 Git 旧能力）。
- 被删除非 Git 能力（`res/pre/cause` 等）的既有字段保留在数据中只读，不因新接口未暴露而丢弃；详情页/导出可继续显示旧的只读数据（是否显示/清理见 D10）。
- 保留页面接口不删除有效路由/字段；新增设置项只做向后兼容扩展；无效页面/路由/资产删除。

---

## 8. 风险、依赖与成本

| ID | 风险/依赖 | 影响 | 缓解/待确认 |
|---|---|---|---|
| R1 | MCP 桥不转发 session/actor/cwd | 外部工具如何传参不一致 | 只暴露可选 `session`/`actor`/`project` 参数入口，由外部工具自行决定传入；参数只作参考，不作为严格流程约束/租约/身份门禁（按本轮确认）；不以缺失/不一致拒绝流程；记录测试覆盖 |
| R2 | 旧 CLI 全部移除 + skills 删除同时发生 | 既有脚本、快捷键、用户习惯失效 | 发布前提供完整旧→新映射（§3.4）、迁移文档与升级提示；无隐藏别名；版本记录明确 breaking change；出问题回退上一版 |
| R3 | 删减动作误删仍在用能力 | 用户业务中断 | §3.3/D1 逐项确认；非 Git 旧数据只读兼容；必要时把非 Git 能力加回新面并重算动作数/预算；Git 能力明确由 Agent 直接使用 git，不"加回"为插件/MCP 工具，Git 数据/页面/测试按退场清单删除 |
| R4 | MCP 6 工具/28 动作的 action 枚举与业务抽象不足 | 模型误用/调用失败 | 单一动作注册表 + 业务化输入输出；状态机/门禁在服务端；按场景编写调用评测集；只把长规则放 guide |
| R5 | CLI 与 MCP 两套表面漂移 | 校验/状态不一致 | 共用核心与动作注册表；CLI 路由/MCP schema 同源生成；parity/快照测试 |
| R6 | MCP/HTTP 配置读取/生效边界不清 | 端口/鉴权/传输行为不同或配置内部实现被外部误用 | **配置读取/校验/应用是 MCP 内部功能**；插件设置页只负责写入配置；不向 MCP 工具/资源/外部 CLI 暴露读取接口；MCP 内部单测覆盖优先级/热重载/非法配置拒绝 |
| R7 | streamable-http 安全/端口/生命周期/所有权 | 本机端口冲突、跨站访问、升级旧进程、DSH 注册 URL 失效 | 默认仅回环、Origin/Host 校验；非回环必须显式开启+非空 token，缺一拒绝启动；端口回退必须同步更新 DSH 注册 URL；插件 Host 单实例 owner/CLI 锁；codeStale 重启；D4/D5 确认 |
| R8 | 引入官方 MCP SDK（当前零 npm 依赖） | 安装体积/离线环境/协议版本 | 锁 SDK 版本（本机 DSH MCP 包 2.2.x）；评估内置/依赖；Node ≥24；协议兼容测试（D3） |
| R9 | 旧 DSH 无 mcpManager/mcp-resources | 无自动注册或资源不可用 | 检测能力并明确提示升级/手动 `dsh-mcp-client` 配置；新 CLI 仍可用；resources 用 `guide` 兜底（D8） |
| R10 | skills 残留链接/旧 persona 引用 | 模型继续看到旧 CLI/旧规则 | 升级清理链接、doctor 报告副本；persona 同版切换；测试扫描包与运行时旧技能/旧命令引用 |
| R11 | 进程模型/服务所有权（MCP HTTP owner vs 多 DSH/独立 CLI/daemon）导致锁/索引/端口冲突 | 重复写、索引不同步、服务无法连接 | 所有写走现有核心/写锁/索引；插件 Host 作为本地 HTTP 唯一 owner、独立 CLI 单实例锁；多 DSH 进程复用/冲突策略与端口回退注册由原型验证（D5） |
| R15 | 模型自报 `project/session/actor` 与真实身份不一致 | 其他项目数据被误选、审计字段参考失真 | 按确认口径只作参考参数，不做严格身份/授权约束；服务端保持任务存在性/并发写/证据等业务规则；不把参考参数当授权凭证；外部工具自行负责传参语义 |
| R17 | MCP/新 CLI 与 DSH 插件独有编排/代理能力边界混用或互相泄露 | MCP 出现 SuperAgent/policy/delegation 工具、插件重复实现任务管理规则、接口契约漂移 | 动作目录/工具清单边界快照：MCP/新 CLI 禁止出现 SuperAgent、subagent/delegation、policy、goal/ask、task-mode、进度页/插件配置等；DSH 插件编排接口只调用共享任务管理核心，不新增第二套任务规则；DSH 插件功能保留但不经 MCP 对外；分别验收（§6） |
| R18 | 只删新 CLI/MCP 的 Git 入口，但插件内旧 Git 功能残留 | 边界不彻底、旧逻辑继续依赖 Git、页面/配置/测试与目标不一致 | **已确认**除自动探测外全部移除；按清单清理代码/配置/页面/数据/测试/文档；不允许只读 Git 页面/字段残留；仅 DSH 插件提示词保留 Git 用法引导 |
| R19 | 旧 skills/CLI 删除导致现有测试、persona、locale、docs、preset、发布包文件失效或残留引用 | CI 失败、模型仍看到旧入口、发布包含旧文案 | **已确认**相关测试用例一并移除；用清理矩阵覆盖；新增 MCP/CLI/页面边界测试；扫描仓库与发布包中的旧命令/skill/工具名 |
| R16 | ~~租约按连接/任意活动续租~~ | 已按本轮确认取消严格租约：session 参数只作参考，不作为流程/租约门禁 | 仅保留可选参数入口与参考记录；不设置 fail-closed/TTL 强制约束；`heartbeat` 不作为 MCP 工具 |
| R12 | 页面接口受 MCP/HTTP 服务改造影响 | 任务页/进度/详情/设置不可用 | 页面接口契约保持；合并后跑页面 API/浏览器回归 + MCP→页面集成测试；不共用冲突端口 |
| R13 | guide/resources/instructions 再次膨胀 | 启动成本回升、规则过期 | 单一内容源；体积/契约门禁；按需读取；长文不进工具描述 |
| R14 | 长操作/超时与写操作结果未知 | migrate/backup/批量操作 >60s | 重操作留新 CLI/doctor；MCP 只暴露短业务动作；超时返回明确“可能未执行/结果未知”，不重试成重复 |

成本：单一动作注册表/核心适配、MCP server 双传输与配置/生命周期、HTTP 安全与端口管理、skills 删除/链接清理、旧 CLI 删除与脚本映射、persona 重写、页面/MCP 集成与双入口 parity 测试、外部宿主验证、文档迁移与门禁改造。**不需要**数据迁移；保留 daemon/index/detail 核心实现的大部分工作。

---

## 9. 待确认项与本轮已确认决议

| 编号 | 待确认问题 | 建议/影响 |
|---|---|---|
| D1 | §3.3 删除清单逐项确认（`res/pre/cause`、`timeline`、`admin` 批量/破坏动作、`git` 等）；DSH 插件编排/代理能力的实现范围（功能保留、不经 MCP 对外暴露） | 已确认 `policy` 功能保留在 DSH 插件、不是新 CLI/MCP；`superagent` 随后于 T-0497 整体移除；当前新 CLI 按 10 命令/35 动作计数；Git 除自动探测外全部移除（不在本项待确认）；需确认剩余删除清单与插件侧实现/验收范围 |
| D2 | 新动作名称与语义是否按本方案（如 `complete` 代替 `done`、`--takeover` 代替 `takeover`、`--blocked-by` 放入 `milestone update`、`version update` 承担状态/归档）？ | 影响自动化脚本迁移与工具描述；需在动作目录冻结前确认 |
| D3 | MCP SDK 依赖策略：新增/内置官方 `@modelcontextprotocol/server` 还是最小协议实现？ | 建议官方 SDK 锁版本；需确认零依赖/离线安装承诺与包体积 |
| D4 | 服务级配置键名/默认值（MCP 内部读取与应用）：MCP 运行时 HTTP 自动启用（已确认口径）；HTTP 默认端口（建议 41740）、token 默认关闭还是必填、非回环 host 的显式授权方式；页面详情端口兼容策略 | **已按实现冻结**：默认 127.0.0.1:41740 /mcp、token 默认空（仅回环可用）；非回环 host 必须显式 `allowRemote` + 非空 token；HTTP 随 MCP 服务自动启用；配置读取/校验/应用由 MCP 内部完成；设置页只写 `mcp.json`、状态来自 `mcp-state.json`（T-0492 已实现） |
| D5 | MCP 服务自动启用 HTTP 的所有权与进程模型：插件 Host、stdio 进程、独立 CLI 谁是单实例 owner？多 stdio 进程如何复用同一 HTTP；端口回退如何同步更新 DSH 注册 URL；多 DSH 进程/多项目如何复用或冲突？ | **阻塞项**：建议插件 Host 作为本地 HTTP 唯一 owner，独立 CLI/stdio 入口复用该 owner 并用单实例锁；需验证启动开销、锁、端口回退注册、升级重启。**beta 原型结果（v0.5.0-beta）**：同一配置下首个 stdio 服务可作为 HTTP owner，其他同配置 stdio 服务复用实际端点，端口回退记录在状态文件，SIGKILL 遗留状态可接管，owner 退出会关闭 HTTP；DSH 插件 Host 已直接启动嵌入式 HTTP 作为长期 owner，`dshTransport=http` 注册使用端口回退后的实际 URL，owner 退出后活跃 stdio 跟随进程自动接管，多项目并发写入已测；真实 DSH 宿主 owner 已在宿主重启后复核（T-0493），两个 GUI 会话同时操作未单独展开，D5 暂不再作为实现阻塞项 |
| D7 | 首批验证的外部宿主（Codex/Claude/ZCode/WorkBuddy/Trae 哪些） | **已确认首批验证 WorkBuddy**（5.13.2 Desktop + 内置 CodeBuddy CLI 2.185.0）：stdio/HTTP 配置冒烟、6 工具/4 资源调用与错误用例完成，证据见 T-0494；**WorkBuddy Agent 由模型自动选择并调用工具未验证** |
| D8 | 最低 DSH 版本与旧宿主处理；协议版本兼容范围（2026-07-28/旧版） | 影响升级提示/手动配置；需核对发布包实际安装版本 |
| D9 | 启动/文档预算数值与测量方法（先在 v0.4.1 测当前基线；instructions ≤8KB/guide ≤6KB 等为建议） | 旧 5,554 tokens 只是 v0.2.0 历史参考 |
| D10 | 旧数据中 `res/pre/cause` 等非 Git 字段是否只读保留、详情页是否继续显示、后续是否清理 | 建议只读保留、不自动删除；Git 相关字段已按本轮确认全部移除（不在此项）；需确认非 Git 旧页面/导出兼容 |
| D11 | **skills 已确定不恢复**：旧 `boss-communication` 与旧技能中的编排/代理内容是否由 DSH 插件提示词/资源承接、承接范围如何；后续如需要新 skills，从零设计（不在本版规划） | 不再规划旧 skills 恢复；MCP guide 只保留任务管理使用说明，不吸收编排/代理规则；DSH 插件承接范围待插件侧确认 |
| D12 | 新 CLI 全局参数命名：统一采用 `--project/--actor`（`--json` 保留作机器输出），不保留旧 `--root/--by` 别名；是否接受该命名与脚本迁移？ | 建议采用新命名；会影响脚本迁移，需确认 |
| D13 | 下一版版本号与发布节奏（建议 `v0.5.0`；是否接受一次性 breaking 发布） | 本版旧 CLI 全移除、skills 彻底移除（不恢复；后续如需要将重新编写），属 breaking change；需版本记录/升级提示与回退说明 |
| D14 | **已确认**：Git 除自动探测外全部移除（代码/配置/页面/数据/测试）；自动 Git 探测保留；`done` 证据/版本规则沿用自动探测可用的语义 | 不再待确认，按此实施；仅自动探测相关配置 `version.auto/require/gitDir` 保留，其余 Git 配置/字段/页面/测试删除 |
| D15 | **已确认**：DSH 插件编排/代理功能保留，不通过 MCP 对外暴露；仅实现/验收细节 | 不再作为“是否保留”的待确认；插件侧工具/preset/提示词/设置与独立验收由实施阶段细化，不得回流 MCP/新 CLI |
| D16 | **已确认**：因 Git/旧入口退场的无效页面/资源/路由/文案/预设引用一并移除，保留页面契约继续验证 | 不再待确认；按页面/UI 退场清单实施并从验证矩阵删除对应旧测试 |
| D17 | **已确认**：相关旧测试用例一并移除（Git/旧入口/已删能力），用新契约/边界/页面回归替代 | 不再待确认；实施时输出测试删除/新增清单，防止残留 CI 引用 |

---

## 10. 推进切片与验收

1. **S1 动作目录冻结**：建立项目任务管理单一动作注册表：新 CLI 10 命令/35 动作、MCP 6 工具/28 业务动作、旧 CLI 删除清单/迁移映射；生成 CLI 路由、MCP schema、help 与快照测试；跑通核心 API 适配。**MCP/新 CLI 动作目录与 DSH 插件编排/代理接口、Git 自身能力分表维护，禁止交叉；Git 清理范围/测试/页面退场清单同步冻结。**
2. **S2 新 CLI**：落地 10 命令/35 动作；旧 CLI 的 131 个动作及旧调用形态全部返回“已移除”及映射（同名新命令按新契约有效）；删除 `ptask skill`；将 `res/pre/cause/admin/policy/superagent/worktree/git` 等公开面移除；旧 `policy` 功能保留在 DSH 插件自身接口（不经 MCP 对外），`superagent` 随后于 T-0497 整体移除；旧 `worktree/git` 及 Git 其余功能全移除（仅自动 Git 探测保留），旧数据按迁移/退场清单清理或只读保留（Git 数据不留存）。
3. **S3 MCP 双传输**：实现 MCP 服务（`ptask mcp serve`/插件 Host）的 stdio 与自动启用的 streamable-http、6 个默认工具（含 `guide`）、instructions/resources；完成协议握手/工具/资源/错误/超时/并发/重连/重启/HTTP 自动启停与安全测试；MCP 内部读取服务级配置（工具/外部 API 不暴露配置读取）；**工具/资源清单不得包含 SuperAgent/policy/delegation 等编排/代理能力，也不得包含 worktree/分支/合并/标签/推送等 Git 工具**。
4. **S4 彻底移除 skills、Git 退场与 DSH 插件集成**：删除 `skill/`、清理旧链接，**不恢复旧 skills**（后续如需要将从零重新编写）；删除 Git（除自动探测外）相关代码/配置/页面/数据/测试与无效页面/资源；插件 `mcpManager` 按配置自动注册（stdio/http 单一 `dshTransport`，避免重复工具）；重写 task-mode persona 与 `index.js` 上下文（Git 用法改用提示词引导）；页面设置页增加 MCP 配置与状态；**DSH 插件独有编排/代理功能（policy、delegation、goal/ask、进度页自动展示等）保留、由插件自身接口/preset 提供且不通过 MCP 对外暴露，并与 MCP/新 CLI 分别验收**（SuperAgent 已于 T-0497 移除）；真实 DSH 会话端到端与保留页面回归。
5. **S5 迁移与预算验收**：v0.4.1 启动基线测量；instructions/guide/工具定义体积门禁；旧 CLI→新 CLI 映射/回退演练；真实项目 parity；至少一个外部宿主（D7）；旧库/文件账本/保留页面/MCP/新 CLI 全链路；Git 字段/配置/页面/测试退场扫描与数据迁移校验。
6. **S6（后续）**：按 D1/D2 确认 DSH 插件编排接口实现细节；**skills 不恢复；后续如需要新 skills，从零重新设计/编写，不沿用旧技能文件或入口**；任何编排能力不回流到 MCP/新 CLI，任何 Git 能力不由插件/MCP/CLI 包装。

验收最低要求：发布包无 `skill/` 与旧技能入口（skills 不恢复；后续如需要重新编写）；旧 CLI 的 131 个动作及旧调用形态全部不可用且有迁移映射（同名新命令按新契约有效）；新 CLI 10 命令/35 动作与动作快照一致；MCP 服务运行时自动启用本地 HTTP，stdio/streamable-http 均可完成 §4.3 业务场景；保留页面 API/页面回归全通过且 MCP/新 CLI 写入页面可见；插件配置可控制 MCP 监听/端口/鉴权并由 MCP 内部读取生效；**Git 除自动探测外的代码/配置/页面/数据/测试全部移除且无效页面/资源无残留；非 Git 业务数据兼容并完成 Git 字段迁移/清理**；启动/文档预算在约定上限内；**MCP/新 CLI 只含项目任务管理能力，policy/delegation 等 DSH 插件功能保留但不通过 MCP 对外暴露（SuperAgent 已移除），Git 能力不由插件/MCP/CLI 提供工具或接口，边界测试通过**；阻塞项 D5（HTTP 自动启用的所有权/端口注册）关闭且其余待确认项显式接受风险后再发版（D6 已按“参数只作参考”确认，不再阻塞）。

---

## 11. 复审遗漏项与本轮确认决议

上一轮复审发现的遗漏项已按本轮确认收敛，实施时按以下决议执行，不再作为待定方案：

| 原遗漏项 | 本轮确认决议 | 实施要求 |
|---|---|---|
| **插件内现有 Git 功能只从新 CLI/MCP 隐藏不够** | **除自动 Git 探测外，Git 其余功能全部移除**：worktree、分支/合并、标签/推送、hooks/sync、branchAudit、分支图/交付追踪、worktree/merge 登记与门禁等；相关**代码、配置、页面、数据、测试**全部删除 | 建立 Git 退场清单并逐项删除；仅保留自动 Git 探测及 `version.auto/require/gitDir` 等所需配置；升级前备份，执行一次性 Git 字段/表/配置清理，旧页面/字段不留存；DSH 提示词只保留 Git 用法引导文本 |
| **旧 CLI/MCP 的 `policy/superagent` 删除后 DSH 功能风险** | **DSH 插件功能保留，但不通过 MCP 对外暴露**；policy/limits、delegation、task-mode、goal/ask、进度页自动展示等继续由 DSH 插件自身接口/preset/提示词/设置承载；SuperAgent 随后于 T-0497 整体移除，不再保留 | MCP 工具/资源清单与外部宿主均看不到这些能力；插件内部可使用任务管理核心，但不新增第二套任务规则；DSH 插件侧接口/验收单独进行，不计入 MCP 对外能力 |
| **旧测试/CI 残留** | **相关测试用例一并移除**（Git、旧 CLI、旧 skills、已删能力/页面），不得保留与新边界冲突的断言 | 提交测试退场/新增清单；新增 MCP/新 CLI/保留页面/边界测试；CI 全绿且无旧命令/Git/编排入口残留引用；DSH 插件侧测试保留并适配插件自身接口 |
| **无效页面/资源/文案/预设残留** | **无效资源和页面一并移除**：进度页分支视图/分支图/分支警告/交付卡、详情页 Git/工作树信息、相关路由/静态资源/API/locale、旧 docs/README/HELP/INTRO、旧 preset/自定义 preset 引用等 | 页面/接口/资源退场清单；保留的任务/进度/详情/设置页面继续验证；移除页面不纳入回归；发布前扫描无死路由/死资源/旧命令文案 |
| **无自动 Git 后的 `done` 规则** | **自动 Git 探测保留**，`version.auto/require/gitDir` 等自动探测语义与 `done` 的证据/版本门禁沿用可用行为；无需按“完全去掉 Git”重定义 | 只删除自动探测以外的 Git 功能；保留自动探测所需配置与测试；旧 `done`/版本行为不因本轮 Git 退场而破坏；旧 Git 字段清理不改变任务/版本/证据主体数据 |
| **外部 MCP 宿主参数传递** | **只暴露参数入口，参数只作参考**：`session`（可承接 `DSH_SESSION_ID` 或外部工具标签）、`actor`、`project` 如何传由外部工具自行决定；不作为严格租约/身份/流程约束 | 缺失/不一致/不同值不阻断流程；只记录/参考；不设置 fail-closed/TTL 强制门禁；MCP 服务/工具不读取或代理 DSH 插件编排能力；锁/并发等核心业务规则不依赖这些自报参数 |
| **服务级配置读取归属** | **配置文件读取、解析、校验、应用是 MCP 内部功能**：插件设置页/管理端写入配置，MCP 服务内部读取；`ptask mcp serve` 只负责启动服务，不读取/暴露配置细节 | 不提供 MCP 工具/resource/外部 API 读取或修改配置；不通过 CLI 参数/环境变量覆盖 MCP 服务配置；MCP 内部单测覆盖优先级/热重载/非法配置拒绝；页面设置入口仅写用户配置 |
| **旧 skills 内容承接范围** | skills 彻底移除不恢复；必要的 DSH 插件规则（task-mode、编排、授权/请示、Git 用法提示等）由 DSH 插件提示词/资源承接；MCP guide 只保留项目任务管理使用说明 | 逐项列出插件提示词承接清单；校验 MCP guide 不含编排/代理规则；旧 skills 内容不留作恢复来源 |
| **文档体积/启动成本旧门禁** | 旧 skill/CLI 专项门禁随对应能力退场；建立新的 MCP/persona/CLI/页面测试门禁 | instructions/guide/工具 schema/CLI 动作快照/persona 上限/首轮 token 测试；保留非 Git/非旧入口的有效回归；旧测试删除/替换清单与覆盖映射一并提交 |
| **页面链接在 CLI 的定位** | 仅保留为 CLI 的页面/运维辅助（`status --links`/`task show --link`），不进入 MCP；不作为 MCP 能力或配置接口 | MCP 输出不返回链接；边界测试固定；页面链接随保留页面生成，失效页面不生成 |

**本轮审计结论**：上述遗漏项均已形成明确决议并写入范围；Git 自动探测保留、其余 Git 全量删除，DSH 插件功能保留但不经 MCP 暴露，相关测试/无效页面/资源同步删除，参数仅作参考，配置读取归 MCP 内部。仍需在实现前确认的只剩 §9 中 D1–D5、D7–D13 等交易/实现选择（尤其 D5 HTTP 单实例所有权/端口回退注册、D4 端口/token 默认值、D3 SDK 依赖）；实施切片按 §10 及本表执行。

---

## 12. 0.5.0 实施状态（2026-12-30）

已落地并提交：

- **S1 动作目录冻结**：`lib/cli/catalog.mjs` 定义 10 命令 / 35 动作；`test/cli-command-contract.test.mjs` 钉住数量、动作与旧命令迁移提示；MCP 工具面保持 6 工具 / 28 动作，动作枚举从 CLI 目录派生（task 过滤 heartbeat），并新增 schema/instructions/guide 体积预算测试。
- **S2 新 CLI**：`lib/cli/main.mjs` 只路由新命令；旧顶层命令与旧动作返回 `INVALID` + 迁移提示；`detail serve` 内部入口改为 `bin/ptask-detail.mjs`；MCP 适配器改用新 CLI 参数和动作。
- **S3 MCP 双传输**：stdio + 自动 streamable-http、6 工具 / 28 动作、资源、鉴权、Origin/Host、端口回退；MCP 内部读取配置。
- **D5 主机所有权**：DSH Host 直接启动嵌入式 HTTP；同配置 stdio 复用；owner 退出后活跃 stdio 自动接管；`dshTransport=http` 注册实际 URL；多项目并发写入测试通过；旧 beta 状态文件可健康复用。
- **S4 退场**：`skill/`、`lib/skills.js`、`ptask skill`、技能面板、`/skills`、旧技能测试与提示词引用删除；`doctor --repair` 安全清理旧链接。Git 管理模块/CLI/字段/表/配置/分支视图/相关测试删除，保留自动 Git 探测与提示词中的 Git 用法引导；任务模式提示词改用新 CLI。SuperAgent 台账先去除分支/worktree/合并绑定；随后 T-0497 将 SuperAgent 设置项、`leader-policy` 字段、提示词、台账、handler/schema、专项测试与文档整体移除。`policy` 仍保留在插件侧且不由公开 CLI 路由。
- **D7 外部宿主 WorkBuddy（T-0494）**：WorkBuddy 5.13.2 Desktop 的 MCP 客户端以 stdio 加载 `ptask`（`custom-mcp:ptask state=ready`，缓存 6 工具）；WorkBuddy 内置 CodeBuddy CLI 2.185.0 对 stdio 与 HTTP 的 `mcp list` 健康检查均 `✓ Connected`；独立非 DSH MCP 客户端通过两种传输调用 6 工具并读取 4 个 guide 资源成功，错误可读，缺省/任意参考参数不阻断只读调用。未验证 WorkBuddy Agent 由模型自动选择并调用工具。
- **T-0492 设置页 MCP 配置与运行状态**：设置页新增「MCP 服务」区，表单可编辑 enabled/dshTransport/http.host/port/path/allowRemote/token（token 不回显），运行状态读取 `mcp-state.json`，无 mcpManager 时显示降级提示；新增 `GET/POST /api/dsh-project-task/settings/mcp`，POST 只写 `mcp.json`。新增 `lib/mcp/host.mjs` 监听 `mcp.json`，由 MCP 内部校验并重启 HTTP/重新注册 DSH；非法配置保留上一有效服务并把 `applyError` 写入 `mcp-state.json`。受限验证 60/60 通过（含 client、HTTP、host runtime、MCP 回归）。未验证真实 DSH 设置页保存后的宿主内重载/重新注册。
- **T-0496 设置页功能分组**：插件设置页按「任务 / 内容与索引 / MCP 服务 / 显示与数据」四个页签分组，默认任务组；只显示当前分组（其余 `hidden`），任务视图归入显示与数据。`test/client.test.mjs` 27/27 通过；真实 DSH 页面视觉待宿主重启复核。
- **T-0497 SuperAgent 移除**：删除设置页 SuperAgent 勾选/失败策略与文案、`leader-policy.json` 的 `superAgent` 读写/迁移（保存时清除旧字段）、任务模式提示词中的 SuperAgent/独立主会话/cua 兜底、`lib/superagent.js`、`lib/cli/superagent.mjs`、`test/superagent.test.mjs` 与 `docs/SUPERAGENT.md`；CLI schema/catalog/`policy --brief` 不再含 `superagent`。受影响测试 46/46 通过，另补 CLI 回归 9/9 通过；真实 DSH 设置页待宿主重启复核，全量串行未重跑。
- **T-0498 MCP 配置复制与同步**：MCP 设置页新增配置复制与多 agent 同步；支持通用 JSON、DSH patch、Codex TOML、Claude Code、Cursor、Kimi Code、ZCode、Antigravity、WorkBuddy；外部文件合并保留其他条目，先校验全部目标再写入，失败不改原文件；DSH 通过 `configEditor` 写入 `@deepseek-ai/dsh-mcp-manager/server` 配置行；支持 stdio 与 HTTP。详见 [MCP 配置复制与同步](MCP-SYNC.md)。
- **验证**：非浏览器测试（保留测试）与浏览器套件结果见 `docs/versions/v0.5.0.md`。

仍未完成/未验证：

- 真实 DSH 宿主 owner 已在宿主重启后验证（PID 62652、HTTP tools/list 6 工具、两个独立真实 stdio MCP 会话进程复用并成功调用 status）；两个 GUI 会话同时操作未单独展开，证据见 T-0493。
- WorkBuddy 外部宿主配置冒烟与 6 工具/4 资源双传输调用已完成（T-0494）；WorkBuddy Agent 由模型自动选择并调用 ptask 工具未验证（内置 CLI 未登录，桌面 UI 对话未驱动）。
- T-0492/T-0496 的真实 DSH 设置页（分组页签布局、保存后服务重启/重新注册与页面交互）需在宿主重启后复核；当前由 client 渲染测试与 host runtime（mock mcpManager + 真实 HTTP owner）覆盖。T-0492/T-0496 后尚未重跑全量串行测试。
- DSH 插件独有编排能力的独立工具化/验收（S6，含 policy/delegation 的插件侧接口；SuperAgent 已移除，不在此列）。
- 旧 CLI handler 模块仍作测试适配器/内部兼容使用；页面旧 Git 渲染代码已于 T-0491 删除。
