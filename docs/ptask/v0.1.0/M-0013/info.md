---
schema: ptask/v1
kind: milestone
id: M-0013
name: 进度页任务限量与会话视图
status: done
order: 5
versionSeq: 5
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria: []
deliverable: ""
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-25T07:20:15.232Z
updatedAt: 2026-12-25T12:32:37.008Z
revision: 1
---
目标：里程碑任务、正在做、接下来默认最多5条且可展开收起，里程碑任务按进行中→未开始→阻塞→已完成排序并含已完成；右上角仅当前会话复选框默认不勾选，勾选只显示当前会话内容并支持 session URL 参数与会话链接。验收：真实浏览器覆盖排序、5条阈值、更多/收起、轮询保留、当前会话过滤与URL参数；页面无回归；文档与台账同步。