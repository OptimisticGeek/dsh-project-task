# 版本、里程碑与版本文档（按需）

> 何时读：创建或调整版本/里程碑、写里程碑版本文档或版本说明、发版归档、核对文档覆盖、运行版本编码迁移时。
> 规则全文见 `docs/VERSIONING.md`（先读 §1、§3.4–3.5、§4–§5、§7）；写作标准与提示词 v1.2 见 `docs/templates/version-notes-prompt.md`。

## 层级与版本规则

- 层级：版本 → 里程碑 → 任务（→ 子任务可选）；任务直接挂里程碑，版本经里程碑派生。阶段层已弃用（2026-12-28），不再创建阶段；`ptask stage` 命令族已移除。
- 默认编码 `v{x.y.z}`：**版本号必须由用户确认，禁止自动编号或自动创建版本（2026-12-29 老板决定；反例 v0.3.1 系自动创建）。** 需要新建版本时：①先运行 `ptask version suggest`（只读）拿到带理由的候选版本号（通常为次版本/修订/主版本；`v{x.y}` 或自定义格式候选可能更少或为空）；②用提问工具把候选发给用户，推荐项放首位并用中文标明“推荐”，每个选项说明会发生什么，允许用户另选或自行输入；③等用户明确选定后才以该显式编码执行 `ptask version create <已确认的版本号> --name ... --description "目标/范围/验收口径"`。`version create` 省略编码会 `INVALID` 并列出候选，不得绕过或猜一个号；`versioning.autoIncrement` 只决定候选顺序。项目可在 `docs/ptask/config.json` 的 `versioning` 节点配置 `format`/`pattern`/`autoIncrement`/`notesDir`/`archiveDir`/`notesPrompt`；只有内置 `v{x.y.z}`/`v{x.y}` 支持自动编号，自定义正则或其他模板须显式编码。版本说明生成提示词在 **DSH 插件配置 →「提示词」** 中查看、编辑、保存或恢复默认（本机 `~/.config/ptask/version-notes-prompt.json`，保存/恢复后立即生效，已打开旧页面刷新后生效；进度页不再显示提示词）；`ptask version prompt [--json]` 查看当前生效内容与来源。
- **创建里程碑前先查重**：先 `ptask milestone list --version <版本>` / `ptask version get <版本>` 查看已有里程碑：内容是否重叠？能否调整既有里程碑的名称/目标/交付物/验收标准（`ptask milestone update`）来适配？是否确有必要新建？能调整不新建；确属新的可验收交付物才新建。里程碑、版本预期目标、里程碑目标后续都可按用户要求修改（`version update --description`；`milestone update --description --deliverable --criteria`），改后说明原因；进度页里程碑展开显示目标/交付物/验收标准，版本页预期目标按「背景/现状/痛点/目标/范围/验收口径」等标签分块并列表化。
- 状态 `planning → active → released → archived`，同一时刻仅一个 active；基线 `v0.1.0` 不可删除；版本号即发版号。
- 立项 = 建版本：`--description` 写清**目标（一句话价值）/ 范围 / 验收口径**（必填，缺失 `INVALID`），作为版本说明“一句话结论 / 本版重点”的预期目标；未写版本说明时进度页版本页头部「预期目标（版本说明对照）」与 `ptask version notes` 先展示这段预期目标。版本创建时不自动创建空里程碑，里程碑按需用 `milestone create` 显式创建（避免空默认里程碑阻塞验收/发版）。
- 任务以「当前版本清空」为目标——active 版本全部里程碑的叶子任务 done 即版本可发版；同一时刻不随意开新版本。
- **开工自动对齐（2026-12-29 老板确认）**：在 `planning` 版本的任务上执行开工（`start` / `claim` / `takeover` 使其进入进行中）时，若另一个版本 A 为 `active` 且已收口（A 的全部里程碑已验收、无未完成叶子任务），自动把 A 转为 `released`（仅状态与 releasedAt，不执行发版、不写版本说明）并把任务所属版本设为 `active`；当前没有 active 时直接激活目标版本；A 尚未收口则拒绝此次开工并列出 A 的未完成项（先收口或显式 release/archive A）。只自动激活已存在版本，绝不自动新建版本或改版本号；需求池 default 任务、released/archived 版本不触发。总览“接下来”只显示当前激活版本的任务，并在每行标明所属版本。
- 需求池 `default`：内部编码 `default` 不变、`versionCode=null`、永远不可删除、不归属任何版本、不能写版本文档；收存临时想法/需求/创意/搁置任务，只保留未完成/搁置项，**不包含已完成任务**，不计入当前版本进度/版本清空。临时项用 `ptask create --title "..."` 放进需求池；版本迭代时用 `ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 选择性认领进当前版本里程碑；明确属于当前版本的新工作直接挂当前版本里程碑。项目已有版本时，直接完成仍在 `default` 的任务会被拒绝，需先认领到版本里程碑；存量已完成任务（含已归档）用 `ptask migrate default-done [--milestone M-xxxx] [--dry-run]` 归入 V0.1.0 的历史归档里程碑。

## 里程碑规则

- 里程碑是对外可验收的交付检查点，来自项目计划、合同节点或发布节点；少而稳定、跨任务长期存在；显示标签 `<版本号>-M<序号>`（如 `v0.1.0-M1`）派生自版本归属，内部编码 `M-xxxx` 不变。
- 新工作默认映射到既有里程碑（当前版本的），不强制建组织；临时想法/需求/创意直接进需求池。只有确属新的可验收交付物才新建里程碑，建前必须能回答三问：对外可验收的交付物是什么、为何既有里程碑覆盖不了、达成如何判定。
- 新建硬门槛：`--description`（预期达成什么结果与范围）与 `--deliverable`（可验收的预期交付物）必填，缺失 `INVALID`；`--criteria`（验收标准）建议填写、缺失只软警告。三者是里程碑版本文档的预期目标，交付/验收时只对照预期目标写实际结果、不重新定义目标。
- 不为单个任务、单条反馈、单个会话或版本号新建里程碑；不以「任务全部完成」替代里程碑验收，不批量标记里程碑完成。
- 里程碑验收是事件不是计数：对照交付物与验收标准逐项核验并附证据（`--status done --evidence "..."`）；非 self 签收方式（user/customer）另需 `--sign-off "..."`；任务全 done 仍 active 的里程碑属待验收，应及时验收关闭或写明保留原因。跨里程碑只依赖能力或契约，不依赖对方任务或实现。

## 版本文档与版本说明

- **版本文档按里程碑编写**：每个里程碑在交付/验收时写 `docs/versions/${version}_M-xxxx.md`（完整里程碑内部编码，如 `docs/versions/v0.1.0_M-0031.md`）；任务不再写版本说明，交付用 `done --evidence ... --version ...` 留证。
- 写法按提示词 v1.2 的 10 条标准（清晰明了、简单易懂、先讲重点；结论先行、只写最终结果、读者视角、分清主次、篇幅克制、准确不夸大、日常表达、不脑补、对照预期目标写结果）与模式 A：一句话结果 + `关键变更` ≤3 + `验证` ≤2 + `注意` 0–2，约 150–300 字。写前先读创建时的预期目标（版本 `--description`；里程碑 `--description`/`--deliverable`/`--criteria`），只写实际结果与偏差。
- `ptask version note` 默认同步刷新版本说明 `docs/versions/${version}.md`；只写里程碑文档暂不刷新加 `--no-sync`，之后用 `ptask version compile <版本>` 合并为 `主要变更` / `使用与验证` / `注意事项` 三节。正文多节时用 `--file <路径>` 读草稿，或 `--text` 传入带真实换行的字符串（字面量 `\n` 不会自动换行）。
- `ptask version notes <版本>` 查看版本说明、开发中里程碑版本文档与归档副本（含预期目标）；发版前对照版本预期目标按模式 B 定稿：一句话结论 + `本版重点` ≤3 + `主要变更` 按主题合并 + `使用与验证` + `注意事项`，约 300–600 字；`ptask version compile <版本> [--notes-file <路径>]` 可定稿，人工定稿默认保留、`--force` 才覆盖。
- `ptask version release <版本> [--notes-file <路径>]` 定稿版本说明并把活动里程碑文档归档到 `docs/versions/archive/<版本>/`（保留可恢复副本与 `manifest.json`，活动目录只留最终 `<版本>.md`），记 `releasedAt`；发版结果返回里程碑文档覆盖（`coverage`: required/documented/missing/complete）与版本说明来源（compiled/manual/existing/fallback），缺文档只提示不拦截、不自动补写。`done` 与里程碑验收在文档缺失或滞后时返回 `docHint` 只读提示，不自动改写或覆盖现有文档。
- 版本说明只对照预期目标反映最终结果、按主题合并，不逐任务/逐文件/逐里程碑罗列。版本域动作不执行 npm publish、不自动真实发版；发布/部署仍须用户明确授权。`done --version` 写可识别的发布版本或真实提交哈希（如 `v0.1.0`），独立于版本域、不改写版本，也不被版本说明/发版动作改写。

## 命令与示例

参数以 `ptask <命令> --help` 为准（不要日常运行 `ptask schema --json`，约 1.4 万 tokens）。

```text
ptask version create v0.2.0 --name "下一迭代" --description "目标/范围/验收口径" --activate
ptask version list
ptask version get v0.1.0
ptask version note v0.1.0 --milestone M-0031 --title "版本规则与版本文档" --file docs/versions/draft-v0.1.0_M-0031.md
ptask version note v0.1.0 --milestone M-0033 --file docs/versions/draft.md --no-sync
ptask version notes v0.1.0 --json
ptask version compile v0.1.0 --notes-file notes.md --force
ptask version release v0.1.0 --notes-file notes.md
ptask version activate v0.2.0
ptask version update v0.2.0 --status planning
ptask milestone create --name "里程碑甲" --version v0.1.0 --description "预期结果与范围" --deliverable "预期交付物" --criteria "标准1,标准2"
ptask milestone list --active
ptask milestone get M-0002
ptask milestone update M-0002 --status done --evidence "对照验收标准逐项核验的证据"
ptask milestone update M-0002 --criteria "标准一,标准二" --deliverable "交付物Y"
ptask milestone dep add M-0002 --blocked-by M-0001
ptask migrate default-done --milestone M-0037 --dry-run
ptask migrate default-done --milestone M-0037
```

- `version create <已确认的版本号>`：版本编码必填且必须由用户事先确认（位置参数或 `--code`；禁止自动编号，缺省直接 `INVALID` 并给出候选提示）；创建前先用 `version suggest` 取候选并提问用户。`--name` 与 `--description` 必填；`--activate` 创建即激活（已有 active 时保留 planning 并警告）。`version suggest [--json]` 只读输出候选 `{code, kind, reason}`，不创建任何版本。
- `version note`：`--milestone <M-xxxx>` 必填，里程碑须归属该版本（`default` 需求池或跨版本报 `INVALID`，不存在报 `NOT_FOUND`）；`--text` 与 `--file` 二选一给正文，`--append` 追加，`--title` 写一级标题（缺省用里程碑名称）。
- `milestone list --active` 只列 `status=active` 的里程碑（含默认需求池），默认输出保持不变；`milestone list --version v0.1.0` 只看某版本；`milestone create --accept-mode self|user|customer` 指定验收方式。
- 存量项目版本编码升级：`ptask migrate version-v0.1.0 [--dry-run]`（先全量备份、幂等，历史 `doneVersion` 不改写）；阶段层退役迁移：`ptask migrate org-v2 [--dry-run]`。两件独立迁移，详见 [admin.md](admin.md)。
