---
schema: ptask/v1
kind: milestone
id: M-0071
name: 分支视图实施
status: done
order: 61
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 投影口径与全量重算一致
  - 增量失效/squash/unpushed 解析有测试
  - 页面只读无门禁
  - CLI/schema/daemon 无改动。
deliverable: lib/branch-overview.js + GET /api/branches + 进度页分支 tab；单元测试与文档。
reason: ""
doneEvidence: 16/16 任务全部完成并附证据收口；用户于 2027-01-02 拍板发布 v0.5.3（程序性验收，为激活 v0.5.5 腾出发布火车）
signOff: ""
acceptedAt: 2027-01-01T17:36:52.899Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T10:54:28.253Z
updatedAt: 2027-01-01T17:36:52.899Z
revision: 1
---
在 v0.5.3 内交付只读分支视图：增量投影模块、只读路由、进度页分支 tab 四分区、文档同步。