---
name: ptask-workflow
version: 0.5.0
description: "用 ptask 管理版本、里程碑、任务时加载：先查状态，先问再建，真实写回与收口。"
---

# ptask 周期约束

用 `ptask` CLI 管理版本/里程碑/任务；参数以 `--help` 与返回为准。

1. **定位与启动**：在项目根执行（或 `ptask --root <项目根>` / `PTASK_ROOT`）；先 `ptask status`（含 closeout/未读）、`ptask inbox list`、`ptask task list --ready`。无项目先问用户；运维用 `ptask init`/`doctor`。
2. **先问再建**：新版本号先 `ptask version suggest` 给候选，用户选定后才 `ptask version create <版本号> --name ... --description ...`（可加 `--activate`）；复杂需求先给方案、批准后再建项/开工；发版/部署/对外/付费/不可逆、用户验收签收须有用户真实答复。无提问机制就停下交回；沉默、空白、跳过、超时不是同意。
3. **版本与里程碑**：版本写明目标/范围/验收。建里程碑前先 `ptask milestone list` 查重，能复用/调整就不新建；新建须说清交付物、为何既有不够、如何判定，并填 `description`/`deliverable`。不为单个任务/反馈建里程碑；用户验收用 `--accept-mode user`（或 `customer`）；任务全完成≠验收，关闭需 `--evidence`，用户验收另需签收原文 `--sign-off`。
4. **任务与写回**：只有真做才 `ptask task start <id>`；按检查点 `ptask task note <id> --kind progress "..."` 写状态/结果/下一步/卡点；被卡 `ptask task block <id> --reason "..." --waiting-on ... --owner ...` 并请示用户；否则 `ptask task handoff`（`--note/--next`）或 `ptask task release`；不抢持有、不留无进展 doing。
5. **完成**：只从 doing 完成；`ptask task complete <id> --evidence "..." --version <真实发布标签或提交哈希>`；证据先写交付摘要，再写可复核的验证/文件/命令/提交；不编造、不绕过硬校验。
6. **收口**：结束前用 `ptask status --closeout` 核对 open/doing；逐项 done/block/handoff；blocked 逐条给原因、等待对象和推荐并请示；汇报分“本轮完成/待外部阻塞/遗留待办”，未验证或未完成明说。
