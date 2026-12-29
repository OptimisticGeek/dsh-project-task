---
schema: ptask/v1
kind: milestone
id: M-0019
name: 进度页筛选空态自动回退
status: done
order: 11
versionSeq: 11
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria: []
deliverable: ""
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-25T09:31:29.450Z
updatedAt: 2026-12-25T12:32:41.813Z
revision: 1
---
目标：进度页筛选结果为空时按「仅当前会话→仅看我的」顺序自动回退一次并明确提示当前范围；手动筛选受尊重，不循环改选。验收：真实浏览器覆盖各回退路径、提示、轮询不重置与回归。