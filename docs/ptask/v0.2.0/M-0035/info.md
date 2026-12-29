---
schema: ptask/v1
kind: milestone
id: M-0035
name: DSH 任务会话与侧栏集成
status: done
order: 25
versionSeq: 3
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 在 DSH 任务视图中
  - 有 sessionId 的任务可通过聚焦卡片「在会话中打开」跳转对应会话
  - 无 sessionId 或服务不可用时不显示
  - 有项目任务的会话在侧栏显示只读任务徽标
  - 按会话批量或缓存查询且不逐行重请求
  - 不新增台账写入路径且不改变权限与数据边界
  - 相关客户端与宿主测试通过
deliverable: 任务详情页「在会话中打开」入口；侧栏会话行只读任务徽标及对应宿主只读摘要接口；相关 locale、测试与验证证据。
reason: ""
doneEvidence: 验收对照：①任务详情聚焦卡片「在会话中打开」已完成（T-0457，commit 4bbdbe9），有关联会话且有 uiWorkspace 时跳转，无会话/无服务隐藏；②侧栏会话行只读任务徽标已完成（T-0458，commit afcb682，sidebar.session.row.trailing id=task-badge），仅对有任务项目的会话显示；③宿主只读接口 /session-badges 按 sessionId 批量返回计数，客户端合并请求并缓存 30 秒，避免逐行请求；④未新增台账写入路径，GET 路由读取前后 board revision 不变，权限与数据边界未改；⑤相关测试通过：client.test.mjs 24/24，宿主/接口及设置测试 38/38（session-badges、http-host-half、plugin、skills-settings、usernames-settings、client）；里程碑版本文档已写入 docs/versions/v0.2.0_M-0035.md。
signOff: ""
acceptedAt: 2026-12-28T08:30:41.286Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T07:45:32.083Z
updatedAt: 2026-12-28T08:30:41.286Z
revision: 4
---
让任务与关联会话双向直达：先从任务详情打开对应会话，再在侧栏会话行展示只读任务徽标；保持只读、低开销，不改变台账写入与权限边界。