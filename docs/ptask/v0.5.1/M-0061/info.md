---
schema: ptask/v1
kind: milestone
id: M-0061
name: 版本说明草稿与页面表达修复
status: active
order: 51
versionSeq: 6
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1) compile 草稿把里程碑一句话结果归入本版重点
  - 不再污染注意事项
  - 2) 进度页区分草稿与定稿
  - 草稿不计入发版就绪且不裸显标记
  - 3) v0.5.1 版本说明人工定稿并通过 version lint
  - 4) 相关测试通过。
deliverable: 编译器与草稿态投影/页面修复；人工定稿的 v0.5.1 版本说明；回归测试与文档更新。
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-31T01:39:48.863Z
updatedAt: 2026-12-31T01:39:48.863Z
revision: 0
---
修复进度页把版本说明机械草稿当作已就绪并原样展示的问题，以及 version compile 把里程碑一句话结果并入注意事项的问题；人工定稿 v0.5.1 版本说明，使发版核对与页面表述可信。