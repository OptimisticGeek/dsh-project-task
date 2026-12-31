---
schema: ptask/v1
kind: milestone
id: M-0066
name: 技能版本与项目版本对齐
status: done
order: 56
versionSeq: 4
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1. SKILL.md frontmatter version 为 0.5.2
  - 2. skills-manifest 断言与 HELP 引用同步为 0.5.2
  - 3. 相关测试通过并推送 main
deliverable: 技能版本对齐 v0.5.2 的 SKILL.md 与同步后的测试/文档引用。
reason: ""
doneEvidence: 对照 3 条验收标准核验：①SKILL.md frontmatter version 为 0.5.2（与项目版本 v0.5.2 一致）；②skills-manifest 断言与 HELP 引用同步为 0.5.2；③skills-manifest、skills-install、doc-rules 17/17 通过，并推送 main。提交 bec7c70。
signOff: ""
acceptedAt: 2026-12-31T07:09:08.336Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T07:08:30.006Z
updatedAt: 2026-12-31T07:09:08.336Z
revision: 1
---
目标：ptask-workflow 技能 frontmatter 版本与项目当前版本 v0.5.2 保持一致（不再独立递增 0.6.x），保持 v0.5.2 版本号不变。范围：SKILL.md 版本号、skills-manifest 断言、HELP 文档引用同步。判定：技能版本为 0.5.2、相关测试通过、提交并推送 main。