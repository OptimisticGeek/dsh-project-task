---
schema: ptask/v1
kind: milestone
id: M-0045
name: 项目进度入口等待侧边栏服务就绪
status: done
order: 35
versionSeq: 1
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 插件先于侧边栏服务加载时项目进度入口仍自动出现
  - 无需重启插件或刷新
  - 服务注销后入口移除
  - 重新提供后恢复
  - 进度自动展开监听同样等待服务就绪
  - 全量测试通过
deliverable: 按 Cordis 服务注入等待侧边栏服务就绪的客户端注册修复、进度自动展开监听同步修复与回归测试
reason: ""
doneEvidence: |-
  对照验收标准验证（提交 3a23e47）：
  1) 插件先于侧边栏服务 apply 时自动出现：新增回归测试在 withholdSidebarServices=true 下 apply 插件（sidebarRight/sidebarRightTabs 均为 undefined），确认暂不注册；随后 provideSidebarServices() 触发 Cordis inject 回调，registeredTabs 自动出现 dsh-project-task-progress（guide id/标题「项目进度」/order 30 正确），无需重启插件或刷新页面。
  2) 进度自动展开监听同样等待服务就绪：同一测试确认服务到达后 watchIntervals=1 且 tickWatch 实际发起 /progress-watch 轮询；首轮仅基线不误开页面。
  3) 服务生命周期：withdrawSidebarServices() 后引导注册被移除且定时器清零；再次 provide 后重新注册并恢复监听。
  4) 原有服务已就绪路径与全部客户端/浏览器行为不回归：非浏览器 378/378、浏览器 53/53 通过。
signOff: ""
acceptedAt: 2026-12-28T16:37:38.277Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T16:20:02.167Z
updatedAt: 2026-12-28T16:37:38.277Z
revision: 1
---
修复 dsh-project-task 客户端插件在 sidebarRight/sidebarRightTabs 服务尚未提供时就尝试注册并静默放弃的问题，改为等待服务注入就绪后再注册，并覆盖服务晚到与重载场景。