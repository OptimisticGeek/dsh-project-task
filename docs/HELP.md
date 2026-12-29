# ptask 使用帮助

> 面向使用者和代理的场景说明。命令与参数用 `ptask --help`、`ptask help --all` 或 `ptask schema --json` 查询；完整行为以 [设计规格](../SPEC.md) 为准。

## 1. 先理解边界

ptask 把跨会话的目标、任务、阻塞、交接和完成证据放在项目 `docs/ptask/`，由 `ptask` CLI 与 DSH「任务」页共同读写。

- 它不是每个动作都必须登记的流水线，也不是需求管理、测试用例、业务验收或发布审批系统。
- 日常只需要：看摘要、看队列、看任务、开始、完成留证、必要时写回。**其他能力全部是按需使用的，不学也能完成日常任务。**
- 只有当前会话的计划用 `todo_write`；当前工作长期有效、需要跨会话接手时再用 ptask。

## 2. 选择流程

| 情况 | 默认做法 |
|---|---|
| 纯问答、解释、一次性只读检查 | 不建项，直接完成 |
| 结果直白、低风险可逆、一次可完成 | 轻量快车道：先做并验证，再 `create` + `done --backfill --version <版本> --evidence "..."`；不伪造中间进度 |
| 目标清楚，但跨多步、跨会话或需接手 | 标准协作：只拆必要的任务，按真实状态写回，在范围或成本变化时请示 |
| 需求模糊、跨能力面或角色、影响重大或不可逆 | 先梳理目标、方案、验收和取舍，确认后再开发；不提前认领或改代码 |

不要机械用量化指标判断复杂度。事情做大了可以升级流程，澄清后也可缩小范围。规则来自通用技能 [SKILL.md](../skill/project-task-board/SKILL.md)，当前用户指示和项目私有规范优先。

## 3. 日常推进

```bash
ptask status
ptask ready --limit 3
ptask show T-0007
ptask create --title "导出接口支持分页" --priority P1
ptask start T-0007
ptask note decision T-0007 "选择分页导出，避免一次性占用过多内存"
ptask done T-0007 --evidence "接口测试通过，覆盖分页越界用例" --version v0.1.0
```

- `create` 默认把当前用户与当前会话登记为负责人，但状态仍是未开始并直接进入就绪候选；负责人只是默认归属，未开始时任何其他会话或任何人都可直接认领并接管归属，不需要 release、takeover 或 `--force`。需要创建时直接指派给他人可用 `--holder`；`--claim` 仍兼容。
- `start` 才占用任务并返回开工简报；已在本人名下时重复调用不会重复占用。不要抢别人持有的任务，`--force` 只在用户明确要求时使用。
- **只在有长期价值时写回**：方案变化写决策；卡住写 `block --reason`；换手或收工写 `release --note`；没有写进度不算失职，失真的是状态长期不实或完成后不写回。
- `show` 默认摘要；`--context` 看关系和阻塞，`--full` 才展开完整备注与历史。不要默认读原始 JSON 或倾倒历史。
- 完成、补记和强制操作都应按实际事实使用。证据可以是验证输出、测试摘要、可复核产物或业务确认，但必须切题。

### 阻塞、释放与接手

- `ptask block <id> --reason "等什么"`：从 `open|doing` 进入 `blocked`，原因写入未关闭事项；`unblock` 恢复，有持有者回 `doing`，否则回 `open`。
- `ptask release <id> --note "下一步"`：把 `doing|blocked` 交还为 `open`，保留「中断于…」的进度与交接说明，下一位 `start` 会看到。

## 4. 完成与证据怎么讲

当前存储只有一种 `done`。它不自动等于业务验收或发布许可，汇报时要区分事实：

| 风险／变化 | 最小充分证据 |
|---|---|
| 简单、可逆、结果直白 | 一条切题结果，如校验输出或代码检查摘要 |
| 改变可观察行为、需要接手 | 关键验收点的可复核证据：命令、用例、运行版本或产物 |
| 高风险、不可逆、外部验收 | 独立验证或真实业务确认；发布授权另行取得 |

- 汇报先说清做了什么、达成什么结果，再给证据；不把备注、进度或提交记录直接当验收证据。
- 写回 `done` 时，`--evidence` 先用一句人话概括用户或读者能直接看到的结果与验证结论，再用分号补充可复核的命令、测试矩阵、产物或用例；内部重构、文件清单、提交哈希等技术明细放在后面，作为可追溯的验收记录，不要抢在结果之前。
- `--version` 写可识别的发布版本或真实提交哈希（如交付进 `v0.1.0` 就写 `v0.1.0`）。`HEAD`、工作区、未提交、未知等只是低信息占位，不是交付版本；页面会省略这类版本标记，但台账仍保留原始记录。`done --version` 是任务完成证据的交付版本，不是版本域本身：它不会创建/推进版本，版本说明与发版动作也不会改写任务的 `doneVersion`（区别见 [VERSIONING.md](VERSIONING.md) §7）。
- “功能正确并上线”需要同时有功能验证和上线证据；内部回归通过不能代替上线证明。
- 没有证据的条件就是未证实。不编造日期、比例、工期、版本或链接。

## 5. 归档、时间线与页面

- 负责人/指派人名称**忽略大小写**：`Alice`、`alice`、`ALICE` 是同一个人。认领、开始、释放、完成、git 作者校验、人员选项/筛选/统计都按此规则；同一人跨表面只呈现一个规范拼写，顺序为**配置用户名（插件设置）> 现有任务最常见拼写 > git 作者拼写**，`whoami` 与看板、列表、人员统计、新写入共用同一规则；CLI 会把新写入规范为同一拼写，旧数据混合大小写可用 `ptask admin repair-people --person <规范拼写>` 修正。
- `done` 只改任务状态，不会自动归档。非 `default`（需求池）里程碑的全部任务完成后，先询问用户，得到同意再用 `ptask admin archive-batch --milestone <M>`；需要时可 `admin unarchive` 恢复。归档是信息生命周期管理，不是质量结论。
- **任务不强制绑定分支（4.4.0）**：在 git 仓库建单默认 `branch=null / branchSource=unbound`，不继承当前分支；`--branch` 只是可选参考元数据（`update <id> --branch ""` 清除），不限制开工、写进展、阻塞、完成、编辑或删除，也没有错分支警示。旧自动继承/legacy 绑定读取时视为未绑定，仅真实登记的工作树保留分支簿记；`doneBranch` 只记录完成时实际检出的分支。详细契约见 [PROJECT-LEADER.md](PROJECT-LEADER.md)。
- **长期无写回的 `doing` 会自动回收占用，而不是自动完成**：默认租期 6 小时（`docs/ptask/config.json` 的 `reclaim.enabled`、`reclaim.afterMinutes` 可关闭/调整）。任何普通 ptask 项目命令、进度页轮询及 DSH 进度观察都会先惰性检查。过期任务回到「未开始」、清空负责人、保留原进展，并在待决事项/时间线追加 `[自动回收]` 交接说明；不会改成完成/归档/阻塞。可用 `ptask admin reclaim-stale --dry-run` 预览、`ptask admin reclaim-stale` 手动触发；设置 `PTASK_RECLAIM=0` 临时关闭，`PTASK_RECLAIM_AFTER_MS` 仅供测试或高级调参覆盖租期（毫秒）。
- **常驻守护进程（4.5.0）**：普通短命令首次调用自动启动仅依赖 Node 的常驻 worker，后续 `create/start/note/done/show/list` 等在**同一 PID** 执行，不再每次重复加载 CLI；`ptask daemon status|start|restart|stop` 管理，`ptask daemon run` 用一条常驻连接从 stdin JSONL 执行多条命令并逐条输出 NDJSON，适合代理循环，避免逐条启动客户端进程。`PTASK_DAEMON=0` 禁用代理直跑（启动失败也会自动回退直跑），`PTASK_DAEMON_DIR` 隔离运行目录，`PTASK_DAEMON_IDLE_MS` 可选空闲退出（默认一直常驻）。升级后版本不匹配自动替换旧 worker；详见 [常驻守护进程](DAEMON.md)。
- **4.8.0 稳定性与体验优化**：Node 22 下 `node:sqlite` 实验警告不再污染 `--json` stderr 错误契约；自动回收改为在场感知且纯读命令默认不触发清扫（`--no-sweep` 可显式跳过）；daemon 增加 `lib/` 代码指纹自检（`daemon status --json` 的 `codeStale` 与 `doctor` 的 daemon 检查会提示 restart）；新增 `ptask ping` 续租心跳、`admin history-prune`（默认预览、`--confirm` 删除、可配 `history.retentionDays`）、`doctor` 历史条数/体积展示；DSH 宿主发布存活登记 `~/.config/ptask/host-agents.json` 并提供 `/sessions/alive` 查询，`session`/takeover/reclaim 优先采信；进度页新增「正在做」「接下来」两段（需求池/折叠里程碑下的进行中与待开始任务直接可见，显示 `负责人@会话短码` 与最新进展）。
- 在线时间线存于全局 SQLite 的 `history` 表，与对应业务增量同事务；`ptask timeline` 查看，`admin timeline-clear --confirm` 清空该项目历史行。旧 `history.jsonl` 仅在首次迁移时读入并在导入成功后删除，不再作为在线日志；备份包以 JSON 数组携带时间线。
- DSH「任务」页是**只读视图**：只展示任务事实、详情和推荐，不修改任务，也没有开始、完成、新建、编辑、阻塞、指派、归档等按钮。所有任务操作统一由 Agent 使用 `ptask` CLI 执行；页面不会自动轮询，CLI 改动后点「刷新」即可看到最新状态。页面只保留聚焦看板与任务全景两个只读入口。
- **聚焦看板（默认主视图）**：只告诉你当前最值得关注的任务及最多两条“其他可开始的任务”，显示标题、优先级、负责人、说明和状态；有自己正在推进的任务时优先展示它，否则推荐一条就绪任务。已完成和已取消不进入推荐。页面不展示任何 `ptask` 命令、参数或操作步骤；命令由 Agent 根据技能规则自行使用。
- **任务全景（次入口）**：字号、行高和间距更紧凑，一屏能看到更多任务。按“版本包含里程碑，里程碑包含任务”展示全部任务（含归档）：每个版本是一个分组（版本头显示版本编码/名称/生命周期状态：规划中/进行中/已发版/已归档，active 版本高亮），版本内每个里程碑是可折叠的分组卡（加粗里程碑名与版本内标签如 v0.1.0-M2、里程碑进度与可点击标题），里程碑下再以缩进树形列表列出任务（父任务下再缩进子任务）。未归版本的里程碑（`default` 需求池，显示为「需求池（未归版本）」）置底单独成组，不纳入版本进度/版本清空。折叠里程碑只隐藏它的任务区。只有最底层叶子任务显示带颜色的文字状态（进行中／可开始／受阻／已完成／已取消）；版本、里程碑、父任务只显示多段颜色的进度条和完成数，不显示任务状态文字。叶子行保留 ID、标题、P0–P5 优先级、负责人、更新时间与完成版本，其余看详情；**界面、详情和 `ptask` 命令均不再接受或显示标签／紧急程度**，不会留下空占位；旧版 `ptask tag` 与 `--tags`、`--urgency` 等选项会明确报错。
- **筛选**：任务全景顶部左侧是状态颜色单选，可选活跃（默认，只含进行中／可开始／受阻）、进行中、可开始、受阻、已完成、已取消或全部；同一行右侧只保留“按负责人筛选”。任务始终按“进行中 → 可开始 → 受阻 → 已完成 → 已取消”的状态顺序显示，默认不显示已完成和已取消。
- **插件 → 任务**：打开 DSH 插件页的「任务」详情，配置区会直接显示在简介下方，无需再点组件行。默认打开聚焦看板还是任务全景，以及任务全景在同一状态内按优先级／最近更新／创建时间排序，都在这里调整。视图切换也会记住最近选择，并与设置实时同步；状态和负责人筛选仍随用随切。这些显示偏好只保存在当前浏览器并对所有项目生效，不修改任务数据。同一配置区还可配置全局用户名、项目用户名（项目优先，留空继承全局；均未配置才回退 git 等原规则），导出／导入项目 JSON 备份，并管理随插件提供的技能。技能面板按项目和本机工具目录列出逐技能状态；点「安装 / 同步」把技能链接到该目录，遇到其他同名内容不会自动覆盖，确认可替换后才用「强制替换」。首次初始化全局库时，全局用户名默认取用户全局 git `user.name`（不取仓库本地名称）；可修改，也可清空，清空后会保持为空而不会在下次打开时被重新填回。
- 任务视图只接收显示偏好，不接受任务内容输入。想登记、推进或完成什么，直接告诉 Agent 想做什么，或让 Agent 自主推进，不需要自己记命令。导出 md／xlsx／html 只是读取和下载报告副本，不会修改任务；导出、刷新和详情是任务上下文操作，仍留在任务页。
- **任务是独立只读链接页，并串起项目结构**：旧 UI 弹窗已删除。推荐卡、备选、全景叶子/父任务项以及全景的总体进度、版本分组、里程碑标题都是普通只读链接；普通左键由 DSH 原生机制在右侧栏 Browser 打开，与正文消息链接一致（遵循 Chat 的链接打开位置偏好）。打开后可沿面包屑、关联图谱归属节点、里程碑卡与任务行在项目总览、里程碑、任务之间跳转，并用页面“返回/前进”或浏览器历史回到原页面。也可用 `ptask detail link <任务编号> --markdown` 取得任务直达地址；地址目标与各视图说明见 [DETAIL.md](DETAIL.md)，缺陷与验证见 [4.1 迭代说明](ITERATIONS.md) 与 [4.2 反馈迭代说明](ITERATIONS-4.2.md)。
- **结论随状态回答不同问题**：进行中答“现在在做什么”并优先真实进展；没有写回进展时明确说只有任务说明、尚未记录实际进展。已完成答“交付了什么”并优先最终交付/验证证据，用短答加分点结果/验证呈现；阻塞答“卡在哪里、需要什么”；未开始答“接下来做什么”并说明尚无进展；取消说明原因或缺失。只用 `ptask note progress` / `done --evidence` 写回的事实，空话会被识别为没有可读内容，不会被包装成成果。
- **项目进度自动显示**：任务模式会话**在任务开始进入进行中时**自动在右侧展开并置前「项目进度」，页面本身按可见 3000ms、后台 10000ms 定时静默同步，**不显示任何同步状态文案或状态指示**。普通进展、决策、完成写回不会关闭重开或抢占其他标签；用户手动收起或关闭保持到下一次新任务开始，已在运行的会话挂载/返回时也会展示。列表固定按**进行中 → 待开始 → 阻塞 → 已完成**（已取消置后）排列，依赖阻塞的任务归入阻塞；最近一次任务开始前已完成的历史任务默认折叠为“展开历史已完成 N 项”，可按需展开/收起，刷新时仍保持展开状态直到重新打开页面。也可运行 `ptask progress link` 复制普通网址在任意浏览器查看，或点击任务页的“项目总览”。**唯一进度展示面即该 URL 页**：自定义主栏／右侧栏面板、会话自动显示开关与 `/progress-panel` 路由已删除；右侧栏引导胶囊「项目进度」点击后页内打开该页（不新窗口）。升级后重启本机只读服务以加载新页面；旧 DSH 进程若仍加载旧 Client，需要重载插件或重启 DSH 一次。
- 全局 SQLite 是唯一在线主库（默认 `~/.config/ptask/ptask.sqlite`），项目内不再生成或保留任务 JSON 快照文件。「插件 → 任务」配置区的「导出备份」只生成并下载 `ptask.snapshot` JSON；「导入备份」确认后用外部备份替换所选项目，不改写备份文件。命令行等价：`ptask admin backup-export --json`、`ptask admin backup-import <file>`。首次打开旧项目时若发现旧 `tasks.json`、`archive.json`、`milestones.json`、`tags.json`、`history.jsonl`，会事务导入 SQLite，**仅成功后删除原文件**；任一失败则全部保留并在错误中列出路径。项目自动发现与详情登记都查全局 SQLite，不要求快照存在。需要按行合并的任务记录仍可用 `admin export/import-file`；它们是数据交换，不是整库备份。

## 6. 可选能力：什么时候才需要

| 能力 | 用途与边界 |
|---|---|
| 版本、里程碑 | 版本 = 迭代/发布火车（默认 `v{x.y.z}`，**版本号必须由用户确认，禁止自动编号或自动创建版本**：先 `ptask version suggest` 取带理由的候选并用提问工具让用户选择，再以显式编码 `version create <已确认的版本号>` 创建，省略编码报 `INVALID`；项目 `versioning` 可配格式，`autoIncrement` 只影响候选顺序；版本号即发版号，同一时刻仅一个 active，planning→active→released→archived，基线 `v0.1.0` 不可删除）。**创建即写清预期目标**：版本创建 `--description` 必填（目标（一句话价值）/ 范围 / 验收口径），缺失报 `INVALID`；里程碑创建硬门槛 `--description`（预期达成什么结果与范围）+`--deliverable`（可验收的预期交付物）必填，缺失报 `INVALID`，`--criteria`（验收标准）建议填写、缺失只软警告。它们是版本说明 / 里程碑版本文档的预期目标，交付/发版时只对照预期目标写实际结果、不重新定义目标；版本说明未写时，进度页版本页「预期目标（版本说明对照）」与 `ptask version notes` 先展示版本预期目标（`--json` 含 `expected`），并提示交付后对照预期目标写实际结果。**版本文档按里程碑编写**：每个里程碑交付/验收时写 `docs/versions/${version}_M-xxxx.md`（如 `docs/versions/v0.1.0_M-0031.md`），任务不再写版本说明；版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿，发版时定稿并归档里程碑文档（写作标准与提示词见 [version-notes-prompt.md](templates/version-notes-prompt.md)，完整规则见 [VERSIONING.md](VERSIONING.md)）。**需求池（未归版本）**：`default` 里程碑显示名为「需求池」（内部编码 `default` 不变、`versionCode=null` 不归属任何版本、永远不可删除），用来收存临时想法、临时需求或创意。临时想法/需求/创意用 `ptask create --title "..."` 放入需求池（不指定里程碑，缺省归 `default`，不计入版本进度/版本清空）；版本迭代时从需求池**选择性认领**——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作可直接 `ptask create --title "..." --milestone <M-xxxx>` 挂当前版本里程碑。不强制建组织 |
| 父子任务 | 父任务是容器，状态由子任务汇总；只有真的需要汇总时才建层级 |
| 任务依赖 | `hard` 未完成才阻塞开工；`soft` 只是提示。任务默认独立，只建不做就不能开工的硬依赖 |
| 组织依赖 | 里程碑之间表达先后，只影响组织自身状态，**永不阻塞具体任务就绪** |
| 上下文 | 决策、进度快照、未关闭事项；数量超限时折叠，原文留在时间线。完整规则见 [协议参考](../skill/project-task-board/references/protocol.md) |
| 资料、前置条件 | 需要登记外部产物或“等某输入到位才能做”时使用；不要拿它们替代普通备注 |
| 因果 | 记录影响因素与链条，纯叙事，不影响就绪与优先级 |
| Git 关联、导出、批量维护 | 需要提交关联、盘点或报告时再查 `ptask help --all`；不要放进每个任务的必做流程 |

## 7. 配置与排障

项目配置 `docs/ptask/config.json` 可缺省。只保留生效项：路径、`batch.claimLimit`、`history.enabled`、`version.auto|require|gitDir`（任务完成证据的版本来源）、`versioning.format|pattern|autoIncrement|notesDir|archiveDir`（可选 `initial`；版本域命名与版本文档目录，默认 `v{x.y.z}`、`docs/versions`、`docs/versions/archive`）、`ui.enabled`、`context.maxDecisions|maxOpenLoops`、`reclaim.*`、`branchAudit.*`。归档始终手动；旧配置键不会改变行为，`ptask doctor` 会报告未生效的已停用或未知键；非法的 `versioning` 配置直接报 `PARSE_ERROR`（不静默回退）。已停用的 `ui.defaultTab` 会被忽略；首次默认打开聚焦看板，之后沿用浏览器保存的视图偏好（与插件配置区同步）。标签与紧急度已从任务视图、详情及 `ptask` 命令中移除；旧数据里的兼容字段不会展示。键的默认值见 [数据治理参考](../skill/project-task-board/references/governance.md)。

先运行 `ptask whoami` 和 `ptask doctor`，再查具体命令帮助。常见错误：

| 现象 | 处理 |
|---|---|
| `NOT_READY` | 看 `show --context`／`show --full` 的持有者、依赖、前置与组织状态；不默认强抢 |
| `CONFLICT` | 被持有、锁占用或重复操作；稍后重试或换任务 |
| `INVALID` | 参数或版本缺失；按错误消息补参数 |
| `version create` 报 INVALID（新建版本必须有明确目标） | `--description` 必填：补 `--description "目标/范围/验收口径"`（目标（一句话价值）/ 范围 / 验收口径），作为版本说明的预期目标；自定义格式同样必填 |
| `milestone create` 报 INVALID（必须有明确目标/交付物） | 补 `--description "预期达成什么结果与范围"` 与 `--deliverable "可验收的预期交付物"`（都必填）；`--criteria "标准1,标准2"` 建议填写，缺失只软警告 |
| `NO_PROJECT` | 确认当前目录或 `--root` 指向已有台账 |
| 技能未更新或看不到技能 | 在「插件 → 任务」配置区的「技能」段看逐技能状态，对目标点「安装 / 同步」；冲突项确认后可强制替换。同步后新开会话或重启目标工具。CLI 用 `ptask skill status/install/remove` |
| 页面无数据 | 确认任务页与 CLI 指向同一项目；CLI 写入 SQLite 后刷新页面 |
| 右侧栏链接打不开 | 先刷新任务页让 Host 重新确保只读服务；仍失败时检查 `ptask detail status` 与端口占用 |
| 用户名不符合预期 | `ptask whoami --json` 看 `personSource`；「插件 → 任务」配置区清空项目用户名可继承全局，两者清空回退 git |
| 升级时旧 JSON 导入失败 | 查看错误中列出的保留路径并修复／恢复旧文件后重试；失败时原文件不会删除，也不会留下不完整项目行 |
| 旧 JSON 修改未生效 | 项目内不再使用旧 JSON 作为在线数据或快照；请用外部备份通过「插件 → 任务」配置区或 `admin backup-import` 显式导入 |
| `SCHEMA_OUTDATED`（任务数据库仍为 v1 结构） | 阶段层已随 org v2 退役（2026-12-28 决策）；运行 `ptask migrate org-v2` 完成一次性迁移（先自动全量备份，`--dry-run` 可预览），历史里程碑归入基线版本 `v0.1.0` |
| 旧版本编码（如两段式旧版本）或旧历史基线提示需升级 | 运行 `ptask migrate version-v0.1.0 --dry-run` 预览，再 `ptask migrate version-v0.1.0`：先全量备份，把旧历史基线与旧两段式版本合并为唯一 `v0.1.0`（active、未发版、不可删除），幂等；历史 `doneVersion` 不改写 |
| `--stage`/`ptask stage` 报 INVALID | 阶段层已退役：层级改为 版本→里程碑→任务；任务归属改用 `--milestone <编码>`，批量归档用 `admin archive-batch --milestone/--version` |
| 临时想法/需求/创意放哪、何时进版本 | 先 `ptask create --title "..."` 放进需求池（缺省归 `default`，显示名「需求池」，不归属任何版本、不计入版本进度/版本清空）；版本迭代时从需求池选择性认领：`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 移入当前版本里程碑并推进；明确属于当前版本的新工作直接 `ptask create --title "..." --milestone <M-xxxx>` 挂当前版本里程碑 |

### 组织与版本命令速查（org v2）

```bash
ptask version create v0.1.0 --name "当前迭代" --description "目标/范围/验收口径" --activate   # --description 必填：目标（一句话价值）/ 范围 / 验收口径，作为版本说明的预期目标
ptask version list                        # 全部版本与进度（当前版本带标记）
ptask version get v0.1.0                  # 说明/进度/发版时间/里程碑清单
ptask version update v0.1.0 --description "..."
ptask version activate v0.2.0             # 唯一 active 发布火车（已有其他 active → CONFLICT）
# 里程碑交付/验收时先读创建时的预期目标，只对照它写实际结果（--description/--deliverable/--criteria），再写里程碑版本文档并默认同步版本说明（正文多行建议用草稿文件配合 --file <路径>；--text 需传入真实换行）
ptask version note v0.1.0 --milestone M-0031 --title "版本规则与版本文档" --text "## 关键变更
- 版本号统一为 v{x.y.z}，基线 v0.1.0 不可删除
## 验证
- node --test 通过"
ptask version notes v0.1.0                # 先输出预期目标；版本说明缺失时提示交付后对照预期目标写实际结果；查看版本说明/里程碑文档/归档副本（--json 含 expected）
ptask version compile v0.1.0              # 从里程碑文档汇总版本说明（主要变更/使用与验证/注意事项；--notes-file <path> 定稿，--force 覆盖人工定稿）
ptask version release v0.1.0              # 发版：对照版本预期目标定稿版本说明（写实际结果）、归档里程碑文档保留副本+manifest、盖 releasedAt（不执行 npm publish）
ptask version archive v0.1.0              # 归档（终态）
ptask version delete v0.2.0               # 其下须已无里程碑；v0.1.0 基线不可删除
ptask milestone create --name "里程碑甲" --description "预期结果与范围" --deliverable "可验收的预期交付物" [--version v0.1.0] [--criteria "标准1,标准2"]
ptask milestone list [--version v0.1.0] [--active]   # 按 版本→里程碑 分组；--active 只列进行中的里程碑
ptask milestone update M-0002 --status done --evidence "..." [--sign-off "..."]
ptask create --title "..."                   # 临时想法/需求/创意先放需求池（缺省归 default，不归属任何版本、不计入版本进度/版本清空）
ptask create --title "..." --milestone M-0002   # 明确属于当前版本的新工作直接挂当前版本里程碑
ptask update T-xxxx --milestone M-0002       # 版本迭代时从需求池选择性认领进当前版本里程碑并推进
ptask list --milestone v0.1.0-M2          # list/ready 过滤还接受版本内标签与唯一名称
ptask migrate org-v2 --dry-run            # 旧库一次性迁移预览（阶段层弃用）
ptask migrate version-v0.1.0 --dry-run    # 版本编码一次性迁移预览（旧历史基线与旧两段式版本 → 唯一 v0.1.0）
```

版本号规则、`versioning` 配置、创建时预期目标规则（版本/里程碑创建字段必填语义、版本说明未写时先展示预期目标、交付时对照写结果）、版本文档写作标准（10 条，含对照预期目标写结果与版本级重写）、模式 A/B 模板与示例、版本说明同步、发版归档与恢复详见 [版本规则与版本说明](VERSIONING.md)（先读 §1/§3.4–3.5/§4–§5/§7）与 [版本说明生成提示词](templates/version-notes-prompt.md)；编号规则与敏捷机制见[项目管理运行手册](PM-OPERATIONS-HANDBOOK.md) §3.5/§3.6。
