# 评估报告：任务模式工具 schema 占比与后续启动优化（历史）

> **历史评估（0.5.0 前）**：本文只记录 2026-12-30 对当时任务模式会话的启动成本评估，作为历史依据保留；任务模式预设、授权档位、负责人策略（policy/limits）与任务模式设置已随 0.5.0 移除，当前协作方式见 [项目进度页与协作规则](PROJECT-LEADER.md)。文中“任务模式”“10 命令/35 动作”等均为当时口径。

> 对应台账：T-0454（预设工具 schema 占比与裁剪评估）、T-0455（`ptask resume` / inbox 限流 / AGENTS 防护评估）。
> 性质：**仅评估，不裁剪任何工具、不修改能力、不实施优化**。日期：2026-12-30。
> 口径：工具 schema 按实际会话 `request/header` 中发给模型的 tools JSON 的 UTF-8 字节实测；token 数仅按 4 字符/token 粗估（未用模型 tokenizer 精确计数），首步实际 prompt token 取自会话 `usage`（input + cacheRead）。

## 1. T-0454：任务模式工具 schema 占比

### 实测对象

- 数据来源：本机一个真实 **task-mode** 会话（当前项目，agentPreset=task-mode）的会话日志 `session.v4.jsonl.zstd` 中 `request/header` 的 `tools` 数组（会话启动于移除 ptask MCP 之前）。
- 数量：**60 个工具，tools schema 合计 47,824 B（46,358 字符）**；同请求 system 文本 22,454 B；静态前缀（system + tools）70,278 B。**工具 schema 占静态前缀 68.0%**。
- 首步 usage：prompt = inputTokens 2,279 + cacheReadTokens 17,280 = **19,559 tokens**；按 4 字符/token 粗估 tools ≈ 11,590 tokens，约占首步 prompt **59%**（随对话增长，占比会被历史消息稀释，但每请求固定占用约 12k tokens 量级）。

### 主要占用（按字节，占比为占全部 60 个工具 schema 的比例）

| 组/工具 | 字节 | 占比 |
|---|---:|---:|
| `pwsh` | 3,507 | 7.3% |
| `schedule_*`（create/edit/list/view，4 个） | 4,719 | 9.9% |
| `subagent/协作`（subagent、subagent_fork、send_message、wait_agent、list_agents、list_subagent_models） | 5,476 | 11.5% |
| `job_*`（3 个） | 1,153 | 2.4% |
| `present` | 1,006 | 2.1% |
| `ask_user_question` | 1,419 | 3.0% |
| `todo_write` | 858 | 1.8% |
| `terminal_*`（6 个） | 2,694 | 5.6% |
| `team_task_*`（4 个） | 2,862 | 6.0% |
| `fs`（read/write/edit/apply_patch/glob/grep/read_image） | 5,454 | 11.4% |
| `goal`（create/get/update） | 1,731 | 3.6% |
| `skill` | 332 | 0.7% |
| `worktree`（enter/exit） | 1,113 | 2.3% |
| 外部 MCP `codegraph`（8 个） | 6,514 | 13.6% |
| ptask MCP（6 个；本次 v0.5.0 已移除） | 6,456 | 13.5% |
| 其余（MCP 资源/列表等） | 2,530 | 5.3% |

最大的单个工具：`pwsh` 3,507 B、`schedule_create` 2,590 B、`subagent` 1,863 B（ptask MCP 的 `task` 2,039 B 已随 v0.5.0 移除）。

### 已实现的节省（v0.5.0）

- 移除 ptask MCP：**6 个工具 schema 减少 6,456 B（占原 tools 的 13.5%）**，并删除 549 B 的 MCP instructions；同会话预计变为 54 工具 / 41,368 B（按原 header 扣除；未重新开新会话实测）。这是当前最大且已落地的单项节省。

### 裁剪评估与结论

- 任务模式可裁剪的显式工具：`schedule_*` 4,719 B、`present` 1,006 B、`subagent_fork` 1,321 B、`job_*` 1,153 B；四项全删约 8,199 B，相当于移除 ptask MCP 后再省约 **19.8%** 的工具 schema（粗估约 2k tokens/请求），但会失去定时任务、展示交付物、分叉子代理与后台作业能力。
- 更大头的是 DSH 基础工具（pwsh/terminal/team_task/worktree/fs）、外部 MCP（codegraph 6,514 B）等，非任务模式预设专属；拆“轻量任务预设”会改变默认能力并增加维护面。
- **结论：不建议现在裁剪工具。** 保持完整工具能力；若未来启动预算收紧，优先评估 `schedule_*` + `present`（合计 5,725 B，约移除 ptask MCP 后再省 13.8%）这样影响较小的非核心工具，且必须先经用户单独确认；不纳入本次行为变更。

## 2. T-0455：后续启动优化

| 对象 | 现状实测 | 评估 | 建议 |
|---|---|---|---|
| `ptask resume --json` | 当时 10 命令/35 动作中没有 `resume`（0.5.0 重构后不存在；现行为 10 命令/36 动作，含只读 `version lint`，仍无 `resume`） | 原评估对象已失效；无实现/优化对象 | 不实施；从待办中关闭该子项 |
| inbox 历史增长 | `docs/ptask/BOSS-INBOX.md` 23 B、1 条（已完成）；`ptask inbox list` 输出 212 B / 159 字符；当前无 `--unread`/`--limit` 参数 | 当前成本可忽略；条目随老板指令线性增长，才会逐渐变大 | 暂不实现；若历史超过约 20–50 条再考虑 opt-in `--unread`/`--limit`，需另立任务 |
| AGENTS/CLAUDE 指令上限 | 仓库根无 `AGENTS.md`/`CLAUDE.md`；DSH `agent-instructions` 的 `maxBytes: 65536` 是截断预算（按指令链截断/省略并显示截断提示；用户全局+项目两条链最坏可达约 2× 预算），不是失败门槛 | 当前消耗 0，风险仅为将来新增指令文件时被截断；新 skill 不进入 AGENTS 链（空闲仅 41 字 description，命中才加载正文） | 暂无动作；未来若加 AGENTS 文件，保持精炼并控制在预算内 |
| 启动清单/状态输出 | `ptask status` 当前输出 571 B / 368 字符；`ptask inbox list` 212 B | 已足够精简；v0.5.0 移除 MCP 后（任务模式随后也退场）会话不再承担 ptask MCP 的 schema/instructions | 不再做额外启动优化；现有收益（MCP 退场）已足够 |

**结论**：T-0455 三项中 `ptask resume` 已不存在；inbox 限流与 AGENTS 防护目前是低收益/潜在风险项，均不值得现在改代码。MCP 移除已经提供主要启动收益（工具 schema −6,456 B、instructions −549 B）；本次评估不实施任何 CLI/DSH 改动。

## 3. 复现/证据

- T-0454：解析本机 `C:\Users\79127\.dsh\sessions\--D-79127-Documents-project-plugins-dsh-plugins-dsh-project-todo--\session-bfda...\session.v4.jsonl.zstd` 的 `request/header` tools 按字节统计；首步 `assistant/message` 的 usage 为 prompt 19,559 tokens。会话启动时 ptask MCP 尚未移除，故 ptask MCP 6 工具按扣除计。
- T-0455：`docs/ptask/BOSS-INBOX.md` 文件大小、`ptask inbox list` / `ptask status` 输出字节；仓库根 `AGENTS.md` 不存在；`agent-instructions` 源码确认 `maxBytes` 为截断预算（dsh-agent-instructions `render.ts`/`files.ts`）。`lib/cli/catalog.mjs` 无 `resume` 命令。
- 本报告仅记录评估结论，不包含工具裁剪或启动优化代码改动；后续若要实施，需另行确认范围与验收。
