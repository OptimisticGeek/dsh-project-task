---
schema: ptask/v1
kind: milestone
id: M-0021
name: Git交付去向与分支活跃监测
status: done
order: 13
versionSeq: 13
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria: []
deliverable: ""
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-25T09:31:38.067Z
updatedAt: 2026-12-25T12:32:43.606Z
revision: 1
---
目标：后台定时维护任务交付提交相对主分支/活跃分支的状态并写入SQLite，遗漏分支补查、连续24小时确认后幂等建任务提醒；详情页只读SQLite展示交付去向，不在请求中查git。验收：临时git仓库覆盖全部状态/迁移/失败降级/告警幂等，真实仓库只读核验与页面回归。