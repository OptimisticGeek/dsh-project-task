---
schema: ptask/v1
kind: milestone
id: M-0036
name: 版本文档自动化与发版核对
status: done
order: 24
versionSeq: 4
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 发版时返回并展示里程碑文档覆盖情况与版本说明来源
  - 缺文档或仅汇总部分文档时明确提示
  - 任务完成或里程碑验收时若里程碑文档缺失或滞后于任务变更则给出提示
  - 提示不自动改写或覆盖现有里程碑文档与人工定稿
  - 相关测试通过
deliverable: 发版结果中的里程碑文档覆盖与版本说明来源提示；任务完成/里程碑验收时的里程碑文档缺失或滞后提示；相关测试与验证证据。
reason: ""
doneEvidence: M-0036 两项任务已完成：version release 返回里程碑文档覆盖与版本说明来源提示；任务完成/里程碑验收在文档缺失或滞后时返回 docHint 且不自动改写文档。version-notes、versioning、version-domain、org-v2-core 测试 41/41 通过；真实 CLI 已验证缺失文档提示且未自动创建文档。
signOff: ""
acceptedAt: 2026-12-28T08:10:27.424Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T08:06:39.328Z
updatedAt: 2026-12-28T08:10:27.424Z
revision: 2
---
让版本说明与里程碑文档在发版和交付过程中可核对：发版时报告里程碑文档覆盖与版本说明来源；任务完成或里程碑验收时提示里程碑文档缺失或滞后，不静默跳过，也不自动覆盖人工定稿。