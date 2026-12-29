---
schema: ptask/v1
kind: milestone
id: M-0039
name: 进度页信息架构与需求池隔离
status: done
order: 29
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 需求池独立 tab 且其他 tab 不出现需求池条目
  - 当前版本置顶展开
  - 其余版本按未开始/已开始分组默认收起
  - 进度与总览融合且不重复展示进度
  - 总览无明显重复且现有功能可用
  - 仅当前会话默认未选中
  - 界面移除仅看我的
  - 不同 sessionId 下项目进度始终显示
deliverable: 可运行的进度页代码（含样式）与更新的自动化测试，覆盖 5 项验收
reason: ""
doneEvidence: 对照验收标准：①需求池独立 tab 且其他 tab 不出现需求池条目（browser-progress-redesign 验证拍板/协作/总览/版本/分支与角标）；②当前版本置顶展开、未开始版本按创建时间倒序分组默认收起，已完成版本不在总览显示；③进度与总览融合（无独立进度 tab，旧链接回落总览）且无重复进度表面；④总览移除结论卡/顶部版本卡/我的拍板/最新进展默认折叠，现有功能与响应式通过；⑤仅当前会话默认非选中、无仅看我的、不同 sessionId 始终显示全项目（browser-progress-session-scope/fallback 验证）；⑥进度取整封顶 99% 与五色分段、近期完成显示所属版本号、版本号小写 v 实时核验；非浏览器 368/368、浏览器 47/47 通过。
signOff: ""
acceptedAt: 2026-12-28T10:31:16.586Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T09:55:28.313Z
updatedAt: 2026-12-28T10:31:16.586Z
revision: 1
---
重设计进度页信息架构：独立需求池 tab、版本分组排序与折叠、总览吸收进度并消除重复、默认全项目视图且移除仅看我的。