---
name: ptask-workflow
version: 0.5.2
description: "ptask 项目开发生命周期协调：用 版本→里程碑→任务 管立项、任务推进、阻塞、交接、验收与发版，让人和 Agent 跨会话共享真实状态。Use when the user wants to 建版本、规划里程碑、推进/交接/接管任务、处理阻塞、释放占用、验收、关闭里程碑、补验收证据、签收、发版、写版本说明或 changelog、查看版本/里程碑进度、或继续上次工作；先跑 ptask status / ptask task list --ready。纯查询或一次性只读检查不加载。"
---

# ptask 周期约束

> 纯查询/解释/一次性只读检查不加载本技能。

用 `ptask` CLI 管理版本/里程碑/任务，参数见 `--help`。

1. **启动**：项目根；先 `status`/`inbox list`/`task list --ready`；进度页/看板以 `status` 为准（`status --links` 取链接）；检索 task list --query；无项目先问；分命令见 references/commands/。
2. **先问再建**：新版本号先 `version suggest` 给候选，用户选定后才 `version create`；复杂需求先方案；发版/部署/付费/不可逆、验收须真实答复；沉默/超时不算同意。
3. **版本与里程碑**：版本写目标/范围/验收；建里程碑先 `milestone list` 查重，能复用不新建；填 `description`/`deliverable`；不为单任务建；用户验收用 `--accept-mode user`/`customer`；任务全完成≠验收；关闭需 `--evidence`，用户验收另需 `--sign-off`。
4. **任务与写回**：真做才 `task start <id>`；`task note <id> --kind progress` 写状态/结果/下一步/卡点；被卡 `task block <id> --reason "..." --waiting-on ...` 并请示；否则 handoff/release；被占用先 `status --sessions` 核实，对方结束再 `task start <id> --takeover`；不抢持有、不留无进展 doing。决策点当场写回；长静默每 30 分钟写回。报错看 retryable：false 上报，true 交 CLI 重试（勿手写循环），门槛按 commands 逃生。
5. **完成**：只从 doing 完成；`task complete <id> --evidence "..." --version <标签/哈希>`；证据=摘要+验证/文件/命令/提交；不编造、不绕校验。
6. **收口**：结束前 `status --closeout` 核对 open/doing；逐项 done/block/handoff；blocked 给原因/等待对象；汇报本轮完成/待阻塞/遗留；未验证明说。
7. **文档**：先读 `references/doc-writing.md`；只写最终态、整篇重写、禁追加 `--append`；同一事实只写一次；按模板与篇幅自检；/docs 分类与 index.md 指针见 `references/docs-management.md`。
8. **测试**：按改动选测；浏览器层独立、不计入全量、非必要不用、日常不跑；全量（不含浏览器）只在发版/里程碑验收/用户要求时；子代理已测未变不重跑；发版前必须全量测试通过；见 `references/testing.md`。
9. **验收与并行**：开发/自测≠验收；验收独立对照用户原话与 goal；测试通过≠验收通过≠用户签收；见 `references/acceptance.md`、`team-parallel.md`。
10. **实战守则**：见 `references/ops-practice.md`——存储先判再迁、shell 转义、批量回读、蜂群铁律进 brief、先定证据契约。
