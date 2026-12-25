# Git 交付去向后台监测

> 适用版本：当前工作树（`ptask git sync`）。目标：让已完成任务在详情页直接看到交付提交、完成时分支、本地/远端主分支与活跃分支包含状态，尽早发现只在本地分支、已非活跃或无法核验的交付，防止漏合并导致代码遗漏。

## 1. 边界

- **后台唯一写入口**：`ptask git sync` 计算并写入 SQLite 的 `git_repo_sync`、`git_task_state`。
- **详情页只读 SQLite**：`/api/detail` 的 `task.git` 来自上述两张表与任务完成快照，不在请求中调用任何 git 命令。
- 后台只做 `git fetch --prune --no-tags <remote>`（更新远端跟踪引用）与只读查询；不合并、不推送、不改工作树、不删除分支。`--no-fetch` 时连远端也不访问。
- git 抓取、网络或对象缺失只记为 `unknown` / `scan_ok=0`，保留上次任务判定，不降级成“未合并”。

## 2. 完成时快照（T-0330）

`done` / 补记完成时除兼容字段 `doneVersion`、`doneBranch` 外，新增：

| 字段 | 含义 |
|---|---|
| `doneVersionSource` | `git`（自动短哈希）/ `manual`（显式版本标签）/ `none` |
| `deliveredCommit` | 仅自动 git 模式保存的完整 40 位提交；人工标签绝不冒充提交 |
| `deliveryCapturedAt` | 快照采集时间 |
| `doneBranch` | 完成时实际检出分支，仅作历史事实，不是合并状态 |

未提交的工作区改动不在 `HEAD` 提交中；该快照只描述提交，不声称覆盖脏工作区。

**没有结构化快照的旧任务／显式版本**：`--version` 显式传入的短或长十六进制值（如 `ca86287`）若能在本机解析为真实提交，也按该提交核验并把短哈希还原为完整提交；`v1.2.3` 这类发布标签仍记为 `manual_version`，不能冒充提交。人工版本只有被 Git 明确解析为 commit 时才参与合并状态判断。

## 3. 后台命令与调度

```powershell
ptask git sync --json                 # 默认每周期单次 fetch，写 SQLite 后退出
ptask git sync --no-fetch --json      # 离线/沙箱/真实仓库只读核验：不访问远端
ptask git sync --watch --interval 300 # 常驻每 5 分钟；建议由系统计划任务或常驻进程调用
ptask git sync --limit 30 --active-window-days 14 --risk-hours 24
```

- `--limit` 默认 30：只是活跃分支候选预算；**不是遗漏判定全集**。包含判定仍遍历全部活跃分支，所以排在第 31 位之后的活跃分支同样能让任务保持 `tracked`。
- 活跃分支：非默认分支，tip 的 committer date 落在窗口内（默认 14 天）。远端跟踪与本地同名分支取较新的 tip；同时间优先远端。默认分支本身不列入活跃候选。
- 主分支：优先 `--main-branch` / `config.git.mainBranch`，否则从远端 HEAD 推断，再回退 `main`/`master`/当前分支。远端引用基于上次成功 fetch。
- 远端名：不再写死 `origin`。`resolveRemote` 按“显式选项 → `config.git.remoteName` → 存在 `origin` 则优先 `origin` → 仓库实际配置的第一个远端”选择，并据 `git remote` 实际列表判断该远端是否存在；没有远端的本地仓库才按无远端处理。多仓工作区对每个嵌套仓库分别解析，因而不同仓库可使用各自的远端名。远端主分支的包含判定必须针对这个真实远端（例如 `<真实远端>/<默认分支>`），否则会把已经进入远端主分支的分支误报为未合并/孤独分支。

### 自动刷新：不用手工启动 watch

生产只读服务 `ptask detail serve`（包括 `ptask progress link` 自动拉起的服务）内置后台刷新，不自带单独守护进程，也不依赖用户先运行 `ptask git sync --watch`：

- **启动即刷新**：服务开始监听后立即异步跑第一轮，不等页面请求，也不阻塞 HTTP 响应；启动后刚完成的任务通常在一个刷新周期内变成已核验状态。
- **默认周期 5 分钟**（`DEFAULT_GIT_REFRESH_INTERVAL_MS = 300000`）。可在启动环境设 `PTASK_GIT_REFRESH_MS` 覆盖测试/特殊部署；手动 `ptask git sync --watch --interval 300` 仍保留给不运行详情服务的场景。
- **刷新全部已登记的单仓项目，不是只刷新当前会话目录**：读取全局登记并逐个 `syncGitDelivery`（含当前未打开页面的有效项目）；根不是 Git 仓库的普通目录和多仓工作区直接跳过，不写失败行。无效登记也跳过。任何页面请求仍然只读 SQLite，不在请求里跑 Git。
- **单飞、可停止**：同一 monitor 不允许两轮重叠，一轮结束后再排下一个定时器；服务关闭时清除定时器。某仓 fetch 失败只记录失败并保留上次任务判定，下一周期重试，不影响其它项目或 UI。
- **实测频率与耗时（2026-12-25，本机真实仓库 + GitHub SSH remote）**：重启加载自动 monitor 后，从发出启动到 `T-0337` 快照变为 `local_main_only`、`stale=false`、`scanOk=true`、记录完整提交 `ca86287…` 共 **8.69 秒**（包含 fetch 与已登记单仓首轮）。仅 `--no-fetch` 时，优化前 103 项约 110 秒；优化后首次重算全量 **4.35 秒**，仓库与任务摘要未变的第二次 **2.34 秒**（103 项全部复用、updated=0）。之后每 5 分钟自动重复；耗时随仓库提交数、活跃分支数和远端网络变化，页面不会等待它完成。
- **全量→增量的落盘记录**：每个项目在 `git_repo_sync` 保存 `fingerprint`（默认分支、本地/远端主分支 tip、全部引用 tip 与活跃状态）、`scanned_at`（最后刷新时间）；每个任务在 `git_task_state` 保存判定 `fingerprint`、`checked_at`（结论最后重算时间）、`evidence.inputSignature`（任务交付摘要/分支/版本来源签名）。**没有记录、指纹格式变化或仓库指纹不一致时全量重算受影响项目；仓库指纹一致且任务签名未变时直接复用旧结论，不重跑该任务的 Git 查询也不重写任务行**。`scanned_at` 仍作为每轮刷新心跳更新，所以页面能区分“任务结论很久未变”与“后台很久未刷新”。
- **为什么能这么快**：只读短哈希用一次 `git cat-file --batch-check` 批量还原；主分支、远端主分支及各活跃分支各跑一次 `git rev-list` 得到内存可达集合，再判断任务提交是否包含，不再为每个任务分别启动多次 `merge-base`/`branch --contains` 子进程。仓库全部引用、活跃窗口状态和任务交付摘要都没变时直接复用上次结论；任一提到的 ref tip、活跃状态或任务版本/分支变化都会使指纹失效并重算。每个周期仍会 `fetch` 并读取各仓引用以发现变化，这部分不因任务缓存而跳过；若远端不可用则保留上次任务结论。

## 4. 交付状态

| 状态（后台判定） | 含义 | 详情页短徽标与颜色 |
|---|---|---|
| `mainline` | 已包含于远端主分支；无远端时包含于本地主分支 | 绿色 `已合并主分支` |
| `local_main_only` | 本地主分支已包含，但尚未确认远端主分支包含 | 琥珀色 `仅本地主分支`；分支优先显示主分支 |
| `tracked` | 未进主分支，但至少一个活跃分支的 tip 历史包含交付提交 | 蓝色 `活跃分支`；分支显示记录的最后所在分支，缺失时回退到仍包含它的活跃分支 |
| `orphaned` | 未进主分支，且已验证不被任何活跃分支包含；归属分支补查后仍无活跃去向 | 红色 `疑似遗漏`，并保留一行风险起始/提醒任务 |
| `unknown` | 人工发布标签/非提交标签/提交不可解析/主分支引用缺失/尚无检测 | 灰色 `待核验`；有已记录版本或分支时只展示事实，否则整块隐藏 |

五种状态必须用不同颜色区分，但详情卡只显示一个短徽标：精确解释放 `title` 悬停；不再输出大段“请推送/请合并”建议、本地/远端包含关系 chips 或“暂无法判定/不代表未合并”等例行免责声明。

判定为祖先关系：`git merge-base --is-ancestor <交付提交> <目标引用>`。squash merge/rebase 后原提交不再是主分支祖先，需要平台合并记录或显式登记的合并提交补充，不可仅凭祖先否定。

每个任务保存 `fingerprint`、`checked_at`、`risk_since`、`alert_task_id`。仓库引用与任务判定均未变时不重写任务行；仓库 `scanned_at` 作为扫描心跳，详情页超过 15 分钟标记“数据可能已过期”。

## 5. 遗漏补查、计时与提醒

1. 未命中主分支和活跃分支的交付提交先记为待确认，不因 top-N 截断定案。
2. 对归属分支（`doneBranch` 或已登记工作树分支）查 tip、是否包含交付提交以及交付后提交数；若该分支已有新提交且仍在活跃窗口，回到 `tracked`。恢复或未知会清除/暂停计时。
3. 首次可靠确认 `orphaned` 的时间写入 `risk_since`。连续满宽限期（默认 24 小时，`--risk-hours` 可配）仍为 `orphaned`，以系统身份“分支监测”创建一条 P1 通知任务，标题 `[分支提醒] <原任务> 交付提交 <短哈希> 疑似遗漏`，正文包含原任务、完整提交、归属分支、风险起始与检测时间。
4. 通知任务通过 `alert_task_id` 幂等关联；同一任务持续遗漏不会重复建单。**原任务状态、证据、负责人均不改变**，不偷偷重开为进行中或阻塞。告警任务自身是未开始任务，不属于交付监测范围。
5. 抓取失败保留上次任务判定和告警关联，不误报也不清空风险历史。

## 6. 详情页展示

- 首位（已完成/归档任务结论卡底部“交付去向”）：标题 + **一枚精简彩色状态徽标**（绿色已合并主分支／琥珀色仅本地主分支／蓝色活跃分支／红色疑似遗漏／灰色待核验）+ 客观事实——交付提交短值（悬浮完整 SHA）或版本标签、“分支”（不再叫“完成时分支”）、检测时间及真正的过期/同步失败提示。常规状态不再输出长段推送建议或本地/远端/活跃分支包含 chips；红色 `orphaned` 额外保留一行风险持续时间与提醒任务。
- **分支名的取值规则**：提交已被本地或远端主分支包含时优先显示主分支名（即使完成时记录的是 feature 分支）；尚未进入主分支时显示该任务最后所在分支（快照 `sourceBranch` / 记录 `doneBranch`），若该记录缺失则取仍包含提交的活跃分支；都没有才写“未记录”。分支只作交付事实，不是写入门禁。
- 次要（技术与归档信息折叠）：完整交付提交、工作树登记的合并目标/合并提交/时间、工作树是否已清理、交付状态检测时间。
- 未完成任务不显示未合并；没有后台快照时不显示空警告，不触发 git。
- **旧记录与未同步项目的只读兜底**：任务自身已记录 `doneBranch` 或完整交付提交、但该项目尚无 `git_repo_sync` / `git_task_state` 快照时（常见于其他历史项目），仍显示“交付去向”：灰色 `待核验`、有意义的版本标签（或已记录交付提交）与“分支”，不输出“暂无法判定/未合并/已推送”等长文案，也不伪造检测时间或合并结论。`HEAD`、未提交等占位版本仍不显示。若任务既无快照也无任何已记录分支/交付提交，则整块隐藏。

### 多仓库工作区的分支显示

有些项目登记的根目录只是会话区，根目录本身没有 `.git`，其直属子目录才是实际仓库，且同时放着同一仓库的多个链接工作树。进度页采用如下口径：

- 根目录自身是 git 仓库（或位于仓库内）时，保持原单仓库展示：`分支 main`。
- 根目录不是仓库时，只读扫描直属子目录的 `.git`（纯文件系统读取，不启动 git），通过 `commondir` 把主检出与链接工作树归为同一仓库。
- 每个仓库显示一个紧凑芯片：**主检出文件夹名 · 当前分支**；链接工作树不逐一铺开，只显示“另有 N 个工作树”，悬停说明统计口径。例如一个包含 `api`、`web`、`worker` 的多仓工作区会显示 `api · feature/api-permissions`、`web · feature/web-checkpoints`、`worker · feature/worker-cleanup`，以及 `另有 3 个工作树`；以上名称仅作格式示例。
- 实时进度页与详情应用的“项目总览”共用同一份 `repositories` 上下文，都显示主检出仓库的分支芯片与工作树数量；单仓库仍保持原“分支 main”。该展示仅用于只读上下文：不改变任务分支提示、不做写入检查、不把链接工作树分支当成主检出分支；API 只输出仓库文件夹名、分支名与工作树数量，不输出宿主机绝对路径。长分支名在芯片内省略并保留完整 `title`，窄屏可换行且无横向溢出。

### 项目进度页的“分支状态”（以分支为主体，仅总览显示）

`/api/progress` 的 `branchGraph` 只读投影仓库分支本身，**以分支为主体，而不是以任务为主体**：数据来自后台扫描写入 `git_repo_sync.branches_json` 的分支级快照，请求只读 SQLite，**不在页面请求里运行 Git**。每条记录对应一个真实存在的分支引用（本地分支与配置远端的同名跟踪分支合并为一个分支主体，取较新 tip，同时间优先远端；仅远端存在的分支也计入并标“仅远端”）。已完成任务、任务标题、里程碑、负责人不再进入这个面板；`git_task_state` 仍只服务任务详情的“交付去向”。`repo` 只含默认分支、远端名、检测时间、过期/失败标记，不含宿主路径。

**项目根目录自身没有 `.git`、但直属子目录有 Git 仓库时（多仓工作区）**：

- 发现规则与进度页顶部仓库芯片共用同一套纯文件系统分组（`discoverWorkspaceRepositories`）：扫描根目录直属子目录的 `.git` 标记，通过 `commondir` 把链接工作树归到其主检出仓库；每个主检出只作为一个仓库主体，按文件夹名排序。普通文件/非 Git 子目录忽略；完全没有嵌套仓库的纯文件夹仍按 `not-git` 跳过且不写失败行。根目录自身位于某个 Git 工作树内时保持单仓库路径，不把子目录里的嵌套仓库当成工作区。
- 后台自动刷新 `git-refresh.js` 不再跳过“根目录非 Git 但含嵌套仓库”的注册项目，会对每个嵌套主检出分别调用工作区分支扫描；`ptask git sync` 也自动走同一分支。每个嵌套仓库独立解析自己的真实远端名、默认分支、全部本地/远端跟踪引用并计算 `merged/merged_elsewhere/local_only/unmerged/unknown`、`mergedInto/contains` 与孤独标记 `lonely`；链接工作树检出的分支通过共享 `refs/heads` 出现在所属主检出仓库中。一个仓库的分支绝不混入另一个仓库，跨仓库不存在“已合并进”关系，孤独分支也只在所属仓库内部判定。
- 工作区没有项目级交付提交，因此只写分支快照，不生成任务级 `git_task_state` 判定或 24 小时遗漏提醒；原任务详情机制不变。某个嵌套仓库 fetch/扫描失败时，该仓库保留上次分支快照并标 `scanOk=false`，其余嵌套仓库继续正常刷新；整体 `scan_ok` 为 false 并在对应仓库面板显示“后台核验失败”。
- `/api/progress` 的 `branchGraph` 在工作区返回 `workspace:true`、顶层 `repo:null/trunk:null/items:[]`、`counts` 为所有嵌套仓库的合计，以及 `repositories:[{ name, repo, trunk, scanned, counts, items }]`（按仓库文件夹名排序）。单仓库项目保持原顶层 `repo/trunk/counts/items`，并同样附带只含一项、`name:null` 的 `repositories`，调用方可用同一种循环读取。任何层级都不输出宿主机绝对路径。
- 总览的“分支状态”只出现一次：标题与顶部彩色计数芯片使用工作区孤独分支合计；其下为每个嵌套仓库各渲染一个仓库面板（`h3` 文件夹名 + 该仓库自己的默认分支/远端/分支总数/检测时间/失败或待核验标记 + 自己的孤独分支时间轴）。某仓库没有孤独分支时保留该仓库面板并显示“暂无孤独分支”。各仓库的孤独分组折叠状态独立保存在内存；某个仓库新增/解除孤独分支经轮询重绘后，其他仓库及用户已折叠的分组保持不变。只有一个嵌套仓库的工作区同样显示该仓库名称，因为项目根目录不是仓库。协作视角仍完全不显示分支内容。

**归并关系与孤独分支如何判定**：后台 `syncGitDelivery` 对每个目标分支 tip 执行只读 `git for-each-ref --merged=<tip>`，等价于祖先可达性，不修改任何引用。每个非默认分支独立判定，并写入布尔标记 `lonely`（默认分支恒为 false）：

| API `state` | 判定 | `lonely` | 进度页是否显示 |
|---|---|---|---|
| `merged` | tip 已被默认分支包含：有远端时以 `<真实远端>/<默认>` 为准；无远端时以本地默认分支为准 | `false` | 不显示（已到达主分支） |
| `merged_elsewhere` | 未进默认分支，但 tip 已被另一个非默认分支的 tip 严格包含（同 tip 不算互相合并）——有后续分支接续了它 | `false` | 不显示（已合并进其他分支） |
| `local_only` | 仅被本地默认分支包含，远端默认分支尚未包含 | `false` | 不显示（已合并进本地主分支） |
| `unmerged` | tip 既未被本地/远端默认分支包含，也未被任何其他分支包含：合并关系图里的终点（出度为 0） | `true` | **显示为红色“孤独分支”**，不属于普通未合并待办 |
| `unknown` | 缺少可用 tip/主分支引用而无法判定，或旧快照只有 `{name,tip,...}` 没有分支级结论 | `false` | 不显示（不把无法核验伪装成孤独分支） |

**孤独分支（lonely branch）的完整口径**：

- **与主分支没有合并关系**：它的当前 tip 未被本地默认分支或远端默认分支包含，也从未通过任何下游分支到达主分支——不是“已经合并只差推送”，也不是“已合并到某个集成分支”。
- **是合并关系的终点**：没有任何其他非默认分支包含它的 tip，即没有后续分支把它接续合并走。它**可以**包含更早并入它的子分支（`contains` 非空）——例如 `feature/closed-child` 已合并进 `feature/integration`，而 `feature/integration` 自己再没有父分支接走，那么 `closed-child` 不孤独、`integration` 是孤独终点。卡片仍会列出“已并入的分支”，方便看出它承载了哪些旧工作。
- **共同祖先是分叉点，不是合并关系**：从 main 的某个旧提交分出来只说明有共同祖先；若这个 tip 从未被任何分支包含，也没有任何分支接续它，它仍是需要单独关注的孤独终点。判定只看当前快照里各分支 tip 的包含/被包含（合并）关系，不靠任务记录、分支名或猜测用途。
- `merged/local_only`（tip 已是主分支祖先）说明工作已到达 main，不孤独；`merged_elsewhere` 有下游接续，不孤独；`unknown` 证据不足，不标孤独。
- 旧快照条目没有显式 `lonely` 字段时，只读投影按同一规则用 `state === 'unmerged'` 兜底推导；新一轮扫描会持久化显式标记。

**进度页现在只显示孤独分支**：

- **更名与定位不变**：面板仍叫 **“分支状态”**，只在总览末尾、“近期完成”正下方出现一次；协作视角不显示任何分支内容。
- **只渲染孤独分支**：顶部计数芯片只显示非零的“孤独分支 N”（工作区为全部嵌套仓库合计）；不再把已合并进主分支、已合并进其他分支、仅本地已合并、待核验或普通未合并分支混入卡片、分组、计数芯片。其他分类仍保留在后台快照与 `/api/progress` 中供诊断和其他消费者使用，只是不在此面板展示。
- **每仓库一个孤独分组**：每个仓库面板仍显示自己的默认分支 · 远端、仓库分支总数“共 N 个分支”（仅作仓库规模上下文）、检测时间及过期/失败提示；其下只有一个可折叠的 **“孤独分支”** 分组（默认展开，各仓库独立记忆展开/收起），组标题右侧显示本仓库孤独分支数量，不再有“未合并与待跟进 / 待核验 / 已合并进主分支”等其他组。仓库没有孤独分支时显示明确空态 **“暂无孤独分支”**，不把其他分支拿来填充。
- **排序**：孤独分支按 tip 最近提交时间从新到旧、同时间按分支名排序，不再与任何其他状态混排。
- **孤独分支卡片**：红色 **“孤独分支”** 徽标与红色分支名/节点；顶部保留最新提交时间（悬停“最新提交于 …”），仅远端存在的分支附“仅远端”；事实行固定为 **合并去向：无后续合并，未进入主分支**、**最新提交**短哈希（悬停完整 SHA），若它自身承载了更早并入的分支则追加 **已并入的分支** 列表。卡片不出现任务标题、编号、详情链接、里程碑或负责人。若分支 tip 的补丁已通过 cherry-pick / squash 等价应用到真实主分支（`git cherry -v <主分支 tip> <分支 tip>` 将该 tip 标为 `-`），追加琥珀色事实 **内容状态：内容已在 <真实主分支>（补丁等价）**——按提交祖先判断它仍未合并，但按内容它已在主干，不能当作纯粹的未合并新工作；若检出该分支的工作树有未提交改动，再追加琥珀色 **工作区：N 处未提交改动（已跟踪 X，未跟踪 Y）**（`git status --porcelain` 的条目计数，干净工作树不显示）。这两项只补充事实，不自动提交、不清理、不改动工作树；用于区分“补丁已进主干但还有未提交改动”“仍在推进的脏分支”“干净等待合入”等实际情况。
- **左右交替时间轴与空间利用**：宽度大于 520px 时，每个仓库的孤独分组是一条中央竖轴加左右两列的紧凑时间轴——奇数条在左、偶数条在右并向下错开 16px，两条共享一行（第三条回到左侧下一行），红色节点落在中轴上并用短横线连接各自卡片；五条孤独分支由五张全宽卡片变成三行，548px 常见侧栏宽度仍保留双列且无横向溢出。仓库只有一个孤独分支时保持左轴全宽单卡片；`≤520px` 手机宽度回退为左轴单列纵向堆叠。
- **筛选与实时性**：分支是仓库级事实，不受“仅当前会话/仅看我的”任务筛选影响。轮询指纹包含各分支的名字/状态/tip/tipAt/mergedInto/contains、`lonely` 与仓库扫描心跳；后台把某条分支从孤独变为已合并进其他/主分支时，它会从本面板离开，新出现的终点分支会进入；用户已折叠的分组在重绘后保持折叠。面板只呈现分支事实，不代替合并操作或任务完成登记。
- **失败与兼容**：单仓库一次 fetch/扫描失败会把 `scan_ok` 置为失败并保留上次 `branches_json`；工作区按嵌套仓库分别保留上次分支快照并只把失败仓库标为 `scanOk=false`。面板用“后台核验失败”提示而不清空孤独分支；扫描过期只标“数据可能已过期”。旧版快照的非默认分支摘要没有可用 tip/状态时不会标为孤独分支。任务级 `orphaned` 24 小时建提醒任务的机制不变，但它是任务详情/提醒范畴，不进入分支面板。

- **只出现一次**：进度页已由五个重复视角收敛为两个——**总览**（项目现状与交付）与**协作**（人员、接手与核验）。分支状态是仓库级交付事实，只在**总览**出现一次，位置固定在总览末尾的“近期完成”下方；协作视角不渲染分支面板、不显示分支计数芯片、不把任务负责人当作分支属性。旧链接 `?view=outcome|delivery|execution` 不再有独立面板，打开时回退到总览。

## 7. SQLite 表

- `git_repo_sync(project_id PK, repo_root, default_branch, remote_name, scan_ok, scanned_at, error, fingerprint, branches_json)`：最近一次仓库扫描结果与完整分支级快照。单仓库的 `branches_json` 是数组，每个元素含 `name, isDefault, ref, remote, local, remoteTracked, localTip, remoteTip, tip, tipAt, tipMs, active, state, localMainContains, remoteMainContains, mergedInto, contains, lonely, patchEquivalent, patchEquivalentIn, dirty, checkedAt`；其中 `patchEquivalent=true` 表示 tip 补丁已由主分支中的等价提交应用（`patchEquivalentIn` 为真实主分支引用名），`dirty` 为 `{tracked, untracked, total}` 或 `null`（仅对被检出的孤独候选本地分支采集，不含工作树路径）；不再截断为 top-N 活跃候选摘要。多仓工作区存为 `{ version:1, kind:'workspace', scannedAt, repositories:[{ name, defaultBranch, remoteName, scanOk, scannedAt, error, mainTip, remoteTip, counts, branches:[...] }] }`，其中只有文件夹名与分支元数据，无宿主路径；单仓库扫描失败时保留旧 `branches_json` 仅把 `scan_ok` 标为失败，工作区则逐仓库保留。
- `git_task_state(project_id, task_id PK, delivered_commit, state, local_main_contains, remote_main_contains, main_ref, remote_ref, source_branch, source_tip_sha, source_tip_at, active_branches_json, evidence_json, reason, fingerprint, checked_at, risk_since, alert_task_id)`。
- 两表以 `CREATE TABLE IF NOT EXISTS` 增量创建；旧库打开即补齐，不改写旧任务 JSON。读取接口：`readGitRepoState`、`readGitTaskState`、`readGitTaskStates`。

## 8. 验证

- `test/git-monitor.test.mjs`：真实临时 git + bare 远端，覆盖 mainline/local_main_only/tracked/orphaned/unknown、活跃窗口、二次同步 0 更新且 `checked_at` 不变、push 后自动转 mainline、25 小时宽限后仅建 1 条通知、原任务不变、恢复后清除风险、超出候选预算仍命中、fetch 失败不降级。
- 同一测试新增显式短哈希交付：`--version <7位提交>` 首次识别为 `local_main_only`、解析到完整提交，push 后自动转 `mainline`；`v1.2.3` 人工标签仍为 `unknown/manual_version`，两者不混淆。
- `test/git-branch-graph.test.mjs`：真实临时 git + bare 远端构造分支级关系——已合并进 main 并推送、仅合并进本地 main、仅合并进 `feature/integration` 的 `feature/topic`、integration 自身未合并但 `contains` 列出 topic、普通未合并、仅远端未合并、main 作为 trunk 汇总 `contains`；校验 `branchStates`、`mergedInto` 目标与 kind、push 后 `local_only → merged`、删除分支后消失、fetch 失败保留上次分支快照；孤独标记：普通未合并终点与“自身 contains 旧子分支但无下游”的集成终点 `lonely=true`，merged/local_only/merged_elsewhere/main 均 `lonely=false`。同一文件另有补丁等价与脏工作区测试：主分支 cherry-pick 功能分支原 tip 后，功能分支仍非主分支祖先、仍为孤独终点候选，但 `patchEquivalent=true` 且标出等价内容所在主分支；其链接工作树有 1 个已跟踪修改和 1 个未跟踪文件时 `dirty={tracked:1,untracked:1,total:2}`，另一干净检出分支为 `{0,0,0}`，快照不含工作树路径。另有非 `origin` 远端测试：仓库只配置 `upstream`、本地 main 落后于真实远端主分支、功能分支已推入远端主分支时，扫描必须发现 `upstream/main` 并判为 merged/lonely=false，不能因写死 origin 误报孤独。
- `test/git-refresh-monitor.test.mjs`：默认 300000ms 与环境覆盖；真实临时注册仓库证明服务启动立即刷新并至少再按短周期重复、任务在无人工 watch/CLI sync 下得到结论；根目录非 Git 但含嵌套仓库的工作区会被后台扫描并写入分支级快照（含未合并分支），纯普通文件夹仍按 `not-git` 跳过且不写失败行；停止后不再调度；`startDetailServer({gitRefresh:true})` 生命周期持有并停止 monitor，默认关闭的测试服务器不触发后台刷新。
- `test/git-workspace-branch-graph.test.mjs`：真实非 Git 根目录下放 `api`、`worker` 两个仓库及 `worker-side` 链接工作树（另有普通目录/文件被忽略）——校验只发现两个主检出、`worker-side` 分支归入 `worker`、两仓分支与 counts 完全独立、`api` 本地合并/未合并、`worker` 远端主分支/集成分支/topic/链接工作树分支、工作区存储与 API 不含宿主路径、嵌套仓库 fetch 失败只冻结该仓库并保留其分支快照而其他仓库继续刷新；每仓孤独标记独立：`api-open` 与承载 topic 的 `integration`、`worker-side` 为 true，`api-merged`、`topic`、`worker-merged` 与默认分支为 false。夹具中 `worker` 的远端刻意命名为非 `origin` 的 `upstream`，验证工作区逐仓发现真实远端并把远端主分支目标记录为 `upstream/main`。
- `test/browser-detail-git-delivery.test.mjs`：真实 Chromium 在 1180px 桌面视口读取**计算样式**，验证五种短徽标都是带边框/内边距的胶囊且文字颜色两两不同（本地-only 琥珀、活跃分支蓝、遗漏红、待核验灰、已合并绿），而非只检查类名；同时覆盖遗漏风险与提醒任务、人工标签不冒充合并结论、过期提示、分支在主分支包含时优先 main、精简事实与无横向溢出。
- `test/progress-branch-graph.test.mjs`：纯 SQLite 快照投影，校验 `/api/progress` 输出 `branchGraph` 且不再输出旧 `branchTimeline`；分支行不含任务 id/标题/完成时间；`trunk`、五类计数、行动优先排序、`mergedInto`/`contains`/scope/tip/检测时间、旧快照缺失显式标记时 unmerged 终点推导为 lonely、合并进其他分支/local_only/merged/unknown 均不孤独、扫描过期只标心跳、不泄露宿主路径。
- `test/browser-progress-branch-status.test.mjs`：真实 Chromium 校验面板标题为“分支状态”，只出现在总览且紧邻“近期完成”下方；只有“总览/协作”两个标签，协作视角不渲染分支面板或分支事实，旧 `outcome/delivery/execution` 链接回退总览；夹具含 5 条孤独终点（含一条已并入旧子分支的集成终点）以及已合并进主分支、已合并进其他分支、仅本地已合并、待核验等隐藏分支；断言 DOM 只有 5 张红色“孤独分支”卡片（徽标/分组/顶部芯片均为孤独分支，无未合并与待跟进等其他标签）、事实写明“无后续合并，未进入主分支”且仍展示已并入旧子分支与最新提交；夹具中补丁等价的分支额外显示“内容状态 内容已在 origin/main（补丁等价）”，有未提交改动的分支显示“工作区 3 处未提交改动（已跟踪 2，未跟踪 1）”，干净检出分支不显示工作区警告；隐藏分支不成为卡片（仅可作为孤独终点的已并入事实被提及）。折叠后跨一次真实轮询重绘保持折叠：已获得下游合并的分支离开、新终点进入并重新计数；无孤独分支但仍有隐藏分支时只显示“暂无孤独分支”空态与仓库分支总数。布局几何断言：1000px 与 548px 下为中央轴双列 grid、奇偶分支左右分列且节点落在中轴上、右侧节点下错位、第 1/2 条同排而第 3 条回到左侧下一排、单分支组为全宽单列、时间轴总高显著小于卡片高度之和；390px 回退左轴单列、各卡片同左边且不重叠、无横向溢出。
- `test/browser-progress-workspace-branch-status.test.mjs`：真实非 Git 根目录 + 嵌套 `api`/`web` Git 仓库经 `syncGitDelivery` 写入后启动只读服务，真实 Chromium 校验总览顶部只合计孤独分支（api-open + web-integration = 2）、两个仓库面板分隔、api 已合并进主分支的 api-merged 不显示、web 的 topic 已并入 integration 只作为其“已并入的分支”事实而不单独成卡、单孤独分支仓库使用全宽单卡；新增 api 孤独分支后轮询重绘合计变 3、api 自动切为双列时间轴并保留已折叠状态，其他仓库保持展开；协作不显示、390px 无横向溢出。
- `test/git-delivery-store.test.mjs`、`test/version.test.mjs`：SQLite 存储/投影、完成时完整提交与人工标签区分。
- 真实仓库只读核验（2026-12-25，`--no-fetch`）：检查 100 项已完成交付，61 mainline、21 local_main_only、2 orphaned、16 unknown；git 工作区未因同步发生变更；重启只读服务后 T-0305 实际详情页显示“仅在本地主分支，远端 origin/main 未包含”，与 `git merge-base` 事实一致。
- 真实仓库分支面板核验（2026-12-25 20:55 首次同步并重启只读服务，21:01 复核改名与交替时间轴，21:50 复核孤独分支口径后再次重启、API 返回 items=[] 且静态资源已为 only-lonely 版本）：`/api/progress` 已输出 `branchGraph`、不再输出 `branchTimeline`；该仓库实际只有 `main`/`origin/main`（无本地或远端其他分支），`trunk=main@41a01d3`、`counts.total=0`、`items=[]`；活体 `/progress` 只有“总览 / 协作”两个标签，总览依次为结论卡、正在做、接下来、里程碑（5 行摘要、0 个任务行）、近期完成、“分支状态 · main · origin/main · 共 0 个分支 · 检测于 2026-12-25 20:55”及明确空态“暂无孤独分支”（该仓库无其他分支，因此也不存在孤独分支），面板位于总览末尾、近期完成下方，面板内无任务行/任务链接、无横向溢出；任务详情用的 `git_task_state` 仍为 97 mainline + 16 unknown，未被本次进度投影改动。
