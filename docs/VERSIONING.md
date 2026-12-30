# 版本规则与版本说明（VERSIONING）

> **何时读**：创建或调整版本/里程碑、写里程碑版本文档或版本说明、发版归档、核对文档覆盖、配置版本格式时读；日常任务推进不必通读。
> **先读哪节**：版本号/预期目标/需求池 → §1、§3.4–3.5；配置 → §2；写作标准与模板 → §3.1–3.2；日常流程 → §4；发版归档与 Git 标签 → §5、§5.1；迁移 → §6；`done --version` 区别 → §7；常见问题 → §8。
> **轻量入口**：常驻提示词不整篇加载本文；文档写作硬规则与自检见 [references/doc-writing.md](../skills/ptask-workflow/references/doc-writing.md)，版本说明写作标准与提示词见 [版本说明生成提示词](templates/version-notes-prompt.md)（v1.3）。

> 一句话：**版本号就是发版号（默认 `v{x.y.z}`），从 `v0.1.0` 起；创建版本/里程碑时就用现有字段写清预期目标（不新增字段，`--description` 等前置为硬标准）；每个里程碑在交付/验收时编写自己的版本文档 `docs/versions/${version}_M-xxxx.md`，任务不再写版本说明；版本说明 `docs/versions/${version}.md` 从里程碑文档汇总提炼或人工定稿，只对照预期目标写实际结果；发版时定稿并归档里程碑文档。**
>
> 适用范围：ptask 版本域（`ptask version ...`）与项目 `docs/versions/` 文档；不改变任务完成证据 `done --version` 的含义（见 §7）。本仓库当前插件代码版本为 **0.1.0**、版本域基线为 **v0.1.0**。
>
> 写作标准与可复用提示词见 [版本说明生成提示词](templates/version-notes-prompt.md)：**清晰明了、简单易懂、先讲重点**，并且**只对照创建时的预期目标写实际结果，不重新定义目标**。

## 1. 一分钟看懂版本号与版本文档

| 概念 | 规则 |
|---|---|
| 默认格式 | `v{x.y.z}`，如 `v0.1.0`、`v0.2.0`、`v0.1.1`；版本编码**就是**发版号。版本号统一使用小写 `v`，不使用大写 `V`（如写 `v0.1.0` 而不是 `V0.1.0`） |
| 起始版本 | 新项目从 `v0.1.0` 起；`v0.1.0` 是**保留的基线版本**，不可删除 |
| 版本号确认 | **版本号必须由用户确认，禁止自动编号/自动创建版本。** 需要新建版本时先运行 `ptask version suggest` 获取带理由的候选版本号，用提问工具让用户选择（推荐项放首位，允许另选或自行输入），用户选定后再用显式编码执行 `version create`；`version create` 缺少编码直接 `INVALID` 并列出候选提示 |
| 候选推导 | `version suggest` 只读计算候选：内置 `v{x.y.z}` 给出次版本/修订/主版本候选并附理由（`autoIncrement` 决定首选顺序），`v{x.y}` 只给出次版本候选；自定义 `pattern` 或其他 `format` 模板不推导候选，由用户直接给出合法编码。候选不会自动落库 |
| 版本状态 | `planning → active → released`，均可归档为 `archived`；**同一时刻仅一个 active**（发布火车） |
| 开工自动对齐 | 在 `planning` 版本的任务上执行开工（`start` / `claim` / `takeover` 进入进行中）时：目标版本已是 active 或无 active → 直接激活已存在的目标版本；若另一个版本 A 为 active 且**已收口**（A 的全部里程碑已验收、无未完成叶子任务）→ 同一次组织写入中把 A 转为 `released`（记录 releasedAt，不执行发版/不写版本说明）并把目标版本设为 `active`；若 A 尚未收口 → 拒绝此次开工并列出 A 的未完成项。只自动激活已存在版本，不新建版本、不改版本号；`default` 需求池任务及 `released`/`archived` 版本不触发 |
| 里程碑标签 | `<版本号>-M<版本内序号>`，如 `v0.1.0-M1`（内部编码 `M-xxxx` 始终不变） |
| 创建时预期目标 | 不新增字段，前置现有目标字段为硬标准：版本创建 `--description` **必填**（按“目标（一句话价值）/ 范围 / 验收口径”写）；里程碑创建 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）**必填**，`--criteria`（验收标准）建议填写、缺失只软警告。它们是版本说明 / 里程碑版本文档的预期目标（见 §3.4） |
| 版本文档粒度 | **里程碑级**：每个里程碑写自己的版本文档 `docs/versions/${version}_M-xxxx.md`（如 `docs/versions/v0.1.0_M-0031.md`）；任务不写版本文档 |
| 版本说明 | `docs/versions/${version}.md`：从本版本里程碑文档汇总提炼，或按提示词人工定稿；只对照预期目标写实际结果，发版时定稿。未写时进度页版本页头部「预期目标（版本说明对照）」与 CLI `ptask version notes` 先展示版本 `--description` 的预期目标 |
| 版本号递增 ≠ 发版动作 | `version create` 只建版本；`version release` 才记 `releasedAt`、定稿版本说明并归档里程碑文档。两者都不执行 npm publish |
| Git 标签 | 每次 `git push` 代码都按当前 active 版本编码打 annotated tag（如 `v0.1.0`）并随分支推送；**不为里程碑打 git tag**（见 §5.1） |
| 需求池（未归版本） | `default` 里程碑显示名「需求池」（内部编码 `default` 不变），`versionCode=null` 不归属任何版本、永远不可删除；用来收存临时想法、临时需求或创意，条目不计入版本进度/版本清空；版本迭代时从需求池选择性认领进当前版本里程碑（见 §3.5） |

**存量项目合并规则（一次性）**：旧历史基线版本与旧两段式版本（如原 `v4.10`）在 `ptask migrate`（自动识别旧版本编码）中合并为唯一的 `v0.1.0`（active、未发版、不可删除）。历史任务的 `doneVersion` 等完成证据**不改写**。未运行迁移的旧库仍兼容读取（旧历史基线编码读取时归一化为 `v0.1.0`）；新项目直接以 `v0.1.0` 为基线。

## 2. 项目配置（`docs/ptask/config.json` 的 `versioning`）

默认不需要配置；要调整命名或文档位置时，在项目的 `docs/ptask/config.json` 中增加 `versioning` 节点：

```json
{
  "versioning": {
    "format": "v{x.y.z}",
    "autoIncrement": "minor",
    "notesDir": "docs/versions",
    "archiveDir": "docs/versions/archive",
    "notesPrompt": "docs/templates/version-notes-prompt.md"
  }
}
```

| 键 | 默认 | 说明 |
|---|---|---|
| `format` | `v{x.y.z}` | 版本编码格式。内置 `v{x.y.z}` 与 `v{x.y}` 可推导候选版本号；其他模板（如 `release-{x}`）或自定义命名不推导候选，需用户直接给出显式编码；更自由的命名请同时配置 `pattern` |
| `pattern` | — | 自定义段正则（如 `^release-\\d+$`），**优先于 `format`**；用于无法用模板概括的项目格式，配置后必须由用户给出符合格式的编码，`version suggest` 返回空候选 |
| `autoIncrement` | `minor` | 候选版本号的首选递增位：`major` / `minor` / `patch`。只影响 `version suggest` 的候选顺序（内置 `v{x.y.z}` / `v{x.y}`）；默认次版本递增时修订位归零（`v0.1.3` → `v0.2.0`），`autoIncrement=patch` 时修订位递增（`v0.1.3` → `v0.1.4`）；在空项目上只作为首选候选，不会自动创建任何版本。`v{x.y}` 预设固定按次版本递增 |
| `notesDir` | `docs/versions` | 里程碑版本文档与版本说明目录（必须是项目内相对路径） |
| `archiveDir` | `docs/versions/archive`（只配 `notesDir` 时默认改为 `<notesDir>/archive`） | 发版后归档里程碑版本文档副本的目录（必须是项目内相对路径） |
| `notesPrompt` | `docs/templates/version-notes-prompt.md` | 项目级默认提示词文件（必须是项目内相对文件路径）；优先于插件内置默认提示词，但低于 DSH 插件配置中保存的自定义提示词。项目文件不存在或不可读时自动回退到插件内置提示词，并在 DSH 插件配置页「任务」→「提示词」区显示回退警告 |
| `initial`（可选扩展） | `v0.1.0`（`v{x.y}` 预设下 `v0.1`） | 项目还没有任何版本时，`version suggest` 给出的首个候选编码；一般无需修改 |

- **用户格式优先**：项目配置的命名规则以用户指定为准；任何显式传入的版本编码只要符合项目格式就可以创建，但必须先经用户确认。
- **所有格式都必须显式编码**：无论默认格式还是自定义 `pattern`/其他 `format` 模板，`version create` 都必须带符合格式的合法编码；省略编码一律报 `INVALID`（提示先向用户提问并给出候选）。自定义格式下 `version suggest` 返回空候选，由用户直接给出编码。
- **非法配置是硬错误**：未知 `format` 且无可用 `pattern`、非法正则、`autoIncrement` 不在 `major/minor/patch` 内、`versioning` 不是对象等，都会以 `PARSE_ERROR` 报出原因，不会静默回退默认值。`notesDir`/`archiveDir` 必须是**项目根内**的相对路径（`..`、绝对路径、盘符或 `.` 都会被拒绝并报 `PATH_INVALID`），防止版本文件写到项目之外。
- 例：某项目发行号用 `release-1`、`release-2`……则配置
  ```json
  { "versioning": { "format": "release-{x}", "pattern": "^release-\\d+$" } }
  ```
  之后由用户确认版本号，例如 `release-3`，再执行 `ptask version create release-3 --name "..." --description "目标/范围/验收口径"`；显式编码必须符合该格式；省略编码一律报 `INVALID`（不会推导或自动创建）；无论什么格式，`--description` 都必填。
- **版本说明生成提示词可配置（DSH 插件配置）**：在 DSH 的插件配置页打开「任务」→「提示词」区（`TaskSettings` 的 `data-section="version-prompt"`），可直接查看、编辑当前提示词并点击「保存提示词」；「恢复默认」会清除自定义覆盖并恢复默认提示词。默认提示词保留为插件内置的 `docs/templates/version-notes-prompt.md`（项目有同名默认文件时以项目文件为默认值）。
  - **存储位置**：自定义提示词保存在本机插件配置 `~/.config/ptask/version-notes-prompt.json`（`{ version: 1, prompt, updatedAt }`；恢复默认写入 `prompt: null`，对所有项目生效；可用环境变量 `PTASK_VERSION_PROMPT_PATH` 覆盖路径）。优先级：插件设置自定义提示词 > 项目默认提示词文件（`notesPrompt` 配置） > 插件内置提示词。
  - **生效方式**：保存或恢复默认后立即写入本机文件并立即生效（下一次读取即新内容），无需重启；设置页与文档生成流程每次读取的都是最新内容。进度页**不再显示**提示词内容或配置区域（旧版本仅在页面展示提示词，现已移至 DSH 插件配置）。
  - **查看/验证生效**：在 DSH 插件配置页「任务」→「提示词」区直接查看当前生效的提示词正文与来源（插件设置自定义提示词 / 项目自定义提示词 / 项目默认提示词 / 插件内置提示词）；项目默认模板与写作标准见 [版本说明生成提示词](templates/version-notes-prompt.md)（v1.3）。CLI 不再提供提示词查看子命令。提示词只影响人工/Agent 按提示词编写版本文档与版本说明时的写作标准，不会自动调用模型生成文档。

## 3. 文件与目录约定

| 文件 | 路径 | 作用 |
|---|---|---|
| 里程碑版本文档（每个里程碑一份） | `docs/versions/${version}_M-xxxx.md` | 该里程碑为本版本交付了什么；`M-xxxx` 写**完整**里程碑内部编码，如 `docs/versions/v0.1.0_M-0031.md` |
| 版本说明 | `docs/versions/${version}.md` | 该版本对外可读的汇总说明；例：`docs/versions/v0.1.0.md`。从里程碑文档汇总提炼或人工定稿，发版时定稿 |
| 归档目录 | `docs/versions/archive/${version}/` | 发版时存放里程碑版本文档的**可恢复副本**与 `manifest.json`（文件清单、版本、归档时间、定稿说明）；活动目录之后只留 `${version}.md` |

- `notesDir` / `archiveDir` 可在 `versioning` 中改路径；归档目录默认位于 `notesDir/archive`。
- 文件名中的版本号是实际版本编码（如 `v0.1.0`、`release-3`），里程碑编码匹配 `^M-\d{4,}$`；其他文件（README、草稿、旧的任务级版本文档等）不会被当作里程碑版本文档或版本说明读取。
- **任务不编写版本文档**：任务交付以 `done --evidence "..." --version ...` 写回台账即可（见 §7）；版本文档在里程碑层级统一汇总，不逐任务、逐文件罗列。
- 里程碑版本文档 / 版本说明是**项目文档**，保存在项目仓库里可随代码评审与版本化；它们不是任务台账的存储，也不进入全局 SQLite。

### 3.1 写作标准（老板确认，2026-12-28）

三句话原则：**清晰明了、简单易懂、先讲重点**。读者是老板、同事和使用者——他们没空看任务流水，只想在一分钟内知道“这版有什么值得关注的变化、对我有什么影响、怎么确认”。

专用提示词已保存为 [版本说明生成提示词](templates/version-notes-prompt.md)（v1.3；可在 DSH 插件配置页「任务」→「提示词」中查看、编辑、保存或恢复默认；项目也可用 `versioning.notesPrompt` 指定默认文件），包含角色、任务、写作标准 12 条（含“对照预期目标写结果”“只写最终态、禁止追加”“证据分层”）、输出结构、输入材料与输出前自检；需要生成/重写时把提示词整体交给生成者，并填入本次材料——**输入材料必须带上创建时的预期目标**（版本 `--description`；里程碑 `--description` / `--deliverable` / `--criteria`），输出前自检是否兑现。**文档只在验收/发版/最终结果变化时整篇重写，不逐任务追加；更新一律整篇覆盖，禁用 `--append`（仅兼容旧调用）；技术明细留任务 `doneEvidence` 或提交记录。** 12 条标准：

1. **结论先行**：第一段用一两句话说清最重要的变化和读者能获得什么。
2. **只写最终结果**：合并同类项，删掉过程、流水账、逐任务/逐文件清单、重复解释和空话。
3. **读者视角**：每条写“改了什么 + 现在有什么不同 / 能做什么”；术语首次出现用白话说明。
4. **分清主次**：最重要的放最前；能用 3 条说清就不写 10 条；每条只讲一件事。
5. **篇幅克制**：模式 A 约 150–300 字；模式 B 约 300–600 字。每个小节最多 3–5 条短句。
6. **准确不夸大**：只写材料能证明的事实；未验证的内容标为“待验证/未完成”，不编造数字、日期或承诺。
7. **日常表达**：短句、主动语态，少用缩写、内部编号和实现术语；必要保留的命令、版本号、路径照写。
8. **不脑补**：材料没说的不要编；关键信息缺失时写“待补充”并列出需要补充的点。
9. **对照预期目标写结果**：先读创建时的预期目标（版本/里程碑 `description`、交付物、验收标准），逐项用实际结果回应；达成了什么、未达成或偏差在哪里要如实写清，不重新定义目标、不把未达成写成已达成。
10. **版本级必须重写而非拼接**：各里程碑的结果按主题合并、去重、重排主次；同一件事在全文只讲一次，不按里程碑逐段粘贴。
11. **只写最终态、禁止追加**：只描述现在是什么样，不写“原计划/之前是/后来改为/已废弃”；更新一律整篇重写覆盖，禁用 `--append`；不设「修订记录 / 变更历史 / 验收对照（逐轮）/ 补充说明」，不逐任务追加。
12. **证据分层**：版本文档只写用户可复核的入口、命令与结论（1–2 条）；原始测试日志、断言、计数、文件清单、源码路径/函数/表名、提交哈希、临时目录、PID/端口留任务 `doneEvidence` 或提交记录。

| 模式 | 用于 | 文件 | 结构 | 篇幅 |
|---|---|---|---|---|
| **模式 A（里程碑级）** | 里程碑交付/验收时写自己的版本文档 | `docs/versions/${version}_M-xxxx.md` | 标题 + 一句话结果 + `## 关键变更`（≤3 条）+ `## 验证`（≤2 条）+ `## 注意`（0–2 条，可省略） | 约 150–300 字（硬上限 500 字） |
| **模式 B（版本级）** | 版本说明（汇总定稿） | `docs/versions/${version}.md` | 标题 + 一句话结论 + `## 本版重点`（≤3 条）+ `## 主要变更`（按主题合并，2–4 条）+ `## 使用与验证`（1–3 条）+ `## 注意事项`（0–3 条，可省略） | 约 300–600 字（硬上限 800 字） |

### 3.2 模板与示例

以下示例都假设创建时已写清预期目标：模式 A 对照里程碑的 `description` / `deliverable` / `criteria`，模式 B 对照版本的 `description`；文档正文只写实际结果，不重新定义目标。

**模式 A：里程碑版本文档**（示例：内部编码 `M-0032`、版本内标签 `v0.1.0-M2`；`version note` 写入 `docs/versions/v0.1.0_M-0032.md`，标题行由命令按里程碑展示标签与 `--title` 生成）：

```markdown
# v0.1.0-M2 版本规则与版本文档
> 一句话结果：版本规则与里程碑级版本文档已落地，团队可按统一标准写清每一版的重点。

## 关键变更
- 版本号统一为 `v{x.y.z}`，基线 `v0.1.0` 不可删除，格式与文档目录可配置。
- 版本文档改为里程碑级：里程碑写自己的文档，任务不再写版本说明。
- 发版时定稿版本说明，并归档里程碑文档保留可恢复副本。

## 验证
- `node --test test/version-notes.test.mjs` 通过，覆盖写入、合并、归档与恢复。
- 示例文档经人工复核，篇幅与结构符合要求。

## 注意
- 历史 `doneVersion` 不改写；旧的任务级版本文档不再读取。
```

**模式 B：版本说明**（文件 `docs/versions/v0.1.0.md`，汇总提炼或人工定稿）：

```markdown
# v0.1.0 版本说明
> 一句话结论：v0.1.0 让每个版本的重点一分钟读完——里程碑写自己的文档，发版时汇总成一份版本说明。

## 本版重点
- 版本号即发版号，新项目从 `v0.1.0` 起步，旧版本可迁移。
- 版本文档改为里程碑级：里程碑写自己的文档，任务不再写版本说明。
- 新增版本说明提示词，统一“结论先行、先讲重点、篇幅克制”的写法。

## 主要变更
- **版本管理**：统一默认编号 `v{x.y.z}` 与基线 `v0.1.0`，同一时刻仅一个 active 版本。
- **版本文档**：按里程碑用 `ptask version note` 写 `docs/versions/<版本>_M-xxxx.md`；`ptask version release` 定稿版本说明并归档到 `docs/versions/archive/<版本>/`。
- **进度页**：新增「版本」标签页，可查看版本说明、里程碑文档与发版核对。

## 使用与验证
- 查看版本：`ptask version list` / `ptask version notes v0.1.0`；旧编码先跑 `ptask migrate [--dry-run]`（自动识别旧版本编码）。
- 验证：`node --test` 通过；真实浏览器检查版本标签页。

## 注意事项
- 版本域动作不执行 `npm publish`、不改 `package.json`，也不修改任务 `doneVersion`。
- 旧的任务级版本文档不再读取；如需保留请合并到对应里程碑文档。
```

### 3.3 写入与汇总规则

- **`version note` 的文件头与正文**：`--title` 决定标题；不传时默认用里程碑名称。文件一级标题由命令写成 `# <里程碑展示标签或编码> <标题>`（如 `# v0.1.0-M2 版本规则与版本文档`）；正文按模式 A 组织。`--text` 与 `--file <path>` 二选一给正文；更新已有里程碑文档一律**整篇重写覆盖**（默认覆盖旧文）：把最新全稿写进草稿文件再用 `--file <path>` 传入。`--append` 仅兼容旧调用，不用于正式文档。**多节正文建议写在草稿文件中用 `--file <path>`**；`--text` 需要传入带真实换行的字符串（字面量 `\n` 不会被转换成换行，否则小节无法识别、内容会归入注意事项）。
- **小节自动汇总**：`version compile` 未给 `--notes-file` 时，把活动里程碑文档的小节按含义合并为版本说明的三节——`关键变更`/`改了什么` → `## 主要变更`；`验证`/`结果与验证` → `## 使用与验证`；`注意`/`影响与迁移`/`其他` → `## 注意事项`。同节内容去重、同类合并，**不出现逐里程碑文件名、里程碑编码或任务编号**。
- 没有可识别小节的正文统一归入 `## 注意事项`；没有任何里程碑文档且没有现成版本说明时，`compile` 用版本名称/说明生成最简版本说明。

### 3.4 创建时的预期目标（不新增字段，前置为硬标准；2026-12-28 老板确认）

目标在**创建时**写清，交付/发版时只对照它写实际结果。不新增字段，复用现有的目标字段：

| 对象 | 创建时必填 / 建议填写的字段 | 缺失时 | 作为谁的预期目标 |
|---|---|---|---|
| 版本（`ptask version create [code] --name "..." --description "..."`） | `--description` **必填**：按“目标（一句话价值）/ 范围 / 验收口径”写 | 报 `INVALID`（退出码 5，提示“新建版本必须有明确目标”），不创建版本 | 版本说明的“一句话结论 / 本版重点”的预期目标 |
| 里程碑（`ptask milestone create --name "..." --description "..." --deliverable "..." [--criteria ...]`） | `--description`（预期达成什么结果与范围）与 `--deliverable`（可验收的预期交付物）**必填**；`--criteria`（验收标准）**建议填写**，缺失只软警告 | 缺 `--description` 或 `--deliverable` 报 `INVALID`；缺 `--criteria` 仅软警告、不拦截 | 里程碑版本文档（模式 A）的预期目标与验收对照依据 |

- **版本说明未写时先展示预期目标**：进度页「版本」标签页在版本头部显示「预期目标（版本说明对照）」并把版本 `--description` 按标签分块排版（支持“背景 / 现状 / 痛点 / 目标 / 范围 / 验收口径”等标签或 `##` 标题；长段落/验收口径拆成有序或无序列表，没有标签时回退为单节“预期目标”，不凭空补写）；里程碑展开后显示其目标、交付物与验收标准（同样分块/列表呈现）。版本说明为空时显示「本版本还没有版本说明」与提示“交付后对照预期目标写实际结果。”，页面不再显示提示词。CLI `ptask version notes <版本>` 先输出“预期目标：<版本 description>”，版本说明缺失时提示交付后对照预期目标写实际结果（`--json` 输出含 `expected` 字段，值为版本预期目标）。
- **交付/发版时对照写结果**：里程碑版本文档与版本说明只对照上述预期目标写实际结果（达成了什么、未达成或偏差、原因），**不重新定义目标**；生成版本文档的提示词输入材料必须带预期目标，并自检是否兑现（见 [版本说明生成提示词](templates/version-notes-prompt.md) v1.3）。文档只在验收/发版/最终结果变化时整篇重写，不逐任务追加；更新一律整篇覆盖，禁用 `--append`。
- **目标变了怎么办**：预期目标、里程碑名称/目标/交付物/验收标准都支持后续按用户要求修改：用 `ptask version update <code> --description "..."`、`ptask milestone update <M-xxxx> --name "..." --description "..." --deliverable "..." --criteria "..."` 更新台账里的目标并说明原因；进度页轮询会刷新预期目标与里程碑目标，不要在版本文档里悄悄改题、更不要把未达成写成已达成。
- **不再自动创建空默认里程碑**：`version create` 只创建版本本身，不再自动附带没有任务的「默认里程碑」；里程碑按需用 `ptask milestone create` 显式创建。这样不会出现“空默认里程碑待验收”阻塞版本发版。历史已经创建的空「默认里程碑」不再提供删除子命令，可保留或由迁移处理；已有任务或文档的里程碑按正常验收流程处理。

### 3.5 需求池（未归版本）：未完成/搁置的临时想法、需求与创意

- **定位**：无版本归属的 `default` 里程碑显示名为「需求池」（内部编码 `default` 不变，`versionCode=null` 不归属任何版本，永远不可删除），用来收存**临时想法、临时需求、创意或搁置任务**。它不是当前版本的范围：需求池条目**不计入**版本进度与「版本清空」，也不能写版本文档（`default` 不归属任何版本）。
- **只保留未完成/搁置项**：需求池不应该有已完成任务。项目已有版本时，直接对仍在 `default` 的任务调用 `ptask task complete` 会被 `INVALID` 拒绝，并提示先用 `ptask task update T-xxxx --milestone <版本里程碑 M-xxxx>` 认领进版本后再完成；已取消/搁置任务可继续留在需求池。
- **存量已完成需求归入 v0.1.0**：org v2 之前未归属版本的存量已完成任务（含已归档）应归入基线版本 `v0.1.0` 的历史归档里程碑（如「历史已完成需求归档」）。一次性项目级迁移由 `ptask migrate [--dry-run]` 自动识别旧已完成需求并归入 `v0.1.0` 的历史归档里程碑（先全量备份、保留原状态/完成证据/归档标记、幂等；由迁移自动识别，旧独立子命令已合并移除）。
- **先放进需求池**：临时想法、临时需求或创意用 `ptask task create --title "..."` 建单（不指定里程碑，缺省归 `default`，即进入需求池），不必先想清楚挂哪个版本。
- **版本迭代时选择性认领**：版本迭代时从需求池挑出值得进入当前版本的条目，用 `ptask task update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本的里程碑并推进；没被认领的继续留在需求池。
- **明确属于当前版本的新工作**：直接挂当前版本里程碑（`ptask task create --title "..." --milestone <M-xxxx>`），不必先进需求池。

## 4. 日常流程（里程碑级）

**验收节奏**：任务完成只更新任务台账最终态（`progress` 覆盖写最终结果、`task complete --evidence`），不写版本文档、不逐任务追加；里程碑验收时对照预期目标整篇重写其版本文档（模式 A）；版本发版前通读并整篇重写版本说明（模式 B），再 `version compile --notes-file` / `version release` 定稿归档。文档只在验收/发版/最终结果变化时重写，不逐任务追加；更新一律整篇重写覆盖，禁用 `--append`（仅兼容旧调用）。

0. **创建里程碑前先检查现有里程碑**（用户要求）：先用 `ptask version get <版本>` / `ptask milestone list --version <版本>` 列出已有里程碑，核对三件事：① 内容是否与现有里程碑重叠？② 能否通过调整既有里程碑（`ptask milestone update <M-xxxx> --name/--description/--deliverable/--criteria`）适配？③ 是否确有必要新建？能调整就不新建；确属新的可验收交付物才 `ptask milestone create`，并回答“对外可验收的交付物是什么、为何既有里程碑覆盖不了、达成如何判定”。
1. **里程碑交付/验收时写一条里程碑版本文档**（一个里程碑对应该版本的一份文档）：
   先读创建时的预期目标（`ptask milestone get <M-xxxx>` 的 `description` / `deliverable` / `criteria`），只对照它写实际结果，不重新定义目标。
   ```bash
   # 推荐：正文按模式 A 写在草稿文件，用 --file 读取
   ptask version note v0.1.0 --milestone M-0032 --title "版本规则与版本文档" --file docs/versions/draft-v0.1.0_M-0032.md
   # 或直接 --text（传入带真实换行的字符串；字面量 \n 不会换行）
   ptask version note v0.1.0 --milestone M-0032 --title "版本规则与版本文档" --text "## 关键变更
- 版本号统一为 v{x.y.z}，基线 v0.1.0 不可删除
## 验证
- node --test 通过"
   ```
   - `--milestone <M-xxxx>` 必填，里程碑必须存在且归属该版本（`default` 需求池不归属任何版本，不能写版本文档）；里程碑不存在报 `NOT_FOUND`，归属不符或缺失报 `INVALID`。`version note` 只按里程碑编写，旧版按任务编写的参数会以 `INVALID` 提示改用 `--milestone`。
   - `--text` 和 `--file <path>` 二选一提供正文；`--file` 适合多节、正文较长或写在独立草稿里（正文按模式 A 的 `## 关键变更` / `## 验证` / `## 注意` 组织）。
   - 更新时**整篇重写**：按最新全量事实重写正文后用 `--file` 传入覆盖（默认覆盖旧文）；`--append` 仅兼容旧调用，不用于正式文档。文档只在验收/发版/最终结果变化时重写，不逐任务追加；`version note` / `version compile` 的输出会提醒按 `docs/templates/version-notes-prompt.md` v1.3 整篇重写、不追加。
   - 默认会**同步刷新**版本说明 `docs/versions/v0.1.0.md`（按上述小节规则汇总）；只改里程碑文档、暂不刷新时加 `--no-sync`，之后用 `version compile` 合并。已有版本说明是人工定稿（无 `<!-- ptask:version-notes ... -->` 标记）时默认保留不覆盖。
2. **查看当前状态**：
   ```bash
   ptask version notes v0.1.0            # 版本说明 + 开发中里程碑版本文档列表 + 已归档副本
   ptask version notes v0.1.0 --json     # 脚本/进度页用
   ```
3. **汇总或定稿版本说明**：
   ```bash
   ptask version compile v0.1.0                       # 将活动里程碑文档合并成版本说明
   ptask version compile v0.1.0 --notes-file notes.md # 用现成稿件作为定稿版本说明（按模式 B 写）
   ```
   若 `docs/versions/v0.1.0.md` 已存在且不是 ptask 自动生成的（没有 `<!-- ptask:version-notes v0.1.0 -->` 标记，视为人工定稿），`compile` 默认保留不改；不带 `--notes-file` 而要强制用合并结果覆盖时加 `--force`。**带 `--notes-file` 时直接以该稿作为定稿版本说明写入**（覆盖现有说明，无需 `--force`）；发版前如需汇总成一份最终说明，用 `--notes-file` 或 `compile --force` 定稿后再发版。
4. **发版前全量测试（硬门槛）**：任何发版/发布/部署/对外交付前，必须运行项目全量测试并全部通过；在发版证据写清全量命令、通过/失败数、时间与版本/提交。不得以“改动小/只改文档/子代理已测过”跳过；环境无法执行时阻塞并请示用户。跨项目细则见 [testing.md](../skills/ptask-workflow/references/testing.md)。
5. **发版时**（由人/发布流程明确授权后执行，本仓库本轮不真实发版）：
   ```bash
   ptask version release v0.1.0                        # 有现成定稿用 --notes-file 可选
   ptask version release v0.1.0 --notes-file notes.md
   ```
   `version release` 会：定稿 `docs/versions/v0.1.0.md`（带 `--notes-file` 时以该稿定稿；否则已有版本说明保留（人工定稿不改），缺失时由里程碑文档合并或版本信息补出），把活动里程碑文档复制到 `docs/versions/archive/v0.1.0/` 并写 `manifest.json`，确认副本存在后清理活动里程碑文档，最后记 `releasedAt` 并把版本状态改为 `released`。**活动目录只留最终 `${version}.md`**；版本说明本身不被删除。`version release` 不执行 `npm publish`、不修改 package.json；发布/部署仍按项目发布流程单独授权。
   - 发版结果会返回 `coverage`（`required` / `documented` / `missing` / `complete`）和 `warnings`，并在消息中标注版本说明来源（`compiled` 自动汇总、`manual` 人工定稿、`existing` 保留现有人工定稿、`fallback` 根据版本描述生成）；有任务的里程碑缺少对应里程碑文档时会明确提示覆盖不完整，不静默跳过，也不自动补写文档。
   - `ptask task complete` 与 `ptask milestone update ... --status done` 会返回 `docHint`，在里程碑文档缺失或滞后于最新任务变更时提示补写/复核；提示只读，不自动改写或覆盖现有文档。

## 5. 发版汇总与归档（含恢复）

**发版汇总**：版本说明反映该版本的最终结果，按**模式 B**（一句话结论 + 本版重点 ≤3 + 主要变更按主题合并 + 使用与验证 + 注意事项）写，不超过约 600 字。写作前先读版本创建时的预期目标（`version get <code>` 的 `description`，即“目标 / 范围 / 验收口径”），只对照它写实际结果（已达成 / 未达成或偏差），不重新定义目标。把里程碑文档里最重要的变化合并成 2–4 个主题，不逐任务/逐文件/逐里程碑堆砌，也不罗列里程碑文档文件名或任务编号清单（任务链接与验收证据留在 ptask 台账里）。建议每个里程碑验收时写/更新它的版本文档，发版前用提示词模式 B 通读重写或 `--notes-file` 定稿一次。

**归档内容**（`docs/versions/archive/v0.1.0/`）：

```
docs/versions/
  v0.1.0.md                         ← 最终版本说明（活动目录只留它）
  archive/
    v0.1.0/
      manifest.json                 ← 版本、archivedAt、归档文件清单、定稿说明文件名
      v0.1.0_M-0031.md              ← 里程碑版本文档的可恢复副本
      v0.1.0_M-0033.md
```

**怎么恢复**：

- 只恢复里程碑版本文档：把 `archive/v0.1.0/` 里需要的 `${version}_M-xxxx.md` 复制回 `docs/versions/`，再运行 `ptask version compile v0.1.0` 合并（不会覆盖人工定稿，除非加 `--force` 或删除定稿标记）。
- 恢复旧版说明：从仓库历史取回 `docs/versions/v0.1.0.md`，或用 `version compile v0.1.0 --notes-file <备份稿> --force` 重建。
- 归档是幂等的：没有活动里程碑文档时再次执行不会删除已有归档副本或 `manifest.json`，也不会删除 `${version}.md`；已有归档副本不会被覆盖。

### 5.1 Git 推送标签约定（老板确认）

- **每次 push 代码都按当前 active 版本打标签**：推送前先 `ptask version list` 确认当前 active 版本编码，再在待推送提交上创建 annotated tag 并随分支一起推送（如 `git tag -a v0.1.0 -m "v0.1.0 版本快照"`，`git push origin <分支> refs/tags/v0.1.0`）。
- **不为里程碑打 git tag**：里程碑是台账内的验收检查点，已有内部编码 `M-xxxx` 与显示标签 `<版本号>-M<序号>`（如 `v0.1.0-M1`）；git 标签只标记可发布的版本快照，不按里程碑打标签，避免标签泛滥和语义混淆。
- **标签已存在时先核对**：推送前执行 `git fetch origin --tags`，并检查 `git tag -l <版本号>` 与 `git ls-remote --tags origin <版本号>`。
  - 标签指向同一提交：直接复用并确认远端已有。
  - 标签指向其他提交：**不静默覆盖或强推旧标签**。版本仍 `active`（未发版）且确认远端标签未变化时，可用 `git push --force-with-lease origin refs/tags/<版本号>` 把标签前移到本次提交；版本已 `released`/`archived` 时标签视为不可变快照，不移动旧标签，先创建并激活下一版本，再按新版本号打标签推送。
- 推送完成后用 `git log --oneline --decorate -1` 与 `git ls-remote --tags origin <版本号>` 核验提交和标签均已到达远端。

## 6. 新建版本与迁移

```bash
# 第一步：只读获取带理由的候选版本号（不会创建版本）
ptask version suggest
# 第二步：用提问工具把候选（推荐项放首位）发给用户，等用户选定或自行输入版本号
# 第三步：使用用户确认的版本号创建；--description 必填，写清“目标（一句话价值）/ 范围 / 验收口径”
ptask version create v0.4.0 --name "下一迭代" --description "目标/范围/验收口径" --activate
# 用户选定修订版时同样显式传入
ptask version create v0.3.2 --name "修订发布" --description "目标/范围/验收口径"
# 其他既有命令
ptask version list
ptask version get v0.1.0
ptask version update v0.1.0 --description "..."
ptask version activate v0.2.0        # 唯一 active；已有其他 active 时先归档/处理 → CONFLICT
ptask version archive v0.1.0         # 终态；v0.1.0 基线不可删除
ptask version delete v0.2.0          # 仅当版本下已无里程碑；v0.1.0 不可删除
```

- `version create` 的 `--name` 与 `--description` 都必填：`--description` 按“目标（一句话价值）/ 范围 / 验收口径”写，缺失报 `INVALID` 不创建版本；它作为版本说明“一句话结论 / 本版重点”的预期目标，交付后只对照它写实际结果（见 §3.4）。
- `version create --activate`：创建即激活；若已有 active 版本，保留为 `planning` 并给出警告（同一时刻仅一个 active）。
- 版本创建不再自动附带空「默认里程碑」；里程碑按需用 `ptask milestone create` 显式创建，新建仍须 `--description`（预期达成什么结果与范围）+ `--deliverable`（可验收的预期交付物）必填，`--criteria`（验收标准）建议填写、缺失只软警告，三者是里程碑版本文档的预期目标。
- **存量迁移**（一次性，先备份、幂等）：
  ```bash
  ptask migrate --dry-run   # 只读预览：旧历史基线/旧两段式版本/旧结构与旧已完成项的迁移计划与备份位置
  ptask migrate             # 先全量备份数据库，再单事务改写全部项目（自动识别旧结构与旧版本编码）
  ```
  迁移把旧历史基线改为 `v0.1.0`、旧两段式版本（如原 `v4.10`）并入唯一 `v0.1.0`（不可删除；合并前存在 active 旧版本时，结果 `v0.1.0` 为 active、未发版；仅归档旧基线时保持 archived），相应里程碑归属与版本内序号随之调整；迁移前**自动全量备份**作回退点，完成后再次运行幂等返回「无需迁移」。历史任务的 `doneVersion` 证据不改写。回退＝用备份文件覆盖回全局 SQLite（或按备份说明恢复）。
- 旧库结构升级（org v1 → v2，阶段层弃用）与旧版本编码合并、旧已完成任务归入 v0.1.0 等一次性迁移，现统一由 `ptask migrate [--dry-run]` 自动识别执行（先全量备份、幂等）；旧的子命令形式 `ptask migrate org-v2` / `version-v0.1.0` / `default-done` 均已合并移除。

## 7. 与任务完成 `--version` 的区别（最容易混淆）

| | 版本域（`ptask version ...`） | 任务完成证据（`ptask task complete --version`） |
|---|---|---|
| 含义 | 规划/发布单位：版本号即发版号，归属里程碑、里程碑版本文档与版本说明 | 该任务**交付结果所对应的版本**，写入任务 `doneVersion` 作证据 |
| 谁维护 | 里程碑版本文档、版本说明、归档 | 任务台账字段 |
| 示例 | `ptask version note v0.1.0 --milestone M-0032 --title "版本规则与版本文档" --file docs/versions/draft-v0.1.0_M-0032.md`；`ptask version release v0.1.0` | `ptask task complete T-0437 --evidence "..." --version v0.1.0`（也可写真实提交哈希） |
| 关系 | 两者可以同名（交付进 `v0.1.0` 就写 `v0.1.0`），互不替代 | `task complete --version` 不创建/推进版本；`version note/compile/release` 不修改任务 `doneVersion`；**历史证据不改写** |
| 规则 | 必须符合项目 `versioning` 格式 | 写可识别的发布版本或真实提交哈希；`HEAD`/工作区/未提交/未知等占位不算；标题含「发布/部署/release/deploy」的任务必须显式写 release tag（如 `v0.1.0`），不接受 git hash |

**一句话**：任务完成时在 `ptask task complete` 写清交付证据与版本即可，不需要写版本文档；版本文档由里程碑在交付/验收时编写，版本说明在发版时汇总定稿。

## 8. 常见问题

- **新项目第一个版本是什么？** 候选从 `v0.1.0` 起，但版本号必须由用户确认；确认 `v0.1.0` 后创建它。之后需要新版本时先 `ptask version suggest` 拿候选（例如次版本、修订版、主版本）再问用户，用户选定哪个才创建哪个，不存在“下一个自动编号”。
- **`version create` 不写版本号会怎样？** 报 `INVALID`（退出码 5），提示“版本号必须由用户确认，禁止自动编号创建版本”，并列出建议先询问用户的候选及理由；不会创建任何版本。先运行 `ptask version suggest`，用提问工具取得用户选择后再带显式版本号创建。
- **`version create` 不填 `--description` 会怎样？** 报 `INVALID`（退出码 5，提示“新建版本必须有明确目标：--description \"目标/范围/验收口径\"…”），不会创建版本。按“目标（一句话价值）/ 范围 / 验收口径”补齐后重试即可；`--description` 无论默认格式还是自定义格式都必填。
- **`milestone create` 缺字段会怎样？** 缺 `--description`（预期达成什么结果与范围）或 `--deliverable`（可验收的预期交付物）报 `INVALID` 拦截；缺 `--criteria`（验收标准）只软警告、不拦截，但建议填写，因为三者是里程碑版本文档的预期目标。
- **创建时写的 `description` 和版本说明是什么关系？** `description` 是创建时的**预期目标**（版本：目标/范围/验收口径；里程碑：预期结果与范围 + 交付物 + 验收标准），版本说明 / 里程碑版本文档是交付后对照它写下的**实际结果**。未写版本文档时，进度页版本页头部「预期目标（版本说明对照）」与 `ptask version notes` 先展示这段预期目标；交付/发版时只对照预期目标写实际结果（已达成 / 未达成或偏差），不重新定义目标；目标确需调整时用 `version update` / `milestone update` 更新并说明原因。
- **为什么 `version create` 报编码非法？** 显式编码必须符合项目格式：默认是 `^v\d+\.\d+\.\d+$`（如 `v0.1.0`；两段式 `v1.0` 不符合默认格式）；自定义格式以项目 `versioning.pattern` 为准。
- **为什么 `version create` 要求显式编码？** 项目配置了自定义正则 `pattern`，ptask 无法推导下一个编号；显式传入合法编码即可。
- **`version note` 按什么写？任务还要写版本说明吗？** 按里程碑：`--milestone <M-xxxx>` 写该里程碑的版本文档 `docs/versions/${version}_M-xxxx.md`。任务不再写版本说明；任务交付用 `done --evidence ... --version ...` 留证。里程碑不存在报 `NOT_FOUND`；`default`（需求池）、未归属版本或不属于该版本的里程碑报 `INVALID`。
- **临时想法、临时需求或创意放哪里？怎么进当前版本？** 用 `ptask task create --title "..."` 放进需求池（缺省归 `default` 里程碑，显示名「需求池」，`versionCode=null` 不归属任何版本、永远不可删除；需求池条目不计入版本进度/版本清空）。版本迭代时从需求池**选择性认领**：`ptask task update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作可直接 `ptask task create --title "..." --milestone <M-xxxx>` 挂当前版本里程碑（见 §3.5）。
- **`version note` 之后版本说明没变？** 检查是否加了 `--no-sync`；随后运行 `ptask version compile <code>` 合并。若已有版本说明是人工定稿（无 `<!-- ptask:version-notes ... -->` 标记），ptask 会保留它，不自动覆盖。
- **`version compile` 没有改动版本说明？** 说明该文件是人工定稿；需要覆盖时加 `--force`，或把定稿内容写到 `--notes-file` 再用 `compile`/`release`。合并结果固定输出 `主要变更` / `使用与验证` / `注意事项` 三节。
- **发版后里程碑文档去哪了？** 在 `docs/versions/archive/<version>/`，附 `manifest.json`；活动目录只剩 `<version>.md`。用 `ptask version notes <version>` 可查看归档副本；恢复方式见 §5。
- **想改版本格式/文档目录/版本说明提示词？** 文档目录仍编辑 `docs/ptask/config.json` 的 `versioning`（见 §2）；改 `notesDir` / `archiveDir` 只影响后续读写位置，已生成文件不会自动搬迁。提示词改在 DSH 插件配置页「任务」→「提示词」中编辑并保存（或点「恢复默认」），保存后立即生效；提示词模板与写作标准见 [版本说明生成提示词](templates/version-notes-prompt.md)（v1.3），进度页不再显示提示词。
- **怎么改版本预期目标或里程碑目标？** 用 `ptask version update <版本> --description "..."` 修改版本预期目标（支持按“背景/现状/痛点/目标/范围/验收口径”分块书写，页面按块与列表展示）；用 `ptask milestone update <M-xxxx> --name "..." --description "..." --deliverable "..." --criteria "..."` 修改里程碑及目标，里程碑展开后可见；修改后说明原因并让进度页轮询刷新。
- **本轮仓库的实际版本文档在哪？** 见 `docs/versions/v0.1.0.md` 版本说明与 `docs/versions/v0.1.0_M-0031.md` 里程碑版本文档（本轮原任务级记录已合并进该里程碑文档并移除）。
- **会发布到 npm 吗？** `version release` 只做 ptask 版本生命周期与文档归档；npm 发布、部署上线是独立动作，需要明确授权，不由本流程自动执行。
- **`git push` 时要打什么标签？里程碑要打 git tag 吗？** 每次 push 代码都按当前 active 版本编码打 annotated tag（如 `v0.1.0`）并与分支一起推送；**不为里程碑打 git tag**——里程碑用台账内的 `M-xxxx` 内部编码和 `<版本号>-M<序号>` 显示标签即可，git tag 只标记版本快照（见 §5.1）。
