# 数据治理

## 唯一事实源

> 2026-12-23 最终存储边界：唯一在线主库是用户全局 `~/.config/ptask/ptask.sqlite`（SQLite，任务按行、事务写入，含归档、组织、遗留标签、时间线和用户名）。**项目内不再生成或保留任务 JSON 快照文件。** 整项目备份只在显式操作时产生：`ptask admin backup-export --json` 生成 `ptask.snapshot` JSON，`admin backup-import <file>` 或「插件 → 任务」配置区导入；导入覆盖所选项目，先备份。要求 Node.js ≥ 24。

| 位置 | 作用 |
|---|---|
| 全局 SQLite `projects/tasks/history/settings` | 任务、归档、组织、遗留标签文档、时间线、用户名；唯一在线事实源 |
| `docs/ptask/config.json` | 可选运行配置（路径项只用于兼容定位未导入旧文件） |
| `docs/versions/` | 版本说明 `${version}.md`、里程碑版本文档 `${version}_M-xxxx.md` 与发版归档 `archive/${version}/`（目录可由 `versioning.notesDir`/`archiveDir` 改路径）；属于项目版本文档，不是任务台账 |
| 备份包 `files["tasks.json"]` / `files["archive.json"]` / `files["milestones.json"]` / `files["tags.json"]` 与 `history` | v3／v2／v1／v1 兼容载荷与时间线；仅外部备份内容，不落项目文件 |
| 旧 `docs/ptask/{tasks,archive,milestones,tags}.json`、`history.jsonl` | 仅首次升级输入；事务导入 SQLite 成功后删除，失败全部保留并报告路径 |

- CLI 是唯一任务写入入口，变更经 `service.act()` 与 SQLite 事务。DSH 任务页只读同一份 SQLite；其 HTTP 任务接口只读，插件页只额外允许用户名保存和备份导入导出。
- 任务编码由内核单调分配（`T-0001` 起，不复用）；导入件的外部编号只进 `legacyId`。
- 每笔变更：进程内队列 + 写锁 → `BEGIN IMMEDIATE` → 读取 SQLite 项目状态 → 校验 → 变更 → `revision+1` → 增量 UPSERT／DELETE 任务行 → 写事件 → `COMMIT`。
- 旧快照损坏／结构错误 → `PARSE_ERROR`（6），不提交、不删任何原文件，错误列出保留路径；已有 SQLite 项目行时不重读旧文件。
- 项目发现先查 SQLite 项目行，再兼容旧未导入文件标记，最后才是 `.git`；详情登记只要求根目录存在且 SQLite 有行，不要求任何快照文件。

## 配置（`docs/ptask/config.json`，可缺省）

| 键 | 默认 | 说明 |
|---|---|---|
| `store.path` | `docs/ptask/tasks.json` | 看板路径 |
| `milestones.path` | `docs/ptask/milestones.json` | 组织文件路径 |
| `tags.path` | `docs/ptask/tags.json` | 遗留标签文件路径，仅兼容旧数据定位 |
| `archive.path` | `docs/ptask/archive.json` | 归档路径 |
| `history.enabled` / `history.path` | `true` / `docs/ptask/history.jsonl` | 独立日志 |
| `version.auto` / `version.require` | `true` / `true` | 自动取 git 短 hash / 取不到时拒绝完成 |
| `version.gitDir` | `''` | 仓库目录（相对项目根；`git link` 写入） |
| `versioning.format` | `v{x.y.z}` | 版本域默认编码格式（内置 `v{x.y.z}`、`v{x.y}` 可推导候选供用户选择；其他模板如 `release-{x}` 由用户直接给编码；版本号必须由用户确认，禁止自动编号） |
| `versioning.pattern` | —（由 `format` 推导） | 自定义版本编码正则，优先于 `format`；配置自定义正则时不支持自动递增，`version create` 必须显式给编码；无论格式如何，`version create` 的 `--description`（目标/范围/验收口径，预期目标）必填 |
| `versioning.autoIncrement` | `minor` | 候选版本号的首选递增位（`major`/`minor`/`patch`），只影响 `version suggest` 的候选顺序（内置 `v{x.y.z}`/`v{x.y}`），不会自动创建版本；次版本递增时 patch 归零，修订版显式写（如 `v0.1.1`） |
| `versioning.initial` | `v0.1.0`（`v{x.y}` 预设为 `v0.1`） | 可选扩展：空项目上 `version suggest` 的首个候选版本编码 |
| `versioning.notesDir` | `docs/versions` | 里程碑版本文档与版本说明目录（必须留在项目根内的相对路径） |
| `versioning.archiveDir` | `docs/versions/archive`（只配 `notesDir` 时默认 `<notesDir>/archive`） | 发版后归档里程碑版本文档副本的目录（必须留在项目根内的相对路径；`..`/绝对路径/`.` 报 `PATH_INVALID`） |
| `ui.enabled` | `true` | 是否挂载只读任务视图；主视图固定为聚焦看板，次入口为任务全景 |
| `tag.strict` | `false` | 遗留兼容配置；CLI 已无标签写入命令，不再以它提供标签校验 |
| `context.maxDecisions` / `maxOpenLoops` | `50` / `20` | 上下文字段折叠阈值 |
| `batch.claimLimit` | `3` | 兼容批量认领默认条数 |
| `branchAudit.*` | 黄/橙/红 = 落后 30/70/100 提交或 2/5/10 天；缓存 300 秒 | 只读分支逾期审计阈值与缓存（`worktree audit` 运行并缓存，`doctor` 刷新，`status`/`closeout` 读缓存；`enabled=false` 关闭） |

配置优先级：默认值 < `config.json` < DSH loader 行配置。支持项之外的值会被忽略，不改变行为；`ptask doctor` 会列出已停用或未知的键。旧配置项包括 `archive.afterDays`（归档一直手动）、`dependency.suggestOnCreate`、`actor.requirePrefix`、`skill.targets`（改用 `ptask skill install --targets`）、`version.docDir`（版本文档体检已移除）、`import.source` 与 `ui.defaultTab`（已停用，视图固定为聚焦看板与任务全景）。配置文件损坏或顶层不是对象是硬错误，避免 CLI 与页面悄悄使用不同路径；`versioning` 节点非法（未知 `format` 且无可用 `pattern`、非法正则、`autoIncrement` 非 `major|minor|patch` 等）同样是硬错误（`PARSE_ERROR`），不静默回退默认值。版本号规则、创建时预期目标（版本 `--description` 必填、里程碑 `--description` + `--deliverable` 必填与 `--criteria` 建议填写；交付/发版只对照预期目标写实际结果）、里程碑级版本文档写作标准（9 条，含对照预期目标写结果）与模板（`docs/templates/version-notes-prompt.md` v1.1）、发版/归档/恢复、与 `done --version` 的区别见 `docs/VERSIONING.md`。无版本归属的 `default` 里程碑显示名为「需求池」（内部编码 `default` 不变、`versionCode=null` 不归属任何版本、永远不可删除），用来收存临时想法、临时需求或创意；临时想法/需求/创意用 `ptask create --title "..."` 放入需求池（不指定里程碑），需求池条目不计入版本进度/版本清空；版本迭代时用 `ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 选择性认领进当前版本里程碑并推进，明确属于当前版本的新工作可直接挂当前版本里程碑。

## v2/v3 → v4 看板迁移与 org v1 → v2 组织迁移

旧看板（`version: 2`/`3`）读取时在内存中归一化为当前 v4：补 `milestoneCode=default`（需求池，不归属任何版本；org v2 任务直接挂里程碑，阶段层已弃用）、`context`、`dependsOn`、`preconditions`、`resources`、`causedBy/causes`、actor 字段与 `revision`，`group` 并入 `tags`。

组织文档另有独立的一次性迁移：org v1（里程碑-阶段）→ org v2（版本-里程碑），阶段实体整体丢弃、历史里程碑归入基线版本 `v0.1.0`、tasks 表 `stage_code` 列改名 `milestone_code`：

```bash
ptask migrate org-v2 --dry-run   # 只读预览：项目/任务/阶段实体/基线版本/列改名计划
ptask migrate org-v2             # 先全量备份数据库作回退点，再单事务改写全部项目
```

普通入口遇到 v1 库（含 `stage_code` 列）报 `SCHEMA_OUTDATED` 指路本命令；迁移后二次运行幂等返回「无需迁移」。回退＝用备份文件覆盖回全局 SQLite。

版本编码规则升级（默认 `v{x.y.z}`、基线 `v0.1.0`；旧历史基线与旧两段式版本如原 `v4.10` 合并进唯一 `v0.1.0`）另有独立的一次性迁移：

```bash
ptask migrate version-v0.1.0 --dry-run   # 只读预览：旧历史基线/旧两段式版本合并计划、里程碑归属调整与备份位置
ptask migrate version-v0.1.0             # 先全量备份数据库作回退点，再单事务改写全部项目
```

- 迁移结果：旧历史基线与旧两段式版本（如原 `v4.10`）合并为唯一 `v0.1.0`（active、未发版、不可删除），原属里程碑改归 `v0.1.0`；历史任务 `doneVersion`/`doneEvidence` 不改写。二次运行幂等返回「无需迁移」；回退＝用备份文件覆盖回全局 SQLite。
- 与 `org-v2` 是两件独立迁移，按库的实际状态分别运行。版本命名可经 `docs/ptask/config.json` 的 `versioning` 调整（规则见 `docs/VERSIONING.md`）。

升级方式：首次读取旧项目会自动在单个 SQLite 事务内归一化并导入 v2，成功后删除原旧文件；也可显式：

```bash
ptask migrate --dry-run   # 严格只读：不写库、不删文件、不自动登记
ptask migrate             # 为旧版保留 .backup 回退副本，再导入 SQLite 并删除原位置旧文件
```

- 显式迁移的回退副本：`docs/ptask/.backup/v2-<时间戳>/`，保存原 `tasks.json` 等输入；它是旧版兼容回退副本，不是在线快照。自动导入失败时不会生成半成品项目行，所有旧文件原样保留。
- 组织默认值、遗留标签随 SQLite 文档保存；`revision`、`nextId`、任务 ID 保持不变。
- 迁移完成后项目内不再有任务 JSON 快照；一切读写来自全局 SQLite。

## 旧 `.dsh` 布局迁移（一次性）

旧 `.dsh/tasks.json` / `archive.json` / `history.jsonl`：

```bash
ptask migrate --dry-run
ptask migrate
```

- 看板/归档保留任务、ID、revision、nextId；成功后旧 JSON 删除（`--keep-legacy` 保留）。
- 旧 history 按约定丢弃，新 history 从空开始。
- 目标已存在且内容不同：默认 `CONFLICT`，需 `--force`（覆盖前先备份）。
- 新版本不做旧布局回退，所有工具只看 `docs/ptask/`。

## 历史日志

- 只追加；每行 `{at, revision, action, by, taskIds, transitions, before, after}`；组织/标签条目用 `entity/changes`。
- 与看板/归档解耦：删除任务不回写日志；清空日志不改任务、归档与 `revision`。
- 坏行（如写到一半的尾行）跳过，不影响整个时间轴。
- 查看：`ptask timeline [--scope project|tag|task] [--type ...] [--q ...]`。
- 清空：`ptask admin timeline-clear --confirm`（破坏性，先问用户）。

## 为什么没有 audit

当前版本不做定时审计，也不拦截工具调用；只读的分支逾期审计是按需检查而非定时任务：`ptask worktree audit` 主动扫描真实 git（只读、写缓存），`ptask doctor` 过期自动刷新并报告 `branches` 检查，`ptask status`/`ptask closeout` 读取新鲜缓存输出 `branchWarnings`（不内联跑 git）。工作方式的约束来自三处：

1. 通用技能稿：按复杂度选择流程，先做后补记、复杂需求先确认、面向老板讲结果与任务概要、证据最小充分；
2. 插件提供的会话短摘要与 CLI 的版本／证据可见性；
3. 使用者在任务页或汇报中按需复核。

提示词不是权限系统：它不能替代真实能力、权限门禁或输出过滤。需要复盘时用 `ptask timeline` 查看历史；项目专属规范放私有层，不写进通用参考。

## 自检与排障

```bash
ptask whoami     # root / actor 来源 / 数据路径 / revision
ptask doctor     # 包、Node、数据文件、config、git、actor、依赖环、
                 # context 目标缺失率、过期资料、技能安装
```

发现 `config` 有未生效键时，删除该键或迁移到受支持配置；`deps` 成环、`context` 目标缺失率高或资料 `superseded` 时，先修数据或补上下文再继续开发。标签命令已移除，不再检查标签草稿；负责人拼写不一致时可用 `ptask admin repair-people --person <规范拼写>` 归一。
