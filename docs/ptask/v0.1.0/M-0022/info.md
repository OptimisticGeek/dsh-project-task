---
schema: ptask/v1
kind: milestone
id: M-0022
name: 多仓库工作区分支显示
status: done
order: 14
versionSeq: 14
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria: []
deliverable: ""
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-25T10:32:00.662Z
updatedAt: 2026-12-25T12:32:44.489Z
revision: 1
---
工作区根目录本身不是 git 仓库，但包含多个子仓库/工作树（如 redacted-workspace）。让进度页按仓库展示当前分支并保留单仓库兼容，让任务详情在没有后台快照时仍显示已记录的完成分支。