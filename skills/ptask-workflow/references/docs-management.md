# 文档管理：/docs 分类、index.md 指针与版本命名（v0.6.0 规划）

> 状态：**v0.6.0 落地中**。`ptask-doc list/supersede/scaffold` 与 `ptask-migrate init/migrate/backup/skills` 已可用；`ptask validate` / `ptask file lock` 等写协议命令仍为规划，实现前不得调用。
> 配套：`references/doc-writing.md`（只写最终态、整篇重写）、方案正本 `docs/proposals/cli-agent-file-collab.md`。

## 1. /docs 分类与归属判据

| 目录 | 放什么 | 生命周期 |
|---|---|---|
| `docs/proposals/` | 跨版本方案/设计/评估稿（**活文档正本**，kebab-case，frontmatter：title/summary/status/version-target/updated） | 持续整篇重写升级；被替代标 superseded |
| `docs/ptask/{version}/` | 版本自有资料：`info.md`（实体）、`index.md`（资源索引）、`plan.md`（开发规划）、里程碑/任务实体文件 | 随版本创建与收口，收口后冻结 |
| `docs/versions/` | 版本说明与里程碑版本文档（发版产物） | 发版时写最终态，冻结 |
| `docs/reports/` | （规划中，待确认）验收/基准量化报告与证据文件 | 按版本归档，只增不改 |

归属判据一句话：**跨版本复用 → proposals；单版本专属 → ptask/{version}；发版产物 → versions；量化证据 → reports**。
明确不做：双链/wiki、自动目录树、指针内容快照/哈希指纹；存量散文件不做强制大批量迁移（出清单逐个确认）。

## 2. 命名规则（活文档 vs 快照）

1. **活文档**：`docs/proposals/<topic>.md`，**文件名禁带版本号**（`v0.6.0-xxx.md` 违规）；版本适配信息写 frontmatter `version-target`。
2. **版本号只出现在**：目录名（`docs/ptask/{version}/`、`docs/versions/`、`docs/reports/{version}/`）与快照文件名（`docs/versions/<code>.md`、`<code>_M-xxxx.md`）。
3. **快照冻结**：`docs/versions/**` 与已收口版本目录只读；修改只能通过出新版本快照，禁止原地改旧快照。

## 3. index.md 的职责（版本资源指针）

- 路径：`docs/ptask/{version}/index.md`（骨架可用 `ptask-doc scaffold <版本>` 生成；`version create` 自动生成待落地）。
- 定位：**该版本的资源索引 / 对象指针页 + Agent 开工默认入口**；不是实体文档，不参与状态机与租约。
- 指针语义：条目 = `指针路径 + 类型 + 状态 + 一句话说明 + 更新日期`；**不复制内容、不存哈希**。方案升级 = 整篇重写被指活文档（路径不变），所有版本指针自动读到最新。
- 三层分工：**index.md 只索引版本级资源**（方案/规划/验收证据）；里程碑细节由里程碑版本文档承载（验收时写，完成后在 index.md「验收与证据」区登记路径）；任务级资料放任务文件 `context.resources`（现有机制），不进 index.md。
- 校验（规划中）：`ptask validate` / `ptask doctor` 检查指针存在、可解析、无重复、状态合法；`superseded` 文档被引用时报错；同一方案多份生效正本报错。
- 实现红线：`classifyPath/codec/enumerateDocFiles` 必须显式忽略 `index.md`（防被当实体解析）；`version notes/compile` 与里程碑归档不得覆盖它。

## 4. 资源升级与废弃流程

1. **小升级**：原地整篇重写活文档，更新 `updated`；各版本指针自动生效，不改各版本 index.md。
2. **重设计（推倒重来）**：新建活文档（新 topic 名，不带版本号）→ 旧文档一次性写入 `status: superseded` + `superseded-by: <新路径>` + 正文首行提示 → 各版本 index.md 条目改指新路径 → 旧文件此后只读。
3. **版本规划落地**：跨会话评估稿确认建版后，内容迁入 `docs/ptask/{version}/plan.md`，原 proposals 稿标 `superseded` 指向 plan.md；版本收口后 plan.md 与 index.md 随目录冻结。
4. **需要固定历史版方案**（审计/复现）：不复制正文，由收口流程生成快照（`docs/versions/archive/` 或 `docs/reports/{version}/`），条目 `status: frozen` 指向快照；默认工作指针永远指向活文档。

错误 → 正确：
- 错误：`docs/proposals/v0.6.0-xxx.md`（文件名带版本号）→ 正确：`docs/proposals/<topic>.md` + frontmatter `version-target`。
- 错误：新版本复制一份方案进版本目录 → 正确：版本 index.md 指向同一活文档正本。
- 错误：直接改 `docs/versions/` 旧快照 → 正确：出新版本快照；旧快照只读。
- 错误：把任务级资料登记进版本 index.md → 正确：写任务 `context.resources`。

## 5. 与 ptask CLI 的结合点

| 场景 | 现在可用 | v0.6.0 规划 |
|---|---|---|
| 定位当前版本与入口 | `ptask status` / `ptask version list` | 同左，并输出 index.md 路径 |
| 建版本资料骨架 | 手工创建 index.md/plan.md | `ptask version create` 自动生成骨架 |
| 资料查询/重定向 | `ptask-doc list [--version X] [--query]`（跨版本合并去重）、`ptask-doc supersede <old> <new> --reason`、`ptask-doc scaffold <版本>`（已可用） | `ptask validate <path> [--changed]`（含指针检查） |
| 里程碑验收登记 | `ptask milestone update --status done --evidence` 后手工在 index.md 登记路径 | 同左 + validate 校验指针 |
| 版本收口冻结 | `ptask version release/archive` | 同左 + 冻结 index.md/plan.md、生成快照 |
| 文档体检 | `ptask doctor` | `ptask doctor --validate`（全量指针对账） |

## 6. Token 读取契约（配套）

1. 开工先读当前版本 `index.md`（一页），按指针定向读取；禁止全量扫描 docs/、禁止整读大文件（用 grep/行区间）。
2. proposals 活文档 frontmatter 必带 `summary`（≤80 字），先看摘要再决定是否读全文。
3. CLI 输出预算：`task list` 限量/`--query` 优先；`--json/--full` 按需；长输出不整段贴回对话。
4. 证据写「结论 + 文件路径 + 验证命令」，不贴大段日志/文件正文；过程材料放 reports/或日志文件。

## 7. 自检

- [ ] 新方案是否放进 `docs/proposals/` 且文件名不带版本号、frontmatter 含 summary/status？
- [ ] 本次资料是否放对目录（proposals / ptask/{version} / versions / reports）？
- [ ] 升级是整篇重写活文档而不是新开副本？废弃是否写了 superseded-by 且指针已改指？
- [ ] index.md 是否只含版本级资源、指针全部有效、无 superseded 引用？
- [ ] 是否没有调用规划中未实现的命令（validate/file lock 等）？
