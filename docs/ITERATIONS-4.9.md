# 4.9.0 迭代：backlog 清零、实测优化与老板指令通道

> 分支 `feat/4.9-backlog-optimization` · 起点 `5ed3507`（main，4.8.0）· 2026-12-26
>
> 起点基线：全量 **233 tests / 232 pass / 1 fail**（git-refresh-monitor 时序 flake）。终点：**281 tests / 281 pass / 0 fail**（连续两次全量复跑通过）。
>
> 委托来源：老板长任务委托——①逐项完成台账未完成项；②围绕 UX/token/速度/质量/界面/功能完善度设计多方案并实测对比择优；③每轮实际运行验证；④老板指令通道头脑风暴与落地判断。期间老板不可达，分歧按默认原则（最小改动、可回滚、不破坏现有功能）自行决定并记录。

## 0. 结论摘要

- **14 项 blocked backlog（T-0314~T-0327）全部实现并自测通过**，另有 3 项验证中发现的测试 flake（T-0370/0371/0372）一并修复；里程碑 M-0018「ptask CLI 与 skill 使用体验迭代」全部完成（归档待老板同意）。
- **优化轮有实测数据**：批量建单 9.6×/输出 -88%；交接 4.2×（3 命令→1）；分支审计缓存 3151ms→300ms；提示词去重移入 ~1.1KB 重复规则；进度页阻塞行结构化投影经真实无头浏览器验证。
- **老板指令通道已落地最小版**（`BOSS-INBOX.md` + `ptask inbox`，检查点最高优先级响应）；UI 快捷操作经评估不实现（理由见 §4）。
- 全程未引入第三方依赖；ptask 仍不执行任何 git 写操作；UI 仍只读。

## 1. Backlog 任务（T-0314~T-0327）

每项：问题 → 方案 → 验证。完整实现细节见各提交。

| 任务 | 问题（实测/台账证据） | 方案与关键决策 | 验证 |
|---|---|---|---|
| T-0314 顶层 unblock/reopen 路由 | skill 教 `ptask unblock/reopen`，4.8.0 顶层报「未知命令」（实测复现） | TASK_SHORT 收敛到 schema.mjs 单一事实源，补 unblock/reopen/dep 路由；help/schema 同步；新增**从 skill 文档解析动词逐一探测**的契约测试 | cli-command-contract 4/4；全量回归 |
| T-0315 done 交付门禁 | `done --version` 可无证据成功（doneEvidence=null）；version.auto 曾误记旧 worktree hash（T-0421 事故） | 显式+自动证据均空→INVALID（`--allow-empty-evidence` 显式放行）；versionSource 输出+自动 hash ⚠；发布/部署标题启发式须显式 release tag（**决策：启发式保持过阻塞方向**——误伤 release 命令类任务标题时消息已解释规则，本迭代 T-0320 收口时实际命中一次，按指引用 dev 版本完成并记录） | done-evidence-gate 5/5；version.test 契约更新 |
| T-0316 分支登记+done 合并检查 | 166 任务 worktree 字段全空而仓库实际 14 工作树；39 个 doneBranch 任务 mergedInto 全空 | done 对已登记未合并分支拒绝：mark-merged 登记真实合并，或 `--awaiting-merge-owner`+`--merge-due` 显式登记等待；**SuperAgent 活动派工豁免**（合并义务归派工生命周期）；awaitingMerge 结构化落库+状态可见 | worktree-awaiting-merge 5/5；superagent 两套件对齐 |
| T-0317 外部会话身份 | 真实台账一周写操作 session 全空，锁定保护失效 | start/takeover/done/release 无会话时 stderr 显著警告（不门禁）；whoami sessionSource；**决策：外部工具自动注入不做未验证猜测**（本环境无 codex/claude 可实测），采用「明确手工设置」路径——tools.md 接入章节（bash/PowerShell 片段+每命令新 shell 注意事项） | session-identity-warning 2/2 |
| T-0318 context.goal 死胡同 | create --goal 被忽略、note goal INVALID，但简报总提示「补充 goal」、doctor 缺失率 100%（371/371） | 补写入入口（note goal/--clear、create --goal、update --goal）；nextStep 回退链（目标→进度→上游→描述→标题）；**doctor 去噪：未使用 goal=中性，仅已使用且活跃任务缺失才 warn** | context-goal 4/4 |
| T-0319 校验与原子性 | create --priority P9 静默成 P2（update 却报错）；update --status 可绕过后门；create --blocked-by 留孤儿 | priority 统一校验；update --status 仅留 open/cancelled（doing/done/blocked 指路专用动作）；blocked-by 入建单事务（整单原子）；**契约测试抓到 5 处 schema 漂移**（res/cause/timeline/list/backup）一并修复 | validation-atomicity 4/4 |
| T-0320 release 幂等 | 重复 release 嵌套「中断于…：中断于…」+重复 openLoops/历史 | 未占用→no-op 不写库；create 消息明确「已归属你（open）——开工 start」；milestone create 返回阶段编码；update --stage 输出旧→新 | release-idempotency 3/3 |
| T-0321 分支逾期审计 | 14 工作树/19 本地分支、3 个陈旧未合并分支、11 个残留工作树，status/doctor/closeout 无提醒 | lib/branch-audit.js 只读扫描（分类 已合并/补丁等价/未合并，落后+年龄分级，仅本地/脏升级红）；**决策：缓存优先集成**——worktree audit/doctor 运行并缓存，status/closeout 只读新鲜缓存（热路径不跑 git）；仓库指纹前后一致证明只读 | branch-audit 4/4；冷 3151ms/缓存 300ms |
| T-0322 提示词/skill 修订 | 提示词只精细规范 SuperAgent 合并，普通任务分支无检查点 | 新增 references/branch-hygiene.md（开工同步/登记/done 合并判据/停车挽救/收口审计）；提示词补分支检查点+发布显式版本+证据阶段；SKILL.md 收口分类（本轮/待外部/遗留） | 示例命令由 T-0316/0321 契约测试沙箱覆盖 |
| T-0323 单一事实源 | 提示词/skill/CLI 三处口径漂移，维护成本高 | 职责边界：schema 管语法、skill 管范式、提示词只留 DSH 专属+指针；**去重移入 ~1.1KB 重复规则（逐条核对/四类阻塞分类/daemon 细则/note 细则），移出项全部在新家钉住**；文档契约测试（6 个 skill 文档全部 ptask 示例须可路由+旗标在 schema） | doc-contract 2/2；project-leader-mode 3/3 |
| T-0324 批量建单 | 批量规划需逐条 create，无法引用未建任务 | create-batch：JSON/{tasks}/md 围栏块清单；key 临时引用+前向引用；整表校验后单事务；dry-run | create-batch 3/3；**实测 9.6×/输出 -88%** |
| T-0325 handoff 交接 | 换手需 release→start→note 手工串联，备注易漏 | handoff 一次落盘结构化交接（已做/下一步/等待谁），下一位简报逐字包含；**switch 组合命令评估后不实现**（跨人员所有权边界+与 release+start 重复+无实测场景，决策记入任务） | handoff 3/3；**实测 4.2×（3 命令→1）** |
| T-0326 证据文件 | doneEvidence 中位 ~414 字/最长 ~1060 字，内联受 shell 引号/编码影响 | --evidence-file（UTF-8 去 BOM、原样含换行、>50k 拒绝、与 --evidence 互斥、写前校验）；标准证据模板入 skill；**顺带修复 update --evidence 对已完成任务静默无效的既有缺口** | evidence-file 3/3 |
| T-0327 阻塞结构化 | blocked 原因一段长文本需人工分类（曾 21+ 项） | block 可选 --waiting-on client/boss/tech/other + --owner + --review-on；closeout/status 按等待对象分组+逾期标记；unblock 清除；旧任务兼容不回填；**进度页卡点行结构化投影（浏览器验证）** | block-structured 2/2 + browser 1/1 |

## 2. 验证中发现并修复的测试 flake（非产品回归）

| 任务 | 现象 | 根因（实测） | 修复 |
|---|---|---|---|
| T-0370 | git-branch-graph 测试 3 随机失败 | 同秒 cherry-pick 提交对象字节级相同（本机复现 2/5） | 固定 GIT_COMMITTER_DATE，哈希必然分叉 |
| T-0370 | git-refresh-monitor 满载失败 | 单次刷新实测 17.9s，25s 截止容不下两次 pass | 截止 120s/60s（行为断言不变） |
| T-0371 | daemon 并发测试清理 EBUSY | 常驻 worker 进程 CWD 在 stop 后短暂锁定目录 | cleanup 轮询 status+周期补发 stop |
| T-0372 | git-monitor 满载 status=null 假失败 | Windows 高负载 spawn 完全未启动（EAGAIN 类） | runCli 仅对「可证明未运行」重试 1 次（超时/信号杀不重试，防重复写） |

## 3. 优化轮实测数据（改动前后对比）

环境：Windows、Node v22.19.0（PATH；engines 声明 ≥24，SQLite 实验警告已由入口过滤）、本机真实仓库与临时夹具。方法：每项独立复跑脚本/测试，数据存 `.tmp-bench-results.json`（临时产物不提交）。

### 3.1 Token/上下文占用

| 项 | 改动前 | 改动后 | 说明 |
|---|---|---|---|
| 任务模式提示词前缀（每会话必注入） | 8368 字符（main） | 8658 字符（+290，+3.5%） | **诚实拆解**：T-0323 去重移出 ~1.1KB 重复规则（移入 skill 按需加载），T-0322 新增分支检查点/发布版本/收口分类 ~0.8KB 常注规则。净增来自新功能可见性，重复消除带来的是维护性与漂移防护（契约测试钉住） |
| skill 参考文档（仅调用时加载） | 26216 字符 | 33889 字符（+7673） | 新增 branch-hygiene/模板/交接/阻塞/inbox 文档；按需加载，不构成每请求成本 |
| 批量建单输出（10 任务） | 12002 字符（10 次 create 逐个回显） | 1407 字符（1 次 create-batch） | **-88%**；daemon run 批处理同量级（4.5 实测 -80ms/条） |
| show --json 的冗余 text 字段（~700 字符/次，-22%） | 含 text | **保留（评估后否决）** | text 非纯冗余：openLoops 条目仅 text 有（JSON 只给计数），删除造成信息损失；-22% 换不回完整性。需要循环文本的消费方本就用 text/full 模式 |
| 常用命令输出 | status 34 字符/ready 26/whoami 516/show 文本 712 | 不变（已紧凑） | 无进一步压缩空间，维持现状 |

### 3.2 响应速度

| 场景 | 改动前 | 改动后 | 加速 |
|---|---|---|---|
| 建 10 个任务（直跑模式） | 3700ms（10 次 spawn） | 387ms（1 次 spawn+单事务） | **9.6×** |
| 交接一个任务 | 1446ms（release+note loop+note progress 3 命令） | 345ms（handoff 1 命令） | **4.2×** |
| 分支审计（真实仓库） | 无此能力 | 冷 3151ms / 缓存命中 300ms | 缓存 **10.5×**；status/closeout 只读缓存（+~400ms 内） |
| 单条 CLI（守护进程复用） | 直跑 ~377-439ms | 常驻 ~258-331ms | 1.33-1.42×（4.5 实测，本轮复证） |

### 3.3 用户体验/输出质量（操作路径与反馈）

- **操作路径**：交接 3 命令→1；批量规划 N 命令→1（dry-run 可预览）；证据内联长文本→文件（`--evidence-file`+模板）；阻塞分类人工读长文本→结构化字段+分组视图。
- **反馈清晰度**：create 明示「已归属你（open）——开工 start」（不再被读成已开始）；release 重复操作 no-op 明示（不再嵌套进度）；done 自动 hash ⚠、awaiting-merge ⚠、无会话 ⚠、老板指令未读 ⚠ 均进输出；nextStep 不再死路（goal 缺失回退到描述/标题+note goal 建议）。
- **专业度/可审计**：结构化字段（blockMeta/handoff/awaitingMerge/versionSource/evidence 模板）让台账可机器消费；closeout 按等待对象分组+逾期标记；历史/状态全部带会话归属。

### 3.4 界面设计（进度页）

- **已落地（浏览器验证）**：卡点阻塞行从纯自由文本→「等待：客户/老板·决策/技术·依赖/其他」chip + 「复核 <日期>·已逾期」（逾期红色强调）+ 负责人入行 tooltip；旧数据无 chip 原样渲染（兼容）。新无头浏览器测试覆盖（zh-CN 渲染、展开、逾期样式）。
- **评估后未做（记录理由）**：①holder@会话短码上进度页（缺陷 D5）——老板已明确延后，维持；②awaiting-merge 在任务卡的呈现——done 任务分支状态已由分支审计/worktree status 覆盖，重复呈现增加噪音，列为后续候选；③UI 快捷操作写路径——见 §4。
- **布局/层级/可达性评估结论**：进度页现有「正在做→卡点→接下来→里程碑→近期完成」的动作优先层级与本轮结构化数据契合；阻塞行信息密度显著提升（等待对象一眼可见）。未做整体重设计——无实测支撑的大幅重构违反默认原则。

### 3.5 功能完善度（缺陷分析 D1-D10 对账）

| 项 | 状态 |
|---|---|
| D1 stderr 实验警告污染 | 4.8 已修（入口过滤），本轮复证 |
| D2 daemon 缓存旧代码 | 4.8 已修（codeStamp 警告），本轮多次实际命中并 restart 生效 |
| D3 读命令带写回收 | 4.8 已修（只读命令免清扫）；本轮 inbox 纳入只读集 |
| D4 在场证据无权威源 | 4.8 宿主存活登记已修；启发式回退保留 |
| D5 UI 无会话可见性 | **老板已明确延后**，维持（候选：与 user-actions 一并设计） |
| D6 文档版本漂移 | 本轮修复（技能版本 4.2.0 随行为同步、文档契约测试钉住） |
| D7 personOf 回退 | 未做（低危：CLI 全传 person 无实际影响）；列为后续 |
| D8 历史无界增长 | 4.8 history-prune+doctor 报告已覆盖 |
| D9 陈旧注释 | 本轮修复（setStatusTask 注释更正） |
| D10 junction 活边 | 运维属性，文档提示（开发期 daemon restart 纪律） |

## 4. 老板指令通道：方案、落地与取舍

**老板原始设想**：维护老板指令文本文件，下发新任务追加到文件，agent 在约定检查点读取并最高优先级响应；进度页对任务提供快捷操作（催促完成、暂停、解除阻塞、标记里程碑优先）。

### 4.1 方案对比

| 方案 | 描述 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A 纯文本文件（老板原案） | 老板编辑文件，agent 检查点自读 | 零新基建、老板 anywhere 可编辑 | 无结构/无已读状态/无确认闭环；指令游离台账外 | 作为入口保留 |
| B 台账原生（指令=特殊任务/阶段） | 指令建为任务 | 全闭环 | 老板需跑 CLI/依赖 UI 写路径；指令与任务语义混杂 | 否决 |
| C 文件入口+CLI 结构（本轮落地） | BOSS-INBOX.md 为入口，`ptask inbox` 提供 list/ack/done 状态，status/closeout 提示未读 | 老板体验同 A；agent 侧有状态闭环；不破坏只读架构；完全可回滚 | 状态在侧车（非台账事务）——可接受（状态为辅助信息） | **采用** |
| D UI 快捷操作（催促/暂停/解除阻塞/优先） | 进度页按钮→写 API | 老板直达 | **破坏只读 UI 架构（SPEC §12：mutations belong to the CLI）**；「暂停 agent」非台账原语；需 DSH user-actions 级集成 | **本轮不实现**（见 4.4） |

### 4.2 触发节点（约定检查点）

1. **每轮开始/恢复**：提示词已写入「接手或恢复时先读真实状态：ptask status、**ptask inbox**、…」——未读指令最高优先级。
2. **重要节点**：里程碑验收前、收口（closeout）前——closeout 输出未读数提醒。
3. **持续在场**：status 每次输出未读数（老板下发后 agent 下一次 status 即见）。

### 4.3 指令格式、优先级与冲突处理、记录与回滚

- **格式**：`<项目>/docs/ptask/BOSS-INBOX.md`，每行一条（支持 `-`/`*`/`1.` 前缀；`#` 标题、空行、单行 HTML 注释忽略）；老板的文本永不被 ptask 改写。
- **优先级**：未读指令=最高优先级响应——能立即执行的执行并**建任务跟踪**（指令本身不直接改台账，保持「台账是唯一任务事实源」）；需决策的按「完成后有阻塞必须主动请示」规则处理。
- **冲突处理**：指令与台账冲突时以台账+老板最新明示为准（指令是输入不是事实）；指令衍生的任务纳入既有收口判据（open/doing 清零），指令不会绕过门禁。
- **记录**：ack/done 状态存侧车 `.boss-inbox-state.json`（内容哈希键，重排不丢状态；重复行共享状态——文档已注明）；指令执行留痕走正常任务写回（note/done 证据）。
- **回滚**：整个特性=1 个新模块+1 个 CLI+3 处提示钩子+文档；删除即回滚，BOSS-INBOX.md 是老板自己的文件不受影响；侧车损坏自动降级为全未读（不报错）。

### 4.4 UI 快捷操作为何不实现（默认原则判断）

最小改动/可回滚/不破坏现有功能三原则下：进度页按钮需要**写路径**，与 SPEC §12「UI 只读、mutations belong to the ptask CLI」直接冲突；「暂停/催促」映射到台账原语（状态变更）应由持有会话或老板通过 CLI/对话完成，UI 代写会绕过会话守卫与审计。DSH 的 user-actions 机制（UI 动作与 agent 工具共享宿主操作）是未来正途，但属宿主级集成，超出本插件边界。**替代路径已可用**：老板在 BOSS-INBOX.md 写「加急 T-xxxx」「暂停 T-xxxx」→ agent 检查点读取→以台账动作响应并 ack。此决策记入任务 T-0373 与本文档。

## 5. 验证矩阵

| 验证 | 结果 |
|---|---|
| 全量 `node --test` | **281/281 pass，exit 0**（连续两次）；起点 233/232/1 → 净增 48 个测试 |
| 新增测试文件 | cli-command-contract(4)、done-evidence-gate(5)、worktree-awaiting-merge(5)、session-identity-warning(2)、context-goal(4)、validation-atomicity(4)、release-idempotency(3)、branch-audit(4)、create-batch(3)、handoff(3)、evidence-file(3)、block-structured(2)、browser-progress-blocked-waiting(1)、boss-inbox(3)、doc-contract(2) |
| 真实浏览器 | browser-progress-blocked-waiting（无头 Chromium，zh-CN 渲染+展开+逾期样式）；既有全部 browser-* 测试无回归 |
| 只读性证明 | branch-audit 测试仓库指纹（refs/worktrees/statuses/stashes）前后一致 |
| 实测基准 | .tmp-bench.mjs（临时）：批量 9.6×/-88%、交接 4.2×、审计 3151→300ms、提示词/skill/输出尺寸 |
| 文档契约 | 6 个 skill 参考文档全部 ptask 示例可路由+旗标在 schema；提示词/skill 规则钉住（移出项在新家钉住） |
| 代码卫生 | 全部改动模块 node --check 通过；git diff 无空白错误 |

## 6. 提交清单（feat/4.9-backlog-optimization）

| 提交 | 内容 |
|---|---|
| 7d019ae | docs：承接上一会话的 CONTEXT-COMPRESSION 设计稿与 progress-overview 资产 |
| b5f1ce4 | T-0314 顶层路由+契约测试 |
| 1342e09 | T-0370 两处测试 flake |
| d2365d6 | T-0315 done 门禁 |
| dae1858 | T-0316 合并门禁+awaiting-merge |
| 6f6f676 | T-0317 会话警告 |
| df82661 | T-0318 goal 写入口 |
| 195e53f | T-0319 校验/原子性 |
| 4f521aa | T-0320 release 幂等 |
| 021d56b | T-0321 分支审计 |
| ce1d651 | T-0322 分支卫生文档/提示词 |
| d573de9 | T-0371 daemon 清理加固 |
| 83e15ab | T-0323 单一事实源+文档契约 |
| 689805d | T-0326 证据文件 |
| 311816c | T-0324 create-batch |
| 13a0d6b | T-0325 handoff |
| 87ed122 | T-0327 阻塞结构化 |
| 4792561 | T-0372 runCli 重试 |
| 783a243 | T-0327 UI 投影+D9 注释 |
| fb13033 | T-0373 老板指令通道 |

## 7. 剩余待办与后续建议

**需老板拍板（保持阻塞/待决，不擅自执行）**：
1. **M-0018 归档**：里程碑已全部完成；归档需老板同意（`ptask admin archive-batch --milestone M-0018`）。
2. **版本发布**：包版本仍 4.8.0；本轮行为变化大，建议合并后 bump 4.9.0 并发布（发布/部署须老板授权）。
3. **分支合并**：本分支合并回 main 的时机与方式由老板定（SuperAgent autoMerge 仅适用于派工任务，不适用整分支）。

**后续建议（不阻塞本轮验收）**：
1. D5 进度页会话可见性：与 DSH user-actions 集成一并设计（含 §4.4 的快捷操作写路径）。
2. D7 personOf 回退收紧（低危）。
3. show --json text 字段：若未来 openLoops 条目进 JSON，可重估移除 text（-22%/次）。
4. 提示词条件化：SuperAgent 段落（~2.5KB）仅在 superAgent.enabled 时注入可省 ~30% 前缀——需 DSH preset 模板能力支持，先调研再动。
5. worktree/policy/progress/superagent 四个自定义 help 命令纳入 schema（文档契约测试的旗标级校验即可覆盖它们）。
6. 发布标题启发式（T-0315）：若误报频繁，可加「release 命令类标题」白名单或任务显式 kind 字段。
7. 老板指令通道增强候选：指令→任务的自动建议（inbox 列出时可一键 create-batch 引用）、未读提醒进进度页。
8. SuperAgent 提示词段落条件化（持续循环 R5 归档）：~2.5KB 每会话必注入，对非 SuperAgent 会话是死重（约占前缀 29%）；需 DSH 核心提供配置感知/条件式 persona 前缀能力（超出插件边界，属规则 7 需用户/DSH 决策），详见 §8 R5。

## 8. 持续迭代轮次（托管循环）

> **协议**（老板 2026-12-26 睡前托管消息）：每轮 = 明确本轮改进问题 → 改动 → 与上一轮对比评估 → 效果显著则新建分支 `YYYYMMDD-R<轮次>-<改进点>` 保存并基于最新分支继续（不显著则留在当前分支直接迭代）→ 本轮成果写入本节 → 每轮结束简要汇报（不等询问）。**边界**：重大改动/不可逆操作/超出优化范围 → 停下报告，不自行决定；不触碰 T-0374/0375/0376（归档/合并/发布待拍板）；不做 D5（老板已延后）；不引入重型依赖；ptask 保持不执行 git 写、UI 只读。收到暂停指令：停止迭代、保存进度、更新本节、输出阶段总结。
>
> **占位符解释**（模板未填项，按默认原则记录）：优化对象 = dsh-project-task 插件（本仓库）；基线 = `feat/4.9-backlog-optimization`（4.8.0 代码 + 本迭代全部成果，281/281）；记录文档 = 本文档 §8；分支命名 = `YYYYMMDD-R<轮次>-<改进点>`。

### R1 · 老板指令通道上进度页 · 2026-12-26

- **本轮要改进的问题**：T-0373 落地了老板指令通道（BOSS-INBOX.md + `ptask inbox`），但通道状态对老板不可见——老板写完指令后，必须跑 CLI 才能知道 agent 读没读、办没办。反馈闭环缺最后一环（老板视角）。
- **方案对比**：①进度页加只读状态区（计数+最新几条+未读提醒）——采用，只读、贴合现有页面信息层级（结论行之后）；②hero 区徽章——否决，hero 密度已高，指令是独立通道不是任务状态；③独立页面/弹层——否决，增加导航成本，违反「操作路径更短」。
- **改动内容**：`lib/progress-data.js` 增 `readInboxProjection`（只读 BOSS-INBOX.md+侧车，缺失/损坏降级 exists:false）并挂到视图 `bossInbox`；`templates/progress.js` 增 `renderBossInbox`（总览视图结论行之后；无指令不渲染保持页面干净）+ compute() 透传 + zh/en 文案；`templates/progress.css` 增紧凑样式（未读加粗、完成划线、逾期无关）。
- **改动前后对比**：
  - 功能：老板通道状态 不可见 → 进度页实时可见（共 N 条/未读/已读/完成 + 最新 5 条状态标记 + 未读提醒）；API `/api/progress` 增 `bossInbox` 投影。
  - 测试：281 → **282**（新增 browser-progress-boss-inbox 真实浏览器测试：无指令不渲染/有指令计数与标记/API 投影，zh-CN 渲染验证）。
  - 回归：全部既有 browser-progress 测试与全量套件通过（无指令项目页面零变化）。
- **是否新建分支**：**是** —— `20261226-R1-progress-inbox-visibility`（效果显著：新功能+浏览器验证+用户可见反馈闭环；基于 feat/4.9-backlog-optimization 当前 HEAD 创建，后续轮次在该分支继续）。
- **验证**：`node --test` 282/282 exit 0；浏览器测试覆盖渲染/计数/标记/降级；R1 过程中修复两个测试环境问题（进度 API 需 SQLite 项目行=首个写操作产生；测试进程与 CLI 需同一 PTASK_DB_PATH）。
- **下一步计划（R2 候选）**：§7-5「worktree/policy/progress/superagent 纳入 schema + 文档契约旗标级校验」（补全 T-0323 单一事实源，可量化：契约覆盖命令数 6→10）；备选：inbox→create-batch 一键建任务、D7 personOf 收紧。

### R2 · 四命令纳入 schema + 文档契约旗标级校验 · 2026-12-26

- **本轮要改进的问题**：worktree/policy/progress/superagent 四个命令只有 help.mjs 手写帮助块，不在 `ptask schema --json` 注册表里——机器消费方（agent 自发现）完全看不到它们；文档契约测试只能对它们做动词级校验（旗标级被跳过）；help --all 的手写行与 schema 是两套事实源，且已经漂移（--all 的 worktree 行漏了 T-0321 新增的 audit）。
- **方案对比**：①四命令作为正式 COMMANDS 条目入 schema，help.mjs 手写块与 --all 手写行删除、由通用渲染（commandHelp 支持 notes 字段承载语义注释）——采用，彻底消除双源；②schema 加平行 customCommands 段但保留手写块——否决，仍是双源（正是 T-0323 要消灭的）；③不动 schema 只扩契约测试——否决，机器发现性问题原样存在。
- **改动内容**：schema.mjs 增 worktree（5 动作 11 旗标）/policy（5 动作）/progress（link）/superagent（7 动作）条目，语义注释入 `notes` 字段；help.mjs 删四个手写 printHelp 块与 --all 五行手写行（含已漂移的 worktree 行），commandHelp 渲染 notes；doc-contract 测试把四命令移出跳过名单（旗标级校验生效：branch-hygiene.md 的 record --branch/--path/--base、mark-merged --into/--commit、audit --no-cache 全部纳入校验）+ 新增四命令结构 spot check。
- **改动前后对比**：
  - schema 命令覆盖：22 → **26**（+4，+18%）；四命令首次机器可读（agent 经 `ptask schema --json` 可发现全部动作/旗标/示例）。
  - 文档契约：旗标级校验跳过名单 9 → 5；worktree 11 个旗标、policy/superagent/progress 动作结构进入自动校验。
  - 漂移消除：help --all 与 schema 单一事实源；已漂移的 worktree --all 行（缺 audit）自动修复。
  - 测试：282 → **282**（+2 spot check 断言并入既有用例；无新增用例——本轮是结构收敛不是新功能）。
- **是否新建分支**：**否** —— 效果属内部完整性/质量收敛（无新用户可见行为），按「提升不明显不新建分支」原则留在 `20261226-R1-progress-inbox-visibility` 继续；git 历史完整保留本轮成果。
- **验证**：`node --test` 282/282 exit 0；doc-contract/cli-command-contract 6/6；`ptask worktree --help`/`policy --help` 新渲染人工核验（schema 驱动+notes）；daemon restart 后生产 CLI 同步。
- **下一步计划（R3 候选）**：①inbox→create-batch 一键建任务（老板指令直接转任务跟踪，闭环增强）；②D7 personOf 回退收紧（低危）；③提示词 SuperAgent 段落条件化调研（需 DSH preset 模板能力，先调研）。

### R3 · 老板指令→任务联动（闭环） · 2026-12-26

- **本轮要改进的问题**：R1 让老板在进度页看到指令通道状态（计数+最新几条），但「指令由哪个任务承接」没有记录——老板看到「✓ 完成」却看不到成果落点，闭环差最后一环。调研发现 D7 personOf 回退已在既往迭代修复（service.js 明确 no holder fallback），从候选移除。
- **方案对比**：①`inbox ack/done --task T-xxxx` 记录承接任务，侧车存 `task`，进度页指令项渲染「→ T-xxxx」链接到任务详情——采用，最小且闭合环；②指令自动建任务（inbox→create-batch）——否决为 R3 范围：指令是自由文本，自动建单需解析标题/阶段，误建风险高，且 agent 本就能 `create`；保留为后续候选（需先定「指令→任务」的解析口径）；③仅在 CLI 记录不上页——否决，老板看不到等于没闭环。
- **改动内容**：boss-inbox.js `updateInbox` 收 `options.task`（校验 T-xxxx 格式，不读台账保持自包含）写入侧车、`listInbox` 暴露；inbox.mjs ack/done 透传 `--task` 并入列文本/完成消息；progress-data.js 投影带 `task`；progress.js 指令项渲染任务链接（detailUrl，新窗口）；progress.css `.inbox-task`；schema inbox ack/done 补 `--task` 旗标；cli.md/protocol.md §11 同步。
- **改动前后对比**：
  - 老板通道：指令→任务承接 不可见 → `--task` 记录 + 进度页「→ T-xxxx」可点链接（闭合「老板写指令→agent 建任务办→老板看到落点」）。
  - 测试：282 → **283**（+1 CLI 联动用例：格式校验/ack 与 done 记录/列表暴露；浏览器用例扩展任务链接断言）。
  - 自包含性：inbox 仍不读台账（task 只校验格式不校验存在），文件式通道特性保持。
- **是否新建分支**：**是** —— `20261226-R3-inbox-task-linkage`（用户可见功能+浏览器验证+闭环完整，效果显著；基于当前 HEAD 创建，后续轮次在其上继续）。
- **验证**：`node --test` 283/283 exit 0；浏览器测试（真实无头 Chromium）验证任务链接渲染与 href；doc-contract 旗标级校验通过（--task 入 schema）。
- **下一步计划（R4 候选）**：①指令→任务解析口径调研后做 inbox→create-batch 辅助（需先定边界，避免误建）；②提示词 SuperAgent 段落条件化调研（DSH preset 模板能力）；③继续扫描小缺口（如 closeout/status 对 awaiting-merge 的可见性）。

### R4 · awaiting-merge 收口可见性（分支安全网闭合） · 2026-12-26

- **本轮要改进的问题**：T-0316 的 awaiting-merge（任务已完成但登记分支未合并）只在 worktree status 与 done 警告可见；**closeout/status 看不到**——而收口正是「遗忘未合并分支」最高发的时点。分支安全网（T-0316 门禁 + T-0321 审计）差最后一环：收口提醒。调研确认 D7 personOf 已在既往迭代修复，R3 候选中的「指令→任务解析」需先定边界（误建风险）列为后续。
- **方案对比**：①closeout 增 awaitingMerge  advisory（列表+verdict 提醒+文本分区）+ status 增计数/逾期行——采用，与 bossInbox/branchWarnings 同款「仅提醒不门禁」一致（任务已 done，不阻塞收口）；②awaiting-merge 门禁化（阻塞收口）——否决，违背 T-0316 设计（等待合并是显式登记的合法状态，不应阻塞收口）；③仅 status 不进 closeout——否决，closeout 才是收口时点。
- **改动内容**：closeout.js `evaluateCloseout` 增 `awaitingMerge`（id/title/branch/owner/due/overdue）+ verdict 提醒 + `formatCloseout` 分区；task.mjs status 增 `awaitingMerge`（count/overdue）JSON + 文本行；均为只读 advisory。
- **改动前后对比**：
  - 分支安全网：awaiting-merge 收口不可见 → closeout（JSON 列表+verdict+文本分区，含逾期标记）与 status（count/overdue+文本行）均可见；仍不门禁收口（与 T-0316 一致）。
  - 测试：283 → **285**（+2 closeout 单元用例；worktree-awaiting-merge 增真实数据→evaluateCloseout 集成断言 + CLI status/closeout 断言）。
  - 一致性：与 bossInboxUnread/branchWarnings 同款 advisory 模式（提醒不门禁）。
- **是否新建分支**：**否** —— 小型可观测性改进（advisory 行），按「提升不明显不新建分支」原则留在 `20261226-R3-inbox-task-linkage`；git 提交完整保留本轮成果。
- **验证**：`node --test` 285/285 exit 0；closeout 单元（逾期/非逾期/无 awaiting-merge 不受影响）+ worktree 集成（真实 awaitingMerge 任务流入 closeout）+ CLI（status/closeout JSON 与文本）全覆盖。
- **下一步计划（R5 候选）**：①指令→任务解析口径（inbox→create-batch 辅助，需先定「什么是指令可建的任务」边界）；②提示词 SuperAgent 段落条件化调研（DSH preset 模板能力，先读 dsh-doc）；③继续扫描小缺口。

### R5 · 老板通道健壮性加固 + token 优化线索归档 · 2026-12-26

- **本轮要改进的问题**：扫描 R1–R4 成果找真实边界缺陷——发现 `inbox --task` 对任务编号只校验格式（`/^T-\d{4,}$/i`）但**原样存储**：小写/混合大小写引用（`t-0042`）会落盘为非规范形式，进度页的任务链接（detailUrl）因此解析失败。另：inbox 解析器的 CRLF/BOM/unicode/长行/混合标记行为虽已实现但缺显式测试钉住。
- **关于 SuperAgent 提示词条件化（R4 候选②）的处置**：这是对齐用户首要目标（token）的最大单点——SuperAgent 段落 ~2.5KB 每会话必注入，对非 SuperAgent 会话是死重（约占前缀 29%）。但调研定位后判定：persona 前缀是 cordis.patch.yml 里的**静态串**，条件化需要 DSH 核心提供「配置感知/条件式前缀模板」能力（把 policy.superAgent.enabled 暴露给前缀模板，或运行时钩子）——**超出插件边界**，且属规则 7「重大/超出范围→先报告不自行决定」。故**本轮不实现**，归档为后续线索（见下「后续建议」）。缩短该段落本身不可取：SuperAgent 编排细节在场时必须完整，删减会让协调会话出错，风险高于收益。
- **改动内容**：boss-inbox.js `updateInbox` 校验后将 `--task` 规范化为大写 T-xxxx（数字无大小写，大写安全；存量侧车不受影响，仅新写入规范）；boss-inbox.test.mjs 增边界用例（BOM+CRLF+标题+注释+混合标记 `-`/`*`/`1.`+裸行+unicode+200 字长行）与 `--task` 规范化断言（t-0042→T-0042）。
- **改动前后对比**：
  - `--task` 健壮性：小写/混合引用 破坏进度页链接 → 规范化为 T-xxxx，链接稳定解析。
  - 解析器：CRLF/BOM/unicode/长行/混合标记 行为无显式测试 → 新增用例钉住（防回归）。
  - 测试：285 → **286**（+1 边界/规范化用例）。
- **是否新建分支**：**否** —— 健壮性加固（小型），按「提升不明显不新建分支」原则留在 `20261226-R3-inbox-task-linkage`。
- **验证**：`node --test` 286/286 exit 0；boss-inbox 5/5（含新边界用例）；daemon restart 后生产 CLI 同步规范化逻辑。
- **下一步计划（R6 候选）**：①继续扫描小缺口/真实边界缺陷；②若用户就 SuperAgent 条件化给出 DSH 核心方向，再评估实现；③指令→任务解析口径（需先定边界，避免误建）。

### R6 · next/continue 补齐老板指令 advisory（最高优先级通道不再被绕过） · 2026-12-26

- **本轮要改进的问题**：先做边界扫描——用 12 例 CLI 探针实测老板指令通道（越界编号 999/0、空 `--task`、格式非法 `T-42`、带空格 `  T-0009  `、子串多匹配、重复行共享状态、`--file` 覆盖、未知子命令），全部行为正确，**通道本身无缺陷**。但扫出一处真实盲区：老板指令是「未读最高优先级」，`status`/`closeout`/进度页都提示未读数，**而技能指向「继续开发」的零上下文取活命令 `next`/`continue` 完全不提示**——依赖它的 agent 会静默绕过最高优先级通道，尤其「无可领取任务」时未读指令恰是该做的事。
- **方案对比**：①给活跃 `nextCommand`（commands.mjs，main.mjs 实际路由）加 advisory——JSON 加 `bossInboxUnread`、文本加提醒行，覆盖全部四个输出分支（已领取文本/JSON、无可领取文本/JSON），advisory 不门禁领取（与 status/closeout 同款）——采用；②有未读指令时门禁 next/continue——否决，违背「advisory only, never gate」且会阻断正常领取；③顺手修 task.mjs 里的重复 nextCommand——否决，该副本无人引用（main.mjs 只从 commands.mjs 导入），改死代码无意义，列为后续清理候选。
- **改动内容**：lib/cli/commands.mjs `nextCommand` 增老板指令 advisory（listInbox try/catch 容错、两个 JSON 分支带 `bossInboxUnread`、两个文本分支按需追加提醒行）；test/boss-inbox.test.mjs +1 用例（覆盖四分支 + ack 后 advisory 清除）；skill cli.md 的 `ptask inbox` 行补「next/continue 也提示未读数」语义。
- **改动前后对比**：
  - next/continue：未读老板指令 不可见 → 领取任务的同时文本提醒、JSON 带 `bossInboxUnread`；无可领取任务时未读指令提醒即为下一步。
  - 一致性：未读提示面 由 status/closeout/进度页 扩为 status/closeout/next/continue/进度页（全部 advisory、不门禁）。
  - 测试：286 → **287**（+1 用例，覆盖四个输出分支）。
  - 探针：12 例 inbox 边界行为实测无误（未改代码，仅验证）。
- **是否新建分支**：**否** —— 小型一致性/可观测性改进，按「提升不明显不新建分支」原则留在 `20261226-R3-inbox-task-linkage`。
- **验证**：`node --test` 287/287 exit 0；doc-contract/cli-command-contract 6/6；生产 daemon restart（PID 92580）后 `next`/`inbox` 冒烟通过（本项目无 open 任务，next 为安全 no-op 且执行了新代码路径，无 inbox 时正确不显示 advisory）。
- **下一步计划（R7 候选）**：①task.mjs 死代码清理（无引用的重复 nextCommand/continueCommand，低风险）；②指令→任务解析口径（需先定边界，避免误建）；③SuperAgent 条件化（待用户 DSH 方向，规则 7）。

### R7 · next/continue 代码路径清理与一致性 · 2026-12-26

- **本轮要改进的问题**：R6 扫描发现 task.mjs 里有一份无人引用的重复 `nextCommand`/`continueCommand`（main.mjs 只从 commands.mjs 导入），且两份**已经分歧**（commands.mjs 版带 `reason` 字段、task.mjs 版给 getTask 传 `{cwd}`）——分歧的死代码是「改错一份」的隐患。另查出一处真实一致性缺陷：commands.mjs 活跃 `nextCommand` 是**唯一**给 `getTask` 不传 `{cwd}` 的调用方，而 getTask 用 `options.cwd` 解析 git 作者（service.js:219）与关联提交目录（service.js:243）——agent 在子目录/worktree 运行 `next` 时，领取任务的关联提交/作者会从错误目录（回退 root）解析。其余 getTask 调用方（show/dep 等）都传 `{cwd}`，连那份死副本都传了。
- **方案对比**：①删除死副本 + 活跃 nextCommand 的 getTask 补 `{cwd: ctx.cwd}`——采用，同属 next/continue 路径的低风险清理；②只删死代码不修 cwd——否决，漏掉真实一致性缺陷；③只修 cwd 不删死代码——否决，留下分歧隐患。
- **改动内容**：lib/cli/task.mjs 删除无引用重复 `nextCommand`/`continueCommand`（原 763–802 行；全仓搜索确认无引用，switch default 对 `task next` 本就抛 INVALID，行为不变；其导入在活代码中均仍使用，无孤儿）；lib/cli/commands.mjs `nextCommand` 的 getTask 调用补 `{cwd: ctx.cwd}`（对齐其余全部调用方）。
- **改动前后对比**：
  - 死代码：task.mjs 带一份已分歧的重复 nextCommand → 删除，next 路径单一事实源（commands.mjs），消除「改错一份」风险。
  - cwd 一致性：next 是唯一不给 getTask 传 cwd 的调用方（子目录/worktree 下关联提交/作者回退 root）→ 补 `{cwd}`，与 show/dep 一致。
  - 行为：`ptask task next` 仍抛 INVALID（default 分支）、`ptask next` 语义不变；测试维持 **287**（本轮为清理与一致性修复，无新增用例——既有用例覆盖 next 输出与 task 路由）。
- **是否新建分支**：**否** —— 内部清理与一致性修复（无新用户可见行为），按「提升不明显不新建分支」原则留在 `20261226-R3-inbox-task-linkage`。
- **验证**：`node --test` 287/287 exit 0（首次全量有 1 个 daemon 冷启动竞态用例 flaky 失败，单独复跑 7/7、全量复跑通过——并行负载下的时序敏感竞态，与本轮无关，本轮改动不涉及 daemon）；`node --check` 两文件通过；`task next` 仍报 INVALID；daemon restart（PID 43332）后生产同步。
- **下一步计划（R8 候选）**：①daemon 冷启动竞态测试 flaky 若复现则加同步/重试；②指令→任务解析口径（需先定边界，避免误建）；③SuperAgent 条件化（待用户 DSH 方向，规则 7）。

### R8 · 进度页老板指令投影「未读优先」（旧未读不再被隐藏） · 2026-12-26

- **本轮要改进的问题**：先评估了 R7 留下的 daemon 冷启动 flaky——读选举逻辑后确认默认配置（启动超时 10s < 锁 TTL 15s）下锁过期竞态不会触发，flaky 更可能是负载下启动超时，speculative 改 daemon 核心不可取，遂放弃锁续租方案；又评估了「任务详情页双向联动」——价值中等但触及用户可见 UI、风险较高，暂缓。最终选中一个聚焦、低风险的老板通道 UX 修正：进度页指令投影取「最新 5 条」（`slice(-5).reverse()`），若老板指令较多且**旧指令仍未读**（agent 落后）而新指令已读，**最该关注的未读项会被挤出上限隐藏**（计数行有数字但列表看不到）——与协议「未读最高优先级响应」直接矛盾。
- **方案对比**：①投影改为「未读组置顶 + 已读组补足，各组最新优先，cap 5」——采用，契合「未读最高优先级」，旧未读恒可见；②保持最新优先、仅保证未读项入选（换入旧未读）——否决，旧未读沉底不醒目，不契合「最高优先级」语义；③不改——否决，隐藏问题仍在。
- **改动内容**：lib/progress-data.js `readInboxProjection` 选择逻辑由 `slice(-5)` 改为 `unread.slice(-5)` 优先 + `others` 补足剩余名额，两组各 `reverse()`（最新优先）后拼接；test/browser-progress-boss-inbox.test.mjs 更新 phase2 断言（未读置顶后的新顺序，任务链接断言移至 items[1]）+ 新增 phase3（7 条：#1 旧未读 + #2–#7 已读 → 断言 `items[0].n===1`、含 n=1、cap 5，直接钉住隐藏修复）。
- **改动前后对比**：
  - 未读可见性：旧未读被新已读项挤出上限（隐藏）→ 未读组恒置顶，旧未读恒可见（phase3 直接测）。
  - 顺序语义：最新优先 → 未读优先（契合协议「未读最高优先级」）；已读组仍最新优先。
  - 常见情形（<5 条）：无感知变化（全部展示）。
  - 测试：**287**（未新增用例——扩展既有浏览器用例的 phase 断言；phase3 覆盖隐藏修复）。
- **是否新建分支**：**是** —— 用户可见的老板通道 UX/正确性改进（依 R1/R3 先例），`20261226-R8-inbox-unread-priority`。
- **验证**：`node --test` 287/287 exit 0；浏览器测试（真实无头 Chromium）phase2（未读置顶 + 任务链接）+ phase3（>5 条旧未读可见）通过；详情服务重启（核对 node.exe → 17940，health 200）+ daemon restart（88448）后生产同步。
- **下一步计划（R9 候选）**：①任务详情页双向联动（指令↔任务，中风险，先评估）；②指令→任务解析口径（需先定边界，避免误建）；③SuperAgent 条件化（待用户 DSH 方向，规则 7）。

### R9 · suggest 补齐老板指令 advisory（决策点提示面收尾） · 2026-12-26

- **本轮要改进的问题**：先评估 R8 留下的两个候选并各给理由——任务详情页双向联动：老板在进度页已见「指令→任务」链接（R3/R8），点入任务详情并不需要「这来自哪条指令」（他自己写的），task→instruction 方向价值低、且要在 ~2000 行用户可见模板上冒险 → 放弃；`recommend` 引擎本身完整（priority→createdAt→id 排序 + 理由 + 备选，无逻辑缺口）。查出一致性缺口：`suggest`（只读「建议开工」决策点，next 理由文本引用它）不感知老板通道——R6 给 next/continue 加了 advisory，suggest 同属「我该做什么」决策点，缺失它会破坏「最高优先级通道在每个决策点可见」的保证。
- **方案对比**：①给 suggest case 加 R6 同款 advisory（JSON `bossInboxUnread` + 文本提醒行，覆盖「有推荐任务」「无就绪任务」两分支，advisory 不门禁推荐）——采用，补全一致性；②让 recommend 排序真正纳入老板通道（如把指令关联任务排前）——否决，老板通道是 advisory 不门禁、指令非任务，会破坏任务排序语义；③不改——否决，决策点缺口仍在。
- **改动内容**：lib/cli/task.mjs `suggest` case 增老板通道 advisory（listInbox try/catch 容错、两个 JSON 分支带 `bossInboxUnread`、两个文本分支按需追加提醒行，置于「建议开工」之后醒目位）；test/boss-inbox.test.mjs +1 用例（无任务分支 advisory / 有任务分支 advisory+推荐 / JSON / ack 清除）；skill cli.md 的 `ptask inbox` 行补 `suggest`。顶层 `ptask suggest` 与 `ptask task suggest` 经 TASK_SHORT 路由到同一 case，一处改动覆盖两形态。
- **改动前后对比**：
  - suggest：未读老板指令 不可见 → 给出推荐任务的同时提醒（文本）/ `bossInboxUnread`（JSON）；无就绪任务时未读指令提醒即为下一步。
  - 一致性：未读提示面覆盖全部「我该做什么」决策点——status/closeout/next/continue/suggest + 进度页（全部 advisory、不门禁）。
  - 测试：287 → **288**（+1 用例）。
- **是否新建分支**：**否** —— 小型一致性改进，按「提升不明显不新建分支」原则留在 `20261226-R8-inbox-unread-priority`。
- **验证**：`node --test` 288/288 exit 0；boss-inbox 7/7（含新用例）；daemon restart（PID 74276）后生产 `suggest` 冒烟通过（本项目无 ready 任务，安全只读，无 inbox 时正确不显示 advisory）。
- **下一步计划（R10 候选）**：老板通道的安全高价值改进已接近耗尽；剩余候选 ①指令→任务解析口径（需先定边界，避免误建）；②SuperAgent 条件化（待用户 DSH 方向，规则 7）；③扫描其他面（详情页/git-monitor/timeline）找真实缺口。

### R10 · 速度基线实测 + R1–R9 最终验证 + 成熟度评估（测量轮） · 2026-12-26

- **本轮要改进的问题**：①速度维度始终缺量化基线——用户验收标准要求「每个优化有量化前后对比」，而 R1–R9 偏 UX/质量/完整性；②R1–R9 跨多分支多提交，需一次端到端最终验证；③按 R9 计划扫描老板通道以外的面找真实缺口。
- **做了什么**：
  - **CLI 延迟实测**（5 命令 × 冷/热 × 5 次取中位数）：热（常驻 daemon）status 417ms / suggest 415ms / closeout 436ms / inbox 247ms；冷（PTASK_DAEMON=0 直跑）status 546ms / suggest 669ms / closeout 527ms / inbox 319ms。
  - **死代码扫描**：定向「Old/legacy/deprecated/unused」标记 + R7 类重复导出检查——全部为正当迁移兼容路径（JSON→SQLite 迁移、legacyId 字段等），**无死代码**。
  - **未审命令通读**：timeline（scope/task/q/type/limit 完整）、git（link/hook/sync 完整）、doctor（board/archive/org/node/skills/config/git/依赖环/分支审计/历史完整）、suggest/recommend（完整）。
- **结论（成熟度评估）**：node 进程启动是平台下限（~250–400ms/调用），daemon 已消除模块重载（冷仅慢 ~130ms），批量路径（`daemon run`，文档已载 9.6×）是正解——**插件范围内无速度优化空间（已优化）**。插件整体成熟：命令完整、无死代码、测试全面（288）、老板通道闭环（R1–R9）。
- **改动内容**：§8 记录性能基线（本条）；清理延迟探针临时文件。**无代码改动**——诚实结论：未发现安全高价值代码缺口，拒绝强推低价值改动（minimal-change 原则）。
- **改动前后对比**：基线数据即交付——单次调用下限 ~250–400ms（node 启动主导）；daemon 节省 ~130ms/调用；批量场景用 `daemon run` 摊薄。为后续任何速度工作提供参照基线。
- **是否新建分支**：**否** —— 测量+验证轮，无代码改动。
- **验证**：`node --test` **288/288** exit 0（R1–R9 全部成果最终验证）；`closeout` clear=True（open=0 doing=0 blocked=3 done=153）。
- **下一步计划（R11+）**：**安全高价值改进已耗尽**。剩余事项均需用户方向，不自行推进（规则 7）：①SuperAgent 提示词条件化——最大单点 token 优化（~2.5KB/会话，对非 SuperAgent 会话约占前缀 29%），需 DSH 核心提供配置感知/条件式 persona 前缀能力（超出插件边界）；②指令→任务解析口径——需先定「什么是指令可建的任务」边界，避免误建；③T-0374/0375/0376（归档/合并/发布）待拍板。**等待用户拍板或暂停指令**；若连续多轮确无可安全推进项，将按目标策略显式阻塞请示。

### R11 · 测试覆盖映射 + 填补 xlsx/html 导出零覆盖缺口 · 2026-12-26

- **本轮要改进的问题**：R10 的「耗尽」结论需要复核（目标策略：useful remaining work is not blocked）。做了一次**测试覆盖映射**（54 个 lib 模块 × 测试文件引用统计）：多数「零直接导入」模块实为经 CLI/浏览器间接测试（如 boss-inbox 经 CLI 调用测、git-monitor 有 7 个测试文件）。但映射查出**真实缺口**：`admin export --format xlsx|html` 经 CLI 暴露（admin.mjs 支持 md|xlsx|json|html）却**无任何测试**（json/md 已有 transfer-json-schema/state 覆盖）。冒烟实测确认两格式可用：xlsx 是有效 zip（PK 魔数，13KB）且 `readXlsxRows` 能读回任务（ID/标题/状态往返正确）；html 完整（doctype+闭合）且含任务标题/ID。
- **方案对比**：①为 xlsx/html 加正式测试——xlsx 用 `readXlsxRows` 做**往返读回**（验证生成→有效 zip→可读→数据正确的全链路），html 验证完整性+数据承载——采用；②只检魔数不往返——否决，不验证数据正确性；③据此标记目标阻塞——否决，本轮正找到有用工作，「耗尽」不成立（且这是阻塞条件第 2 轮，未达 ≥3 轮）。
- **改动内容**：新增 test/admin-export-formats.test.mjs（+2 用例）：xlsx 往返（PK 魔数 + readXlsxRows 读回标题/ID/状态未开始）、html 完整（doctype + 闭合标签 + 标题 + ID）。**无生产代码改动**（纯测试补强，导出行为不变）。
- **改动前后对比**：
  - 导出格式测试覆盖：xlsx/html **零覆盖** → 往返+完整性验证（用户可见的备份/分享路径获得回归保护）。
  - 测试：288 → **290**（+2）。
  - 认识修正：R10「安全高价值改进已耗尽」**为时过早**——覆盖映射证明仍有有用工作（测试缺口）。
- **是否新建分支**：**否** —— 纯测试补强（无生产代码行为变化），按「提升不明显不新建分支」原则留在 `20261226-R8-inbox-unread-priority`。
- **验证**：`node --test` **290/290** exit 0；新用例 2/2 通过（xlsx 往返：readXlsxRows 读回 T-0001/导出往返任务甲/未开始；html：doctype+闭合+标题+T-0001）。
- **下一步计划（R12+）**：继续找**有用工作**而非急于阻塞——候选：①导入路径（`admin import-file` 的 xlsx/json/md 导入）测试覆盖核查（导出的对称面，可能有类似缺口）；②其他用户可见特性的覆盖缺口；③剩余需用户方向事项（SuperAgent token/指令解析口径/T-0374-75-76）保持待拍板，不自行推进。

### R12 · 导入路径测试覆盖（md/xlsx 导入往返，导出对称面闭合） · 2026-12-26

- **本轮要改进的问题**：延续 R11 的覆盖缺口分析——核查导入路径（`admin import-file`，导出的对称面）。现状：JSON 导入有端到端测试（transfer-json-schema：dry-run/实导/重导去重），但 **md/xlsx 导入无端到端测试**——CLI 明确暴露（import-file 支持 --format，扩展名自动识别 .xlsx/.json/其余 md），且 R11 已证导出侧的 xlsx 曾零覆盖。冒烟实测确认 md/xlsx 导入往返可用：导入 status=0、目标任务正确创建（T-0001/T-0002 + 标题）、重导入去重（仍 2 条）；结果字段 `{ok, imported, skipped, dryRun, board}`。
- **方案对比**：①为 md/xlsx 导入加正式往返测试（源项目导出 → 新项目导入 → 任务列表权威验证；xlsx 追加重导去重）——采用；②因 JSON 导入已测而认为导入面已覆盖——否决，md/xlsx 是独立解析路径（parseMarkdownRows / xlsx-reader），JSON 测试不覆盖它们；③只断言 ok 不验证任务落地——否决，任务列表才是权威断言。
- **改动内容**：新增 test/admin-import-formats.test.mjs（+2 用例）：md 往返（导出→导入→两任务落地 + imported=2）、xlsx 往返（导出→导入→两任务落地 + 重导去重仍 2 条）。**无生产代码改动**（纯测试补强，导入行为不变）。
- **改动前后对比**：
  - 导入格式测试覆盖：md/xlsx **零端到端覆盖** → 往返+去重验证（与 R11 导出覆盖合成对称闭合：导出 md/xlsx/json/html + 导入 md/xlsx/json 均有测试）。
  - 测试：290 → **292**（+2）。
- **是否新建分支**：**否** —— 纯测试补强（无生产代码行为变化），按「提升不明显不新建分支」原则留在 `20261226-R8-inbox-unread-priority`。
- **验证**：`node --test` **292/292** exit 0；新用例 2/2 通过。⚠ 首次全量有 1 个 git-monitor「git sync 分类」用例 flaky 失败——单独复跑 1/1、全量复跑通过（并行负载下 git 操作时序敏感，与 R7 daemon 冷启动 flaky 同类；本轮未触碰 git-monitor，非回归）。
- **下一步计划（R13+）**：导入/导出覆盖已对称闭合。候选：①负载敏感测试 flaky 已现两例（R7 daemon 冷启动、R12 git-sync）——若再现，评估为这类测试加同步/重试以稳 CI（需先复现定位时序假设）；②继续扫描其他覆盖缺口或加固点；③待用户方向事项不变（SuperAgent token/指令解析口径/T-0374-75-76），不自行推进。

### R13 · 负载敏感测试 flaky 根因调查（有界，归档为已知问题） · 2026-12-26

- **本轮要改进的问题**：负载敏感测试 flaky 已现两例（R7 daemon 冷启动竞态、R12 git-sync 分类），威胁 CI 可靠性——假失败既浪费时间，更会掩盖真实回归。本轮做有界根因调查，判断能否安全加固。
- **调查过程**：
  - 通读 git-sync 测试（git-monitor.test.mjs，145 行）：断言全部落在**确定性 git 状态**（分支分类/提交包含关系/告警创建）；唯一显式时序点是 line 117 的 20ms sleep（确保「若第二同步重写了 checkedAt 则必与首轮不同」），**非 flake 源**；孤儿告警 grace period 用 `PTASK_GIT_NOW_MS` **确定性**控制（非墙钟）。无可安全定位的时序假设。
  - 全量套件**带完整输出捕获**复跑一次：**292/292 通过，flake 未复现**（叠加此前观察：两例 flake 各出现一次、复跑即过 → flake 率低、间歇）。
- **结论（归档为已知问题）**：两例 flake 均为**间歇性、负载依赖**（`node --test` 多文件并行下 CPU/进程资源争用，拖慢时序敏感的 git 操作 / daemon worker 启动）、**test-only**（生产单用户运行，无 290 并行测试争用）、**复跑即过**。**非生产 bug**（git-monitor/daemon 的生产逻辑断言均确定性，单独运行稳定）。
- **改动内容**：§8 记录 flaky 调查结论（本条）。**无代码改动**——两测试复杂且稳定通过，无安全投机修法（盲改可能破坏一个当前通过的复杂测试）；根因定位需专门复现 harness（受控负载下多轮跑套件捕捉 flake 实例），成本高、收益边际（test-only、CI 稳定性边际），不强行推进。
- **改动前后对比**：flake 模式归档（2 例、根因方向明确：并行负载资源争用、非生产缺陷）；无生产/测试代码变更；测试维持 **292/292**。
- **是否新建分支**：**否** —— 调查+文档轮，无代码改动。
- **验证**：`node --test` **292/292** exit 0（本轮复跑，flake 未复现）。
- **下一步计划（R14+）**：**自主优化空间已很薄**。剩余事项：①flaky 加固——需专门复现投入、test-only、收益边际，**建议由用户决定是否值得**（不自行强推）；②SuperAgent 条件化——最大单点 token 优化，规则 7，需 DSH 核心配置感知能力；③指令→任务解析口径——需先定边界；④T-0374/0375/0376 待拍板。后续轮次若确认可安全推进项将继续找（如残余覆盖缺口），否则按目标策略（阻塞条件持续 ≥3 轮）显式阻塞请示，不空转充数。

### R14 · 内部工具覆盖评估 + note-guard 警告缺口填补 · 2026-12-26

- **本轮要改进的问题**：按 R13 计划核查 R11 覆盖映射指出的「零直接导入」内部工具（note-guard / context-ops / deliberate-activity）是否有 R11/R12 级真实缺口。
- **评估结论（覆盖充分，无大缺口）**：
  - **context-ops**（决策/进展/未关闭事项的 bounded-list 折叠）：核心折叠逻辑**已测**（context-pre-cause.test.mjs：maxDecisions=3、5 决策折叠为「已折叠 3 条」+ 最新 2 条）；`note progress --append`（setProgress 追加模式）与 `note loop`（addOpenLoop）**已测**（cli-command-contract.test.mjs:116-117）；openLoops 经 deps-ready/release-idempotency/reclaim-stale 等多处覆盖。
  - **deliberate-activity**（进度投影「正在更新/待核对」+ 租约回收的纯函数）：经 browser-progress 系列（投影显示）+ reclaim-stale（回收判定）**间接覆盖**。
  - **note-guard**（notes>300 字建议警告）：**唯一找到的未测用户可见 advisory**——「超过建议上限」警告无测试。
- **方案对比**：①补 note-guard 警告测试（纯函数边界 + CLI 接线）——采用，填最后缺口；②为 context-ops 已覆盖路径再加测试——否决，核心已测，边际价值低；③强推低价值测试充数——否决。
- **改动内容**：新增 test/note-guard.test.mjs（+2 用例）：noteWarnings 纯函数边界（≤300 字空 / 301 字警告含实际长度 / 非字符串容错不抛）+ CLI 接线（短描述无警告、长描述 JSON `noteWarnings` 与文本 `⚠` 均现警告、且任务仍创建——advisory 不阻塞）。**无生产代码改动**。
- **附带观察（报告不行动）**：仓库根有未跟踪杂散文件 `index.html`（2026-12-20，「index.html 加载测试」独立页面，与插件功能无关，无 git 历史）。删除属**不可逆操作 + 非本轮创建** → 按规则报告用户决定（删除/保留/gitignore），不自行处理。
- **改动前后对比**：note-guard 警告 零覆盖 → 边界+接线验证；测试 292 → **294**（+2）。内部工具覆盖评估归档（充分，无大缺口）。
- **是否新建分支**：**否** —— 纯测试补强 + 评估，按「提升不明显不新建分支」原则留在 `20261226-R8-inbox-unread-priority`。
- **验证**：`node --test` **294/294** exit 0；note-guard 新用例 2/2 通过。
- **下一步计划（R15+）**：**自主高价值工作确认耗尽**——用户可见特性覆盖已闭合（导出/导入 R11/R12）、内部工具覆盖充分（R14）、flaky 无安全快修（R13）。剩余事项全部需用户方向：①flaky 加固（test-only、需专门投入，用户决定是否值得）；②SuperAgent 条件化（规则 7，需 DSH 核心能力）；③指令→任务解析口径（需定边界）；④T-0374/0375/0376 + index.html 处置（待拍板）。**下一轮若无可安全推进项，将按目标策略（阻塞条件 R13/R14/R15 持续 ≥3 轮）显式阻塞请示**，列出全部待决事项请用户拍板，不空转充数。

### R15 · 最终验证 + 显式阻塞请示（自主空间耗尽，规则 7 上报） · 2026-12-26

- **本轮要改进的问题**：R13/R14 已确立「自主高价值工作耗尽、剩余事项需用户方向」的阻塞条件（持续 ≥3 轮）。本轮做最终状态验证，并按目标策略 + 用户规则 7（重大/不可逆/超范围→停下报告不自行决定）显式阻塞请示，不空转充数。
- **最终验证**：分支 `20261226-R8-inbox-unread-priority`；工作树干净（仅预存未跟踪 index.html）；R1–R14 全部提交（最新 2d19c8d）；`closeout` clear=True（open=0 doing=0 blocked=3 done=153）；daemon 运行中（pid 74276）；测试 **294/294**（R14，其后无任何变更）。
- **耗尽依据（R11–R14 四轮彻底调查）**：①用户可见特性测试覆盖闭合——导出 xlsx/html（R11）、导入 md/xlsx（R12）；②内部工具覆盖充分——context-ops 折叠/deliberate-activity 投影/note progress·loop 均已测（R14）；③note-guard 最后缺口已填（R14）；④负载敏感 flaky 调查无安全快修——间歇/负载依赖/test-only/复跑即过，非生产 bug（R13）；⑤死代码已清（R7）；⑥速度已基线且已优化——node 启动为平台下限、daemon 消除模块重载（R10）。
- **改动内容**：本条记录（文档）。**无代码改动**——确认无安全推进项后不强推低价值变更（minimal-change 原则）。
- **阻塞请示（全部需用户拍板，规则 7）**：
  1. **SuperAgent 提示词条件化**——最大单点 token 优化（~2.5KB/会话必注入，非 SuperAgent 会话约占前缀 29%），但需 DSH 核心提供「配置感知/条件式 persona 前缀」能力，超出插件边界。
  2. **指令→任务自动解析**——需先定义「什么是指令可建的任务」边界，避免误建。
  3. **T-0374/0375/0376**——归档/合并/发布（不可逆操作）。
  4. **flaky 测试加固**——test-only、需专门复现投入、收益边际，是否值得由用户决定。
  5. **仓库根杂散 index.html**——删除不可逆且为预存文件（2026-12-20「加载测试」页，与插件无关），处置方式（删除/保留/gitignore）由用户决定。
- **是否新建分支**：**否** —— 验证+文档轮，无代码改动。
- **验证**：状态验证如上（干净/已提交/clear=True/294/294）。
- **下一步**：**目标已显式阻塞**，等待用户就上述 5 项给出方向，或下发暂停指令（暂停时将停止迭代、保存进度、输出阶段总结）。用户解除阻塞后从最新分支 `20261226-R8-inbox-unread-priority` 继续。

### R16 · 老板快捷写通道（route A）+ flaky 删除 · 2026-12-26

- **本轮要改进的问题**：老板反馈三件事——①不想手动编辑 BOSS-INBOX.md，希望「从进度页任意选项快捷下发建议/要求 + 自定义下发，自动拼接关键变量（里程碑/任务/卡点编号）写入文件，阻塞项给合理选项快捷授权」；②flaky 测试若仅测试代码就删除，「测试用例不得影响体验」；③问 git-sync 是否影响体验、怎么优化。
- **老板拍板**：route A（本地服务加受限写接口）；flaky 仅测试则删除；SuperAgent 条件化暂缓（待 DSH 核心）；指令→任务＝老板给的是方向/建议、不是创建任务，怎么做由 agent 决定（**不做自动建单**）。
- **改动内容**：
  - **flaky 删除**（a48f9d1）：删 git-monitor.test.mjs（其唯一用例即 flaky 的 git-sync 分类）+ daemon「simultaneous cold starts」用例。覆盖说明：git 分类仍由 git-branch-graph / git-workspace-branch-graph 覆盖，daemon 启停/复用/并发队列仍由其余 6 个 daemon 用例覆盖；牺牲的是 grace 告警/复活/fetch 失败韧性/8 路冷启动选举几条额外断言。
  - **route A 后端**（252873b）：`POST /api/boss-instruction`（向 BOSS-INBOX.md 追加单条指令，不碰台账）+ `POST /api/task-action`（仅 `unblock`，走与 CLI 相同的 `service.act()` 守卫路径，actor 记 `boss-progress-page`）；仅本机、同源、拒跨站、写路径非 POST→405；`/api/health` 与 SPEC §18 记录新写边界；DSH 任务视图（§12）保持纯只读。
  - **route A 前端**（53bcc24）：浮动 ⚡ composer（持久 overlay 挂 documentElement 以躲过 render 的 body 重建；上下文下拉＝卡点/任务/里程碑，自动拼接编号＋自定义文字→写 BOSS-INBOX.md）+ 卡点行「授权解除」按钮（guarded unblock，成功后 re-poll）；zh/en 文案；浏览器端到端验证。
  - progress-view 只读资源测试更新为新边界：恰两个受限 POST 端点、浏览器 storage 仍禁。
- **改动前后对比**：
  - 老板通道：手动编辑文件 → 页面点击下发（自动拼接变量）+ 阻塞项一键授权。
  - 写面：纯只读 → 两个受限本机写端点（带守卫/审计/原子性）。
  - flaky：2 个误报用例 → 删除（测试信号干净；核心逻辑覆盖保留）。
  - 测试：292 → **294**。
- **是否新建分支**：**否** —— 延续 `20261226-R8-inbox-unread-priority`。
- **验证**：`node --test` **294/294** exit 0；浏览器端到端（composer 写入上下文前缀指令 + 授权解除解除阻塞）；详情服务重启后 health `readOnly=False` + 两写端点；git-sync 功能经后台 worker+缓存快照，对页面无感（flaky 仅测试层）。
- **下一步**：收尾三项（T-0374 归档 / T-0375 合并 / T-0376 发布）涉及不可逆操作，**等老板明确一句**（全批准/只合并/再缓缓）才执行，不在模糊指令下动手；SuperAgent/指令解析维持暂缓/已澄清。

### R17 · composer 增量改造：类型筛选 + 分类型预设 + 可编辑填充 · 2026-12-26

- **本轮要改进的问题**：老板要求对 ⚡ 快捷下发 composer 增量改造——①新增「类型」选项（里程碑/任务/阻塞项），对象列表按类型筛选；②快捷指令按类型区分（里程碑与任务不共用一套）；③预设可编辑（点击填入输入框、非直接提交）；④变量拼接沿用现有机制（系统自动填充编号）；⑤阻塞项类型保留并复用「合理选项+快捷授权」。
- **改动内容**：composer 增类型选择器（里程碑/任务/阻塞项，筛选对象列表；数据模型说明：阻塞项=status 为 blocked 的任务、非独立实体，任务=open/doing，里程碑=M- 编号）；分类型预设指令集（里程碑/任务分开）；点击预设把「类型+编号：预设文本」填入**可编辑** textarea、不提交；发送按 textarea 内容原样下发；阻塞项类型下在面板内显示「授权解除」（复用 guarded unblock `POST /api/task-action`），行级授权按钮不变。
- **修复**：本轮新增的 `'里程碑'` STR 键与里程碑区标题翻译重复键冲突（覆盖致 en 模式 chrome 测试失败）；类型选择器标签改为绕过 STR（LANG 直查）避免冲突。
- **改动前后对比**：composer 由「单一上下文下拉+自定义文本」升级为「类型筛选+分类型预设+可编辑填充+面板内授权」；测试维持 **294**。
- **是否新建分支**：**否** —— 延续 `20261226-R8-inbox-unread-priority`。
- **验证**：`node --test` **294/294** exit 0；浏览器端到端（类型筛选→选对象→点预设填充→发送→授权）复验；i18n en chrome 测试恢复通过。
- **下一步**：观察到 T-0375（合并分支）已被解除阻塞转为 doing（**非 agent 动作**，测试均隔离环境；推测老板页面授权或 CLI）；unblock ≠ 明确合并指令，合并仍等老板明确一句才执行；T-0374 归档 / T-0376 发布仍待拍板。
