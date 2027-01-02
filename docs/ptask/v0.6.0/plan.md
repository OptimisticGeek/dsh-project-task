---
title: v0.6.0 开发规划
status: active
updated: 2027-01-01
---

# v0.6.0 开发规划

> 版本：v0.6.0「CLI 收敛、文档索引与常驻服务交付」（active）
> 台账事实源：`docs/ptask/v0.6.0/` 与 `docs/ptask/v0.6.0/index.md`；下表随台账同步，只写最终状态。

## 目标与范围

- 收敛 CLI 入口为 4 个（`ptask` / `ptask-doc` / `ptask-migrate` / `ptask-web`），删除旧命令与兼容层，文档与技能一致。
- 实现 `ptask-migrate upgrade`：迁移项目文档/台账布局到当前版本（补齐版本 `index.md`、指针/命名校验），`--dry-run` 与幂等。
- 补齐 `skills/ptask-workflow/references/commands/` 分命令文档，README/CLI/HELP 同步。
- 修复并验证项目进度页与只读服务：`ptask-web` 常驻、自动拉起/换新、`/progress` 与 `/api/*` 正常显示。
- 修复锁文件释放残留/同锁竞争导致的写命令阻塞（墓碑回收 + worker 退出释放持有锁）。

## 里程碑与任务

| 里程碑 | 名称 | 任务 |
|---|---|---|
| M-0077 | CLI 入口收敛与旧命令清理 | T-0609、T-0610（补记）；T-0611、T-0612、T-0613 |
| M-0078 | ptask-migrate upgrade 迁移脚本 | T-0614 |
| M-0079 | 项目进度页与常驻只读服务可用性 | T-0615 |
| M-0080 | v0.6.0 阶段验证与收口 | T-0616 |
| M-0081 | 台账写锁与索引同步稳定性修复 | T-0617 |

## 继承与遗留

- v0.5.5 已按用户授权强制收口（审计见 `docs/ptask/_meta/force-closeouts.json`）；M-0072 并发基准 p95 遗留转入 v0.6.0 复验（未关闭）。
- 后续大版本方案（模板直写 + CLI 二次校验/封存、单文件租约、ID 号段等）仍以 `docs/proposals/cli-agent-file-collab.md` 与 `docs/proposals/cli-agent-file-collab-plan.md` 为草案，未纳入本版本范围。

## 验收口径

1. `ptask` 仅含 6 命令 33 动作；旧命令按未知处理，无兼容映射；4 入口文档与技能分命令文档齐全。
2. `ptask-migrate upgrade` 可预览、可重复执行、幂等；有专项测试。
3. 进度页 `/progress` 与 `/api/progress|detail|structure|branches|health` 正常返回并显示；服务常驻且代码升级后自动换新。
4. 全量非浏览器测试通过；台账收口无未说明遗留。
