# ptask CLI 速查

> 参数以 `ptask <命令> --help` 为准；本页只记日常与易踩语义。不要日常运行 `ptask schema --json`（约 1.4 万 tokens）。
> 专题：版本/里程碑 [versioning.md](versioning.md) · 维护/迁移 [admin.md](admin.md) · 分支/标签 [branch-hygiene.md](branch-hygiene.md) · 决策卡 [blocking.md](blocking.md) · 子代理 [delegation.md](delegation.md) · SuperAgent [superagent.md](superagent.md) · 状态机 [protocol.md](protocol.md) · 治理 [governance.md](governance.md) · 工具 [tools.md](tools.md) · 详情 [detail.md](detail.md)。

## 全局与守护

- 调用：`ptask <命令> [参数] [--root DIR] [--by ACTOR] [--json]`；默认向上找项目台账；`--json` stdout 只输出一个 JSON。
- 会话标识：`PTASK_SESSION` > `DSH_SESSION_ID`；被同一人的另一会话占用返回 `SESSION_HELD`(11)，先 `ptask session <短码>` 查活动、确认结束后 `ptask takeover <id>` 接管；子代理增量写回不受限；`ptask ping` 续租心跳。
- 普通短命令默认自动把工作交给本机常驻 worker；`ptask daemon status|start|restart|stop` 管理；`PTASK_DAEMON=0` 直跑；改代码后 `daemon status`/`doctor` 提示 restart。详见 `docs/DAEMON.md` §4–§6。
- 批量/循环不要 N+1：只读用聚合查询（如 `ptask timeline --limit 20 --json`）；确需多条命令用 `ptask daemon run` 一条常驻连接写 JSONL、读 NDJSON（每行 `["task","list","--json"]` 或 `{"id":"x","argv":[...]}`，结果含 `exitCode`/`stdout`/`stderr`）；单行非零只看该行 `exitCode`，非法帧整批退出码 2。

## 日常动作

| 命令 | 关键语义 |
|---|---|
| `ptask status` | 只读摘要与建议，含当前版本与未读指令 |
| `ptask ready [--limit N] [--milestone M]` | 只列就绪叶子（open、依赖/前置满足、未归档）；默认 3 条 |
| `ptask show <id> [--context\|--full]` | 默认摘要；`--context` 关系；`--full` 详情与历史；`get` 兼容 |
| `ptask create --title "..." [--parent id] [--priority P] [--notes "..."] [--milestone M] [--holder X\|--claim] [--blocked-by id]` | 默认归属当前用户/会话但仍未开始并 ready，开放认领；`--milestone` 可用编码/标签/名称，缺省进 `default` 需求池；`--blocked-by` 同事务 |
| `ptask start <id> [--full]` | 就绪检查→认领→简报；本人同会话已持有且 doing 幂等；不就绪 `NOT_READY`(10) |
| `ptask takeover <id> [--full] [--force]` | 接管同一人另一会话占用的任务；先 `ptask session <短码>` 确认对方结束 |
| `ptask done <id> --evidence "..." [--version v] [--allow-empty-evidence] [--awaiting-merge-owner X --merge-due YYYY-MM-DD] [--force] [--backfill]` | 默认仅持有者可完成；证据缺省尝试 git 摘要，仍空则 `INVALID`（仅 `--allow-empty-evidence` 放行）；发布/部署类任务须显式 release tag 作 `--version`（独立于版本域）；登记分支未合并须先 `ptask worktree mark-merged` 或登记等待；`--backfill` 须显式给版本 |
| `ptask block <id> --reason "..." [--waiting-on client\|boss\|tech\|other] [--owner X] [--review-on YYYY-MM-DD]` | 原因必填并进入未关闭事项；`--decision` 决策卡见 [blocking.md](blocking.md) |
| `ptask release <id> [--note "..."] [--force]` | `doing\|blocked → open`，保留「中断于…」进度；本就未占用 no-op；另一会话持有返回 `SESSION_HELD` |
| `ptask handoff <id> --note "..." [--next "..."] [--waiting-on "..."] [--force]` | 释放占用并持久化交接，下次 `start` 简报可见 |
| `ptask unblock <id>` / `ptask reopen <id>` | 有持有者回 doing 否则回 open；`reopen` 重新打开 done/cancelled |
| `ptask note decision\|progress\|goal\|loop <id> "..."` | 进度写清状态、结果、下一步或卡点，不重复标题或空填「进行中」；`--append` 追加；`loop --close N` |
| `ptask inbox [ack\|done <编号\|--all\|子串>] [--task T-xxxx] [--json]` | 老板指令通道：每轮开始/恢复与重要检查点读取 `docs/ptask/BOSS-INBOX.md`，未读最高优先级响应，处理后 `ack`/`done` 并用 `--task` 承接 |
| `ptask session <id\|短码>` / `ptask sessions` | 查会话活动证据与本项目占用；宿主存活登记优先 |

关闭非 `default` 里程碑会提示归档；**归档前先问用户**。`--force` 仅用于明确授权或确信的跨会话接管。

**标准证据模板**（长证据用 `--evidence-file`，与 `--evidence` 互斥）：

```text
改动：<改了什么、为什么>
验证：<命令 + 实际结果，如 node --test 266/266 exit 0>
版本：<发布版本或真实提交哈希>
限制：<未验证项 / 已知限制 / 后续建议>
```

## 查询与维护

```text
ptask list [--status S] [--milestone M] [--blocked] [--ready] [--archived] [--query Q] [--limit N] [--all]
ptask create-batch plan.json [--format json|md] [--dry-run]
ptask update <id> [--title] [--priority] [--notes] [--goal] [--parent] [--milestone M] [--role] [--branch B] [--force]
ptask dep list <id>
ptask dep add <id> --blocked-by <depId> [--type hard|soft] [--note "..."]
ptask dep remove <id> --blocked-by <depId>
ptask suggest
ptask sync-parents [--dry-run]
ptask timeline [--type T] [--task id] [--limit N] [--all]
```

- `list` 默认摘要，`--full` 完整任务，`--archived` 查归档；`update` 只改描述字段，状态变化走专用动作（doing/done/blocked 会被拒并指路）。
- 需求池 `default` 不归属版本/不计入版本进度；临时想法用 `ptask create --title "..."`，迭代时用 `ptask update T-xxxx --milestone <M-xxxx>` 认领。
- 依赖方向「前者依赖后者」；仅叶子可加依赖，成环 `DEPENDENCY_CYCLE`(8) 不落盘；归档 done 仍可满足依赖；`create-batch` 单事务、任一条非法整批拒绝；`sync-parents` 只收口子任务已归档的父任务。

## 按需入口

版本/里程碑/发版/迁移 → [versioning.md](versioning.md)、[admin.md](admin.md)；策略/SuperAgent/worktree/进度/详情/技能等 → 对应专题与 `--help`。
已移除 `ptask tag` 域与 `--urgency`/`--tags`/`--tag`；org v2 移除 `ptask stage` 与 `--stage`/`--stages`（旧参数 `INVALID`(5) 并指路 `--milestone`/`--version`）。
退出码：0 成功；1 通用/批量导入含失败行；2 用法；3 `NOT_FOUND`；4 `CONFLICT`；5 `INVALID`；6 `PARSE_ERROR`/`IO_ERROR`；7 `NO_PROJECT`；8 `DEPENDENCY_CYCLE`；10 `NOT_READY`；11 `SESSION_HELD`。
