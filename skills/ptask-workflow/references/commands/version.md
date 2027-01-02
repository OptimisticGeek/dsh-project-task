# ptask version — 版本管理

`ptask version <动作>`

| 动作 | 用途 |
|---|---|
| `suggest` | 只读候选版本号 |
| `create` | 创建版本（`--code` 必须显式且经用户确认、`--name`、`--description`/`--desc`、`--activate`） |
| `list` | 版本列表 |
| `update <code>` | 更新字段/状态（`--name`、`--desc`、`--status planning|active|released|archived`、`--order`） |
| `note <code>` | 写里程碑级版本文档（`--milestone` 必填、`--title`、`--file` 整篇覆盖） |
| `notes <code>` | 查看版本说明与里程碑文档 |
| `compile <code>` | 汇总编译版本说明（`--notes-file` 定稿） |
| `lint <code>` | 只读校验版本文档（篇幅/固定标题/过程词）；有 error 退出码 1 |
| `release <code>` | 发布版本并归档里程碑文档（`--force --reason` 强制收口） |
| `archive <code>` | 归档版本（终态；`--force --reason` 强制收口） |

## 约定

- 版本号由用户确认：`version suggest` 给候选 → 用户选定 → `version create <code>`；禁止自动编号。
- 同一时刻只允许一个 `active` 版本；新版本开工任务时若当前 active 版本未收口（有未完成任务或未验收里程碑）会被门槛拦截。
- 强制收口需用户授权；`--force` 必带 `--reason`，blocked 任务 park 到需求池，审计写入 `docs/ptask/_meta/force-closeouts.json`。
- 版本文档只在验收/发版/最终结果变化时整篇重写，禁用追加；写前读 `../doc-writing.md`。
- 版本目录资源指针 `docs/ptask/{version}/index.md` 的维护见 `../docs-management.md` 与 `ptask-doc`。
