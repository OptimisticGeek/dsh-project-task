---
schema: ptask/v1
kind: milestone
id: M-0052
name: 读写分层、迁移与回归验收
status: done
order: 42
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 进度摘要与详情读取分层生效
  - 既有 ptask 命令回归通过
  - 索引可从 Markdown 冷重建且不丢数据
deliverable: 更新后的文件账本与页面加载分层、测试集与真实索引重建记录
reason: ""
doneEvidence: 验收 M-0052：交付文件账本适配（stateFromIndex 从 Markdown 解析完整状态，tags 从任务文件汇总，冷版本里程碑写路径回退）、进度页热库分层投影（lib/ledger/hot-progress.js + progress-data.js，批量摘要查库、富内容按可见条目读文件、冷版本文件直读、失败自动回退）、重写后的索引/同步测试与真实台账重建。核验：test/index-build.test.mjs、test/index-sync.test.mjs、test/hot-set.test.mjs、test/hot-index.test.mjs、test/index-cli.test.mjs、test/index-migrate.test.mjs、test/progress-hot.test.mjs 18/18 通过；test/file-ledger.test.mjs、docs-codec、cli*/daemon/version*/settings 等回归通过（个别与本轮无关的既有失败已在任务 T-0489 备注并 baseline 复核）；真实 rebuild parsed=315/skippedCold=34/errors=0，index status 确认唯一热库、schema=2、fts=false。
signOff: ""
acceptedAt: 2026-12-29T06:42:20.383Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T06:25:42.953Z
updatedAt: 2026-12-29T06:42:20.383Z
revision: 1
---
适配新的精简热库：读写路径按摘要/文件分层，完成测试更新、真实台账索引重建与验收。