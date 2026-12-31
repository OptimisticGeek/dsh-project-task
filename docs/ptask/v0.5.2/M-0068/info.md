---
schema: ptask/v1
kind: milestone
id: M-0068
name: README 用户视角重构与 CLI 参考拆分
status: done
order: 58
versionSeq: 6
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1. README 以前置理念/问题/分档/模型/人机分工/自然语言用例为主
  - 2. CLI 命令参考拆到 docs/CLI.md 且覆盖全部命令/动作与参数
  - 3. README 说明人机分工/事实源在 docs/ptask/何时会停下征询用户
  - 4. 相对链接有效/测试通过
deliverable: 用户视角 README 与 docs/CLI.md 命令参考；互链与一致性校验。
reason: ""
doneEvidence: 对照 4 条验收标准核验：①README 前置理念/问题/四档/模型/人机分工/自然语言用例；②CLI 参考拆到 docs/CLI.md，覆盖 10 命令/38 动作与参数、退出码；③README 说明人机分工、事实源在 docs/ptask、何时会停下征询用户；④相对链接全部有效，doc-rules 5/5 通过。提交 ad3829e。
signOff: ""
acceptedAt: 2026-12-31T07:25:28.704Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T07:24:16.077Z
updatedAt: 2026-12-31T07:25:36.752Z
revision: 2
---
目标：README 以协作理念与边界为主——解决什么问题、分档原则、版本→里程碑→任务、人机分工、如何看结果、何时会征询用户；CLI 命令退到 Agent 执行层并拆到 docs/CLI.md。范围：README 重写、docs/CLI.md 新建、相关文档互链。判定：README 无大段命令教学、含自然语言用例与人机分工；CLI 参考完整准确。