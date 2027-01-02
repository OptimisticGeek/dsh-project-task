---
schema: ptask/v1
kind: version
id: v0.5.5
name: 并行开发锁治理与并发加固
status: released
order: 11
activatedAt: 2027-01-01T17:37:51.656Z
releasedAt: 2027-01-01T21:23:36.154Z
createdAt: 2027-01-01T17:21:02.676Z
updatedAt: 2027-01-01T21:23:36.154Z
revision: 3
---
目标：解决多代理/多会话并行开发下 ptask 锁机制导致会话无法收敛的问题（2027-01-02 fuyao-ai session-b0cb280b 事故），并加固并发规模化能力。范围：①统一锁基（token 校验释放、非阻塞等待、退避+jitter、心跳回收）②daemon 单实例与 spawn 风暴治理（single-flight、空闲退出、watcher 收敛）③失败语义分级与孤儿清理（结构化错误、有界重试、操作硬超时、doctor 回收）④版本收口死锁逃生门（强制收口+blocked 任务迁移/park，火车永不被永久门槛）⑤读写解耦与并发验收套件⑥心跳接入与代理侧重试规约。验收：M1-M5 验收标准逐项达成；并发基准零丢失更新、worker 峰值≤2、持写锁期间读零 CONFLICT；发版前全量测试通过。