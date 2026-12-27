# 进度页「图表」tab · demo 原型说明

> 状态：demo v1（2026-12-27 交付，**未定稿**）。迭代门禁：等老板逐条反馈后再调整；确认后才进入正式开发。
> 老板拍板（2026-12-27）：**新增图表 tab 与总览页图表化（v3 §6.8）统一口径与视觉语言**——共享状态色板、取消不计分母、风险口径、图例/值标/三重编码约定；图表原语做成共享组件、两处同源渲染。

## 访问与刷新

- demo 页：`http://127.0.0.1:4190/`（静态服务：`node tools/serve-prototype.mjs docs/prototype/charts-demo 4190`，只读、localhost）。
- 数据为快照（详情服务强制同源，demo 跨端口不能直连 API）：`node tools/refresh-charts-demo-snapshot.mjs [projectId] [port]` 从活体服务重新生成 `snapshot.json`（同时取 `/api/progress` 与 `/api/structure?target=overview` 合并）。
- 截图证据：`docs/assets/charts-demo/demo-v1.png`。

## 图卡清单（回答什么 · 用什么数据 · 意图与取舍）

| 图卡 | 回答的问题 | 数据来源 | 意图与取舍 |
|---|---|---|---|
| 任务状态分布环圈 | 存量盘子长什么样 | `counts`／tasks 派生 segment | 取消不计分母、图例单列；环圈空心不载数字（避免与大 % 重复，§6.8 G1 同源） |
| 阻塞与风险 | 现在要处理什么 | `awaitingDecision`（含 reviewOverdue）＋blocked＋stale | 全 0 时显示健康空态而非隐藏（不空白）；账龄/逾期 chip 常显 |
| 完成节奏折线 | 节奏加速还是停滞 | `tasks[].doneAt` 日桶累计 | 无计划完工期字段（`planned` 为布尔）→ 以节奏与停滞窗替代「计划 vs 实际」，页面顶部标注缺失维度；7/30/90 天切换 |
| 活动热力 | 何时密集/空窗 | `updatedAt`＋`doneAt` 按日聚合 | 周×星期网格；悬浮看单日计数；空窗可见即信息 |
| 里程碑完成度 | 哪些里程碑完成/在做/卡住/待验收 | `milestones[].progress`（兼容 `{done,total}` 与 `segments` 两形状）＋`awaitingAcceptance` | 8 条＋「其余见进度 tab」；待验收 amber chip |
| 模块残留分布 | 残留集中在哪个模块 | tasks×`milestoneName`×状态 segment（stacked） | 只画有残留的模块；条宽＝占最大模块比例（相对量，值标给绝对数） |
| 负责人分布 | 谁在持有工作 | `tasks[].holder`（含未指派） | 本项目近单一维度，保留以校验图型（页面标注） |
| 阶段完成度 | 里程碑内阶段推进到哪 | `/api/structure` 的 `stages[].progress` | 进度 API 不含阶段数组 → 合并结构快照（页面标注） |

## 边界与承诺

- **不修改 `/progress` 现有内容与功能**：demo 为独立原型页；正式开发时「图表」作为 /progress 新增 view（tab），只增不改，基线单列框架与现有五 tab 不动。
- 正式开发按拍板：图表原语与 §6.8 总览图表共享组件与口径；demo 的双列网格墙仅为评审图型的展示取舍，正式 tab 回归基线单列堆叠。
- demo 阶段交互仅：时间范围切换（节奏/热力）＋里程碑「其余」提示；下钻（点里程碑筛模块/风险）、图例过滤等留待确认后迭代。
- 自验修复记录：快照任务数组引用（`snap.tasks`→`snap.progress.tasks`）；里程碑 progress 形状兼容。