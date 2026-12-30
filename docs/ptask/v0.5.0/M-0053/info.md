---
schema: ptask/v1
kind: milestone
id: M-0053
name: MCP 退场与 CLI/skill 收尾
status: done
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
  - DSH 技能目录加载 ptask-workflow 且自动化验证通过（外部宿主场景按老板决定后续补）
deliverable: MCP 退场后的 CLI + skill 交付：MCP 服务/配置/同步/页面/依赖/文档/测试移除；skills/ptask-workflow 与 ptask skills install；更新后的测试与 v0.5.0 版本说明；宿主验证记录。
reason: 补齐设置页 skill 一键安装（T-0505）
doneEvidence: 按老板 2026-12-30 决定“先按 DSH 验收，外部宿主后续补”完成 M-0053 验收（含 T-0505 设置页技能一键安装补齐）：① MCP 全链路移除（lib/mcp 删除、ptask mcp serve 移除、MCP 设置/同步 API 与客户端 UI/locale 移除、依赖/测试/文档清理）；② CLI 10 命令/35 动作，mcp serve 换为 skills install；③ skill ptask-workflow（1,194 字/description 41 字）；④ CLI skills install + 插件设置页技能一键安装：多目标检测只显示存在目录的 agent，一键安装/同步，幂等、冲突跳过不覆盖；⑤ 验证：npm test 15/15，组合受影响测试 51/51（CLI 契约/启动预算/skill 清单与安装/client/plugin/HTTP/standalone/retired-cli），本机检测到 10 个目标；⑥ DSH 重启后 skill 可加载、MCP 已不可用；设置页技能卡片需再次重启 DSH 复核。外部宿主三场景按老板决定延后为 T-0504（需求池 blocked）。提交 039998a；T-0491–T-0498 保留历史 done。
signOff: ""
acceptedAt: 2026-12-30T03:40:26.521Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T14:08:19.858Z
updatedAt: 2026-12-30T03:40:26.521Z
revision: 6
---
按老板 2026-12-30 决定在 v0.5.0 内改写：彻底移除 MCP，只保留 ptask CLI 与 1 个薄 skill（ptask-workflow）；旧 MCP 任务 T-0491–T-0498 保留历史完成记录、不篡改证据；新增退场/技能/安装/测试/文档任务。