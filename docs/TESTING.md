# 测试与验证策略

> 目的：按改动范围选测，证据一次做对、不重复；真实浏览器独立分层、不计入全量、非必要不用；全量（不含浏览器）只在必要节点。
> 配套命令：`npm run test:scope`（计划）、`npm run test:scope -- --run`（映射的非浏览器测试）、`npm run test:scope -- --browser`（显式运行关联浏览器层）、`npm run test:full`（全量 = 非浏览器全部用例，**不含真实浏览器**；仅必要节点）、`npm run test:browser`（浏览器层单独执行，按需）、`npm run test:all`（显式两者都跑，罕见）。
> 浏览器清单与取舍见 [BROWSER-TESTS.md](BROWSER-TESTS.md)。

## 1. 分级

| 级别 | 适用改动 | 必做验证 | 明确不做 |
|---|---|---|---|
| **T0 文档/文案** | README、SPEC、docs 正文、注释、台账等不改运行行为 | 文档链接/结构自查；`docs/versions/**` 改动跑 `ptask version lint`；`skills/**` 改动跑对应 skill 测试 | 不跑单测、不跑浏览器、不跑全量 |
| **T1 单点** | 一个模块、一个 CLI 动作、一个页面或一个测试文件的小改 | 直接映射的非浏览器测试（`test:scope --run`）；浏览器层默认不跑 | 不跑无关测试、不跑浏览器、不跑全量 |
| **T2 跨模块** | 影响两个及以上区域，或共享语义小改（service/model/codec/http/client/CLI 目录等） | 受影响非浏览器测试并集；仅当涉及真实渲染/交互且必要时，再显式跑关联浏览器文件 | 不默认浏览器、不默认全量 |
| **T3 大改** | 改动跨 ≥4 个区域或 ≥25 个文件，或契约/存储/格式级重构 | 先跑映射的非浏览器测试；确有必要时再显式跑关联浏览器文件（不计入全量）；集成阶段按需 | **不因 T3 自动跑全量**；不在每次编辑后重复全量；不省略发版前全量（不含浏览器） |

工具会列出 `映射非浏览器测试` 与 `关联浏览器用例（不计入全量、默认不跑）`。测试分层：T0 文档 → T1/T2/T3 非浏览器映射 → 浏览器层（显式、不计入全量）→ 全量（非浏览器，发版/里程碑验收/用户明确要求）。

## 2. 改动范围 → 测试映射

`tools/test-scope.mjs` 按下列区域自动计算；未匹配的文件会用测试文件对路径/文件名的引用扫描补测。

| 改动区域 | 至少运行（非浏览器，均位于 `test/`） | 关联浏览器层（仅 `--browser`） |
|---|---|---|
| `skills/**` | skills-manifest、skills-install、doc-rules | — |
| `docs/templates/**`、`docs/VERSIONING.md`、`docs/PM-OPERATIONS-HANDBOOK.md` | doc-rules、version-prompt-removed、skills-manifest | — |
| `docs/versions/**`、`lib/doc-lint.js` | `ptask version lint` + doc-lint、doc-rules、version-notes、version-notes-cli-draft、versioning | — |
| `templates/progress.{js,css,html}` | progress-view、progress-versions、progress-watch、progress-now-next、detail-server、http-host-half | browser-progress、browser-progress-versions、browser-progress-controls、browser-progress-scope、browser-pages-layout |
| `templates/detail.{js,css,html}` | detail-server、progress-view、http-host-half | browser-detail、browser-pages-layout |
| `locale/**` | client、plugin | browser-pages-layout、browser-detail |
| `client.js`、`lib/http.js`、`lib/progress*`、`lib/detail*` 等宿主 UI | client、plugin、http-host-half、progress-watch、usernames-settings、progress-view、progress-versions、detail-server | —（服务端投影/文案用单测；真实渲染改动见上两行模板） |
| `lib/cli/{catalog,main,new-help,args,output,removed,help}.mjs` | cli-command-contract、cli-startup-cost、cli-stderr-contract、retired-cli、standalone-cli | — |
| `lib/cli/org.mjs` | versioning、version-notes、version-notes-cli-draft、version-prompt-removed、version-domain、milestone-cli、doc-rules、doc-lint、release-idempotency、org、org-v2-core | — |
| `lib/version-notes.js`、`lib/versioning.js` | version-notes、version-notes-cli-draft、versioning、version-domain、version-flow-fixes、doc-rules、doc-lint、release-idempotency、progress-versions | — |
| `lib/cli/task.mjs`、`lib/cli/next-commands.mjs` | completion-cleanup、next-commands-status、done-evidence-gate、evidence-file、handoff、cli-stderr-contract | — |
| `lib/{service,model,context-ops,brief,closeout,derive,delivery-format,note-guard,...}.js` | completion-cleanup、model、versioning、index-migrate、done-evidence-gate、evidence-file、handoff、context-*、detail-server、closeout、reclaim-stale、history-prune | — |
| `lib/docs/**`、`lib/ledger/**`、`lib/index/**` | docs-codec、file-ledger、ledger-task-slim、index-build、index-sync、index-cli、index-migrate、hot-index、hot-set | — |
| `index.js`、`cordis.patch.yml`、`package.json` | cli-startup-cost、project-leader-mode、plugin、context-injection、http-host-half、cli-command-contract | — |
| `lib/cli/**`（其余）、`bin/**` | cli-command-contract、cli-startup-cost、cli-stderr-contract、standalone-cli、retired-cli | — |
| `test-support/browser.mjs`、`test-support/detail-helpers.mjs` | 按宿主映射 | 全部 6 个浏览器组 |
| `test-support/browser-scenarios/<场景>.mjs` | — | 只运行包含该场景的浏览器组 |
| `test/browser-*.test.mjs` | — | 该组本身（`--browser`） |
| 单个非浏览器 `test/*.test.mjs` 改动 | 该测试文件本身 | — |
| `tools/test-scope.mjs`、`tools/run-full-tests.mjs` | test-scope | — |
| 兜底 | 引用扫描命中的测试；仍无覆盖时先说明关联依据并选最接近的直接测试，不要默认全量或拉起浏览器，仍不确定就请示 | — |

## 3. 证据复用与范围不明

- **子代理只跑自己改动范围内的测试**，并把证据写进 ptask 任务 `doneEvidence`：命令、覆盖文件/范围、通过数、耗时、测试后工作树/提交状态。
- **主代理/集成者不重跑**子代理已经跑过、且之后对应文件未再变更的测试。先核对：① 证据覆盖哪些文件；② 这些文件测试后是否又被改动；③ 是否有跨域合并/冲突。都安全则引用证据。
- **必须重跑的只有**：测试后又被改动的文件；跨域合并/冲突触及的文件；证据缺失或失败；用户明确要求。
- **主代理只补集成缺口**：跨域契约、最终文档 lint、CLI 动作/帮助/契约、真实重载或手工冒烟；不重复子代理的单测。
- **不相关任务不得顺带跑其他测试或全量**；无法判断关联范围时先说明判断依据再决定，不要默认全量或拉起浏览器。
- **禁止**：每次小改后跑全量；在子代理已跑过、文件未变时重复同一测试；为了“刷新结果”重跑全量；为一条文案断言拉起真实浏览器。

### 3.1 发版前硬门槛（必须）

- **任何发版、发布、部署、对外交付之前，必须运行项目全量测试并全部通过。** 不得以“改动小”“只改文档”“子代理已测过”为由跳过。
- **全量 = `npm run test:full`**（**仅 108 个非浏览器测试文件**，4 worker 并行；当前约 2–3 分钟；**不包含 6 个真实浏览器组/53 个浏览器用例**）。全量只在**发版前、里程碑验收、用户明确要求**时执行一次；**全量启动前先冻结改动**，跑完后再改就作废。
- **真实浏览器测试不计入全量**：浏览器层（`npm run test:browser` 或 `test:scope -- --browser`）单独执行、单独记录，只有改动涉及真实渲染/交互等且确有必要时才跑；它不是发版前全量的默认组成部分。若发版包含 UI 渲染/交互改动或用户明确要求，可另行运行关联浏览器组并单独写进证据（不计入全量通过数）。
- 全量失败修复后必须重新全量通过才能发版；环境无法全量时明确报告阻塞并请示，不得假设通过或先发后补。
- 发版证据写清：全量命令、通过/失败数、执行时间、对应版本/提交；全量通过不等于自动获得发布授权。

## 4. 工具与命令

```powershell
npm run test:scope                  # 只读：改动 → 等级 + 非浏览器映射 + 关联浏览器组（默认不跑）
npm run test:scope -- --run         # 只跑映射的非浏览器测试；docs/versions 改动先跑 version lint
npm run test:scope -- --browser     # 显式只跑关联浏览器组（串行）；仅真实渲染/交互必要时
npm run test:full                   # 全量：仅 108 个非浏览器文件（并行，约 2–3 分钟；不含浏览器；仅必要节点）
npm run test:browser                # 仅 6 个真实浏览器组（串行，约 6–7 分钟；按需单独执行，不计入全量）
npm run test:all                    # 显式两者都跑（非浏览器全量 + 浏览器层；罕见）
node tools/test-scope.mjs --full    # 显式全量（等价 npm run test:full；仅必要节点）
node tools/test-scope.mjs --json    # 机读计划（tests + browserTests）
```

- 工具只看当前 git 工作区（已暂存 + 未暂存 + 未跟踪）；提交后请基于分支 diff 或手工给出文件清单。
- `test:full` 只跑非浏览器组（按 `PTASK_TEST_JOBS`，默认 4 并行）；浏览器组由 `test:browser` 单独按文件串行，避免无头浏览器与本机端口/服务争用。
- 环境没有 Chromium 系浏览器时浏览器用例自动 skip；真实浏览器层在无浏览器环境不阻塞非浏览器验证。

## 5. 真实浏览器层规则

- **只有真实浏览器行为是验证必需时才使用真实浏览器**：真实渲染结果/计算样式/CSS 级联/主题与媒体查询、响应式布局/溢出/截断、滚动与定位、图表或时间轴几何；真实用户交互（点击、键盘、焦点、输入、原生控件、页面跳转、URL 状态、轮询刷新、本地存储）；真实运行时的安全行为（脚本不执行、XSS 仅文本、iframe/CSP）。
- **反例（不要用真实浏览器）**：服务端 API/投影/数据计算/排序过滤/CLI 输出/文件台账/文档规则/版本说明/纯函数；模板文案、静态链接、i18n key 等用静态断言；不依赖布局与事件的一段 DOM 文本/数量断言优先服务端投影或纯函数测试；只为“页面能打开”的重复冒烟；一个断言一个浏览器文件。
- **编写规则**：一个浏览器文件承载一组相关场景（场景实现放 `test-support/browser-scenarios/`，由 `test/browser-*.test.mjs` 组入口导入），复用 fixture；只断言浏览器独有行为，数据/排序/过滤下沉到非浏览器测试；回归用例应能证明旧实现会失败；浏览器层文件必须以 `browser-` 开头，日常不默认运行。
- **执行规则**：日常不默认跑浏览器层；浏览器用例不计入全量测试；只在真实渲染/交互/浏览器行为确有必要时，显式运行与改动关联的浏览器组（`test:scope --browser` 或 `test:browser`）；全量（不含浏览器）只在发版、里程碑验收、用户明确要求时运行；运行记录文件数与耗时。目标：日常映射测试数秒到 2 分钟内、全量（非浏览器）约 2–3 分钟、单组浏览器尽量 < 60 秒（超出需说明原因）。
- **范围不明时**：先说明关联判断依据再选最窄测试；仍无法判断就请示用户，不默认全量或拉起浏览器。

## 6. 本轮示例（v0.5.1）

- 浏览器脚本盘点与精简见 [BROWSER-TESTS.md](BROWSER-TESTS.md)：30 个含真实浏览器的测试文件合并为 6 个浏览器组；老板指令（BOSS-INBOX）投影改为非浏览器测试；82 行分页浏览器用例按取舍删除，其队列上限/展开由 `browser-progress` 组的 limits 场景覆盖。
- 实测：全量 `npm run test:full` 只跑 108 个非浏览器文件、约 2–3 分钟（不含浏览器）；6 个浏览器组（53 个用例）由 `test:browser` / `test:scope -- --browser` 单独执行、默认不跑。日常 `test:scope --run` 只跑映射的非浏览器测试（通常数秒到 1 分钟）。
