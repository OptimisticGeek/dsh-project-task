---
schema: ptask/v1
kind: milestone
id: M-0042
name: 分支版本归属与版本页文档整合
status: done
order: 32
versionSeq: 5
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 未推送任务按版本聚合无重复版本前缀且时间轴竖横屏可读
  - 提交按激活/发版时间归属
  - 无法判定标注未归属
  - 版本页无版本任务块
  - 里程碑折叠展示任务与对应文档并可打开更新文档指令
  - 发版清单逐项可读
  - notesPrompt 配置在 CLI 与页面实时生效
  - 全量测试通过
deliverable: 分支时间轴与提交时间归属、版本页重构、发版清单说明、versioning.notesPrompt 配置与 version prompt 命令/页面展示、测试
reason: ""
doneEvidence: 对照 M-0042 验收标准逐项验证：①分支未推送任务按版本时间轴聚合、版本号裸显示且每版本只出现一次、竖横屏可读（browser-progress-branch-versions 390/688/1024/1366 断言）；②提交按 activatedAt～releasedAt 时间窗归属，无法判定/窗口外/重叠/无时间均保留未归属并标注（version-commit-attribution 单测 + browser 断言，实时数据验证并持久化历史 activatedAt）；③版本页无版本任务/独立文档块，里程碑折叠内嵌对应文档与任务并支持展开时一次显示全部，更新文档按钮预填 composer（browser-progress-versions、version-milestone-layout）；④发版清单 4 项+help+通过/待处理且无综合结论行；⑤提示词从页面移除，改到 DSH 插件配置查看/编辑/保存/恢复默认，保存即生效且默认可用（client/HTTP/CLI/浏览器测试）；⑥里程碑排序/图标按钮/紫色计划检查点图例/预期目标分块与目标可修改覆盖；非浏览器 377/377、浏览器 51/51 通过。追加反馈已按用户要求纳入并在提交 8a27531 验证。
signOff: ""
acceptedAt: 2026-12-28T13:17:27.709Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T12:11:04.372Z
updatedAt: 2026-12-28T13:17:27.709Z
revision: 1
---
分支未推送任务按版本时间轴分组、未推送提交按版本激活/发版时间归属；版本页移除版本任务、里程碑折叠展示任务并内嵌文档与更新文档入口；发版清单易懂化；版本说明生成提示词可配置。