---
schema: ptask/v1
kind: milestone
id: M-0079
name: 项目进度页与常驻只读服务可用性
status: done
order: 69
versionSeq: 3
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - ptask-web 由当前入口启动并驻留
  - 代码指纹与当前实现一致
  - 进度页 HTML 与所有只读 API 返回 200 且内容完整（含分支视图）
  - 服务停止后通过 ptask 写命令或访问链路自动拉起
  - 相关测试通过
deliverable: ptask-web 入口与常驻守护逻辑；接口与页面可用性验证记录
reason: ""
doneEvidence: ptask-web 常驻 127.0.0.1:42086，/api/health codeStamp 与源码一致；/progress、/detail、/assets/progress.js|css、/api/progress|detail|structure|branches|projects|health 全部 200；/api/branches 冷计算约 4.1s 收敛（repos=1、branches=2），失败时 pending 响应带 reason 不再静默；kill 服务后 prepareDetailLinks 261ms 自动拉起新实例；旧入口孤儿服务已清理；detail/progress 相关测试 41/41。
signOff: ""
acceptedAt: 2027-01-01T21:48:15.775Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T21:12:50.115Z
updatedAt: 2027-01-01T21:48:15.775Z
revision: 1
---
目标：项目进度页与 /api/progress、/api/detail、/api/structure、/api/branches 等接口正常请求与显示；只读服务保持常驻并在代码升级/异常退出后可自动拉起。