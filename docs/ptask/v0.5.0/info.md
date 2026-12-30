---
schema: ptask/v1
kind: version
id: v0.5.0
name: 0.5.0 CLI + skill 极简交付（MCP 退场）
status: active
order: 7
activatedAt: 2026-12-29T14:08:12.569Z
releasedAt: null
createdAt: 2026-12-29T14:08:11.995Z
updatedAt: 2026-12-30T02:49:07.814Z
revision: 2
---
目标：在 v0.5.0 内改写——彻底移除 MCP，只保留 ptask CLI（10 命令/35 动作）与 1 个跨宿主薄 skill（ptask-workflow，一键软连接安装），覆盖版本/里程碑/任务创建与维护；旧 MCP 交付退场并保留历史记录。范围：MCP 服务端/宿主集成/设置页/配置同步/依赖/文档/测试移除；skill 与 ptask skills install（替换 mcp serve，命令数不变）；测试、文档与版本说明改写。验收口径：MCP 现行入口清零；CLI 10/35 与硬门槛测试通过；skill/安装/退场扫描/预算测试通过；DSH 与至少一个有 shell 外部宿主的关键场景记录。