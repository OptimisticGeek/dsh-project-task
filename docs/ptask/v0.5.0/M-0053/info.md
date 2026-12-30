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
reason: ""
doneEvidence: 按老板 2026-12-30 决定“先按 DSH 验收，外部宿主后续补”完成 M-0053 验收：① MCP 现行入口清零（lib/mcp 删除、ptask mcp serve 移除、MCP 设置/同步 API 与客户端 UI/locale 移除、依赖/测试/文档清理；代码/包/客户端扫描 0 处 MCP 现行引用，历史记录与移除说明保留）；② CLI 仍 10 命令/35 动作，`mcp serve` 替换为 `skills install`，旧 `ptask skill` 仍拒绝；硬门槛测试通过；③ 唯一 skill `skills/ptask-workflow/SKILL.md`（1,194 字、description 41 字）；④ `ptask skills install` 软连接幂等、已有用户副本/其他链接跳过不覆盖，仓库 `.agents/skills` 已安装；⑤ `npm test` 13/13 与组合受影响测试 48/48 通过（cli-command-contract、cli-startup-cost、skills-manifest、skills-install、client、plugin、http-host-half、standalone-cli、retired-cli）；⑥ DSH 侧本会话技能目录已实际加载 `ptask-workflow`；外部宿主真实模型 3 场景按老板决定延后，已移为需求池后续任务 T-0504（blocked，等待可用宿主/登录条件）。T-0491–T-0498 保留历史 done；T-0499、T-0500–T-0503 均附证据完成；提交 f8acb36 与台账提交 08dc300。未验证：外部宿主场景、真实 DSH 设置页人工重载、全量串行/真实浏览器回归。
signOff: ""
acceptedAt: 2026-12-30T02:59:43.970Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T14:08:19.858Z
updatedAt: 2026-12-30T02:59:43.970Z
revision: 4
---
按老板 2026-12-30 决定在 v0.5.0 内改写：彻底移除 MCP，只保留 ptask CLI 与 1 个薄 skill（ptask-workflow）；旧 MCP 任务 T-0491–T-0498 保留历史完成记录、不篡改证据；新增退场/技能/安装/测试/文档任务。