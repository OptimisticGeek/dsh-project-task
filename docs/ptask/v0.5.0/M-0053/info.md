---
schema: ptask/v1
kind: milestone
id: M-0053
name: MCP 退场与 CLI/skill 收尾
status: active
order: 43
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - MCP 现行入口清零（历史记录除外）
  - CLI 仍 10 命令/35 动作且硬门槛测试通过
  - skill 存在且正文不超过 1200 字
  - ptask skills install 软连接幂等且不覆盖用户副本
  - 预算与退场扫描测试通过
  - DSH 与至少一个有 shell 外部宿主的关键场景记录（无宿主条件时如实标注）
deliverable: MCP 退场后的 CLI + skill 交付：MCP 服务/配置/同步/页面/依赖/文档/测试移除；skills/ptask-workflow 与 ptask skills install；更新后的测试与 v0.5.0 版本说明；宿主验证记录。
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-29T14:08:19.858Z
updatedAt: 2026-12-30T02:49:21.720Z
revision: 2
---
按老板 2026-12-30 决定在 v0.5.0 内改写：彻底移除 MCP，只保留 ptask CLI 与 1 个薄 skill（ptask-workflow）；旧 MCP 任务 T-0491–T-0498 保留历史完成记录、不篡改证据；新增退场/技能/安装/测试/文档任务。