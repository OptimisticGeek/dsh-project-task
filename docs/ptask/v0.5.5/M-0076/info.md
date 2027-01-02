---
schema: ptask/v1
kind: milestone
id: M-0076
name: 心跳接入与代理侧重试规约
status: done
order: 66
versionSeq: 5
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 锁持有者含 session 且按心跳回收
  - 技能文档明确 retryable 处理与禁止手写重试循环
  - 文档 lint 通过
deliverable: 心跳接入锁回收、技能文档重试与上报规约更新、文档 lint 通过
reason: ""
doneEvidence: 对照验收标准：①锁持有者含 session 且按心跳回收——lib/lock.js 锁记录 session，持有期间每 heartbeatMs 调 touchHeartbeat 续租，回收判定 PID 死亡/心跳超时/无心跳超龄（PTASK_PRESENCE_DIR 隔离），test/lock.test T-0606 用例与心跳超时回收用例通过；②技能文档明确 retryable 处理与禁止手写重试循环——SKILL.md 规则4补充 + references/ops-practice.md「失败语义与重试」章节（false 上报、true 交 CLI 最多 2 次、禁手写循环、门槛 commands 与 --force 逃生门）；③文档 lint 通过——skills-manifest + doc-rules + doc-lint 相关测试在全量 494/494 中通过。
signOff: ""
acceptedAt: 2027-01-01T18:44:03.942Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T17:22:16.018Z
updatedAt: 2027-01-01T18:44:03.942Z
revision: 1
---
复用 lib/presence.js 会话心跳，锁持有者记录 session 且回收判定为 PID 死亡或心跳超时；ptask-workflow 技能与 references 固化 retryable 处理规则与禁止手写重试脚本的规约。