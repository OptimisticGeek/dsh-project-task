---
schema: ptask/v1
kind: milestone
id: M-0056
name: CLI 可用性与写回治理
status: active
order: 46
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 失效命令引用清零且回归测试在位
  - 默认列表活动任务可见且截断明示
  - 全部任务完成附证据
  - 收口清零
deliverable: main 分支提交：失效命令引用修复+白名单回归测试、列表截断与活动任务可见性修复、写回超期提醒+skill 决策点条款、block 幂等+定时子型、help 参数表补全、状态收口与简报下一步呈现优化、doctor node 分级、迁移遗留清理与死代码处理、移除类错误文案修复、任务 ID 治理规则；全量测试通过。
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-30T15:52:11.875Z
updatedAt: 2026-12-30T15:52:11.875Z
revision: 0
---
修复 CLI 消息层、列表渲染、写回防护、状态机、帮助文档与健康检查的 11 项可用性与状态表达问题；每项修复附回归测试或受影响域测试证据。