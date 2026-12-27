/**
 * 单项目进度页（正式替换旧 /progress 实现）。只读、数据驱动、无弹框：
 * 详情一律新标签打开既有 /detail；里程碑时间轴左右交错；需要关注/任务整行可点。
 * 数据来自 /api/progress?id= 与 /api/projects；DOM 仅用 textContent 构建。读为主；
 * 经老板批准（route A）提供两个受限写控件：浮动「⚡ 下发」composer（写 BOSS-INBOX.md）
 * 与卡点行「授权解除」（guarded unblock），均走本机只读服务的受限写端点。
 */
(function () {
  'use strict'
  var params = new URLSearchParams(location.search)
  var projectId = params.get('id') || ''
  // Filters are on by default. Detail links carry explicit `0` flags when a
  // personal filter is off so returning from a task restores the same view.
  function queryFlag(name) {
    if (!params.has(name)) return true
    var value = String(params.get(name) || '').trim().toLowerCase()
    return !(value === '0' || value === 'false' || value === 'off')
  }
  // Fixed periodic refresh; no visible sync-status copy is rendered.
  var POLL_VISIBLE = 3000
  var POLL_HIDDEN = 10000
  // Observation window for freshly completed work. This is deliberately
  // independent of `historicalDone` (which folds completions before the latest
  // task start): starting another task must never hide what just finished.
  var RECENT_DONE_WINDOW_MS = 24 * 60 * 60 * 1000
  var RECENT_DONE_PAGE = 5
  // Task lists (milestone tasks / doing / up next) show at most this many
  // rows until the user expands the rest with the list's More button.
  var LIST_PAGE_SIZE = 5
  // Milestone lists (overview, outcomes, delivery) show at most five
  // milestones per view until the user asks for all of them.
  var MILESTONE_PAGE_SIZE = 5
  // The branch list shows the five most recent branches per repository until
  // the reader expands the rest.
  var BRANCH_LIST_PAGE_SIZE = 5
  var LANG = /^en/i.test(String((navigator && navigator.language) || 'zh')) ? 'en' : 'zh'
  var STR = {
    '燃起：承诺 vs 完成 vs 剩余': 'Burn-up: committed vs done vs remaining',
    '回答：跟得上承诺吗？剩余在收敛吗？': 'Answers: keeping pace with commitments? Is the remainder converging?',
    '数据：createdAt/doneAt 全历史累计、窗口切 x 范围': 'Data: createdAt/doneAt cumulative over full history; the window slices the x range',
    '承诺窗交付摘要': 'Commitment-window delivery summary',
    '回答：最近窗内交付节奏？': 'Answers: delivery rhythm in the recent window?',
    '数据：doneAt/createdAt 7/14/30 天窗': 'Data: doneAt/createdAt over 7/14/30-day windows',
    '模块 WIP／残留分布': 'Module WIP / residual distribution',
    '回答：在制品与残留集中在哪个模块？': 'Answers: which module concentrates WIP and residual work?',
    '数据：tasks×milestoneName×状态 segment；WIP＝doing＋blocked': 'Data: tasks × milestoneName × status segment; WIP = doing + blocked',
    '里程碑燃尽（迭代代理）': 'Milestone burn-down (iteration proxy)',
    '回答：这个迭代窗内剩余在收敛吗？': 'Answers: is the remainder converging inside this iteration window?',
    '数据：该里程碑任务窗内累计 · 无计划完工期 → 理想燃尽线缺失': 'Data: this milestone\'s tasks accumulated in-window · no planned end date → ideal burndown line missing',
    '承诺进入': 'Committed',
    '剩余': 'Remaining',
    '范围进入': 'Scope in',
    '天': 'd',
    '窗 {days} 天': 'Window {days} d',
    '完成 {done} · 新增 {created} · 净 {net}': 'Done {done} · new {created} · net {net}',
    '消化≥承诺': 'Digestion ≥ commitment',
    '承诺超出消化': 'Commitment exceeds digestion',
    '没有残留任务——全部完成或已取消。': 'No residual tasks — all done or cancelled.',
    '选择里程碑': 'Select milestone',
    '残留 {n} / {total}': '{n} residual / {total}',
    '未归属': 'Unaffiliated',
    '燃起：承诺进入 {a}、完成 {b}、剩余 {c}': 'Burn-up: committed {a}, done {b}, remaining {c}',
    '里程碑燃尽：范围进入 {a}、完成 {b}、剩余 {c}': 'Milestone burn-down: scope {a}, done {b}, remaining {c}',
    '未分组': 'Ungrouped',
    '项目': 'Project', '进行中': 'In progress', '待开始': 'Ready', '阻塞': 'Blocked', '已完成': 'Done', '部分完成': 'Partially complete',
    '已取消': 'Cancelled', '待核对': 'Needs review', '当前': 'Current', '现在怎么样？': 'How is it going?',
    '整体推进中，但 {n} 个事项需要关注。': 'Overall progressing, but {n} item(s) need attention.',
    '项目推进正常，没有需要处理的事项。': 'Project is progressing normally; nothing needs attention.',
    '全部任务已完成。': 'All tasks are done.', '暂无进行中的任务。': 'No task is in progress.',
    '卡在哪': 'Stuck on', '待核对': 'Needs review', '下一步': 'Next', '继续': 'Continue', '可开始': 'Ready to start',
    '里程碑': 'Milestones', '需要关注': 'Needs attention', '更多：任务、决策与元信息': 'More: tasks, decisions, meta',
    '暂无含任务的里程碑': 'No milestones with tasks yet',
    '最近决策': 'Recent decisions', '暂无决策记录': 'No decisions yet',
    '任务时间轴': 'Task timeline', '加载更多（余 {n}）': 'Load more ({n} left)', '等 {n} 个阻塞': '{n} blocked total',
    '缺少项目标识': 'Missing project id',
    '本页只展示当前项目，需通过 ptask progress link 生成的带 id 的链接打开；不提供项目切换。': 'This page shows only the current project; open it via a ptask progress link carrying an id. No project switching.',
    '卡点': 'Blockers', '打开阻塞任务 {id} 详情': 'Open blocked task {id} details', '打开待核对任务 {id} 详情': 'Open needs-review task {id} details',
    '其余 {n} 条': '{n} more', '收起': 'Collapse',
    '收起': 'Collapse', '尚无任务': 'No tasks yet', '选择项目…': 'Select a project…',
    '还没有选择项目': 'No project selected', '在上方选择要查看的项目；或打开 ptask progress link 生成的带项目标识的链接。': 'Pick a project above, or open a link generated by ptask progress link.',
    '这个项目还没有任务': 'This project has no tasks yet', '告诉 Agent 想做什么，或运行 ptask create …；进度会随真实写回更新。': 'Tell the Agent what to do, or run ptask create …; progress updates as facts are written back.',
    '暂时读不到最新进度': 'Cannot read the latest progress', '本机只读服务不可用': 'The local read-only service is unavailable',
    '读取失败（HTTP {status}）': 'Read failed (HTTP {status})', '；页面不会把旧数据当作最新进度。': ' The page never presents stale data as the latest progress.',
    '运行 ptask detail serve，或在项目目录执行任意 ptask 命令自动拉起只读服务；页面不会把旧数据当作最新进度。': 'Run ptask detail serve, or any ptask command in the project, to start the read-only service; stale data is never shown as latest.',
    '重试': 'Retry', '分支 {branch}': 'Branch {branch}', '最近写回 {at}': 'Last write-back {at}', '完整进度页 ↗': 'Full progress page ↗',
    '多仓库工作区：显示各主检出仓库的当前分支': 'Multi-repository workspace: current branch of each primary checkout', '分离 HEAD': 'Detached HEAD',
    '{repo} · 分支 {branch}': '{repo} · branch {branch}', '另有 {n} 个工作树': '{n} more worktrees',
    '链接工作树不逐一展开，仅计数；这里显示各仓库主检出的当前分支。': 'Linked worktrees are counted rather than listed; this shows the current branch of each repository\'s primary checkout.',
    '打开里程碑详情': 'Open milestone details', '打开阶段详情': 'Open stage details', '打开任务详情': 'Open task details',
    '打开里程碑 {code} 详情': 'Open milestone {code} details', '打开阶段 {code} 详情': 'Open stage {code} details', '打开任务 {id} 详情': 'Open task {id} details',
    '展开 {code} 详情': 'Expand {code} details', '收起 {code} 详情': 'Collapse {code} details',
    '{done}/{total} 完成': '{done}/{total} done', '负责人 {h}': 'Owner {h}', '更新 {at}': 'Updated {at}',
    '没有需要关注的项目': 'Nothing needs attention', '当前所有项目都没有阻塞或待核对事项。': 'No blocked or needs-review items right now.',
    '正在做': 'Doing now', '接下来': 'Up next', '最新进展': 'Latest progress', '尚无进展写回': 'No progress written yet',
    '暂无待开始任务。': 'No tasks ready to start.', '等 {n} 个进行中': '{n} in progress', '继续推进进行中的任务。': 'Keep working on the task in progress.',
    '有 {n} 个待开始任务。': '{n} tasks ready to start.',
    '最新写回': 'Latest write-back', '近期完成': 'Recently completed', '近 24 小时 · {n} 项': 'Last 24 hours · {n} done',
    '近 24 小时暂无已完成任务。': 'No tasks completed in the last 24 hours.',
    '刚完成': 'Just completed', '等待 {n} 个阻塞解除后再推进。': 'Waiting for {n} blocked item(s) to clear before continuing.',
    '未记录完成证据': 'No completion evidence recorded', '未记录版本': 'No version recorded',
    '版本 {v}': 'Version {v}', '打开已完成任务 {id} 详情': 'Open completed task {id} details',
    '刚刚': 'just now', '刚刚更新': 'updated just now', '{n} 分钟前': '{n} min ago', '{n} 分钟前更新': 'updated {n} min ago',
    '{n} 小时前': '{n} h ago', '{n} 小时前更新': 'updated {n} h ago', '{n} 天前': '{n} d ago', '{n} 天前更新': 'updated {n} d ago',
    // Perspective panels
    '观测视角': 'Perspective', '总览': 'Overview', '协作': 'Coordination',
    '总览：项目现在怎样、在做什么、卡在哪里、里程碑与近期完成、分支': 'Overview: how the project is doing, what is active, what is blocked, milestones, recent completions and branches',
    '协作视角：面向协调者与值班接手人，重点看谁在推进、哪些可接手、哪些待协调或核验': 'Coordination: for coordinators and on-call owners, focused on who is advancing what, what can be picked up, and what needs coordination or verification',
    '另有 {n} 项待关注，可在总览的卡点里展开查看。': '{n} more need attention; expand Blockers in Overview to see them.',
    '当前没有进行中的任务。': 'No task is in progress right now.', '当前没有待开始的任务。': 'No tasks are ready to start right now.',
    '当前没有进行中任务，无活跃持有者。': 'No active task, so no active owner or session.',
    '近 24 小时暂无已完成任务待核验。': 'No completions in the last 24 hours need reconciliation.',
    '结果怎么样？': 'How are the outcomes?', '全部任务已完成，最近交付已记录在案。': 'All tasks are complete; the latest delivery is on record.',
    '项目整体推进中，但 {n} 个事项需要关注。': 'Delivery is progressing, but {n} item(s) need attention.',
    '当前有 {n} 项工作正在推进。': '{n} item(s) are in progress.', '等待启动：有 {n} 项待开始任务。': 'Waiting to start: {n} ready task(s).',
    '当前没有正在推进的任务。': 'Nothing is currently in progress.', '需关注': 'Needs attention', '最近交付': 'Last delivery',
    '近期交付成果': 'Recent delivered outcomes', '近 24 小时 · {n} 项已交付': 'Last 24 hours · {n} delivered',
    '近 24 小时暂无新交付成果。': 'No new outcomes delivered in the last 24 hours.',
    '另有 {n} 项近期完成，可切换交付或执行视角查看。': '{n} more completed recently; switch to Delivery or Execution to see them.',
    '里程碑达成': 'Milestone outcomes', '{done}/{total} 个里程碑已达成': '{done}/{total} milestones achieved',
    '待验收': 'Awaiting acceptance', '工作分组': 'Work group',
    '还差 {n} 项': '{n} left', '已达成': 'Achieved', '需要关注与拍板': 'Needs attention or a decision',
    '另有 {n} 项待关注，见执行或协作视角。': '{n} more need attention; see Execution or Coordination.',
    '里程碑与阶段': 'Milestones & stages', '还没有里程碑；以下按任务队列交付。': 'No milestones yet; delivery is tracked by the task queue below.',
    '近期完成 · 按里程碑': 'Recently completed by milestone',
    '另有 {n} 项近期完成，执行视角可查看完整列表。': '{n} more recent completions; switch to Execution for the full list.',
    '风险与待决': 'Risks & open decisions', '另有 {n} 项待关注，见执行视角。': '{n} more need attention; see Execution.',
    '协作观察': 'Coordination snapshot', '当前没有进行中的任务；可核对近期交付与待接手队列。': 'No active tasks; review recent deliveries and the ready queue.',
    '{n} 个负责人 / 会话正在推进，各项均有近期写回。': '{n} owner(s)/session(s) advancing; all have recent write-backs.',
    '{n} 项任务进行中，其中 {m} 项待核对或尚无写回。': '{n} in progress, {m} need review or have no write-back yet.',
    '活跃持有者': 'Active owners', '待接手': 'Ready to pick up', '{n} 位 · {m} 项进行中': '{n} owner(s) · {m} in progress',
    '更多待接手（余 {n} 条）': 'More to pick up ({n} left)', '收起待接手': 'Show fewer to pick up',
    '未记录负责人': 'Unassigned', '尚无写回': 'No write-back yet', '近期完成 · 待核验': 'Recent completions · verify',
    '近 24 小时 · {n} 项待核验': 'Last 24 hours · {n} to verify', '需要协调': 'Needs coordination',
    '{n} 项进行中': '{n} in progress', '{n} 项待核对或尚无写回': '{n} need review or have no write-back yet',
    '{n} 项等待协调': '{n} waiting for coordination', '{n} 项待开始': '{n} ready to start',
    '近 24 小时 {n} 项，其中 {m} 项证据或版本待补': 'Last 24h: {n} completed, {m} missing evidence or version',
    '近 24 小时 {n} 项均有版本与证据': 'Last 24h: all {n} completions have version and evidence',
    '更多任务（余 {n} 条）': 'More tasks ({n} left)', '收起任务': 'Show fewer tasks',
    '更多正在做（余 {n} 条）': 'More in progress ({n} left)', '收起正在做': 'Show fewer in progress',
    '更多接下来（余 {n} 条）': 'More up next ({n} left)', '收起接下来': 'Show fewer up next',
    '更多里程碑（余 {n} 个）': 'More milestones ({n} left)', '收起里程碑': 'Show fewer milestones',
    '仅看我的': 'My work only', '仅当前会话': 'Current session only',
    '仅查看会话 {s} 的推进情况；取消勾选查看整个项目': 'Show only progress for session {s}; uncheck to view the whole project',
    '当前链接未携带会话标识；请使用带 session 参数的会话链接打开': 'This link has no session id; open a session link carrying the session parameter',
    '仅显示我负责或完成的任务，以及尚未认领、可认领的剩余任务；取消勾选查看所有人的任务': 'Show tasks I own or completed plus unclaimed tasks available to claim; uncheck to view everyone',
    '当前链接无法识别当前用户；请使用当前会话的进度链接打开': 'The current user cannot be identified from this link; open the progress link of the active session',
    '我': 'Me', '我 · {s}': 'Me · {s}',
    '当前会话暂无推进记录': 'No progress recorded for this session yet',
    '当前会话没有持有或创建的任务；取消勾选「仅当前会话」可查看整个项目。': 'This session has not claimed or created any tasks yet; uncheck Current session only to view the whole project.',
    '还没有属于你的任务': 'No tasks for you yet',
    '没有你负责或完成的任务，也没有剩余可认领任务；取消勾选「仅看我的」可查看全部任务。': 'There are no tasks you own or completed, and no unclaimed tasks left to pick up; uncheck My work only to view every task.',
    '当前筛选下暂无任务': 'No tasks match the current filters',
    '取消上方筛选可查看整个项目。': 'Turn off the filters above to view the whole project.',
    '当前范围暂无任务': 'No tasks in this range',
    '当前显示：{scope}': 'Now showing: {scope}',
    '当前会话 · 仅看我的': 'Current session · My work only',
    '当前会话': 'Current session',
    '全项目': 'Whole project',
    '当前会话暂无任务': 'No tasks in the current session',
    '当前用户名下暂无任务': 'No tasks under the current user',
    '打开时当前会话暂无任务；已取消「仅当前会话」，现显示与你相关的任务。': 'The current session had no tasks when opened. "Current session only" was turned off; tasks related to you are shown.',
    '打开时当前会话暂无任务；已显示全项目。': 'The current session had no tasks when opened. The whole project is shown.',
    '打开时当前用户名下暂无任务；已取消「仅看我的」，显示全项目。': 'The current user had no tasks when opened. "My work only" was turned off; the whole project is shown.',
    '打开时会话与当前用户范围内均暂无任务；已取消两项筛选，显示全项目。': 'Neither the current session nor the current user had tasks when opened. Both filters were turned off; the whole project is shown.',
    '当前会话暂无任务；已显示全项目。': 'No tasks in the current session; showing the whole project.',
    '当前用户名下暂无任务；已显示全项目。': 'No tasks under the current user; showing the whole project.',
    '会话与当前用户范围内均暂无任务；已显示全项目。': 'No tasks in either the current session or the current user range; showing the whole project.',
    '当前会话暂无任务；将「仅当前会话」重新勾选即可恢复。': 'No tasks in the current session. Re-check "Current session only" to restore it.',
    '当前用户名下暂无任务；将「仅看我的」重新勾选即可恢复。': 'No tasks under the current user. Re-check "My work only" to restore it.',
    '已合并进主分支': 'Merged into main', '已合并进其他分支': 'Merged into another branch', '仅本地已合并': 'Local merge only', '未合并': 'Unmerged', '待核验': 'Needs verification',
    '分支': 'Branches',
    '独立分支': 'Independent branch',
    '展开查看全部（余 {n} 条）': 'Expand to view all ({n} more)', '收起分支列表': 'Collapse branch list',
    // T-0409: 「最新进展」 cross-task module + milestone 最新动线 line.
    '最新进展': 'Latest progress', '共 {n} 条': '{n} entries', '仅显示最近 {n} 条': 'Showing only the latest {n}',
    '更多进展（余 {n} 条）': 'More progress ({n} more)', '收起进展': 'Collapse progress', '展开': 'Expand',
    '已显示全部 {n} 条进展': 'All {n} progress entries shown',
    '暂无进展写回——任务开工或写回进度（ptask note progress）后，将按时间倒序出现在这里。': 'No progress writebacks yet — once tasks start or write progress (ptask note progress), entries appear here newest first.',
    '完整进度见任务详情。': 'See the task details for the full progress.',
    '最新动线': 'Latest movement', '今天 · {d}': 'Today · {d}', '昨天 · {d}': 'Yesterday · {d}',
    '仅默认分支，无其他分支': 'Default branch only; no other branches',
    '当前只有默认分支 {branch}，暂无其他分支。': 'Only the default branch {branch} exists; there are no other branches yet.',
    '推送状态': 'Push status',
    '本地 {branch} 尚未推送到远端': 'Local {branch} has not been pushed to the remote yet',
    '仅本地，尚未推送到远端': 'Local only; not pushed to the remote yet',
    '本地 {branch} 领先 {ahead}、落后 {behind} 个提交': 'Local {branch} is ahead by {ahead}, behind by {behind} commits',
    '本地 {branch} 领先 {ahead} 个提交，尚未推送': 'Local {branch} is ahead by {ahead} commits, not yet pushed',
    '本地 {branch} 落后 {behind} 个提交': 'Local {branch} is behind by {behind} commits',
    '本地领先 {ahead}、落后 {behind} 个提交': 'Local ahead by {ahead}, behind by {behind} commits',
    '本地领先 {ahead} 个提交，尚未推送': 'Local ahead by {ahead} commits, not yet pushed',
    '本地落后 {behind} 个提交': 'Local behind by {behind} commits',
    '已与远端同步': 'In sync with the remote',
    '未推送任务': 'Unpushed tasks', '未推送提交记录': 'Unpushed commits',
    '未推送提交均无关联任务': 'No task is linked to the unpushed commits',
    '无（{n} 个未推送提交均已关联任务）': 'None ({n} unpushed commit(s) all linked to tasks)',
    '内容状态': 'Content', '内容已在 {target}（补丁等价）': 'Content already in {target} (patch-equivalent)',
    '工作区': 'Working tree', '{n} 处未提交改动（已跟踪 {tracked}，未跟踪 {untracked}）': '{n} uncommitted change(s) (tracked {tracked}, untracked {untracked})',
    '分支内任务': 'Tasks on branch', '暂无已确认任务': 'No confirmed task yet', '归属待核对': 'Ownership to verify',
    '未知提交记录': 'Unknown commit records', '另有 {n} 条未列出': '{n} more not listed',
    '无（{n} 个分支独有提交均已关联任务）': 'None ({n} branch-only commit(s) all linked to tasks)', '无': 'None',
    '任务归属尚未分析，等待下次 Git 同步': 'Task attribution has not been analyzed yet; wait for the next Git sync',
    '打开任务 {id} 详情：{title}': 'Open task {id} details: {title}',
    '版本 {v} 在主分支，不在本分支': 'version {v} is on main, not in this branch',
    '记录的提交 {v} 不在本分支独有历史中': 'recorded commit {v} is not in this branch-only history',
    '记录的提交 {v} 在仓库中找不到': 'recorded commit {v} was not found in the repository',
    '完成版本“{v}”不是可解析的提交 hash': 'completion version "{v}" is not a resolvable commit hash',
    '提交 {v} 存在于多个仓库，无法判定归属': 'commit {v} exists in multiple repositories; ownership is ambiguous',
    '多个仓库存在同名分支，无法仅凭分支名判定归属': 'several repositories have this branch name; the recorded branch alone cannot decide ownership',
    '逐个分支查看合并去向：主分支、其他分支或尚未合并': 'Check each branch\'s merge destination: main, another branch, or not merged yet',
    '未合并分支优先显示，附最新提交与核验时间': 'Unmerged branches first, with latest commit and verification time',
    '分支合并风险': 'Branch merge risks', '只列未合并与待核验分支': 'Only unmerged and unverified branches are listed',
    '分支合并协作': 'Branch merge coordination', '未合并分支优先，标明合并去向与已并入的分支，便于接手': 'Unmerged branches first, with merge destinations and branches already merged in for handoff',
    '未合并与待跟进': 'Unmerged / pending', '已合并进主分支 {n} 个分支': '{n} branch(es) merged into main',
    '含 {n} 个未合并分支': 'Includes {n} unmerged branch(es)', '含 {n} 个仅合并到其他分支': 'Includes {n} branch(es) merged only into another branch',
    '含 {n} 个仅本地已合并分支': 'Includes {n} branch(es) merged locally only',
    '合并去向': 'Merged into', '最新提交': 'Latest commit', '最新提交于 {at}': 'Latest commit at {at}', '已并入的分支': 'Branches merged in',
    '未合并进任何分支': 'Not merged into any branch', '主分支': 'the default branch', '其他分支': 'another branch', '仅远端': 'Remote only',
    '共 {n} 个分支': '{n} branch(es)', '仓库当前只有 {branch}，暂无其他分支': 'Only {branch} exists in this repository; no other branches yet',
    '尚无分支扫描结果': 'No branch scan result yet',
    '检测于 {at}': 'Checked {at}', '检测于': 'Checked', '昨天 {t}': 'yesterday {t}', '前天 {t}': 'the day before yesterday {t}',
    '数据可能已过期': 'Data may be stale', '待后台核验': 'Waiting for background verification', '后台核验失败': 'Background verification failed',
    '未记录': 'Not recorded',
    // T-0327: structured block waiting info on the blocker list.
    '客户': 'Client', '老板/决策': 'Boss / decision', '技术/依赖': 'Tech / dependency', '其他': 'Other',
    '等待：{who}': 'Waiting: {who}', '复核 {date}': 'Review {date}', '复核 {date} · 已逾期': 'Review {date} · overdue',
    '负责人 {who}': 'Owner {who}',
    // R1 (continuous loop): boss instruction channel status on the progress page.
    '我的拍板': 'My decisions', '进度': 'Progress', '拍板': 'Decisions', '查看 {label}': 'View {label}',
    '等您拍板 {n} · 等外部 {e} · 待核对 {s}；等您的在「拍板」tab 一键回复': 'Awaiting you {n} · waiting on others {e} · to verify {s}; answer the first group in one click on the 拍板 tab',
    '去拍板 →': 'Go to decisions →',
    '到「拍板」tab 用选项一键回复': 'Answer with an option on the 拍板 tab',
    '默认': 'default',
    '待拍板': 'Decisions', '分支': 'Branches', '{n} 项待处理': '{n} items need attention',
    '暂无待拍板事项——全部健康。': 'Nothing awaiting a decision — all healthy.',
    '暂无分支状态——仓库未扫描或无分支。': 'No branch status yet — repo not scanned or no branches.',
    '共 {n} 条': '{n} total', '未读 {n} 条': '{n} unread', '已读 {n} 条': '{n} read', '完成 {n} 条': '{n} done',
    '下发 {t}': 'Issued {t}', '处理 {t}': 'Handled {t}',
    '未拍板事项由 agent 在检查点最高优先级响应；处理后状态自动更新（ptask inbox）。': 'Unread decisions get top priority at the agent checkpoints; state updates automatically after handling (ptask inbox).',
    '下发指令': 'Send instruction', '自定义要求…': 'Your request…', '发送': 'Send', '取消': 'Cancel', '选择上下文': 'Pick a context', '授权解除': 'Approve & unblock', '授权失败': 'Approve failed', '已下发，agent 将在检查点响应': 'Sent; the agent responds at its next checkpoint', '下发失败': 'Send failed',
    '类型': 'Type', '对象': 'Object', '选择对象': 'Pick an object', '该类型暂无可选对象': 'No selectable objects of this type yet', '请先选择对象': 'Pick an object first', '预设或自定义要求…（点击预设填入后可编辑）': 'Preset or custom request… (click a preset to fill, then edit)', '请填写或点击预设要求': 'Type a request or click a preset', '已授权解除': 'Approved & unblocked',
    // T-0379 (R18): task-level reply options — decision markers + status chips.
    '决策点：{point}': 'Decision point: {point}', '先看更多信息': 'Need more info',
    '催办写回进度': 'Nudge write-back', '确认进度并汇报': 'Confirm progress & report', '继续推进': 'Keep advancing',
    // T-0380 (R19): decision card + "awaiting your decision" aggregation.
    '待你拍板 ({n})': 'Awaiting your decision ({n})', '待拍板': 'Decision needed',
    '按理由收口': 'Accept per reason', '再议': 'Revisit', '暂缓': 'Hold', '推荐': 'Recommended', '选项 ({n})': 'Options ({n})',
    '理由中已含处置结论时一键确认；composer 预填可编辑后再发送': 'One-click confirm when the reason already states the conclusion; the composer pre-fills editable text',
    '暂缓拍板，任务保持阻塞状态': 'Hold the decision; the task stays blocked',
    '不关闭不推进，保留现状': 'Keep everything as it is for now',
    // T-0381 (R20): history reference, pinned templates, parse preview, milestone chips.
    '历史参考': 'History reference', '我的常用': 'My pinned',
    '验收里程碑': 'Accept milestone', '汇报剩余与风险': 'Report remainder & risks', '暂缓': 'Hold',
    '识别：同意该任务方案——发送后 agent 记录决策并执行': 'Recognized: approve this task — the agent records the decision and proceeds after sending',
    '识别：挂起该任务——发送后 agent 释放并记录未决事项': 'Recognized: hold this task — the agent releases it and records open loops after sending',
    '识别：验收结论——发送后 agent 按你的结论处理（验收权在你）': 'Recognized: acceptance verdict — the agent acts on your verdict after sending (acceptance stays with you)',
    '识别：含任务编号的指令——原文下发，agent 在检查点解析处理': 'Recognized: instruction with a task id — sent verbatim; the agent parses it at its next checkpoint',
    '常用回复 · 出现 {count} 次': 'Common reply · used {count}×',
    '你当时对该任务的回复：{text}（{task}）': 'Your reply on that task: {text} ({task})',
  }
  function t(zh, subs) {
    var out = LANG === 'en' && STR[zh] ? STR[zh] : zh
    if (subs) Object.keys(subs).forEach(function (key) { out = out.split('{' + key + '}').join(String(subs[key])) })
    return out
  }
  var el = function (id) { return document.getElementById(id) }
  var make = function (tag, cls, text) {
    var node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined && text !== null) node.textContent = String(text)
    return node
  }
  var pad = function (n) { return String(n).padStart(2, '0') }
  var dayTime = function (iso) {
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  }
  // T-0400: one utility for every event-time display on this page. Today →
  // relative (刚刚 / N 分钟前 / N 小时前) or clock HH:mm for older today
  // entries; yesterday / day-before → 昨天/前天 + HH:mm; older → the exact
  // YYYY-MM-DD HH:mm. Tooltips keep the absolute stamp via dayTime.
  var formatWhen = function (iso) {
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    var now = new Date()
    var hm = pad(d.getHours()) + ':' + pad(d.getMinutes())
    var sameDay = function (a, b) {
      return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
    }
    if (sameDay(d, now)) {
      var diff = Math.max(0, now - d)
      if (diff < 60000) return t('刚刚')
      if (diff < 3600000) return t('{n} 分钟前', { n: Math.floor(diff / 60000) })
      if (diff < 6 * 3600000) return t('{n} 小时前', { n: Math.floor(diff / 3600000) })
      return hm
    }
    var y = new Date(now)
    y.setDate(y.getDate() - 1)
    var b = new Date(now)
    b.setDate(b.getDate() - 2)
    if (sameDay(d, y)) return t('昨天 {t}', { t: hm })
    if (sameDay(d, b)) return t('前天 {t}', { t: hm })
    return dayTime(iso)
  }
  var sentence = function (value, max) {
    var clean = String(value || '').replace(/\s+/g, ' ').trim()
    if (!clean) return ''
    var match = clean.match(/^[^。；;！!？?\n]{1,}[。；;！!？?]/)
    var head = match ? match[0].trim() : clean
    return head.length > max ? head.slice(0, max - 1) + '…' : head
  }
  var VIEWS = [
    { key: 'overview', label: '总览', title: '总览：现在要处理什么——结论、我的指令、卡点、正在做、接下来' },
    { key: 'progress', label: '进度', title: '进度：走到哪里、交付了什么——里程碑、近期完成' },
    { key: 'coordination', label: '协作', title: '协作视角：面向协调者与值班接手人，重点看谁在推进、哪些可接手、哪些待协调或核验' },
    { key: 'decision', label: '拍板', title: '拍板：等你裁决的事项与推荐选项；仅在有非健康条目时显示角标' },
    { key: 'branches', label: '分支', title: '分支：交付去向与活跃状态；仅在有非健康条目时显示角标' },
    { key: 'charts', label: '图表', title: '图表：多角度看进度——燃起、承诺窗、模块残留、里程碑燃尽（最小集；只增不改现有视角）' },
  ]

  var state = {
    data: null, selected: projectId, blockersOpen: false,
    recentOpen: false, moreOpen: new Set(), mOpen: new Map(), feedExpanded: new Set(), adecOpen: new Set(), timer: null, inFlight: false, hasData: false, lastFingerprint: '',
    view: VIEWS.some(function (item) { return item.key === (params.get('view') || 'overview') }) ? (params.get('view') || 'overview') : 'overview',
    sessionId: String(params.get('session') || params.get('sessionId') || '').trim(),
    currentUser: null,
    // Session links default to the current session only; without a session
    // parameter the checkbox stays unavailable and this flag has no effect.
    onlySession: queryFlag('onlySession'),
    executorOnly: queryFlag('onlyExecutor'),
    autoFallbackDone: false,
    fallbackNotice: '',
  }
  function detailUrl(target) {
    var query = new URLSearchParams()
    query.set('id', state.selected)
    if (state.sessionId) query.set('session', state.sessionId)
    if (state.view && state.view !== 'overview') query.set('view', state.view)
    if (state.sessionId && !state.onlySession) query.set('onlySession', '0')
    if (state.currentUser && !state.executorOnly) query.set('onlyExecutor', '0')
    return '/detail?' + query.toString() + '#' + encodeURIComponent(target)
  }
  function detailLink(text, target, aria, cls) {
    var a = make('a', cls || '', text)
    a.href = detailUrl(target)
    a.target = '_blank'
    a.rel = 'noopener'
    a.title = aria
    a.setAttribute('aria-label', aria)
    return a
  }
  function sessionKey(value) {
    return String(value || '').trim().replace(/^session-/i, '').toLowerCase()
  }
  function sessionMatches(candidate, current) {
    var left = sessionKey(candidate)
    var right = sessionKey(current)
    if (!left || !right) return false
    if (left === right) return true
    // Short session codes (the 8-hex form shown as holder@84cbd305) are
    // accepted as URL parameters as well as the full session id.
    return /^[0-9a-f]{6,}$/.test(right) && left.indexOf(right) === 0
  }
  function taskMatchesSession(task, sessionId) {
    if (!sessionId) return false
    // Current holder session wins when present: a task created here but since
    // taken over by another session belongs to the new holder's session.
    if (task.holderSession) return sessionMatches(task.holderSession, sessionId)
    return sessionMatches(task.createdSession, sessionId)
  }
  function sameActor(left, right) {
    return !!left && !!right && String(left).trim().toLowerCase() === String(right).trim().toLowerCase()
  }
  function isMineTask(task, user) {
    if (!user || !task) return false
    if (task.holder && sameActor(task.holder, user)) return true
    return task.group === 'done' && !!task.doneBy && sameActor(task.doneBy, user)
  }
  function isClaimableTask(task) {
    // Creation pre-assigns an owner, but an unstarted task is still claimable
    // by anyone. A non-owner sees it as remaining claimable work.
    return !!task && task.group === 'open' && task.effectiveStatus === 'open' && !task.doneBy
  }
  function taskFocusRank(task, user) {
    if (!user) return 0
    if (task.group === 'done' && isMineTask(task, user)) return 0
    if (isMineTask(task, user)) return 1
    if (isClaimableTask(task)) return 2
    return 3
  }
  function deriveCurrentUser(tasks, sessionId) {
    if (!sessionId) return null
    var best = null
    ;(tasks || []).forEach(function (task) {
      var name = null
      if (task.holderSession && sessionMatches(task.holderSession, sessionId)) {
        name = task.holder || (task.group === 'done' ? task.doneBy : null) || task.claimedBy || task.createdBy
      } else if (!task.holderSession && sessionMatches(task.createdSession, sessionId)) {
        name = task.createdBy
      }
      if (!name) return
      var at = Date.parse(String(task.updatedAt || task.doneAt || ''))
      if (!isFinite(at)) at = 0
      if (!best || at >= best.at) best = { name: String(name), at: at }
    })
    return best ? best.name : null
  }
  function visibleData() {
    var d = state.data
    if (!d) return d
    var bySession = state.onlySession && !!state.sessionId
    var byExecutor = state.executorOnly && !!state.currentUser
    if (!bySession && !byExecutor) return d
    var tasks = (d.tasks || []).filter(function (task) {
      if (bySession && !taskMatchesSession(task, state.sessionId)) return false
      if (byExecutor && !isMineTask(task, state.currentUser) && !isClaimableTask(task)) return false
      return true
    })
    return Object.assign({}, d, { tasks: tasks })
  }
  function isSelfTask(task) {
    return !!state.currentUser && !!task && ((!!task.holder && sameActor(task.holder, state.currentUser)) || (task.group === 'done' && !!task.doneBy && sameActor(task.doneBy, state.currentUser)))
  }

  // ===== 派生（与 lib/progress-data.js 口径一致：叶子、含归档、排除取消） =====
  function leafTasks(d) { return (d.tasks || []).filter(function (x) { return x.role !== 'container' }) }
  var MILESTONE_STATE_RANK = { doing: 0, partial: 1, open: 2, blocked: 3, done: 4, archived: 5 }
  function milestoneUpdateMs(item) {
    var latest = 0
    ;(item.tasks || []).forEach(function (task) {
      var updated = Date.parse(String(task.updatedAt || ''))
      var completed = Date.parse(String(task.doneAt || ''))
      if (isFinite(updated) && updated > latest) latest = updated
      if (isFinite(completed) && completed > latest) latest = completed
    })
    return latest
  }
  function sortMilestones(items) {
    return items.slice().sort(function (a, b) {
      var ar = MILESTONE_STATE_RANK[a.state] === undefined ? 9 : MILESTONE_STATE_RANK[a.state]
      var br = MILESTONE_STATE_RANK[b.state] === undefined ? 9 : MILESTONE_STATE_RANK[b.state]
      if (ar !== br) return ar - br
      // Same status: most recently updated first. A milestone's update time is
      // its tasks' newest real write (status/update or completion time).
      var at = milestoneUpdateMs(a)
      var bt = milestoneUpdateMs(b)
      if (at !== bt) return bt - at
      var byOrder = (a.milestone.order || 0) - (b.milestone.order || 0)
      if (byOrder !== 0) return byOrder
      return String(a.milestone.code || '').localeCompare(String(b.milestone.code || ''))
    })
  }
  function compute(d) {
    var leaves = leafTasks(d)
    var user = state.currentUser
    // T-0409: the feed follows the page's scope filters (only current session /
    // only my work) like the milestone lists — a narrowed view must not leak
    // other people's writebacks; the unfiltered view shows everything.
    var feedRaw = d.progressFeed
    var progressFeed = feedRaw
    if (feedRaw && ((state.onlySession && !!state.sessionId) || (state.executorOnly && !!state.currentUser))) {
      var scopeIds = {}
      ;(d.tasks || []).forEach(function (task) { scopeIds[task.id] = true })
      var scopedItems = feedRaw.items.filter(function (item) { return !!scopeIds[item.taskId] })
      var scopedMilestones = {}
      Object.keys(feedRaw.byMilestone || {}).forEach(function (code) {
        var move = feedRaw.byMilestone[code]
        if (move && scopeIds[move.taskId]) scopedMilestones[code] = move
      })
      progressFeed = { total: scopedItems.length, capped: feedRaw.capped, items: scopedItems, byMilestone: scopedMilestones }
    }
    // Branches are repository subjects, independent of task lists and of the
    // "only my work / only this session" task filters (visibleData removes
    // tasks, never branch facts).
    var branchGraph = d.branchGraph || null
    var g = { doing: 0, open: 0, blocked: 0, done: 0, cancelled: 0 }
    leaves.forEach(function (x) { if (Object.prototype.hasOwnProperty.call(g, x.group)) g[x.group] += 1 })
    var total = g.doing + g.open + g.blocked + g.done
    var rate = total > 0 ? Math.round((g.done / total) * 100) : 0
    var blocked = leaves.filter(function (x) { return x.group === 'blocked' }).slice().sort(function (a, b) { return taskFocusRank(a, user) - taskFocusRank(b, user) })
    var stale = leaves.filter(function (x) { return x.group === 'doing' && x.stale }).slice().sort(function (a, b) { return taskFocusRank(a, user) - taskFocusRank(b, user) })
    var ms = (d.milestones || []).filter(function (m) { return m.code !== 'default' }).slice()
      .sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
    var msStates = ms.map(function (m) {
      var tasks = leafTasks(d).filter(function (x) { return x.milestoneCode === m.code })
      return { milestone: m, tasks: tasks, state: derivedState(tasks) }
    })
    var orderedStates = sortMilestones(msStates)
    var frontier = null
    for (var i = 0; i < orderedStates.length; i += 1) {
      if (orderedStates[i].state !== 'done' && orderedStates[i].state !== 'archived') { frontier = orderedStates[i].milestone; break }
    }
    var lastAt = null
    leaves.forEach(function (x) {
      var at = x.lastActivityAt || x.updatedAt
      if (at && (!lastAt || String(at) > String(lastAt))) lastAt = at
    })
    var doing = leaves.filter(function (x) { return x.group === 'doing' }).slice().sort(function (a, b) { return taskFocusRank(a, user) - taskFocusRank(b, user) })
    var priorityRank = { P0: 0, P1: 1, P2: 2, P3: 3, P4: 4, P5: 5 }
    var ready = leaves.filter(function (x) { return x.group === 'open' && x.effectiveStatus === 'open' }).slice().sort(function (a, b) {
      var fa = taskFocusRank(a, user)
      var fb = taskFocusRank(b, user)
      if (fa !== fb) return fa - fb
      var ra = priorityRank[a.priority] === undefined ? 9 : priorityRank[a.priority]
      var rb = priorityRank[b.priority] === undefined ? 9 : priorityRank[b.priority]
      if (ra !== rb) return ra - rb
      var byTime = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      if (byTime !== 0) return byTime
      return String(a.id).localeCompare(String(b.id))
    })
    // "近期完成" is an observation lens over real completion time, newest
    // first. Ignore historicalDone here so a fresh task start cannot push a
    // just-finished item out of sight. Missing timestamps cannot be ordered
    // and stay out; a small future tolerance avoids dropping a write that is
    // only a clock tick ahead of the browser.
    var nowMs = Date.now()
    var recentDone = leaves.filter(function (x) {
      if (x.group !== 'done') return false
      var doneMs = Date.parse(String(x.doneAt || ''))
      if (!isFinite(doneMs)) return false
      var elapsed = nowMs - doneMs
      return elapsed >= -5 * 60 * 1000 && elapsed <= RECENT_DONE_WINDOW_MS
    }).sort(function (a, b) {
      var fa = taskFocusRank(a, user)
      var fb = taskFocusRank(b, user)
      if (fa !== fb) return fa - fb
      var byTime = Date.parse(b.doneAt) - Date.parse(a.doneAt)
      if (byTime !== 0) return byTime
      return String(a.id).localeCompare(String(b.id))
    })
    return { g: g, total: total, rate: rate, blocked: blocked, stale: stale, ms: ms, msStates: orderedStates, frontier: frontier, lastAt: lastAt, doing: doing, recentDone: recentDone, ready: ready, leaves: leaves, branchGraph: branchGraph, bossInbox: d.bossInbox || null, awaitingDecision: d.awaitingDecision || [], progressFeed: progressFeed }
  }
  function msState(m) {
    var s = m.effectiveStatus || m.status
    if (s === 'done') return 'done'
    if (s === 'archived') return 'archived'
    if (s === 'blocked' || s === 'blocked_by_upstream') return 'blocked'
    if (s === 'active' || m.active === true) return 'doing'
    if (s === 'pending') return 'open'
    return 'open'
  }
  function msLabel(st) {
    if (st === 'done') return t('已完成')
    if (st === 'doing') return t('进行中')
    if (st === 'blocked') return t('阻塞')
    if (st === 'partial') return t('部分完成')
    if (st === 'archived') return t('已取消')
    return t('待开始')
  }
  // 里程碑展示状态由其下任务推导（不再直接信任台账手工状态）：
  // 全部完成→done；有阻塞→blocked；有进行中→doing；部分完成且无进行中→partial；
  // 其余→open。部分完成不再算进行中：避免「没有任何进行中任务却仍显示进行中」
  // 的误判（T-0367），圆点同时按完成百分比配色（T-0368）。
  function derivedState(tasks) {
    if (!tasks.length) return 'open'
    var done = 0, blocked = 0, doing = 0
    tasks.forEach(function (x) {
      if (x.group === 'done') done += 1
      else if (x.group === 'blocked') blocked += 1
      else if (x.group === 'doing') doing += 1
    })
    if (done === tasks.length) return 'done'
    if (blocked > 0) return 'blocked'
    if (doing > 0) return 'doing'
    if (done > 0) return 'partial'
    return 'open'
  }

  // ===== 渲染 =====
  // 本页只展示当前项目（?id=），不提供项目切换；上下文栏仅余 分支 + 完整进度页 链接
  function renderCtx(c) {
    var meta = el('ctxMeta')
    meta.replaceChildren()
    var d = state.data
    if (d) {
      var repositories = Array.isArray(d.repositories) ? d.repositories : []
      if (repositories.length) {
        var branches = make('span', 'ctx-branches')
        branches.title = t('多仓库工作区：显示各主检出仓库的当前分支')
        var worktrees = 0
        repositories.forEach(function (repo) {
          var name = String(repo.name || '')
          var branch = String(repo.branch || '')
          var chip = make('span', 'ctx-branch')
          chip.title = t('{repo} · 分支 {branch}', { repo: name, branch: branch || t('分离 HEAD') })
          chip.append(make('span', 'ctx-branch__repo', name))
          chip.append(make('span', 'ctx-branch__sep', '·'))
          chip.append(make('span', 'ctx-branch__name', branch || t('分离 HEAD')))
          branches.append(chip)
          worktrees += Number(repo.worktreeCount) || 0
        })
        if (worktrees > 0) {
          var more = make('span', 'ctx-worktrees', t('另有 {n} 个工作树', { n: worktrees }))
          more.title = t('链接工作树不逐一展开，仅计数；这里显示各仓库主检出的当前分支。')
          branches.append(more)
        }
        meta.append(branches)
      } else if (d.branch) meta.append(make('span', '', t('分支 {branch}', { branch: d.branch })))
      if (c.lastAt) {
        var writeAt = make('span', 'ctx-last', t('最近写回 {at}', { at: formatWhen(c.lastAt) }))
        writeAt.title = dayTime(c.lastAt)
        meta.append(writeAt)
      }
      var full = make('a', 'ctx-link', t('完整进度页 ↗'))
      full.href = detailUrl('overview')
      full.target = '_blank'
      full.rel = 'noopener'
      meta.append(full)
    }
  }
  function renderScopeToggle() {
    var sessionInput = el('onlySession')
    var sessionWrap = el('scopeToggle')
    var sessionText = el('onlySessionText')
    var executorInput = el('onlyExecutor')
    var executorWrap = el('executorToggle')
    var executorText = el('onlyExecutorText')
    var hasSession = !!state.sessionId
    var hasUser = !!state.currentUser
    if (sessionInput) {
      var sessionOn = hasSession && state.onlySession
      sessionInput.checked = sessionOn
      sessionInput.disabled = !hasSession
      if (sessionWrap) {
        sessionWrap.classList.toggle('is-checked', sessionOn)
        sessionWrap.classList.toggle('is-disabled', !hasSession)
        sessionWrap.title = hasSession ? t('仅查看会话 {s} 的推进情况；取消勾选查看整个项目', { s: sessionKey(state.sessionId).slice(0, 8) }) : t('当前链接未携带会话标识；请使用带 session 参数的会话链接打开')
      }
      if (sessionText) sessionText.textContent = t('仅当前会话')
      sessionInput.setAttribute('aria-label', t('仅当前会话'))
    }
    if (executorInput) {
      var executorOn = hasUser && state.executorOnly
      executorInput.checked = executorOn
      executorInput.disabled = !hasUser
      if (executorWrap) {
        executorWrap.classList.toggle('is-checked', executorOn)
        executorWrap.classList.toggle('is-disabled', !hasUser)
        executorWrap.title = hasUser ? t('仅显示我负责或完成的任务，以及尚未认领、可认领的剩余任务；取消勾选查看所有人的任务') : t('当前链接无法识别当前用户；请使用当前会话的进度链接打开')
      }
      if (executorText) executorText.textContent = t('仅看我的')
      executorInput.setAttribute('aria-label', t('仅看我的'))
    }
  }

  function bar(c) {
    var b = make('div', 'pbar')
    b.setAttribute('role', 'img')
    b.setAttribute('aria-label', t('已完成') + ' ' + c.g.done + '，' + t('进行中') + ' ' + c.g.doing + '，' + t('阻塞') + ' ' + c.g.blocked + '，' + t('待开始') + ' ' + c.g.open + '，' + t('已取消') + ' ' + c.g.cancelled)
    var segs = [[c.g.done, 'var(--green)'], [c.g.doing, 'var(--accent)'], [c.g.blocked, 'var(--red)'], [c.g.open, 'var(--muted)']]
    segs.forEach(function (s) {
      if (s[0] <= 0 || c.total <= 0) return
      var seg = make('span', 'pseg')
      seg.style.width = (s[0] / c.total) * 100 + '%'
      seg.style.background = s[1]
      b.append(seg)
    })
    return b
  }

  function renderHero(c, emptyLabel) {
    var d = state.data
    var hero = make('section', 'hero')
    var top = make('div', 'hero-top')
    var projectName = make('h1', 'proj-name', d.project.name)
    projectName.title = d.project.name
    top.append(projectName)
    var st
    if (c.g.blocked > 0) st = { text: t('阻塞'), cls: 'chip--blocked' }
    else if (c.stale.length) st = { text: t('待核对'), cls: 'chip--stale' }
    else if (c.g.doing > 0) st = { text: t('进行中'), cls: 'chip--doing' }
    else if (c.total > 0 && c.g.done === c.total) st = { text: t('已完成'), cls: 'chip--done' }
    else st = { text: t('待开始'), cls: 'chip--open' }
    var chip = make('span', 'chip ' + st.cls)
    chip.append(make('span', 'dot'), make('span', '', st.text))
    top.append(chip)
    hero.append(top)
    var fig = make('div', 'hero-fig')
    if (c.total > 0) {
      fig.append(make('span', 'bignum', c.rate + '%'))
      fig.append(make('span', 'of', c.g.done + '/' + c.total + ' ' + t('已完成')))
    } else {
      fig.append(make('span', 'of', '0/0 · ' + t(emptyLabel || '尚无任务')))
    }
    hero.append(fig)
    hero.append(bar(c))
    var counts = make('div', 'counts')
    var items = [['c-doing', t('进行中'), c.g.doing, '.sec-now'], ['', t('待开始'), c.g.open, '.sec-next'], ['c-blocked', t('阻塞'), c.g.blocked, 'view:decision'], ['c-done', t('已完成'), c.g.done, 'view:progress']]
    if (c.stale.length) items.push(['c-stale', t('待核对'), c.stale.length])
    items.push(['', t('已取消'), c.g.cancelled])
    items.forEach(function (it) {
      // T-0401: count chips double as jump entries — one click to the queue
      // they summarize (scroll within overview, or switch to the 进度 tab).
      var s = it[3] ? make('button', 'count-jump ' + it[0]) : make('span', it[0])
      s.append(make('b', '', it[2] + ' '), make('span', '', it[1]))
      if (it[3]) {
        s.type = 'button'
        s.title = t('查看 {label}', { label: it[1] })
        s.addEventListener('click', function () {
          if (it[3].indexOf('view:') === 0) selectView(it[3].slice(5), false)
          else {
            var target = document.querySelector(it[3])
            if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        })
      }
      counts.append(s)
    })
    hero.append(counts)
    return hero
  }

  function renderConcl(c) {
    var attn = c.g.blocked + c.stale.length
    var card = make('div', 'concl' + (attn > 0 ? ' concl--warn' : (c.total > 0 && c.g.done === c.total ? ' concl--ok' : '')))
    card.append(make('div', 'concl-q', t('现在怎么样？')))
    var head
    if (attn > 0) head = t('整体推进中，但 {n} 个事项需要关注。', { n: attn })
    else if (c.g.doing > 0) head = t('项目推进正常，没有需要处理的事项。')
    else if (c.total > 0 && c.g.done === c.total) head = t('全部任务已完成。')
    else if (c.ready.length) head = t('有 {n} 个待开始任务。', { n: c.ready.length })
    else head = t('暂无进行中的任务。')
    card.append(make('div', 'concl-a', head))
    var list = make('ul', 'concl-list')
    function li(k) {
      var row = make('li')
      row.append(make('span', 'concl-k', k))
      var v = make('span')
      row.append(v)
      list.append(row)
      return v
    }
    if (c.blocked.length) {
      var b = c.blocked[0]
      var v1 = li(t('卡在哪'))
      v1.className = 'v-bad'
      var why = b.reason || b.title
      v1.title = why
      v1.append(detailLink(b.id, b.id, t('打开任务 {id} 详情', { id: b.id })), make('span', '', ' ' + sentence(why, 92)))
      if (c.blocked.length > 1) v1.append(make('span', '', ' ' + t('等 {n} 个阻塞', { n: c.blocked.length })))
    }
    if (c.stale.length) {
      var s = c.stale[0]
      var v2 = li(t('待核对'))
      v2.className = 'v-warn'
      v2.title = s.title
      v2.append(detailLink(s.id, s.id, t('打开任务 {id} 详情', { id: s.id })), make('span', '', ' ' + sentence(s.title, 84)))
    }
    if (c.doing.length) {
      var cur = c.doing[0]
      var vDo = li(t('正在做'))
      vDo.className = 'v-doing'
      vDo.title = cur.title
      vDo.append(detailLink(cur.id, cur.id, t('打开任务 {id} 详情', { id: cur.id })), make('span', '', ' ' + sentence(cur.title, 84)))
      if (cur.holderLabel && !isSelfTask(cur)) vDo.append(make('span', 'concl-owner', ' · ' + t('负责人 {h}', { h: cur.holderLabel })))
      if (cur.stale) vDo.append(make('span', 'v-warn', ' · ' + t('待核对')))
      if (c.doing.length > 1) vDo.append(make('span', '', ' ' + t('等 {n} 个进行中', { n: c.doing.length })))
    }
    var v3 = li(t('下一步'))
    if (c.ready.length) {
      var nx = c.ready[0]
      v3.title = nx.title
      v3.append(detailLink(nx.id, nx.id, t('打开任务 {id} 详情', { id: nx.id })), make('span', '', ' ' + sentence(nx.title, 84) + ' · ' + (nx.priority || '')))
    } else if (c.doing.length) {
      v3.append(make('span', '', t('继续推进进行中的任务。')))
    } else if (c.total > 0 && c.g.done === c.total) v3.append(make('span', '', t('全部任务已完成。')))
    else if (c.blocked.length) v3.append(make('span', '', t('等待 {n} 个阻塞解除后再推进。', { n: c.blocked.length })))
    else v3.append(make('span', '', t('暂无待开始任务。')))
    if (c.recentDone.length) {
      var lastDone = c.recentDone[0]
      var vDone = li(t('刚完成'))
      vDone.className = 'v-done'
      vDone.title = lastDone.title
      vDone.append(detailLink(lastDone.id, lastDone.id, t('打开任务 {id} 详情', { id: lastDone.id })), make('span', '', ' ' + sentence(lastDone.title, 84)))
      var doneAt = make('time', 'concl-when', ' · ' + formatWhen(lastDone.doneAt))
      doneAt.dateTime = lastDone.doneAt
      doneAt.title = dayTime(lastDone.doneAt)
      vDone.append(doneAt)
    }
    if (list.children.length) card.append(list)
    return card
  }

  // 正在做 / 接下来：不依赖里程碑分组，默认（收件箱）里程碑下的任务同样直接可见。
  function ownerBadge(task) {
    var label = task.holderLabel || task.holder
    if (!label) return null
    if (isSelfTask(task)) return null
    var badge = make('span', 'now-owner', t('负责人 {h}', { h: label }))
    badge.title = badge.textContent
    return badge
  }
  function renderDoing(c) {
    if (!c.doing.length) return null
    var listKey = state.view + ':doing'
    var listOpen = state.moreOpen.has(listKey)
    var rows = listOpen ? c.doing : c.doing.slice(0, LIST_PAGE_SIZE)
    var secNow = make('section', 'sec sec-now')
    secNow.append(make('h2', 'sec-title', t('正在做')))
    var nlist = make('div', 'now-list')
    nlist.id = 'nowList'
    rows.forEach(function (task) {
      var a = make('a', 'now-row' + (task.stale ? ' now-row--stale' : ''))
      a.href = detailUrl(task.id)
      a.target = '_blank'
      a.rel = 'noopener'
      a.title = t('打开任务详情')
      a.setAttribute('aria-label', t('打开任务 {id} 详情', { id: task.id }))
      var head = make('div', 'now-head')
      head.append(make('span', 't-dot t-dot--' + task.group))
      head.append(make('span', 't-id', task.id))
      var nowTitle = make('span', 'now-title', task.title)
      nowTitle.title = task.title
      head.append(nowTitle)
      if (task.stale) head.append(make('span', 'now-flag', t('待核对')))
      var side = make('span', 'now-side')
      var owner = ownerBadge(task)
      if (owner) side.append(owner)
      var activityAt = task.lastActivityAt || (task.latestUpdate && task.latestUpdate.at) || task.updatedAt
      if (activityAt && formatWhen(activityAt)) {
        var when = make('time', 'now-when', formatWhen(activityAt))
        when.dateTime = activityAt
        when.title = dayTime(activityAt)
        side.append(when)
      }
      if (side.children.length) head.append(side)
      a.append(head)
      var hasProgress = !!task.progressText
      var latest = task.latestUpdate
      var progText = task.progressText || (latest && latest.text) || t('尚无进展写回')
      var meta = make('div', 'now-progress')
      // T-0409: per-task label renamed to 最新写回 so 「最新进展」 names only
      // the new cross-task timeline module on this page.
      var progressKind = t('最新写回')
      var progressLabel = make('span', 'now-progress-label')
      progressLabel.append(make('span', 'now-k', progressKind))
      if (!hasProgress && latest && latest.label) progressLabel.append(make('span', 'now-kind', latest.label))
      meta.append(progressLabel)
      var progressText = make('span', 'now-progress-text', progText)
      progressText.title = progText
      meta.append(progressText)
      a.append(meta)
      nlist.append(a)
    })
    secNow.append(nlist)
    if (c.doing.length > LIST_PAGE_SIZE) {
      secNow.append(moreButton(listKey, 'nowList', t('更多正在做（余 {n} 条）', { n: c.doing.length - LIST_PAGE_SIZE }), t('收起正在做')))
    }
    return secNow
  }
  function renderNext(c, variant) {
    if (!c.ready.length) return null
    var handoff = variant === 'handoff'
    var listKey = state.view + ':next'
    var listOpen = state.moreOpen.has(listKey)
    var rows = listOpen ? c.ready : c.ready.slice(0, LIST_PAGE_SIZE)
    var secNext = make('section', 'sec sec-next')
    secNext.append(make('h2', 'sec-title', t(handoff ? '待接手' : '接下来')))
    var xlist = make('div', 'next-list')
    xlist.id = 'nextList'
    rows.forEach(function (task) {
      var a = make('a', 'next-row')
      a.href = detailUrl(task.id)
      a.target = '_blank'
      a.rel = 'noopener'
      a.title = t('打开任务详情')
      a.setAttribute('aria-label', t('打开任务 {id} 详情', { id: task.id }))
      a.append(make('span', 'next-priority', task.priority || ''))
      a.append(make('span', 't-id', task.id))
      var nextTitle = make('span', 'next-title', task.title)
      nextTitle.title = task.title
      a.append(nextTitle)
      var owner = ownerBadge(task)
      if (owner) a.append(owner)
      xlist.append(a)
    })
    secNext.append(xlist)
    if (c.ready.length > LIST_PAGE_SIZE) {
      secNext.append(moreButton(listKey, 'nextList', t(handoff ? '更多待接手（余 {n} 条）' : '更多接下来（余 {n} 条）', { n: c.ready.length - LIST_PAGE_SIZE }), t(handoff ? '收起待接手' : '收起接下来')))
    }
    return secNext
  }
  function emptyNote(text) { return make('div', 'recent-empty', text) }
  // ===== T-0409: 最新进展 cross-task progress timeline (style B, adopted) =====
  var PROGRESS_FEED_PAGE_SIZE = 8
  function progressFeedDayLabel(iso) {
    var key = String(iso || '').slice(0, 10)
    var now = new Date()
    var pad2 = function (n) { return String(n).padStart(2, '0') }
    var today = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate())
    var yesterday = new Date(now.getTime() - 86400000)
    var yKey = yesterday.getFullYear() + '-' + pad2(yesterday.getMonth() + 1) + '-' + pad2(yesterday.getDate())
    if (key === today) return t('今天 · {d}', { d: key.slice(5) })
    if (key === yKey) return t('昨天 · {d}', { d: key.slice(5) })
    return key
  }
  function renderProgressFeed(c) {
    var feed = c.progressFeed
    if (!feed) return null // old service without the field: skip silently
    var sec = make('section', 'sec sec-progress-feed pf-sec pf-style-b')
    var head = make('div', 'pf-head')
    var title = make('h2', 'pf-title', t('最新进展'))
    title.id = 'pfTitle'
    sec.setAttribute('aria-labelledby', 'pfTitle')
    head.append(title)
    var countBits = [t('共 {n} 条', { n: feed.total })]
    if (feed.total > feed.capped) countBits.push(t('仅显示最近 {n} 条', { n: feed.capped }))
    head.append(make('span', 'pf-count', countBits.join(' · ')))
    sec.append(head)
    if (!feed.items.length) {
      sec.append(emptyNote(t('暂无进展写回——任务开工或写回进度（ptask note progress）后，将按时间倒序出现在这里。')))
      return sec
    }
    var open = state.moreOpen.has(state.view + ':progressFeed')
    var items = open ? feed.items : feed.items.slice(0, PROGRESS_FEED_PAGE_SIZE)
    var ol = make('ol', 'pf-list')
    ol.id = 'pfList'
    var lastDay = null
    items.forEach(function (item, index) {
      var dayKey = String(item.at || '').slice(0, 10)
      if (dayKey !== lastDay) {
        var day = make('li', 'pf-day')
        day.append(make('span', 'pf-day-chip', progressFeedDayLabel(item.at)))
        ol.append(day)
        lastDay = dayKey
      }
      ol.append(progressFeedCard(item, index % 2 === 0 ? 'left' : 'right', index === 0))
    })
    sec.append(ol)
    if (open || feed.items.length <= PROGRESS_FEED_PAGE_SIZE) {
      if (open || feed.total > feed.capped) {
        sec.append(make('div', 'pf-end', t('已显示全部 {n} 条进展', { n: feed.items.length })))
      }
    } else {
      sec.append(moreButton(state.view + ':progressFeed', 'pfList', t('更多进展（余 {n} 条）', { n: feed.items.length - PROGRESS_FEED_PAGE_SIZE }), t('收起进展')))
    }
    return sec
  }
  function progressFeedCard(item, side, latest) {
    var li = make('li', 'pf-item pf-item--' + side + (latest ? ' pf-item--latest' : ''))
    li.append(make('span', 'pf-node'))
    var card = make('div', 'pf-card')
    // Whole card is the task link (stretched hit area), same convention as the
    // 正在做 rows; the expand button sits above the hit area and stops clicks.
    var hit = make('a', 'pf-hit')
    hit.href = detailUrl(item.taskId)
    hit.target = '_blank'
    hit.rel = 'noopener'
    hit.setAttribute('aria-label', t('打开任务 {id} 详情', { id: item.taskId }))
    card.append(hit)
    var headRow = make('div', 'pf-card-head')
    var taskLink = make('a', 'pf-task-link')
    taskLink.href = detailUrl(item.taskId)
    taskLink.target = '_blank'
    taskLink.rel = 'noopener'
    taskLink.title = item.taskId + ' ' + item.taskTitle
    taskLink.append(make('span', 'pf-tid', item.taskId))
    taskLink.append(make('span', 'pf-ttitle', item.taskTitle))
    headRow.append(taskLink)
    var sideBox = make('span', 'pf-head-side')
    var when = make('time', 'pf-when', formatWhen(item.at))
    when.dateTime = item.at
    when.title = dayTime(item.at)
    sideBox.append(when)
    if (item.by) {
      sideBox.append(make('span', 'pf-author', '· ' + (sameActor(item.by, state.currentUser) ? t('我') : item.by)))
    }
    headRow.append(sideBox)
    card.append(headRow)
    var body = make('p', 'pf-text', item.text)
    card.append(body)
    var key = item.taskId + '@' + String(item.at)
    var expanded = state.feedExpanded.has(key)
    if (expanded) card.classList.add('is-expanded')
    var expand = make('button', 'pf-expand', expanded ? t('收起') : t('展开'))
    expand.type = 'button'
    expand.hidden = true // revealed only once clamp measurement proves overflow
    expand.setAttribute('aria-expanded', String(expanded))
    expand.addEventListener('click', function (ev) {
      ev.stopPropagation()
      var nowOpen = card.classList.toggle('is-expanded')
      if (nowOpen) state.feedExpanded.add(key)
      else state.feedExpanded.delete(key)
      expand.textContent = nowOpen ? t('收起') : t('展开')
      expand.setAttribute('aria-expanded', String(nowOpen))
      if (nowOpen && !card.querySelector('.pf-moretext') && String(item.text).endsWith('…')) {
        card.append(make('p', 'pf-moretext', t('完整进度见任务详情。')))
      }
    })
    card.append(expand)
    li.append(card)
    return li
  }
  // line-clamp hides overflow, so scrollHeight > clientHeight only reads true
  // once the card is attached; re-check after every render (cheap, rAF-batched).
  function queuePfClampCheck() {
    if (typeof requestAnimationFrame !== 'function') return
    requestAnimationFrame(function () {
      document.querySelectorAll('.pf-card .pf-text').forEach(function (body) {
        var card = body.parentNode
        var expand = card.querySelector('.pf-expand')
        if (!expand) return
        var clamped = body.scrollHeight > body.clientHeight + 2
        expand.hidden = !clamped && !card.classList.contains('is-expanded')
      })
    })
  }
  function moreButton(key, controls, closedLabel, openLabel, extraClass) {
    var open = state.moreOpen.has(key)
    var btn = make('button', 'done-more list-more' + (extraClass ? ' ' + extraClass : ''), open ? openLabel : closedLabel)
    btn.type = 'button'
    btn.setAttribute('aria-expanded', String(open))
    btn.setAttribute('aria-controls', controls)
    btn.addEventListener('click', function () {
      if (state.moreOpen.has(key)) state.moreOpen.delete(key)
      else state.moreOpen.add(key)
      render()
    })
    return btn
  }
  // 每个视角独立记住里程碑展开状态；默认最多 5 个，更多时原地展开全部。
  function milestoneListState(c) {
    var items = milestoneItems(c)
    var key = state.view + ':milestones'
    var open = items.length > MILESTONE_PAGE_SIZE && state.moreOpen.has(key)
    return {
      items: items,
      key: key,
      open: open,
      visible: open ? items : items.slice(0, MILESTONE_PAGE_SIZE),
      hidden: Math.max(0, items.length - MILESTONE_PAGE_SIZE),
    }
  }
  function milestoneMoreButton(page, controls) {
    if (!page.hidden) return null
    return moreButton(page.key, controls, t('更多里程碑（余 {n} 个）', { n: page.hidden }), t('收起里程碑'), 'ms-more')
  }
  // 近期完成：按真实完成时间倒序，独立于里程碑/负责人；每项可直接下钻详情。
  function recentDoneRow(task, opts) {
    var a = make('a', 'done-row')
    a.href = detailUrl(task.id)
    a.target = '_blank'
    a.rel = 'noopener'
    a.title = t('打开任务详情')
    a.setAttribute('aria-label', t('打开已完成任务 {id} 详情', { id: task.id }))
    var head = make('div', 'done-head')
    head.append(make('span', 't-dot t-dot--done'))
    head.append(make('span', 't-id', task.id))
    var doneTitle = make('span', 'done-title', task.title)
    doneTitle.title = task.title
    head.append(doneTitle)
    var when = make('time', 'done-when', formatWhen(task.doneAt))
    when.dateTime = task.doneAt
    when.title = dayTime(task.doneAt)
    head.append(when)
    a.append(head)
    var evidence = task.doneEvidence ? String(task.doneEvidence).replace(/\s+/g, ' ').trim() : ''
    var verify = !!(opts && opts.verify)
    var versionLabel = task.doneVersionLabel !== undefined ? task.doneVersionLabel : task.doneVersion
    if (versionLabel || evidence || verify) {
      var sub = make('div', 'done-sub')
      if (versionLabel) {
        var version = make('span', 'done-version', versionLabel)
        version.title = t('版本 {v}', { v: versionLabel })
        sub.append(version)
      } else if (verify) {
        sub.append(make('span', 'done-version done-version--missing', t('未记录版本')))
      }
      if (evidence) {
        var ev = make('span', 'done-evidence', evidence)
        ev.title = evidence
        sub.append(ev)
      } else {
        sub.append(make('span', 'done-evidence done-evidence--empty', t('未记录完成证据')))
      }
      a.append(sub)
    } else {
      a.append(make('div', 'done-sub done-evidence--empty', t('未记录完成证据')))
    }
    return a
  }
  function renderRecentDone(c) {
    var sec = make('section', 'sec sec-recent')
    var heading = make('div', 'sec-head')
    heading.append(make('h2', 'sec-title', t('近期完成')))
    heading.append(make('span', 'sec-hint', t('近 24 小时 · {n} 项', { n: c.recentDone.length })))
    sec.append(heading)
    if (!c.recentDone.length) {
      sec.append(make('div', 'recent-empty', t('近 24 小时暂无已完成任务。')))
      return sec
    }
    var list = make('div', 'done-list')
    list.id = 'recentDoneList'
    var open = state.recentOpen
    ;(open ? c.recentDone : c.recentDone.slice(0, RECENT_DONE_PAGE)).forEach(function (task) { list.append(recentDoneRow(task)) })
    sec.append(list)
    var hidden = c.recentDone.length - RECENT_DONE_PAGE
    if (hidden > 0) {
      var btn = make('button', 'done-more', open ? t('收起') : t('其余 {n} 条', { n: hidden }))
      btn.type = 'button'
      btn.setAttribute('aria-expanded', String(open))
      btn.setAttribute('aria-controls', 'recentDoneList')
      btn.addEventListener('click', function () { state.recentOpen = !open; render() })
      sec.append(btn)
    }
    return sec
  }
  var TASK_GROUP_RANK = { doing: 0, open: 1, blocked: 2, done: 3, cancelled: 4 }
  var STATUS_PIE_ORDER = ['doing', 'blocked', 'open', 'done', 'cancelled']
  var STATUS_PIE_COLORS = { doing: 'accent', blocked: 'red', open: 'muted', done: 'green', cancelled: 'line' }
  // 里程碑圆点 = 多色状态占比环（饼/环形图）：切片按各状态实际任务数划分，
  // 颜色与行内任务点一致，边框色仍跟随派生状态（T-0369，替代单色填充环）。
  function statusPie(tasks) {
    var counts = {}
    tasks.forEach(function (x) { counts[x.group] = (counts[x.group] || 0) + 1 })
    var total = tasks.length
    if (!total) return 'conic-gradient(var(--surface) 0 100%)'
    var stops = []
    var acc = 0
    STATUS_PIE_ORDER.forEach(function (group) {
      var n = counts[group] || 0
      if (!n) return
      var from = (acc / total) * 100
      acc += n
      var to = (acc / total) * 100
      stops.push('var(--' + STATUS_PIE_COLORS[group] + ') ' + from.toFixed(2) + '% ' + to.toFixed(2) + '%')
    })
    return 'conic-gradient(' + (stops.join(', ') || 'var(--surface) 0 100%') + ')'
  }
  // 里程碑内固定排序：状态组（进行中→未开始→阻塞→已完成），
  // 同组内按最后更新时间倒序（T-0367 验收：任务按状态和最后更新时间显示）。
  function orderedMilestoneTasks(tasks) {
    return tasks.slice().sort(function (left, right) {
      var lr = TASK_GROUP_RANK[left.group] === undefined ? 9 : TASK_GROUP_RANK[left.group]
      var rr = TASK_GROUP_RANK[right.group] === undefined ? 9 : TASK_GROUP_RANK[right.group]
      if (lr !== rr) return lr - rr
      var lt = String(left.lastActivityAt || left.updatedAt || '')
      var rt = String(right.lastActivityAt || right.updatedAt || '')
      if (lt !== rt) return rt.localeCompare(lt)
      return String(left.id || '').localeCompare(String(right.id || ''))
    })
  }
  function mTaskRow(task) {
    var a = make('a', 'trow')
    a.href = detailUrl(task.id)
    a.target = '_blank'
    a.rel = 'noopener'
    a.title = t('打开任务详情')
    a.setAttribute('aria-label', t('打开任务 {id} 详情', { id: task.id }))
    a.append(make('span', 't-dot t-dot--' + task.group))
    a.append(make('span', 't-id', task.id))
    var rowTitle = make('span', 't-title', task.title)
    rowTitle.title = task.title
    a.append(rowTitle)
    return a
  }
  // 里程碑区回答“有哪些里程碑、各自推进到哪里、里面有哪些任务”：一行里程碑摘要
  // 加可展开任务清单（默认 5 条，按状态→最后更新时间排序）；里程碑详情页仍提供
  // 完整视图与阶段导航，两个入口共用同一份推导口径。
  function renderMilestones(c) {
    var sec = make('section', 'sec sec-milestones')
    sec.append(make('h2', 'sec-title', t('里程碑')))
    var list = make('div', 'mlist')
    list.id = 'msList-' + state.view
    var page = milestoneListState(c)
    var shown = 0
    page.visible.forEach(function (item) {
      var m = item.milestone
      var tasks = item.tasks
      if (!tasks.length) return  // 空里程碑不渲染：无任务即无信息量，避免无意义占位
      shown += 1
      var st = item.state  // 由其下任务推导，而非台账手工状态
      var isFrontier = c.frontier && m.code === c.frontier.code
      var row = make('div', 'mrow mrow--' + st + (isFrontier ? ' mrow--frontier' : '') + (m.planned ? '' : ' mrow--group'))
      var dot = make('span', 'mdot')
      row.append(dot)
      var card = make('div', 'mcard')
      var head = make('div', 'mcard-head')
      var mileName = detailLink(m.code + ' ' + (m.name || m.code), m.code, t('打开里程碑 {code} 详情', { code: m.code }), 'mname')
      mileName.title = m.code + ' ' + (m.name || m.code)
      head.append(mileName)
      // T-0388: acceptance gap vs. work-group distinction — planned checkpoints
      // keep the normal look; groups recede; 待验收 flags the missing acceptance.
      if (m.awaitingAcceptance) head.append(make('span', 'maccept', t('待验收')))
      if (!m.planned) head.append(make('span', 'mgroup', t('工作分组')))
      if (isFrontier) head.append(make('span', 'mnow', t('当前')))
      head.append(make('span', 'mstate', msLabel(st)))
      var open = state.mOpen.has(m.code) ? !!state.mOpen.get(m.code) : !!(st === 'doing' || st === 'blocked' || isFrontier)
      var btn = make('button', 'mtoggle', open ? '▾' : '▸')
      btn.type = 'button'
      btn.setAttribute('aria-expanded', String(open))
      btn.setAttribute('aria-controls', 'mb-' + m.code)
      btn.setAttribute('aria-label', t(open ? '收起 {code} 详情' : '展开 {code} 详情', { code: m.code }))
      btn.setAttribute('title', t(open ? '收起 {code} 详情' : '展开 {code} 详情', { code: m.code }))
      btn.addEventListener('click', function () {
        state.mOpen.set(m.code, !open)
        render()
      })
      head.append(btn)
      card.append(head)
      var doneCount = tasks.filter(function (x) { return x.group === 'done' }).length
      dot.style.background = statusPie(tasks)
      var figBits = [t('{done}/{total} 完成', { done: doneCount, total: tasks.length })]
      if (m.updatedAt) figBits.push(formatWhen(m.updatedAt))
      card.append(make('div', 'mfig', figBits.join(' · ')))
      // T-0409 (§14, boss-approved): in-progress milestone cards carry a
      // 「最新动线」 line — the milestone's newest progress writeback with its
      // source task, so "is this milestone still alive" reads without drilling.
      var move = st === 'doing' && c.progressFeed && c.progressFeed.byMilestone ? c.progressFeed.byMilestone[m.code] : null
      if (move) {
        var moveRow = make('div', 'mmove')
        var moveHead = make('div', 'mmove-head')
        moveHead.append(make('span', 'mmove-label', t('最新动线')))
        var moveWhen = make('time', 'mmove-when', formatWhen(move.at))
        moveWhen.dateTime = move.at
        moveWhen.title = dayTime(move.at)
        moveHead.append(moveWhen)
        moveHead.append(detailLink(move.taskId, move.taskId, t('打开任务 {id} 详情', { id: move.taskId }), 'mmove-task'))
        moveRow.append(moveHead)
        moveRow.append(make('p', 'pf-text mmove-text', move.text))
        card.append(moveRow)
      }
      row.append(card)
      list.append(row)
      if (open) {
        var body = make('div', 'mbody')
        body.id = 'mb-' + m.code
        var ordered = orderedMilestoneTasks(tasks)
        var moreKey = 'tasks:' + m.code
        var allOpen = state.moreOpen.has(moreKey)
        var visibleTasks = allOpen ? ordered : ordered.slice(0, LIST_PAGE_SIZE)
        var taskList = make('div', 'mtask-list')
        taskList.id = 'mb-' + m.code + '-tasks'
        visibleTasks.forEach(function (x) { taskList.append(mTaskRow(x)) })
        body.append(taskList)
        if (ordered.length > LIST_PAGE_SIZE) {
          body.append(moreButton(moreKey, taskList.id, t('更多任务（余 {n} 条）', { n: ordered.length - LIST_PAGE_SIZE }), t('收起任务')))
        }
        list.append(body)
      }
    })
    if (!shown) sec.append(make('div', 'mnote', t('暂无含任务的里程碑')))
    sec.append(list)
    var more = milestoneMoreButton(page, list.id)
    if (more) sec.append(more)
    return sec
  }

  function showError(title, text) {
    el('error').hidden = false
    el('errorTitle').textContent = title
    el('errorText').textContent = text
  }
  function hideError() { el('error').hidden = true }

  function renderSkeleton() {
    var box = el('body')
    box.replaceChildren()
    var hero = make('section', 'hero')
    hero.append(make('div', 'skel skel--bar'))
    hero.append(make('div', 'skel skel--big'))
    hero.append(make('div', 'skel skel--bar'))
    box.append(hero)
    for (var i = 0; i < 3; i += 1) {
      var sec = make('section', 'sec')
      sec.append(make('div', 'skel skel--bar'))
      sec.append(make('div', 'skel'))
      box.append(sec)
    }
  }

  function renderMissingId() {
    el('body').replaceChildren()
    showError(t('缺少项目标识'), t('本页只展示当前项目，需通过 ptask progress link 生成的带 id 的链接打开；不提供项目切换。'))
  }

  function hasVisibleScope() {
    var cc = compute(visibleData())
    return !(cc.total === 0 && cc.g.cancelled === 0)
  }

  // A session link is a personal observation window. When it opens on an
  // empty range, widen the scope once: first across the user's sessions, then
  // to the whole project. This is deliberately a one-shot on first render;
  // later manual checkbox choices are never overridden or reset by polling.
  function autoFallbackIfEmpty() {
    var raw = compute(state.data)
    if (raw.total === 0 && raw.g.cancelled === 0) {
      state.onlySession = false
      state.executorOnly = false
      state.fallbackNotice = ''
      return
    }
    if (hasVisibleScope()) return
    var sessionWasOn = state.onlySession && !!state.sessionId
    var executorWasOn = state.executorOnly && !!state.currentUser
    if (sessionWasOn) {
      state.onlySession = false
      if (hasVisibleScope()) {
        state.fallbackNotice = executorWasOn
          ? t('打开时当前会话暂无任务；已取消「仅当前会话」，现显示与你相关的任务。')
          : t('打开时当前会话暂无任务；已显示全项目。')
        return
      }
    }
    if (executorWasOn) {
      state.executorOnly = false
      if (hasVisibleScope()) {
        state.fallbackNotice = sessionWasOn
          ? t('打开时会话与当前用户范围内均暂无任务；已取消两项筛选，显示全项目。')
          : t('打开时当前用户名下暂无任务；已取消「仅看我的」，显示全项目。')
        return
      }
    }
    // No tasks anywhere in the project: the regular project-empty state is
    // the truthful result, not a filter problem.
    state.fallbackNotice = ''
  }

  function renderFallbackNotice() {
    if (!state.fallbackNotice) return null
    var note = make('div', 'scope-notice')
    note.id = 'scopeNotice'
    note.setAttribute('role', 'status')
    note.setAttribute('aria-live', 'polite')
    note.append(make('span', 'scope-notice-text', state.fallbackNotice))
    note.append(make('span', 'scope-notice-scope', t('当前显示：{scope}', { scope: displayScopeLabel() })))
    return note
  }

  function displayScopeLabel() {
    var scopedSession = state.onlySession && !!state.sessionId
    var scopedUser = state.executorOnly && !!state.currentUser
    if (scopedSession && scopedUser) return t('当前会话 · 仅看我的')
    if (scopedSession) return t('当前会话')
    if (scopedUser) return t('仅看我的')
    return t('全项目')
  }

  function renderEmptyData(c) {
    var box = el('body')
    box.replaceChildren()
    var bySessionHere = state.onlySession && !!state.sessionId
    var byExecutorHere = state.executorOnly && !!state.currentUser
    box.append(renderHero(c, (bySessionHere || byExecutorHere) ? '当前范围暂无任务' : '尚无任务'))
    var empty = make('div', 'empty')
    var bySession = state.onlySession && !!state.sessionId
    var byExecutor = state.executorOnly && !!state.currentUser
    if (bySession && byExecutor) {
      empty.append(make('strong', '', t('当前筛选下暂无任务')))
      empty.append(make('div', '', t('请先取消「仅当前会话」，查看本人在其他会话的任务；若仍为空，再取消「仅看我的」查看全项目。')))
    } else if (bySession) {
      empty.append(make('strong', '', t('当前会话暂无推进记录')))
      empty.append(make('div', '', t('当前会话没有持有或创建的任务；取消勾选「仅当前会话」可查看整个项目。')))
    } else if (byExecutor) {
      empty.append(make('strong', '', t('还没有属于你的任务')))
      empty.append(make('div', '', t('没有你负责或完成的任务，也没有剩余可认领任务；取消勾选「仅看我的」可查看全部任务。')))
    } else {
      empty.append(make('strong', '', t('这个项目还没有任务')))
      empty.append(make('div', '', t('告诉 Agent 想做什么，或运行 ptask create …；进度会随真实写回更新。')))
    }
    box.append(empty)
  }

  function render() {
    var box = el('body')
    hideError()
    renderScopeToggle()
    if (!state.selected) { box.replaceChildren(); renderMissingId(); return }
    if (!state.data) { renderSkeleton(); return }
    state.currentUser = deriveCurrentUser(state.data.tasks, state.sessionId)
    if (!state.autoFallbackDone) {
      state.autoFallbackDone = true
      autoFallbackIfEmpty()
    }
    renderScopeToggle()
    var c = compute(visibleData())
    bossWriteRepopulateObjects()
    bossWriteSyncBadge((c.awaitingDecision || []).length)
    renderCtx(c)
    box.replaceChildren()
    if (c.total === 0 && c.g.cancelled === 0) { renderEmptyData(c); return }
    var notice = renderFallbackNotice()
    if (notice) box.append(notice)
    box.append(renderHero(c))
    box.append(renderViewBar())
    box.append(renderActiveView(c))
    queuePfClampCheck()
  }

  // T-0380 (R19): "待你拍板" — blocked tasks waiting on the boss, aggregated
  // from structured decision cards, waiting-on=boss, and the 待老板拍板 bridge
  // open loop (ask_user_question convention). Longest waiting first. Read-only:
  // chips reuse the composer's fill mechanism (click → the composer opens with
  // the task selected and the instruction filled, editable, never auto-submitted
  // — the R17 principle).
  function awaitingAgeLabel(iso) {
    var ms = Date.parse(String(iso || ''))
    if (!isFinite(ms)) return ''
    var mins = Math.max(0, Math.floor((Date.now() - ms) / 60000))
    if (mins < 1) return LANG === 'en' ? 'Waiting just now' : '刚刚'
    var prefix = LANG === 'en' ? 'Waiting ' : '已等待 '
    if (mins < 60) return prefix + mins + (LANG === 'en' ? ' min' : ' 分钟')
    var hours = Math.floor(mins / 60)
    if (hours < 24) return prefix + hours + (LANG === 'en' ? ' h' : ' 小时')
    return prefix + Math.floor(hours / 24) + (LANG === 'en' ? ' d' : ' 天')
  }

  function renderAwaitingDecision(c) {
    var items = c.awaitingDecision || []
    if (!items.length) return null
    var sec = make('section', 'sec sec-awaiting')
    sec.append(make('h2', 'sec-title', t('待你拍板 ({n})', { n: items.length })))
    items.forEach(function (item) {
      var row = make('div', 'adec-row')
      var head = make('div', 'adec-head')
      var link = make('a', 'adec-id', item.id)
      link.href = detailUrl(item.id)
      link.target = '_blank'
      link.rel = 'noopener'
      head.append(link)
      if (item.title) {
        var titleEl = make('span', 'adec-title', item.title)
        titleEl.title = item.title
        head.append(titleEl)
      }
      var age = awaitingAgeLabel(item.askedAt)
      if (age) head.append(make('span', 'adec-age', age))
      // T-0406: review date + overdue mark survive the move to the card.
      if (item.reviewOn) {
        head.append(make('span', item.reviewOverdue ? 'adec-review adec-review--overdue' : 'adec-review',
          item.reviewOverdue ? t('复核 {date} · 已逾期', { date: item.reviewOn }) : t('复核 {date}', { date: item.reviewOn })))
      }
      if (item.waitingOn && !(item.options && item.options.length)) {
        var waitingLabel = { client: t('客户'), boss: t('老板/决策'), tech: t('技术/依赖'), other: t('其他') }[item.waitingOn] || item.waitingOn
        head.append(make('span', 'adec-waiting', t('等待：{who}', { who: waitingLabel })))
      }
      // T-0391: card options win; then best-effort parsed options from the
      // reason text; then generic action chips — the panel is always actionable.
      var chips = item.options && item.options.length
        ? item.options
        : item.derivedOptions && item.derivedOptions.length
          ? item.derivedOptions
          : genericAwaitingChips()
      // T-0405: no recommended option anywhere → the first option becomes the
      // default (marked 默认), so the panel always shows which one to pick.
      var hasRec = chips.some(function (option) { return option.recommended === true })
      // T-0404: read-first single line — the read cluster (id/title/age/review/
      // waiting) stays on one nowrap line and the only action control (the
      // options toggle) joins it as the right-hand cluster instead of owning a
      // line of its own below the question.
      var adegOpen = state.adecOpen.has(item.id)
      var toggle = null
      if (chips.length) {
        toggle = make('button', 'adec-toggle')
        toggle.type = 'button'
        toggle.setAttribute('aria-expanded', String(adegOpen))
        toggle.textContent = (adegOpen ? '▾ ' : '▸ ') + t('选项 ({n})', { n: chips.length })
        toggle.addEventListener('click', function () {
          if (state.adecOpen.has(item.id)) state.adecOpen.delete(item.id)
          else state.adecOpen.add(item.id)
          render()
        })
        head.append(toggle)
      }
      row.append(head)
      // T-0404: the question stays visible for triage but clamps to one line
      // with the full text on hover (baseline truncation contract).
      if (item.question) {
        var question = make('div', 'adec-question', item.question)
        question.title = item.question
        row.append(question)
      }
      // T-0395: the whole card toggles the options; clicks on links/buttons
      // (task id, option rows, the toggle itself) keep their native behavior.
      row.addEventListener('click', function (event) {
        if (event.target.closest('a, button')) return
        if (state.adecOpen.has(item.id)) state.adecOpen.delete(item.id)
        else state.adecOpen.add(item.id)
        render()
      })
      // T-0393: options render as full-width rows (complete label, inline why,
      // recommended mark) instead of cramped chips — nothing truncates or hides.
      // T-0394: options collapsed by default (boss); per-row open state,
      // re-rendered on toggle like the milestone/task lists.
      if (chips.length && toggle) {
        var opts = make('div', 'adec-opts')
        if (!adegOpen) opts.hidden = true
        chips.forEach(function (option, index) {
          var body = String(option.sendText || '').replace(/^T-\d+[：:]\s*/, '')
          if (!body) return
          var letter = String.fromCharCode(65 + index)
          var label = option.label || (LANG === 'en' ? 'Option ' : '方案 ') + letter
          var isDef = !hasRec && index === 0
          var opt = make('button', 'adec-opt' + (option.recommended === true ? ' adec-opt--rec' : isDef ? ' adec-opt--def' : ''))
          opt.type = 'button'
          if (option.recommended === true) opt.append(make('span', 'adec-opt-rec', t('推荐')))
          else if (isDef) opt.append(make('span', 'adec-opt-def', t('默认')))
          opt.append(make('span', 'adec-opt-label', label))
          if (option.why) opt.append(make('span', 'adec-opt-why', option.why))
          opt.title = body || label
          opt.addEventListener('click', function () { bossWriteFromDecision(item.id, body) })
          opts.append(opt)
        })
        if (opts.childElementCount) row.append(opts)
      }
      sec.append(row)
    })
    return sec
  }

  // T-0391: generic one-click actions for blocked items with neither a decision
  // card nor parseable options. The composer pre-fills editable text (never
  // auto-submitted), so one click means "draft and confirm", not "send".
  function genericAwaitingChips() {
    return [
      { label: t('按理由收口'), sendText: '按理由收口关闭；证据以任务内已记录的为准', why: t('理由中已含处置结论时一键确认；composer 预填可编辑后再发送') },
      { label: t('再议'), sendText: '保持阻塞，补证据或讨论后再定', why: t('暂缓拍板，任务保持阻塞状态') },
      { label: t('暂缓'), sendText: '暂缓处理，保留现状观察', why: t('不关闭不推进，保留现状') },
    ]
  }

  // A chip inside the 待你拍板 section: open the composer, select the task,
  // fill its instruction (editable; never auto-submitted).
  function bossWriteFromDecision(taskId, body) {
    if (!bossWrite) return
    bossWrite.panel.hidden = false
    bossWrite.typeSelect.value = 'blocked'
    bossWriteRepopulateObjects()
    bossWrite.objectSelect.value = taskId
    bossWriteRepopulatePresets()
    bossWriteSyncAuthorize()
    bossWrite.textarea.value = bossWriteTypeLabel('blocked') + ' ' + taskId + '：' + body
    bossWrite.textarea.focus()
  }

  // 卡点：紧凑单行清单，置于里程碑之后；默认只露首条，其余可展开
  // T-0379 (R18): task-level reply options. The agent that blocks a task can
  // carry decision markers in the block reason — 【决策点：一句话问题】【候选：
  // 选项甲｜选项乙】【推荐：甲】(convention: skill project-task-board §3 +
  // task-mode persona). When the selected blocked task's reason has them, the
  // composer renders task-dedicated reply chips instead of the type-level
  // static presets; without markers everything falls back to the R17 behavior.
  // Pure functions — no DOM, no writes.

  function parseDecisionMarkers(reason) {
    var text = String(reason || '')
    if (!text) return null
    var candHit = text.match(/【候选：([^】]{1,400})】/)
    if (!candHit) return null
    // Candidates separate with ｜ or ; — never /, because candidate text may
    // contain path slashes (lib/x.js would break a slash split).
    var list = candHit[1].split(/[｜|;；]/).map(function (item) { return item.trim() }).filter(Boolean).slice(0, 4)
    if (list.length < 2) return null
    var pointHit = text.match(/【决策点：([^】]{1,120})】/)
    var recHit = text.match(/【推荐：([^】]{1,120})】/)
    var recommendedIndex = -1
    if (recHit) {
      // 推荐 may be the candidate letter (方案 A → A), the candidate text, or a
      // superset of either; match all three so the chip lands on the right one.
      var rec = recHit[1].trim().replace(/^(方案|选项)\s*/, '')
      if (rec) {
        var letterIndex = /^[A-Da-d]$/.test(rec) ? rec.toUpperCase().charCodeAt(0) - 65 : -1
        for (var i = 0; i < list.length; i += 1) {
          if (list[i] === rec || list[i].indexOf(rec) !== -1 || rec.indexOf(list[i]) !== -1 || i === letterIndex) { recommendedIndex = i; break }
        }
      }
    }
    return { point: pointHit ? pointHit[1].trim() : null, candidates: list, recommendedIndex: recommendedIndex }
  }

  function bossWriteClip(value, max) {
    var clean = String(value || '').replace(/\s+/g, ' ').trim()
    return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
  }

  function bossWriteFindTask(id) {
    if (!id || !state.data) return null
    var tasks = state.data.tasks || []
    for (var i = 0; i < tasks.length; i += 1) if (tasks[i].id === id) return tasks[i]
    return null
  }

  // Blocked type: task-dedicated reply chips. The structured decisionRequest
  // (ptask block --decision, T-0380) wins; the R18 reason markers are the
  // lightweight fallback; without either the caller keeps the static presets.
  function blockedDecisionChips(task) {
    var fromRequest = decisionRequestChips(task)
    if (fromRequest) return fromRequest
    return reasonMarkerChips(task)
  }

  function decisionRequestChips(task) {
    var request = task && task.decisionRequest
    if (!request || !request.options || !request.options.length) return null
    var isEn = LANG === 'en'
    var chips = []
    request.options.forEach(function (option, index) {
      // sendText is the instruction body; strip a leading task-id prefix the
      // agent may have included (the fill re-concatenates the key variable).
      var body = String(option.sendText || '').replace(/^T-\d+[：:]\s*/, '')
      if (!body) return
      var letter = String.fromCharCode(65 + index)
      chips.push({
        label: option.label || (isEn ? 'Option ' : '方案 ') + letter,
        body: body,
        recommended: option.recommended === true,
        why: option.why || null,
      })
    })
    if (!chips.length) return null
    return { point: request.question ? bossWriteClip(request.question, 80) : null, chips: chips }
  }

  function reasonMarkerChips(task) {
    var parsed = parseDecisionMarkers(task && task.reason)
    if (!parsed) return null
    var isEn = LANG === 'en'
    var chips = []
    parsed.candidates.forEach(function (cand, index) {
      var letter = String.fromCharCode(65 + index)
      var recommended = index === parsed.recommendedIndex
      var label = (recommended ? (isEn ? 'Recommended · ' : '按推荐 · ') : '') + (isEn ? 'Option ' : '方案 ') + letter
      if (cand) label += (isEn ? ': ' : '：') + bossWriteClip(cand, 16)
      chips.push({
        label: label,
        body: recommended
          ? '同意按推荐方案 ' + letter + (cand ? '（' + cand + '）' : '') + '推进'
          : '选方案 ' + letter + (cand ? '（' + cand + '）' : '') + '，按此推进',
        recommended: recommended,
      })
    })
    chips.push({ label: t('先看更多信息'), body: '这个决策点我需要先看更多对比信息再定', recommended: false })
    return { point: parsed.point, chips: chips }
  }

  // Task type: chips derived from a doing task's current state — stale rows get
  // a nudge (H3), a written progressText gets a confirm-and-report chip (H1),
  // every doing task gets a keep-advancing chip. Open tasks keep the static set.
  function taskStatusChips(task) {
    if (!task || task.status !== 'doing') return null
    var chips = []
    if (task.stale) {
      chips.push({ label: t('催办写回进度'), body: '请跟进——写回当前进度与卡点；若受阻请显式阻塞，并给出待老板拍板的选项', warn: true })
    }
    var progress = bossWriteClip(task.progressText, 48)
    if (progress) chips.push({ label: t('确认进度并汇报'), body: '最新进度「' + progress + '」是否仍准确？请汇报下一步与卡点' })
    chips.push({ label: t('继续推进'), body: '继续推进该任务，按检查点写回进度，受阻立即汇报' })
    return { point: null, chips: chips }
  }

  // T-0381 (R20, H4): milestone-dedicated chips from the milestone's completion
  // state. The fill mechanism concatenates 「里程碑 <code>：」, so bodies carry
  // only the instruction.
  function bossWriteFindMilestone(code) {
    if (!code || !state.data) return null
    var milestones = state.data.milestones || []
    for (var i = 0; i < milestones.length; i += 1) if (milestones[i].code === code) return milestones[i]
    return null
  }

  function milestoneChips(milestone) {
    if (!milestone) return null
    var progress = milestone.progress || {}
    var done = Number(progress.done) || 0
    var total = Number(progress.total) || 0
    var complete = total > 0 && done >= total
    return {
      point: null,
      chips: [
        { label: t('验收里程碑'), body: '请汇报达成情况与剩余事项（已完成 ' + done + '/' + total + '）', recommended: complete },
        { label: t('汇报剩余与风险'), body: '请列出剩余事项、风险与依赖' },
        { label: t('暂缓'), body: '暂缓，等待我确认后续安排' },
      ],
    }
  }

  // T-0381 (R20, F): read-only parse preview — recognizes common instruction
  // patterns after a task id and shows what the agent will do with it.
  // PREVIEW ONLY: sending is unchanged (verbatim to BOSS-INBOX), nothing
  // auto-executes and task creation is never implied (boss ruling R16).
  function parseInstructionPreview(value) {
    var text = String(value || '')
    var ref = text.match(/T-\d{4,}/i)
    if (!ref) return null
    var tail = text.slice(ref.index + ref[0].length)
    if (/(允许|同意|按推荐|通过|批准|照办|就按)/.test(tail)) return t('识别：同意该任务方案——发送后 agent 记录决策并执行')
    if (/(挂起|暂缓|缓缓|放一放|先停|别动)/.test(tail)) return t('识别：挂起该任务——发送后 agent 释放并记录未决事项')
    if (/(验收|签收)/.test(tail)) return t('识别：验收结论——发送后 agent 按你的结论处理（验收权在你）')
    return t('识别：含任务编号的指令——原文下发，agent 在检查点解析处理')
  }

  function bossWriteSyncParse() {
    if (!bossWrite) return
    var preview = parseInstructionPreview(bossWrite.textarea.value)
    bossWrite.parseRow.textContent = preview || ''
    bossWrite.parseRow.hidden = !preview
  }

  // T-0381 (R20, H5): id/title completion for the textarea's trailing token.
  function bossWriteTrailingToken(value) {
    var match = /([^\s]*)$/.exec(String(value || ''))
    return match ? match[1] : ''
  }

  function bossWriteSuggestions(value) {
    var token = bossWriteTrailingToken(value)
    if (token.length < 2) return []
    var idLike = /^[TtMm]-?\d{0,4}$/.test(token)
    var cjkLike = /^[一-鿿]{2,}$/.test(token)
    if (!idLike && !cjkLike) return []
    var data = state.data || {}
    var upper = token.toUpperCase()
    var out = []
    ;(data.tasks || []).forEach(function (task) {
      if (out.length >= 5) return
      var hit = idLike ? String(task.id || '').toUpperCase().indexOf(upper) === 0 : (task.title || '').indexOf(token) === 0
      if (hit) out.push({ id: task.id, title: task.title || '' })
    })
    ;(data.milestones || []).forEach(function (milestone) {
      if (out.length >= 5) return
      var hit = idLike ? String(milestone.code || '').toUpperCase().indexOf(upper) === 0 : (milestone.name || '').indexOf(token) === 0
      if (hit) out.push({ id: milestone.code, title: milestone.name || '' })
    })
    return out
  }

  function bossWriteSyncSuggest() {
    if (!bossWrite) return
    var row = bossWrite.suggestRow
    row.replaceChildren()
    row.hidden = true
    var suggestions = bossWriteSuggestions(bossWrite.textarea.value)
    if (!suggestions.length) return
    row.hidden = false
    suggestions.forEach(function (item) {
      var chip = make('button', 'boss-write-preset boss-write-suggest', item.id + (item.title ? ' ' + bossWriteClip(item.title, 12) : ''))
      chip.type = 'button'
      chip.addEventListener('click', function () {
        var value = String(bossWrite.textarea.value || '')
        var token = bossWriteTrailingToken(value)
        bossWrite.textarea.value = token ? value.slice(0, value.length - token.length) + item.id : value + item.id
        bossWrite.textarea.focus()
        bossWriteSyncParse()
        bossWriteSyncSuggest()
      })
      row.append(chip)
    })
  }

  // T-0381 (R20, H6): the boss's pinned instructions from BOSS-TEMPLATES.md
  // (read-only file channel — no browser storage). Filled verbatim: the boss's
  // own complete wording, no type/id prefix.
  // ===== R16 route A: boss quick-write controls (restricted localhost writes) =====
  // A persistent overlay on documentElement (survives render()'s body
  // replaceChildren). T-0406: definitions restored here after the 卡点-removal
  // splice accidentally took them with renderBlockers.
  var bossWrite = null

  var BOSS_WRITE_TYPES = [
    { key: 'milestone', label: '里程碑', en: 'Milestone' },
    { key: 'task', label: '任务', en: 'Task' },
    { key: 'blocked', label: '阻塞项', en: 'Blocker' },
  ]

  // Per-type preset instruction templates. Milestone and task sets are
  // deliberately separate (boss requirement): clicking one fills the editable
  // textarea, it never submits.
  var BOSS_WRITE_PRESETS = {
    blocked: [
      '请说明该阻塞项的具体原因与等待对象',
      '请先挂起，等待外部输入到位',
      '请升级该阻塞项，我来协调资源',
    ],
    task: [
      '请推进该任务并汇报当前进展与卡点',
      '请汇报该任务的最新进展与下一步',
      '请自查该任务的验收标准并回报结论',
      '请先挂起该任务，稍后我确认细节',
    ],
    milestone: [
      '请汇报该里程碑的达成情况与剩余事项',
      '请评估该里程碑是否可以验收',
      '请列出该里程碑的风险与依赖',
      '请准备该里程碑的归档材料',
    ],
  }

  function bossWriteRepopulateTemplates() {
    if (!bossWrite) return
    var row = bossWrite.templatesRow
    row.replaceChildren()
    var lines = ((state.data || {}).bossTemplates || {}).lines || []
    row.hidden = !lines.length
    if (!lines.length) return
    row.append(make('span', 'boss-write-histlabel', t('我的常用')))
    lines.forEach(function (line) {
      var chip = make('button', 'boss-write-preset', bossWriteClip(line, 18))
      chip.type = 'button'
      chip.title = line
      chip.addEventListener('click', function () {
        bossWrite.textarea.value = line
        bossWrite.textarea.focus()
        bossWriteSyncParse()
        bossWriteSyncSuggest()
      })
      row.append(chip)
    })
  }

  // T-0381 (R20, C): history-reference group for blocked tasks — similar past
  // replies (traceable citations) + frequent replies (used ≥2×). Purely
  // additive reference; chips fill the editable textarea like every other
  // option (never auto-submitted).
  function bossWriteRepopulateHistory(type, selected) {
    if (!bossWrite) return
    var row = bossWrite.histRow
    row.replaceChildren()
    row.hidden = true
    if (type !== 'blocked' || !selected) return
    var data = state.data || {}
    var cases = (selected.historySuggestions && selected.historySuggestions.cases) || []
    var common = data.replyCommon || []
    if (!cases.length && !common.length) return
    row.hidden = false
    row.append(make('span', 'boss-write-histlabel', t('历史参考')))
    var fill = function (body) {
      var currentId = bossWrite.objectSelect.value
      if (!currentId) { bossWrite.status.textContent = t('请先选择对象'); return }
      bossWrite.textarea.value = bossWriteTypeLabel(type) + ' ' + currentId + '：' + body
      bossWrite.textarea.focus()
      bossWriteSyncParse()
    }
    cases.forEach(function (item) {
      var chip = make('button', 'boss-write-preset boss-write-hist', item.taskId + ' · ' + bossWriteClip(item.text, 14))
      chip.type = 'button'
      chip.title = t('你当时对该任务的回复：{text}（{task}）', { text: item.text, task: item.taskId })
      chip.addEventListener('click', function () { fill(item.text) })
      row.append(chip)
    })
    common.forEach(function (item) {
      var chip = make('button', 'boss-write-preset boss-write-hist', bossWriteClip(item.text, 14))
      chip.type = 'button'
      chip.title = t('常用回复 · 出现 {count} 次', { count: item.count })
      chip.addEventListener('click', function () { fill(item.text) })
      row.append(chip)
    })
  }

  function bossWriteTypeLabel(key) {
    var hit = BOSS_WRITE_TYPES.filter(function (type) { return type.key === key })[0]
    return hit ? hit.label : key
  }

  // Object list filtered by type. Data-model mapping note: "阻塞项" is not a
  // separate entity — it is tasks whose status is `blocked`; "任务" covers
  // active (open/doing) tasks; milestones are M- codes.
  function bossWriteObjects(type) {
    var data = state.data || {}
    var tasks = data.tasks || []
    if (type === 'milestone') {
      return (data.milestones || []).filter(function (m) { return m && m.code }).map(function (m) {
        return { id: m.code, title: m.name || '' }
      })
    }
    if (type === 'blocked') {
      return tasks.filter(function (task) { return task.status === 'blocked' }).map(function (task) {
        return { id: task.id, title: task.title || '' }
      })
    }
    return tasks.filter(function (task) { return task.status === 'open' || task.status === 'doing' }).map(function (task) {
      return { id: task.id, title: task.title || '' }
    })
  }

  function bossWriteRepopulateObjects() {
    if (!bossWrite) return
    var select = bossWrite.objectSelect
    var previous = select.value
    var type = bossWrite.typeSelect.value
    select.replaceChildren()
    var objects = bossWriteObjects(type)
    var placeholder = make('option', '', '')
    placeholder.value = ''
    placeholder.textContent = objects.length ? t('选择对象') : t('该类型暂无可选对象')
    select.append(placeholder)
    objects.forEach(function (obj) {
      var option = make('option', '', '')
      option.value = obj.id
      option.textContent = obj.title ? obj.id + ' · ' + obj.title : obj.id
      select.append(option)
    })
    var stillThere = false
    for (var i = 0; i < select.options.length; i += 1) if (select.options[i].value === previous) stillThere = true
    if (previous && stillThere) select.value = previous
    bossWriteRepopulatePresets()
    bossWriteRepopulateTemplates()
    bossWriteSyncAuthorize()
  }

  function bossWriteRepopulatePresets() {
    if (!bossWrite) return
    var row = bossWrite.presetRow
    row.replaceChildren()
    var type = bossWrite.typeSelect.value
    var selectedId = bossWrite.objectSelect.value
    // T-0379 (R18): task-dedicated options replace the static set whenever the
    // selected object's context yields them (blocked decision markers / doing
    // status); anything else falls back to the type-level static presets.
    var selected = bossWriteFindTask(selectedId)
    var custom = null
    if (type === 'blocked' && selected) custom = blockedDecisionChips(selected)
    else if (type === 'task' && selected) custom = taskStatusChips(selected)
    else if (type === 'milestone' && selectedId) custom = milestoneChips(bossWriteFindMilestone(selectedId))
    if (custom) {
      if (custom.point) row.append(make('div', 'boss-write-decision', t('决策点：{point}', { point: custom.point })))
      custom.chips.forEach(function (chip) {
        var chipEl = make('button', 'boss-write-preset' + (chip.recommended ? ' boss-write-preset--rec' : '') + (chip.warn ? ' boss-write-preset--warn' : ''), chip.label)
        chipEl.type = 'button'
        chipEl.title = chip.why || chip.body
        chipEl.addEventListener('click', function () {
          var currentId = bossWrite.objectSelect.value
          if (!currentId) { bossWrite.status.textContent = t('请先选择对象'); return }
          // Fill for editing with the key variable auto-concatenated; never submit.
          bossWrite.textarea.value = bossWriteTypeLabel(type) + ' ' + currentId + '：' + chip.body
          bossWrite.textarea.focus()
        })
        row.append(chipEl)
      })
    } else {
    ;(BOSS_WRITE_PRESETS[type] || []).forEach(function (body) {
      var chip = make('button', 'boss-write-preset', body)
      chip.type = 'button'
      chip.addEventListener('click', function () {
        var currentId = bossWrite.objectSelect.value
        if (!currentId) { bossWrite.status.textContent = t('请先选择对象'); return }
        // Fill for editing with the key variable auto-concatenated; never submit.
        bossWrite.textarea.value = bossWriteTypeLabel(type) + ' ' + currentId + '：' + body
        bossWrite.textarea.focus()
      })
      row.append(chip)
    })
    }
    // T-0381 (R20, C): history-reference group under the chips (blocked type).
    bossWriteRepopulateHistory(type, selected)
  }

  function bossWriteSyncAuthorize() {
    if (!bossWrite) return
    bossWrite.authorize.hidden = !(bossWrite.typeSelect.value === 'blocked' && bossWrite.objectSelect.value)
  }

  // T-0380 (R19): the ⚡ fab carries the count of items awaiting the boss.
  function bossWriteSyncBadge(count) {
    if (!bossWrite || !bossWrite.badge) return
    bossWrite.badge.textContent = count > 0 ? String(count) : ''
    bossWrite.badge.hidden = !(count > 0)
  }

  function buildBossWriteOverlay() {
    var overlay = make('div', 'boss-write-overlay')
    var panel = make('div', 'boss-write-panel')
    panel.hidden = true

    var typeRow = make('div', 'boss-write-row')
    typeRow.append(make('span', 'boss-write-rowlabel', t('类型')), (function () {
      var select = make('select', 'boss-write-select', '')
      BOSS_WRITE_TYPES.forEach(function (type) {
        var option = make('option', '', '')
        option.value = type.key
        // Type-selector labels bypass the STR dict on purpose: a '里程碑' STR
        // key would collide with the milestones-section title's translation.
        option.textContent = LANG === 'en' ? type.en : type.label
        select.append(option)
      })
      select.value = 'task'
      return select
    })())
    var objectRow = make('div', 'boss-write-row')
    var objectSelect = make('select', 'boss-write-select', '')
    objectRow.append(make('span', 'boss-write-rowlabel', t('对象')), objectSelect)

    // T-0381 (R20): pinned templates (H6), history reference (C), parse
    // preview (F) and id suggestions (H5) rows around the preset chips.
    var templatesRow = make('div', 'boss-write-presets boss-write-templates')
    templatesRow.hidden = true
    var presetRow = make('div', 'boss-write-presets')
    var histRow = make('div', 'boss-write-presets boss-write-history')
    histRow.hidden = true
    var parseRow = make('div', 'boss-write-parse', '')
    parseRow.hidden = true
    var suggestRow = make('div', 'boss-write-presets boss-write-suggestrow')
    suggestRow.hidden = true
    var textarea = make('textarea', 'boss-write-text', '')
    textarea.rows = 3
    textarea.placeholder = t('预设或自定义要求…（点击预设填入后可编辑）')
    var status = make('div', 'boss-write-status', '')
    var actions = make('div', 'boss-write-actions')
    var authorize = make('button', 'boss-write-authorize', t('授权解除'))
    authorize.type = 'button'
    authorize.hidden = true
    var send = make('button', 'boss-write-send', t('发送'))
    send.type = 'button'
    var cancel = make('button', 'boss-write-cancel', t('取消'))
    cancel.type = 'button'
    actions.append(authorize, send, cancel)
    panel.append(typeRow, objectRow, templatesRow, presetRow, histRow, parseRow, suggestRow, textarea, status, actions)

    var fab = make('button', 'boss-write-fab', '')
    fab.type = 'button'
    fab.textContent = '⚡'
    fab.title = t('下发指令')
    fab.setAttribute('aria-label', t('下发指令'))
    // T-0380 (R19): count badge — how many items are awaiting the boss.
    var badge = make('span', 'boss-write-badge', '')
    badge.hidden = true
    fab.append(badge)
    overlay.append(panel, fab)
    document.documentElement.appendChild(overlay)

    bossWrite = {
      overlay: overlay, panel: panel, typeSelect: typeRow.lastChild, objectSelect: objectSelect,
      presetRow: presetRow, textarea: textarea, status: status, send: send, authorize: authorize,
      badge: badge,
      templatesRow: templatesRow, histRow: histRow, parseRow: parseRow, suggestRow: suggestRow,
    }

    bossWrite.typeSelect.addEventListener('change', function () { bossWriteRepopulateObjects() })
    objectSelect.addEventListener('change', function () { bossWriteRepopulatePresets(); bossWriteSyncAuthorize() })
    // T-0381 (R20): live parse preview (F) + id suggestions (H5) as the boss types.
    textarea.addEventListener('input', function () { bossWriteSyncParse(); bossWriteSyncSuggest() })
    fab.addEventListener('click', function () {
      panel.hidden = !panel.hidden
      if (!panel.hidden) { bossWriteRepopulateObjects(); textarea.focus() }
    })
    cancel.addEventListener('click', function () {
      panel.hidden = true
      status.textContent = ''
      bossWriteSyncParse()
    })
    send.addEventListener('click', function () {
      var text = String(textarea.value || '').trim()
      if (!text) { status.textContent = t('请填写或点击预设要求'); return }
      send.disabled = true
      fetch('/api/boss-instruction', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: projectId, text: text }),
      }).then(function (response) {
        return response.json().catch(function () { return null }).then(function (data) {
          if (!response.ok || !data || !data.ok) throw new Error((data && data.message) || 'HTTP ' + response.status)
          status.textContent = t('已下发，agent 将在检查点响应')
          textarea.value = ''
          panel.hidden = true
          poll()
        })
      }).catch(function (error) {
        status.textContent = t('下发失败') + '：' + (error && error.message ? error.message : '')
      }).finally(function () { send.disabled = false })
    })
    authorize.addEventListener('click', function () {
      var id = objectSelect.value
      if (!id) { status.textContent = t('请先选择对象'); return }
      authorize.disabled = true
      fetch('/api/task-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: projectId, id: id, action: 'unblock' }),
      }).then(function (response) {
        return response.json().catch(function () { return null }).then(function (data) {
          if (!response.ok || !data || !data.ok) throw new Error((data && data.message) || 'HTTP ' + response.status)
          status.textContent = t('已授权解除')
          poll()
        })
      }).catch(function () {
        status.textContent = t('授权失败')
      }).finally(function () { authorize.disabled = false })
    })

    return bossWrite
  }

  function milestoneItems(c) {
    // c.msStates is already ordered by state priority (doing → pending/open →
    // blocked → done) and then latest update descending.
    return c.msStates.filter(function (item) { return item.tasks.length > 0 })
  }

  // ===== 分支状态（以分支为主体，仅总览显示） =====
  // Every row is a repository branch, never a task. The branch scanner writes
  // each branch's merge verdict into SQLite; this page only renders that
  // projection. State is expressed once at group level, never repeated as a
  // badge on every card.
  function branchFact(label, value, cls, title) {
    var fact = make('span', 'bt-fact' + (cls ? ' ' + cls : ''))
    fact.append(make('span', 'bt-fact__label', label))
    var val = make(cls && cls.indexOf('bt-fact--code') >= 0 ? 'code' : 'span', 'bt-fact__value', value)
    if (title) val.title = title
    fact.append(val)
    return fact
  }
  // Local-vs-remote push fact. Returns null when there is nothing worth
  // showing (no remote, remote-only branch, or fully in sync unless
  // includeSync). ahead = unpushed local commits; behind = remote-only commits.
  function pushStatusText(push, isDefault, defaultName, includeSync) {
    if (!push) return null
    if (push.hasRemoteTwin !== true) {
      return isDefault ? t('本地 {branch} 尚未推送到远端', { branch: defaultName }) : t('仅本地，尚未推送到远端')
    }
    var ahead = Number(push.ahead) || 0
    var behind = Number(push.behind) || 0
    var b = isDefault ? defaultName : null
    if (ahead > 0 && behind > 0) return b ? t('本地 {branch} 领先 {ahead}、落后 {behind} 个提交', { branch: b, ahead: ahead, behind: behind }) : t('本地领先 {ahead}、落后 {behind} 个提交', { ahead: ahead, behind: behind })
    if (ahead > 0) return b ? t('本地 {branch} 领先 {ahead} 个提交，尚未推送', { branch: b, ahead: ahead }) : t('本地领先 {ahead} 个提交，尚未推送', { ahead: ahead })
    if (behind > 0) return b ? t('本地 {branch} 落后 {behind} 个提交', { branch: b, behind: behind }) : t('本地落后 {behind} 个提交', { behind: behind })
    return includeSync ? t('已与远端同步') : null
  }
  function pendingReasonText(task) {
    var version = task.version || '—'
    switch (task.reason) {
      case 'already_in_main': return t('版本 {v} 在主分支，不在本分支', { v: version })
      case 'commit_not_found': return t('记录的提交 {v} 在仓库中找不到', { v: version })
      case 'no_commit_hash': return t('完成版本“{v}”不是可解析的提交 hash', { v: version })
      case 'ambiguous_repository': return t('提交 {v} 存在于多个仓库，无法判定归属', { v: version })
      case 'ambiguous_branch': return t('多个仓库存在同名分支，无法仅凭分支名判定归属')
      default: return t('记录的提交 {v} 不在本分支独有历史中', { v: version })
    }
  }
  function renderBranchAttribution(item) {
    var box = make('div', 'bt-attrib')
    var info = item.attribution
    if (!info) {
      box.append(make('div', 'bt-attrib__waiting', t('任务归属尚未分析，等待下次 Git 同步')))
      return box
    }
    var linked = make('div', 'bt-attrib__row bt-attrib__row--tasks')
    linked.append(make('span', 'bt-attrib__label', t('分支内任务')))
    var linkedValue = make('span', 'bt-attrib__value')
    if (info.linkedTasks.length) {
      info.linkedTasks.forEach(function (task) {
        var aria = task.title ? t('打开任务 {id} 详情：{title}', { id: task.id, title: task.title }) : t('打开任务 {id} 详情', { id: task.id })
        linkedValue.append(detailLink(task.id, task.id, aria, 'bt-task'))
      })
    } else {
      linkedValue.append(make('span', 'bt-attrib__none', t('暂无已确认任务')))
    }
    linked.append(linkedValue)
    box.append(linked)
    if (info.pendingTasks.length) {
      var pending = make('div', 'bt-attrib__row bt-attrib__row--pending')
      pending.append(make('span', 'bt-attrib__label', t('归属待核对')))
      var pendingValue = make('span', 'bt-attrib__value')
      info.pendingTasks.forEach(function (task) {
        var entry = make('span', 'bt-pending')
        var aria = task.title ? t('打开任务 {id} 详情：{title}', { id: task.id, title: task.title }) : t('打开任务 {id} 详情', { id: task.id })
        var link = detailLink(task.id, task.id, aria, 'bt-task bt-task--pending')
        if (task.title) link.title = aria
        entry.append(link, make('span', 'bt-pending__why', pendingReasonText(task)))
        pendingValue.append(entry)
      })
      pending.append(pendingValue)
      box.append(pending)
    }
    var unknown = make('div', 'bt-attrib__row bt-attrib__row--unknown')
    unknown.append(make('span', 'bt-attrib__label', t('未知提交记录')))
    var unknownValue = make('span', 'bt-attrib__value bt-attrib__value--stack')
    if (info.unattributedCommits.length) {
      info.unattributedCommits.forEach(function (commit) {
        var line = make('span', 'bt-commit')
        var sha = make('code', 'bt-commit__sha', String(commit.sha).slice(0, 7))
        sha.title = commit.sha
        line.append(sha)
        if (commit.subject) {
          var subject = make('span', 'bt-commit__subject', commit.subject)
          subject.title = commit.subject
          line.append(subject)
        }
        line.title = commit.subject ? commit.sha + ' · ' + commit.subject : commit.sha
        unknownValue.append(line)
      })
      var remaining = (info.unattributedCommitCount || info.unattributedCommits.length) - info.unattributedCommits.length
      if (remaining > 0) unknownValue.append(make('span', 'bt-attrib__none', t('另有 {n} 条未列出', { n: remaining })))
    } else {
      unknownValue.append(make('span', 'bt-attrib__none bt-attrib__none--clear', info.uniqueCommitCount > 0 ? t('无（{n} 个分支独有提交均已关联任务）', { n: info.uniqueCommitCount }) : t('无')))
    }
    unknown.append(unknownValue)
    box.append(unknown)
    return box
  }
  // Unpushed-work block for branches ahead of their remote twin: the tasks
  // that delivered unpushed commits plus the unpushed commits themselves, in
  // the same visual language as the lonely-branch attribution block.
  function renderPushDetail(item) {
    var info = item.pushDetail
    if (!info) return null
    var box = make('div', 'bt-attrib bt-push')
    var tasks = make('div', 'bt-attrib__row bt-attrib__row--tasks')
    tasks.append(make('span', 'bt-attrib__label', t('未推送任务')))
    var tasksValue = make('span', 'bt-attrib__value')
    if (info.linkedTasks.length) {
      info.linkedTasks.forEach(function (task) {
        var aria = task.title ? t('打开任务 {id} 详情：{title}', { id: task.id, title: task.title }) : t('打开任务 {id} 详情', { id: task.id })
        tasksValue.append(detailLink(task.id, task.id, aria, 'bt-task'))
      })
    } else {
      tasksValue.append(make('span', 'bt-attrib__none', t('未推送提交均无关联任务')))
    }
    tasks.append(tasksValue)
    box.append(tasks)
    var commits = make('div', 'bt-attrib__row bt-attrib__row--unknown')
    commits.append(make('span', 'bt-attrib__label', t('未推送提交记录')))
    var commitsValue = make('span', 'bt-attrib__value bt-attrib__value--stack')
    if (info.unpushedCommits.length) {
      info.unpushedCommits.forEach(function (commit) {
        var line = make('span', 'bt-commit')
        var sha = make('code', 'bt-commit__sha', String(commit.sha).slice(0, 7))
        sha.title = commit.sha
        line.append(sha)
        if (commit.subject) {
          var subject = make('span', 'bt-commit__subject', commit.subject)
          subject.title = commit.subject
          line.append(subject)
        }
        line.title = commit.subject ? commit.sha + ' · ' + commit.subject : commit.sha
        commitsValue.append(line)
      })
      var remaining = (info.unpushedCommitCount || info.unpushedCommits.length) - info.unpushedCommits.length
      if (remaining > 0) commitsValue.append(make('span', 'bt-attrib__none', t('另有 {n} 条未列出', { n: remaining })))
    } else {
      commitsValue.append(make('span', 'bt-attrib__none bt-attrib__none--clear', info.uniqueCommitCount > 0 ? t('无（{n} 个未推送提交均已关联任务）', { n: info.uniqueCommitCount }) : t('无')))
    }
    commits.append(commitsValue)
    box.append(commits)
    return box
  }
  function renderBranchItem(item) {
    // Each branch is a flat list card (no timeline rail or marker). The
    // default branch is the trunk target (blue); independent branches are
    // not yet merged into it (violet). The card carries the branch's own
    // facts; state colour comes from the item class via --bt.
    var isDefault = item.isDefault === true
    var normal = item.normal === true
    var stateKey = isDefault ? 'default' : (normal ? 'merged' : 'lonely')
    var li = make('li', 'bt-item bt-item--' + stateKey)
    li.dataset.btBranch = item.name
    li.dataset.btState = stateKey
    li.dataset.btLonely = (normal || isDefault) ? 'false' : 'true'
    var card = make('article', 'bt-card')
    var titleRow = make('div', 'bt-title-row')
    var branchName = make('code', 'bt-branch', item.name)
    branchName.title = item.name
    titleRow.append(branchName)
    if (item.scope === 'remote') titleRow.append(make('span', 'bt-scope', t('仅远端')))
    if (item.tipAt) {
      var time = make('time', 'bt-when', formatWhen(item.tipAt))
      time.dateTime = item.tipAt
      time.title = t('最新提交于 {at}', { at: dayTime(item.tipAt) })
      titleRow.append(time)
    }
    card.append(titleRow)
    var facts = make('div', 'bt-facts')
    // Group headers already state the merge verdict, and repository meta names
    // the default branch. Cards therefore carry only branch-specific facts.
    if (item.tip) facts.append(branchFact(t('最新提交'), String(item.tip).slice(0, 7), 'bt-fact--code bt-fact--commit', item.tip))
    // Push status is shown only when it carries information (unpushed local
    // commits, remote-only commits, or a branch with no remote twin yet).
    var pushText = pushStatusText(item.push, isDefault, item.name, false)
    if (pushText) facts.append(branchFact(t('推送状态'), pushText, 'bt-fact--push', pushText))
    if (Array.isArray(item.contains) && item.contains.length) facts.append(branchFact(t('已并入的分支'), item.contains.join('、'), 'bt-fact--contains', item.contains.join('、')))
    // Supplemental facts carry longer prose: keep them after the primary
    // identity facts and let each occupy its own label/value row so the value
    // wraps under itself instead of orphaning the label.
    if (!normal && item.patchEquivalent) facts.append(branchFact(t('内容状态'), t('内容已在 {target}（补丁等价）', { target: item.patchEquivalentIn || 'main' }), 'bt-fact--equivalent'))
    if (!normal && item.dirty && Number(item.dirty.total) > 0) {
      facts.append(branchFact(t('工作区'), t('{n} 处未提交改动（已跟踪 {tracked}，未跟踪 {untracked}）', { n: item.dirty.total, tracked: item.dirty.tracked, untracked: item.dirty.untracked }), 'bt-fact--dirty'))
    }
    card.append(facts)
    if (!normal && !isDefault) card.append(renderBranchAttribution(item))
    var pushBlock = renderPushDetail(item)
    if (pushBlock) card.append(pushBlock)
    li.append(card)
    return li
  }
  function lonelyItemsOf(panel) {
    var all = Array.isArray(panel && panel.items) ? panel.items : []
    return all.filter(function (item) { return item && item.lonely === true })
  }
  function branchCountsNode(lonelyCount) {
    var summary = make('div', 'bt-counts')
    var count = Number(lonelyCount) || 0
    if (count > 0) {
      var chip = make('span', 'bt-count bt-count--lonely')
      chip.append(make('span', 'bt-count__dot'), make('span', '', t('独立分支')), make('b', '', String(count)))
      summary.append(chip)
    }
    return summary
  }
  // One repository's branches as a single flat list: the default branch plus
  // every independent branch, newest first, five at a time with an expand
  // control. No collapsible groups and no timeline rail; each branch is a card
  // carrying its own facts. Merged-into-default, merged-elsewhere, local-only
  // and unverified rows stay in the API snapshot but are not rendered.
  function branchRepoBody(panel, repoKey) {
    var fragment = document.createDocumentFragment()
    var repo = panel.repo || {}
    var defaultName = repo.defaultBranch || (panel.trunk && panel.trunk.name) || 'main'
    var totalBranches = Number(panel.counts && panel.counts.total) || 0
    var meta = make('div', 'bt-meta')
    meta.append(make('span', 'bt-meta__branch', defaultName + (repo.remoteName ? ' · ' + repo.remoteName + '/' + defaultName : '')))
    if (panel.scanned) {
      meta.append(make('span', 'bt-meta__total', totalBranches > 0 ? t('共 {n} 个分支', { n: totalBranches }) : t('仅默认分支，无其他分支')))
    }
    if (repo.scannedAt) meta.append(make('span', '', t('检测于 {at}', { at: formatWhen(repo.scannedAt) })))
    if (repo.stale) meta.append(make('span', 'bt-meta__warn', t('数据可能已过期')))
    if (repo.scanOk === false) meta.append(make('span', 'bt-meta__warn', t('后台核验失败')))
    if (!panel.scanned) meta.append(make('span', 'bt-meta__warn', t('待后台核验')))
    fragment.append(meta)
    if (!panel.scanned) {
      fragment.append(make('div', 'bt-empty', t('尚无分支扫描结果')))
      return fragment
    }
    var branches = []
    if (panel.trunk && panel.trunk.name) branches.push(Object.assign({ isDefault: true }, panel.trunk))
    lonelyItemsOf(panel).forEach(function (item) { branches.push(item) })
    branches.sort(function (left, right) {
      var lt = Date.parse(left.tipAt || '')
      var rt = Date.parse(right.tipAt || '')
      return ((isFinite(rt) ? rt : 0) - (isFinite(lt) ? lt : 0)) || String(left.name).localeCompare(String(right.name))
    })
    var listKey = 'branches:flat:' + (repoKey || 'single')
    var expanded = state.moreOpen.has(listKey)
    var shown = expanded ? branches : branches.slice(0, BRANCH_LIST_PAGE_SIZE)
    var list = make('ol', 'bt-list')
    shown.forEach(function (item) { list.append(renderBranchItem(item)) })
    fragment.append(list)
    if (branches.length > BRANCH_LIST_PAGE_SIZE) {
      var btn = make('button', 'done-more bt-more', expanded ? t('收起分支列表') : t('展开查看全部（余 {n} 条）', { n: branches.length - shown.length }))
      btn.type = 'button'
      btn.setAttribute('aria-expanded', String(expanded))
      btn.addEventListener('click', function () {
        if (state.moreOpen.has(listKey)) state.moreOpen.delete(listKey)
        else state.moreOpen.add(listKey)
        render()
      })
      var moreRow = make('div', 'bt-more-row')
      moreRow.append(btn)
      fragment.append(moreRow)
    }
    return fragment
  }
  function renderBranchPanel(c) {
    var graph = c && c.branchGraph
    if (!graph) return null
    // Workspace roots are not repositories themselves; each nested primary
    // checkout has its own panel. A single repository keeps the flat layout.
    var panels = Array.isArray(graph.repositories) && graph.repositories.length
      ? graph.repositories.filter(function (panel) { return panel && panel.repo })
      : (graph.repo ? [graph] : [])
    if (!panels.length) return null
    var workspace = graph.workspace === true
    var totalLonely = 0
    panels.forEach(function (panel) {
      totalLonely += lonelyItemsOf(panel).length
    })
    var sec = make('section', 'sec bt-sec bt-sec--overview')
    sec.dataset.btView = 'overview'
    sec.setAttribute('aria-label', t('分支'))
    var heading = make('div', 'sec-head bt-head')
    heading.append(make('h2', 'sec-title', t('分支')))
    sec.append(heading)
    sec.append(branchCountsNode(totalLonely))
    if (!workspace) {
      sec.append(branchRepoBody(panels[0], null))
      return sec
    }
    panels.forEach(function (panel) {
      var box = make('div', 'bt-repo-panel')
      box.dataset.btRepo = panel.name || ''
      var head = make('div', 'bt-repo-head')
      head.append(make('h3', 'bt-repo-name', panel.name || ''))
      box.append(head)
      box.append(branchRepoBody(panel, panel.name || ''))
      sec.append(box)
    })
    return sec
  }

  function ownerGroups(c) {
    var groups = []
    var byName = {}
    c.doing.forEach(function (task) {
      var key = task.holderLabel || task.holder || t('未记录负责人')
      if (!byName[key]) {
        byName[key] = { name: key, tasks: [] }
        groups.push(byName[key])
      }
      byName[key].tasks.push(task)
    })
    return groups
  }
  function selfOwnerLabel(name) {
    var raw = String(name || '')
    var at = raw.lastIndexOf('@')
    return at > 0 ? t('我 · {s}', { s: raw.slice(at + 1) }) : t('我')
  }
  function renderCoordinationFocus(c) {
    var unverified = c.doing.filter(function (task) { return task.stale || !task.lastActivityAt }).length
    var owners = ownerGroups(c).length
    var recentMissing = c.recentDone.filter(function (task) {
      var versionLabel = task.doneVersionLabel !== undefined ? task.doneVersionLabel : task.doneVersion
      return !versionLabel || !task.doneEvidence
    }).length
    var card = make('div', 'concl coordination-focus' + (unverified > 0 ? ' concl--warn' : (c.doing.length && !c.blocked.length ? ' concl--ok' : '')))
    card.append(make('div', 'concl-q', t('协作观察')))
    var head
    if (!c.doing.length) head = t('当前没有进行中的任务；可核对近期交付与待接手队列。')
    else if (unverified > 0) head = t('{n} 项任务进行中，其中 {m} 项待核对或尚无写回。', { n: c.doing.length, m: unverified })
    else head = t('{n} 个负责人 / 会话正在推进，各项均有近期写回。', { n: owners })
    card.append(make('div', 'concl-a', head))
    var list = make('ul', 'concl-list')
    function li(k, cls) {
      var row = make('li')
      row.append(make('span', 'concl-k', k))
      var v = make('span', cls || '')
      row.append(v)
      list.append(row)
      return v
    }
    if (unverified > 0) li(t('待核对'), 'v-warn').append(make('span', '', t('{n} 项待核对或尚无写回', { n: unverified })))
    if (c.blocked.length) li(t('阻塞'), 'v-bad').append(make('span', '', t('{n} 项等待协调', { n: c.blocked.length })))
    if (c.ready.length) li(t('待接手')).append(make('span', '', t('{n} 项待开始', { n: c.ready.length })))
    if (c.recentDone.length) {
      li(t('近期完成'), recentMissing ? 'v-warn' : 'v-done').append(make('span', '', recentMissing
        ? t('近 24 小时 {n} 项，其中 {m} 项证据或版本待补', { n: c.recentDone.length, m: recentMissing })
        : t('近 24 小时 {n} 项均有版本与证据', { n: c.recentDone.length })))
    }
    if (list.children.length) card.append(list)
    return card
  }
  function renderOwners(c) {
    var groups = ownerGroups(c)
    var sec = make('section', 'sec sec-owners')
    var heading = make('div', 'sec-head')
    heading.append(make('h2', 'sec-title', t('活跃持有者')))
    if (c.doing.length) heading.append(make('span', 'sec-hint', t('{n} 位 · {m} 项进行中', { n: groups.length, m: c.doing.length })))
    sec.append(heading)
    if (!groups.length) {
      sec.append(emptyNote(t('当前没有进行中任务，无活跃持有者。')))
      return sec
    }
    var list = make('div', 'owner-list')
    groups.forEach(function (group) {
      var card = make('div', 'owner-card')
      var head = make('div', 'owner-head')
      var selfGroup = group.tasks.some(function (task) { return isMineTask(task, state.currentUser) })
      var ownerLabel = selfGroup ? selfOwnerLabel(group.name) : group.name
      var ownerName = make('strong', 'owner-name', ownerLabel)
      ownerName.title = ownerLabel
      head.append(ownerName)
      head.append(make('span', 'owner-count', t('{n} 项进行中', { n: group.tasks.length })))
      card.append(head)
      group.tasks.forEach(function (task) {
        var a = make('a', 'owner-task' + (task.stale ? ' owner-task--stale' : ''))
        a.href = detailUrl(task.id)
        a.target = '_blank'
        a.rel = 'noopener'
        a.title = t('打开任务详情')
        a.setAttribute('aria-label', t('打开任务 {id} 详情', { id: task.id }))
        var main = make('span', 'owner-task-main')
        main.append(make('span', 't-dot t-dot--' + task.group))
        main.append(make('span', 't-id', task.id))
        var ownerTitle = make('span', 'owner-task-title', task.title)
        ownerTitle.title = task.title
        main.append(ownerTitle)
        a.append(main)
        var side = make('span', 'owner-when')
        if (task.stale) side.append(make('span', 'now-flag', t('待核对')))
        var activityAt = task.lastActivityAt || (task.latestUpdate && task.latestUpdate.at)
        if (activityAt && formatWhen(activityAt)) {
          var when = make('time', 'now-when', formatWhen(activityAt))
          when.dateTime = activityAt
          when.title = dayTime(activityAt)
          side.append(when)
        } else side.append(make('span', 'now-when', t('尚无写回')))
        a.append(side)
        card.append(a)
      })
      list.append(card)
    })
    sec.append(list)
    return sec
  }
  function renderCoordinationRecent(c) {
    var sec = make('section', 'sec sec-coordination-recent')
    var heading = make('div', 'sec-head')
    heading.append(make('h2', 'sec-title', t('近期完成 · 待核验')))
    heading.append(make('span', 'sec-hint', t('近 24 小时 · {n} 项待核验', { n: c.recentDone.length })))
    sec.append(heading)
    if (!c.recentDone.length) {
      sec.append(emptyNote(t('近 24 小时暂无已完成任务待核验。')))
      return sec
    }
    var list = make('div', 'done-list')
    c.recentDone.slice(0, RECENT_DONE_PAGE).forEach(function (task) { list.append(recentDoneRow(task, { verify: true })) })
    sec.append(list)
    if (c.recentDone.length > RECENT_DONE_PAGE) sec.append(make('div', 'mnote', t('另有 {n} 项近期完成，执行视角可查看完整列表。', { n: c.recentDone.length - RECENT_DONE_PAGE })))
    return sec
  }
  function renderCoordination(c) {
    var frag = document.createDocumentFragment()
    frag.append(renderCoordinationFocus(c))
    frag.append(renderOwners(c))
    var next = renderNext(c, 'handoff')
    if (next) frag.append(next)
    // T-0406: 需要协调 (blocked+stale attention rows) retired — blocked items
    // live on the 拍板 tab and stale completions in 近期完成 · 待核验.
    frag.append(renderCoordinationRecent(c))
    return frag
  }

  function renderOverview(c) {
    var frag = document.createDocumentFragment()
    frag.append(renderConcl(c))
    // R1: the boss's own instruction channel status goes right below the
    // conclusion line — it is the boss's input channel, not task work.
    var inbox = renderBossInbox(c)
    if (inbox) frag.append(inbox)
    var doing = renderDoing(c)
    if (doing) frag.append(doing)
    // T-0409: 最新进展 cross-task timeline sits between 正在做 and 接下来
    // (boss decision 2026-12-26): per-task "point" view then cross-task "line".
    var feedSec = renderProgressFeed(c)
    if (feedSec) frag.append(feedSec)
    // T-0398: awaiting-decision moved to its own 拍板 tab; T-0406: the 卡点
    // list left the overview too — the 拍板 tab is the single stuck-item board.
    var next = renderNext(c)
    if (next) frag.append(next)
    // T-0397: 里程碑/近期完成/分支状态拆去「进度」tab——总览只留行动面。
    return frag
  }

  // T-0397: 进度 tab — the delivery narrative split out of 总览 (milestones,
  // recent completions, branch state). One scroll, ordered by narrative.
  function renderProgress(c) {
    var frag = document.createDocumentFragment()
    frag.append(renderMilestones(c))
    frag.append(renderRecentDone(c))
    // T-0398: branch panel moved to its own 分支 tab.
    return frag
  }

  // T-0398: 待拍板 tab — the boss's decision panel; an empty note keeps the
  // tab from rendering blank when everything is healthy.
  function renderDecision(c) {
    var awaiting = renderAwaitingDecision(c)
    if (awaiting) return awaiting
    var empty = make('section', 'sec sec-awaiting-decision')
    empty.append(make('h2', 'sec-title', t('拍板')))
    empty.append(emptyNote(t('暂无待拍板事项——全部健康。')))
    return empty
  }

  // T-0398: 分支 tab — delivery去向 panel with its own empty note.
  function renderBranches(c) {
    var branches = renderBranchPanel(c)
    if (branches) return branches
    var empty = make('section', 'sec sec-branches')
    empty.append(make('h2', 'sec-title', t('分支')))
    empty.append(emptyNote(t('暂无分支状态——仓库未扫描或无分支。')))
    return empty
  }

  // R1 (continuous loop): compact read-only status of BOSS-INBOX.md — counts
  // plus the newest few instructions with their response state. Renders only
  // when the project actually has instructions, so the page stays clean.
  function renderBossInbox(c) {
    var inbox = c.bossInbox
    if (!inbox || !inbox.exists || !inbox.total) return null
    var sec = make('section', 'sec sec-inbox')
    // T-0395: header = title + count pills (the old comma-run read as one dense
    // line); instructions render as scannable full-text rows, never ellipsized.
    var head = make('div', 'inbox-head')
    head.append(make('h2', 'sec-title', t('我的拍板')))
    var counts = make('div', 'inbox-counts')
    counts.append(make('span', 'inbox-count', t('共 {n} 条', { n: inbox.total })))
    counts.append(make('span', 'inbox-count' + (inbox.unread ? ' inbox-count--unread' : ''), t('未读 {n} 条', { n: inbox.unread })))
    counts.append(make('span', 'inbox-count', t('已读 {n} 条', { n: inbox.acked })))
    counts.append(make('span', 'inbox-count', t('完成 {n} 条', { n: inbox.done })))
    head.append(counts)
    sec.append(head)
    if (inbox.unread) {
      sec.append(make('div', 'inbox-warn', t('未拍板事项由 agent 在检查点最高优先级响应；处理后状态自动更新（ptask inbox）。')))
    }
    if (inbox.items && inbox.items.length) {
      var list = make('ul', 'inbox-items')
      inbox.items.forEach(function (item) {
        var li = make('li', 'inbox-item' + (item.status === 'done' ? ' inbox-item--done' : '') + (item.status === 'unread' ? ' inbox-item--unread' : ''))
        var glyph = item.status === 'unread' ? '●' : item.status === 'acked' ? '○' : '✓'
        var glyphCls = item.status === 'unread' ? ' inbox-glyph--unread' : item.status === 'done' ? ' inbox-glyph--done' : ''
        li.append(make('span', 'inbox-glyph' + glyphCls, glyph))
        var body = make('div', 'inbox-body')
        body.append(make('span', 'inbox-text', item.text))
        // T-0396: meta row — task id+title link, issue time, handled time
        // (R3: the task link closes the boss loop instruction → task on-page).
        var meta = make('div', 'inbox-meta')
        if (item.task) {
          var taskLink = make('a', 'inbox-task', '→ ' + item.task + (item.taskTitle ? ' ' + item.taskTitle : ''))
          taskLink.href = detailUrl(item.task)
          taskLink.target = '_blank'
          taskLink.rel = 'noopener'
          meta.append(taskLink)
        }
        if (item.issuedAt) meta.append(make('span', 'inbox-time', t('下发 {t}', { t: formatWhen(item.issuedAt) })))
        if (item.handledAt) meta.append(make('span', 'inbox-time', t('处理 {t}', { t: formatWhen(item.handledAt) })))
        if (meta.childElementCount) body.append(meta)
        li.append(body)
        list.append(li)
      })
      sec.append(list)
    }
    return sec
  }
  function selectView(key, focus) {
    if (!VIEWS.some(function (item) { return item.key === key })) return
    state.view = key
    try {
      var url = new URL(location.href)
      if (key === 'overview') url.searchParams.delete('view')
      else url.searchParams.set('view', key)
      history.replaceState(null, '', url.pathname + url.search + url.hash)
    } catch (error) { /* URL sync is a convenience; the panel still switches */ }
    render()
    if (focus) {
      var tab = el('viewTab-' + key)
      if (tab) tab.focus()
    }
  }
  function renderViewBar() {
    var nav = make('div', 'views')
    nav.setAttribute('role', 'tablist')
    nav.setAttribute('aria-label', t('观测视角'))
    VIEWS.forEach(function (item, index) {
      var active = state.view === item.key
      var btn = make('button', 'view-tab' + (active ? ' is-active' : ''), t(item.label))
      btn.type = 'button'
      btn.id = 'viewTab-' + item.key
      btn.setAttribute('role', 'tab')
      btn.setAttribute('aria-selected', String(active))
      btn.setAttribute('aria-controls', 'viewPanel')
      btn.setAttribute('tabindex', active ? '0' : '-1')
      btn.title = t(item.title)
      // T-0398: status badges — only shown when the tab holds non-healthy
      // entries (boss rule): 待拍板 counts awaiting decisions (amber),
      // 分支 counts unmerged/local-only branches (red). Healthy => no badge.
      var badge = tabBadgeFor(item.key)
      if (badge) {
        var badgeEl = make('span', 'tab-badge ' + badge.cls, String(badge.count))
        badgeEl.setAttribute('aria-label', t('{n} 项待处理', { n: badge.count }))
        btn.append(badgeEl)
      }
      btn.addEventListener('click', function () { selectView(item.key, false) })
      btn.addEventListener('keydown', function (event) {
        var target = index
        if (event.key === 'ArrowRight') target = (index + 1) % VIEWS.length
        else if (event.key === 'ArrowLeft') target = (index - 1 + VIEWS.length) % VIEWS.length
        else if (event.key === 'Home') target = 0
        else if (event.key === 'End') target = VIEWS.length - 1
        else return
        event.preventDefault()
        selectView(VIEWS[target].key, true)
      })
      nav.append(btn)
    })
    return nav
  }
  // T-0398: tab status badges. Returns null when the tab's entries are all
  // healthy/normal — badges only surface non-healthy counts.
  function tabBadgeFor(key) {
    var data = state.data || {}
    if (key === 'decision') {
      var n = (data.awaitingDecision || []).length
      return n > 0 ? { count: n, cls: 'tab-badge--amber' } : null
    }
    if (key === 'branches') {
      var counts = (data.branchGraph || {}).counts || {}
      var risk = Number(counts.unmerged || 0) + Number(counts.local_only || 0)
      return risk > 0 ? { count: risk, cls: 'tab-badge--red' } : null
    }
    return null
  }
  // ---- 图表视角（additive：只新增本视角渲染，不触碰其余视角与既有函数） ----
  // 最小集（2026-12-27 老板反馈后的取舍）：燃起、承诺窗摘要、模块残留、里程碑燃尽。
  // 环圈/热力/周吞吐/阶段/里程碑条/负责人/风险/账龄等因与基线既有模块重复、历史无行动
  // 信号或维度退化而删减，理由见 docs/PROGRESS-CHARTS.md。
  function chartSday(iso) { var d = new Date(iso); d.setHours(0, 0, 0, 0); return d }
  function chartCard(titleText, questionText, headExtra) {
    var card = make('section', 'chart-card')
    var head = make('h3', '', titleText)
    if (headExtra) head.appendChild(headExtra)
    card.append(head, make('p', 'chart-question', questionText))
    var body = make('div', 'chart-body')
    card.append(body)
    return { card: card, body: body }
  }

  function renderCharts(c) {
    // compute() exposes leaf tasks as `leaves` and milestone projections as `ms`.
    var tasks = c.leaves || []
    var milestones = c.ms || []
    var wrap = make('div', 'chart-grid')

    // 卡 1 · 燃起：承诺 vs 完成 vs 剩余（全历史累计，窗口切 x）
    var burnDays = 30
    var burnRange = make('span', 'chart-range')
    var burnLegend = make('div', 'chart-legend')
    var burnCard = chartCard(t('燃起：承诺 vs 完成 vs 剩余'), t('回答：跟得上承诺吗？剩余在收敛吗？') + ' · ' + t('数据：createdAt/doneAt 全历史累计、窗口切 x 范围'), burnRange)
    ;[7, 30, 90].forEach(function (d) {
      var b = make('button', null, d + ' ' + t('天'))
      b.type = 'button'
      b.setAttribute('aria-pressed', String(d === burnDays))
      b.addEventListener('click', function () {
        burnDays = d
        Array.prototype.forEach.call(burnRange.children, function (x) { x.setAttribute('aria-pressed', String(x === b)) })
        drawBurn()
      })
      burnRange.append(b)
    })
    function drawBurn() {
      var today = chartSday(new Date().toISOString())
      var start = new Date(today)
      start.setDate(start.getDate() - (burnDays - 1))
      var createdAll = tasks.filter(function (x) { return x.createdAt }).map(function (x) { return chartSday(x.createdAt) }).sort(function (a, b) { return a - b })
      var doneAll = tasks.filter(function (x) { return x.doneAt }).map(function (x) { return chartSday(x.doneAt) }).sort(function (a, b) { return a - b })
      var scope = [], doneC = [], remain = [], dates = []
      for (var i = 0; i < burnDays; i++) {
        var d = new Date(start)
        d.setDate(d.getDate() + i)
        dates.push(d)
        scope.push(createdAll.filter(function (x) { return x <= d }).length)
        doneC.push(doneAll.filter(function (x) { return x <= d }).length)
        remain.push(scope[i] - doneC[i])
      }
      PtaskCharts.lineChart(burnCard.body, [
        { name: t('承诺进入'), points: scope, color: 'var(--violet)' },
        { name: t('已完成'), points: doneC, color: 'var(--green)' },
        { name: t('剩余'), points: remain, color: 'var(--red)', area: true },
      ], { legend: burnLegend, dates: dates, aria: t('燃起：承诺进入 {a}、完成 {b}、剩余 {c}', { a: scope[scope.length - 1], b: doneC[doneC.length - 1], c: remain[remain.length - 1] }) })
    }
    drawBurn()
    burnCard.card.appendChild(burnLegend)

    // 卡 2 · 承诺窗交付摘要
    var commitCard = chartCard(t('承诺窗交付摘要'), t('回答：最近窗内交付节奏？') + ' · ' + t('数据：doneAt/createdAt 7/14/30 天窗'))
    ;[7, 14, 30].forEach(function (days) {
      var start = chartSday(new Date().toISOString())
      start.setDate(start.getDate() - (days - 1))
      var done = tasks.filter(function (x) { return x.doneAt && chartSday(x.doneAt) >= start }).length
      var created = tasks.filter(function (x) { return x.createdAt && chartSday(x.createdAt) >= start }).length
      var line = make('div', 'chart-rowline')
      line.append(make('span', 'chip chip--doing', t('窗 {days} 天', { days: days })))
      line.append(make('span', '', t('完成 {done} · 新增 {created} · 净 {net}', { done: done, created: created, net: done - created })))
      line.append(make('span', 'chart-age', done >= created ? t('消化≥承诺') : t('承诺超出消化')))
      commitCard.body.append(line)
    })

    // 卡 3 · 模块 WIP／残留分布（对齐条形：固定标签列）
    var byModule = {}
    tasks.forEach(function (x) {
      if (x.status === 'cancelled') return
      var key = x.milestoneName || t('未归属')
      byModule[key] = byModule[key] || { doing: 0, blocked: 0, open: 0 }
      if (x.status === 'doing' || x.status === 'blocked' || x.status === 'open') byModule[key][x.status] += 1
    })
    var moduleRows = Object.keys(byModule).map(function (name) {
      var seg = byModule[name]
      return { name: name, seg: seg, residual: seg.doing + seg.blocked + seg.open }
    }).filter(function (r) { return r.residual > 0 }).sort(function (a, b) { return b.residual - a.residual })
    var maxResidual = moduleRows.length ? moduleRows[0].residual : 1
    var wip = tasks.filter(function (x) { return x.status === 'doing' || x.status === 'blocked' }).length
    var moduleCard = chartCard(t('模块 WIP／残留分布'), t('回答：在制品与残留集中在哪个模块？') + ' · ' + t('数据：tasks×milestoneName×状态 segment；WIP＝doing＋blocked'), make('span', 'chip chip--doing', 'WIP ' + wip))
    PtaskCharts.barRows(moduleCard.body, moduleRows.slice(0, 8).map(function (r) {
      return {
        label: r.name,
        valueText: t('残留 {n} / {total}', { n: r.residual, total: r.residual + (byModule[r.name].done || 0) }),
        segments: ['doing', 'blocked', 'open'].map(function (k) {
          return { pct: (r.seg[k] / maxResidual) * 100, color: PtaskCharts.RING_COLORS[k] }
        }).filter(function (s) { return s.pct > 0 }),
      }
    }), t('没有残留任务——全部完成或已取消。'))

    // 卡 4 · 里程碑燃尽（迭代代理；无计划完工期 → 理想燃尽线缺失，标注）
    var msList = milestones.filter(function (m) { return tasks.some(function (x) { return x.milestoneCode === m.code }) })
    var msSelect = make('select')
    msSelect.setAttribute('aria-label', t('选择里程碑'))
    msList.forEach(function (m, idx) {
      var opt = make('option', null, m.name + '（' + m.code + '）')
      opt.value = m.code
      if (idx === 0) opt.selected = true
      msSelect.append(opt)
    })
    var msLegend = make('div', 'chart-legend')
    var msCard = chartCard(t('里程碑燃尽（迭代代理）'), t('回答：这个迭代窗内剩余在收敛吗？') + ' · ' + t('数据：该里程碑任务窗内累计 · 无计划完工期 → 理想燃尽线缺失'), msSelect)
    function drawMsBurn() {
      var ms = msList.filter(function (m) { return m.code === msSelect.value })[0] || msList[0]
      if (!ms) return
      var inMs = tasks.filter(function (x) { return x.milestoneCode === ms.code })
      var times = []
      inMs.forEach(function (x) {
        if (x.createdAt) times.push(chartSday(x.createdAt))
        if (x.doneAt) times.push(chartSday(x.doneAt))
        if (x.lastActivityAt) times.push(chartSday(x.lastActivityAt))
      })
      var start = ms.createdAt ? chartSday(ms.createdAt) : (times.length ? times[0] : chartSday(new Date().toISOString()))
      times.forEach(function (d) { if (d < start) start = d })
      var end = chartSday(new Date().toISOString())
      times.forEach(function (d) { if (d > end) end = d })
      var days = Math.max(2, Math.round((end - start) / 86400000) + 1)
      var scope = [], doneC = [], remain = [], dates = []
      for (var i = 0; i < days; i++) {
        var d = new Date(start)
        d.setDate(d.getDate() + i)
        dates.push(d)
        scope.push(inMs.filter(function (x) { return x.createdAt && chartSday(x.createdAt) <= d }).length)
        doneC.push(inMs.filter(function (x) { return x.doneAt && chartSday(x.doneAt) <= d }).length)
        remain.push(scope[i] - doneC[i])
      }
      PtaskCharts.lineChart(msCard.body, [
        { name: t('范围进入'), points: scope, color: 'var(--violet)' },
        { name: t('已完成'), points: doneC, color: 'var(--green)' },
        { name: t('剩余'), points: remain, color: 'var(--red)', area: true },
      ], { legend: msLegend, dates: dates, aria: t('里程碑燃尽：范围进入 {a}、完成 {b}、剩余 {c}', { a: scope[scope.length - 1], b: doneC[doneC.length - 1], c: remain[remain.length - 1] }) })
    }
    msSelect.addEventListener('change', drawMsBurn)
    drawMsBurn()
    msCard.card.appendChild(msLegend)

    wrap.append(burnCard.card, commitCard.card, moduleCard.card, msCard.card)
    return wrap
  }

  function renderActiveView(c) {
    var panel = make('div', 'view-panel')
    panel.id = 'viewPanel'
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', 'viewTab-' + state.view)
    if (state.view === 'coordination') panel.append(renderCoordination(c))
    else if (state.view === 'progress') panel.append(renderProgress(c))
    else if (state.view === 'decision') panel.append(renderDecision(c))
    else if (state.view === 'branches') panel.append(renderBranches(c))
    else if (state.view === 'charts') panel.append(renderCharts(c))
    else panel.append(renderOverview(c))
    return panel
  }

  function schedule(delay) {
    clearTimeout(state.timer)
    state.timer = setTimeout(poll, delay)
  }

  async function poll() {
    if (state.inFlight) return
    if (!state.selected) { renderMissingId(); schedule(POLL_HIDDEN); return }
    state.inFlight = true
    try {
      var response = await fetch('/api/progress?id=' + encodeURIComponent(state.selected), { cache: 'no-store', headers: { Accept: 'application/json' } })
      var data = await response.json().catch(function () { return null })
      if (!response.ok || !data || !data.ok) throw new Error((data && data.message) || t('读取失败（HTTP {status}）', { status: response.status }))
      state.data = data
      state.hasData = true
      document.title = (LANG === 'en' ? 'Project progress · ' : '项目进度 · ') + (data.project && data.project.name ? data.project.name : '')
      // Include the minute bucket so relative freshness labels and the recent
      // completion window move even when no new write arrives.
      var graph = data.branchGraph || null
      var graphPanels = graph ? (Array.isArray(graph.repositories) && graph.repositories.length ? graph.repositories : (graph.repo ? [graph] : [])) : []
      var graphSignal = []
      var repoSignal = []
      graphPanels.forEach(function (panel) {
        var panelRepo = panel.repo || {}
        ;(panel.items || []).forEach(function (item) { graphSignal.push([panel.name || null, item.name, item.state, item.tip, item.tipAt, item.mergedInto, item.contains]) })
        repoSignal.push([panel.name || null, panelRepo.scannedAt, panelRepo.stale, panelRepo.scanOk, panel.scanned, panel.trunk && panel.trunk.tip])
      })
      var fp = JSON.stringify([data.revision, data.branch, (data.tasks || []).length, graphSignal, repoSignal, Math.floor(Date.now() / 60000)])
      if (fp !== state.lastFingerprint) { state.lastFingerprint = fp; render() }
      hideError()
    } catch (error) {
      if (!state.hasData) { el('body').replaceChildren(); renderSkeleton() }
      showError(t('暂时读不到最新进度'), (error && error.message ? error.message : t('本机只读服务不可用')) + t('；页面不会把旧数据当作最新进度。'))
    } finally {
      state.inFlight = false
      schedule(document.hidden ? POLL_HIDDEN : POLL_VISIBLE)
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { clearTimeout(state.timer); poll() }
    else schedule(POLL_HIDDEN)
  })
  window.addEventListener('online', function () { clearTimeout(state.timer); poll() })

  el('retry').addEventListener('click', function () { poll() })

  var onlySessionInput = el('onlySession')
  if (onlySessionInput) {
    onlySessionInput.addEventListener('change', function () {
      if (!state.sessionId) { onlySessionInput.checked = false; return }
      state.onlySession = !!onlySessionInput.checked
      state.fallbackNotice = ''
      render()
    })
  }
  var onlyExecutorInput = el('onlyExecutor')
  if (onlyExecutorInput) {
    onlyExecutorInput.addEventListener('change', function () {
      if (!state.currentUser) { onlyExecutorInput.checked = false; return }
      state.executorOnly = !!onlyExecutorInput.checked
      state.fallbackNotice = ''
      render()
    })
  }

  document.documentElement.lang = LANG === 'en' ? 'en' : 'zh-CN'
  el('retry').textContent = t('重试')
  renderScopeToggle()
  renderSkeleton()  // 首屏立即占位，避免空白等待
  buildBossWriteOverlay()
  poll()
})()
