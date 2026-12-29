---
schema: ptask/v1
kind: version
id: v0.4.0
name: 文件为源：Markdown 存储与增量索引
status: active
order: 5
activatedAt: 2026-12-29T03:45:18.541Z
releasedAt: null
createdAt: 2026-12-29T03:15:28.497Z
updatedAt: 2026-12-29T03:45:18.541Z
revision: 0
---
目标：把版本、里程碑、任务的主数据迁到 docs/ptask 下的 Markdown 文件（唯一事实源），SQLite 降为可增量重建的索引，git 直接同步数据文件；同时禁止自动创建版本号，版本号必须由用户确认。范围：文档布局与编解码、索引库与单文件事务、增量同步引擎（文件事件、git 树差异、stat 对账、深度校验）、索引 CLI、旧库一次性迁移导出、版本号确认逻辑与技能文档更新。验收口径：修改或新增一个 .md 只更新该文件对应的索引条目且不触发全量扫描；git 拉取后只扫描变更文件即可补齐状态；缺少用户确认的显式版本编码时新建版本被拒绝并先给出候选供用户选择。