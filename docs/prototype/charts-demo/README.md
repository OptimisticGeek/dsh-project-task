# 进度页「图表」tab · demo 原型说明

> 状态：demo v2（2026-12-27 交付，**未定稿**）。迭代门禁：等老板逐条反馈后再调整；确认后才进入正式开发。
> 老板拍板（2026-12-27）：**新增图表 tab 与总览页图表化（v3 §6.8）统一口径与视觉语言**——共享状态色板、取消不计分母、风险口径、图例/值标/三重编码约定；图表原语做成共享组件、两处同源渲染。
> v2 依据：联网调研（[RESEARCH.md](./RESEARCH.md)，全部来源链接当日验证；**外部工具做法只作参考，非本插件已具备能力**）。

## 访问与刷新

- demo 页：`http://127.0.0.1:4190/`（静态服务：`node tools/serve-prototype.mjs docs/prototype/charts-demo 4190`，只读、localhost）；快照已内联进 HTML，`file://` 打开亦可渲染。
- 数据为快照：`node tools/refresh-charts-demo-snapshot.mjs [projectId] [port]` 从活体服务重新生成并内联（同时取 `/api/progress` 与 `/api/structure?target=overview` 合并）。
- 截图证据：`docs/assets/charts-demo/demo-v2.png`（v1 见 `demo-v1.png`）。

## 信息架构（对标敏捷实践的四组问题）

| 组 | 回答的问题 | 对标来源（参考） |
|---|---|---|
| 迭代节奏 | 进度是否可控？ | Scrum 迭代剩余收敛；ADO Burndown/Burnup/Velocity |
| 流动与在制品 | 流动是否健康？ | Kanban WIP 限制/CFD/blocked 可视化；ADO CFD widget |
| 承诺与交付 | 能否按期交付？ | 燃起承诺 vs 完成；待验收信号 |
| 人与风险 | 谁在扛风险？ | Kanban blocked work 可视化；阻塞账龄 |

## 图卡清单（v2 · 回答什么 · 数据 · 图型理由）

| 图卡 | 回答的问题 | 数据来源 | 图型理由 |
|---|---|---|---|
| 燃起（承诺/完成/剩余） | 跟得上承诺吗？剩余收敛吗？ | `tasks[].createdAt/doneAt` 日桶累计 | 三线＋剩余面积：承诺与完成的剪刀差一眼可见；7/30/90 天切换 |
| 周吞吐（velocity 代理） | 吞吐稳定吗？ | `createdAt/doneAt` 周桶（近 8 周） | 分组柱状：周粒度承诺 vs 消化，波动可见；累计线看不出周波动 |
| 里程碑燃尽（迭代代理） | 迭代窗内剩余收敛吗？ | 该里程碑任务 `createdAt/doneAt/lastActivityAt` 窗内累计 | 选择器切换里程碑；**无计划完工期 → 理想燃尽线缺失，显式标注** |
| 活动热力 | 节奏连贯吗？空窗在哪？ | `updatedAt＋doneAt` 按日 | 周×星期网格：空窗/密集一眼可见；悬浮看单日计数 |
| CFD · 数据缺失占位 | 各状态存量随时间堆积？瓶颈？ | **无状态流转历史 → 不造假数据** | 占位卡列明埋点需求（from→to＋时间＋作者）与落地后可绘形态 |
| 模块 WIP／残留 stacked | 在制品/残留集中在哪？ | tasks×`milestoneName`×状态 | stacked 条：模块内状态构成；WIP chip＝doing+blocked 计数 |
| 阶段完成度 | 阶段推进到哪？ | `/api/structure` `stages[].progress` | 子弹条：阶段维度单一标量＋值标 |
| 任务状态分布环圈 | 存量盘子长什么样？ | `counts`／派生 segment | 环圈＋图例（§6.8 G1 同源；取消不计分母） |
| 里程碑完成度 | 哪些完成/在做/卡住/待验收？ | `milestones[].progress/awaitingAcceptance` | 子弹条＋待验收 chip |
| 承诺窗内交付摘要 | 最近窗内交付节奏？ | `doneAt/createdAt` 7/14/30 天窗 | 行式摘要：完成/新增/净＋「消化≥承诺」判定词 |
| 负责人分布 | 谁在持有工作？ | `tasks[].holder` | 横条；本项目近单一维度（标注） |
| 阻塞与风险 | 现在要处理什么？ | `awaitingDecision/reviewOverdue/blocked/stale` | 行式列表＋账龄；全 0 健康空态 |
| 阻塞账龄（近似） | 风险项卡了多久？ | blocked/stale 的 `lastActivityAt` 距今 | 横条排序：最老的卡最先看见；近似口径标注 |

## v1 → v2 变化（新增／替换／取舍）

- **新增**：燃起三线图、周吞吐柱状、里程碑燃尽选择器、CFD 缺失占位卡、承诺窗交付摘要、阻塞账龄条。
- **替换**：v1「完成节奏」累计线 → 燃起三线（剩余曲线吸收节奏信息）；热力与状态环/模块/阶段/负责人/风险保留。
- **取舍**：CFD 与 cycle/lead time 因缺流转历史**不画假数据**，以占位卡＋埋点需求呈现；理想燃尽线因无计划完工期缺失并标注；负责人图保留校验图型。

## 边界与承诺

- **不修改 `/progress` 现有内容与功能**：demo 为独立原型页；正式开发时「图表」作为 /progress 新增 view（tab），只增不改。
- 正式开发按拍板：图表原语与 §6.8 总览图表共享组件与口径；demo 双列网格墙仅为评审图型的展示取舍，正式 tab 回归基线单列堆叠。
- 交互：时间范围切换（燃起/热力）＋里程碑选择器；下钻、图例过滤留待确认后迭代。
- 可读性：图例/末端值标/悬浮 title/状态三重编码/role=img+aria-label；暗色模式；无绘制动画。