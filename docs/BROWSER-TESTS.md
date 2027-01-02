# 真实浏览器测试清单与取舍（BROWSER-TESTS）

> 何时读：新增、合并、删除或运行真实浏览器用例前；改进度页/详情页的渲染、样式、交互、轮询时。
> 规则见 [TESTING.md](TESTING.md) §5；一句话：**真实浏览器只在真实渲染/交互/浏览器行为是验证必需时才用，独立分层、默认不跑、不计入全量；按改动显式运行；全量（不含浏览器）只在发版/里程碑验收/用户要求时。**

## 1. 现状（v0.5.1 整理后）

- 浏览器层从 **30 个含真实浏览器的测试文件**（24 个 `browser-*.test.mjs` + 6 个混在非浏览器命名里的浏览器测试）合并为 **6 个组入口**（`test/browser-*.test.mjs`），共 54 个浏览器用例（v0.6.0 补齐分支视图场景）；场景实现集中在 `test-support/browser-scenarios/*.mjs`，组入口只负责导入，Node 测试发现只看到 6 个浏览器文件。
- 非浏览器命名里不再隐藏真实浏览器测试：`i18n-pages`、`milestone-status-derived`、`progress-decision-triage`、`progress-goal-steps`、`progress-milestone-task-list`、`progress-paging` 已并入浏览器组或改造为非浏览器测试；`tools/run-full-tests.mjs` 还会按“是否导入 `test-support/browser.mjs`”识别浏览器文件，防止以后混入并行非浏览器池。
- **真实浏览器测试不计入全量测试**：`npm run test:full` 只跑 108 个非浏览器文件（并行，约 2–3 分钟）；`npm run test:browser` 才跑 6 个浏览器组（串行，约 6–7 分钟），默认不运行；`npm run test:all` 是显式两者都跑（罕见）。
- 上轮全量（30 文件/56 用例）真实浏览器耗时约 434 秒；本次合并去重后可省 ~37 秒（删除 82 行分页 25 秒 + 老板指令改投影 12 秒），文件数 30 → 6。

## 2. 浏览器组与场景（保留：真实浏览器必需）

| 浏览器组 | 场景（`test-support/browser-scenarios/`） | 为什么必须真实浏览器 |
|---|---|---|
| `browser-progress` | `browser-progress`（实时驾驶舱/空项目）、`browser-progress-views`（六视角/键盘/URL 状态）、`browser-progress-redesign`（需求池隔离/驾驶舱/99% 取整）、`browser-progress-branches`（分支只读视图/交互/非仓库降级）、`browser-progress-observability`（24h 窗口/轮询刷新）、`browser-progress-burndown`（SVG 燃尽图几何）、`browser-progress-milestone-order`（堆叠条顺序/宽度）、`browser-progress-limits`（行数上限/展开）、`progress-goal-steps`（里程碑条状态） | 客户端 DOM 渲染、轮询/状态保持、图表与几何、响应式/键盘交互；这些逻辑在 `templates/progress.js` 客户端内，没有等价服务端投影 |
| `browser-progress-versions` | `browser-progress-versions`（版本页/说明安全渲染/草稿与定稿/加载错误态）、`browser-progress-version-cards`（横向 snap 滚动与卡片日期）、`browser-progress-version-milestone-layout`（里程碑排序/按钮几何/展开）、`progress-milestone-task-list`（任务列表排序/折叠）、`milestone-status-derived`（轮询派生状态） | 版本页真实 DOM/键盘/窄屏、滚动容器几何、安全渲染（`<script>` 不执行）、轮询 |
| `browser-progress-controls` | `browser-progress-blocked-waiting`、`browser-progress-decision-card`、`browser-progress-quick-reply-p3`、`browser-progress-write-controls`、`progress-decision-triage` | 真实点击/输入/写 BOSS-INBOX.md/解除阻塞、焦点与折叠交互、轮询后的徽标更新 |
| `browser-progress-scope` | `browser-progress-session-scope`、`browser-progress-fallback`、`browser-progress-next-version` | “仅当前会话”开关默认与手动过滤、轮询不覆盖显式选择、链接参数、客户端“接下来”版本过滤 |
| `browser-pages-layout` | `browser-progress-responsive`（11 视口几何）、`browser-theme-default`（计算样式/深色默认）、`i18n-pages`（en 界面文案） | 计算样式、视口/溢出/截断几何、媒体查询与 `prefers-color-scheme` |
| `browser-detail` | `browser-detail`（SPA 导航/历史/滚动恢复/错误卡）、`browser-detail-modules`（模块渲染/折叠/点击）、`browser-detail-states`（状态矩阵/对比度/打印/节流骨架）、`browser-detail-ux`（状态首屏/证据/关系/里程碑任务列表/语言） | 真实导航/滚动/折叠点击、计算对比度、print media、网络节流、布局几何 |

## 3. 已改造/删除（不再用真实浏览器）

| 原文件 | 处置 | 原因与替代覆盖 |
|---|---|---|
| `browser-progress-boss-inbox.test.mjs`（12.1s） | **改非浏览器** `test/progress-inbox-projection.test.mjs` | 它只断言 `/api/progress.bossInbox` 计数、R8 未读优先上限，以及一个已移除区块不渲染；前两项改用 `buildProgressView` 直接测（无 4 秒缓存、无浏览器），DOM 不存在用静态调用点检查（`renderBossInbox` 无调用方）。 |
| `progress-paging.test.mjs`（25.1s） | **删除** | 82 行分页夹具占 25 秒；其“5 行上限 + 更多/收起展开”由 `browser-progress-limits` 场景覆盖，“无旧分页控件”改为静态断言，“legacy view=progress”在其他进度场景覆盖。82 行规模渲染不再单独验证（队列是扁平截断列表，取舍为可接受）。 |
| `browser-progress-fallback`、`browser-progress-next-version`、`progress-goal-steps`、`progress-decision-triage`、`progress-milestone-task-list`、`i18n-pages`、`milestone-status-derived` | **并入浏览器组**（保留真实浏览器断言，不再作为独立脚本/不再混在非浏览器文件里） | 均为真实 DOM/交互/CSS 断言，不能安全下沉到投影测试；合并后文件数减少，执行时只按组显式运行。 |

## 4. 未改造但值得后续优化的点（本次取舍）

- `browser-detail-states` / `browser-progress-versions` / `browser-theme-default` 中的部分截图仍总是写入临时目录；无断言，后续可按 `PTASK_SCREENSHOT_DIR` 改为 opt-in（预计省 2–4 秒）。
- `browser-progress-versions`、`browser-detail-ux` 等仍有可下沉的 API 断言重复；进一步合并需要大改测试夹具，本次只做低风险分组，未删覆盖率。
- 轮询测试里的固定等待/缓存 4 秒仍偏慢；后续可加测试专用缓存环境变量并保留一条自然轮询用例，预计再省 10–20 秒。
- 客户端派生逻辑（燃尽图模型、24h 窗口、版本排序、接下来过滤、滚动几何）没有独立纯函数单测；若未来把这些函数从 `templates/progress.js` 抽出到 `lib/`，可进一步减少浏览器断言。本次未做重构，避免削弱覆盖。

## 5. 新增浏览器用例的规则（摘要）

- 先问：这条断言是否必须有真实渲染/计算样式/布局/真实交互/轮询/安全执行？否 → 写非浏览器测试（投影、纯函数、静态检查）。
- 一条浏览器文件承载一组相关场景并复用 fixture；场景放 `test-support/browser-scenarios/`，组入口 `test/browser-<domain>.test.mjs` 只导入场景。不要把每个小功能拆成独立 `browser-*.test.mjs`。
- 文件名必须 `browser-` 开头；导入 `test-support/browser.mjs` 的文件会被自动识别为浏览器层（不应混入普通测试文件）。
- 日常只跑 `test:scope --run`；浏览器层不计入全量，只在改动涉及真实渲染/交互且确有必要时 `--browser` 显式运行关联组；全量（不含浏览器）只在发版、里程碑验收、用户明确要求时。
- 无法判断是否真正需要浏览器或关联范围时，先说明依据再选最窄验证；仍不确定就请示用户。
