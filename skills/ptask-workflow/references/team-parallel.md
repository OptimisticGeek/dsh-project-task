# 多代理并行与依赖治理（team-parallel）

> 何时读：多代理/子代理并行开发、依赖阻塞、契约先行、交接与回收时。
> 一句话：进度真相只在台账；并行靠 soft 依赖契约先行，不靠台账外的状态文件。

## 1. 台账唯一真相
- 任务状态、持有、进度、证据只以 ptask 为准。状态文件/交接文档只作契约、索引与备忘，不得自称「唯一进度真相源」。
- 开工即 `task start <id>`（取得简报）；不得「先做后补」长期停留未开始。`task note` 写回未开始任务只作临时手段，不替代 start。
- 停手前 `handoff`/`release`，不抢持有、不留无进展 doing。

## 2. 依赖语义与契约先行
- `hard`：依赖完成才可开工（默认）；`soft`：契约先行，不阻塞开工，仅用于追踪/提示。
- 确需并行时，由负责人确认后把依赖改为 soft：`ptask task dependency update <id> --blocked-by <dep> --dep-type soft`（至少一项：--dep-type / --note）。
- 新增依赖：`ptask task dependency add <id> --blocked-by <id[,id...]> [--dep-type soft] [--note 文本]`；逗号或重复旗标多 ID 原子添加。多 ID 含空格时整体加引号（Windows/PowerShell 会把空格拆成参数）。
- 改类型/备注用 `dependency update`，不要 remove+add 重建；`start` 被 NOT_READY 拦住时，先看是否该保持 hard 等依赖完成，确需契约先行再按提示改 soft。

## 3. 子代理协议
- 领任务：先 `task start <id>` 拿简报与依赖；按 goal/验收标准执行。
- 受阻（NOT_READY/依赖未完成）：不绕过硬校验；`task block --reason ... --waiting-on ... --owner ...` 或直接消息升级负责人，附可选方案（等依赖 / 改 soft / 调整范围）。
- 写回：`task note <id> --kind progress "结果/证据/下一步/卡点"`；完成带证据 `task complete <id> --evidence ...`；不抢他人持有、不代替负责人做范围决定。
- 交付：汇报含提交/分支、测试命令与结果、文件清单、遗留项。

## 4. 负责人（lead）职责
- 分配前确认任务边界、依赖类型与验收标准；需要 soft 的由负责人确认并落账。
- 子代理消息里的决策/变更当场写回（note/block/unblock），不压到回合末。
- 定期回收 doing，合并/发版后补 doneEvidence；验收交给独立验收角色（见 acceptance.md）。

## 5. 自检
- [ ] 每个 doing 任务都有 start 与最近一次写回
- [ ] 没有「台账外真相源」替代 ptask 状态
- [ ] soft 依赖有负责人确认与备注
- [ ] 子代理受阻已升级并落账
- [ ] 合并/发版证据在 doneEvidence
