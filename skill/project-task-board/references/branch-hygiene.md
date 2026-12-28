# 分支卫生（普通任务）

> 适用于 SuperAgent 派工之外的普通任务。ptask 只登记与查询事实，**从不执行 git**；分支的创建、合并、清理都是你的 git 操作，ptask 记录你已完成的结果。SuperAgent 派工流程见 task-mode 提示词与 [protocol.md](protocol.md)。

## 分支与真相

- 普通任务不强制绑定分支：ptask 建单不继承、不预绑定当前分支，错分支写入拒绝与相关警示已移除；任务默认未绑定，可跨分支或分离 HEAD 正常创建、开工、写回、完成。
- `--branch` 只是可选参考元数据（`ptask update <id> --branch ""` 清除），不要求检出也不限制写入；旧自动继承绑定读取时归一化为未绑定，仅真实登记的隔离 worktree 保留分支簿记。
- `doneBranch` 只记录完成时真实检出的分支作为历史事实；工作树分支只作真实检出的簿记与进度呈现，不是写入保护；不把任务记录的分支当写入门禁。
- 切换分支或使用独立 worktree 前仍要检查工作区，不能混入无关改动；git 的分支、worktree、提交、合并、冲突回滚和清理都由你通过 DSH 普通 shell/git 工具完成，ptask 命令只做共享台账的登记、校验与查询；不要试图让 ptask 代为 merge/create/cleanup。每次 git 操作前检查当前目录、分支和工作区，操作后用实际命令输出写回记录。
- 发布/部署类任务（标题含发布/部署/release/deploy）`done` 必须显式 `--version <release tag>`（如 `v0.1.0`），不接受 git hash；版本说明/发版命令使用的版本号同样遵循项目格式（默认 `v{x.y.z}`），但不替代 `done --version`。`done` 证据写明交付情况（已合并/已部署/待回归等）与验证方式。

## 开工同步

- `ptask start` 后先核对真实 git 状态：当前分支、工作区是否干净、是否已身处任务工作树。
- 分支策略由你定，三选一：
  1. **直接在当前分支工作**：小改动、单人仓库、无并行冲突风险；
  2. **专用任务分支**：`ptask/<任务id>-<短名>`，改完合入集成分支；
  3. **独立 worktree**：多任务并行或需保持主工作区干净——`git worktree add -b <分支> <目录> <基线>` 创建后，运行 `ptask worktree record <任务> --branch <分支> --path <目录> --base <基线>` 登记。
- 只登记真实由 git 创建的工作树；record 会校验目录存在，不会替你创建。
- `create --branch` 只是参考元数据，不构成绑定或门禁；真实簿记走 `worktree record`。

## 工作中

- 提交频繁、消息真实；提交消息带上任务 ID（如 `feat: 合并门禁 (T-0316)`）时，`done` 能自动取到证据与交付提交（`git log --grep=<id>`）。
- 需要协作/备份时及时 push；只存在本地、未推送的分支是分支审计里的「仅本地」风险项。
- 不混入无关改动：切分支、建 worktree、合并前都先看 `git status`。

## 推送与版本标签（老板确认）

- **每次 push 代码都按当前 active 版本打标签**：先 `ptask version list` 确认当前 active 版本编码，再用 annotated tag 指向本次推送的提交并随分支推送：
  ```bash
  git fetch origin --tags
  git tag -a v0.1.0 -m "v0.1.0 版本快照"
  git push origin <分支> refs/tags/v0.1.0
  ```
- **不为里程碑打 git tag**：里程碑是台账内的验收检查点，已有内部编码 `M-xxxx` 与显示标签 `<版本号>-M<序号>`（如 `v0.1.0-M1`）；git 标签只标记可发布的版本快照，避免按里程碑产生大量无意义标签。
- **标签已存在时先核对**：推送前检查 `git tag -l <版本号>` 与 `git ls-remote --tags origin <版本号>`。指向同一提交则复用并确认已推送；指向其他提交时**不静默覆盖**——版本仍 `active`（未发版）且确认远端标签未变化时，可用 `git push --force-with-lease origin refs/tags/<版本号>` 前移到本次提交；版本已 `released`/`archived` 时标签视为不可变快照，不移动旧标签，先创建并激活下一版本，再按新版本号打标签推送。
- 推送完成后用 `git log --oneline --decorate -1`、`git ls-remote --tags origin <版本号>` 核验提交与标签均在远端。
- 每次 `git push` 代码前先确认当前 active 版本；`released`/`archived` 版本标签不可移动，应先创建并激活下一版本。**不为里程碑打 git tag**：里程碑是台账内验收检查点，已有 `M-xxxx` 内部编码与 `<版本号>-M<序号>` 显示标签。

## done 合并判据

任务**已登记**分支/工作树且未合并时，`done` 会拒绝（`INVALID`），两条出路：

1. **先合并再完成**：用 git 把任务分支合入集成分支并验证，然后
   `ptask worktree mark-merged <任务> --into <集成分支> --commit <合并提交>`
   （可加 `--worktree-removed` / `--branch-deleted` 登记已完成的清理；`--cleaned` 等价两者）。
2. **暂时合不了**（等评审/等外部/收口后统一合）：
   `ptask done <任务> --evidence "..." --awaiting-merge-owner <负责人> --merge-due <YYYY-MM-DD>`
   显式登记等待；后续合并后补 `mark-merged` 即清除等待登记。

未登记分支的任务不受该门禁影响（`--branch` 提示、`doneBranch` 历史快照都不构成义务；`--branch` 只是可选参考元数据，`update --branch ""` 可清除）。ptask 不推断合并状态：合不合、清不清由你判断并执行 git，mark-merged 只登记事实。

## 释放与交接

- `ptask release` 保留「中断于…」进度与未关闭事项；分支未合并时，把分支/worktree 位置写进 `--note`，下一位 `start` 的简报直接可见。
- 已登记 awaiting-merge 的任务照常释放；等待登记留在任务上，接手简报会显示负责人与截止。

## 收口审计

- `ptask closeout` / `ptask status` 的 JSON 带 `branchWarnings`（读取缓存，不内联跑 git）；`ptask doctor` 会刷新缓存并报告 `branches` 检查；`ptask worktree audit [--no-cache]` 输出完整明细（分类、落后/年龄、脏文件、stash）。
- 逾期分支逐条处置：
  - 有价值且可合 → 合并 + `mark-merged`；
  - 补丁已等价应用（patch-equivalent）→ 清理分支/工作树；
  - 仍需要但未合 → 登记 awaiting-merge 或写明保留原因；
  - 确认废弃 → `git branch -D` / `git worktree remove` + `ptask worktree cleanup-record`。
- 原则：先保事实（登记），再做清理（git）；**不删除未合并的独有提交**。

## 停车与挽救

- **停车**（短期不继续）：`release` + 交接 note +（分支未合时）awaiting-merge 登记，让接手者从简报看到全部事实。
- **挽救**（发现陈旧/脏/孤儿分支）：`ptask worktree audit` 看分类 → 按上节处置。已合并的残留工作树及时 `git worktree remove` + `git branch -d` + `cleanup-record`；脏工作树先确认改动已提交或 stash，再清理。
