---
schema: ptask/v1
kind: version
id: v0.5.3
name: 分支视图：只读分支与交付去向展示
status: released
order: 10
activatedAt: 2027-01-01T10:55:01.231Z
releasedAt: 2027-01-01T17:37:29.247Z
createdAt: 2027-01-01T10:54:19.225Z
updatedAt: 2027-01-01T17:37:29.247Z
revision: 1
---
目标：进度页提供只读分支视图，一眼看清哪些分支已合并/未合并、每个分支关联哪些任务、哪些任务尚未合并、哪些提交无法对应任务、主分支是否已推送及未推送提交。范围：新增 lib/branch-overview.js 按需增量投影模块与 GET /api/branches 只读路由；进度页恢复分支 tab（推送状态/分支表/未合并任务/无法对应四分区）；不内置 Git 管理、不后台 fetch、不磁盘快照、不提醒任务、不加配置项。验收口径：单元测试覆盖增量失效/squash 树等价/unpushed 解析；投影与全量重算口径一致；页面四分区只读渲染；CLI/schema/daemon 无改动。