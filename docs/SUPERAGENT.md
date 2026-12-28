# SuperAgent 调研与任务模式改造

> **何时读**：启用/配置 SuperAgent、拆分派工、协调合并清理、处理失败回退时读；单主会话任务推进不必通读。
> **先读哪节**：形态/范围/验收口径 → §0；配置 → §4；派工/并发/依赖 → §5；Agent 执行 git 合并清理 → §6；命令摘要 → §7；失败与边界 → §8；验证 → §9。
> **轻量入口**：常驻提示词不整篇加载本文；执行细则读 [references/superagent.md](../skill/project-task-board/references/superagent.md)。

## 0. 本轮界定：形态、范围边界与验收口径

**形态**：SuperAgent 是多独立主会话的协调编排能力——协调主会话把互不关联、可独立验收的里程碑任务派工（持久 SA 台账），每个交付由一个独立主会话在自己的任务分支和 worktree 里负责，协调者只做拆分、派发、跟踪与集成，git 全部由 Agent 执行、ptask 只登记。它不是 subagent 的别名，不是更强单模型，也不宣称全自动多会话集群。

**范围边界**：

- 在范围：派工台账（dispatch/start/report/collect/conflict/fallback/status）、容量门控、worktree 簿记、合并与清理登记、失败处理（onFailure）、设置 UI、任务模式提示词指导、文档与测试。
- 不在本轮范围：自动创建/唤醒 DSH 根主会话。依据对 DSH 的核实——DSH 没有面向 agent 的「新建独立主会话」工具（`session.create` 是客户端/Remote 端点、受 remoteAccess 管控，GUI『新建会话』由人点击）；`subagent` 建的是父方拥有的子会话、在调用者工作区共享，不符合 SuperAgent 的隔离 worktree 模型；cua 模拟鼠标点『新建会话』需桌面会话与用户授权且脆弱。故维持「用户在 DSH 界面打开各主代理主会话」的现有有效设计，自动建主会话留待 DSH 提供稳定公共接口后作为实验接在同一派工台账上（见第 8 节）。**两层区分（与任务模式提示词一致）**：插件功能层不内建自动建主会话；任务模式提示词则允许协调 Agent 在操作层用 cua 模拟鼠标点 GUI『新建会话』作兜底、或由用户打开——一个是插件未提供该能力，一个是 Agent 借通用桌面自动化临时达成，二者不矛盾。子代理仍可用于某个主代理交付内部的独立复核。

**验收口径**：台账无 open/doing 任务；派工全链路（含 CLI 层）经实际运行验证通过；文档、提示词、设置、CLI、测试口径一致；发现的缺口修复或显式建单。

## 1. 调研结论

本项目的 SuperAgent 指 DeepSeek Harness 团队公开的 **Super-agent 架构探索**，不是更强单模型，也不是 `subagent` 的别名。

公开资料：

- [dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)：研究原型，README 明确写着 **research prototype / not an official DeepSeek product**。
- [领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md)：Trigger → Eval → Ticket → Assignment，Ticket 是持久授权工作，Assignment 交由 Executor Session；工单状态不跟随 DSH Session 生命周期。
- [执行](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md)：独立工作目录和 Executor Session、并发槽、报告/等待/阻塞/失败、重试、重启恢复、PR 合并要求。
- [架构](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md)：协调者只做研判与路由，持久 SQLite 台账 + 可恢复效果队列；执行工作被隔离，主会话上下文不被细碎执行日志淹没。

值得借鉴的是：**协调与执行分离、每个交付有独立上下文和目录、派工/结果/授权持久化、失败可恢复、对外只说人需要知道的**。

## 2. 与“主代理派发子代理”的区别

| 维度 | 主代理派发子代理 | 目标 SuperAgent 模式 |
|---|---|---|
| 执行者 | 父会话内的 `subagent`，常随一次委派结束 | 多个独立 DSH 主会话，持久上下文，各自对自己的完整交付负责 |
| 工作范围 | 一次执行内的子任务，通常共享工作区 | 一个可独立验收的里程碑任务，自己的任务分支和 worktree |
| 并发单位 | 一次工具调用内的子代理 | 同时到上限 `maxParallel` 的独立主会话 |
| 上下文 | 子代理继承/受父级约束，主代理继续做实现和收口 | SuperAgent 不亲自做具体交付，只拆分、派发、跟踪、集成；主代理不再向上管理 |
| 汇总 | 文本回报给父代理 | 结构化 `SA` 派工、ready/blocked/failed 报告、合并提交登记和验收证据 |

用更多子代理冒充多个主会话不符合目标。子代理仍可用于某个主代理交付内部的独立复核等工作。

## 3. DSH 可行性

- 官方原型已证明用 DSH Host 内部 Session 创建、工作区和消息设施可以构建这类系统；ptask 的共享项目台账、可选 worktree 分支簿记、模式、插件设置和进度页也能支撑协作。
- 但官方原型的 Session 控制器等属于研究用内部接口，非稳定公共插件 API。自动拉起根会话还涉及权限、模型费用、可见性、用户接管、重启恢复，不能仅凭“能创建会话”就宣称生产可用。
- 本项目选择先实现**可见、可恢复的派工协议 + 独立 worktree + Agent 驱动 git**。SuperAgent 是协调主会话，用户仍在 DSH 界面中打开各主代理。自动创建主会话未开启，后续可在 DSH 提供稳定接口后接在同一派工台账上做实验。

## 4. 已实现的统一配置

插件设置保存到 `~/.config/ptask/leader-policy.json`，`ptask policy show --json` 与任务提示词立即读到：

```json
{
  "limits": { "stopAfter": "milestone", "autoContinue": false, "maxParallel": 2, "maxAttempts": 3 },
  "superAgent": { "enabled": true, "autoMerge": false, "cleanupWorktrees": true, "onFailure": "fallback-current" }
}
```

- `limits.maxParallel`：单主代理时是自己同时持有的 doing 任务数；启用 SuperAgent 后同时存在的派工/主会话数（1–8）。只有一个并行配置，不再两处重复。
- `superAgent.autoMerge`：仅对已经 `done` 且主代理报告 `ready` 的任务，授权协调者在 Agent 侧执行顺序合并；false 时等用户明确要求。
- `superAgent.cleanupWorktrees`：合并且工作树干净时清理；冲突、失败保留现场。
- `superAgent.onFailure`：
  - `pause`：暂停新派发并报告用户；
  - `continue`：继续其他无依赖任务，失败项保留，不报成完成；
  - `fallback-current`：界面名 **「回退到当前会话继续」**。仅用于派发后无法创建独立主会话/worktree；协调者执行 `ptask superagent fallback SA-xxxx --reason "..."`，命令校验用户确实选择此档，把派工记为 `fallback_current` 释放名额，再由当前协调会话亲自用 `ptask start <任务>` 在集成分支当前检出完成、验证、写回。不开新主会话、不派子代理、不占用独立工作树。
- 本轮已移除冲突项：`waitAtCheckpoint`、`maxRounds`、`maxParallelTasks`、`maxParallelMainSessions`。旧策略读入时分别忽略、映射到统一限制或交给 DSH 目标自身，详见 [配置冲突审计](CONFIG-AUDIT.md)。

## 5. 任务拆分、派工、并发与依赖

1. SuperAgent 把用户目标拆成互不关联、可独立验收的里程碑任务。只有前者未完成就无法开始后者的硬依赖才写入 `ptask dep add`；软顺序不硬挂。
2. `ptask superagent dispatch <任务> --base <集成分支>` 只做规划与派工登记：检查启用配置、`isReady`、容量，返回 `SA-xxxx`、建议任务分支、建议工作树目录和交付契约。**它不运行任何 git 命令。**
3. SuperAgent Agent 自己通过 DSH shell 工具执行：

   ```powershell
   git worktree add -b ptask/<任务>-<短名> <工作树目录> <集成分支>
   ptask worktree record <任务> --branch <任务分支> --path <工作树目录> --base <集成分支>
   ```

   `worktree record` 只检查目录已有 `.git` 后登记，不创建或修改 git。
4. 把派工返回的 assignment 契约完整交给用户，在 DSH 界面打开该工作目录的独立主会话（任务模式）。
5. 主代理运行 `ptask superagent start SA-xxxx`。未登记/未创建的工作树不能 start。
6. 主代理在独立 worktree 交付、提交、验证。权限允许且验收标准满足后，用真实证据 `ptask done <任务>`，再 `ptask superagent report SA-xxxx --status ready --summary "..."`；若 `acceptance.task=ask`，先请示用户。阻塞/失败用 `blocked/failed`。
7. 容量统计 queued/running/ready/awaiting_merge/merge_conflict/fallback_current 中仍占名额的状态（fallback_current 不占独立名额）；超过 `limits.maxParallel` 拒绝新派工。依赖未完成的任务不派发。

## 6. Git 全部由 DSH Agent 执行，ptask 只登记

这是本轮最重要的职责修正。之前 `ptask worktree create/merge/cleanup` 和 `superagent collect` 直接运行 git，现已移除这些写操作入口（调用旧动作会返回指引性错误）。业务插件代码不再通过子进程执行任何 git 写命令（原有的只读提交/作者查询不属于写操作）；测试中的 `git worktree add/merge/abort/remove` 由测试扮演 Agent 执行。

### 分支与 worktree 命名

- 集成分支：派发时主工作树当前分支，例如 `feat/project-leader-progress`，可指定。
- 任务分支：`ptask/<小写任务编号>-<英文短名>`，例如 `ptask/t-0242-worktree-merge`；中文标题无 ASCII 短名时 `ptask/<编号>`。
- 工作树默认主仓库同级 `<仓库名>-worktrees/<任务编号>`，可 `--dir` 或 `PTASK_WORKTREE_ROOT` 改。
- Agent 创建后登记实际工作树与任务分支；这是真实隔离检出的簿记，用于合并、清理和进度呈现，不是普通任务的写入保护。在链接 worktree 内用 ptask 仍解析回同一主项目台账；普通任务默认不关联分支，其他分支或 detached HEAD 的写入也不会被拒绝。

### 合并顺序

- 由提示词驱动 Agent：依赖优先，其余按主代理报告就绪先后，同批按派工编号；一次只合一个，每次 Agent 运行相关验证后再合下一个。
- 主工作树必须干净且在集成分支；任务必须 `done`、工作树提交干净。Agent 执行 `git merge --no-ff --no-edit -m "..." <任务分支>`；`collect` 只返回 `gitAction` 指引，不替 Agent 合并。
- `autoMerge=false` 要等用户明确要求；true 只授权 Agent 对 done 且 ready 的交付执行上述合流，不等于发布或用户验收。

### 冲突处理（Agent 执行、ptask 记录）

- Agent 的 `git merge` 失败时立即 `git merge --abort`，确认集成分支 HEAD 未变、主工作树干净，检查 `git diff --name-only --diff-filter=U` 取得路径，任务分支/worktree 保留。
- 执行 `ptask superagent conflict SA-xxxx --reason "冲突路径..."` 把派工记为 `merge_conflict`，暂停后续自动合并并向用户报告。
- 由主代理或用户在任务工作树解决并提交真实结果后，Agent 重新合并、验证，`ptask worktree mark-merged ... --commit <真实哈希>`，再 `ptask superagent collect SA-xxxx --commit <哈希>` 登记。不得伪造提交或跳过失败。

### 清理与登记

- 合并成功后若 `cleanupWorktrees=true` 且任务工作树无未跟踪文件，Agent 自己运行 `git worktree remove <目录>`、`git branch -d <任务分支>`。
- 然后 Agent 运行：

  ```powershell
  ptask worktree mark-merged <任务> --into <集成分支> --commit <合并提交> --cleaned
  ptask superagent collect SA-xxxx --commit <合并提交>
  ```

  若只清理了部分，用 `--worktree-removed`、`--branch-deleted` 如实标记，剩余用 `ptask worktree cleanup-record` 补记。有未跟踪文件则保留并说明，不强制删除。

## 7. 命令摘要

```powershell
# Agent 先做 git，ptask 再登记
ptask worktree record <任务> --branch <分支> --path <目录> --base <集成分支>
ptask worktree status --json
ptask worktree mark-merged <任务> --into <集成分支> --commit <哈希> [--cleaned]
ptask worktree cleanup-record <任务> [--worktree-kept] [--branch-kept]

# SuperAgent 协调者与主会话
ptask superagent dispatch <任务> --base <集成分支>
ptask superagent start SA-0001 --session <DSH会话ID>
ptask superagent report SA-0001 --status ready --summary "交付与证据"
ptask superagent collect SA-0001                  # 返回应由 Agent 执行的 git 合并/清理指引
ptask superagent conflict SA-0001 --reason "README.md"
ptask superagent fallback SA-0001 --reason "worktree 创建失败"
ptask superagent status --json
```

## 8. 失败与边界

- 任务创建/登记失败：按 `onFailure`。选择「回退到当前会话继续」时，只有 `fallback-current` 才允许 `superagent fallback`；回退记录释放并发，不产生新的主代理或 worktree。
- 主代理报告 blocked/failed：`pause` 停新派发并请用户决定；`continue` 继续独立任务；失败项不自动标完成。`fallback-current` 只针对创建失败，不偷偷接管一个已执行到一半的主会话结果。
- 合并冲突：Agent abort + ptask 记录，保留现场，暂停后续自动合并，解决后重试。
- 合并后清理失败：保留目录/分支并如实登记，不假称已清理。
- 进程/页面退出：派工、报告、登记都在磁盘；重开后 `status` 可恢复协调。第一版没有后台守护进程自动唤醒主会话。
- **未完成项（本轮已界定，见第 0 节）**：自动创建/唤醒 DSH 根主会话。经核实 DSH 无面向 agent 的建主会话工具（`session.create` 仅客户端/Remote 且受 remoteAccess 管控、`subagent` 只建父方拥有的子会话不合隔离 worktree 模型、cua 兜底需桌面授权且脆弱），本轮维持「用户在 DSH 界面打开各主代理主会话」；自动建会话留待 DSH 稳定公共接口后作为实验。SuperAgent 目前支持“协调者 Agent 自己执行 git + 派工契约 + 多主会话显式接手”，不宣称全自动多会话集群。

## 9. 验证

`node --test` 全量 **105/105 通过**。`test/superagent.test.mjs` 与 `test/worktree.test.mjs` 中的实际 `git worktree add/merge/abort/remove/branch -d` 由测试直接执行，扮演 DSH Agent；验证了插件不再直接运行这些命令、工作树隔离、顺序合并、冲突回滚、登记校验、SuperAgent 容量/报告/合并登记/fallback 配置门控。完整界面操作步骤见交付说明。
