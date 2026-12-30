---
name: ptask-workflow
version: 0.5.3
description: "用 ptask 管理版本、里程碑、任务时加载：先查状态，先问再建，真实写回与收口。"
---

# ptask 周期约束

用 `ptask` CLI 管理版本/里程碑/任务，参数以 `--help` 为准。

1. **启动**：项目根（或 `--root`）执行；先 `status`/`inbox list`/`task list --ready`；无项目先问；运维 `init`/`doctor`。
2. **先问再建**：新版本号先 `ptask version suggest` 给候选，用户选定后才 `version create <版本号>`；复杂需求先方案后建项；发版/部署/对外/付费/不可逆、用户验收须真实答复；沉默/跳过/超时不算同意。
3. **版本与里程碑**：版本写目标/范围/验收；建里程碑先 `milestone list` 查重，能复用不新建；新建说清交付物与判定，填 `description`/`deliverable`；不为单任务/反馈建；用户验收用 `--accept-mode user`/`customer`；任务全完成≠验收；关闭需 `--evidence`，用户验收另需 `--sign-off`。
4. **任务与写回**：真做才 `task start <id>`；`task note <id> --kind progress "..."` 写状态/结果/下一步/卡点；被卡 `task block <id> --reason "..." --waiting-on ... --owner ...` 并请示；否则 `handoff`/`release`；不抢持有、不留无进展 doing。决策点（问答含超时、发版/回滚、进入等待）当场写回勿压到回合末；长静默作业约每 30 分钟写回或心跳（CLI 滞后提醒）。
5. **完成**：只从 doing 完成；`task complete <id> --evidence "..." --version <真实发布标签/提交哈希>`；证据=摘要+验证/文件/命令/提交；不编造、不绕过硬校验。
6. **收口**：结束前 `ptask status --closeout` 核对 open/doing；逐项 done/block/handoff；blocked 逐条给原因/等待对象/推荐并请示；汇报分"本轮完成/待外部阻塞/遗留待办"，未验证/未完成明说。
7. **文档**：写文档前先读 `references/doc-writing.md`；只写最终态、整篇重写、禁追加 `--append`；同一事实只写一次（目标在 `description`，结果在版本文档，明细在 `doneEvidence`）；按模板与篇幅自检。
8. **测试**：小改只跑相关测试，大改集成时全量一次；子代理已测且未变更不重跑；发版前必须全量测试通过；见 `references/testing.md`。
