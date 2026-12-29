---
schema: ptask/v1
kind: milestone
id: M-0051
name: 精简热库结构与 1+N+1 活跃范围
status: done
order: 41
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 只保留一个活跃 SQLite 文件
  - 表无 JSON/大文本/FTS/关系表/统计表
  - 活跃集合=active+N 个最近活跃版本+需求池
  - N 可在插件设置调整并立即生效
deliverable: 新的 hot.sqlite 表结构、热集合判定与晋升/淘汰同步逻辑、N 设置项与设置页
reason: ""
doneEvidence: 验收 M-0051：交付单一热库 docs/ptask/_index/hot.sqlite（schema v2 七张薄表，无 JSON/大文本/FTS/关系表/统计表）与 1+N+1 活跃范围（active + N 个最近活跃版本 + 需求池，N 默认 3、0–20 可调）。核验：test/hot-set.test.mjs、test/hot-index.test.mjs、test/index-build.test.mjs 全部通过；真实项目重建 hot=[v0.4.1,v0.4.0,v0.3.1,v0.1.0], n=3, skippedCold=34, files=315, tasks=279, errors=0；旧 .git/ptask/index.sqlite 已删除且不再生成；插件设置接口与设置页测试通过（GET 默认 3、POST 0/1 立即重建、非法值拒绝且不改已存值）。
signOff: ""
acceptedAt: 2026-12-29T06:42:17.231Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T06:25:39.874Z
updatedAt: 2026-12-29T06:42:17.231Z
revision: 1
---
把索引库收敛为单一热库：只保存路径映射与进度摘要，按 active + N 个最近活跃版本 + 需求池确定范围，N 默认 3 且插件设置可调。