---
schema: ptask/v1
kind: milestone
id: M-0030
name: 重构交付
status: done
order: 22
versionSeq: 22
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - node --test 全绿
  - 全流程走通
  - 迁移校验通过且备份可回退
deliverable: 可运行代码＋测试全绿＋迁移完成＋文档与实现一致
reason: ""
doneEvidence: 6/6 任务已完成并附证据；基线记录全量 node --test 400/400 通过且真实浏览器验证通过；本次发版前复核 versioning、version-domain、milestone-cli、org-v2-core 测试 28/28 通过；版本域迁移已执行并保留备份，可回退。
signOff: ""
acceptedAt: 2026-12-28T07:46:04.657Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-27T18:17:34.073Z
updatedAt: 2026-12-28T07:46:04.657Z
revision: 1
---
完成 org v2 重构的全部交付：核心模型、CLI、UI、导出、迁移、测试与文档同步