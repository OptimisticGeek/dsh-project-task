# 配置冲突审计与统一规则（历史）

> **历史文档（0.5.0 起失效）**：任务模式预设、授权档位、负责人策略（policy/权限/limits）与 SuperAgent 已随 0.5.0 移除，本文仅记录当时配置冲突的审计与取舍，不再代表现行能力或配置项。现行协作与写回规则见 [项目进度页与协作规则](PROJECT-LEADER.md)；现行项目配置见 README「数据与边界」。

本文件逐条说明第一版实现里互相重叠或矛盾的配置、错误所在以及统一后的唯一规则。当时有效配置只有任务模式的四个运行限制和档位的 12 项权限（现均已移除）；第一版曾有的 SuperAgent 编排及其配置已随 T-0497 移除。

> 历史说明：下表第 3、6、7、10、11、12 条中与 SuperAgent 相关的规则已不再生效，保留这些条目只为解释当初的设计取舍；当时任务模式只有单负责人和子代理。

| # | 原冲突 | 矛盾在哪里 | 正确规则与处理 |
|---|---|---|---|
| 1 | `stopAfter` 与 `waitAtCheckpoint`、`autoContinue` | `stopAfter=milestone` 已表示到里程碑停，但内置“自主规划里程碑/按结果自主推进”又设 `waitAtCheckpoint=false`（像要继续）；同时 `autoContinue=false` 又说不能自动续跑。三个键对同一时刻给不同指令。 | **删除 `waitAtCheckpoint`**。`stopAfter` 唯一决定工作段边界；`autoContinue=false` 到边界就停并等用户启动下一段；`true` 只在用户已明确启动的持续目标中，汇报后跨任务/里程碑边界继续。`stopAfter=goal` 永远在最终目标停，`autoContinue` 强制为 false。 |
| 2 | 两个内置档位默认值互相打架 | “自主规划里程碑”“按结果自主推进”曾用 `waitAtCheckpoint=false` + `autoContinue=false` 表达“先做后报但不续跑”，语义不自洽。 | 按上一条统一：这两个档位视为“到边界汇报后，可在用户已启动持续目标中继续”，默认 `autoContinue=true`；“照计划执行”“自选里程碑推进”默认 false，边界停下等用户。用户仍可在设置里覆盖项目限制。 |
| 3 | `maxParallelTasks` 与 `maxParallelMainSessions` | 两处都叫“并行上限”：前者说负责人自身 doing 任务数，后者说 SuperAgent 主会话数。用户同时看到两个数，不知道哪个限制自己；也可能一个为 5、另一个为 1 而互相矛盾。 | **统一为一个 `limits.maxParallel`（1–8），语义是负责人自己同时持有的 doing 任务数**。删除 `superAgent.maxParallelMainSessions` 与 `maxParallelTasks`；旧配置读入时把 `maxParallelTasks` 映射到 `maxParallel`。SuperAgent 已于 T-0497 整体移除，旧 `superAgent` 字段不再迁移，保存项目设置时清除。 |
| 4 | `maxRounds` 与 DSH 目标轮数 | 插件又定义“连续自主工作轮数”，而真正驱动 DSH 跨轮续跑的是内置目标及其轮数预算；两个上限不同会出现“策略说到轮数停，DSH 目标还继续”或反之。 | **删除插件 `maxRounds`**；连续自主轮数由 DSH 目标工具自身配置和报告。插件只保留 `maxAttempts` 控制同一问题的重复尝试。 |
| 5 | `milestones.order` 说“可以并行”与默认并行上限 1 | 权限看起来允许任意并行，而数值上限又说只能一个。 | 两键不是同层：**权限决定“能否自行安排并行”，`maxParallel` 是硬容量天花板，二者取更严格者**。权限标签已改为“决定先后与并行安排（受上限约束）”；默认档位只授予顺序权时上限仍有效。 |
| 6 | `superAgent.autoMerge=true` 与 `acceptance.task=ask` | 如果只要主代理报 ready 就自动合入集成分支，但任务验收还需用户确认，会在验收前把未批准的交付合进主干。 | **合并前提是 ptask 任务已经 `done` 且有证据**。`acceptance.task=ask` 时主代理只能请示用户，不能自己 done/ready；未 done 的 ready 只进入 `awaiting_merge`，不自动合并。合并是完成后的机械集成，不等于发布或最终用户验收。 |
| 7 | `autoMerge=true` 与 `autoMerge=false` 谁执行合并 | 旧实现 `collect` 自己调用 git merge；`autoMerge=false` 时又能显式 `--merge`，让人以为 ptask 是执行者。 | **git 一律由 Agent 执行，ptask 只登记**。`collect` 不合并，只在任务已 done 且报告 ready 时返回 `gitAction`；`autoMerge=false` 要等用户明确授权 Agent 合并，true 允许 Agent 对 done+ready 交付顺序合并，再用真实合并提交登记 merged。 |
| 8 | “权限/承诺不可越过”与 `acceptance.milestone=self`、`milestones.structure=self` | 旧标签写“确认里程碑并结束”与“删除里程碑”，未说明用户保留签收、固定里程碑不可删，读起来像任意档位都能越过固定边界。 | 固定边界优先：最终目标和用户保留的签收永远不能由负责人代替；用户明确固定的里程碑不能删。权限标签已改为“既定标准都满足且用户未保留签收时结束阶段里程碑”“在用户目标内调整，不删用户固定项”。 |
| 9 | 技能折叠的对象和安装状态的判定 | 第一版把每个 AI 助手当可折叠分组，还显示未安装助手；用户实际要的是**整个技能面板**折叠，且只显示用户已安装的助手。 | **整个技能面板一个展开/折叠按钮**；只渲染 `detected=true` 的 AI 助手；组内任一技能 `installed=true`（linked/copy/drift）即按用户已安装判定该组已安装；初始/安装后只要有任意已安装技能，整个面板自动折叠，用户可手动展开。未安装助手不渲染。 |
| 10 | 插件直接操作 git 与“由提示词驱动 Agent”冲突 | `worktree create/merge/cleanup` 与 `superagent collect` 内部直接运行 git，绕过 DSH 权限、操作不可见，Agent 也没有机会判断冲突。 | **移除所有 ptask 的 git 写操作**。Agent 读提示词后用 shell 执行 `git worktree add/merge/abort/remove/branch -d`；ptask 只做 `worktree record/mark-merged/cleanup-record` 与 `superagent collect --commit` 的记录校验。旧命令报错并提示改用 Agent。 |
| 11 | `onFailure` 缺少创建失败后的继续路径 | 可选只有“暂停/继续其他任务”，主会话/worktree 创建失败时当前任务无人接手。 | 增加第三选项 **`fallback-current`「回退到当前会话继续」**。仅创建失败可用，`ptask superagent fallback SA --reason` 校验该配置后把派工标为 `fallback_current` 释放名额，并指导当前协调主会话亲自接手完成；其他 onFailure 调用被拒。已有主代理执行后的 blocked/failed 仍按 pause/continue，不偷换执行者。 |
| 12 | 设置页重复行/跨线分页过长 | 相同类型逐项独占一行，六个限额+12 权限+SuperAgent 多项把页面拉得很长。 | 合并为紧凑网格：任务模式卡片首行档位+四限制并排；权限按五个组标题下 2–3 列排列；SuperAgent 三个开关同一行、失败动作单独一行；技能面板折叠后仅一行摘要。 |

兼容迁移：若从第一版草稿读取策略，`normalizeLimits` 把 `maxParallelTasks` 映射为 `maxParallel`、忽略重叠的 `waitAtCheckpoint` 与 `maxRounds`；旧策略里的 `superAgent` 字段（含 `maxParallelMainSessions`）已被忽略，`saveProjectDefault`/`saveTaskModeSettings` 保存项目设置时会清除该字段，避免历史配置继续误导。插件设置保存后只写规范键，不把旧键写回。
