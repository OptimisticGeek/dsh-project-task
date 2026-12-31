---
schema: ptask/v1
kind: milestone
id: M-0060
name: 多代理并行与验收纪律
status: done
order: 50
versionSeq: 5
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1. 技能提供验收与交付纪律参考——独立验收/用户原话可追溯/用户视角清单/运行态观察/结论措辞
  - 2. 技能提供多代理并行与依赖治理参考——soft 契约先行/台账唯一真相/受阻升级协议
  - 3. NOT_READY 错误给出 soft 调整指引且帮助文档说明 soft 语义
  - 4. 相关测试通过且无回归
deliverable: skills/ptask-workflow 验收与多代理并行参考；SKILL.md 规则 9 与并行条款；CLI NOT_READY 补救提示与依赖帮助补全；回归测试。
reason: ""
doneEvidence: 对照 4 条验收标准逐项核验：①验收与交付纪律参考 acceptance.md 落地（独立验收/用户原话可追溯/用户视角清单/运行态观察/结论措辞），SKILL.md 规则 9 引用，skills-manifest 3/3；②多代理并行与依赖治理参考 team-parallel.md 落地（soft 契约先行/台账唯一真相/受阻升级），skills-manifest 3/3；③NOT_READY 消息含 dependency update ... --dep-type soft 指引，catalog 帮助说明 soft 不阻塞开工，cli-guidance 6/6；④映射集 97/97 通过无回归。提交 7e16dc8。
signOff: ""
acceptedAt: 2026-12-31T01:37:07.156Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T01:32:39.058Z
updatedAt: 2026-12-31T01:37:07.156Z
revision: 2
---
目标：把多代理并行开发与验收中暴露的通用问题固化为可执行规范——验收独立且可追溯、用户视角清单、运行态观察、结论措辞；并行开发用 soft 依赖契约先行、台账唯一真相、受阻升级。范围：ptask-workflow 技能新增验收与并行参考、SKILL.md 规则；CLI NOT_READY 补救指引与依赖帮助补全。判定：技能与 CLI 指引测试通过、相关套件无回归、文档只含通用描述。