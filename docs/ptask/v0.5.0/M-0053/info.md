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
reason: 补充 skill 软链接安装、已安装 agent 工具清单与版本不一致更新（T-0506）
doneEvidence: |-
  按老板 2026-12-30 决定“先按 DSH 验收，外部宿主后续补”完成 M-0053 验收（含 T-0505 设置页技能一键安装与 T-0506 软链接安装/已安装工具/版本不一致更新）：
  ① MCP 全链路移除（lib/mcp 删除、ptask mcp serve 移除、MCP 设置/同步 API 与客户端 UI/locale 移除、依赖/测试/文档清理）；
  ② CLI 10 命令/35 动作（mcp serve 换为 skills install）；
  ③ skill ptask-workflow（1,194 字/description 41 字）；
  ④ 安装只使用指向插件源码的目录链接：优先符号链接，Windows 无权限（EPERM）时先说明并回退 NTFS junction，不复制、不硬链接；改源码立即生效；
  ⑤ 设置页技能卡片按本机已安装的 agent 工具目录显示目标（未安装不显示），并区分未安装/已安装（链接）/版本不一致（需更新/覆盖）/副本（非链接，需转换）/链接指向别处（需重链）；一键安装/更新覆盖旧副本与旧版本为他处链接；
  ⑥ 验证：npm test 18/18，受影响测试 54/54；本机 20 个目标全部为目录链接（PowerShell 显示 Junction，Node isSymbolicLink 为 true，readlink 指向插件源码），源码探针 20/20 立即可见；GET/POST /settings/skills 实测返回 20 个 linked；未列入 .gemini/.copilot/.cc-switch/.marvis 并说明原因；
  ⑦ 外部宿主三场景按老板决定延后为 T-0504（需求池 blocked）。T-0491–T-0498 保留历史 done。提交 677da2c（T-0506）、039998a（T-0505）。
signOff: ""
acceptedAt: 2026-12-30T06:26:16.596Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T14:08:19.858Z
updatedAt: 2026-12-30T06:26:16.596Z
revision: 8
---
按老板 2026-12-30 决定在 v0.5.0 内改写：彻底移除 MCP，只保留 ptask CLI 与 1 个薄 skill（ptask-workflow）；旧 MCP 任务 T-0491–T-0498 保留历史完成记录、不篡改证据；新增退场/技能/安装/测试/文档任务。