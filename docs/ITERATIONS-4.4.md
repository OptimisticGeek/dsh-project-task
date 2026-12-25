# 4.4.0 反馈迭代：无强制分支、任务开始时自动展示右侧看板、进度排序与历史折叠

> 对应里程碑 `M-0022`（4.4.0：无强制分支、右侧实时看板与进度减负）· 包版本 **4.4.0** · 2026-12-24
>
> 起点：4.3.0 / `d5eb7c3`，已包含并行任务 `T-0268` 的任务页 calm-list 重设计，基线全量 **134/134 通过**。本轮处理第四轮反馈三项：① 任务不强制绑定分支；② 任务开始时实时看板自动显示在页面右侧；③ 实时进度默认收起开始前已完成的历史任务，按进行中→待开始→阻塞→已完成排序并可展开历史。`M-0021` 已由并行任务使用，本轮不改旧记录，新登记 `M-0022`、`T-0269`～`T-0272` 与阶段 `S-0056`～`S-0058`。

## 1. 交付结论

| 反馈 | 查明的原因 | 4.4.0 交付 | 主要证据 |
|---|---|---|---|
| 1. 不要强制绑定分支，不指定分支也能正常创建使用，旧继承/预绑定不干扰 | `service.create` 自动继承当前 git 分支并写 `branchSource=git`；`BRANCH_GUARDED`/`BRANCH_MISMATCH` 拒绝多种写入；批量认领按分支过滤；进度页对不匹配任务显示红警示 | 默认不继承、不绑定；删除分支守卫、过滤、错分支警示与指纹字段；`--branch` 仅可选参考元数据且可清空；旧自动/legacy绑定读取归一化；只有真实 worktree 保留分支簿记；`doneBranch` 仅记录完成时真实观察 | `test/branch-awareness.test.mjs` 3 项；真实 git 跨分支/detached/无关调用目录矩阵；真实台账旧记录归一化；提交 `e66b278` |
| 2. 任务开始时实时看板自动显示在右侧 | 旧观察器在“首次已有任意任务”或“任意签名变化”时关闭旧标签重新打开，既可能被历史/普通写回触发，也没有利用 DSH 的 focus/展开能力 | 观察器只看 `activity.doing` 的新增：首次挂载已有 doing 或新任务进入 doing 时自动置前并展开；普通写回不抢占、不重建；复用自有标签并 focus/按需展开；尊重手动收起/关闭直到下一次新任务开始 | 对照安装版 DSH `sidebarRight` 源码；`test/client.test.mjs` 16/16（含重写2项watcher场景）；真实 DSH 右栏目视确认新版页面；提交 `02c138c` |
| 3. 进度按状态排序，默认折叠历史已完成并可展开 | 旧投影按 `expanded/stale/更新时间` 排，没有状态主序；活动板全部未归档任务都直接渲染，48～50 条已完成与当前工作混在一起；依赖阻塞的 open 任务也显示成待开始 | `group` 固定排序 doing→open→blocked→done→cancelled；最新真实 `claimedAt` 为基线，严格早于基线完成的 done 标 `historicalDone` 默认折叠为可展开/收起按钮；轮询保持展开状态，统计/里程碑/详情不受影响 | `test/progress-view.test.mjs` 4/4；真实 Edge `test/browser-progress.test.mjs`；真实项目41739与截图；提交 `6c066e9` |

## 2. 解除任务强制分支绑定

### 2.1 旧行为与问题

- 在 git 仓库 `create` 时，未指定 `--branch` 也会把当前检出分支写入任务：`branchSource=git`。这本来只是工作上下文快照，却被当成“任务必须绑定分支”的授权边界。
- `claim/start/done/block/unblock/reopen/release/update/delete`、三类 `note`、依赖/资料/前置/因果修改都被 `BRANCH_GUARDED` 检查；任务在另一分支或 detached HEAD 上可能连说明、释放、编辑都做不了；给曾自动挂分支的父任务创建新子任务也会被拒。
- `claim_batch/release_batch` 按 `task.branch !== currentBranch` 过滤；`--force` 不绕过守卫。
- 进度页根据 `task.branch !== 当前检出 branch` 计算 `branchMismatch`，对历史已完成任务也显示红色“当前检出分支与任务绑定分支不一致；错分支写入会被 ptask 拒绝”，并保留“未绑定分支”黄标。真实旧数据 `T-0268` 是已合并的并行工作，却仍带着其他任务分支的失配标记。
- 普通用户只是想建单或看进度，不应被要求管理一个台账层面的分支锁。

### 2.2 新契约

| 字段/行为 | 4.4.0 语义 |
|---|---|
| `create` 不传 `--branch` | `branch=null`、`branchSource=unbound`；不读取、不继承当前 git 分支，detached/无 git 也完全相同 |
| `create --branch X` / `update --branch X` | 仅可选参考元数据：`branch=X`、`branchSource=explicit`；不要求检出 X，不限制任何动作 |
| `update --branch ""` | 清除参考分支为 `null/unbound`；非空非法名仍报 `INVALID` |
| 普通 task 的动作 | 所有认领、开工、进展/决策/待决、阻塞/解除、释放、编辑、完成、重开、删除、批量认领/释放及关系修改均不检查当前分支；批量也不按分支过滤 |
| `doneBranch` | 只写完成当下实际观察到的目标项目/检出工作树分支；detached 或无观察为 `null`，**不再回退到 `task.branch`**；重开清空。它是历史事实，不是要求 |
| 旧自动继承/legacy | 读取 `normalizeTask` 时，无真实工作树字段的 `branchSource=git/legacy/未知` 分支一律清为 `null/unbound`；旧 `explicit` 参考保留为中性元数据但不再约束、不再警示 |
| 真实 worktree | `recordTaskWorktree` 写 `branchSource=worktree` 并保留路径/基线/分支；供 `worktree status`、合并提交和清理登记。不是普通任务写权限；删除分支后清为 `unbound` |
| 进度页展示 | 顶部仍显示项目当前检出分支作环境信息；任务行不再显示“绑定分支”“未绑定分支”或错分支红警示；`/api/progress` 不再输出 `branchMismatch` |

读取归一化不是破坏性重写历史证据：旧 SQLite 行的原始 JSON 可能保留旧字段直到该任务下次保存，但 CLI、服务、页面、导出校验等所有正式读写路径都经过 `normalizeTask`，不会再把旧值当约束。归档记录同样归一化，`doneBranch` 和验收证据不删除。

### 2.3 取舍与边界

- 该改动明确放弃“按分支阻止错附证据”的硬保证，因为用户要求普通任务与分支无关，且该保证误伤已完成记录和正常使用。证据是否真实仍由执行者写回和独立验收负责；`doneBranch`、git 历史、实际测试输出只是可核对事实，不替代诚信。
- ptask 仍不自动切分支、merge/rebase；并行 Agent 可继续显式使用独立 worktree。worktree 的分支字段只用于簿记，不再充当写入门禁。
- CLI `task create/update --help`、`schema` 的 `--branch` 文档同步：说明它为可选参考、update 可传空清除。旧 `ptask create` 兼容别名行为由同一模型生效。

### 2.4 验证

- **归一化纯测试**：旧无分支为 unbound；`git/legacy/unknown` 自动/旧绑定清除；带 `doneBranch` 的旧完成记录保留历史完成分支；`explicit` 参考保留；带 `worktreePath/worktreeBase` 的真实工作树保留并标 `worktree`。
- **真实 git 矩阵**（临时仓，默认分支 `main`→`feature/test`→detached HEAD）：
  - 无分支、参考 `release/next`、临时参考三种建单；跨分支修改标题/备注/优先级、给参考分支父任务添子任务均成功。
  - `update --branch ""` 成功清空；`claim_batch` 同时认领无分支和带参考分支任务；进展/决策/待决、阻塞/解除全部成功。
  - 在 `feature/test` 完成无分支任务记录 `doneBranch=feature/test`；detached HEAD 下更新/进展/释放后可重新批量认领，完成任务成功且 `doneBranch=null`；带 `release/next` 参考的任务不被强制切分支，detached 完成也不伪造 `doneBranch=release/next`。
  - 静态断言 `service.js` 不再有 `BRANCH_MISMATCH/assertTaskBranch/BRANCH_GUARDED`，`model.js` 不再按 `task.branch !== branch` 过滤批量选择。
- **目标仓观察**：从另一个 `caller-main` 仓库通过 `--root` 操作目标仓 `target-feature`，新任务不继承调用者或目标分支，完成只记录目标实际 `doneBranch=target-feature`，之后仍可更新。
- **回归**：`model.test`、`worktree.test`、`superagent.test`、`progress-view`、`cli-v2` 等相关子集通过；真实 `T-0268` 现输出 `branch=null/unbound, doneBranch=feat/ui-calm-redesign`，旧 `explicit` 记录留作中性参考。

## 3. 任务开始时自动展示右侧实时看板

### 3.1 旧观察器的问题

4.2.0 的观察器逻辑是：每个任务模式 session 记 `signature/tabId/pendingOpen`；首次 `hasTasks=true` 或之后签名变化就关闭自己的旧标签，再 `openTab` 新建。它能“显示”但不精确：

1. 只有历史/待开始任务时首次也会打开，即使没有正在进行的工作。
2. 写进展、决策、完成、修复身份等任何改签名的动作都会关闭重开，页面约3秒自刷新已足够，重开反而丢失滚动/展开、抢走用户正在看的标签。
3. 用户收起右栏后旧逻辑无法只把已有页面重新展开；它依赖关闭再新建。
4. 用户关闭后的重开条件是“下一次任意写回”，而不是“下一次真正开始任务”。

### 3.2 新触发规则

Host `/progress-watch` 原有只读投影已经包含 `activity.doing`（仅任务 ID，不含标题/进展）。4.4.0 无需增加敏感数据或新的写入通道，客户端按当前挂载 session 维护 `{ doing:Set, tabId, pendingOpen }`：

| 观察到的变化 | 行为 |
|---|---|
| 首次成功观察 task-mode 且 `doing` 非空（例如会话已有进行中任务时重新挂载/进入） | 请求展示：有自有标签则置前/按需展开，否则新建一个 Browser 标签 |
| 后续 `doing` 集合出现此前没有的 ID（`start`；或 `claim`/`unblock` 使任务进入/恢复 doing） | 同上，自动展示 |
| `doing` 为空、只有 open/blocked/done/归档历史 | 不打开、不抢焦点 |
| 仅创建任务、分工、写进展/决策/待决/备注、普通完成、自动回收、同批 doing 的其它写回 | 不触发、不重建、不切标签；页面自己可见3秒/后台10秒刷新 |
| 用户收起右栏或切到其他标签 | 普通写回不改变现状；只有下一次新任务进入 doing 才重新 `focus`，折叠时再展开 |
| 用户手动关闭本插件标签 | 记录不可找回；当前任务继续运行/普通写回不强行重开；下一次新任务开始才新建自有标签 |
| 进度 URL 暂不可用 | 保留 `pendingOpen`，不发坏标签；地址恢复后的成功轮询完成展示，无需再发生写入 |
| 非 task-mode / preset 查询失败 / 网络失败 | 静默忽略，不抛到对话、不打开页面；离开时保留自有标签归属并清掉触发基线，返回时若有 doing 可重新展示同一标签，不重复新建 |

### 3.3 DSH API 对照与用户控制

- 已从安装版 DSH `@deepseek-ai/dsh-client-ui-sidebar-right` 源码确认：`openTab('browser')` 新建并聚焦/展开；`focus(tabId)` 只是切到已有标签，折叠时不会自行展开；`isExpanded()` 可查询；`toggleExpanded()` 在折叠时展开并聚焦当前标签；`tabsIn(sessionId)` 可识别已存在的自有标签。因此旧逻辑并非 API 不可用，而是调用方式粗放。
- 新实现优先复用 `record.tabId` 且仍存在于 `tabsIn(sessionId)` 的自有 Browser 标签：`focus` → 若 `!isExpanded()` 再 `toggleExpanded`。不关闭/重建该页面，滚动位置、展开状态和已加载脚本保留；页面自身的3秒轮询负责刷新数据。只有旧 Host 没有 `focus` 时才回退为仅重建自己的标签。
- 观察器从不关闭/替换/聚焦用户的其它标签。所有新开标签都来自 `sidebar.openTab('browser', {params:{url}})`，并立即/异步捕获新标签 ID。
- **出现时机**：由4秒低频观察发现开始事件，随后页面取数；不是毫秒级事件推送。若任务在两次轮询之间开始又立即结束，可能从未被观察到 doing，此时不弹出是合理降级；仍在运行的任务会在下一次成功轮询展示。
- **收起与关闭**：保留 DSH 原生的右栏折叠、标签切换和关闭操作，不增加页面内自造关闭权限。规则是“新的任务开始才主动展示，其余时间尊重用户”；重新打开页面则回到默认折叠历史状态。

### 3.4 自动化场景

`test/client.test.mjs` 使用模拟真实 API 的 `sidebarRight` 服务（openTab 聚焦并展开、focus 不展开、toggleExpanded、tabsIn、close、active）覆盖：

- 初始只有历史/创建任务不打开；第一批 `doing` 打开并置前；普通 progress/decision/完成等签名变化不重开不抢焦点。
- 用户切到 `user-notes` 后普通更新不抢；第二个任务开始才 focus 回自有 `tab-1`，标签数量不增加。
- 用户收起右栏，普通更新保持折叠；第三个任务开始调用展开恰好一次，继续复用同一标签。
- 用户关闭 `tab-1` 后其他任务完成/写备注不重开；新任务 `started-4` 才新建 `tab-2`，`user-notes` 仍保留且没有任何 close 调用。
- 网络失败不抛出、不消耗待展示；标准模式不触发；返回任务模式且 work 仍运行只 focus 已有 `tab-2`，不重复开。
- 空项目→仅创建→开始但 URL 不可用（不打开）→同签名 URL 恢复后自动打开；切换已运行的其它会话按新 sessionId 展示各自看板。

## 4. 实时进度的状态顺序与历史折叠

### 4.1 投影字段与分组

`lib/progress-data.js` 新增：

- `group` / `statusLabel`：页面主分组与中文标签。
- `historicalDone: boolean`：仅历史已完成任务为 true。
- 顶层 `workStartedAt`：计算基线 ISO 时间或 `null`。
- `summary.recentDone`、`summary.historicalDone`：当前完成与历史折叠完成数量；`counts` 保持原状态口径。

| 台账事实 | `group` | 页面标签/行为 |
|---|---|---|
| `status=doing` | `doing` | 进行中；真实活跃且有近期有意写回时自动展开最近最多6条更新；过期则折叠提示待核对 |
| `status=open` 且 `effectiveStatus≠blocked` | `open` | 待开始；一行折叠详情，可点开 |
| `status=blocked`，或 `status=open` 且 `effectiveStatus=blocked`（依赖阻塞） | `blocked` | 阻塞；时间线红点、红标签。**只改视觉归组/标签，不修改台账的 open 状态或依赖事实** |
| `status=done` | `done` | 已完成；仅非历史完成直接显示，历史完成进入默认折叠组 |
| `status=cancelled` | `cancelled` | 已取消；排在最后，不冒充已完成，不进入历史折叠组 |

排序以 `GROUP_RANK` 为第一主键，优先级 P0、最近更新、stale 或手工展开都不能跨组提前。组内规则：done 先非历史后历史，再各按 `doneAt` 倒序；其它按 `updatedAt` 倒序、ID 升序稳定收尾；doing 的过期告警只影响同组内部。统计条也按页面组计数：依赖阻塞的 open 任务计入“阻塞”而不是“待开始”；“已完成”总数仍包含折叠的历史项；里程碑进度和归档口径不变。

### 4.2 基线定义与边界

`workStartedAtMs = max(claimedAt)`，取台账中全部未归档任务里最新的真实开始认领时间；没有有效 `claimedAt` 时为 `null`。判定严格为：

`historicalDone = (status === 'done') && (baseline === null || doneAt 无法解析 || Date.parse(doneAt) < baseline)`

| 情况 | 结果 | 理由 |
|---|---|---|
| 旧任务在最近一次新任务开始前已完成 | 历史，默认折叠 | 就是用户指出应避免干扰的历史 |
| 任务与当前进行中的工作并行，在最近开始之后完成 | 非历史，直接可见（最新完成在前） | 属于当前工作窗口的新结果，应能直接看到 |
| `doneAt` 恰好等于基线 | 非历史可见 | “开始前已完成”用严格小于；同一毫秒不当作更早 |
| 项目从未有任何有效开始时间 | 所有 done 均为历史 | 无当前工作窗口，默认不展示完成噪音 |
| done 缺失/非法 `doneAt` | 归为历史 | 不猜测时间；仍可展开查看真实证据 |
| open/blocked/cancelled | 永不标历史 | 折叠只针对已完成历史 |
| 最新 doing 被回收/释放且 `claimedAt` 清空 | 基线回退到次新的真实开始时间；已完成后仍可见性随事实重算 | 不保留伪造活动基线 |

### 4.3 页面交互与状态

- 页面顶层任务列表只渲染非历史任务；到首个历史完成的位置插入 `<section class="history-done">` 折叠组按钮“▸ 展开历史已完成 N 项”，其内按投影顺序是绿点各完成行及可继续展开的版本/完成证据。展开后按钮变“▾ 收起历史已完成 N 项”，出现说明“这些任务在最近一次任务开始前已完成，默认收起；时间线仍保持只读”，随后渲染真实历史行。折叠后行不留在 DOM，按钮位置仍在已完成排序段。
- 强制初次 `historyExpanded=false`。点击只切换这个页面内存布尔值并强制重绘，不写服务器/任务/统计；3 秒静默轮询有新提交时重绘仍保留用户选择的手工任务展开 `expandedOthers` 与历史组展开状态。整页刷新/重新打开恢复默认收起，`localStorage/sessionStorage` 均未使用。
- 所有新增文本继续 `textContent`；按钮有 `aria-expanded/aria-controls`、数据属性 `data-task-id/data-task-group/data-historical-done` 便于可访问和回归；窄屏420px无横向溢出。
- 历史完成任务仍计入顶部数字、里程碑卡和已有详情接口；折叠只是实时列表的阅读减负，不是归档、删除、取消或降低验收状态。

### 4.4 真实项目快照

41739 服务读取真实 `dsh-project-task`：

- `T-0271` 正在交付时：1 进行中（T-0271 置顶且自动展开真实开工更新）、7 待开始、1 阻塞（依赖阻塞 T-0229 归组）、50 已完成全部是最近一次开始 T-0271 之前完成 → `historicalDone=50`，底部按钮“展开历史已完成 50 项”。点击后真实 DOM 显示50条历史行，再收起恢复0行；全过程无分支警示、无横向溢出。见 [真实折叠截图](assets/iteration-4.4/real-progress-collapsed.png) 与 [真实展开截图](assets/iteration-4.4/real-progress-expanded.png)。
- 随后开始 T-0272：`workStartedAt` 更新为其认领时间；`doing=1`、`open=6`、`blocked=1`、`done=51`，`recentDone=0`、`historicalDone=51`，刚完成的 T-0271 与更早完成项一起成为历史。这验证基线与排序会随真实提交更新，不是写死演示数据。
- DSH 桌面窗口真实右栏也已目视核对：显示新版「项目进度」题头、进行中 T-0271 展开更新、下面待开始/阻塞行与底部“展开历史已完成 50 项”，未出现旧红警示。桌面整窗截图同时包含会话正文，未作为公开仓库资产提交；入库的是独立 Edge 对同一真实只读页面的截图和不含真实项目的隔离夹具截图。

## 5. 验证矩阵

| 验证 | 结果 |
|---|---|
| 全量 `node --test` | **135 tests / 135 pass / 0 fail**（约20.3秒，exit 0） |
| 分支契约 | `branch-awareness` 3/3，真实 git 矩阵全部通过；相关 model/worktree/superagent/progress-view/cli-v2 子集通过 |
| 进度投影/静态 | `progress-view` 4/4：纯分组与边界、历史严格小于基线、真实9任务状态序列（含 effective blocked）、HTML/CSS/JS 自包含/无分支警示/折叠标记/无状态文案 |
| 客户端观察器 | `client.test.mjs` 16/16；2项重写场景覆盖触发/不触发、focus、折叠展开、关闭后重开、失败静默、切模式与会话 |
| 真实 Edge 详情/进度 | `browser-progress.test.mjs` 1/1；`browser-detail.test.mjs` 1/1；联合相关 progress-watch/progress-view/client/org-progress/reclaim 子集 30/30 |
| 真实浏览器交互 | 420×900、系统深色主题：初始顺序 doing→待开始→阻塞→done，历史按钮 `aria-expanded=false`、DOM无隐藏行；点击展开出现2条历史且顺序不变，滚动底部；再点收起恢复；真实 CLI 写入新进展后由页面轮询刷新，历史仍展开且手动展开的完成项仍保留 |
| 生产只读服务 | 重启后 `/api/health`：`version=4.4.0, pid=23132, host=127.0.0.1, port=41739, readOnly=true`；真实投影/静态资源无旧分支警示；登记健康 |
| 代码卫生 | `node --check` 覆盖改动JS；`git diff --check` exit 0 |

隔离夹具真实浏览器证据（420×900，含待开始/依赖阻塞/实际阻塞/近期完成/历史折叠）：

- [默认折叠的任务列表](assets/iteration-4.4/progress-4.4-collapsed.png)：1进行中、2待开始、2阻塞、3已完成（其中2项折叠）。
- [展开历史已完成](assets/iteration-4.4/progress-4.4-expanded.png)：当前任务仍在顶部，历史两行在底部展开并可独立查看证据。

## 6. 缺陷与优化台账

| 编号 | 发现 | 处理与防回归 |
|---|---|---|
| D-01 | 普通建单自动继承 git 分支并持久化，任务被隐式绑定 | 创建不读分支；旧自动/legacy读取归一化；真实旧任务核验 |
| D-02 | 跨分支/detached 的多种写回被 `BRANCH_MISMATCH` 拒绝，批量认领被过滤 | 整体删除守卫与过滤、更新模型/服务/批量；真实 git 全流程矩阵 |
| D-03 | `update --branch ""` 被判无效，无法清除旧参考绑定 | 允许空字符串清除为 `null/unbound`；非法非空仍拒绝；CLI 文档同步 |
| D-04 | 已完成旧任务仍在进度页显示“错分支将被拒绝”红警示 | 移除 `branchMismatch` 投影及任务分支/未绑定警示；真实旧数据与静态回归断言 |
| D-05 | CLI help/schema 没记录 `--branch`，用户/代理不知道可选项语义 | `FLAG_DOCS.branch` 与 task create/update flags/usage 补齐 |
| D-06 | 观察器任何签名变化都关闭旧标签重开，进展写回也抢焦点 | 只看 `activity.doing` 新增；普通写回不触碰侧栏 |
| D-07 | 已有自有标签时被关闭重建；无法只展开已收起右栏 | 按DSH源码语义 `focus` + 折叠时 `toggleExpanded`，不重建；旧 Host fallback |
| D-08 | 离开任务模式丢记录，返回时重复新开 | 暂停触发保留 `tabId` 并清基线；返回有 doing 时 focus 同一标签 |
| D-09 | 投影排序按 expanded/stale/time 混合，状态顺序不稳定 | `GROUP_RANK` 为第一主键；P0 待开始也不会超过 doing |
| D-10 | 依赖派生的 blocked 仍显示为待开始且排在待开始组 | `progressGroupOf` 将有效阻塞归 blocked；原始状态仍 open，只改投影与样式/统计读数 |
| D-11 | 50 条历史完成直接展示，淹没正在做的工作 | 最新真实开始基线 + 严格早于基线折叠为可展开历史组；近期完成保留可见 |
| D-12 | 手动展开/历史展开在3秒轮询重绘时可能丢失 | UI状态独立于数据，内存保持；真实 Edge 等真实 CLI 新写回触发轮询后验证两处展开都保留 |
| O-01（验收工具） | 用 PowerShell `foreach` 对约129个任务逐个 `ptask task get --json` 做历史归属审计，N+1冷启动超过3分钟 | 该审计非交付必需且按用户名归属不可靠；改用单进程时间轴/直接SQL时间窗。实测 `ptask timeline --all --limit 200 --json` 约0.36秒返回最近200条，足够核对本窗口；后续可产品化 `--since/--by/--task-list` 服务端过滤。未将该慢脚本作为产品功能或阻塞项。 |

## 7. 边界与后续注意

- **分支**：取消的是普通任务的强制绑定，不是 git 工作流本身。需要并行隔离时仍应使用独立 worktree；需要保护主分支时由 DSH/git 权限或仓库规则处理，不由 ptask 台账假装成授权系统。`doneBranch` 是观察值，不证明每行代码来自该分支。
- **自动展示**：依赖 DSH 任务模式 + 新 Client + 插件已加载 + 只读服务可用；4秒观察/页面3秒刷新是尽力而为，不保证毫秒级同步。旧 DSH 进程如果仍加载旧 Client，会继续旧的重开逻辑；需重载插件/重启 DSH。只读服务已重启为4.4.0；普通独立 ptask/其它工具不受影响。
- **历史分组**：基线是项目级台账时间事实，不是浏览器/会话开始时间，也不是 AI 主观判断“旧任务不重要”。多个并行任务时以最新一次开始为准；历史完成始终可展开并保留全部统计/证据/归档状态。刷新/重新打开页面回到默认收起是刻意选择，不持久化 UI 偏好。
- **文档历史**：此前 `ITERATIONS*.md` 保留当轮真实实现与验证记录，不回写过去；当前行为以本文件、README 与更新后的 PROJECT-LEADER/DETAIL/HELP/INSTALL/STANDALONE/SUPERAGENT、任务模式提示词和技能参考为准。4.3.0→4.4.0 的旧交接描述由对应历史文档负责，不应作为现行分支权限说明引用。
