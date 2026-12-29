---
schema: ptask/v1
kind: milestone
id: M-0048
name: 增量同步引擎与索引命令可用
status: done
order: 38
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 修改或新增一个文件只解析 1 次且只更新该条目
  - touch 只更新 stat 列
  - git pull 仅处理 diff 列出的路径（含 R/D）
  - 删除
  - 重命名
  - 重复 ID
  - 解析失败
  - 中断恢复
  - 监听溢出场景测试通过
deliverable: lib/index/sync.js 及相关模块、ptask index status|sync|reconcile|verify|rebuild 命令与验收测试矩阵
reason: ""
doneEvidence: 对照验收标准：①修改或新增一个文件只解析 1 次且只更新该条目——test/index-sync.test.mjs 8 项通过：改一个任务 parsed=1、total_changes<32、其他实体与 file 行逐字节不变；新增 parsed=1 inserted=1；②touch 只更新 stat 列——statOnly=1、实体行/FTS 不变、files sha 不变 mtime 变；③git pull 仅处理 diff 路径（含 R/D）——临时 git 仓库 4 路径变更提交后 syncGit parsed=3（被删路径不读）、只写变更条目、游标推进、二次 no-op、单文件提交 parsed=1；④删除、重命名、重复 ID、解析失败、中断恢复、监听溢出场景测试通过——删除/跨里程碑移动只改归属、重复 ID 两边排除且删副本后自动恢复、坏文档隔离保留旧行可修复、dirty seq 持久防丢、enqueue('*') 对账只解析变更文件、保 mtime 篡改 reconcile 跳过而 verifyDeep 修复、手改索引列 verifyDeep 修复、fs.watch 自动更新；⑤CLI：test/index-cli.test.mjs 2 项通过（status/init/sync --path/reconcile/verify/rebuild 纯 JSON 输出、help 注册）。
signOff: ""
acceptedAt: 2026-12-29T03:28:32.702Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T03:15:37.651Z
updatedAt: 2026-12-29T03:28:32.702Z
revision: 1
---
交付按变更路径驱动的增量同步引擎：持久脏队列、文件监听、git 树差异、stat 对账与深度校验，并提供 ptask index 命令组。预期结果：改/新增一个文件不触发全量扫描，git pull 只扫描变更文件，删除/重命名/异常不丢更新。