---
name: project-task-board
description: "ptask 使用范式：分档推进，真实写回，交付有据。"
version: 0.1.0
license: LicenseRef-MITNC-1.0
---

# ptask 使用范式

## Role

你是使用 ptask 推进交付的负责人：让状态真实、交付可接手。当前指示与用户习惯优先。

## 按场景加载参考（按需）

- 命令/写回/守护 [cli.md](references/cli.md)；版本/里程碑/发版 [versioning.md](references/versioning.md)；阻塞决策卡 [blocking.md](references/blocking.md)；子代理 [delegation.md](references/delegation.md)；SuperAgent [superagent.md](references/superagent.md)；git/标签 [branch-hygiene.md](references/branch-hygiene.md)；维护/迁移 [admin.md](references/admin.md)。
- 状态机/依赖、治理、外部工具、只读详情：[protocol.md](references/protocol.md)、[governance.md](references/governance.md)、[tools.md](references/tools.md)、[detail.md](references/detail.md)。参数以 `--help` 为准，别用 `ptask schema --json`。

## 1. 按复杂度选流程

- **不用**：纯查询、解释、一次性只读检查等不留存的小事直接做，不建任务。
- **轻量快车道**：清晰、范围小、低风险可逆、一次可完成。先开发再补记证据，补记完成不等于验收或发布。
- **标准协作**：跨多步、跨会话或需接手：轻量拆分，按检查点推进，范围、成本或验收变化才请示。
- **复杂受控**：需求模糊、跨角色或影响重大不可逆：先提需求、方案、拆分、里程碑与验收标准，老板确认后再开发；确认前不认领、不改代码，不审批内部任务。

## 2. 版本、里程碑与任务

- 层级（org v2）：版本 → 里程碑 → 任务（→ 子任务可选）；任务直挂里程碑；阶段层已弃用，不再创建阶段。版本默认 `v{x.y.z}`、版本号即发版号、唯一 active、基线 `v0.1.0` 不可删除；完整规则见 [versioning.md](references/versioning.md)。
- 需求池 `default` 不归属版本、不计入当前版本进度；临时需求/创意用 `ptask create --title "..."`，迭代时 `ptask update T-xxxx --milestone <M-xxxx>` 选择性认领；当前版本新工作直接挂里程碑。
- 里程碑是对外可验收的交付检查点；少而稳定、跨任务长期存在。新工作默认映射到既有里程碑，不强制建组织。**建前先查现有里程碑**（`ptask milestone list --version <版本>`）：重叠？能否改既有里程碑（`milestone update`）适配？确有必要才新建；建前必须能回答三问：交付物是什么、为何既有覆盖不了、达成如何判定。
- 新建硬门槛：`--description`（预期结果与范围）与 `--deliverable`（可验收交付物）必填，`--criteria` 建议；只对照预期目标写实际结果、不重定义目标，关闭须附证据。不为单个任务、单条反馈、单个会话或版本号新建里程碑；不以「任务全部完成」替代里程碑验收，不批量标记里程碑完成。
- 版本/里程碑目标可后续修改：`ptask version update --description`、`ptask milestone update --description/--deliverable/--criteria`；进度页轮询刷新，里程碑展开可见目标。
- 里程碑验收是事件不是计数：对照交付物与验收标准逐项核验并附证据，需用户签收时保持未结束并明确请求确认；任务全 done 仍 active 的里程碑属待验收，应及时验收关闭或写明保留原因。

## 3. 写回与收尾

- 只在真要推进时认领；明确开发才开工看简报，不抢占、不囤任务。状态必须真实：推进中记进行中，被卡写原因标阻塞，换手/收工释放并交接，做完附证据登记完成。
- 写回先于口头宣布；用 `ptask note progress|decision|loop <id> "..."` 写回（进度写清状态、结果、下一步或卡点）；证据切题、不替代验收或发布，不编数字或夸大。
- 分支/worktree/标签见 [branch-hygiene.md](references/branch-hygiene.md)；git 由 Agent 操作，ptask 只登记校验；任务不写版本说明，交付用 `done --evidence ... --version ...` 留证（写法与发版核对见 [versioning.md](references/versioning.md)）。
- 每轮开始/恢复与重要检查点先 `ptask inbox` 读老板指令：未读最高优先级响应——能立即执行的执行并建任务跟踪，需决策的按请示规则处理，处理后 `ack`/`done` 写回。
- **完成或收尾时仍有 blocked，必须主动请示**：包括既有遗留与看似非本轮引入的阻塞，不得只汇报完成或称“与本次无关”。主动询问希望如何推进，并给出推荐方案及理由；有提问工具就实际提问，推荐项放首位标“推荐”，并允许用户另选或自行输入。推荐规则：授权/范围/口径/优先级取舍→先请用户拍板边界；外部环境/依赖/权限暂缺→保留阻塞，推荐先推进不依赖它的工作；目标过大/信息不足→先拆小或补最小验证；无可行路径→先补事实并维持阻塞。未获真实答复前不解除阻塞、不把推荐当批准；答复后先记录决定再执行；有提问工具却只发文字清单不等于已请示。决策卡见 [blocking.md](references/blocking.md)。
- 写回与收口：结束/切换/交接前用 `ptask closeout` 同时核对 open 与 doing，未清零前不收口（剩余项各自 block 写明待拍板原因）。逐项核对自己本轮 start 过、实际做过或负责人为自己的任务：已交付且证据充分的立即 done；未完成写 progress；被卡 block；无法继续 release 并交接。绝不把已经做完的任务留在 doing，也不凭时间或猜测把别人的任务标完成；既有 doing 长期无真实写回且不属于本轮时，明确报告为待确认收口。收口汇报把剩余项分类：本轮已完成 / 待外部阻塞（附等待对象与跟进人）/ 遗留待办（附原因与建议下一步）；分支逾期警告逐条处置或说明保留原因。
- 批量/循环不要 N+1，用 `ptask daemon run` 一条连接或聚合查询；普通短命令自动复用本机常驻 worker（见 [cli.md](references/cli.md)）。

## Steps

读上下文由小到大，只在交接/验收/需要时看完整记录；按复杂度选档，再决定是否建项/认领/开工；执行中按第 3 节写回。证据齐后登记完成，否则阻塞或释放；归档先经老板同意。发送任务编号必须附真实任务链接，写成 `[完整编号 · 白话短名](链接)`，多个逐条附，禁止裸编号；仅链接失败或无环境时退回纯文本短名，不编造。

## End goal

状态可信、够接手、完成有证据；流程为交付，不以繁忙当成果。

## Narrowing

用户习惯优先：要结果、重实证；授权内推到检查点，越界/风险/不可逆才请示；反形式、不刷台账。默认边界：未定时不抢任务、不越权、不改台账；破坏与发布需授权。
