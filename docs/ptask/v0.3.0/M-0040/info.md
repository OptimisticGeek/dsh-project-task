---
schema: ptask/v1
kind: milestone
id: M-0040
name: 版本页紧凑布局与分支归属说明
status: done
order: 30
versionSeq: 3
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 竖屏/横屏下当前版本详情首屏可见且无横向溢出
  - 版本列表不再重复详情指标
  - 分支页对未关联提交给出明确说明且提交说明版本号统一小写
deliverable: 紧凑版本切换区 + 响应式版本页布局；分支页未关联提交说明与版本号小写展示；对应测试
reason: ""
doneEvidence: 对照验收标准：竖屏 688×865 与横屏 1024×700 实测当前版本详情首屏可见且无横向溢出（browser-progress-versions 新增布局断言）；版本列表不再重复详情指标（移除 .ver-item__rows 与迷你进度条）；分支页未关联提交显示说明且提交说明版本号统一小写、任务行显示“版本 vX.Y.Z”（browser-progress-branch-status 断言）；非浏览器 368/368、浏览器 47/47 通过。
signOff: ""
acceptedAt: 2026-12-28T11:35:46.457Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T11:28:38.693Z
updatedAt: 2026-12-28T11:35:46.457Z
revision: 1
---
修复版本页排版导致当前版本信息难以快速获取的问题，适配竖屏/横屏；说明分支页未关联版本号来源并明确归属口径。