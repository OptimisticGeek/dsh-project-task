# ptask CLI 速查

> 机器可读的完整目录是 `ptask schema --json`；每个命令的准确参数与示例用 `ptask <命令> --help` 或 `ptask <命令> <子命令> --help`。本页只记日常路径和容易踩的语义，不复制整份参数表。

数据在 `docs/ptask/`；CLI 是唯一写入入口，所有变更走 `service.act()` 与同一把文件锁。DSH「任务」页只是只读视图，用于看聚焦推荐、状态与详情，不能替代 CLI 操作。

## 全局用法

```text
ptask <命令> [子命令] [参数] [--root DIR] [--by ACTOR] [--config FILE] [--json]
```

- 默认从当前目录向上找 `docs/ptask/tasks.json`，再到最近的 `.git`；都没有则用当前目录。`--root` 显式指向没有台账的目录会报 `NO_PROJECT`，`init/migrate/doctor` 例外。
- person 优先级：插件设置的项目用户名 > 全局用户名 > git `user.name`（本地仓→全局）> `--by/PTASK_ACTOR` 去工具前缀。历史 actor 仍按 `--by` > `PTASK_ACTOR` > git > session > fallback；设置用户名可在 `ptask whoami --json` 的 `personSource` 看到。人员字段保存不带工具前缀的 person；**负责人/指派人识别、`--holder`/`--claim`、持有者完成/释放校验和人员统计全部忽略大小写**，同一人只保存一个规范拼写；配置的用户名即使不是 git 作者也可用，git 作者仍可选。
- **会话标识与接管（4.6.0 起，4.7.0 引导式）**：`PTASK_SESSION` > DSH 注入的 `DSH_SESSION_ID`（`ptask whoami --json` 的 `session`/`sessionSource` 字段）。`start/done/release/takeover` 在无会话标识时于 stderr 警告「锁定保护不生效」（外部工具接入方法见 [tools.md](tools.md)）。任务记 `createdSession`/`holderSession`；`start/done/release` 被同一人的**另一会话**占用 → `SESSION_HELD`(11) 提醒（占用方短码 + 活动证据：ptask 心跳 / DSH 会话日志 / 任务写回）；`ptask session <短码>`/`ptask sessions` 查占用方活动，确认已结束后 `ptask takeover <id>` 接管（无需 --force；活动新鲜默认 5 分钟内拒绝，--force 兜底）。`list/show` 显示 `holder@短码`；历史逐条带 `session`，takeover 附证据快照。子代理有独立会话 ID，note/决策等增量写回不受限。活动信号只作证据不作结论——长任务静默期都会变旧。**4.8.0**：DSH 宿主插件发布 `~/.config/ptask/host-agents.json` 存活登记（pid 守卫）；可用时 `session`/takeover/reclaim 以宿主登记为权威（列出的活跃、缺席的已结束），不可用/宿主 pid 不在时回退三路证据；`ptask ping [--json]` 只续租当前会话心跳供长任务保持在场；`ptask session` 输出增加「宿主存活登记」行。
- `--json`：stdout 恰好一个 JSON 文档，诊断和错误走 stderr；错误形状 `{ok:false,code,message}`（SESSION_HELD 等附 `data`）。4.8.0 起 Node 22 的 `node:sqlite` 实验警告被入口过滤（`PTASK_SHOW_SQLITE_WARNING=1` 可恢复），stderr 仅保留命令自身输出；纯读命令（status/show/session/ping 等）不触发惰性回收清扫，`--no-sweep` 可显式跳过任意命令的清扫。
- 列表参数（如 `--criteria`、`--blocked-by`）支持逗号、顿号、分号或重复传参；PowerShell 下给含逗号的值加引号。
- `ptask --help` 只展示日常动作；`ptask help --all` 才列完整命令和兼容别名。
- **常驻守护（4.5.0）**：普通短命令默认自动把工作交给本机常驻 worker，首次自动启动，后续复用同一 PID；无需手工 `start`。`ptask daemon status|start|restart|stop [--json]` 管理；`PTASK_DAEMON=0` 当前调用直跑，`PTASK_DAEMON_DIR` 可隔离默认 `~/.config/ptask/daemon` 的运行状态。版本/协议不匹配时自动替换旧 worker。4.8.0：worker 启动时固化 lib/ 代码指纹，改代码未 bump 版本时 CLI stderr 与 `daemon status --json`（codeStale）、`ptask doctor` 会提示 `ptask daemon restart`。
- **批量/循环不要 N+1**：不要用 PowerShell/脚本对每个任务分别启动一次 `ptask task get` 或 CLI。若只需最近变化，用一次 `ptask timeline --limit N --json` 或单次聚合查询；若确需执行 N 条独立命令，用 `ptask daemon run` 在一条常驻连接上写 JSONL，逐行读 NDJSON `{id,ok,exitCode,stdout,stderr,elapsedMs,pid}`。每行可为 `["task","list","--json"]` 或 `{"id":"x","argv":[...],"cwd":"相对或绝对目录","env":{"KEY":"值","UNSET":null}}`；`env` 覆盖仅该行、`null` 删除继承键。命令非零只体现在该行 `exitCode`，不代表整批协议失败（合法批处理总退出码0）；非法JSON/空argv会返回 `ok:false,code=INVALID_JSON|INVALID_REQUEST` 且整批退出码2。默认常驻不自动退出；`PTASK_DAEMON_IDLE_MS` 可设空闲TTL。详见仓库 `docs/DAEMON.md`。

## 日常动作

| 命令 | 关键语义 |
|---|---|
| `ptask status` | 只读摘要与优先建议；有当前版本时显示「当前版本」行（编码/状态/任务进度） |
| `ptask ready [--limit N] [--milestone M]` | 只列就绪叶子：`open`、硬依赖全完成、必填前置满足、所属里程碑未归档（创建预指派不破坏就绪）。默认列 3 条 |
| `ptask show <id> [--context\|--full]` | 默认摘要；`--context` 关系视图；`--full` 完整详情与历史。旧名 `get` 仍兼容 |
| `ptask create --title "..." [--parent id] [--priority P0..P5] [--notes "..."] [--milestone M] [--holder X\|--claim] [--blocked-by id]` | 默认归属当前用户/当前会话为负责人，仍是未开始并进入就绪队列。默认归属不是锁：未开始时其他人或其他会话可直接认领并转移归属，无需释放、接管或 `--force`；进行中/阻塞后才有占用保护。ID 自动分配、不复用。`--milestone` 可用编码（M-xxxx）、版本内标签（v4.10-M1）或唯一名称；缺省进 default 收件箱 |
| `ptask start <id> [--full]` | 就绪检查 → 认领 → 返回开工简报；本人已持有且 `doing` 且同会话时幂等；被同一人的另一会话占用 → `SESSION_HELD`(11) 提醒（含占用方与活动证据，不静默抢占）；不就绪返回 `NOT_READY`(10) |
| `ptask takeover <id> [--full] [--force]` | 接管同一人另一会话占用的任务：先 `session <短码>` 确认对方已结束；无需 --force；占用方活动新鲜（默认 5 分钟）时拒绝，--force 兜底并记入历史；不跨负责人、不绕依赖/前置 |
| `ptask done <id> --evidence "..." [--version v] [--allow-empty-evidence] [--force] [--backfill]` | 默认仅当前持有者可完成（另一会话持有 → `SESSION_HELD`，先 takeover）；证据缺省时尝试 git 提交摘要，版本缺省时尝试 git 短 hash（JSON 带 `versionSource`，自动 hash 附 ⚠ 提示）。显式与自动证据均为空 → `INVALID` 拒绝，仅 `--allow-empty-evidence` 显式放行；标题含「发布/部署/release/deploy」的任务须显式 release tag（如 `v1.2.3`）作 `--version`，不接受 git hash。登记了工作树分支且未合并 → `INVALID`，先 `worktree mark-merged` 或加 `--awaiting-merge-owner <负责人> --merge-due <YYYY-MM-DD>` 显式登记等待。`--backfill` 只用于轻量补记且必须显式给版本 |
| `ptask block <id> --reason "..." [--waiting-on client\|boss\|tech\|other] [--owner X] [--review-on YYYY-MM-DD]` | `open\|doing → blocked`，原因必填并进入未关闭事项；可选结构化等待信息（`--waiting-on`/`--owner`/`--review-on`），`closeout`/`status` 按等待对象分组并标复核/逾期；旧任务无结构信息照常兼容（归「未分类」） |
| `ptask unblock <id>` | 有持有者回 `doing`，否则回 `open` |
| `ptask release <id> [--note "..."] [--force]` | `doing\|blocked → open`，保留「中断于…」的进度，说明写入未关闭事项，下一位 `start` 可见；**本就未被占用（open 且无持有者）时 no-op、不写库**（不再重复嵌套进度/未关闭事项）；另一会话持有 → `SESSION_HELD`：对方已结束就 takeover，仅放回池才 release --force |
| `ptask handoff <id> --note "..." [--next "..."] [--waiting-on "..."] [--force]` | 一站式交接：释放占用**并**持久化结构化交接（已做/下一步/等待谁/未关闭），下一位 `start` 简报逐字包含；持有者/会话守卫与 release 相同；本就未占用时仅记录交接 |
| `ptask session <id\|短码> [--json]` / `ptask sessions [--json]` | 查某会话（或全部最近会话）的活动证据与本项目占用；信号非结论；有宿主存活登记时优先采信权威结果 |
| `ptask ping [--json]` | 只续租当前会话心跳（不写任务内容、不触发回收清扫）；长任务静默期用于主动保持在场 |
| `ptask admin history-prune --older-than-days N [--confirm] [--dry-run]` | 清理项目历史旧条目（默认只预览，--confirm 才删除；`--before ISO` 或配置 `history.retentionDays` 亦可）；`doctor` 的 history 项显示条数/体积/保留策略 |
| `ptask reopen <id>` | `done\|cancelled → open` |
| `ptask note decision\|progress\|goal\|loop <id> "..."` | 决策追加；进度默认覆盖、`--append` 追加，写清状态、结果、下一步或卡点，不重复标题或空填「进行中」；goal 记录/清除目标（`--clear`，可选字段，`create --goal`/`update --goal` 同字段）；`loop --close N` 关闭第 N 项。折叠阈值默认 50／20 |
| `ptask inbox [ack\|done <编号\|--all\|子串>] [--task T-xxxx] [--json]` | 老板指令通道：老板直接编辑 `<项目>/docs/ptask/BOSS-INBOX.md` 追加指令（每行一条，支持 `-`/`*`/`1.` 列表，`#` 标题与空行忽略）；agent 每轮开始/恢复与重要检查点 `ptask inbox` 读取，**未读最高优先级响应**——能立即执行的执行并建任务跟踪，需决策的按请示规则处理；处理后 `ack`/`done` 写回，**`--task T-xxxx` 记录由哪个任务承接**（闭合「指令→任务」环，进度页可见链接）。状态存侧车 `.boss-inbox-state.json`，按内容哈希记，重排不丢状态，重复行共享状态。`status`/`closeout`/`next`/`continue`/`suggest` 都会提示未读数（仅提醒，不门禁；取活/建议命令在给出任务的同时提醒，JSON 带 `bossInboxUnread`） |

完成时若关闭的是非默认里程碑，CLI 会提示归档命令；**归档前先问用户**。`--force` 仅用于用户明确授权的越权操作或确信的跨会话兜底接管。

**标准证据模板**（长证据写文件，`--evidence-file` 读取，避免 shell 引号/编码问题；`--evidence` 与 `--evidence-file` 互斥；文件按 UTF-8 去 BOM 后原样入库，含换行）：

```text
改动：<改了什么、为什么>
验证：<命令 + 实际结果，如 node --test 266/266 exit 0>
版本：<发布版本或真实提交哈希>
限制：<未验证项 / 已知限制 / 后续建议>
```

## 查询与维护常用项

```text
ptask list [--status S] [--milestone M] [--blocked] [--ready] [--archived] [--query Q] [--limit N] [--all]
ptask create-batch plan.json [--format json|md] [--dry-run]
ptask update <id> [--title] [--priority] [--notes] [--goal] [--parent] [--milestone M] [--role] [--branch B] [--version] [--evidence]
ptask dep list <id>
ptask dep add <id> --blocked-by <depId> [--type hard|soft] [--note "..."]
ptask dep remove <id> --blocked-by <depId>
ptask suggest
ptask sync-parents [--dry-run]
ptask timeline [--type T] [--task id] [--limit N] [--all]
```

- `list` 默认只列摘要，按 版本／里程碑 分组；`--archived` 查归档；`--full` 才返回完整任务。不要把列表当交接材料。
- `update` 可修描述字段（title/priority/notes/goal/parent/milestone/role/branch）；**状态变化走专用动作**——`update --status` 只允许 `open`/`cancelled`，`doing`/`done`/`blocked` 会被拒绝并指路 `start`/`done`/`block`（避免绕过就绪检查、阻塞原因与交付门禁）。备注是覆盖式，改前先 `show --full` 或 `note progress --append`。
- 依赖方向是「前者依赖后者」；加边会做全图成环检查，成环不落盘。仅叶子可加任务依赖；归档的 `done` 任务仍可满足依赖。
- `create --blocked-by` 与建单**同事务**：依赖不存在时整单拒绝（`NOT_FOUND`），不会留下没有依赖边的孤儿任务。
- `create-batch` 批量规划建单：清单为 JSON 数组（或 `{ "tasks": [...] }`；`--format md` 时提取首个 ```json 围栏块）。每条 `{key?, title, parent?, priority?, notes?, milestone?, blockedBy?, branch?, role?}`：`key` 是批内临时引用（parent/blockedBy 可用 key 或现有 `T-xxxx` ID，支持前向引用），`milestone` 可用编码或唯一名称（阶段层已退役，`stage` 字段会被 INVALID 拒绝）；整表一次校验（key 唯一、引用可解析、批内无环）后**单事务提交**，任一条非法整批拒绝、不落盘；`--dry-run` 只预览计划。批量任务归属调用者、open+ready，开工仍需 `start`。
- `sync-parents` 只处理旧数据或子任务已归档导致父任务未收口的情况，日常父状态会派生。

## 可选能力：按需查帮助

这些能力不影响日常六个动作；只有场景需要时才使用，不要求全量建账。

| 域 | 入口 | 先记住这一点 |
|---|---|---|
| 版本（发布火车） | `ptask version create\|list\|get\|update\|activate\|release\|archive\|delete` | 编码 `v<主版本>.<次版本>`，**版本号即发版号**；同一时刻仅一个 active；create 自动编号（新项目从 v1.0 起）并自带「默认里程碑」；`--activate` 创建即激活（已有 active 时保留 planning 并警告）；v0.0 历史基线不可删除 |
| 里程碑 | `ptask milestone create\|list\|get\|update\|delete\|dep` | 里程碑必须归属版本（缺省用当前 active 版本）；**新建硬门槛：`--description`（目标）+`--deliverable`（交付物）必填**，`--criteria` 缺失只软警告；显示标签 `<版本号>-M<序号>`（v4.10-M1）派生自版本归属，内部编码 M-xxxx 不变；default 收件箱不归属版本、不可删除；组织依赖不阻塞任务就绪；closeout/status 附里程碑健康警告（单任务／待验收／长期停滞），只提示不门禁 |
| 迁移 | `ptask migrate org-v2 [--dry-run]` | 阶段层退役后的一次性数据库迁移：自动全量备份→丢弃阶段实体→历史里程碑归入基线版本 v0.0→tasks 表 stage_code 改 milestone_code；`--dry-run` 只预览。旧数据读时也会内存升级，但显式迁移才落盘 |
| 上下文 | `ptask note get\|decision\|progress\|loop` | 只记有长期价值的决策、进度、未关闭事项 |
| 资料 | `ptask res …` | 任务内清单，不是全局文档库；替换旧资料会留待复核提醒 |
| 前置条件 | `ptask pre …` | 多个条件 AND；除 `manual_confirm` 外实时判定；必填未满足会阻塞就绪 |
| 因果 | `ptask cause …` | 纯叙事，不影响就绪／排期；任务因果可镜像反向边 |
| Git | `ptask git link\|hook …` | 关联仓库或提交；非 git 环境降级，不阻断日常 |
| 分支/工作树登记 | `ptask worktree status\|audit\|record\|mark-merged\|cleanup-record` | 只登记 Agent 已用 git 完成的事实，ptask 不执行 git；`done` 对已登记未合并分支要求先 `mark-merged` 或显式 `--awaiting-merge-owner`+`--merge-due` 登记等待；`worktree audit` 只读扫描真实分支/工作树/脏文件/stash 并按落后+年龄分级逾期（`status`/`closeout` 读缓存、`doctor` 自动刷新） |
| 只读详情 | `ptask detail …` | 全局命令，不需要项目；链接只用返回的真实地址，见 [detail.md](detail.md) |
| 技能 | `ptask skill install\|status\|remove` | `--targets`、`--skills` 按入口和技能分别处理，见 [tools.md](tools.md) |

完整参数直接查对应命令帮助。状态机、依赖、简报和折叠规则见 [protocol.md](protocol.md)；配置与数据治理见 [governance.md](governance.md)。

**已从 CLI 移除：** 整个 `ptask tag` 域（`add/update/deprecate/list/todos`），以及 `--urgency`、`--tags`、`--tag` 参数和 `tag_done` 前置类型。`create/update/list/next/timeline`、`admin claim-batch/release-batch`、`pre add` 遇到这些旧参数会以 `INVALID`(5) 拒绝，不会静默忽略；普通文本/JSON 输出也不再包含紧急度或任务标签字段。

**已随 org v2 移除（2026-12-28 决策）：** 整个 `ptask stage` 命令族与 `--stage`/`--stages` 参数——层级改为 版本(version) → 里程碑(milestone) → 任务，阶段数据整体丢弃（一次性迁移见 `ptask migrate org-v2`）。`task create/update/list/ready`、`admin archive-batch` 遇到 `--stage`/`--stages` 会以 `INVALID`(5) 拒绝并指路 `--milestone`/`--version`，不会静默忽略。

## admin：显式维护与导入导出

```text
ptask admin archive <id>
ptask admin unarchive <id>
ptask admin archive-batch --ids a,b | --milestone M | --version v4.10 [--include-open]
ptask admin delete <id> [--cascade] [--purge]
ptask admin claim-batch [--limit N] [--force]
ptask admin release-batch
ptask admin check
ptask admin people
ptask admin repair-people [--person X] [--dry-run]
ptask admin timeline-clear --confirm
ptask admin export [--format md|xlsx|json|html] [--scope active|archive|all] [--template report|<path>] [--title "..."]
ptask admin templates
ptask admin import-file <file> [--format md|xlsx|json] [--dry-run] [--create-only]
```

- `reopen`、`unblock`、`timeline` 直接使用顶层命令；旧 `admin import` 和旧 `TODO.md` 专用导入已移除，统一用 `import-file`。
- **HTML 报告**：`--template report` 生成单文件离线报告；`admin templates` 列出内置模板路径，可复制后修改。模板数据契约在模板文件头注释中。
- **JSON 合并**：`export --format json` 导出完整记录；`import-file --dry-run` 先预览，正式导入按 id 幂等合并，失败行单独报告并使退出码非零。`--create-only` 用于跨项目复制，不按 id 覆盖。
- 清空时间线、永久删除 `--purge`、批量归档都先取得用户明确同意；时间线可能缺少旁路日志，不作为严格审计。

## 退出码与错误

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 通用错误；批量 JSON 导入含失败行 |
| 2 | 用法错误 |
| 3 | `NOT_FOUND` |
| 4 | `CONFLICT`（被他人持有、锁占用、重复关系等） |
| 5 | `INVALID`（参数或状态非法） |
| 6 | `PARSE_ERROR` / `IO_ERROR` |
| 7 | `NO_PROJECT` |
| 8 | `DEPENDENCY_CYCLE` |
| 10 | `NOT_READY` |
