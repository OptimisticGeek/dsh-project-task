---
schema: ptask/v1
kind: milestone
id: M-0056
name: CLI 可用性与写回治理
status: done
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
doneEvidence: 对照 4 条验收标准逐项核验：①失效命令引用清零且回归测试在位——T-0539 修复 lib/bin/templates 全部用户可见失效引用（80+ 处）并新增 message-command-hints 白名单回归测试；T-0547 新增 cli-help-consistency 一致性测试（移除命令与可路由面不相交、替代引用指向活命令）；T-0548 消除嵌套文案。②默认列表活动任务可见且截断明示——T-0540 活动状态优先排序 + 显式 limit 不截断 + 整行截断明示未显示条数。③全部任务完成附证据——11/11 任务均 complete 且 doneEvidence 含验证摘要与提交号（6f8a124/21969d7/458bc92/35e7ac3/7b5aaf0/65ff0a6/456a530/b623bcc/801b18c/78d162f/0fc9dc8）。④收口清零——批次完成时 open/doing 清零；全量测试 486/486 通过（含修复 re-block 守卫 person 比较缺陷与 5 项既有测试期望漂移）。偏差说明：收口后按持续观察的新发现登记了后续任务 T-0550（依赖管理可用性，需求池 open，P2）——属下一批工作项，不在本里程碑 11 项范围。
signOff: ""
acceptedAt: 2026-12-30T17:28:41.045Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-30T15:52:11.875Z
updatedAt: 2026-12-30T17:28:41.045Z
revision: 1
---
修复 CLI 消息层、列表渲染、写回防护、状态机、帮助文档与健康检查的 11 项可用性与状态表达问题；每项修复附回归测试或受影响域测试证据。