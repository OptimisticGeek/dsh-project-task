---
schema: ptask/v1
kind: milestone
id: M-0037
name: 历史已完成需求归档
status: done
order: 27
versionSeq: 24
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 需求池不再包含已完成任务
  - 迁移任务数量/状态/完成证据/归档标记保持不变
  - 迁移前全量备份可回退
deliverable: 从需求池迁入 v0.1.0 的存量已完成任务（含已归档），保留原状态、完成证据与归档标记
reason: ""
doneEvidence: 验收对照：①需求池不再包含已完成任务：迁移前 default done=176（含归档31），实际执行 migrate default-done 后 default done=0、archived=0，仅余 blocked 2（T-0454/T-0455 搁置）+ cancelled 2；②迁移任务数量/状态/完成证据/归档标记保持不变：176 条迁入 v0.1.0 M-0037（145 活跃 +31 归档），M-0037 进度 177/177（含 T-0461），原 doneVersion/doneEvidence/archived 状态保留；③迁移前全量备份可回退：手工备份与命令备份路径已在 T-0461 证据记录；另有 test/default-done-migration.test.mjs 覆盖 dry-run、幂等、备份、归档迁移与 done guard；④后续边界：版本化项目在 default 上直接 done 被 INVALID 拒绝并提示先认领到版本里程碑。提交 4b7348e。
signOff: ""
acceptedAt: 2026-12-28T09:29:00.662Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T09:18:16.730Z
updatedAt: 2026-12-28T09:29:00.662Z
revision: 1
---
承载 org v2 前未归属版本的存量已完成需求，统一归入基线版本 v0.1.0；需求池只保留未完成或搁置需求。