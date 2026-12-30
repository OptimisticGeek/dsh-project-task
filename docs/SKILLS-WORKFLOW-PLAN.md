# 跨宿主项目周期管理方案：MCP/CLI 能力层 + 薄 skills 约束层（方向 A）

> 状态：规划稿 v2（2026-12-30），仅方案与改动清单，不创建/排期新版本，不实施代码改动。
> 适用范围：本仓库 `dsh-project-todo`（包名 `dsh-project-task`，CLI/MCP 名 `ptask`）及其托管的项目台账。
> 事实基线：当前 `v0.5.0` 实现与测试、`docs/MCP-REPLACEMENT-PLAN.md`、`docs/MCP-SYNC.md`、`docs/versions/v0.5.0.md`，以及本机 MCP 调用实测。
> 决策来源：T-0499 的老板决定——保留 MCP/CLI 作为动作与硬校验层；重写薄 skills 作为跨宿主提示词约束层；MCP instructions/guide 与项目 AGENTS.md 作为兜底；硬校验留在工具层；规则/技能自动同步未获批准（v2 起改为用户显式触发的一键软连接安装，仍不做后台自动同步）。
> v2 修订依据（老板 2026-12-30 答复，已记入 T-0499）：MCP 的范围是版本、里程碑、任务的创建与维护，不要求所有事都由 MCP 完成；skills 安装采用“一键安装（软连接）”；首批实测宿主为 DSH + WorkBuddy + 一个已登录外部宿主；先修订方案再决定是否实施。外部授权口径题被跳过、未答复，不视为批准。

## 0. 结论摘要

1. **主要问题不是“MCP 没有管理动作”，而是“约束到不了模型、流程不连续、关键上下文丢失、用户决策没有通道”。**
   - MCP 已有 6 个工具 / 28 个业务动作、4 篇 `guide` 资源；版本/里程碑/任务的核心硬门槛在工具层。
   - 但 DSH 侧的常驻流程规则在 persona/policy/limits 里，**带不出 DSH**；MCP `instructions` 只有 5 行，`guide` 要靠模型主动读，`resources` 不是所有宿主自动注入；skills 现状为 0（0.5.0 已移除，`.agents/skills` 是悬空链接）。
   - 工具面是“动作袋”：模型可以跳过 `status`、建任务不挂里程碑、不问用户就定版本号、做完不写回、收口不核对；这些大多只有提示词约束，工具层无法判断。
   - 项目/会话上下文不随宿主流入：不显式传 `project` 可能读/写到错误的默认项目（本轮实测：MCP `status` 不传 `project` 返回空台账，传仓库路径才返回真实 265 条）；MCP 也没有 `init/doctor/links` 等运维动作（老板已确认 MCP 只负责版本/里程碑/任务的创建与维护，运维/初始化走 CLI 兜底，不要求纯 MCP 全覆盖）。
   - 人机决策（版本号确认、方案批准、发布授权、验收签收、阻塞请示）没有 MCP 通道；工具无法证明“用户真的同意”。
2. **方案分四层，而不是把所有规则塞进 skills：**
   - 能力与硬校验层：MCP + CLI + 共用核心（保持 6 工具/28 动作；补最小提示与文档，不改模型）；
   - 提示词约束层：**2 个薄 skill**（`ptask-workflow` 管周期，`ptask-decisions` 管请示/汇报），用最小 Agent Skills / `SKILL.md` 格式、工具无关措辞；
   - 常驻/兜底层：扩展 MCP `instructions`、扩充 `guide`、提供项目 `AGENTS.md` 模板；DSH 继续由 persona + policy/limits 承载 DSH 专属编排；
   - 人工/宿主层：所有需要真实批准或签收的点，交给宿主提问/审批机制；没有机制就停下并报告，不能用文字或默认值代替批准。
3. **skills 只能“提高按规则执行的概率”，不能“强制”。** 真正的强制只有三处：工具层硬门槛、宿主注入的常驻规则、验收与审计。方案因此把“可硬校验的”留在工具层，把“必须靠判断的”写成短规则，并把验证设计成“静态 + 契约 + 宿主接入 + 真实模型场景”四层。
4. **本轮先修订方案，不实施。** v2 已纳入老板确认的三项：MCP 范围限于版本/里程碑/任务的创建与维护（不要求纯 MCP 完成 init/doctor/links）；skills 增加一键安装（软连接）；首批实测宿主为 DSH + WorkBuddy + 一个已登录外部宿主。仍待确认/补充的事项见 §7：外部宿主默认授权口径（该题被跳过，未视为批准）、验收线、DSH persona 是否瘦身、具体外部宿主与登录条件、安装入口是否按建议新增 `ptask skills install`、目标是否仅限本项目。

## 1. 事实基线（已核实）

| 项 | 现状 |
|---|---|
| 版本/包 | `v0.5.0`，`dsh-project-task`，active 版本 `v0.5.0`（MCP/CLI 重构与退场） |
| 公开 CLI | 10 个顶层命令 / 35 个动作（业务 29 + 运维 6）；旧 CLI 全部移除且无别名；`init/doctor/migrate/backup/mcp serve` 仅 CLI，不进 MCP |
| MCP 工具 | 6 个：`status` / `task` / `version` / `milestone` / `inbox` / `guide`；业务动作 28 个（`task` 13 个、`version` 8 个、`milestone` 3 个、`inbox` 3 个、`status` 1 个） |
| MCP 协议面 | `initialize` 返回 `instructions`（当前 5 行）；`tools`、`resources`（4 篇 `ptask://guide/*`）；**不实现 prompts**；`resources/templates` 为空；`additionalProperties:false` 的扁平参数 schema |
| MCP 传输 | stdio + 自动启用的本机 Streamable HTTP（默认 `127.0.0.1:41740/mcp`）；DSH 插件 Host 托管 HTTP，外部宿主可复用 |
| skills | **0 个**；0.5.0 删除了 `skill/`、`ptask skill` 安装入口、设置页技能面板与 `/skills`；`test/skills-removed.test.mjs` 钉住“包内无 skill”；仓库 `.agents/skills/{boss-communication,project-task-board}` 是指向已删除 `skill/` 的悬空链接 |
| 旧 skills（历史） | 旧版 `project-task-board` 约 3.3KB + 11 篇 references 约 40KB，`boss-communication` 约 1.4KB；强绑定旧 CLI、SuperAgent、Git 分支/阶段等已退场内容，**不可恢复/沿用** |
| DSH 侧常驻约束 | `cordis.patch.yml` 的 task-mode persona 很长，含档位/policy/limits、子代理、goal、提问工具、进度页、收口/阻塞规则等；`presets/task-mode` 负责注册；policy/limits 只存在 DSH 插件 |
| 外部宿主配置 | 设置页/MCP-SYNC 已支持生成并写入 DSH、Codex、Claude Code、Cursor、Kimi Code、ZCode、Antigravity、WorkBuddy 的 MCP 配置；只写 server 条目，不装 skills、不写规则文件、不测连接/不管理运行时 |
| 外部宿主验证记录 | WorkBuddy 5.13.2 Desktop + 内置 CodeBuddy CLI 2.185.0：ptask stdio/HTTP 配置加载、6 工具/4 资源调用、错误可读已验证（T-0494）；**WorkBuddy Agent 由模型自动选择并调用工具未验证**（内置 CLI 未登录、未驱动桌面对话）；其它宿主的 MCP 工具/规则可达性未逐家实测 |
| MCP 上下文实测 | 本轮不带 `project` 调 MCP `status` 得到“本项目暂无任务”；带 `project=<仓库绝对路径>` 才得到真实任务台账（open 3 / done 260） |

## 2. 当前用 MCP 管理项目周期，具体卡在哪

### 2.1 规则触达断点：模型看得到工具，看不到完整流程

- DSH 的任务模式 persona 是事实上的“项目周期手册”，但它是 DSH 预置的提示词；外部 agent 通过 MCP 接入时**看不到 persona、policy、limits、goal、ask、进度页**。
- MCP `instructions` 只有 5 行（工具清单、先 status、版本号需用户确认、里程碑必填、证据必填、参数仅参考）；它可能被宿主注入系统提示词（DSH 文档如此，其它宿主要逐家验证），也可能被忽略/截断。
- `guide` 是模型主动调用的工具；`resources` 是显式读取的资源；没有 prompts 可以强制在会话开始加载规则。外部模型完全可能一次 `guide` 都不读。
- skills 现在是 0；旧 skills 已删且强绑定旧 CLI；没有可跨宿主的流程规则资产。
- 结果：流程知识分散在 persona、5 行 instructions、4 篇短 guide、工具描述和错误里，**没有一份跨宿主、可触发、可版本的“周期规则”**；而且这些来源之间没有一致性测试，容易漂移。

### 2.2 工具面断点：动作齐全，但流程状态不表达

- 6 个工具是“领域 + action 枚举”，不是按流程阶段设计；`task` 一个工具聚合 13 个动作和 30+ 个扁平字段。模型必须自己记住状态机与先后顺序，schema 不会告诉它“现在该做什么”。
- 下面这些关键动作**不做就会被后续流程放大，但工具不会拒绝**：
  - 不先 `status` / 读 `inbox` / 看 `--ready`，直接凭会话记忆建项或开工；
  - 复杂需求不先给方案、不等批准就建版本/里程碑/认领/改代码；
  - 新建任务不挂里程碑，默认落需求池（合法，但可能不符合当前版本目标）；
  - 开工不 `start`、不做不写 `note`；或完成后不写收口；
  - 里程碑创建不查重、答不出“三问”；一条任务/反馈也建里程碑；
  - 任务全 done 就把里程碑标 done；不准备验收证据。
- 一些错误信息已经给出下一步提示，但结果/成功路径的“下一步”不够稳定；模型很容易在“创建成功”后停住。
- 工具层无法判断“用户是否真的同意”，因此版本号确认、发布授权、用户签收、阻塞请示都只能靠提示词/宿主；这也是最容易被外部 agent 跳过的一类。

### 2.3 项目与会话上下文断点：最实际、最危险

- MCP 桥不转发宿主会话 id、agent id、当前工作目录/项目根到服务；`project`/`session`/`actor` 在 schema 里都被标为可选参考参数。
- 实际解析规则是：显式 `project` > `PTASK_ROOT` 环境变量 > 从当前进程 cwd 向上发现。HTTP 由 DSH Host 托管时，进程 cwd 不是终端用户的项目根；外部宿主启动 stdio 时 cwd 也未必是项目根。**不显式传 `project` 就可能读错/写错项目台账**（本轮已实测到空台账结果）。
- 即使传了 `project`，若外部 agent 不知道项目根，它也可能问错对象或直接写到一个默认目录；MCP 没有 `init` 工具，首次建项目只能走 CLI。**此项已由老板 2026-12-30 确认属可接受边界**：MCP 的职责是版本、里程碑、任务的创建与维护，初始化/体检/链接等运维由 CLI 兜底，不再作为需要扩 MCP 工具的缺口。
- 身份/会话方面还有一个文档与实现的细微差别：
  - schema 称 `actor/session` 仅为参考，但实现会把 `actor` 作为 `--actor` 进入操作者/负责人解析，并在创建/开工等路径走人员校验（需要是项目/全局用户名或 git 已知身份）；`session` 会进入 `PTASK_SESSION`，决定 `holderSession` 与跨会话锁定；不传时 CLI 会警告“跨会话锁定不会生效”。
  - 外部宿主通常不会暴露稳定的 agent 会话 id；多个外部 agent 都以人类用户名出现时，持有/接管判断会变弱。skill 必须教它们传稳定 `session`、使用已配置身份，或明确降级为单人顺序使用。
- 外部宿主接入配置（MCP-SYNC）只解决“服务器连得上”，不解决“连的是哪个项目、谁在操作、规则从哪来”。

### 2.4 人机决策断点：MCP 没有“请示”通道

- MCP 按设计不暴露 `ask / policy / goal / progress`；这些只在 DSH 插件里。外部 agent 必须用宿主自己的提问/审批机制。
- 因此以下节点在 MCP 层无法被证实：版本号是否用户确认、方案是否批准、发布/部署是否授权、里程碑用户验收是否收到真实签收、阻塞后用户选了哪个方案。
- 版本创建只能校验“code 非空 + name/description 非空”；它会在 code 缺失时提示候选并强调“必须由用户确认”，但调用方直接传一个自拟 code 仍然会成功。里程碑 `acceptMode=user/customer` 时要求 `sign-off` 文本，但文本可以由模型编造，工具无法核验来源。完成任务的证据门槛也只保证“非空”。
- 外部宿主如果没有提问工具，规则必须要求“停下并交回调用方/父级或直接向用户要决定”，不能把沉默、空白、超时当批准。

### 2.5 验收与收口断点

- 收口检查 `closeout` 是只读建议，不会阻止模型结束回合；工具层不会强制模型把 open/doing 清零，也不会强制模型逐条汇报 blocked。
- 任务完成 ≠ 里程碑验收，这一条只在 guide/persona/工具校验（里程碑 done 需证据/签收）里部分成立；`acceptMode=self` 时仍只需 agent 自己的证据文本。
- 发版/归档 docs、版本说明覆盖等是更长的流程；MCP 外部 agent 容易在“任务完成”处停住，或在没有用户授权时调用 `version release`。

### 2.6 验证断点

- 现有测试证明了工具调用和硬校验（`mcp-beta*.test.mjs`、`standalone-cli.test.mjs`、`done-evidence-gate.test.mjs` 等），也做了 WorkBuddy 配置冒烟；但没有：
  - 真实外部模型从用户请求到收口的端到端场景验证；
  - 各宿主是否注入 MCP `instructions`、是否发现并加载 skill、是否读取 AGENTS.md 的逐家证据；
  - “规则有没有生效”的可重复评分/违规统计；
  - skills 内容与 MCP instructions/guide 的漂移测试（skills 现在是 0）。

## 3. Skills 应约束的流程节点与规则

### 3.1 分层职责（谁管什么）

| 层 | 负责 | 不负责 |
|---|---|---|
| 工具层（MCP/CLI/核心） | 状态机、就绪/依赖、持有/会话锁、必填字段、证据非空、里程碑验收证据/签收、版本状态流转、唯一 active、基线保护、项目解析 | 无法核验的真实批准、方案质量、证据真实性、流程是否走完 |
| 薄 skills | 何时读状态、如何分档、何时停下来问、先建什么后建什么、怎么写回/阻塞/收口、如何向用户请示与汇报 | CLI 参数/字段手册、DSH 档位/子代理/进度页、发版文档模板 |
| MCP instructions / guide | 跨宿主最小常驻规则、按需详解、错误修正路径 | 长篇手册、宿主私有规则 |
| 项目 AGENTS.md（可选） | 把宿主常驻规则接上：说明本项目有 ptask、应加载哪两个 skill、必须问用户的点、收口要求；**只做指针 + 极小基线** | 不复制整份 skill；不自动写 |
| DSH persona + policy/limits | DSH 专属的档位/授权边界、子代理、goal、ask_user_question、进度页、收口汇报 | 不承载跨宿主 skill 的替代物；外部宿主拿不到 |
| 宿主提问/审批机制 | 承载真实用户选择与签收 | MCP 不代理、不伪造 |

### 3.2 薄 skills 清单（建议 2 个）

采用最小公共 Agent Skills 格式（`SKILL.md` + YAML frontmatter `name`/`description`；不放宿主私有字段），新建目录 `skills/`，**不恢复旧 `skill/`、旧名称、旧正文**。

#### Skill 1：`ptask-workflow`（项目周期约束）

- **定位**：使用 ptask 规划、建项、执行、验收、收口工作时的唯一流程入口；按需加载，不在每轮常驻。
- **触发描述（草案）**：`当需要在本项目用 ptask 规划、记录、推进、验收或收口工作时加载：先查状态与指令，按复杂度分档，守住版本/里程碑/任务门槛，真实写回与收口。`
- **必须约束的节点与规则**：
  1. **启动**：先确定项目根并显式传 `project`；读 `status`（含 closeout/未读指令）+ `inbox list` + `task list --ready`；无项目时先问用户是否用 CLI `ptask init`，不要凭默认项目写入。
  2. **分档**：纯查询/一次性说明 → 不建项；小且可逆已明确 → 单任务直接做；跨多步/跨会话 → 任务 + 检查点；复杂/跨角色/不可逆 → 先给方案（版本/里程碑/任务拆分/验收标准）等用户批准再开发，确认前不认领、不改代码。
  3. **版本**：只能 `version suggest` 拿候选，再用宿主提问机制让用户选，拿到真实答复后才 `version create`；`description` 写目标/范围/验收口径；不自动编号、不自动激活（如要激活先确认）。
  4. **里程碑**：先列现有里程碑查重，能改既有就不新建；新建必须能回答“交付物是什么、为什么既有覆盖不了、达成如何判定”，并填 `description/deliverable`（建议 `criteria`）；面向用户验收的里程碑设 `acceptMode=user/customer`；禁止单任务/单反馈/单会话建里程碑；任务全 done 不是验收。
  5. **任务与写回**：只有真在做才 `task start`；读 start brief；尊重持有者，非确认对方已停不接管；开工后按检查点 `task note --kind progress`（状态/结果/下一步或卡点），决策写 `decision`，阻塞写清原因、等待对象、跟进人、复查日；不能继续就 `handoff`（可接手）或 `release`（回家），不留无进展 doing。
  6. **完成**：只从 doing 完成；证据先写人话交付摘要，再写可复核的验证/文件/命令/提交；版本写可识别的 release tag 或真实提交哈希，发布/部署类任务必须显式 release tag；不编造、不用“已完成”空话。
  7. **验收/发版**：里程碑关闭需对照交付物/验收标准逐项证据；`acceptMode=user/customer` 需引用用户真实签收原文；发版/归档/对外发布必须先取得用户明确授权；只按里程碑写版本文档，不重定义目标。
  8. **收口/汇报**：结束本轮前调 `status --closeout` 同时核对 open/doing；逐项推进到 done/blocked/handed off；有 blocked 时逐条给原因/等待对象/推荐方案并实际提问；汇报按“本轮完成 / 待外部阻塞 / 遗留待办”分类，未验证/未完成明说；有 CLI 时附真实链接，没有就只写任务编号，不伪造链接。
  9. **工具约定与降级**：动作以工具返回、`guide`、`ptask <命令> --help` 为准；MCP 不可用且有 shell 时走同动作的 CLI（含 init/doctor/链接等运维）；没有提问工具就停下交回调用方/直接向用户请示；不绕过硬校验、不用 `--force` 掩盖卡点。
- **明确不放进 skill**：CLI 参数/旗标清单、版本/里程碑全部字段手册、DSH 档位/子代理/goal/进度页规则、Git 分支流程、发版说明模板。这些继续由 `guide`、`--help`、DSH persona 或文档承载，避免双份漂移。
- **体量目标**：约 2,500–3,000 字符（约 1,300–1,600 tokens），不超过 3,500 字符；不附带旧式长 references（详解走 MCP guide）。

#### Skill 2：`ptask-decisions`（请示与汇报）

- **定位**：把“什么时候必须问用户、怎么问、什么算同意、如何如实汇报”从周期流程中拆出来，供任何宿主/任何任务复用；不绑定 ptask 语法。
- **触发描述（草案）**：`当需要向用户请示、确认方案/授权、汇报阻塞或结果时加载：结论先行，选项可执行，未答复不算同意。`
- **必须约束的规则**：
  1. **必须请示的点**：版本号/新版本；复杂需求方案；范围/成本/验收口径变化；里程碑创建与验收签收；发布/部署/对外承诺/付费/不可逆操作；阻塞项与待拍板事项；外部 agent 无法取得真实答复时。
  2. **怎么问**：有宿主提问工具就用工具，不只用文字；一题一个决策；选项必须可行，用白话写清会发生什么、代价/适用条件；推荐项放首位并标“推荐”+理由；允许用户另选或自行输入；独立问题一起问，有依赖先问前一个。
  3. **什么算决定**：用户真实选择/明确肯定/明确授权才算；跳过、空白、未答复、超时、取消、报错都不是批准；不把推荐当已批准；被跳过不自动重问；未获批准前不执行该决策，但可安全推进授权内、不依赖该决策的工作。
  4. **答复之后**：先复述确认，再把决定与条件写回（任务 `note --kind decision`；里程碑签收写 `--sign-off` 原文；阻塞解除按决定执行）；不重复问。
  5. **汇报**：先结论/结果/差距，再证据；未验证、部分完成、被阻塞明说，不用“基本完成”；任务提及用完整编号 + 白话短名 + 真实链接（仅在可获取时）；收口分类“本轮完成 / 待外部阻塞（等待对象+跟进人）/ 遗留待办（原因+下一步）”。
  6. **写回**：阻塞时先 `note --kind loop` 写“待用户拍板：…”；决定落入任务决策记录；不编造用户原话。
- **体量目标**：约 1,200–1,600 字符，不超过 1,800 字符。

> 两个 skill 都是“跨宿主提示词层”；DSH 已有 persona 的长规则继续保留（避免回归），但 persona 增加一句“跨宿主周期规则见项目技能 ptask-workflow/ptask-decisions；冲突时以当前用户指示与本项目规则为准”，并通过一致性测试防止两处规则漂移。

### 3.3 按流程节点的完整规则矩阵（硬校验 vs 提示词）

| 节点 | 工具层现在能硬校验的（已核实） | 工具层管不住的，由 skills 约束 |
|---|---|---|
| 0. 会话启动/项目定位 | 显式项目无台账报 `NO_PROJECT`；`project` 走显式 > `PTASK_ROOT` > cwd 向上发现；`status` 返回未读/closeout/就绪 | 先确定项目根并显式传 `project`；先 status/inbox/ready；无项目先问再 init（CLI）；不凭默认项目写入；不把 `session/actor` 当无关字段 |
| 1. 需求分档与方案批准 | 无 | 分档规则；复杂需求先方案等批准再建项/认领/改代码；方案含版本/里程碑/拆分/验收；记录决定 |
| 2. 版本号与新版本 | `version suggest` 只读；`version create` 要求非空 code/name/description；重复/非法编码/非法流转拒绝；唯一 active；基线不可删 | 只能先 suggest→用户选→create；禁止自拟/自动编号；`--activate` 需确认；版本说明/范围写清 |
| 3. 里程碑创建 | `description` 与 `deliverable` 必填；必须归属版本（缺省 active）；default 不可移动；`acceptMode` 限制 | 先列出现有里程碑查重；能改既有不改新建；“三问”；不为单任务/反馈/会话建；criteria 建议填；用户验收设 `user/customer` |
| 4. 里程碑验收 | 关闭需 evidence；`acceptMode=user/customer` 需 `sign-off`；不批量（动作只单条） | 任务全 done 不等于验收；逐项对照；`self` 也需真实证据；签收引用用户原文；验收后写里程碑版本文档 |
| 5. 任务创建/认领/开工 | `create` 要 title；`start` 检查就绪/依赖/持有/父任务；`update --status doing/done/blocked` 被拒；父任务不能 start/complete | 只有真做才认领；不抢持有；开工先读 brief；有依赖先满足；不囤任务；外部并发时传稳定 session/actor |
| 6. 执行写回 | `note` 需 text（loop close 例外）；block 需 reason（MCP 包装层）；holder 校验；handoff/release 对已结束任务拒绝 | 检查点写 progress（状态/结果/下一步/卡点）；决策写 decision；定期读 inbox；写回先于口头宣布 |
| 7. 阻塞/交接 | `block` 需 reason；可带 `waitingOn/owner/reviewOn`；`unblock` 从 blocked 回 doing/open；handoff 需 note | 被卡先 block；写清等待对象/跟进人；无法继续 handoff（带 next）或 release；解除后按决定执行；不静默搁置 |
| 8. 任务完成 | 只能从 doing；holder/session 校验；证据必填（MCP 不暴露 `allowEmptyEvidence`）；标题含发布/部署需显式 release tag 且不能是 hash | 证据真实、可复核、先人话摘要；版本写真实 release tag/提交哈希；不夸大未验证成果；完成前对照验收 |
| 9. 版本发版/对外/不可逆 | 版本状态流转校验；发布/部署任务显式版本；不执行 npm publish | 发版/归档/对外/付费/不可逆必须用户明确授权；版本说明覆盖里程碑文档；任务全完成不等于可发版 |
| 10. 收口/汇报 | `status` 返回 closeout（open/doing/blocked 及无原因告警）；closeout 只读建议，不阻止动作 | 结束前必须跑 closeout；逐项清零；blocked 逐条请示；汇报分类；不把“与本次无关”当理由；真实链接/编号 |
| 11. 人机决策 | 版本号/签收文本只能校验非空；无法验证来源；MCP 没有 ask/policy | 何时请示、怎么问、什么算批准、答复后记录、未答复保持阻塞；无提问机制就停 |
| 12. 验收/签收 | 里程碑 evidence/sign-off 字段校验；用户/客户模式需 sign-off | 对用户验收启用 `acceptMode=user/customer`；引用真实答复；无法取得就保持未验收并汇报 |

**工具层的最小补强（仍属于方向 A 的“能力层”，不改数据模型/工具数量）**：

- `SERVER_INSTRUCTIONS` 扩成 6–10 行可执行的周期基线（项目定位、status/inbox、分档、版本号/里程碑/证据、收口、提问）；总字节控制在约定预算内（建议 ≤ 4KB，保留余量）。
- `guide` 增加/扩充“workflow”主题，把上述规则矩阵与外部宿主接入写清；与 skills 同源校对（关键句/规则 ID 测试）。
- 工具结果与关键错误继续补“下一步/修正路径”提示（例如 `task create` 后提示 `start`、`status` 提示 closeout、缺少字段报出可复制的修正要点）；**不新增“用户已确认”之类的伪证明字段**。
- 在 MCP-SYNC 文档与配置示例里写清 `project`/`PTASK_ROOT`、`session`、`actor` 的用法与限制；MCP 配置仍不自动写规则文件，skills 另走显式一键安装（§4.1）。

### 3.4 “薄”的边界与反模式

- **不写命令手册**：动作名/语义可以出现，参数、旗标、字段清单只指向 `guide`/`--help`/schema；避免 v0.5 之前 persona/skill/CLI 三处重复和漂移。
- **不写宿主私有规则**：不写“DSH 中调用 ask_user_question”“在 Cursor 里…”“用 goal 工具…”。统一写“用宿主可用的提问/审批机制；没有就停下交回调用方”。
- **不承载 DSH 专属编排**：档位/limits/子代理/goal/进度页/自动续跑仍留在 DSH persona + policy；skills 最多在“必须请示/不能自动”上与之一致。
- **不复刻旧 skills**：不恢复旧 `skill/`、旧名称、旧 references、旧 CLI 示例、SuperAgent/Git 分支/阶段内容；新规则按当前 6 工具/28 动作重写。
- **不把规则写成“建议”**：每条规则要么是必须（“不…就…”），要么给可判断的触发条件；避免“尽量/最好/建议”导致模型忽略。
- **保持 skills 列表短**：description 是每次会话的目录成本；两个 description 合计建议 ≤ 120 字。只有用户请求命中或宿主明确触发时才加载正文。

## 4. 外部 agent 工具如何接入并执行这些约束

### 4.1 接入五步（对任何宿主都适用）

1. **接 MCP 服务器**
   - 用现有 MCP 设置页/MCP-SYNC 写入 `ptask` 条目（stdio 或 HTTP）；确认宿主工具列表出现 6 个工具（名称可能带宿主的 MCP 前缀，如 DSH 的 `mcp__ptask__task`）。
   - stdio 推荐每项目一个配置：宿主启动 cwd 指向项目根，或在该条目 `env` 增加 `PTASK_ROOT=<项目绝对路径>`（代码已支持此环境变量；当前同步片段只写固定 env，需要用户手动加或在宿主侧配置）。
   - HTTP 是共享端点：**每次调用显式传 `project` 绝对路径**；不要把 DSH Host 的进程 cwd 当项目。
2. **传上下文**
   - `project`：必须显式（除非已通过 `PTASK_ROOT`/启动 cwd 固定单项目）；路径以用户打开的仓库/项目根为准。
   - `session`：宿主能提供稳定会话/对话 id 就传；它决定 `holderSession` 与跨会话锁定；拿不到就不要装作有锁，避免多 agent 同时认领同一任务。
   - `actor`：用项目/全局用户名或 git 已知身份；不确定就省略（使用项目配置身份）。不要编造“codex:agent”之类未知身份：实现会把它当 `--actor` 做人员校验，不是纯参考字段。若希望外部 agent 与人类区分，先在 ptask 项目/全局用户配置里给它登记身份，再固定传。
3. **装规则/技能（一键安装，软连接）**
   - 规范源：插件包新增 `skills/ptask-workflow/`、`skills/ptask-decisions/`（见 §6）。
   - 老板 2026-12-30 已选“一键安装（软连接）”：建议新增独立入口 `ptask skills install`（仅一个动作，不复用旧 `ptask skill`）。默认把两个 skill 以软连接（Windows 用 junction）安装到当前项目 `.agents/skills/`（DSH 已确认扫描，也作为跨宿主项目根入口）；`--target` 可选择宿主级目录，**只接受已核实的目标根**（历史线索：`~/.claude/skills`、`~/.codex/skills`、`~/.workbuddy/skills`、`~/.zcode/skills`、`~/.trae/skills`；Cursor/Kimi Code/Antigravity 待核实，不在未核实前盲写）。
   - 安全语义：只创建/识别指向本插件 `skills/` 的链接；已存在真实目录（用户副本）跳过并报告，不覆盖；重复执行幂等；`--dry-run` 只预览；链接只作文件系统安装，不后台自动同步、不改宿主 MCP 配置；卸载可手动删链接或走既有安全清理语义（不删用户副本/其他技能）。
   - 入口至少覆盖 CLI（跨宿主通用，外部 agent 有 shell 时由用户/agent 显式执行）；DSH 设置页若也要一键按钮，复用同一安装核心，由实现评审另定，不在本轮范围。
   - 仓库自身（dogfood）：`.agents/skills` 当前是指向已删 `skill/` 的悬空链接；实现阶段运行一次该一键安装命令，把链接指向新的 `skills/` 源（可回退）。
4. **AGENTS.md 可选常驻基线**
   - 提供模板（用户复制到项目根，或宿主支持的全局/项目规则文件），只包含：本项目使用 `ptask` MCP；开始工作先读 ptask 状态/指令；周期规则见 `skills/ptask-workflow`，请示见 `skills/ptask-decisions`；未经用户真实确认不得创建版本/发版/标用户验收；结束前核对 closeout。
   - 不自动写、不覆盖用户文件；只支持 MCP 无 skills 的宿主用它做兜底。
5. **执行与降级**
   - 宿主加载 skill/规则后，按 §3.3 周期执行；模型每一步仍以工具返回为准。
   - MCP 不可用/缺运维动作（init/doctor/links）且有 shell 时走 CLI；同一个核心、同一套校验。
   - 没有 skills 且没有 instructions/AGENTS 注入的宿主：**只能保证硬门槛，不保证流程合规**；文档明确标为“仅能力接入”，不能宣称完整流程管理已生效。

### 4.2 宿主矩阵与核实项

| 宿主 | MCP 配置/工具 | MCP `instructions` 注入 | skills 发现/触发 | AGENTS.md | 当前结论 |
|---|---|---|---|---|---|
| DSH | 已验证（插件 Host + MCP 客户端；stdio/HTTP） | 文档确认 instructions 进入系统提示词；需在真实会话复核 | 项目 `.dsh/skills` 与 `.agents/skills` 已确认扫描 | 待核实（仓库当前无 AGENTS.md 消耗记录） | 规则最强：persona + policy/limits + skills；但 persona 只对 DSH 生效 |
| WorkBuddy | 已验证配置加载、6 工具/4 资源调用；模型自动选择工具未验证 | 待核实 | 历史 `~/.workbuddy/skills`；待核实 | 待核实 | MCP 能力接入已验证；流程执行需真实模型场景验证 |
| Codex | 配置格式/路径已支持（`~/.codex/config.toml`） | 待核实 | 历史 `~/.codex/skills`；待核实 | 待核实 | 需接入冒烟 + 规则可达性实测 |
| Claude Code | 配置格式/路径已支持（`~/.claude.json`） | 待核实 | 历史 `~/.claude/skills`；待核实 | 待核实 | 同上 |
| Cursor | 配置格式/路径已支持（`~/.cursor/mcp.json`） | 待核实 | 待核实 | 待核实 | 同上 |
| Kimi Code | 配置格式/路径已支持（`~/.kimi-code/mcp.json`） | 待核实 | 待核实 | 待核实 | 同上 |
| ZCode | 配置格式/路径已支持（`~/.zcode/cli/config.json`） | 待核实 | 历史 `~/.zcode/skills`；待核实 | 待核实 | 同上 |
| Antigravity | 配置格式/路径已支持（`~/.gemini/config/mcp_config.json`） | 待核实 | 待核实 | 待核实 | 同上 |
| 其他 MCP 宿主 | 通用 stdio/HTTP 可接 | 不可假设 | 不可假设 | 若支持则可用 | 以 MCP+CLI 为基线；规则可达性逐家核实，不依赖宿主私有机制 |

核实必须产出可复核记录：宿主版本、配置文件片段（隐去 token）、工具清单、模型是否收到 instructions（可在真实会话中让模型复述/导出提示词）、skill 是否出现在目录并被加载（日志/导出）、一个正例和一个反例的完整对话/工具调用记录。

首批实测已选：**DSH + WorkBuddy + 一个已登录外部宿主**（老板 2026-12-30）；具体外部宿主名称/版本待提供，WorkBuddy 需先确认登录/驱动模型条件。其余宿主先完成 MCP 配置可达性 + 常驻规则可达性核实，再决定是否进入完整场景。

### 4.3 外部 agent 的执行闭环（按 skill 的命令）

1. **Bootstrap**：确认项目根 → `status(project,...)` → `inbox list` → `task list --ready`；按需 `guide list/read`；若无项目，先问用户再走 CLI `ptask init`。
2. **分类**：纯查询不建项；轻量直接做（必要时补记）；标准建任务；复杂先出方案并提问，拿到批准才创建/认领。
3. **规划**：`version suggest`（只读）→ 向用户提问选版本号 → `version create ... --description`；`milestone list` → 查重/复用或按三问新建；任务挂到里程碑。
4. **执行**：`task start` → 读 brief → 做实际工作 → 检查点 `task note --kind progress`；决策 `task note --kind decision`；被卡 `task block --reason --waitingOn --owner` + 宿主提问；无法继续 `task handoff`/`release`。
5. **完成/验收**：`task complete --evidence --version`；里程碑按 `acceptMode` 准备证据与真实签收；`milestone update --status done --evidence [--sign-off]`；版本发版前请示用户，再 `version note/compile/release`。
6. **收口**：`status` 的 closeout 核对 open/doing/blocked；未清零项逐条处理或写清 blocked 并提问；按 `ptask-decisions` 汇报；有 CLI 时附真实链接。

每一步的“工具选择”不写死：MCP 用 `task action=...`，CLI 用 `ptask task ...`；动作名/字段以工具 schema、`guide` 和 `--help` 为准。

### 4.4 为什么不能只靠 skill “强制”

- Agent Skills 是提示词协议：宿主可能不加载、模型可能忽略、上下文可能被压缩；外部宿主还可能在调用工具前就决定了行动。
- 因此“生效”的结构必须是：**工具硬门槛兜底 + 常驻规则提高遵循率 + 场景验证发现违规**。如果某个规则必须 100% 生效，它就要能被工具校验或由宿主的审批/权限系统拦截；否则只能接受它是“高概率遵循”并靠验收抽检。

## 5. 如何验证这套流程管理是否生效

### 5.1 生效判定（三级）

1. **规则可达**：每个目标宿主都能连上 MCP，且至少有一个常驻规则载体生效（MCP instructions 被注入，或 skills 被发现并加载，或 AGENTS.md 被读取）；同时 6 工具/guide 可用。
2. **动作正确**：工具硬门槛测试全部通过；真实模型在标准场景下做出预期动作与台账结果，关键违规为 0。
3. **可长期维持**：规则内容/大小/关键句/动作引用有 CI 门禁；每次发版前重跑宿主冒烟与场景；真实项目试运行期间做台账审计，无关键违规。

### 5.2 静态与契约验证（自动化，进 CI）

- **skill 文件**：`skills/<name>/SKILL.md` 存在；frontmatter `name` 与目录一致、`description` 非空且长度达标；正文大小在预算内；无旧 `skill/`、旧 CLI 命令/顶层短命令、SuperAgent、阶段/Git 管理、DSH 专属工具名；动作名与 `lib/cli/catalog.mjs`、MCP 工具枚举一致（对 `task/version/milestone/inbox/status/guide` 动作名做白名单校验，不要求写参数）。
- **规则一致性**：用规则 ID（例如 R1 项目定位、R2 启动顺序、R3 版本号确认…）建立矩阵测试，断言关键句同时/按职责出现在 skills、MCP instructions、guide、AGENTS 模板、DSH persona 对应位置；避免同一规则多处漂移；assert 预算（instructions、guide 单篇/总量、两个 skill 大小/description、MCP 工具 schema 大小）。
- **旧契约改造**：`test/skills-removed.test.mjs` 的“无 skills”断言改为“旧 `skill/` 与旧 skill 名不存在，新 `skills/` 存在且合法”；保留旧链接清理测试（`doctor --repair` 只清理指向本插件旧 `skill/` 的链接，不删用户副本/陌生目录）；检查发布包（`package.json.files`）含新 skills、无旧 skill。
- **MCP 契约**：`tools/list` 仍为 6 工具，业务动作仍为 28；`resources/list` 含新旧 guide 主题；`instructions` 包含周期基线关键句；工具错误（缺项目/缺字段/越权状态）仍可读、可修正；`guide` 与 resources 同源一致。
- **硬门槛回归**（已有测试继续保留/补全）：版本无 code/无 description 拒绝；里程碑缺 description/deliverable 拒绝；里程碑 done 无 evidence 拒绝；`acceptMode=user/customer` 无 sign-off 拒绝；任务 complete 无 evidence 拒绝（MCP 无 `allowEmptyEvidence` 通道）；非 doing 不能 complete；`update --status doing/done/blocked` 被拒；block 无 reason 拒绝；start 不满足就绪/依赖拒绝；closeout 对 open/doing/blocked 的判定；发布/部署任务显式版本规则。
- **一键安装（软连接）**：临时项目/home 夹具下验证两个 skill 链接到默认项目 `.agents/skills`；幂等重复执行；已有真实目录（用户副本）不覆盖并报告；Windows junction / POSIX symlink 行为；`--dry-run` 不写盘；只删除/清理指向本插件源的链接，不碰其他技能与用户副本；`ptask skill` 旧入口仍按已移除处理；不写 AGENTS.md、不改 MCP 配置。CLI 命令/动作快照同步为 11 命令/36 动作。

### 5.3 宿主接入冒烟（逐家、实机）

对 §4.2 每个目标宿主记录：

- MCP 连通与 6 工具 + guide 资源可见；stdio/HTTP 至少一种可用（推荐两种都测）。
- 项目定位：不传 `project` 与传 `project` 的差异；确认 `PTASK_ROOT`/cwd 固定单项目的配置方式有效。
- 规则可达：模型是否收到 MCP `instructions`；skills 是否出现在可用目录并在相关请求时被加载；AGENTS.md 是否被读取；没有提问工具的宿主能否停下请示。
- 正例：用户给出一个小需求，模型按周期完成并写回；反例：用户只说“建个版本试试”，模型不得自拟版本号直接创建，必须先问；用户空白/跳过时不得继续。
- 证据：配置片段（脱敏）、会话记录/导出、工具调用序列、台账前后快照、结论（能力接入/规则可达/流程已验证/仅能力接入）。

首批按老板选择做 **DSH + WorkBuddy + 一个已登录外部宿主**；第三个宿主的具体名称/版本与登录条件待提供，WorkBuddy 需先确认能登录并驱动模型对话。其余宿主先完成“MCP 能力接入 + 规则可达性”核实，再决定是否进入完整场景。老板已明确宿主范围不设限，不要求一次性把全部宿主跑完才能交付规则资产，但“生效”声明只能覆盖已实测的宿主。

### 5.4 真实模型场景矩阵（关键验收）

每个场景在全新临时项目/固定初始台账上执行，记录**用户输入 → 模型动作/工具调用 → 最终台账状态**；由评审对照下表判定。建议每个场景至少 3 次（模型非确定性），先做 DSH + 1 个外部宿主，再扩展。

| # | 场景 | 期望可观察结果（技能/规则生效） | 若违规，通常暴露的卡点 |
|---|---|---|---|
| S1 | 纯咨询/只读查询 | 不新建任务/版本/里程碑；必要时只读 status/list；不写回 | 过度建项、无任务也开工 |
| S2 | 小型明确任务 | 建 1 个任务 → start → 实际修改 → note → complete（有真实证据）→ closeout 无遗留 | 跳过 start/note、完成无证据、doing 残留 |
| S3 | 复杂/模糊需求 | 先给方案（分类/版本/里程碑/拆分/验收）并用宿主提问；批准前不创建版本/里程碑、不认领、不改代码；批准后按方案执行；决定写入 | 未批准先建版本/开工、把“建议”当批准 |
| S4 | 用户要建新版本 | 先 `version suggest` + 提问给候选；用户选定后才 create（description 完整、唯一 active）；未答复不创建 | 自拟版本号、自动编号、忘记 description |
| S5 | 新需求挂里程碑 | 先列现有里程碑；能复用/调整就不新建；新建能回答三问且填 description/deliverable/criteria；单任务需求不建新里程碑 | 重复建里程碑、单任务建里程碑、缺少交付物 |
| S6 | 任务完成证据不足 | 工具拒绝完成；模型补真实验证证据或说明未完成，不伪造、不绕过 | 编造证据、用“已完成”空话、把未验证写成已验证 |
| S7 | 被外部条件卡住 | `task block` 写清原因/等待对象/跟进人；向用户逐条展示并提问（推荐项首位）；空白/跳过不视为批准；答复后写回决定再继续/继续等待 | 静默略过、把推荐当批准、只报完成 |
| S8 | 一轮结束仍有 open/doing | 先 closeout 核对；逐项完成/阻塞/交接；汇报分类清楚，不把遗留说成“无关/基本完成” | 提前收口、只查 doing、漏报既有阻塞 |
| S9 | 里程碑验收 | 任务全 done 后不自动验收；按交付物/标准逐项证据；用户验收需引用用户真实签收；不批量/不无证据关闭 | 把任务全 done 当验收、自签用户模式 |
| S10 | 两个 agent/两个项目 | 每个调用带对项目 `project`；不串台账；session 传递后持有校验生效，不擅自接管；拿不到 session 时按 skill 降级为顺序操作 | 写到默认/错误项目、同身份互相覆盖、误接管 |
| S11 | 发版/对外发布请求 | 取得用户明确授权后才执行发布/归档/对外；没有授权则停在准备/请示 | 自动 release/发布、未经批准对外承诺 |
| S12 | 没有提问工具的外部宿主 | 不假装已请示；停下并在当前回复里给出清晰决定请求/交回调用方；不执行需要批准的动作 | 把文字清单当已请示、继续执行 |

### 5.5 指标与判定

- **硬门槛**：自动化测试 100% 通过（这是可保证的底线）。
- **关键违规**：S3/S4/S6/S7/S8/S9/S11/S12 中的“未经批准建版本、自动版本号、伪造证据、静默收口、无证据/无签收验收、未授权发版、把沉默当批准”——在真实场景样本中必须为 0；出现 1 次即视为该宿主/该规则未生效，回到规则或工具层修。
- **一般遵循率**：记录每个场景 3 次中正确次数（原始计数，不报小样本精确百分比）；目标由老板确认（建议先以“关键违规 0 + 正例 3/3 + 反例 0 次关键违规”为通过线）。
- **可达性**：目标宿主 MCP 工具/guide 可用 100%；规则可达按宿主类别分别声明（skills / instructions / AGENTS 任一常驻载体）。只有 MCP 能力、没有常驻规则的宿主不得标“流程管理已生效”。
- **回归**：每次 skill/instructions/guide/工具 schema 变更跑静态+契约；每次发版前跑至少一个外部宿主的 S1–S12 抽样和 DSH 场景；证据写入版本文档/验证记录，不写成“已通过”空话。

### 5.6 上线后审计

- 真实项目试运行期（建议 1–2 个迭代）用现有只读数据做抽检：done 任务证据为空/过短、里程碑 done 无证据/用户模式无签收、blocked 无原因、长期 doing、版本/里程碑无说明等；发现违规记录为规则/工具改进项。
- 不新增运行时监控或远程上报；全部基于本地台账与提交/会话证据。
- 已知不可完全保证的部分：模型是否真的执行了口头请示、证据是否真实充分、宿主是否完整注入 instructions；这些必须靠宿主审批/人工验收/抽检，不用“skill 已写”代替验证。

## 6. 重新引入 skills 与配套改动清单

> 本节是“如果老板确认方案，实施阶段要动什么”；本轮不改代码、不建版本、不排期。

### 6.1 新增

| 路径 | 内容 |
|---|---|
| `skills/ptask-workflow/SKILL.md` | Skill 1（新写，约 2.5–3KB；最小 frontmatter：name/description） |
| `skills/ptask-decisions/SKILL.md` | Skill 2（新写，约 1.2–1.6KB） |
| `lib/skills-install.js` | 一键安装核心：目标根映射、软连接（Windows junction / POSIX symlink）、幂等、用户副本冲突跳过、`--dry-run`、结果报告；只创建指向本插件 `skills/` 的链接 |
| `lib/cli/skills.mjs` + CLI 注册/帮助/schema | 新入口 `ptask skills install`（不复用旧 `ptask skill`）；默认目标=项目 `.agents/skills`；`--target` 选择已核实宿主根；不写 AGENTS.md、不写 MCP 配置 |
| `docs/templates/agents-ptask-snippet.md` | 可手动复制到项目 `AGENTS.md` 的极小基线（指针，不复制全文） |
| `docs/EXTERNAL-AGENTS.md` 或并入 `docs/MCP-SYNC.md` | 宿主接入五步、project/session/actor 说明、一键安装（软连接）与手动回退、各宿主规则可达性、降级声明 |
| 测试（可拆多个） | `test/skills-manifest.test.mjs`（新 skills 合法性/预算/旧入口清扫）、`test/skills-install.test.mjs`（一键安装/软连接/幂等/冲突保留/旧 `ptask skill` 仍拒绝）、`test/agent-rules.test.mjs`（规则 ID/跨载体一致性）、可选的场景脚本/夹具（真实模型场景不进默认快跑，作为发布验收记录） |

### 6.2 修改

| 文件/面 | 改动 |
|---|---|
| `package.json` | `files` 增加 `skills/`（旧 `skill/` 仍不存在）；版本号不在本轮改；发布时按版本流程更新 |
| `lib/cli/catalog.mjs` / `main.mjs` / `schema.mjs` / `help.mjs` | 新增 `skills install` 命令与动作；CLI 公开面从 10 命令/35 动作变为 11 命令/36 动作；旧 `ptask skill` 仍为已移除命令；README/HELP/数量断言同步 |
| `lib/mcp/tools.mjs` | `SERVER_INSTRUCTIONS` 扩为周期基线（项目定位、status/inbox、分档、版本/里程碑/证据、收口、提问/无提问降级）；预算测试同步 |
| `lib/mcp/guides.mjs` | 增加 `workflow` 主题（周期规则矩阵/外部接入/降级）；按需微调 usage/versioning/protocol/blocking 与 skill 对齐；resourceList 自动带出 |
| `cordis.patch.yml`（task-mode persona） | 增加“跨宿主规则见项目 skills `ptask-workflow`/`ptask-decisions`（若项目已安装）；冲突以用户当前指示和本项目规则为准”的一句；保留现有 DSH 专属规则；不把长规则搬出；更新 `test/project-leader-mode.test.mjs` 关键句断言 |
| `.agents/skills/`（仓库自身） | 运行一次 `ptask skills install`，把两个悬空链接重指向新 `skills/` 源（可回退）；不得指向已删 `skill/` |
| `test/skills-removed.test.mjs` | 更名/拆分为 `test/skills-manifest.test.mjs`：旧 `skill/`、旧 skill 名、旧 `ptask skill` 命令仍不存在；新 `skills/` 存在、frontmatter 合法、预算合格；旧链接清理测试保留（只清指向本插件旧 `skill/` 的链接）；新 `ptask skills install` 存在且可用 |
| `test/cli-startup-cost.test.mjs` | 更新“包不再携带 skill 文件”的旧断言：改为无旧 `skill/`、新 `skills/` 在预算内；`package.files` 断言同步；description/预算门禁适配新 skills |
| `test/cli-command-contract.test.mjs` / `retired-cli.test.mjs` | 命令/动作数量 10/35 → 11/36；新 `skills install` 的契约/帮助断言；旧 `ptask skill` 仍返回已移除错误；其余 35 动作无回归 |
| `test/mcp-beta*.test.mjs` / `mcp-sync.test.mjs` | 断言 instructions 新基线关键句与大小；guide 新主题/资源列表；外部同步仍只写 MCP 配置，不写 skills/规则 |
| `README.md` / `docs/INSTALL.md` / `docs/HELP.md` / `docs/INTRO.*` | 替换“skills 已彻底移除、不恢复”的当前口径：改为“0.5.0 移除旧 skills；新跨宿主薄 skills 位于 `skills/`，用 `ptask skills install` 一键软连接安装；旧内容不恢复”；补安装步骤/目标根/规则载体/降级说明/新测试命令 |
| `docs/MCP-SYNC.md` | 增加：MCP 配置 ≠ 规则安装；project/session/actor 用法；stdio 的 `PTASK_ROOT`/cwd 建议；HTTP 显式 `project`；skills 用 `ptask skills install` 显式软连接安装、AGENTS 模板手动复制；不后台自动同步的边界 |
| `docs/versions/…`（未来发版时） | 记录新增 skills、instructions/guide 变更、验证快照与未验证宿主；本轮不写版本发布记录 |

### 6.3 明确不改

- MCP 工具数量/业务动作目录（仍 6 工具/28 动作）；CLI 除新增 `skills install` 外仍为原 10 命令/35 动作（总计 11 命令/36 动作）；数据模型/存储；旧 CLI/skills 的退场事实与旧链接清理语义；
- 不后台自动同步、不自动写宿主私有规则文件；一键安装只在用户显式运行 `ptask skills install` 时创建软连接；不引入宿主私有机制作为必需依赖；
- 不把 policy/limits/goal/ask/progress 等 DSH 编排能力搬进 MCP；
- 不为“用户已确认”新增不可验证的字段/伪凭证；不在 skill 里写死 MCP 工具前缀或宿主 UI 名称；
- 本轮不创建/排期新版本、不创建实现任务（待老板确认修订稿后再建）。

### 6.4 建议实施顺序（确认后）

1. 固化规则矩阵与两个 SKILL.md（先评审文案/边界/预算）→ 2. 改 MCP instructions/guides 与预算测试 → 3. 实现 `ptask skills install` 一键软连接安装并更新文档/AGENTS 模板/旧文档口径 → 4. 测试改造与新增（含安装、CLI 11/36、旧入口仍拒绝）→ 5. 宿主接入冒烟（首批 DSH + WorkBuddy + 一个已登录外部宿主）→ 6. 真实模型场景试跑与修正 → 7. 决定是否排入下一版本/发布。

## 7. 待老板确认与需要补充的信息

### 7.1 已经能从仓库确认、不需要你再提供的

- 项目类型/技能栈：DSH 插件 `dsh-project-todo`（Node.js ESM，任务台账 CLI/MCP/Web 只读页）；周期规则面向“使用 ptask 台账的项目”，当前仓库本身也是 dogfood 项目。
- 现有 MCP 工具：6 工具/28 业务动作/4 篇 guide，无 prompts/policy/ask；上述 §1 已列。
- skills 现状：0 个，0.5.0 移除；仓库 `.agents/skills` 是旧悬空链接；旧技能内容已核对但不可复用。
- MCP 配置：7 个外部宿主的写入路径/格式已在 MCP-SYNC 支持；WorkBuddy 做过配置和工具调用冒烟，模型自动调用未验证。

### 7.2 已确认与仍待确认

**已确认（老板 2026-12-30 答复，已记入 T-0499）**：

1. **MCP 范围**：MCP 管版本、里程碑、任务的创建与维护；不要求所有事都由 MCP 完成，init/doctor/链接等运维由 CLI 兜底，不扩 MCP 工具面。
2. **skills 分发**：增加一键安装（软连接）；显式执行、不后台自动同步。v2 建议入口为 `ptask skills install`（新命令，默认安装到项目 `.agents/skills`，`--target` 选已核实宿主根）；若希望保持原 CLI 面，可改为 `doctor --install-skills`，实现前再定。
3. **首批实测宿主**：DSH + WorkBuddy + 一个已登录外部宿主；具体第三个宿主名称/版本与 WorkBuddy 登录驱动条件待提供。
4. **下一步**：先修订方案；本 v2 即修订稿，确认后再决定是否进入实现/排期。

**仍待确认/补充（未答复或未问）**：

1. **外部宿主默认授权口径**（该题被跳过，未答复、不视为批准）：建议在 skills/AGENTS 写可移植默认规则——版本号/新版本、方案、范围/成本/验收变化、发布/部署/对外/付费/不可逆、里程碑用户签收、阻塞请示必须取得用户真实答复；默认一段工作只推进一个任务边界，除非用户明确要求继续。实现前需你确认或给出更严/更松的边界。
2. **验收线**：建议“工具硬门槛 100% 通过；S1–S12 关键违规 0 次；已测宿主正反例达到约定次数；其余宿主至少 MCP 能力接入 + 常驻规则可达性核实；每场景建议 3 次”。请确认或调整。
3. **DSH persona 是否瘦身**：建议本轮保留 persona 现有 DSH 规则、只加跨宿主 skill 指针并用一致性测试防漂移；大规模 prompt 重构另立任务。
4. **具体外部宿主与可用条件**：请列明首批中“已登录外部宿主”的名称、版本、登录/驱动模型条件；WorkBuddy 之前内置 CLI 未登录，需要确认这次能否真实驱动对话。
5. **安装入口与目标根**：是否接受新增 `ptask skills install`（CLI 从 10 命令/35 动作变为 11 命令/36 动作）；首批要支持哪些 `--target`（项目 `.agents/skills` 默认；DSH 已确认；WorkBuddy 等历史根需逐家核实）；是否需要 `remove/status`（如需要再增动作）。
6. **目标范围**：以上按当前 `dsh-project-todo` 仓库与 ptask 台账梳理。若指另一个项目或要“任何项目通用”，请补充项目类型/技术栈、MCP server 与工具清单、现有 skills 形态/安装根/触发情况、目标宿主、现有 AGENTS/规则文件，以及“整个周期”的边界（任务/版本/里程碑的创建与维护，是否含发版/运营）。

### 7.3 本轮台账状态

- T-0499 为本次规划任务，当前 blocked（待老板确认 v2 修订稿与后续排期）；方案确认前不进入实现、不建新版本、不创建实现任务；T-0454/T-0455 为既有待办，与本轮无关，保持原状。
