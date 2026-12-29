---
schema: ptask/v1
kind: version
id: v0.4.1
name: 热库精简与活跃范围
status: released
order: 6
activatedAt: 2026-12-29T06:25:36.960Z
releasedAt: 2026-12-29T06:58:22.810Z
createdAt: 2026-12-29T06:25:36.450Z
updatedAt: 2026-12-29T06:58:22.810Z
revision: 2
---
目标：把索引精简为单一热库（仅 active + N 个最近活跃版本 + 需求池），表只做路径映射与进度摘要，详情按文件直读，N 可在插件设置调整。范围：精简表结构（去掉 JSON、大文本、FTS、关系表与统计表）；1+N+1 热版本判定、晋升与淘汰；单一 hot.sqlite；插件设置 N（默认 3，范围 0–20）；页面加载分层与同步适配；测试与真实台账迁移重建。验收口径：活跃库只有一个 SQLite 文件且只含 active + N 个最近活跃版本 + 需求池；表内无 JSON/大段文本；N 在插件设置可调且即时影响活跃库；进度页摘要可由表加速、详情按 path 读文件；既有命令与回归通过。