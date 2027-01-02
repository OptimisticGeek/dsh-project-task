# ptask-doc — 版本文档资源索引

用法：`ptask-doc <子命令> [参数] [--project DIR] [--json]`

管理 `docs/ptask/{version}/index.md` 资源指针：只登记「路径 + 类型 + 状态 + 一句话说明 + 更新日期」，不复制正文。

| 子命令 | 用法 |
|---|---|
| `list` | `ptask-doc list [--version <code>] [--query <text>] [--json]`。带 `--version` 只看该版本（`0.6.0` 与 `v0.6.0` 等价）；不带时合并全部版本 `index.md` 与 `docs/proposals/*.md`，按目标路径去重（高版本条目优先）。 |
| `supersede` | `ptask-doc supersede <旧文档> <新文档> --reason "说明"`。旧文档写入 `status: superseded` / `superseded-by` 与首行提示并留 `.pre-supersede-*.bak`；批量改写各版本 `index.md` 里的指针。 |
| `scaffold` | `ptask-doc scaffold <版本> [--force]`。为 `docs/ptask/{version}/` 生成 `index.md` 骨架（已存在需 `--force`）。 |

## 规则

- `index.md` 是版本级资源索引：方案/规划/验收证据；任务级资料放任务 `context.resources`，不登记进 `index.md`。
- 活文档（`docs/proposals/<topic>.md`）原地整篇重写保持路径不变，各版本指针自动读到最新；重设计用 `supersede` 改指新文档。
- 活文档文件名禁带版本号；版本号只出现在目录名与快照名。
- 详细分类/命名/升级流程见 `../docs-management.md`。
