---
schema: ptask/v1
kind: milestone
id: M-0061
name: 版本说明草稿与页面表达修复
status: done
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
doneEvidence: 对照验收标准逐项核验：1) compile 前置/一句话结果归入本版重点、不再进注意事项（version-notes 测试 + 独立合成与真实文档编译验证）；2) 进度页区分草稿/定稿：草稿显示自动草稿徽标与提示、不裸显横幅/机器标记、releaseCheck notesPresent=false 且给草稿未定稿原因、总览风险与就绪度同步（progress-versions、browser-progress-versions 4/4、独立浏览器实时页/临时草稿与定稿项目验证）；3) v0.5.1 版本说明人工定稿 598 字、含 M-0061，version lint 0 错误 0 警告；4) 相关测试通过：优化后 npm run test:full 非浏览器 452/452 + 浏览器 49/49 = 501/501 pass、0 fail（约 512s，提交 438ec76）；独立验收代理两轮复验通过（详见 T-0556..T-0560 doneEvidence 与提交 0ba1236/438ec76）。
signOff: ""
acceptedAt: 2026-12-31T02:50:17.120Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T01:39:48.863Z
updatedAt: 2026-12-31T02:50:17.120Z
revision: 1
---
修复进度页把版本说明机械草稿当作已就绪并原样展示的问题，以及 version compile 把里程碑一句话结果并入注意事项的问题；人工定稿 v0.5.1 版本说明，使发版核对与页面表述可信。