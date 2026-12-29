---
schema: ptask/v1
kind: milestone
id: M-0029
name: 默认里程碑
status: done
order: 21
versionSeq: 21
acceptMode: user
dependsOnMilestone: []
acceptanceCriteria: []
deliverable: 完成版本 v0.1.0 的全部规划交付，里程碑验收齐备后发版
reason: ""
doneEvidence: 默认里程碑，无独立任务，随 v0.1.0 版本发版关闭。
signOff: 老板 2026-12-28 指示：当前先完成 v0.1.0 发版。
acceptedAt: 2026-12-28T07:46:05.611Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-27T18:17:32.690Z
updatedAt: 2026-12-28T07:46:05.611Z
revision: 2
---
目标：ptask 层级模型从 里程碑-阶段-任务 重构为 版本-里程碑-任务-子任务(可选)，阶段层完全弃用。范围：数据模型/存储/CLI/UI/导出/迁移/测试/文档。验收口径：node --test 全绿；新建版本→里程碑→任务全流程走通；真实数据一次性迁移完成且可回退。