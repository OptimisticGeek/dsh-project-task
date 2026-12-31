---
schema: ptask/v1
kind: milestone
id: M-0065
name: 技能触发词补全：收口/接管/说明/进度
status: done
order: 55
versionSeq: 3
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1. description 覆盖四组用户原话级触发词：关闭里程碑/验收证据/签收/接管/释放占用/版本说明/changelog/版本/里程碑进度
  - 2. 正文规则 4 含被占用先 status --sessions 核实再 task start --takeover 的指引
  - 3. 正文规则 1 含进度页/看板以 status 为准的提示
  - 4. 相关测试通过
deliverable: 更新后的 SKILL.md（description 升级 + 正文路由补句）与 skills-manifest 断言。
reason: ""
doneEvidence: 对照 4 条验收标准核验：①description 覆盖四组用户原话级触发词（关闭里程碑/验收证据/签收、接管/释放占用、版本说明/changelog、版本/里程碑进度），覆盖对比 old MISS 到 new hit；②正文规则 4 含被占用先 status --sessions 核实再 task start --takeover；③规则 1 含进度页/看板以 status 为准；④skills-manifest、skills-install、doc-rules 17/17 通过。提交 6c35208。
signOff: ""
acceptedAt: 2026-12-31T07:05:44.751Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T07:04:20.271Z
updatedAt: 2026-12-31T07:05:58.967Z
revision: 2
---
目标：补全 ptask-workflow 触发描述的高频用户原话级词汇（关闭里程碑/验收证据/签收、接管/释放占用/并行、版本说明/changelog、版本/里程碑进度），并在正文补会话接管与进度页入口提示。范围：SKILL.md description 增量、正文规则 1/4 补句、skills-manifest 断言。判定：四组场景词在 description 中命中；正文含接管与进度页提示；技能测试通过。