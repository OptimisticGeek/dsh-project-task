---
schema: ptask/v1
kind: milestone
id: M-0033
name: 任务启动成本精简
status: done
order: 26
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 启动成本相关实现任务全部完成并附验证证据
  - 新任务启动可控制 token 估算较基线约 15005 tokens 降至不超过 6000 tokens（降幅不少于 60%）
  - node --test 全量通过
  - 核心硬规则仍被提示词或按需引用完整覆盖且无行为回归
deliverable: 精简后的 persona 提示词、project-task-board 与 boss-communication 技能及按需 references、ptask 轻量只读输出（policy show --brief、milestone list --active）、文档索引与更新后的契约测试，以及前后 token 估算复核。
reason: ""
doneEvidence: 验收对照：①M-0033 七项任务 T-0447~T-0453 全部 done 并附证据；②启动 token 估算复核：node tools/measure-startup-cost.mjs 输出 persona 2798 + skill 2195 + policy show --brief 265 + milestone list --active 65 + status/ready/inbox 231 = 5554 tokens，较基线 15005 tokens 下降 63.0%，满足 ≤6000 与 ≥60%，降幅口径与基线一致；③全量 node --test 411/411 通过（0 失败），契约测试 project-leader-mode 5/5、doc-contract 2/2、cli-command-contract 4/4、cli-startup-cost 3/3 覆盖核心硬规则与轻量输出；④核心硬规则仍由 persona 常驻 + 按需 references（versioning/superagent/delegation/blocking/branch-hygiene/admin）完整覆盖，行为测试无回归；⑤里程碑版本文档已写入 docs/versions/v0.2.0_M-0033.md。
signOff: ""
acceptedAt: 2026-12-28T08:45:17.351Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T07:18:49.779Z
updatedAt: 2026-12-28T08:45:17.351Z
revision: 4
---
把任务模式每个新任务的可控制启动成本从约 1.5 万 tokens 降到约 5k–6k，同时保留全部硬性交付规则与行为质量。