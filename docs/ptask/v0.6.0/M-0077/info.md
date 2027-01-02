---
schema: ptask/v1
kind: milestone
id: M-0077
name: CLI 入口收敛与旧命令清理
status: done
order: 67
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - ptask --help --all 仅含 6 命令 33 动作
  - 旧命令无路由无兼容映射
  - README/CLI.md/HELP.md 无旧入口调用写法
  - 统一指向 4 个入口
  - skills/ptask-workflow 内每个入口/命令均有独立文档并可从 SKILL.md 索引
  - 关联测试通过并留证
deliverable: 4 入口 CLI；README/CLI.md/HELP.md 同步；skills 分命令文档；旧命令/兼容残留清理结果与验证记录
reason: ""
doneEvidence: 交付物齐备：ptask 6 命令/33 动作，独立入口 ptask-doc/ptask-migrate/ptask-web；README/docs/CLI.md/docs/HELP.md/docs/INSTALL.md/docs/VERSIONING.md 与 skills 无旧入口引用；references/commands 11 篇。逐条核验：①--help 仅 6 命令，show/init/task done/version prompt 均按未知报错且无兼容映射（LEGACY 表已删）；②文档 grep 无旧命令调用；③每个入口/命令有独立文档并由 SKILL.md 指向；④removed-messages/cli-command-contract/cli-help-consistency/skills-manifest/doc-rules 等通过（全量 499/499）。
signOff: ""
acceptedAt: 2027-01-01T21:48:10.812Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T21:12:46.321Z
updatedAt: 2027-01-01T21:48:10.812Z
revision: 1
---
目标：ptask 只保留日常协调 6 命令，运维与文档入口独立为 ptask-migrate / ptask-doc / ptask-web；旧命令彻底删除不留兼容层；文档与技能与实现一致。