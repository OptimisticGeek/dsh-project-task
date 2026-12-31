---
schema: ptask/v1
kind: milestone
id: M-0063
name: 技能触发描述完善
status: done
order: 53
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1. 描述是完整介绍（是什么/做什么/何时加载）而非碎片词堆
  - 2. 描述 <200 字且覆盖开发/改代码/修 bug/任务/待办/进度/版本/里程碑/验收/交接/继续工作等场景
  - 3. 技能版本与校验测试同步通过
deliverable: 更新后的 skills/ptask-workflow/SKILL.md 触发描述；技能校验测试更新。
reason: ""
doneEvidence: 对照 3 条验收标准核验：①描述为完整介绍（是什么/做什么/何时加载），非碎片词堆；②<200 字（169 字），含写代码、改代码、修 bug、实现功能、重构、写文档、跑测试、发版、交付、验收、任务、待办、TODO、进度、版本、里程碑、交接、继续上次工作、检查任务状态等触发场景；③技能版本 0.5.9 与校验测试（≤200 断言 + 关键场景断言）同步，skills-manifest/skills-install/doc-rules 17/17 通过。提交 0de5389。
signOff: ""
acceptedAt: 2026-12-31T06:40:58.717Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T06:40:15.385Z
updatedAt: 2026-12-31T06:41:09.741Z
revision: 2
---
目标：ptask-workflow 技能在用户会话中可被准确理解与稳定触发。范围：SKILL.md 触发描述重写为完整介绍（是什么、做什么、何时加载），覆盖开发/改代码/修 bug/任务/待办/进度/版本/里程碑/验收等场景；技能版本同步与测试校验。判定：描述完整可独立读懂、<200 字、包含关键触发场景；相关测试通过。