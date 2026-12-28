# SuperAgent 协调与主代理交付（按需）

> 何时读：`ptask policy show --json --brief` 的 `superAgent.enabled=true`，需要派工、跟踪、收集、合并或从失败中回退时。背景与完整边界见 `docs/SUPERAGENT.md`（§0、§4–§8）。

## 角色与启用

- `superAgent.enabled=false`：保持单主会话任务模式，不创建 SuperAgent 派工；不能用子代理冒充 SuperAgent。
- `superAgent.enabled=true`：未持有派工契约的任务模式主会话承担 SuperAgent 协调者；收到 SA 派工契约的独立 DSH 主会话承担主代理，是**多个独立主会话**而不是更多子代理。
- SuperAgent 只负责把用户目标拆成互不关联、可独立验收的里程碑任务，选择就绪任务并派工、跟踪、收集与集成；它不亲自编码，也不抢占主代理的工作树。

## 拆分与派工

- 只让真正有硬依赖的项形成依赖链（写进 ptask 硬依赖），无依赖任务可并行；并发上限是 `limits.maxParallel`，绝不靠拆成子代理突破。
- 每个任务先运行 `ptask superagent dispatch <任务> --base <集成分支>` 生成派工计划；ptask 只登记计划，不直接运行 git。
- 协调者必须自己用 DSH shell 工具执行 `git worktree add -b <任务分支> <工作目录> <集成分支>`，成功后运行 `ptask worktree record <任务> --branch ... --path ... --base ...` 登记，再把 assignment 契约完整交给独立主会话。
- DSH 无面向 agent 的建主会话工具：自动打开独立主会话以 cua 模拟鼠标点击 GUI「新建会话」为兜底（需桌面会话与 cua 授权），也可由用户在界面打开。任务分支默认 `ptask/<任务>-<短名>`。
- 创建分支/worktree 或准备主会话失败时按 `onFailure` 处理，不伪造派工已启动。

## 主代理交付

- 每个主代理只在自己的 worktree 交付一个任务：先 `ptask superagent start <SA编号>`，实际修改、提交并验证。
- 只有权限允许且验收标准满足时，用真实证据运行 `ptask done <任务> --evidence "..." --version <版本或提交>` 完成任务，再 `ptask superagent report <SA编号> --status ready --summary "..."`；遇到阻塞或失败用 `blocked`/`failed`。
- 若 `acceptance.task=ask`，先请示用户再完成和报告 ready。
- 主代理只对交付负责，不直接合入集成分支、不清理工作树、不改其他任务、不重新分配目标。
- 主代理在任务 worktree 内调用 ptask 会自动使用共享台账；工作树分支只作真实检出的簿记与进度呈现，不是写入保护。

## 合并、清理与登记（全部由 Agent 执行 git）

- 合并、清理与清理后的登记也由 Agent 用 git/文件工具亲自完成，ptask 不执行任何 git 写命令。协调者按依赖优先、其余按报告就绪先后（同批按派工编号）顺序处理；每次只合一个。
- 主工作树必须干净且位于集成分支：先检查任务已 `done` 和分支提交，再执行 `git merge --no-ff --no-edit -m "..." <任务分支>` 并运行相关验证。
- `ptask superagent collect <SA编号>` 只检查并返回下一步 `gitAction`，不会替 Agent 合并。`autoMerge=true` 时协调者可对 done 且 ready 的交付直接执行上述合并；`autoMerge=false` 时必须由用户明确要求后再合并。
- 若 git 报冲突，立即 `git merge --abort`，运行 `ptask superagent conflict <SA编号> --reason "..."` 记录，保留任务分支/worktree，暂停后续自动合并，并向用户报告冲突路径；由主代理或用户解决并提交真实结果后，再 `ptask superagent collect <SA编号> --commit <哈希>` 重试。
- 合并成功后 Agent 自行运行 `git rev-parse HEAD` 取得合并提交；`cleanupWorktrees=true` 且任务工作树无未跟踪文件时，自行执行 `git worktree remove <工作树>` 与 `git branch -d <任务分支>`。
- 随后运行 `ptask worktree mark-merged <任务> --into <集成分支> --commit <哈希> [--worktree-removed] [--branch-deleted]` 和 `ptask superagent collect <SA编号> --commit <哈希>` 登记真实结果；清理失败可保留并用 `ptask worktree cleanup-record` 只登记实际已清理的部分。绝不手填未得到的哈希或把冲突说成已合并。

## 失败处理（onFailure）

- `pause`：遇到创建失败或主代理 blocked/failed，停止派发新主会话，向用户报告已派工状态、失败证据及可选的重试/改派。
- `continue`：可继续无依赖任务，失败项仍待处理，不能报成完成或自动合并。
- `fallback-current`（界面名称「回退到当前会话继续」）只用于创建独立主会话或其 worktree 失败：协调者运行 `ptask superagent fallback <SA编号> --reason "..."`；该命令仅在用户确实选择此档时允许，将派工记为 `fallback_current` 并释放并发。随后当前协调会话亲自在集成分支当前检出用 `ptask start <任务>` 接手、执行、验证并 done，不再另开主代理或子代理，不占独立工作树。其他 onFailure 下 fallback 会被拒绝。
- 无论哪种策略，达到上限、依赖未满足或结果未汇总时都不能宣称里程碑达成；进度链接中的任务状态与真实合并、验收证据用于观察和收口，任务记录的参考分支不构成写入许可。

## 常用命令一览

```text
ptask superagent dispatch T-0007 --base main
ptask worktree record T-0007 --branch ptask/T-0007-demo --path ../wt-demo --base main
ptask superagent start SA-0001
ptask superagent report SA-0001 --status ready --summary "交付与验证摘要"
ptask superagent collect SA-0001
ptask superagent conflict SA-0001 --reason "冲突文件路径"
ptask superagent fallback SA-0001 --reason "创建主会话失败原因"
ptask superagent status
```
