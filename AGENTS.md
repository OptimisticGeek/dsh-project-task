# Agent instructions (this repository)

- **测试/验证先读 [docs/TESTING.md](docs/TESTING.md)**：按改动范围分级，只跑与本次改动关联的测试；**不要默认全量，也不要默认拉起真实浏览器**。无法判断关联范围时先说明判断依据再选最窄的直接测试，仍不确定就请示，不要用全量或浏览器“保险”。
- **真实浏览器独立分层、不计入全量**：只有真实渲染/计算样式/布局/响应式/真实交互/轮询等浏览器行为是验证必需时才用，并只在显式需要时运行关联的 `browser-*` 文件；日常不跑浏览器层；**全量测试范围排除浏览器测试**。规则、触发条件、边界与反例见 [docs/TESTING.md](docs/TESTING.md) §5 与 [docs/BROWSER-TESTS.md](docs/BROWSER-TESTS.md)。
- **全量节流**：`npm run test:full`（**仅非浏览器全部用例**，约 2–3 分钟，并行）只在**发版前、里程碑验收、用户明确要求**时执行一次；浏览器测试单独用 `npm run test:browser` 或 `test:scope -- --browser`，只在确有必要时显式执行，不随全量默认运行。T3 大改不等同于自动全量，集成阶段先跑映射测试。**全量启动前先冻结改动，跑完后再改就作废。**
- **发版前硬门槛：任何发版、发布、部署、对外交付前必须全量测试全部通过并记录证据；分域证据不能替代发版前全量，不得以改动小跳过。** 跨项目/外部 agent 适用 `skills/ptask-workflow/references/testing.md`。
- 子代理在自己的改动范围内测试，并把命令、范围、通过数、工作树/提交状态写进 ptask 任务 `doneEvidence`；主代理不重跑子代理已验证且文件未再变更的测试，只补集成缺口（见 docs/TESTING.md §3）。
- 快速规划：`npm run test:scope` 查看等级、映射的非浏览器测试与关联浏览器组（后者默认不跑）；`npm run test:scope -- --run` 只跑映射的非浏览器测试；`npm run test:scope -- --browser` 仅在必要时显式运行关联浏览器组；`npm run test:full` 仅跑非浏览器全量（不含浏览器）并在必要节点显式运行。
- 台账与写回遵循 `skills/ptask-workflow/SKILL.md`；文档只写最终状态、整篇重写、禁用 `--append`（细则见 `skills/ptask-workflow/references/doc-writing.md`）。
- 不修改用户 DSH profile、凭证或其他未明确授权的范围。
