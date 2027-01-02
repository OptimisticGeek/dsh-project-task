---
schema: ptask/v1
kind: version
id: v0.6.0
name: CLI 收敛、文档索引与常驻服务交付
status: released
order: 12
activatedAt: 2027-01-01T21:23:39.611Z
releasedAt: 2027-01-02T05:52:45.628Z
createdAt: 2027-01-01T21:12:37.673Z
updatedAt: 2027-01-02T07:21:52.550Z
revision: 5
---
目标：按已确认的 v0.6.0 思路收敛 CLI 入口（ptask/ptask-doc/ptask-migrate/ptask-web，无旧命令兼容）、落地 ptask-migrate upgrade 迁移脚本、补齐 skills 分命令文档与 README/CLI 同步、确保项目进度页与只读服务常驻可用。范围：版本/里程碑/任务台账补记与推进、CLI 旧入口清理、文档与技能、迁移升级脚本、进度服务与回归验证。验收口径：4 个入口职责清晰且旧命令彻底删除；README/CLI.md/HELP.md 与 skills 分命令文档一致；upgrade 脚本可用且有测试；进度页与 /api/* 正常请求显示、服务常驻自动拉起；全量非浏览器测试通过。