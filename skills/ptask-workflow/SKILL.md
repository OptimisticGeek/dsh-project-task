---
name: ptask-workflow
version: 0.5.9
description: "ptask 项目台账工作流：用项目内的 ptask CLI 管理开发任务与待办，把进度、版本、里程碑和验收证据写回台账，做到任务可追踪、交付可验收。凡是写代码、改代码、修 bug、实现功能、重构、写文档、跑测试、发版、交付、验收，或用户提到任务、待办、TODO、进度、版本、里程碑、交接、继续上次工作、检查任务状态，开始前都先加载本技能。"
---

# ptask 周期约束

用 `ptask` CLI 管理版本/里程碑/任务，参数以 `--help` 为准。

1. **启动**：项目根；先 `status`/`inbox list`/`task list --ready`；检索用 task list --query；无项目先问。
2. **先问再建**：新版本号先 `version suggest` 给候选，用户选定后才 `version create`；复杂需求先方案后建项；发版/部署/对外/付费/不可逆、用户验收须真实答复；沉默/超时不算同意。
3. **版本与里程碑**：版本写目标/范围/验收；建里程碑先 `milestone list` 查重，能复用不新建；新建填 `description`/`deliverable`；不为单任务建；用户验收用 `--accept-mode user`/`customer`；任务全完成≠验收；关闭需 `--evidence`，用户验收另需 `--sign-off`。
4. **任务与写回**：真做才 `task start <id>`；`task note <id> --kind progress` 写状态/结果/下一步/卡点；被卡 `task block <id> --reason "..." --waiting-on ...` 并请示；否则 handoff/release；不抢持有、不留无进展 doing。决策点（问答、发版/回滚）当场写回；长静默每约 30 分钟写回或心跳。
5. **完成**：只从 doing 完成；`task complete <id> --evidence "..." --version <标签/哈希>`；证据=摘要+验证/文件/命令/提交；不编造、不绕过硬校验。
6. **收口**：结束前 `status --closeout` 核对 open/doing；逐项 done/block/handoff；blocked 逐条给原因/等待对象并请示；汇报分本轮完成/待阻塞/遗留；未验证明说。
7. **文档**：先读 `references/doc-writing.md`；只写最终态、整篇重写、禁追加 `--append`；同一事实只写一次（目标/结果/明细各一处）；按模板与篇幅自检。
8. **测试**：按改动选测；浏览器层独立、不计入全量、非必要不用、日常不跑；全量（不含浏览器）只在发版/里程碑验收/用户要求时；子代理已测未变不重跑；发版前必须全量测试通过；见 `references/testing.md`。
9. **验收与并行**：开发/自测≠验收；验收独立、对照用户原话与 goal、覆盖用户可见面；测试通过≠验收通过≠用户签收；见 `references/acceptance.md`、`team-parallel.md`。
