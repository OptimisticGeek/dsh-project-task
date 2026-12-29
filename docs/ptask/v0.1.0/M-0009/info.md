---
schema: ptask/v1
kind: milestone
id: M-0009
name: UI 优化
status: done
order: 1
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria: []
deliverable: ""
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-24T07:08:39.262Z
updatedAt: 2026-12-25T12:32:33.430Z
revision: 1
---
目标：按优先级持续极简 UI 优化，每任务一个优化点；仅表达/视觉层，不改现有功能、实时数据与刷新、业务逻辑与数据结构。覆盖：templates/progress.*、templates/detail.*、DSH 客户端任务页（TaskView）、两页文案与打印样式；不含 host 路由、数据结构与交互逻辑变更。完成判定：里程碑内全部任务 done 且附可复核证据（改动点/影响范围/回归说明＋相关测试通过＋360/760/1200 无横向溢出）；阻塞项须写明待拍板原因。关联：来源清单 T-0250；进度链接 http://127.0.0.1:41739/progress?id=prj_e01c4bd95801eeaef4791479