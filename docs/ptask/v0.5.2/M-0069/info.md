---
schema: ptask/v1
kind: milestone
id: M-0069
name: 经验吸收：CLI 入参治理与 migrate 语义修正
status: done
order: 59
versionSeq: 7
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 入参含首尾反斜杠/引号时被清洗并告警
  - migrate files 恢复可用且普通 migrate 对遗留项目给出迁移指引
  - skill 规则泛化无项目专名
  - 映射测试通过
deliverable: CLI 校验与 migrate/doctor 修正代码+测试通过；skill 规则更新；台账写回。
reason: ""
doneEvidence: T-0574/T-0575 完成：CLI 入参清洗与 migrate/doctor 语义修正、skill 实战守则吸收；映射测试 118/118 通过；提交 5342661、2c9315c
signOff: ""
acceptedAt: 2027-01-01T09:47:57.979Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T09:38:37.004Z
updatedAt: 2027-01-01T09:47:57.979Z
revision: 1
---
把真实验收会话沉淀的经验泛化为产品规则：入参清洗防 shell 转义污染；migrate 子命令面恢复与语义修正；doctor 存储模式提示；skill 增加存储模式/转义/对账/交互规则。