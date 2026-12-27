# 敏捷流程与工具进度度量 · 联网调研笔记（demo v2 依据）

> 调研时间：2026-12-27（本会话内真实抓取，全部链接当日验证 200；404 的候选 slug 已剔除）。
> **外部工具的做法只作参考**：下列条目描述的是外部工具/框架的公开做法，**不代表本插件已具备的能力**；本 demo 只借用其「回答什么问题」的思路，图表实现与数据口径以本插件真实字段为准。
> 口径与视觉沿用已拍板决策：共享色板、取消不计分母、风险口径、三重编码、图表原语与总览页 §6.8 同源。

## 一、流程与仪式（节奏与产出）

| 来源 | 要点（与服务端抓取原文核对） |
|---|---|
| [Scrum Guide 2020](https://scrumguides.org/scrum-guide.html) | 事件：Sprint、Sprint Planning、Daily Scrum、Sprint Review、Sprint Retrospective；产物：Product Backlog、Sprint Backlog、Increment。迭代内「剩余工作随时间收敛」是燃尽图的概念基础。 |
| [Atlassian · What is Scrum](https://www.atlassian.com/agile/scrum) | 仪式与产物综述；文内相关条目含 Velocity in Scrum、Burn up chart、Sprint backlog，并在工具关联中列「Burndown charts with Jira」（Jira 燃尽的入口级引用）。 |
| [Atlassian · What is Kanban](https://www.atlassian.com/agile/kanban) | 原文核对：「setting WIP limits, standardizing workflows, and using metrics like cycle time and cumulative flow diagrams」「Track cycle time, flow, and blocked work with charts」——WIP 限制、周期时间、累积流图、阻塞工作可视化是 Kanban 度量核心。 |

## 二、工具提供的进度视图与指标（重点：如何回答「进度是否可控、能否按期交付」）

| 工具 | 已验证的视图/指标 | 来源 | 回答的问题 |
|---|---|---|---|
| Azure DevOps | widget 目录含：Burndown、Burnup、Cumulative Flow Diagram (Team)、Cycle Time、Lead Time、Sprint Burndown、Sprint Capacity、Sprint Overview、Velocity | [learn.microsoft.com widget-catalog](https://learn.microsoft.com/en-us/azure/devops/report/dashboards/widget-catalog)（200，widget 名单已抓取） | 燃尽/燃起＝迭代内剩余是否收敛；CFD＝流动与 WIP 是否健康；Velocity/Sprint Capacity＝承诺与产能是否匹配；Cycle/Lead Time＝流动效率 |
| Jira | 燃尽图/报告为其 Scrum 实践核心视图（入口级引用：Atlassian Scrum 文内「Burndown charts with Jira」及 Burn up chart 等相关条目） | [Atlassian · What is Scrum](https://www.atlassian.com/agile/scrum) | 同上：剩余 vs 时间、承诺 vs 实际 |
| Linear | 文档含 Insights、Dashboards 专节与 Cycles（迭代）/Updates/Pulse 结构；具体指标项为客户端渲染、服务端抓取不可得，**不引用未验证细节** | [Insights](https://linear.app/docs/insights) · [Dashboards](https://linear.app/docs/dashboards) · [Docs 导航](https://linear.app/docs) | 迭代健康与项目进展的仪表盘视角 |
| Trello | 官方帮助入口未检索到内建迭代类度量视图（无 burndown/CFD 类内建指标）；**不作本 demo 设计来源** | [help.trello.com](https://help.trello.com/) | — |

## 三、映射到本插件数据（可得性核对）

| 调研维度 | 本插件可得字段 | demo 处理 |
|---|---|---|
| 迭代燃尽/燃起 | 无 sprint 概念、无计划完工期（`milestones[].planned` 为布尔）；有 `tasks[].createdAt/doneAt` 与里程碑 `createdAt/updatedAt` | 以**里程碑为迭代代理**：燃起（承诺 vs 完成 vs 剩余）＋里程碑窗内燃尽；**理想燃尽线缺失**（无计划完工期）页面显式标注 |
| 累积流图 CFD / WIP | **无任务状态流转历史**（progress API 无 transition history） | CFD 以「数据缺失·待埋点」占位卡呈现（列明埋点需求），**不用假数据凑**；WIP 以当前 doing+blocked 计数＋模块残留 stacked 替代 |
| 周期/前置时间 | 同上缺流转时间戳 | 阻塞账龄以 `lastActivityAt` 近似（标注近似口径）；cycle/lead time 标注缺失 |
| 承诺 vs 实际 | `createdAt`（承诺进入）vs `doneAt`（完成） | 燃起双线＋周吞吐柱（周完成 vs 周新增） |
| 状态与阶段流转 | 阶段维度在 `/api/structure`（`stages[].progress`）；流转历史缺失 | 阶段完成度图保留；流转时间线标注缺失 |
| 里程碑与关键节点 | `milestones[].progress/awaitingAcceptance/order/updatedAt` | 里程碑子弹条＋待验收 chip；关键节点时间线受限于无阶段日期，标注 |
| 负责人/模块分布 | `tasks[].holder/milestoneName` | 保留（本项目负责人近单一维度，标注） |
| 阻塞与风险 | `awaitingDecision/reviewOverdue/blocked/stale/reason` | 风险列表＋阻塞账龄条 |
| 进度趋势 | `doneAt/updatedAt` 日桶 | 燃起剩余曲线＋活动热力 |

## 四、结论

外部工具的共同答法＝「**剩余 vs 时间**（燃尽）＋**承诺 vs 实际**（燃起/velocity）＋**流动健康**（CFD/WIP/cycle time）＋**风险可见**（blocked/aging）」。本 demo v2 按此四组重排信息架构；其中 CFD 与 cycle/lead time 因缺流转历史以缺失标注＋埋点需求呈现，不造假数据。