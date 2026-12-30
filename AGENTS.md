# Agent instructions (this repository)

- **测试/验证先读 [docs/TESTING.md](docs/TESTING.md)**：按改动范围分级执行；小改只跑直接相关测试；大改只在集成/验收阶段跑一次全量；**不要每次改动都跑全量**。
- **发版前硬门槛：任何发版、发布、部署、对外交付前必须全量测试全部通过并记录证据；分域证据不能替代发版前全量，不得以改动小跳过。** 跨项目/外部 agent 适用 `skills/ptask-workflow/references/testing.md`。
- 子代理在自己的改动范围内测试，并把命令、范围、通过数、工作树/提交状态写进 ptask 任务 `doneEvidence`；主代理不重跑子代理已验证且文件未再变更的测试，只补集成缺口（见 docs/TESTING.md §3）。
- 快速规划：`npm run test:scope` 查看等级与映射测试；`npm run test:scope:run` 只跑映射集；`--full` 用于 T3 集成或发版前显式全量。
- 台账与写回遵循 `skills/ptask-workflow/SKILL.md`；文档只写最终状态、整篇重写、禁用 `--append`（细则见 `skills/ptask-workflow/references/doc-writing.md`）。
- 不修改用户 DSH profile、凭证或其他未明确授权的范围。
