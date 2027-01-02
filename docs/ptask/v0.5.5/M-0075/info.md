---
schema: ptask/v1
kind: milestone
id: M-0075
name: 读写解耦与并发验收套件
status: done
order: 65
versionSeq: 4
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 持写锁 60s 期间读命令零 CONFLICT
  - 20/50 进程基准零丢失更新
  - 三类新测试全绿且关联映射测试通过
deliverable: 读路径异步刷新、五类验收脚本、并发写者/token 误释放/写锁期间读三类新测试
reason: ""
doneEvidence: 对照验收标准：①持写锁 60s 期间读命令零 CONFLICT——tools/concurrency-acceptance read 场景实测持锁 60039ms、185 次读、conflicts=0（p95 362ms），test/read-lock-decoupling 覆盖；②20/50 进程基准零丢失更新——.tmp/concurrency-acceptance-20.json（20 写者 60 命令 0 失败 0 丢失）与 -50.json（50 写者 150 命令 0 失败 0 丢失）；③三类新测试全绿且关联映射测试通过——test/concurrency-lock、test/lock.test（token 误释放 TOKEN_MISMATCH/心跳回收）、test/read-lock-decoupling 通过，全量 494/494 通过。含 Windows 并发 EPERM 瞬时共享冲突（锁 open/rename/unlink 重试）修复。
signOff: ""
acceptedAt: 2027-01-01T18:43:58.780Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T17:22:11.495Z
updatedAt: 2027-01-01T18:43:58.780Z
revision: 1
---
读命令（status/list/get/version list）不再被写锁挡死，改为读最近索引+异步刷新；沉淀并发基准、崩溃恢复、风暴、读可用、空闲回收五类验收脚本与新增回归测试。