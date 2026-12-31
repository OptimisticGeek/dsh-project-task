---
schema: ptask/v1
kind: milestone
id: M-0062
name: 测试分层与浏览器脚本精简
status: active
order: 52
versionSeq: 7
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1) 浏览器脚本盘点与精简落地
  - 2) 真实浏览器使用规则含触发条件
  - 边界与反例
  - 3) 按改动选测
  - 浏览器独立分层
  - 全量仅必要节点且耗时可控
  - 4) 相关测试通过。
deliverable: 浏览器测试盘点与合并/轻量化；测试选择与执行机制（test-scope/运行器/脚本）；项目与 skill 测试规则同步；验证证据。
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-31T02:56:49.805Z
updatedAt: 2026-12-31T02:56:49.805Z
revision: 0
---
真实浏览器测试过重、全量被反复触发；盘点并精简浏览器脚本，建立按改动范围选测、浏览器独立分层、全量只在发版/里程碑验收等必要节点执行的机制与规则，并在插件实际使用中遵循。