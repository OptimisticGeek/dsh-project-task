---
schema: ptask/v1
kind: milestone
id: M-0057
name: 依赖管理可用性后续
status: done
order: 47
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 依赖类型可变更且有回归测试
  - 多 ID 依赖原子增删且有回滚测试
  - 全量测试通过
deliverable: main 分支提交：依赖类型可变性（dependency update）、逗号多 ID 原子增删、--dep-type 别名、未知旗标拒绝、帮助参数表补全；新增回归测试，全量测试通过。
reason: ""
doneEvidence: 对照 3 条验收标准逐项核验：①依赖类型可变更且有回归测试——dependency update 子命令（service dep_update + deps.js updateDependency，soft→hard 重验环，事务回滚兜底）落地，dependency-usability.test.mjs 覆盖 update 类型/备注、无效类型、缺边、无更新项四类守卫；②多 ID 依赖原子增删且有回滚测试——dep_add/dep_remove 接收数组或逗号串单事务应用，测试覆盖逗号/重复旗标两形态与「未知 ID 整批回滚无部分边」；③全量测试通过——493/493（含新增 7 项）。附加交付：--dep-type 别名（--type 兼容保留）、未知旗标/子命令显式拒绝、CONFLICT 消息指向 update、help 参数表补全。范围调整：skill 指引条款 SKIP（正文恰在 1200 字符强制上限零余量；update 能力使绕行模式不再必要），已在任务证据中说明。提交：3471037。
signOff: ""
acceptedAt: 2026-12-30T17:53:41.443Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-30T17:53:23.637Z
updatedAt: 2026-12-30T17:53:41.443Z
revision: 1
---
需求池登记的依赖管理可用性跟进：多 ID 依赖原子增删、类型可变性、旗标一致性与帮助文档（源自持续观察的实测摩擦）。