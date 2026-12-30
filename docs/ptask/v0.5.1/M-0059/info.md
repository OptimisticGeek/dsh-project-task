---
schema: ptask/v1
kind: milestone
id: M-0059
name: CLI 指引与消息补全
status: done
order: 49
versionSeq: 4
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 里程碑详情链接可生成且校验在位
  - 完成守卫消息指明补救命令
deliverable: main 分支提交：milestone link 子命令（存在性/格式校验）、迁移提示更新、完成守卫消息补救指向；新增回归测试，相关套件无回归。
reason: ""
doneEvidence: "对照 2 条验收标准逐项核验：①里程碑详情链接可生成且校验在位——milestone link 生成 #M- 锚点直达链接，存在性（org store）与格式（M-数字）校验经测试与冒烟验证；task show --link 回归通过。②完成守卫消息指明补救命令——CONFLICT 消息现含 task start 指引，测试断言消息内容。附加：迁移提示更新为三条活路径且一致性测试通过。全量测试 497/497 通过。"
signOff: ""
acceptedAt: 2026-12-30T18:50:31.655Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-30T18:36:13.792Z
updatedAt: 2026-12-30T18:50:31.655Z
revision: 1
---
需求池登记的 CLI 指引跟进：里程碑详情链接生成路径与完成守卫补救提示（源自多代理开发会话实测摩擦）。