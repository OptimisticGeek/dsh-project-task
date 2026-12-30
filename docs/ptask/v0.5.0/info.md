---
schema: ptask/v1
kind: version
id: v0.5.0
name: 0.5.0 CLI + skill 极简交付（MCP 与任务模式退场、文档链路治理）
status: released
order: 7
activatedAt: 2026-12-29T14:08:12.569Z
releasedAt: 2026-12-30T15:55:05.809Z
createdAt: 2026-12-29T14:08:11.995Z
updatedAt: 2026-12-30T15:55:05.809Z
revision: 3
---
目标：在 v0.5.0 内完成——彻底移除 MCP 与任务模式，保留 ptask CLI 与跨宿主薄 skill（ptask-workflow），并治理文档生成链路（写作规范可达、只写最终态、证据单源、无逐任务催更）。范围：MCP 与任务模式相关预设/persona/设置/既有门禁移除；ptask-workflow 文档规则与 references、提示词/模板/CLI 文案统一；docHint、progress/doneEvidence、任务 md、compile、文档校验与 v0.5.0 文档重写；测试与文档更新。验收口径：MCP 与任务模式现行入口清零；文档规范可达且 v0.5.0 文档在篇幅内、无过程流水；progress/doneEvidence 不重复；受影响与新增测试通过；真实 DSH 重载后默认 ptc、无任务模式入口、skill 可加载、进度页可用。