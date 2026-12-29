---
schema: ptask/v1
kind: milestone
id: M-0053
name: MCP/CLI 收尾与宿主集成
status: active
order: 43
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 设置页可写 MCP 配置且 MCP 内部读取生效
  - 页面无旧 Git 渲染残留
  - 真实 DSH 多会话与外部 MCP 宿主有可复现记录
  - 快测与发版前全量串行通过
deliverable: MCP/CLI 收尾代码、旧 Git 页面残留清理、宿主验收记录与版本说明
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-29T14:08:19.858Z
updatedAt: 2026-12-29T14:08:19.858Z
revision: 0
---
收口 0.5.0 剩余项：清理旧页面/旧入口残留，补齐 MCP 配置与宿主集成验收，记录真实 DSH 多会话与外部 MCP 宿主验证。