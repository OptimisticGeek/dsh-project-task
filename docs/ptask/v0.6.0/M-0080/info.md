---
schema: ptask/v1
kind: milestone
id: M-0080
name: v0.6.0 阶段验证与收口
status: done
order: 70
versionSeq: 4
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - "npm run test:full 100% 通过并记录统计"
  - ptask status --closeout 无 open/doing/blocked 遗留或已逐条说明
  - 本轮变更文件与验证证据写入任务 doneEvidence
deliverable: 全量非浏览器测试结果、CLI/技能文档一致性检查、台账收口记录
reason: ""
doneEvidence: 全量非浏览器 npm run test:full 499/499 exit 0（193s，日志 .tmp/full-v060-2.log）；ptask status --closeout clear=true 无 open/doing/blocked；T-0609..T-0617 全部 done 并逐条证据；遗留（真实浏览器组未跑、v0.6.0 未发版/未写版本说明）已在 T-0616 doneEvidence 写明。
signOff: ""
acceptedAt: 2027-01-01T21:48:18.285Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T21:12:52.031Z
updatedAt: 2027-01-01T21:48:18.285Z
revision: 1
---
目标：对上述改动做集成回归，确认全量非浏览器测试通过、文档与台账一致，形成可交接证据。