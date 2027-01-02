---
schema: ptask/v1
kind: milestone
id: M-0074
name: 失败语义分级与孤儿清理
status: done
order: 64
versionSeq: 3
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 锁冲突带 retryable/retryAfterMs/holder
  - 版本门槛返回终端错误且附可执行命令
  - 操作超时自动释放锁退出
  - doctor 可列出并幂等回收 stale 锁与孤儿
deliverable: 结构化错误与终端错误、CLI 有界重试与硬超时、doctor 锁与孤儿清理入口及回归
reason: ""
doneEvidence: 对照验收标准：①锁冲突带 retryable/retryAfterMs/holder——lib/lock.js LockError.data + reportError 顶层字段，test/lock.test 与 test/version-force-closeout 第3例验证；②版本门槛返回终端错误且附可执行命令——versionGateError data terminal=true/retryable=false/gate=version-closure/commands（release/archive --force --reason），test/version-force-closeout 第1例验证；③操作超时自动释放锁退出——withOpTimeout 超时 releaseAllHeldLocksSync + TIMEOUT exit 12，test/resilience 用例2验证 releasedLocks=1 锁文件删除；④doctor 可列出并幂等回收 stale 锁与孤儿——--lock-status/--lock-reset/--repair，test/resilience 用例3/4 验证 stale 回收/活锁保留/孤儿 worker 与超龄 CLI 清理/二次 --repair 归零。全量 494/494 通过。
signOff: ""
acceptedAt: 2027-01-01T18:43:53.650Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T17:22:07.254Z
updatedAt: 2027-01-01T18:43:53.650Z
revision: 1
---
CONFLICT 返回结构化字段（retryable/holder/retryAfterMs/hint），版本门槛类错误给终端语义与可执行命令；CLI 内置有界重试与操作级硬超时 PTASK_OP_TIMEOUT_MS 并在超时主动释放锁；doctor 提供 stale 锁/孤儿 worker/超龄 CLI 的诊断与幂等回收。