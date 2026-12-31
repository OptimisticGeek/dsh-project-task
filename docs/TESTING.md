# 测试与验证策略

> 目的：按改动范围决定验证强度，证据一次做对、不重复。测试是为了给出可信证据，不是每次改动的仪式。
> 配套工具：`npm run test:scope`（只输出计划）、`npm run test:scope:run`（只跑映射测试）、`node tools/test-scope.mjs --full`（T3 集成或发版前显式全量一次）。
> 全量运行器 `npm run test:full`（`tools/run-full-tests.mjs`）分两段：113 个非浏览器测试文件按 4 个 worker 并行（`PTASK_TEST_JOBS` 可调），24 个 `browser-*` 真实浏览器测试文件保持串行；覆盖与 `node --test` 相同的全部 137 个测试文件，只是把可并行的部分并行，浏览器用例不并行以免争用本机端口与无头浏览器资源。

## 1. 分级

| 级别 | 适用改动 | 必做验证 | 明确不做 |
|---|---|---|---|
| **T0 文档/文案** | README、SPEC、docs 正文、注释、docs/ptask 台账等不改行为 | 文档链接/结构自查；`docs/versions/**` 改动跑 `ptask version lint`；`skills/**` 改动跑对应 skill 测试 | 不跑单测、不跑全量 |
| **T1 单点** | 一个模块、一个 CLI 动作、一个页面或一个测试文件的小改 | 直接映射的测试文件（见 §2 与 `test:scope` 输出） | 不跑无关测试、不跑全量 |
| **T2 跨模块** | 影响两个及以上区域，或共享语义小改（service/model/codec/http/client/CLI 目录等） | 受影响测试的并集（`test:scope` 输出的映射集） | 不默认全量；只有发现覆盖缺口才升级 |
| **T3 大改** | 改动跨 ≥4 个区域或 ≥25 个文件，或契约/存储/格式级重构 | 集成/验收阶段**全量一次**（`npm run test:full`）；失败再定位 | 不在每次编辑后重复全量；子代理已覆盖的分域测试不再重跑 |

## 2. 改动范围 → 测试映射

`tools/test-scope.mjs` 按下列区域自动计算；未能静态匹配的文件会再用测试文件中对路径/文件名的引用来补。

| 改动区域 | 至少运行（测试文件，均位于 `test/`） |
|---|---|
| `skills/**` | skills-manifest、skills-install、doc-rules |
| `docs/templates/**`、`docs/VERSIONING.md`、`docs/PM-OPERATIONS-HANDBOOK.md` | doc-rules、version-prompt-removed、skills-manifest |
| `docs/versions/**`、`lib/doc-lint.js` | `ptask version lint` + doc-lint、doc-rules、version-notes、version-notes-cli-draft、versioning |
| `lib/cli/{catalog,main,new-help,args,output,removed,help}.mjs` | cli-command-contract、cli-startup-cost、cli-stderr-contract、retired-cli、standalone-cli |
| `lib/cli/org.mjs` | versioning、version-notes、version-notes-cli-draft、version-prompt-removed、version-domain、milestone-cli、doc-rules、doc-lint、release-idempotency、org、org-v2-core |
| `lib/version-notes.js`、`lib/versioning.js` | version-notes、version-notes-cli-draft、versioning、version-domain、version-flow-fixes、doc-rules、doc-lint、release-idempotency、progress-versions |
| `lib/cli/task.mjs`、`lib/cli/next-commands.mjs` | completion-cleanup、next-commands-status、done-evidence-gate、evidence-file、handoff、cli-stderr-contract |
| `lib/{service,model,context-ops,brief,closeout,derive,delivery-format,note-guard,...}.js` | completion-cleanup、model、versioning、index-migrate、done-evidence-gate、evidence-file、handoff、context-*、detail-server、closeout、reclaim-stale、history-prune |
| `lib/docs/**`、`lib/ledger/**`、`lib/index/**` | docs-codec、file-ledger、ledger-task-slim、index-build、index-sync、index-cli、index-migrate、hot-index、hot-set |
| `client.js`、`lib/http.js`、`templates/**`、`locale/**`、`lib/{progress,detail,view,...}.js` | client、plugin、http-host-half、progress-watch、usernames-settings、progress-view、progress-versions、detail-server、i18n-pages |
| `index.js`、`cordis.patch.yml`、`package.json` | cli-startup-cost、project-leader-mode、plugin、context-injection、http-host-half、cli-command-contract |
| `lib/cli/**`（其余）、`bin/**` | cli-command-contract、cli-startup-cost、cli-stderr-contract、standalone-cli、retired-cli |
| `presets/**`、`test-support/**` | project-leader-mode、cli-startup-cost、standalone-cli、cli-command-contract |
| `tools/test-scope.mjs` | test-scope |
| 单个 `test/*.test.mjs` 改动 | 该测试文件本身 |
| 兜底 | 引用扫描命中的测试；仍无覆盖时跑 `npm test`（基线冒烟，20+ 用例）；不要默认全量 |

## 3. 证据复用（子代理 / 主代理）

- **子代理**只跑自己改动范围对应的测试，把证据写进 ptask 任务 `doneEvidence`：测试命令、覆盖文件/范围、通过数、测试后工作树/提交状态。
- **主代理/集成者默认不重跑**子代理已经跑过、且之后对应文件未再变更的测试。先核对三件事：① 证据覆盖了哪些文件；② 这些文件在测试后是否又被改动；③ 是否有跨域合并/冲突。都安全则直接引用证据。
- **必须重跑的只有**：测试后又被改动的文件；跨域合并/冲突触及的文件；证据缺失或失败；用户明确要求。
- **主代理只补集成缺口**：跨域契约、最终文档 `version lint`、CLI 动作数/帮助/契约、真实重载或手工冒烟；不重复子代理的单测。
- **全量用于 T3 集成/验收以及任何发版前**；日常集成如果分域证据已覆盖且核对通过，可以引用证据并明确写“未跑全量，依据分域证据”，但**发版前必须全量测试通过**（见 §3.1），不能用分域证据替代。
- **全量启动前先冻结改动**：全量只对最终文件状态有效；启动后若又改了代码/文档/样式，旧全量作废，只重跑受影响域并重新跑一次最终全量。开发期用 `npm run test:fast` 或 `test:scope:run`，避免在修 bug 过程中反复跑 8–9 分钟的全量。
- **禁止**：每次小改后跑 `npm run test:full`；在子代理已跑过、文件未变时重复同一测试；为了“刷新结果”重跑全量。

### 3.1 发版前硬门槛（必须）

- **任何发版、发布、部署、对外交付之前，必须运行项目全量测试并全部通过。** 不得以“改动小”“只改文档”“子代理已测过”为由跳过。
- “全量”= `npm run test:full` 或项目声明的完整测试；没有自动化全量测试时执行完整验证清单（构建/类型检查/手工冒烟/验收项）并逐项记录。
- 发版证据写清：全量命令、通过/失败数、执行时间、对应版本/提交；全量失败修复后必须重新全量通过才能发版。
- 环境无法执行全量时：明确报告阻塞并请示用户，不得假设通过或先发后补；全量通过不等于自动获得发布授权。
- 外部宿主/其他项目使用 `ptask-workflow` skill 时同样适用：细则见 `skills/ptask-workflow/references/testing.md`。

## 4. 工具与命令

```powershell
npm run test:scope        # 只读：改动 → 等级 + 映射测试 + 建议
npm run test:scope:run    # 只跑映射测试；docs/versions 改动先跑 version lint；不自动全量
node tools/test-scope.mjs --full   # T3 集成或发版前显式跑一次 npm run test:full
node tools/test-scope.mjs --json   # 机读输出（可交给子代理）
npm run test:fast                  # 只跑非浏览器用例（并行；开发期快速回归）
npm run test:browser               # 只跑真实浏览器用例（串行）
```

- 工具只看当前 git 工作区（已暂存 + 未暂存 + 未跟踪）；提交后请基于分支 diff 或手工给出文件清单。
- T3 只表示“需要一次整体回归”，不强制每次自动全量；`--run` 仍只跑映射集，`--full` 才全量。

## 5. 本轮示例（v0.5.0 M-0054）

- 本轮跨域大改：子代理已按域测试并把命令/通过数写入各任务证据（如文档规则 59/59、台账 38/38 与 153/153、任务 md/compile 30 + 61、任务模式移除 20/20 + 31/31、progress/client 相关等）。
- D1 不重跑这些分域测试；只补集成缺口：`ptask version lint`、CLI 契约/注入/文档规则等未被同一改动覆盖的最终检查。
- 文档-only 的后续改动（A5 重写 v0.5.0 文档、C4 清理文档）只跑 `version lint` 与直接相关的文档测试，不触发全量。

## 6. 何时升级验证

- 发现映射集之外被破坏（例如跨模块断言失败）→ 扩大到 T2/T3，记录原因；
- 改动触及存储格式、CLI 契约、默认预设/插件装载、共享序列化 → 至少 T2；跨 ≥4 区域或 ≥25 文件 → T3，集成时全量一次；
- 发版前按版本文档 `version lint` 与**全量测试通过**双门槛核查；集成/验收阶段不默认全量，但发版前必须全量。
