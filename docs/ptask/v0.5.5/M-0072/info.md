---
schema: ptask/v1
kind: milestone
id: M-0072
name: 统一锁基与非阻塞等待
status: done
order: 62
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 释放校验 token 且误删他人锁失败
  - 锁等待全异步且带退避 jitter
  - sync.js 无阻塞等待
  - 并发写基准 p95 等待<2s
  - 关联映射测试通过
deliverable: lib/lock.js 与 5 处调用点迁移、sync.js 无 sleepSync、并发写基准与相关回归测试
reason: ""
doneEvidence: 对照验收标准：①释放校验 token 且误删他人锁失败——test/lock.test.mjs token 用例（TOKEN_MISMATCH 拒绝释放并保留他人锁）；②锁等待全异步且带退避 jitter——lib/lock.js acquireLock 异步指数退避+jitter（默认 retryMs=2/maxRetryMs=10），test/lock.test 验证等待让出事件循环并在释放后恢复；③sync.js 无阻塞等待——去掉 sleepSync/Atomics.wait 阻塞，同步路径单次非阻塞尝试、写路径异步等待；④并发写基准 p95 等待<2s——20 写者 60 命令 0 失败 0 丢失，p50 710ms / p95 1586ms / max 1941ms（.tmp/concurrency-acceptance-20-v055fix.json，crash/storm/read 全 PASS）；50 写者 150 命令 0 失败 0 丢失（.tmp/concurrency-acceptance-50-v055fix.json）；⑤关联映射测试通过——lock/lock-migration/read-lock-decoupling/concurrency-lock/index-*/file-ledger 等定向 55/55，全量非浏览器 499/499，真实浏览器 54/54。复测暴露的 Windows 锁 EPERM/ENOENT 与 SQLite readonly 并发瞬时错误修复见 T-0619。
signOff: ""
acceptedAt: 2027-01-02T07:16:21.237Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T17:21:07.590Z
updatedAt: 2027-01-02T07:16:21.237Z
revision: 1
---
收敛 5 处各自为政的锁实现为统一锁库 lib/lock.js（pid/session/token 记录、释放校验 token、异步指数退避+jitter、可配置截止、PID+心跳回收），并清除索引同步路径的阻塞等待，杜绝事件循环冻结与误删他人锁。