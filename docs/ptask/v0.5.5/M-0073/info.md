---
schema: ptask/v1
kind: milestone
id: M-0073
name: daemon 单实例与 spawn 风暴治理
status: done
order: 63
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 30 并发 CLI 新增 worker≤2
  - 空闲窗口后 worker 自动退出
  - 每项目 watcher≤1
  - 负载结束 60s 内进程数回基线
deliverable: single-flight 启动与 worker 自检、默认空闲退出与最大存活期、watcher 收敛、风暴与空闲回归脚本
reason: ""
doneEvidence: 对照验收标准逐项核验：①30 并发 CLI 新增 worker≤2——test/daemon-lifecycle 12 并发与 tools/concurrency-acceptance storm 30 并发实测 peakWorkers=1（requests=30 全成功）；②空闲窗口后 worker 自动退出——默认 PTASK_DAEMON_IDLE_MS=30000，实测 idle 用例退出并写 events.json reason=idle；③每项目 watcher≤1——daemon status watchers=1 用例通过，worker 退出/被替代 stopAllFileWatchers；④负载结束 60s 内进程数回基线——storm 实测 919ms 回基线；并修复高负载下 probe 误杀活 worker（3 次重试+同码宽限+state.codeStamp 判旧）。全量 494/494 通过。
signOff: ""
acceptedAt: 2027-01-01T18:43:48.587Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T17:22:02.930Z
updatedAt: 2027-01-01T18:43:48.587Z
revision: 1
---
ensureDaemon 启动 single-flight 化、worker 启动自检与更新态自杀、空闲默认退出与最大存活期回收、file watcher 每项目收敛为一个，消除并发 CLI 触发的 worker 生成风暴（事故峰值 116 个）。