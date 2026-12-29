---
schema: ptask/v1
kind: milestone
id: M-0047
name: 文档层与索引库可重建
status: done
order: 37
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 对象→Markdown→对象逐字段往返一致且两次序列化字节一致
  - 单文件 upsert/delete 只写该实体及关系行/FTS
  - 删除索引后冷启动重建与原始索引内容等价
deliverable: 文档布局/编解码模块（lib/docs）与索引库（lib/index/db.js、apply.js）：三类文档 Golden 样例、真实台账往返无损、索引冷启动与单文件事务测试
reason: ""
doneEvidence: 对照验收标准：①对象→Markdown→对象逐字段往返一致且两次序列化字节一致——test/docs-codec.test.mjs 9 项通过（三类文档 roundtrip+字节稳定、YAML 手工写法、畸形输入拒绝、身份/路径冲突拒绝），并用真实台账 6 版本/40 里程碑/291 任务内存往返 0 失败；②单文件 upsert/delete 只写该实体及关系行/FTS——test/index-build.test.mjs 4 项通过（单文件 apply total_changes<25、其他任务行 rowid/data_json 不变、stat-only=1 次更新、按文件/前缀删除只删对应行与 FTS）；③删索引/删库后冷启动重建与原始索引等价——同测试验证 schema 不匹配重建、删库重建后 tasks 计数恢复。交付物 lib/docs/layout.js、lib/docs/codec.js、lib/index/db.js、apply.js、fsutil.js、git.js、build.js 均落地。
signOff: ""
acceptedAt: 2026-12-29T03:28:32.007Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T03:15:37.076Z
updatedAt: 2026-12-29T03:28:32.007Z
revision: 1
---
交付 docs/ptask 三类 Markdown 文档的布局与受限 YAML 编解码，以及每工作树一份、可随时删除重建的 SQLite 索引库。预期结果：真实台账可无损导出为文档，索引可冷启动重建，单文件变更只写对应索引条目。