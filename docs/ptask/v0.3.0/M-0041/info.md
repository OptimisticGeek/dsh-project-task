---
schema: ptask/v1
kind: milestone
id: M-0041
name: 进度与详情页默认深色主题
status: done
order: 31
versionSeq: 4
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - "prefers-color-scheme: light 下进度页与详情页背景均为深色"
  - 卡片深色
  - 文本浅色
  - 版本/需求池/分支等 tab 一致
  - 打印保持浅色
deliverable: 默认深色 token 与页面样式、color-scheme 元信息，浏览器浅色偏好下仍为深色的回归测试
reason: ""
doneEvidence: "对照验收标准：Emulation prefers-color-scheme: light 下实测进度页/详情页背景 rgb(17,24,39)、卡片 rgb(25,34,51)、文本 rgb(236,242,255)、color-scheme=dark（browser-theme-default 断言）；版本/需求池/分支等 tab 共用同一深色 token；打印样式仍为浅色；非浏览器 368/368、浏览器 48/48 通过。"
signOff: ""
acceptedAt: 2026-12-28T11:44:32.493Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T11:37:43.480Z
updatedAt: 2026-12-28T11:44:32.493Z
revision: 1
---
外部浏览器打开进度/详情页时为浅色偏好导致白底，改为默认深色主题，不再依赖系统 prefers-color-scheme。