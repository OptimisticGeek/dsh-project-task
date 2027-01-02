---
schema: ptask/v1
kind: milestone
id: M-0081
name: 台账写锁与索引同步稳定性修复
status: done
order: 71
versionSeq: 5
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 释放失败不再长期残留伪活锁
  - worker 退出前释放所持锁
  - 写命令在并发读锁文件时仍成功
deliverable: 锁释放容错；worker 退出释放持有锁；回归验证
reason: ""
doneEvidence: lib/lock.js 增加 released 墓碑（释放 unlink 失败时覆写 released:true，inspectLock 立即判 stale 可回收）与 tryTakeoverLock（按快照校验原地接管）；lib/daemon/worker.mjs finalize 前 releaseAllHeldLocksSync；test/lock.test.mjs 含墓碑用例 12/12 通过、daemon-lifecycle 5/5 通过；写命令不再因残留锁长时间 CONFLICT。
signOff: ""
acceptedAt: 2027-01-01T21:48:21.067Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T21:21:58.256Z
updatedAt: 2027-01-01T21:48:21.067Z
revision: 1
---
目标：修复锁文件释放失败残留与进程内同锁竞争导致的写命令阻塞（CONFLICT/长等待）。