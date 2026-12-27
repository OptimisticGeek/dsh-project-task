/* Read-only front-end for ptask task detail. All task text is untrusted: render with textContent only. */
(function () {
  'use strict';

  // Copy-layer i18n: zh is the source of truth, en is selected when the
  // browser reports an en locale. Task data (titles, evidence, decision
  // text, holder names) is never translated; only page chrome is.
  var LANG = /^en/i.test(String((navigator && navigator.language) || 'zh')) ? 'en' : 'zh';
  var STR = {
    '未开始': 'Not started', '待开始': 'Not started', '进行中': 'In progress', '阻塞': 'Blocked', '已完成': 'Done', '已取消': 'Cancelled',
    '缺少项目标识': 'Missing project id', '链接中没有项目标识（查询参数 id）。': 'No project id in the link (query parameter id).',
    'ptask 只按项目标识打开已登记的任务，不会猜测项目或文件路径。': 'ptask opens registered tasks by project id only; it never guesses projects or file paths.',
    '项目标识格式不正确': 'Invalid project id format', '查询参数 id 必须是一个有效的项目标识。': 'The id query parameter must be a valid project id.',
    '请使用 ptask 给出的完整链接，不要删改或重复项目标识。': 'Use the full link ptask provides; do not edit or duplicate the project id.',
    '缺少页面标识': 'Missing page id', '链接末尾缺少要查看的页面标识。': 'The link ends without the page id to view.',
    '任务用 #T-2233，项目总览用 #overview，里程碑用 #M-0001，阶段用 #S-0001；页面不会猜测或补全。': 'Tasks use #T-2233, overview #overview, milestones #M-0001, stages #S-0001; the page never guesses or completes ids.',
    '页面标识格式不正确': 'Invalid page id format', '“{raw}” 不是可识别的页面标识。': '“{raw}” is not a recognized page id.',
    '支持 #T-编号、#overview、#M-里程碑编号（或 #M-default）、#S-阶段编号（或 #S-default）；页面不会自动转换大小写或补全编号。': 'Supports #T-number, #overview, #M-milestone (or #M-default), #S-stage (or #S-default); the page never changes case or completes numbers.',
    '详情服务暂时无法读取这个页面。': 'The detail service cannot read this page right now.',
    '未登记的项目': 'Unregistered project', '请确认完整链接，或在项目目录重新运行 ptask 以登记或更新路径。': 'Check the full link, or re-run ptask in the project directory to register or update the path.',
    '项目路径已失效': 'Project path is no longer valid', '移动或恢复项目后，请在项目目录重新运行 ptask 更新登记。': 'After moving or restoring the project, re-run ptask in the project directory to update the registration.',
    '没有找到这个任务': 'Task not found', '请确认完整任务编号。不存在的任务不会被其他记录替代。': 'Check the full task id; a missing task is never replaced by another record.',
    '没有找到这个里程碑': 'Milestone not found', '请从项目总览进入，或核对完整的 M- 编号。': 'Enter from the project overview, or check the full M- number.',
    '没有找到这个阶段': 'Stage not found', '请从里程碑或项目总览进入，或核对完整的 S- 编号。': 'Enter from a milestone or the overview, or check the full S- number.',
    '项目标识无效': 'Invalid project id', '请使用 ptask 给出的完整链接，不要改写项目标识。': 'Use the full link ptask provides; do not rewrite the project id.',
    '任务编号格式不正确': 'Invalid task id format', '请使用完整任务编号，例如 T-2233；页面不会自动纠正。': 'Use the full task id, e.g. T-2233; the page never auto-corrects.',
    '页面目标无法识别': 'Page target not recognized', '请从项目总览或任务详情中的链接进入。': 'Enter from a link in the project overview or task detail.',
    '无法读取页面数据': 'Cannot read page data', '请稍后重试，或检查本机详情服务与项目登记。': 'Retry later, or check the local detail service and project registration.',
    '状态未知': 'Status unknown', '未定级': 'Unprioritized', '负责人 · {holder}': 'Owner · {holder}', '未指派负责人': 'No owner assigned',
    '归档于 {date}': 'Archived on {date}', '已归档': 'Archived', '当前结论': 'Current conclusion',
    '另有 {n} 项交付与验证结果，详见下方验收记录。': '{n} more delivery and verification results; see the acceptance records below.',
    '{n} 条': '{n} entries', '暂无决策记录；用 ptask note decision 写回后，结论与原因会展示在这里。': 'No decisions yet; conclusions and reasons show here once written back with ptask note decision.',
    '交付版本 {version}': 'Delivered version {version}', '完成于 {date}': 'Completed on {date}', '尚未交付；完成后的版本与验收证据会记录在这里。': 'Not delivered yet; the version and acceptance evidence will be recorded here once done.',
    '待决定': 'Pending decision', '{n} 项': '{n} items', '更多验收记录': 'More acceptance records', '验收结果': 'Acceptance results',
    '尚未记录验收证据。': 'No acceptance evidence recorded yet.', '展开其余 {n} 条验收结果': 'Expand the other {n} acceptance results',
    '未指派': 'Unassigned', '未归属': 'Unaffiliated', '{n} 条决策': '{n} decisions', '暂无补充备注。': 'No extra notes yet.',
    '暂无历史决策记录。': 'No historical decisions yet.', '最近 {n} 条': 'Latest {n} entries', '暂无历史记录。': 'No history yet.',
    '里程碑 / 阶段': 'Milestone / stage', '标签': 'Tags', '创建人': 'Created by', '认领人': 'Claimed by', '完成人': 'Done by',
    '创建时间': 'Created at', '状态更新时间': 'Status updated at', '完成信息': 'Completion info', '版本 {version}': 'Version {version}', '归档信息': 'Archive info',
    '里程碑': 'Milestone', '阶段': 'Stage', '父任务': 'Parent task', '上游依赖': 'Upstream dependencies', '软依赖': 'Soft dependency',
    '依赖': 'Dependency', '前置条件': 'Preconditions', '前置条件均已满足': 'All preconditions satisfied', '尚有未满足的前置条件': 'Some preconditions are not satisfied yet',
    '{a}/{b} 已满足': '{a}/{b} satisfied', '当前任务': 'Current task', '下游受阻': 'Blocking downstream', '下游': 'Downstream', '子任务': 'Child tasks',
    '{role}（{n} 项）': '{role} ({n})', '已收起，点击展开': 'Folded; click to expand', '查看任务 {id}：{title}': 'View task {id}: {title}',
    '打开{role}详情 · {id}': 'Open {role} detail · {id}', '打开{role} {id}：{title}': 'Open {role} {id}: {title}', '展开该分组': 'Expand this group',
    '展开 {role}，共 {n} 项': 'Expand {role}, {n} items', '汇总': 'Summary', '展开': 'Expand', '查看 ›': 'View ›', '点击展开': 'Click to expand',
    '展开全部': 'Expand all', '收起': 'Collapse', '展开 {role}': 'Expand {role}', '收起 {role}': 'Collapse {role}',
    '{n} 项关联': '{n} related', '暂无关联': 'Nothing related', '归属关系': 'Affiliation', '当前任务暂无上下游、父子、依赖或前置条件关系。': 'The current task has no upstream/downstream, parent/child, dependency or precondition relations.',
    '前往{title}：{label}': 'Go to {title}: {label}', '← 返回': '← Back', '返回上一页': 'Go back', '前进 →': 'Forward →', '前往下一页': 'Go forward',
    '页面层级与返回导航': 'Page hierarchy and back navigation', '{a} / {b} 已完成': '{a} / {b} done', '{label} {n} 项': '{label} {n}',
    '整体完成情况': 'Overall completion', '完成进度': 'Completion progress', '还没有可统计的任务；创建任务后会实时更新进度。': 'No countable tasks yet; progress updates live once tasks are created.',
    '未知': 'Unknown', '已归档任务': 'Archived tasks', '当前没有活跃任务。': 'No active tasks right now.', '有任务进行中': 'Tasks in progress',
    '待启动': 'Pending', '已达成': 'Achieved', '等待前置': 'Waiting on upstream',
    '打开阶段详情 · {code}': 'Open stage detail · {code}', '打开里程碑详情 · {code}': 'Open milestone detail · {code}',
    '{n} 项活跃任务': '{n} active tasks', '{n} 项已归档': '{n} archived', '暂无任务': 'No tasks', '查看阶段 →': 'View stage →',
    '打开阶段 {code}：{name}': 'Open stage {code}: {name}', '{n} 个阶段': '{n} stages', '查看里程碑 →': 'View milestone →',
    '打开里程碑 {code}：{name}': 'Open milestone {code}: {name}', '{label}关键状态': '{label} key status', '分支 {branch}': 'Branch {branch}',
    '没有找到这个页面': 'Page not found', '项目结构已发生变化，请从项目总览重新进入。': 'The project structure changed; re-enter from the project overview.',
    '页面数据已重新读取，不会展示其他里程碑或阶段。': 'Page data was re-read; other milestones or stages are never shown.',
    '已登记项目': 'Registered project', '项目总览': 'Project overview', '项目': 'Project', '活跃任务': 'Active tasks', '{n} 个': '{n}',
    '按阶段查看交付进度，点击进入里程碑或直接打开阶段': 'View delivery progress by stage; click to open a milestone or stage',
    '还没有里程碑。创建里程碑和阶段后，这里会显示推进全貌。': 'No milestones yet; create milestones and stages to see the full picture here.',
    '里程碑按阶段推进，点击阶段查看所属任务': 'Milestones advance by stage; click a stage to see its tasks', '这个里程碑还没有阶段。': 'This milestone has no stages yet.',
    '里程碑任务': 'Milestone tasks', '{a} 项活跃 / 共 {b} 项': '{a} active / {b} total', '点击任务打开只读任务详情': 'Click a task to open its read-only detail',
    '这个里程碑还没有任务。': 'This milestone has no tasks yet.', '里程碑 · {name}': 'Milestone · {name}', '返回所属里程碑 {code}': 'Back to milestone {code}',
    '阶段任务': 'Stage tasks', '这个阶段还没有任务。': 'This stage has no tasks yet.', '里程碑 · ': 'Milestone · ', '阶段 · ': 'Stage · ',
    '任务': 'Task', '正在读取 — ptask': 'Reading — ptask', '详情服务返回了无法识别的响应（HTTP {status}）。': 'The detail service returned an unrecognized response (HTTP {status}).',
    '无法连接详情服务': 'Cannot connect to the detail service', '没有收到本机详情服务的响应。服务可能已经停止，或端口已改变。': 'No response from the local detail service; it may have stopped or the port changed.',
    '请确认 ptask detail status，然后重新打开完整链接。': 'Check ptask detail status, then reopen the full link.',
    '任务简报': 'Task brief', '项目详情': 'Project details', '仅本机 · 只读': 'Local only · read-only', '正在读取项目数据…': 'Reading project data…',
    '从已登记的本机任务库实时读取。': 'Read live from the registered local task library.', '无法打开这个页面': 'Cannot open this page', '链接无效': 'Invalid link',
    '任务关键状态': 'Task key status', '交付与验证结果': 'Delivery and verification results', '完成版本': 'Delivered version', '完成时间': 'Completed at',
    '关键决策': 'Key decisions', '交付物': 'Deliverables', '需要关注': 'Needs attention', '任务目标': 'Task goal', '最近进展': 'Recent progress',
    '任务说明': 'Task description', '关联图谱': 'Relation graph', '关联图谱需要启用 JavaScript。': 'The relation graph requires JavaScript.',
    '任务概览与更多信息': 'Task overview and more info', '任务概览': 'Task overview', '状态': 'Status', '负责人': 'Owner', '优先级': 'Priority',
    '更新时间': 'Updated at', '更多信息': 'More info', '详细备注与历史决策': 'Detailed notes and historical decisions', '补充备注': 'Extra notes',
    '历史决策': 'Historical decisions', '历史记录': 'History', '技术与归档信息': 'Technical and archive info',
    '组织记录：{status}': 'Organizational record: {status}',
    '里程碑内任务已全部完成，可按组织流程收口或归档。': 'All tasks in this milestone are complete; close or archive it through your organizational process.',
    '阶段内任务已全部完成，可按组织流程归档。': 'All tasks in this stage are complete; archive it through your organizational process.',
    '未归档任务': 'Unarchived tasks', '共 {total} 项 · 全部完成': 'All {total} tasks complete',
    '共 {total} 项 · {done} 项已完成': '{done} of {total} tasks complete', '当前没有未归档任务。': 'No unarchived tasks right now.',
    '该任务已取消，无交付物。': 'This task was cancelled and has no deliverable.',
    '剩余验收记录': 'Remaining acceptance records',
    '过程背景': 'Process background',
    '历史记录 · 最后更新于 {date}': 'History · last updated {date}',
    '上游任务': 'Upstream task', '下游任务': 'Downstream task', '当前状态：{status}': 'Current status: {status}',
    '上游依赖 {id} 未找到': 'Upstream dependency {id} not found', '点击展开关系图': 'Expand relationship graph',
    '查看完整说明': 'View full description', '已完成阶段': 'Completed stages',
    '已结束任务': 'Finished tasks', '展开其余 {n} 项任务': 'Show {n} more tasks',
    '我 · {s}': 'Me · {s}', '我': 'Me', '分支': 'Branch', '← 项目进度': '← Project progress',
    '返回项目进度并保留当前会话与视角': 'Back to project progress with the current session and view preserved',
    '{repo} · 分支 {branch}': '{repo} · branch {branch}', '分离 HEAD': 'Detached HEAD',
    '另有 {n} 个工作树': '{n} more worktrees',
    '多仓库工作区：显示各主检出仓库的当前分支': 'Multi-repository workspace: current branch of each primary checkout',
    '链接工作树不逐一展开，仅计数；这里显示各仓库主检出的当前分支。': 'Linked worktrees are counted rather than listed; this shows the current branch of each repository\'s primary checkout.',
    '已合并主分支': 'Merged to main', '仅本地主分支': 'Local main only', '活跃分支': 'Active branch', '疑似遗漏': 'Likely missed', '待核验': 'Needs verification',
    '本地主分支 {main} 与远端主分支 {remote}/{main} 均已包含该提交。': 'Both local main {main} and remote {remote}/{main} contain this commit.',
    '本地主分支 {main} 已包含该提交。': 'Local main {main} contains this commit.',
    '本地主分支 {main} 已包含该提交，远端主分支 {remote}/{main} 尚未包含。': 'Local main {main} contains this commit; remote {remote}/{main} does not yet.',
    '尚未进入主分支，仍被活跃分支包含：{branches}。': 'Not in main yet; still contained by active branches: {branches}.', '有活跃分支': 'an active branch',
    '既未进入主分支，也未被任何活跃分支包含。': 'Not contained by main or any active branch.',
    '当前尚无足够信息核验该提交的合并去向。': 'Not enough information to verify where this commit has been merged yet.',
    // P1 框架对齐新增 chrome（ctxbar / hero meta 行 / 折叠堆 / 骨架 / 轮询）。
    '重试': 'Retry', '最近写回': 'Last write-back', '最近写回 {at}': 'Last write-back {at}',
    '读取失败': 'Read failed', '暂时读不到最新进度': 'Cannot read the latest progress',
    '本机只读服务不可用': 'The local read-only service is unavailable',
    '；页面不会把旧数据当作最新进度。': ' The page never presents stale data as the latest progress.',
    '刚刚': 'just now', '{n} 分钟前': '{n} min ago', '{n} 小时前': '{n} h ago', '{n} 天前': '{n} d ago',
    '昨天 {t}': 'yesterday {t}', '前天 {t}': 'the day before yesterday {t}',
    '{n} 小时无写回': 'No write-back for {n} h', '{n} 天无写回': 'No write-back for {n} d',
    '最后写回 {at}': 'Last write-back {at}', '归属与依赖': 'Affiliation & dependencies',
    '任务关键信息': 'Task key information', '{done}/{total} 完成': '{done}/{total} done',
    '剩 {n} 项': '{n} left', '下一 {id}': 'Next {id}', '已全部完成，待收口': 'All complete; ready to close',
    '还没有任务': 'No tasks yet',
    '待验收': 'Awaiting acceptance', '打开任务 {id} 详情': 'Open task {id} details',
    // P2 容器结论叙事 / 风险要点 / 图表 / 时间线 / 兄弟阶段 / 验收脚（§3.7/§4.2/§5.2/§6.2/§6.8）。
    '现在怎么样？': 'How are things now?',
    '全部健康，无风险与延期项。': 'All healthy — no risks or overdue items.',
    '整体推进中，但 {n} 项需要关注。': 'Work is progressing, but {n} item(s) need attention.',
    '项目还没有任务或里程碑。': 'No tasks or milestones yet.',
    '里程碑已建好，还没有可统计的任务。': 'Milestones are set up; no countable tasks yet.',
    '待拍板逾期': 'Review overdue', '无写回': 'No write-back',
    '复核 {date} · 已逾期': 'Review {date} · overdue',
    '待拍板 {n}': '{n} awaiting decision',
    '去拍板 →': 'Decide →', '查看 →': 'View →',
    '另有 {n} 项风险未列出，详见进度页。': '{n} more risk item(s) not listed; see the progress page.',
    '状态分布：已完成 {done}、进行中 {doing}、阻塞 {blocked}、待开始 {open}、已取消 {cancelled}': 'Status distribution: done {done}, doing {doing}, blocked {blocked}, not started {open}, cancelled {cancelled}',
    '里程碑 {name}：{done}/{total} 完成，{percent}%': 'Milestone {name}: {done}/{total} done, {percent}%',
    '进度图表': 'Progress charts', '按里程碑对比完成度，趋势看完成节奏': 'Completion per milestone; the trend shows the completion pace',
    '完成趋势': 'Completion trend', '累计完成节奏；平段表示停滞': 'Cumulative completion pace; flat stretches mean stagnation',
    '累计完成从 {a} 到 {b}，末桶 {c} 项': 'Cumulative completion from {a} to {b}; last bucket {c}',
    '创建 {date}': 'Created {date}', '创建': 'Created', '完成': 'Done', '{code} 完成': '{code} done', '复核 {date}': 'Review {date}',
    '时间线': 'Timeline', '展开其余 {n} 个节点': 'Show {n} more nodes',
    '{n} 个节点': '{n} nodes',
    '阶段列表与状态': 'Stage list and status', '当前': 'Current', '归属': 'Affiliation',
    '展开或收起 {code} 的任务': 'Expand or collapse {code} tasks',
    '展开其余 {n} 个里程碑': 'Show {n} more milestones',
    '这个阶段还剩什么？': 'What is left in this stage?',
    '这个阶段做完了什么？': 'What has this stage delivered?',
    '这个阶段还没有任务。': 'This stage has no tasks yet.',
    '卡在哪里？': 'Where is it stuck?',
    '已完成全部 {n} 项任务。': 'All {n} tasks are complete.',
    '还剩 {n} 项，下一项 {id}（{status}）。': '{n} left; next up: {id} ({status}).',
    '还未开始，共 {n} 项任务。': 'Not started yet; {n} task(s) queued.',
    '这个里程碑交付了什么？': 'What has this milestone delivered?',
    '能否收口？': 'Can this milestone be closed?',
    '推进得怎么样？': 'How is delivery going?',
    '这个里程碑还没有任务。': 'This milestone has no tasks yet.',
    '已交付，待验收。': 'Delivered; awaiting acceptance.',
    '已交付 {done}/{total} 项，还剩 {n} 项。': 'Delivered {done}/{total}; {n} left.',
    '阻塞 {n} 项': '{n} blocked',
  };
  function t(text, subs) {
    var out = LANG === 'en' && STR[text] ? STR[text] : text;
    if (subs) Object.keys(subs).forEach(function (key) { out = out.split('{' + key + '}').join(String(subs[key])); });
    return out;
  }
  function applyStaticI18n() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n]'), function (node) {
      node.textContent = t(node.getAttribute('data-i18n'));
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-aria]'), function (node) {
      node.setAttribute('aria-label', t(node.getAttribute('data-i18n-aria')));
    });
  }

  var TASK_ID = /^T-[0-9]+$/;
  var MILESTONE_TARGET = /^M-(?:[0-9]+|default)$/;
  var STAGE_TARGET = /^S-(?:[0-9]+|default)$/;
  var STATUSES = { open: true, doing: true, blocked: true, done: true, cancelled: true };
  var STATUS_TEXT = { open: t('待开始'), doing: t('进行中'), blocked: t('阻塞'), done: t('已完成'), cancelled: t('已取消') };
  // Enum-keyed labels win over the server projection's statusLabel so an en
  // locale never mixes Chinese status chrome into otherwise English pages.
  var MILESTONE_TEXT = { active: t('进行中'), pending: t('待启动'), done: t('已达成'), archived: t('已归档'), blocked_by_upstream: t('等待前置') };
  // zh keeps the server projection's label verbatim (page copy must not drift);
  // en prefers the client enum translation so English pages stay English.
  var ENUM_FIRST = LANG === 'en';
  function labelFor(enumText, serverLabel) { return ENUM_FIRST ? (enumText || serverLabel) : (serverLabel || enumText); }
  // Personal context travels in the URL of session links. It never grants any
  // write access; it only lets this read-only page call the viewer "me" and
  // return to the progress page with the same session/view/filter state.
  var VIEWER_QUERY = new URLSearchParams(window.location.search);
  var VIEWER_SESSION = String(VIEWER_QUERY.get('session') || VIEWER_QUERY.get('sessionId') || '').trim();
  function sessionKey(value) {
    return String(value || '').trim().replace(/^session-/i, '').toLowerCase();
  }
  function viewerSessionMatches(candidate, current) {
    var left = sessionKey(candidate);
    var right = sessionKey(current);
    if (!left || !right) return false;
    if (left === right) return true;
    // Short 8-hex session codes are accepted as well as the full session id.
    return /^[0-9a-f]{6,}$/.test(right) && left.indexOf(right) === 0;
  }
  function sameActor(left, right) {
    return !!left && !!right && String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
  }
  function viewerIsHolder(task) {
    if (!VIEWER_SESSION || !task) return false;
    if (task.holderSession) return viewerSessionMatches(task.holderSession, VIEWER_SESSION);
    if (task.createdSession) {
      if (!task.holder) return viewerSessionMatches(task.createdSession, VIEWER_SESSION);
      return viewerSessionMatches(task.createdSession, VIEWER_SESSION) && sameActor(task.holder, task.createdBy);
    }
    return false;
  }
  function selfNameOf(task) {
    if (!viewerIsHolder(task)) return null;
    return task.holder || task.doneBy || task.claimedBy || task.createdBy || null;
  }
  function displayActor(task, name) {
    if (!name) return name;
    var self = selfNameOf(task);
    return self && sameActor(name, self) ? t('我') : name;
  }
  // Keep a person's name and its session suffix as separate unbroken pieces.
  // A long label may wrap the whole suffix or ellipsize the name with a full
  // tooltip; it never cuts through the middle of a name or a session id.
  function stylePersonTag(element, name, sessionShort, isSelf, plainLabel) {
    element.classList.add('person-tag');
    element.classList.toggle('person-tag--self', isSelf === true);
    element.replaceChildren();
    element.appendChild(node('span', 'person-tag__name', isSelf ? t('我') : String(name || '')));
    var short = String(sessionShort || '');
    if (short) element.appendChild(node('span', 'person-tag__session', (isSelf ? ' · ' : '@') + short));
    if (isSelf) element.title = short ? t('我 · {s}', { s: short }) : t('我');
    else element.title = plainLabel || (name ? name + (short ? '@' + short : '') : '');
    return element;
  }
  var SEGMENTS = [
    { key: 'done', label: t('已完成') },
    { key: 'doing', label: t('进行中') },
    { key: 'blocked', label: t('阻塞') },
    { key: 'open', label: t('待开始') },
    { key: 'cancelled', label: t('已取消') },
  ];
  var DELIVERY_PREVIEW = 4;
  var loading = byId('loading');
  var errorBox = byId('error');
  var detailBox = byId('detail');
  var scopeBox = byId('scope-view');
  var contextNav = byId('context-nav');
  var sequence = 0;
  var activeDetail = null;
  var activeTaskId = null;
  var activeScope = null;
  // 首屏是否已成功渲染过：轮询失败时据此决定「保留旧数据＋顶部错误卡」还是维持错误卡。
  var pageRendered = false;
  // 结论卡脚验收列表的原地展开状态（L3）：切换任务即收起，轮询重渲染保留。
  var acceptanceExpanded = false;
  // 总览 G2 里程碑行的任务展开状态（键＝里程碑编号），轮询重渲染后保持。
  var milestoneTasksOpen = Object.create(null);
  // Per-tab navigation trail for the explicit 返回 / 前进 controls. Native
  // browser history remains authoritative for hash changes and reloads.
  var trail = [];
  var trailIndex = -1;
  var currentTarget = null;
  var pendingIntent = 'initial';
  var scrollMemory = Object.create(null);
  var navigating = true;
  var restoreToken = 0;
  var pendingRestore = null;
  // The SPA restores each page's scroll position after its content renders.
  // Browser-native restoration would move the old DOM first and defeat that.
  try {
    if (window.history && 'scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
  } catch (_) { /* optional browser hint */ }

  function byId(id) { return document.getElementById(id); }

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function shorten(value, max) {
    var text = String(value == null ? '' : value).replace(/\s+/g, ' ');
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }

  function pad(value) { return String(value).padStart(2, '0'); }

  function formatDate(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function setTime(element, iso) {
    element.dateTime = iso || '';
    element.title = iso || '';
    element.textContent = formatDate(iso);
  }

  function dayTime(value) {
    if (!value) return '';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return formatDate(value);
  }

  // 相对新近度（基线 formatWhen 思路）：今天→刚刚/N 分钟前/N 小时前/HH:mm；
  // 昨天/前天→昨天/前天 + HH:mm；更早→完整日期。ctxbar「最近写回」与 hero「最后写回」共用。
  function formatWhen(value) {
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    var now = new Date();
    var hm = pad(date.getHours()) + ':' + pad(date.getMinutes());
    var sameDay = function (a, b) {
      return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    };
    if (sameDay(date, now)) {
      var diff = Math.max(0, now - date);
      if (diff < 60000) return t('刚刚');
      if (diff < 3600000) return t('{n} 分钟前', { n: Math.floor(diff / 60000) });
      if (diff < 6 * 3600000) return t('{n} 小时前', { n: Math.floor(diff / 3600000) });
      return hm;
    }
    var yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    var before = new Date(now);
    before.setDate(before.getDate() - 2);
    if (sameDay(date, yesterday)) return t('昨天 {t}', { t: hm });
    if (sameDay(date, before)) return t('前天 {t}', { t: hm });
    return dayTime(value);
  }

  function ageHours(value) {
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return (Date.now() - date.getTime()) / 3600000;
  }

  function showLoading(kind) {
    pageRendered = false;
    loading.hidden = false;
    errorBox.hidden = true;
    detailBox.hidden = true;
    scopeBox.hidden = true;
    contextNav.hidden = true;
    renderSkeleton(kind);
  }

  // 首屏静态骨架（基线 .skel 规格）：无 shimmer、无假数字；轮询刷新不经过这里。
  // 任务页＝hero 3 条（含 meta 行）＋结论 2 条；结构页＝hero 3–5 条＋结论 2 条＋列表 3 行（§8.1）。
  function renderSkeleton(kind) {
    loading.replaceChildren();
    var hero = node('div', 'hero');
    hero.appendChild(node('div', 'skel skel--bar'));
    hero.appendChild(node('div', 'skel skel--bar'));
    if (kind === 'task') {
      hero.appendChild(node('div', 'skel skel--bar'));
    } else {
      hero.appendChild(node('div', 'skel skel--big'));
      hero.appendChild(node('div', 'skel skel--bar'));
      if (kind === 'milestone') hero.appendChild(node('div', 'skel skel--bar'));
    }
    loading.appendChild(hero);
    var concl = node('section', 'skel-block');
    concl.appendChild(node('div', 'skel skel--bar'));
    concl.appendChild(node('div', 'skel'));
    loading.appendChild(concl);
    if (kind !== 'task') {
      var list = node('section', 'skel-block');
      for (var i = 0; i < 3; i += 1) list.appendChild(node('div', 'skel skel--bar'));
      loading.appendChild(list);
    }
  }

  function showError(title, message, hint) {
    activeDetail = null;
    activeScope = null;
    pageRendered = false;
    loading.hidden = true;
    detailBox.hidden = true;
    scopeBox.hidden = true;
    errorBox.hidden = false;
    byId('error-title').textContent = title;
    byId('error-message').textContent = message;
    byId('error-hint').textContent = hint || '';
    byId('error-hint').hidden = !hint;
    // 错误卡接管内容层，但 ctxbar 保留：「最近写回」显示读取失败态文案。
    var projectId = '';
    try { projectId = String(new URLSearchParams(window.location.search).get('id') || '').trim(); } catch (_) { projectId = ''; }
    renderContextNav({ id: projectId || null, name: null }, [], { lastWrite: { failed: true } });
  }

  // 轮询失败但页面已有数据：保留旧数据＋顶部追加错误卡（基线口径），不清空内容。
  function showStaleError(message) {
    errorBox.hidden = false;
    byId('error-title').textContent = t('暂时读不到最新进度');
    byId('error-message').textContent = message + t('；页面不会把旧数据当作最新进度。');
    byId('error-hint').textContent = '';
    byId('error-hint').hidden = true;
  }

  function hideStaleError() {
    errorBox.hidden = true;
  }

  function parseLink() {
    var params = new URLSearchParams(window.location.search);
    var ids = params.getAll('id');
    if (ids.length === 0 || ids[0] === '') {
      return { error: [t('缺少项目标识'), t('链接中没有项目标识（查询参数 id）。'), t('ptask 只按项目标识打开已登记的任务，不会猜测项目或文件路径。')] };
    }
    if (ids.length > 1 || ids[0].length > 128 || /[\u0000-\u001f\u007f]/.test(ids[0])) {
      return { error: [t('项目标识格式不正确'), t('查询参数 id 必须是一个有效的项目标识。'), t('请使用 ptask 给出的完整链接，不要删改或重复项目标识。')] };
    }
    var hash = window.location.hash || '';
    if (!hash || hash === '#') {
      return { error: [t('缺少页面标识'), t('链接末尾缺少要查看的页面标识。'), t('任务用 #T-2233，项目总览用 #overview，里程碑用 #M-0001，阶段用 #S-0001；页面不会猜测或补全。')] };
    }
    var raw = hash.slice(1);
    if (TASK_ID.test(raw)) return { projectId: ids[0], kind: 'task', taskId: raw, target: raw };
    if (raw === 'overview') return { projectId: ids[0], kind: 'overview', target: 'overview' };
    if (MILESTONE_TARGET.test(raw)) return { projectId: ids[0], kind: 'milestone', code: raw === 'M-default' ? 'default' : raw, target: raw };
    if (STAGE_TARGET.test(raw)) return { projectId: ids[0], kind: 'stage', code: raw === 'S-default' ? 'default' : raw, target: raw };
    return {
      error: [
        t('页面标识格式不正确'),
        t('“{raw}” 不是可识别的页面标识。', { raw: shorten(raw, 64) }),
        t('支持 #T-编号、#overview、#M-里程碑编号（或 #M-default）、#S-阶段编号（或 #S-default）；页面不会自动转换大小写或补全编号。'),
      ],
    };
  }

  function serverError(payload) {
    var code = payload && payload.code;
    var message = payload && payload.message ? payload.message : t('详情服务暂时无法读取这个页面。');
    if (code === 'UNKNOWN_PROJECT') return [t('未登记的项目'), message, t('请确认完整链接，或在项目目录重新运行 ptask 以登记或更新路径。')];
    if (code === 'PROJECT_PATH_INVALID') return [t('项目路径已失效'), message, t('移动或恢复项目后，请在项目目录重新运行 ptask 更新登记。')];
    if (code === 'TASK_NOT_FOUND') return [t('没有找到这个任务'), message, t('请确认完整任务编号。不存在的任务不会被其他记录替代。')];
    if (code === 'MILESTONE_NOT_FOUND') return [t('没有找到这个里程碑'), message, t('请从项目总览进入，或核对完整的 M- 编号。')];
    if (code === 'STAGE_NOT_FOUND') return [t('没有找到这个阶段'), message, t('请从里程碑或项目总览进入，或核对完整的 S- 编号。')];
    if (code === 'MISSING_PROJECT_ID' || code === 'INVALID_PROJECT_ID') return [t('项目标识无效'), message, t('请使用 ptask 给出的完整链接，不要改写项目标识。')];
    if (code === 'MISSING_TASK_ID' || code === 'INVALID_TASK_ID') return [t('任务编号格式不正确'), message, t('请使用完整任务编号，例如 T-2233；页面不会自动纠正。')];
    if (code === 'MISSING_TARGET' || code === 'INVALID_TARGET') return [t('页面目标无法识别'), message, t('请从项目总览或任务详情中的链接进入。')];
    return [t('无法读取页面数据'), message, t('请稍后重试，或检查本机详情服务与项目登记。')];
  }

  function setParagraph(element, value, emptyText, allowEmpty) {
    var text = typeof value === 'string' ? value.trim() : '';
    if (!text) {
      element.textContent = emptyText;
      element.classList.add('muted');
    } else {
      element.textContent = text;
      element.classList.remove('muted');
    }
    return allowEmpty !== false || Boolean(text);
  }

  function showSection(sectionId, visible) { byId(sectionId).hidden = !visible; }

  function renderHero(task) {
    byId('task-title').textContent = task.title || '';
    byId('task-id').textContent = task.id || '';
    var badge = byId('status-badge');
    var statusClass = task.archived ? 'archived' : (STATUSES[task.status] ? task.status : 'open');
    badge.className = 'status-badge status-' + statusClass;
    badge.textContent = task.status === 'open' && !task.archived
      ? STATUS_TEXT.open
      : (labelFor(STATUS_TEXT[task.status], task.statusLabel) || t('状态未知'));
    byId('hero-priority').textContent = (task.priority || t('未定级')) + (task.urgencyLabel ? ' · ' + task.urgencyLabel : '');
    var holderText = task.holderLabel || task.holder;
    var heroOwner = byId('hero-owner');
    if (holderText) {
      var isSelf = viewerIsHolder(task);
      heroOwner.replaceChildren();
      heroOwner.appendChild(document.createTextNode(t('负责人 · {holder}', { holder: '' })));
      var person = stylePersonTag(node('span', 'person-tag__holder'), task.holder || holderText, task.holderSessionShort || '', isSelf, holderText);
      heroOwner.appendChild(person);
      heroOwner.title = person.title;
    } else {
      heroOwner.textContent = t('未指派负责人');
      heroOwner.removeAttribute('title');
    }
    var archivedChip = byId('archived-chip');
    if (task.archived) {
      archivedChip.textContent = task.archivedAt ? t('归档于 {date}', { date: formatDate(task.archivedAt) }) : t('已归档');
      archivedChip.hidden = false;
    } else {
      archivedChip.hidden = true;
    }
    // H1 两行 clamp 时悬浮可见全文；meta 强调行承载负责人/最后写回/归属。
    byId('task-title').title = task.title || '';
    renderHeroFacts(task);
  }

  // hero meta 强调行（§3.3）：负责人（me 高亮按 §2.9①，仅 session 参数在场时）·
  // 最后写回（>24h 加 amber stale 点＋title 说明文案）· 归属 chips（里程碑/阶段/父任务链接）。
  function renderHeroFacts(task) {
    var last = byId('hero-lastwrite');
    last.replaceChildren();
    var at = task.updatedAt;
    var hours = at ? ageHours(at) : null;
    if (at && hours !== null) {
      var stale = hours > 24;
      if (stale) last.appendChild(node('span', 'fact-dot fact-dot--stale'));
      last.appendChild(node('span', '', t('最后写回 {at}', { at: formatWhen(at) })));
      last.title = stale
        ? (hours >= 48 ? t('{n} 天无写回', { n: Math.floor(hours / 24) }) : t('{n} 小时无写回', { n: Math.floor(hours) }))
        : formatDate(at);
      last.hidden = false;
    } else {
      last.textContent = '';
      last.hidden = true;
    }
    var org = byId('hero-org');
    org.replaceChildren();
    var entries = [];
    // default 里程碑/阶段是「未分类」占位，不构成归属信息，不渲染芯片（§2.9②）。
    if (task.milestone && task.milestone.code && task.milestone.code !== 'default') {
      entries.push({ code: task.milestone.code, target: task.milestone.code === 'default' ? 'M-default' : task.milestone.code, title: t('打开里程碑详情 · {code}', { code: task.milestone.code }) });
    }
    if (task.stage && task.stage.code && task.stage.code !== 'default') {
      entries.push({ code: task.stage.code, target: task.stage.code === 'default' ? 'S-default' : task.stage.code, title: t('打开阶段详情 · {code}', { code: task.stage.code }) });
    }
    var parent = (task.relations || {}).parent;
    if (parent && parent.id) {
      entries.push({ code: parent.id, target: parent.id, title: t('打开任务 {id} 详情', { id: parent.id }) });
    }
    entries.forEach(function (entry) {
      var link = node('a', 'meta-chip', entry.code);
      link.href = '#' + entry.target;
      link.title = entry.title;
      link.setAttribute('aria-label', entry.title);
      org.appendChild(link);
    });
    org.hidden = entries.length === 0;
  }

  // One partition feeds both the conclusion note and the acceptance list.
  // Raw evidence points include commit metadata; the conclusion card filters
  // some of them out. Counting "remaining" from two different arrays made the
  // note disagree with the list by one whenever metadata was present.
  function evidenceSplit(task) {
    var brief = task.brief || {};
    var raw = Array.isArray(task.evidencePoints) ? task.evidencePoints.filter(Boolean) : [];
    var card = Array.isArray(brief.points) ? brief.points.filter(Boolean) : [];
    var shown = card.slice(0, DELIVERY_PREVIEW);
    var shownSet = new Set(shown);
    var universe = [];
    raw.concat(card).forEach(function (point) { if (!universe.includes(point)) universe.push(point); });
    var remaining = universe.filter(function (point) { return !shownSet.has(point); });
    return { shown: shown, remaining: remaining, total: universe.length };
  }

  function renderConclusion(task) {
    // 左 3px 语义边表健康度（§3.3）：doing/open=accent、blocked=red、done/archived=green、cancelled=muted。
    var conclusionState = taskStateOf(task);
    var edgeClass = conclusionState === 'blocked' || conclusionState === 'done' || conclusionState === 'archived' || conclusionState === 'cancelled'
      ? conclusionState
      : 'doing';
    var card = document.querySelector('.conclusion-card');
    if (card) card.className = 'conclusion-card conclusion-card--' + edgeClass;
    var brief = task.brief || {};
    var points = Array.isArray(brief.points) ? brief.points.filter(Boolean) : [];
    var heading = brief.question ? brief.question : t('当前结论');
    byId('conclusion-heading').textContent = heading;
    detailBox.dataset.conclusionQuestion = heading;
    detailBox.dataset.conclusionBasis = brief.basis || 'unknown';
    var conclusion = byId('conclusion');
    conclusion.textContent = brief.lead || task.conclusion || '';
    conclusion.className = 'conclusion' + (points.length ? ' conclusion--lead' : '');
    var list = byId('delivery-points');
    list.replaceChildren();
    if (points.length) {
      var split = evidenceSplit(task);
      var shown = split.shown;
      shown.forEach(function (point) { list.appendChild(node('li', '', point)); });
      list.hidden = false;
      detailBox.dataset.deliveryShown = String(shown.length);
      detailBox.dataset.deliveryTotal = String(split.total);
    } else {
      list.hidden = true;
      delete detailBox.dataset.deliveryShown;
      delete detailBox.dataset.deliveryTotal;
    }
    // 验收并入结论卡脚（§3.7）：「剩余验收记录 N [展开]」，展开＝L3 原地列表；
    // evidenceSplit 口径不变（卡内要点与剩余项出自同一分区）。
    renderAcceptanceFoot(task);
    var strip = byId('completion-strip');
    var versionLabel = task.doneVersionLabel !== undefined ? task.doneVersionLabel : task.doneVersion;
    var hasVersion = Boolean(versionLabel);
    var hasDoneAt = Boolean(task.doneAt);
    strip.hidden = !(hasVersion || hasDoneAt);
    byId('completion-version-item').hidden = !hasVersion;
    byId('completion-done-at-item').hidden = !hasDoneAt;
    if (hasVersion) {
      byId('done-version').textContent = versionLabel;
    } else {
      byId('done-version').textContent = '';
    }
    if (hasDoneAt) {
      byId('done-at').textContent = formatDate(task.doneAt);
      setTime(byId('done-at'), task.doneAt);
    } else {
      byId('done-at').textContent = '';
      byId('done-at').removeAttribute('datetime');
      byId('done-at').title = '';
    }
  }

  // 结论卡脚验收区：剩余项计数 + 原地展开（L3）。git 去向已移入「技术与归档信息」折叠。
  function renderAcceptanceFoot(task) {
    var foot = byId('acceptance-foot');
    var list = byId('evidence-list');
    list.replaceChildren();
    var split = evidenceSplit(task);
    var remaining = split.remaining;
    if (!remaining.length) {
      foot.hidden = true;
      delete foot.dataset.count;
      return;
    }
    foot.hidden = false;
    foot.dataset.count = String(remaining.length);
    byId('acceptance-count').textContent = t('{n} 项', { n: remaining.length });
    remaining.forEach(function (point) { list.appendChild(node('li', '', point)); });
    applyAcceptanceExpanded();
  }

  function applyAcceptanceExpanded() {
    var foot = byId('acceptance-foot');
    var list = byId('evidence-list');
    var toggle = byId('acceptance-toggle');
    var has = Boolean(foot) && !foot.hidden;
    var expanded = acceptanceExpanded && has;
    list.hidden = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    byId('acceptance-action').textContent = expanded ? t('收起') : t('展开');
  }

  function gitStateCopy(snap, git, task) {
    var state = snap ? snap.state : 'unknown';
    var repo = git.repo || {};
    var mainName = (repo && repo.defaultBranch) || String((snap && snap.mainRef) || '').replace(/^refs\/(heads|remotes\/[^/]+)\//, '') || 'main';
    var remoteName = (repo && repo.remoteName) || 'origin';
    // One short colour-coded badge per state replaces the old verbose status
    // paragraph and containment chips. Hover keeps the precise explanation.
    if (state === 'mainline') {
      return { cls: 'ok', label: t('已合并主分支'), hint: snap.remoteMainContains ? t('本地主分支 {main} 与远端主分支 {remote}/{main} 均已包含该提交。', { main: mainName, remote: remoteName }) : t('本地主分支 {main} 已包含该提交。', { main: mainName }), text: '' };
    }
    if (state === 'local_main_only') {
      return { cls: 'warn', label: t('仅本地主分支'), hint: t('本地主分支 {main} 已包含该提交，远端主分支 {remote}/{main} 尚未包含。', { main: mainName, remote: remoteName }), text: '' };
    }
    if (state === 'tracked') {
      return { cls: 'info', label: t('活跃分支'), hint: t('尚未进入主分支，仍被活跃分支包含：{branches}。', { branches: (snap.activeBranches || []).join('、') || t('有活跃分支') }), text: '' };
    }
    if (state === 'orphaned') {
      var risk = snap.riskSince ? '自 ' + formatDate(snap.riskSince) + ' 起持续处于该状态。' : '';
      var notice = snap.alertTaskId ? '已创建提醒任务 ' + snap.alertTaskId + '。' : '';
      return { cls: 'danger', label: t('疑似遗漏'), hint: t('既未进入主分支，也未被任何活跃分支包含。'), text: t('交付提交既未进入主分支，也未被任何活跃分支包含。') + risk + notice };
    }
    return { cls: 'muted', label: t('待核验'), hint: t('当前尚无足够信息核验该提交的合并去向。'), text: '' };
  }

  // The single "分支" fact is the last place the delivery lives now: main wins
  // once the commit is contained there; otherwise the recorded last branch is
  // used, then any still-active branch containing the commit.
  function displayedBranchOf(task, git, snap, repo) {
    var mainName = (repo && repo.defaultBranch) || String((snap && snap.mainRef) || '').replace(/^refs\/(heads|remotes\/[^/]+)\//, '') || 'main';
    if (snap && (snap.localMainContains === true || snap.remoteMainContains === true)) return mainName;
    var recorded = String((snap && snap.sourceBranch) || git.doneBranch || '').trim();
    if (recorded) return recorded;
    var active = snap && Array.isArray(snap.activeBranches) ? snap.activeBranches.filter(Boolean) : [];
    return active[0] || t('未记录');
  }

  function renderGitDelivery(task) {
    var box = byId('git-delivery');
    box.replaceChildren();
    var git = task.git || null;
    var terminal = task.status === 'done' || task.archived === true;
    // Older projects may have no background snapshot yet, but their completed
    // task still recorded a real branch (and possibly a commit). Show that
    // factual receipt in the neutral unknown state instead of hiding the whole
    // delivery destination; never infer merge status from those legacy fields.
    if (!terminal || !git || (!git.snapshot && !git.repo && !git.doneBranch && !git.deliveredCommit)) {
      box.hidden = true;
      delete box.dataset.gitState;
      return;
    }
    box.hidden = false;
    var snap = git.snapshot || null;
    var repo = git.repo || null;
    var state = snap ? snap.state : 'unknown';
    box.dataset.gitState = state;
    var copy = gitStateCopy(snap, git, task);
    var danger = copy.cls === 'danger';
    var head = node('div', 'git-delivery-head');
    head.appendChild(node('span', 'git-delivery-title', t('交付去向')));
    var stateBadge = node('span', 'git-state git-state--' + copy.cls, copy.label);
    stateBadge.title = copy.hint || '';
    head.appendChild(stateBadge);
    box.appendChild(head);
    if (danger) box.appendChild(node('p', 'git-reason git-reason--danger', copy.text));

    var facts = node('dl', 'git-facts');
    var fact = function (label, value, title, mono) {
      var item = node('div', 'git-fact');
      item.appendChild(node('dt', '', label));
      var dd = node('dd', '');
      var content = mono ? node('code', '', value) : document.createTextNode(value);
      dd.appendChild(content);
      if (title) dd.title = title;
      item.appendChild(dd);
      facts.appendChild(item);
    };
    if (git.deliveredCommit) {
      fact(t('交付提交'), git.deliveredCommit.slice(0, 7), git.deliveredCommit, true);
      if (git.versionLabel && git.versionLabel !== git.deliveredCommit.slice(0, 7)) fact(t('版本标签'), git.versionLabel);
    } else if (git.versionLabel) {
      fact(t('版本标签'), git.versionLabel, git.versionSource === 'manual' ? t('人工填写，不是 git 提交') : '');
    } else {
      fact(t('交付版本'), t('未记录'));
    }
    fact(t('分支'), displayedBranchOf(task, git, snap, repo));
    box.appendChild(facts);

    var footer = '';
    var footerWarn = false;
    if (repo && repo.scannedAt) {
      footer = t('检测于 {date}', { date: formatDate(repo.scannedAt) });
      if (repo.stale) { footer += ' · ' + t('数据可能已过期，等待后台刷新'); footerWarn = true; }
      if (repo.scanOk === false) { footer += ' · ' + t('上次同步失败：{error}', { error: repo.error || t('未知错误') }); footerWarn = true; }
    }
    if (footer) box.appendChild(node('div', 'git-snapshot' + (footerWarn ? ' git-snapshot--warn' : ''), footer));
  }

  function renderDecisionKey(task) {
    var decisions = Array.isArray(task.decisions) ? task.decisions.slice().reverse() : [];
    var list = byId('decision-key-list');
    list.replaceChildren();
    if (!decisions.length) {
      byId('decision-count').textContent = '';
      showSection('decision-section', false);
      return;
    }
    showSection('decision-section', true);
    byId('decision-count').textContent = t('{n} 条', { n: decisions.length });
    // Every decision reads in full without extra action: text first, muted
    // meta (author, time) beneath; nothing is collapsed or clipped.
    decisions.forEach(function (entry) {
      var li = node('li', 'decision-key-item');
      li.appendChild(node('p', 'decision-key-text', entry.text));
      var meta = [];
        if (entry.by) meta.push(displayActor(task, entry.by));
      if (entry.at) meta.push(formatDate(entry.at));
      if (meta.length) li.appendChild(node('span', 'log-meta', meta.join(' · ')));
      list.appendChild(li);
    });
  }

  // Task detail reads differently depending on where the work stands. The
  // conclusion card is always first; below it, action-carrying modules come
  // before reference material. On finished work, old progress/notes are
  // historical background rather than current status, so they stay complete
  // but move into a closed, timestamped fold.
  var BACKGROUND_SECTION_IDS = ['goal-section', 'progress-section', 'notes-section'];
  // 主列内容序（L2/L3）；关键决策/归属与依赖/过程背景/补充备注/历史/技术与归档
  // 统一沉入主列底部折叠堆（fold-stack），不再参与主列排序（§3.2 L4、§3.7）。
  // 验收卡已并入结论卡脚（§3.7），不再参与主列排序。
  var TASK_SECTION_ORDER = {
    archived: [],
    done: [],
    cancelled: [],
    blocked: ['attention-section', 'progress-section', 'goal-section', 'notes-section'],
    doing: ['progress-section', 'attention-section', 'goal-section', 'notes-section'],
    open: ['goal-section', 'attention-section', 'notes-section', 'progress-section'],
  };

  function taskStateOf(task) {
    if (task.status === 'cancelled') return 'cancelled';
    if (task.archived) return 'archived';
    var status = task.status;
    return TASK_SECTION_ORDER[status] && status !== 'archived' ? status : 'open';
  }

  function arrangeTaskSections(task, state, visibleBackground) {
    var main = byId('task-sections');
    var stack = byId('fold-stack');
    var history = byId('context-history');
    var historyBody = byId('context-history-body');
    if (!main || !stack || !history || !historyBody) return;
    var terminal = state === 'done' || state === 'archived' || state === 'cancelled';
    // Start from the known baseline so a status change between refreshes can
    // move sections both into and back out of the background fold.
    BACKGROUND_SECTION_IDS.forEach(function (id) { main.appendChild(byId(id)); });
    if (terminal) {
      BACKGROUND_SECTION_IDS.forEach(function (id) { historyBody.appendChild(byId(id)); });
    }
    history.hidden = !terminal || visibleBackground.length === 0;
    if (history.hidden) {
      history.open = false;
    } else {
      var updated = task.updatedAt || task.statusChangedAt || task.doneAt || task.createdAt || '';
      var hint = byId('context-history-hint');
      hint.textContent = updated ? t('历史记录 · 最后更新于 {date}', { date: formatDate(updated) }) : t('历史记录');
      hint.title = updated || '';
    }
    var order = TASK_SECTION_ORDER[state] || TASK_SECTION_ORDER.open;
    order.forEach(function (id) { main.appendChild(byId(id)); });
    // 折叠堆恒为主列末尾：关键决策/归属与依赖/过程背景/补充备注/历史/技术与归档。
    main.appendChild(stack);
  }

  function renderNarrative(task) {
    var summary = String(task.summary || '').trim();
    var goal = String(task.goal || '').trim();
    var progress = String(task.progress || '').trim();
    var notes = String(task.notes || '').trim();
    var evidence = String(task.evidence || '').trim();
    var showGoal = Boolean(goal && goal !== summary);
    var showProgress = Boolean(progress && !task.progressIsEvidenceEcho && progress !== summary);
    var showNotes = Boolean(notes && notes !== summary && notes !== goal && notes !== evidence);
    showSection('goal-section', showGoal);
    if (showGoal) byId('goal-body').textContent = goal;
    showSection('progress-section', showProgress);
    if (showProgress) byId('progress-body').textContent = progress;
    showSection('notes-section', showNotes);
    if (showNotes) byId('notes-body').textContent = notes;
    var state = taskStateOf(task);
    detailBox.dataset.taskState = state;
    var visibleBackground = [];
    if (showGoal) visibleBackground.push('goal-section');
    if (showProgress) visibleBackground.push('progress-section');
    if (showNotes) visibleBackground.push('notes-section');
    arrangeTaskSections(task, state, visibleBackground);
  }

  function renderAttention(task) {
    var list = byId('attention-list');
    var section = byId('attention-section');
    list.replaceChildren();
    var items = [];
    var rel = task.relations || {};
    var downstreamOf = rel.blocking || [];
    var upstreamOf = rel.dependencies || [];
    var upstreamById = {};
    upstreamOf.forEach(function (entry) { if (entry && entry.id) upstreamById[entry.id] = entry; });
    var linkedUpstream = {};
    // Nearest action first: what stops this task, which downstream tasks are
    // affected, which prerequisites still need attention, then pending rulings.
    (task.blockers || []).forEach(function (blocker) {
      var link = null;
      if (blocker.kind === 'dependency' && blocker.ref && upstreamById[blocker.ref] && !upstreamById[blocker.ref].missing) {
        var up = upstreamById[blocker.ref];
        linkedUpstream[up.id] = true;
        link = { id: up.id, title: up.title, role: t('上游任务') };
      }
      items.push({ kind: t('阻塞'), severity: 'blocked', text: blocker.text, note: '', link: link });
    });
    var terminal = ['done', 'archived', 'cancelled'].indexOf(taskStateOf(task)) >= 0;
    var byPriorityThenId = function (a, b) {
      var rank = { P0: 0, P1: 1, P2: 2, P3: 3 };
      var diff = (rank[a.priority] === undefined ? 9 : rank[a.priority]) - (rank[b.priority] === undefined ? 9 : rank[b.priority]);
      return diff || String(a.id || '').localeCompare(String(b.id || ''));
    };
    if (!terminal) {
      var activeDownstream = downstreamOf.filter(function (entry) {
        return entry && entry.id && !entry.missing && entry.archived !== true && entry.status !== 'done' && entry.status !== 'cancelled';
      }).sort(byPriorityThenId);
      activeDownstream.forEach(function (entry) {
        var note = t('当前状态：{status}', { status: entry.statusLabel || entry.status || t('状态未知') });
        if (entry.type === 'soft') note += ' · ' + t('软依赖');
        items.push({
          kind: t('下游受阻'),
          severity: 'info',
          text: '',
          link: { id: entry.id, title: entry.title || entry.id, role: t('下游任务') },
          note: note,
        });
      });
      var openUpstream = upstreamOf.filter(function (entry) {
        return entry && entry.id && !linkedUpstream[entry.id] && entry.status !== 'done';
      }).sort(byPriorityThenId);
      openUpstream.forEach(function (entry) {
        if (entry.missing) {
          items.push({ kind: t('上游依赖'), text: t('上游依赖 {id} 未找到', { id: entry.id }), note: '' });
          return;
        }
        var note = t('当前状态：{status}', { status: entry.statusLabel || entry.status || t('状态未知') });
        if (entry.type === 'soft') note += ' · ' + t('软依赖');
        items.push({
          kind: t('上游依赖'),
          severity: 'info',
          text: '',
          link: { id: entry.id, title: entry.title || entry.id, role: t('上游任务') },
          note: note,
        });
      });
    }
    (task.pending || []).forEach(function (item) {
      var parts = [];
      if (item.by) parts.push(displayActor(task, item.by));
      if (item.at) parts.push(formatDate(item.at));
      items.push({ kind: t('待决定'), severity: 'pending', text: item.text, note: parts.join(' · ') });
    });
    showSection('attention-section', items.length > 0);
    if (!items.length) {
      section.classList.remove('attention-section--pending');
      return;
    }
    // 左语义边（§3.5 理想态）：本任务自身被阻塞＝red；仅待决/关联信息＝amber。
    var hasBlocker = items.some(function (item) { return item.severity === 'blocked'; });
    section.classList.toggle('attention-section--pending', !hasBlocker);
    byId('attention-count').textContent = t('{n} 项', { n: items.length });
    items.forEach(function (item) {
      var li = node('li', 'attention-item');
      li.appendChild(node('span', 'attention-kind', item.kind));
      var content = node('div', 'attention-content');
      if (item.text) content.appendChild(node('p', 'attention-text', item.text));
      if (item.link) {
        var link = node('a', 'attention-link');
        link.href = '#' + item.link.id;
        link.dataset.relationTarget = item.link.id;
        var linkHint = t('查看任务 {id}：{title}', { id: item.link.id, title: item.link.title });
        link.title = linkHint;
        link.setAttribute('aria-label', linkHint);
        link.appendChild(node('span', 'attention-link__role', item.link.role));
        link.appendChild(node('span', 'attention-link__title', item.link.title));
        link.appendChild(node('span', 'attention-link__id', item.link.id));
        link.appendChild(node('span', 'attention-link__arrow', t('查看 ›')));
        content.appendChild(link);
      }
      if (item.note) content.appendChild(node('span', 'attention-meta', item.note));
      li.appendChild(content);
      list.appendChild(li);
    });
  }

  function renderLog(listId, items, emptyText, kind, task) {
    var list = byId(listId);
    list.replaceChildren();
    if (!items.length) {
      list.appendChild(node('li', 'empty muted', emptyText));
      return;
    }
    items.forEach(function (entry) {
      var li = node('li');
      li.appendChild(node('span', '', kind === 'decision' ? entry.text : entry.label));
      var meta = [];
      if (entry.by) meta.push(displayActor(task, entry.by));
      if (entry.at) meta.push(formatDate(entry.at));
      if (meta.length) li.appendChild(node('span', 'log-meta', meta.join(' · ')));
      list.appendChild(li);
    });
  }

  function renderDetails(task) {
    byId('notes-count').textContent = '';
    setParagraph(byId('notes'), task.notes, t('暂无补充备注。'));
    var history = task.history || [];
    byId('history-count').textContent = history.length ? t('最近 {n} 条', { n: history.length }) : '';
    renderLog('history-list', history, t('暂无历史记录。'), 'history', task);
    // git 交付去向沉入「技术与归档信息」折叠（§3.7：结论卡脚不再放 git 块）。
    renderGitDelivery(task);
    var technical = byId('technical-list');
    technical.replaceChildren();
    technicalRows(task).forEach(function (row) {
      var item = node('div', 'technical-item' + (row[2] ? ' technical-item--wide' : ''));
      item.appendChild(node('dt', '', row[0]));
      item.appendChild(node('dd', '', row[1]));
      technical.appendChild(item);
    });
  }

  function technicalRows(task) {
    var rows = [];
    var orgCodes = [];
    if (task.milestone) orgCodes.push(task.milestone.code);
    if (task.stage) orgCodes.push(task.stage.code);
    if (orgCodes.length) rows.push([t('里程碑 / 阶段'), orgCodes.join(' / ')]);
    var tags = task.tags || [];
    if (tags.length) rows.push([t('标签'), tags.join('、')]);
    if (task.createdBy) rows.push([t('创建人'), displayActor(task, task.createdBy)]);
    if (task.claimedBy) rows.push([t('认领人'), displayActor(task, task.claimedBy)]);
    if (task.doneBy) rows.push([t('完成人'), displayActor(task, task.doneBy)]);
    if (task.createdAt) rows.push([t('创建时间'), formatDate(task.createdAt)]);
    if (task.statusChangedAt) rows.push([t('状态更新时间'), formatDate(task.statusChangedAt)]);
    var versionLabel = task.doneVersionLabel !== undefined ? task.doneVersionLabel : task.doneVersion;
    if (task.doneAt || versionLabel) {
      rows.push([t('完成信息'), [versionLabel ? t('版本 {version}', { version: versionLabel }) : '', task.doneAt ? formatDate(task.doneAt) : ''].filter(Boolean).join(' · '), true]);
    }
    var gitInfo = task.git || null;
    if (gitInfo && gitInfo.deliveredCommit) rows.push([t('完整交付提交'), gitInfo.deliveredCommit, true]);
    if (task.mergedInto || task.mergeCommit || task.mergedAt) {
      rows.push([t('合并登记'), [task.mergedInto ? t('合入 {branch}', { branch: task.mergedInto }) : '', task.mergeCommit || '', task.mergedAt ? formatDate(task.mergedAt) : ''].filter(Boolean).join(' · '), true]);
    } else if (task.worktreeBase) {
      rows.push([t('登记集成分支'), task.worktreeBase + ' · ' + t('尚未登记合并'), true]);
    }
    if (task.worktreePath) rows.push([t('工作树'), t('已登记，尚未清理'), true]);
    else if (task.mergedInto) rows.push([t('工作树'), t('未登记或已清理'), true]);
    if (gitInfo && gitInfo.snapshot && gitInfo.snapshot.checkedAt) rows.push([t('交付状态检测'), formatDate(gitInfo.snapshot.checkedAt), true]);
    if (task.archived || task.archivedAt) {
      rows.push([t('归档信息'), [task.archivedAt ? formatDate(task.archivedAt) : t('已归档'), displayActor(task, task.archivedBy || '')].filter(Boolean).join(' · '), true]);
    }
    var resources = task.resources || [];
    if (resources.length) rows.push(['相关资料', resources.map(function (item) { return item.title + '（' + item.status + '）'; }).join('；'), true]);
    return rows;
  }

  /* ------------------------------------------------- affiliation & relations */

  // 「归属与依赖」（D4/T9）：SVG 泳道双渲染器已删除，折叠体改为基线
  // dependencyLine 式行列表——每行＝标签 muted 11px＋链接 accent。
  // 纯组织归属（里程碑/阶段芯片）已由 hero meta 行承载，不单独挣得折叠
  // （§3.3「仅存在依赖时」）；无任何关联时整块隐藏（§2.9④）。
  function relationLink(href, text, title) {
    var link = node('a', 'relation-row__link', text);
    link.href = href;
    if (title) {
      link.title = title;
      link.setAttribute('aria-label', title);
    }
    return link;
  }

  function relationRow(labelText) {
    var row = node('p', 'relation-row');
    row.appendChild(node('span', 'relation-row__label', labelText));
    return row;
  }

  function relationEntries(entries) {
    return (entries || []).filter(function (entry) { return entry && entry.id; });
  }

  function taskRelationRow(rows, labelText, entries) {
    if (!entries.length) return;
    var row = relationRow(labelText);
    // 任务行复用全局行动序（§1.4「同一列表处处同序」）：状态秩→优先级→编号。
    // 上游可能含已完成项，先显式给非行动态一个末秩，避免 compareActionableTasks
    // 的秩缺失 NaN 分支打乱顺序。
    var relationRank = { blocked: 0, doing: 1, open: 2 };
    entries.slice().sort(function (a, b) {
      var rankA = relationRank[taskActionState(a)];
      var rankB = relationRank[taskActionState(b)];
      return (rankA === undefined ? 3 : rankA) - (rankB === undefined ? 3 : rankB) || compareActionableTasks(a, b);
    }).forEach(function (entry, index) {
      if (index) row.appendChild(node('span', 'relation-row__sep', '·'));
      var note = entry.statusLabel || '';
      if (entry.type === 'soft') note = (note ? note + ' · ' : '') + t('软依赖');
      var title = note
        ? t('当前状态：{status}', { status: note })
        : t('查看任务 {id}：{title}', { id: entry.id, title: entry.title || entry.id });
      row.appendChild(relationLink('#' + entry.id, entry.id + (entry.title ? ' · ' + entry.title : ''), title));
    });
    rows.appendChild(row);
  }

  function renderRelations(task) {
    var section = byId('relations-section');
    var rows = byId('relations-rows');
    rows.replaceChildren();
    var rel = task.relations || {};
    var deps = relationEntries(rel.dependencies);
    var blocks = relationEntries(rel.blocking);
    var children = relationEntries(rel.children);
    var preList = Array.isArray(rel.preconditions) ? rel.preconditions : [];
    var parent = rel.parent && rel.parent.id ? rel.parent : null;
    // 关联计数沿用旧图谱口径：父子/上下游/前置都计入，纯组织归属不计入。
    var related = (parent ? 1 : 0) + deps.length + blocks.length + children.length + preList.length;
    if (!related) {
      section.hidden = true;
      section.open = false;
      byId('relations-count').textContent = '';
      return;
    }
    section.hidden = false;
    byId('relations-count').textContent = t('{n} 项关联', { n: related });
    var affiliation = [];
    if (rel.milestone && rel.milestone.code && rel.milestone.code !== 'default') {
      affiliation.push({ href: '#' + rel.milestone.code, label: rel.milestone.code + (rel.milestone.name ? ' · ' + rel.milestone.name : ''), title: t('打开里程碑详情 · {code}', { code: rel.milestone.code }) });
    }
    if (rel.stage && rel.stage.code && rel.stage.code !== 'default') {
      affiliation.push({ href: '#' + rel.stage.code, label: rel.stage.code + (rel.stage.name ? ' · ' + rel.stage.name : ''), title: t('打开阶段详情 · {code}', { code: rel.stage.code }) });
    }
    if (parent) {
      affiliation.push({ href: '#' + parent.id, label: parent.id + (parent.title ? ' · ' + parent.title : ''), title: t('打开任务 {id} 详情', { id: parent.id }) });
    }
    if (affiliation.length) {
      var orgRow = relationRow(t('归属'));
      affiliation.forEach(function (entry, index) {
        if (index) orgRow.appendChild(node('span', 'relation-row__sep', '·'));
        orgRow.appendChild(relationLink(entry.href, entry.label, entry.title));
      });
      rows.appendChild(orgRow);
    }
    taskRelationRow(rows, t('上游依赖'), deps);
    taskRelationRow(rows, t('下游'), blocks);
    taskRelationRow(rows, t('子任务'), children);
    if (preList.length) {
      var preRow = relationRow(t('前置条件'));
      var okCount = preList.filter(function (item) { return item && item.satisfied === true; }).length;
      if (okCount === preList.length) {
        preRow.appendChild(node('span', 'relation-row__meta', t('前置条件均已满足')));
      } else {
        preList.forEach(function (item) {
          if (!item || item.satisfied === true) return;
          preRow.appendChild(node('span', 'relation-row__text', item.text || t('前置条件')));
        });
        preRow.appendChild(node('span', 'relation-row__meta', t('{a}/{b} 已满足', { a: okCount, b: preList.length })));
      }
      rows.appendChild(preRow);
    }
  }

  /* ------------------------------------------------------- shared navigation */

  function rememberScroll() {
    if (currentTarget && typeof window.scrollY === 'number') scrollMemory[currentTarget] = window.scrollY;
  }

  function navigateTo(target) {
    if (!target) return;
    // Capture the outgoing position before the URL changes. Continuous scroll
    // tracking below keeps this current even for long reads.
    rememberScroll();
    navigating = true;
    if (window.location.hash === '#' + target) {
      pendingIntent = 'refresh';
      load();
      return;
    }
    pendingIntent = 'push';
    window.location.hash = '#' + target;
  }

  function commitNavigation(target, intent) {
    if (intent === 'initial' && trailIndex < 0) {
      trail = [target];
      trailIndex = 0;
    } else if (intent === 'push') {
      trail = trail.slice(0, trailIndex + 1);
      trail.push(target);
      trailIndex = trail.length - 1;
    } else if (intent !== 'refresh') {
      // Browser back/forward entries carry the index they were stamped with.
      // This stays correct even when the same page appears twice in a trail.
      var stored = null;
      try { stored = window.history.state; } catch (_) { stored = null; }
      var stamped = stored && Number.isInteger(stored.__ptaskIndex) ? stored.__ptaskIndex : -1;
      if (stamped >= 0 && stamped < trail.length && trail[stamped] === target) {
        trailIndex = stamped;
      } else if (trailIndex > 0 && trail[trailIndex - 1] === target) {
        trailIndex -= 1;
      } else if (trailIndex >= 0 && trailIndex < trail.length - 1 && trail[trailIndex + 1] === target) {
        trailIndex += 1;
      } else {
        trail = trail.slice(0, trailIndex + 1);
        trail.push(target);
        trailIndex = trail.length - 1;
      }
    }
    currentTarget = target;
    try {
      if (typeof window.history.replaceState === 'function') {
        var state = Object.assign({}, window.history.state || {}, { __ptaskIndex: trailIndex, __ptaskTarget: target });
        window.history.replaceState(state, '');
      }
    } catch (_) { /* history state is only a hint; adjacent fallback still works */ }
    var saved = scrollMemory[target] || 0;
    var token = ++restoreToken;
    pendingRestore = { target: target, saved: saved, token: token };
  }

  /**
   * Called synchronously right after the destination DOM is rendered. Running
   * here (not in a timer/rAF) makes restoration independent of background-tab
   * throttling and guarantees forward/back lands at the remembered position.
   */
  function finishNavigationRestore() {
    var pending = pendingRestore;
    if (!pending || pending.token !== restoreToken) return;
    pendingRestore = null;
    if (typeof window.scrollTo === 'function') window.scrollTo(0, pending.saved);
    navigating = false;
  }

  // Keep every URL parameter that carries context (session identity, current
  // progress view, personal filter flags, any future bookmark state) while
  // normalizing the project id to the route progress actually reads.
  function progressReturnUrl(project) {
    var incoming = new URLSearchParams(window.location.search);
    var projectId = String((project && project.id) || incoming.get('id') || '').trim();
    var out = new URLSearchParams();
    if (projectId) out.set('id', projectId);
    incoming.forEach(function (value, key) {
      if (key !== 'id') out.append(key, value);
    });
    var query = out.toString();
    return '/progress' + (query ? '?' + query : '');
  }

  // ctxbar（基线形态）：左＝[← 项目进度] 返回链＋面包屑芯片；右＝仓库·分支芯片＋
  // 最近写回（相对时间）＋「仅本机·只读」徽章＋返回/前进 trail。
  function renderContextNav(project, crumbs, meta) {
    var info = meta || {};
    contextNav.replaceChildren();
    var left = node('div', 'ctx-left');
    var progressLink = node('a', 'context-progress-link ctx-link', t('← 项目进度'));
    progressLink.href = progressReturnUrl(project);
    progressLink.title = t('返回项目进度并保留当前会话与视角');
    progressLink.dataset.navProgress = 'true';
    left.appendChild(progressLink);
    var crumbsEl = node('div', 'ctx-crumbs');
    (crumbs || []).forEach(function (crumb, index) {
      if (index > 0) crumbsEl.appendChild(node('span', 'context-sep', '/'));
      if (crumb.target) {
        var anchor = node('a', 'context-crumb context-crumb--link', crumb.label);
        anchor.href = '#' + crumb.target;
        anchor.title = t('前往{title}：{label}', { title: crumb.title || '', label: crumb.label });
        anchor.dataset.navTarget = crumb.target;
        crumbsEl.appendChild(anchor);
      } else {
        var current = node('span', 'context-crumb context-crumb--current', crumb.label);
        if (crumb.current) current.setAttribute('aria-current', 'page');
        crumbsEl.appendChild(current);
      }
    });
    left.appendChild(crumbsEl);
    contextNav.appendChild(left);

    var tools = node('div', 'ctx-tools');
    var metaBox = node('span', 'ctx-meta');
    var repositories = Array.isArray(info.repositories) ? info.repositories : [];
    if (repositories.length) {
      var branches = node('span', 'ctx-branches');
      branches.title = t('多仓库工作区：显示各主检出仓库的当前分支');
      var worktrees = 0;
      repositories.forEach(function (repo) {
        var name = String(repo.name || '');
        var branchName = String(repo.branch || '');
        var chip = node('span', 'ctx-branch');
        chip.title = t('{repo} · 分支 {branch}', { repo: name, branch: branchName || t('分离 HEAD') });
        chip.appendChild(node('span', 'ctx-branch__repo', name));
        chip.appendChild(node('span', 'ctx-branch__sep', '·'));
        chip.appendChild(node('span', 'ctx-branch__name', branchName || t('分离 HEAD')));
        branches.appendChild(chip);
        worktrees += Number(repo.worktreeCount) || 0;
      });
      if (worktrees > 0) {
        var more = node('span', 'ctx-worktrees', t('另有 {n} 个工作树', { n: worktrees }));
        more.title = t('链接工作树不逐一展开，仅计数；这里显示各仓库主检出的当前分支。');
        branches.appendChild(more);
      }
      metaBox.appendChild(branches);
    } else if (info.branch) {
      metaBox.appendChild(node('span', '', t('分支 {branch}', { branch: info.branch })));
    }
    var lastWrite = info.lastWrite;
    if (lastWrite && lastWrite.failed) {
      var failed = node('span', 'ctx-last ctx-last--failed', t('最近写回') + ' · ' + t('读取失败'));
      failed.title = t('读取失败');
      metaBox.appendChild(failed);
    } else if (lastWrite && lastWrite.at) {
      var writeAt = node('span', 'ctx-last', t('最近写回 {at}', { at: formatWhen(lastWrite.at) }));
      writeAt.title = dayTime(lastWrite.at);
      metaBox.appendChild(writeAt);
    }
    if (metaBox.childNodes.length) tools.appendChild(metaBox);
    tools.appendChild(node('span', 'ctx-badge', t('仅本机 · 只读')));
    var actions = node('div', 'context-actions');
    if (trailIndex > 0) {
      var back = node('button', 'context-history-btn', t('← 返回'));
      back.type = 'button';
      back.title = t('返回上一页');
      back.setAttribute('aria-label', t('返回上一页'));
      back.dataset.nav = 'back';
      back.addEventListener('click', function () { rememberScroll(); navigating = true; window.history.back(); });
      actions.appendChild(back);
    }
    if (trailIndex >= 0 && trailIndex < trail.length - 1) {
      var forward = node('button', 'context-history-btn', t('前进 →'));
      forward.type = 'button';
      forward.title = t('前往下一页');
      forward.setAttribute('aria-label', t('前往下一页'));
      forward.dataset.nav = 'forward';
      forward.addEventListener('click', function () { rememberScroll(); navigating = true; window.history.forward(); });
      actions.appendChild(forward);
    }
    if (actions.childNodes.length) tools.appendChild(actions);
    contextNav.appendChild(tools);
    contextNav.setAttribute('aria-label', (project && project.name ? project.name + ' · ' : '') + t('页面层级与返回导航'));
    contextNav.hidden = false;
  }

  /* ---------------------------------------------------- project structure UI */

  function statusTone(value) {
    if (value === 'done') return 'done';
    if (value === 'archived') return 'archived';
    if (value === 'blocked' || value === 'blocked_by_upstream') return 'blocked';
    if (value === 'active' || value === 'doing') return 'doing';
    if (value === 'partial') return 'partial';
    if (value === 'skipped' || value === 'cancelled') return 'cancelled';
    return 'open';
  }

  function nodeDisplayState(item) {
    return (item && item.displayStatus) || (item && (item.effectiveStatus || item.status)) || 'open';
  }

  function nodeDisplayLabel(item) {
    return (item && item.displayStatusLabel) || labelFor(MILESTONE_TEXT[item && item.status], item && item.statusLabel) || t('未知');
  }

  function taskTone(task) {
    if (task.archived) return 'archived';
    if (task.segment === 'done') return 'done';
    if (task.segment === 'doing') return 'doing';
    if (task.segment === 'blocked') return 'blocked';
    if (task.segment === 'cancelled') return 'cancelled';
    return 'open';
  }

  function orgBadge(label, tone) {
    return node('span', 'status-badge status-' + tone, label);
  }

  function progressBar(progress, large) {
    var value = progress || {};
    var segments = value.segments || {};
    var total = Number(value.total) || 0;
    var bar = node('div', 'scope-progress' + (large ? ' scope-progress--lg' : ''));
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(total));
    bar.setAttribute('aria-valuenow', String(Number(value.done) || 0));
    bar.setAttribute('aria-valuetext', t('{a} / {b} 已完成', { a: Number(value.done) || 0, b: total }));
    if (total > 0) {
      SEGMENTS.forEach(function (item) {
        var count = Number(segments[item.key]) || 0;
        if (!count) return;
        var segment = node('span', 'scope-progress__seg scope-progress__seg--' + item.key);
        segment.style.width = ((count * 100) / total) + '%';
        segment.title = t('{label} {n} 项', { label: item.label, n: count });
        bar.appendChild(segment);
      });
    }
    return bar;
  }

  // 派生状态 → 语义色变量（mdot 边框 / 任务行状态点共用）。
  function toneVar(tone) {
    if (tone === 'done' || tone === 'archived') return 'var(--green)';
    if (tone === 'doing') return 'var(--accent)';
    if (tone === 'blocked') return 'var(--red)';
    if (tone === 'partial') return 'var(--amber)';
    return 'var(--muted)';
  }

  // 容器行 mdot ＝ 多色状态占比环（基线 statusPie）：切片按各状态实际任务数划分，
  // 颜色与行内任务点一致，边框色跟随派生状态。
  var STATUS_PIE_ORDER = ['doing', 'blocked', 'open', 'done', 'cancelled'];
  var STATUS_PIE_COLORS = { doing: 'accent', blocked: 'red', open: 'muted', done: 'green', cancelled: 'line' };
  function statusPie(tasks) {
    var list = tasks || [];
    var counts = {};
    list.forEach(function (task) {
      var segment = task.segment || taskActionState(task);
      counts[segment] = (counts[segment] || 0) + 1;
    });
    var total = list.length;
    if (!total) return 'conic-gradient(var(--surface) 0 100%)';
    var stops = [];
    var acc = 0;
    STATUS_PIE_ORDER.forEach(function (segment) {
      var count = counts[segment] || 0;
      if (!count) return;
      var from = (acc / total) * 100;
      acc += count;
      var to = (acc / total) * 100;
      stops.push('var(--' + STATUS_PIE_COLORS[segment] + ') ' + from.toFixed(2) + '% ' + to.toFixed(2) + '%');
    });
    return 'conic-gradient(' + (stops.join(', ') || 'var(--surface) 0 100%') + ')';
  }

  var SEGMENT_LABELS = { done: t('已完成'), doing: t('进行中'), blocked: t('阻塞'), open: t('待开始'), cancelled: t('已取消') };

  // 结构页 hero 数字区（基线 hero-fig/pbar/counts）：唯一大数字＋分段条＋计数行。
  // 数字口径用服务端 progress 字段（cancelled 不计分母已由 P0 保证）。
  function heroFig(progress) {
    var value = progress || {};
    var total = Number(value.total) || 0;
    var done = Number(value.done) || 0;
    var fig = node('div', 'hero-fig');
    if (total > 0) {
      fig.appendChild(node('span', 'bignum', (Number(value.percent) || 0) + '%'));
      fig.appendChild(node('span', 'of', done + '/' + total + ' ' + t('已完成')));
    } else {
      fig.appendChild(node('span', 'of', '0/0 · ' + t('还没有可统计的任务；创建任务后会实时更新进度。')));
    }
    return fig;
  }

  function heroProgress(progress) {
    var value = progress || {};
    var segments = value.segments || {};
    var total = Number(value.total) || 0;
    var wrap = node('div', 'hero-progress');
    wrap.appendChild(heroFig(progress));
    var bar = node('div', 'pbar');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', t('已完成') + ' ' + (Number(segments.done) || 0) + '，' + t('进行中') + ' ' + (Number(segments.doing) || 0) + '，' + t('阻塞') + ' ' + (Number(segments.blocked) || 0) + '，' + t('待开始') + ' ' + (Number(segments.open) || 0) + '，' + t('已取消') + ' ' + (Number(segments.cancelled) || 0));
    if (total > 0) {
      ['done', 'doing', 'blocked', 'open'].forEach(function (key) {
        var count = Number(segments[key]) || 0;
        if (!count) return;
        var segment = node('span', 'pseg');
        segment.style.width = ((count * 100) / total) + '%';
        segment.style.background = toneVar(key);
        segment.title = t('{label} {n} 项', { label: SEGMENT_LABELS[key] || key, n: count });
        bar.appendChild(segment);
      });
    }
    wrap.appendChild(bar);
    var counts = node('div', 'counts');
    ['doing', 'open', 'blocked', 'done', 'cancelled'].forEach(function (key) {
      var count = Number(segments[key]) || 0;
      var entry = node('span', 'c-' + key);
      entry.appendChild(node('b', '', count + ' '));
      entry.appendChild(node('span', '', SEGMENT_LABELS[key] || key));
      counts.appendChild(entry);
    });
    wrap.appendChild(counts);
    return wrap;
  }

  // G1 状态分布环圈（§6.8，总览 hero）：替代 pbar 分段轨＋counts 行；大 % 保留，
  // 环圈空心不载数字（避免三重重复）。图例＝色点＋标签＋计数，只读不可点
  // （点击跳契约仅归进度页基线）。total=0 → 单 muted 环＋图例零。无绘制动画。
  var RING_COLORS = { done: 'var(--green)', doing: 'var(--accent)', blocked: 'var(--red)', open: 'var(--muted)', cancelled: 'var(--line)' };
  var RING_ORDER = ['done', 'doing', 'blocked', 'open', 'cancelled'];

  function svgEl(tag, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (key) { el.setAttribute(key, attrs[key]); });
    return el;
  }

  function statusRing(progress) {
    var value = progress || {};
    var segments = value.segments || {};
    var counts = {};
    var sum = 0;
    RING_ORDER.forEach(function (key) {
      counts[key] = Number(segments[key]) || 0;
      sum += counts[key];
    });
    var wrap = node('div', 'g1');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', t('状态分布：已完成 {done}、进行中 {doing}、阻塞 {blocked}、待开始 {open}、已取消 {cancelled}', {
      done: counts.done, doing: counts.doing, blocked: counts.blocked, open: counts.open, cancelled: counts.cancelled,
    }));
    var svg = svgEl('svg', { class: 'g1-ring', viewBox: '0 0 42 42', 'aria-hidden': 'true', focusable: 'false' });
    if (!sum) {
      svg.appendChild(svgEl('circle', { cx: '21', cy: '21', r: '15.9155', fill: 'none', stroke: 'var(--line)', 'stroke-width': '5' }));
    } else {
      var start = 0;
      RING_ORDER.forEach(function (key) {
        if (!counts[key]) return;
        var pct = (counts[key] * 100) / sum;
        var circle = svgEl('circle', { cx: '21', cy: '21', r: '15.9155', fill: 'none', stroke: RING_COLORS[key], 'stroke-width': '5', transform: 'rotate(-90 21 21)' });
        circle.style.strokeDasharray = pct.toFixed(3) + ' ' + (100 - pct).toFixed(3);
        circle.style.strokeDashoffset = (-start).toFixed(3);
        svg.appendChild(circle);
        start += pct;
      });
    }
    wrap.appendChild(svg);
    var legend = node('ul', 'g1-legend');
    RING_ORDER.forEach(function (key) {
      var item = node('li', 'g1-legend__item');
      var dot = node('span', 'g1-legend__dot');
      dot.style.background = RING_COLORS[key];
      item.appendChild(dot);
      item.appendChild(node('span', 'g1-legend__label', SEGMENT_LABELS[key] || key));
      item.appendChild(node('b', 'g1-legend__count', String(counts[key])));
      legend.appendChild(item);
    });
    wrap.appendChild(legend);
    return wrap;
  }

  // 节点全部任务（里程碑取各阶段、阶段取自身；占位阶段不计）。
  function collectNodeTasks(container) {
    var tasks = Array.isArray(container.tasks) ? container.tasks.slice() : [];
    (container.stages || []).forEach(function (stage) {
      if (isPlaceholderStage(stage)) return;
      tasks = tasks.concat(stage.tasks || []);
    });
    return tasks;
  }

  // 剩余说明行（§4.2/§5.2 L1）：剩 N · 下一 T-xxxx（状态 · 负责人）；全完成＝「已全部完成，待收口」；
  // 无任务退化为「还没有任务」（§8.3），不留空行。
  function remainLine(container) {
    var tasks = collectNodeTasks(container);
    var line = node('p', 'hero-remain');
    if (!tasks.length) {
      line.appendChild(node('strong', '', t('还没有任务')));
      return line;
    }
    var active = tasks.filter(function (task) { return !task.archived && ['done', 'cancelled'].indexOf(taskActionState(task)) < 0; });
    if (!active.length) {
      line.appendChild(node('strong', '', t('已全部完成，待收口')));
      return line;
    }
    var next = active.slice().sort(compareActionableTasks)[0];
    line.appendChild(node('span', '', t('剩 {n} 项', { n: active.length })));
    line.appendChild(node('span', '', ' · 下一 '));
    var nextLink = node('a', '', next.id);
    nextLink.href = '#' + next.id;
    nextLink.title = t('查看任务 {id}：{title}', { id: next.id, title: next.title });
    line.appendChild(nextLink);
    line.appendChild(node('span', '', ' ' + (next.statusLabel || t('未知'))));
    if (next.holder) {
      line.appendChild(node('span', '', ' · '));
      var owner = node('span', '', next.holderLabel || next.holder);
      stylePersonTag(owner, next.holder || next.holderLabel, next.holderSessionShort || '', viewerIsHolder(next), next.holderLabel || next.holder);
      line.appendChild(owner);
    }
    return line;
  }

  function chip(textValue, className) {
    return node('span', 'meta-chip' + (className ? ' ' + className : ''), textValue);
  }

  function orgBookkeepingChip(item) {
    if (!item || !item.orgStatusLabel || item.orgStatusLabel === nodeDisplayLabel(item)) return null;
    return chip(t('组织记录：{status}', { status: item.orgStatusLabel }), 'scope-org-chip');
  }

  // Auto-created "Unclassified" placeholders can linger empty after work is
  // assigned to real stages. They carry no task, status or action, so they are
  // omitted from milestone chips/cards/counts instead of posing as a stage.
  function isPlaceholderStage(stage) {
    if (!stage) return true;
    var total = Number(stage.progress && stage.progress.total) || 0;
    if (total > 0) return false;
    var name = String(stage.name || '').trim();
    return stage.synthetic === true || stage.code === 'default' || name === '未分类' || /^(?:uncategorized|unclassified)$/i.test(name);
  }

  function scopeEyebrow(kindLabel, code) {
    var eyebrow = node('div', 'eyebrow task-breadcrumb');
    eyebrow.appendChild(node('span', '', kindLabel));
    if (code) {
      eyebrow.appendChild(node('span', 'sep', '/'));
      eyebrow.appendChild(node('span', 'scope-code', code));
    }
    return eyebrow;
  }

  function scopeTaskRow(task) {
    // 基线 .trow 形态：7px 状态点（scope-task--{tone}::before）＋编号＋单行省略标题。
    var anchor = node('a', 'scope-task scope-task--' + taskTone(task));
    anchor.href = '#' + task.id;
    anchor.title = t('查看任务 {id}：{title}', { id: task.id, title: task.title });
    anchor.dataset.task = task.id;
    var top = node('span', 'scope-task__top');
    top.appendChild(node('span', 'scope-task__id', task.id));
    top.appendChild(node('span', 'scope-task__title', task.title));
    anchor.appendChild(top);
    var meta = node('span', 'scope-task__meta');
    var statusKey = task.effectiveStatus || task.status;
    var statusText = task.archived
      ? (task.statusLabel || t('已归档'))
      : (statusKey === 'open'
        ? STATUS_TEXT.open
        : (labelFor(STATUS_TEXT[statusKey], task.statusLabel) || t('未知')));
    meta.appendChild(orgBadge(statusText, taskTone(task)));
    // Rows are for choosing the next task to open. Priority and owner help
    // with live work; finished rows drop both, along with build/version tags
    // that belong to delivery evidence, not navigation.
    var terminal = task.archived === true || taskTone(task) === 'done' || taskTone(task) === 'cancelled';
    if (!terminal && task.priority) meta.appendChild(node('span', 'scope-task__pill scope-task__pill--priority', task.priority));
    if (!terminal && task.holder) {
      var owner = node('span', 'scope-task__owner', task.holderLabel || task.holder);
      stylePersonTag(owner, task.holder || task.holderLabel, task.holderSessionShort || '', viewerIsHolder(task), task.holderLabel || task.holder);
      meta.appendChild(owner);
    }
    anchor.appendChild(meta);
    return anchor;
  }

  function taskCountsLabel(progress, tasks) {
    var total = Number(progress && progress.total);
    if (!Number.isFinite(total)) total = (tasks || []).length;
    if (!total) return t('暂无任务');
    var done = Number(progress && progress.done) || 0;
    var label = done === total
      ? t('共 {total} 项 · 全部完成', { total: total })
      : t('共 {total} 项 · {done} 项已完成', { total: total, done: done });
    var archived = (tasks || []).filter(function (task) { return task.archived; }).length;
    if (archived) label += ' · ' + t('{n} 项已归档', { n: archived });
    return label;
  }

  var TASK_LIST_PAGE_SIZE = 5;

  function taskActionState(task) {
    if (task.archived) return 'archived';
    var state = task.effectiveStatus || task.status;
    if (state === 'blocked') return 'blocked';
    if (state === 'done') return 'done';
    if (state === 'cancelled') return 'cancelled';
    if (task.status === 'doing' || state === 'doing') return 'doing';
    return 'open';
  }

  // Action order inside a task collection: clear the blockage, keep current
  // work visible, then show what can start next. Within a group higher stated
  // priority goes first; ties keep a stable id order.
  function compareActionableTasks(a, b) {
    var stateRank = { blocked: 0, doing: 1, open: 2 };
    var priorityRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
    var sa = taskActionState(a);
    var sb = taskActionState(b);
    var diff = stateRank[sa] - stateRank[sb];
    if (diff) return diff;
    var pa = priorityRank[a.priority] === undefined ? 9 : priorityRank[a.priority];
    var pb = priorityRank[b.priority] === undefined ? 9 : priorityRank[b.priority];
    if (pa !== pb) return pa - pb;
    return String(a.id || '').localeCompare(String(b.id || ''));
  }

  function taskCollection(tasks, emptyText) {
    var list = Array.isArray(tasks) ? tasks : [];
    var wrap = node('div', 'scope-task-collection');
    if (!list.length) {
      wrap.appendChild(node('p', 'empty-note', emptyText));
      return wrap;
    }
    var active = list.filter(function (task) { return !task.archived && ['done', 'cancelled'].indexOf(taskActionState(task)) < 0; }).sort(compareActionableTasks);
    var finished = list.filter(function (task) { return !task.archived && ['done', 'cancelled'].indexOf(taskActionState(task)) >= 0; });
    var archived = list.filter(function (task) { return task.archived; });
    if (active.length) {
      var primary = active.slice(0, TASK_LIST_PAGE_SIZE);
      var remaining = active.slice(TASK_LIST_PAGE_SIZE);
      var activeList = node('div', 'scope-task-list scope-task-list--action');
      primary.forEach(function (task) { activeList.appendChild(scopeTaskRow(task)); });
      wrap.appendChild(activeList);
      if (remaining.length) {
        var more = node('details', 'scope-task-more');
        more.dataset.foldKey = 'task-more';
        more.appendChild(node('summary', 'scope-task-more__summary', t('展开其余 {n} 项任务', { n: remaining.length })));
        var moreList = node('div', 'scope-task-list scope-task-list--more');
        remaining.forEach(function (task) { moreList.appendChild(scopeTaskRow(task)); });
        more.appendChild(moreList);
        wrap.appendChild(more);
      }
    } else if (!finished.length) {
      wrap.appendChild(node('p', 'empty-note scope-task-none', t('当前没有未归档任务。')));
    }
    if (finished.length) {
      var doneFold = node('details', 'scope-done-tasks');
      doneFold.dataset.foldKey = 'done-tasks';
      var doneSummary = node('summary', 'scope-done-tasks__summary');
      doneSummary.appendChild(node('span', '', t('已结束任务')));
      doneSummary.appendChild(node('span', 'count-pill', String(finished.length)));
      doneFold.appendChild(doneSummary);
      var finishedList = node('div', 'scope-task-list scope-task-list--finished');
      finished.forEach(function (task) { finishedList.appendChild(scopeTaskRow(task)); });
      doneFold.appendChild(finishedList);
      wrap.appendChild(doneFold);
    }
    if (archived.length) {
      var fold = node('details', 'scope-archived');
      fold.dataset.foldKey = 'archived';
      var summary = node('summary', 'scope-archived__summary');
      summary.appendChild(node('span', '', t('已归档任务')));
      summary.appendChild(node('span', 'count-pill', String(archived.length)));
      fold.appendChild(summary);
      var archivedList = node('div', 'scope-task-list scope-task-list--archived');
      archived.forEach(function (task) { archivedList.appendChild(scopeTaskRow(task)); });
      fold.appendChild(archivedList);
      wrap.appendChild(fold);
    }
    return wrap;
  }

  function sectionHeading(title, countText, hint) {
    var head = node('div', 'scope-section__head');
    var titleBox = node('div', 'scope-section__titlebox');
    titleBox.appendChild(node('h2', 'scope-section__title', title));
    if (hint) titleBox.appendChild(node('span', 'scope-section__hint', hint));
    head.appendChild(titleBox);
    if (countText) head.appendChild(node('span', 'count-pill', countText));
    return head;
  }

  function dependencyLine(dependencies) {
    if (!dependencies || !dependencies.length) return null;
    var line = node('p', 'scope-dependencies');
    line.appendChild(node('span', 'scope-dependencies__label', t('上游依赖')));
    dependencies.forEach(function (dep) {
      var anchor = node('a', 'scope-dependency' + (dep.done ? ' scope-dependency--done' : ''), dep.name + ' · ' + dep.statusLabel);
      anchor.href = '#' + (dep.kind === 'stage' ? (dep.code === 'default' ? 'S-default' : dep.code) : (dep.code === 'default' ? 'M-default' : dep.code));
      line.appendChild(anchor);
    });
    return line;
  }

  // 阶段行（里程碑页）＝基线 .mlist/.mdot 行形态：conic 状态环＋mcard（名称链接＋
  // 状态 chip＋计数行＋首句摘要＋内嵌小进度条）。导航行不是仪表盘：一个入口、一条事实行。
  function stageRow(stage) {
    var tone = statusTone(nodeDisplayState(stage));
    var row = node('div', 'mrow mrow--' + tone);
    row.dataset.stage = stage.code;
    var dot = node('span', 'mdot');
    dot.style.background = statusPie(stage.tasks || []);
    row.appendChild(dot);
    var card = node('div', 'mcard scope-stage-card');
    card.dataset.stage = stage.code;
    var head = node('div', 'mcard-head');
    var title = node('a', 'mname scope-card__title', stage.name);
    title.href = '#' + stage.target;
    title.title = t('打开阶段详情 · {code}', { code: stage.code });
    head.appendChild(title);
    head.appendChild(orgBadge(nodeDisplayLabel(stage), tone));
    head.appendChild(node('span', 'scope-card__code', stage.code));
    card.appendChild(head);
    var progress = stage.progress || {};
    var total = Number(progress.total) || 0;
    var fig = node('div', 'mfig');
    fig.appendChild(node('span', 'scope-card__counts', taskCountsLabel(progress, stage.tasks)));
    if (total > 0) fig.appendChild(node('span', 'scope-stage-metrics__percent', (Number(progress.percent) || 0) + '%'));
    card.appendChild(fig);
    var stageSummary = descriptionDigest(stage.description, 84);
    if (stageSummary.summary) card.appendChild(node('p', 'scope-card__desc', stageSummary.summary));
    if (total > 0) card.appendChild(progressBar(progress, false));
    var deps = dependencyLine(stage.dependsOn);
    if (deps) card.appendChild(deps);
    row.appendChild(card);
    return row;
  }

  // Finished stages collapse into one summary group. Each row itself is the
  // single link into the full stage page; no nested buttons or duplicate CTA.
  function doneStageRow(stage) {
    var tone = statusTone(nodeDisplayState(stage));
    var row = node('a', 'scope-stage-row scope-stage-card scope-stage-card--done');
    row.href = '#' + stage.target;
    row.dataset.stage = stage.code;
    row.title = t('打开阶段详情 · {code}', { code: stage.code });
    var dot = node('span', 'mdot');
    dot.style.background = statusPie(stage.tasks || []);
    dot.style.borderColor = toneVar(tone);
    row.appendChild(dot);
    row.appendChild(orgBadge(nodeDisplayLabel(stage), tone));
    row.appendChild(node('span', 'scope-stage-row__name', stage.name));
    row.appendChild(node('span', 'scope-stage-row__code', stage.code));
    var meta = node('span', 'scope-stage-row__meta');
    meta.appendChild(node('span', 'scope-card__counts', taskCountsLabel(stage.progress, stage.tasks)));
    meta.appendChild(node('span', 'scope-stage-row__percent', (Number(stage.progress && stage.progress.percent) || 0) + '%'));
    meta.appendChild(node('span', 'scope-stage-row__arrow', t('查看 ›')));
    row.appendChild(meta);
    return row;
  }

  // 里程碑行（总览页）＝G2 完成度子弹条行（§6.8）：条长＝完成 %、填充色＝派生
  // 状态、末端值标 N/M · % 常显；行保留名称链接/状态 chip/阶段芯片/展开（任务体
  // mbody，5 条阈值）。mdot conic 环与「N/M＋%」文本被子弹条替代（条色＋行内
  // 状态 chip 互补，避免双编码）。打印时轨道隐藏、值标即文字列表。
  var MILESTONE_PAGE_SIZE = 5;

  function milestoneRow(milestone) {
    var tone = statusTone(nodeDisplayState(milestone));
    var row = node('div', 'mrow mrow--' + tone + ' g2-row');
    row.dataset.milestone = milestone.code;
    var card = node('div', 'mcard scope-milestone-card');
    card.dataset.milestone = milestone.code;
    var head = node('div', 'mcard-head');
    var title = node('a', 'mname scope-card__title', milestone.name);
    title.href = '#' + milestone.target;
    title.title = t('打开里程碑详情 · {code}', { code: milestone.code });
    head.appendChild(title);
    head.appendChild(orgBadge(nodeDisplayLabel(milestone), tone));
    if (milestone.awaitingAcceptance) head.appendChild(node('span', 'maccept', t('待验收')));
    head.appendChild(node('span', 'scope-card__code', milestone.code));
    card.appendChild(head);
    var progress = milestone.progress || {};
    var total = Number(progress.total) || 0;
    var done = Number(progress.done) || 0;
    var percent = Number(progress.percent) || 0;
    var bar = node('div', 'g2-bar');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', t('里程碑 {name}：{done}/{total} 完成，{percent}%', { name: milestone.name, done: done, total: total, percent: percent }));
    var track = node('span', 'g2-track');
    var fill = node('span', 'g2-fill');
    fill.style.width = (total > 0 ? Math.max(0, Math.min(100, percent)) : 0) + '%';
    fill.style.background = toneVar(tone);
    track.appendChild(fill);
    bar.appendChild(track);
    bar.appendChild(node('span', 'g2-value', done + '/' + total + ' · ' + percent + '%'));
    card.appendChild(bar);
    var digest = descriptionDigest(milestone.description, 92);
    if (digest.summary) {
      var desc = node('p', 'scope-card__desc', digest.summary);
      if (digest.hasMore) desc.title = digest.full;
      card.appendChild(desc);
    }
    var cardStages = (milestone.stages || []).filter(function (stage) { return !isPlaceholderStage(stage); });
    if (cardStages.length) {
      var stageBox = node('div', 'scope-stage-chips');
      stageBox.appendChild(node('span', 'scope-stage-chips__label', t('阶段')));
      cardStages.forEach(function (stage) {
        var link = node('a', 'scope-stage-chip');
        link.href = '#' + stage.target;
        link.title = t('打开阶段 {code}：{name}', { code: stage.code, name: stage.name });
        link.appendChild(node('span', 'scope-dot scope-dot--' + statusTone(nodeDisplayState(stage))));
        link.appendChild(node('span', 'scope-stage-chip__name', stage.name));
        link.appendChild(node('span', 'scope-stage-chip__progress', (Number(stage.progress.done) || 0) + '/' + (Number(stage.progress.total) || 0)));
        stageBox.appendChild(link);
      });
      card.appendChild(stageBox);
    }
    row.appendChild(card);
    // 展开任务体（基线 mbody 形态）：行动序任务行＋5 条阈值＋已结束/已归档折叠。
    var bodyId = 'mbody-' + milestone.code;
    var toggle = node('button', 'mtoggle');
    toggle.type = 'button';
    toggle.dataset.milestoneToggle = milestone.code;
    toggle.setAttribute('aria-controls', bodyId);
    var open = milestoneTasksOpen[milestone.code] === true;
    toggle.setAttribute('aria-expanded', String(open));
    var toggleLabel = t('展开或收起 {code} 的任务', { code: milestone.code });
    toggle.setAttribute('aria-label', toggleLabel);
    toggle.title = toggleLabel;
    toggle.textContent = open ? '▾' : '▸';
    var body = node('div', 'mbody');
    body.id = bodyId;
    body.hidden = !open;
    body.appendChild(taskCollection(collectNodeTasks(milestone), t('这个里程碑还没有任务。')));
    toggle.addEventListener('click', function () {
      var next = milestoneTasksOpen[milestone.code] !== true;
      if (next) milestoneTasksOpen[milestone.code] = true;
      else delete milestoneTasksOpen[milestone.code];
      body.hidden = !next;
      toggle.setAttribute('aria-expanded', String(next));
      toggle.textContent = next ? '▾' : '▸';
    });
    row.appendChild(toggle);
    return { row: row, body: body };
  }

  /* ------------------------------------------------- overview charts G2/G3 */

  // G3 完成趋势线（§6.8）：tasks[].doneAt 分桶——近 30 天日桶，稀疏时近 8 周
  // 周桶；cancelled 不计；基线（x 轴起点）不早于最早 createdAt 桶；<2 个有数据
  // 的桶隐藏。y 3 刻度（0/中/max）＋x 首/中/末桶标签＋末点值标与端点；
  // 线 accent、面积 accent@12%。role=img＋aria-label 全量计数；无绘制动画。
  var TREND_DAILY_DAYS = 30;
  var TREND_WEEKLY_WEEKS = 8;
  var TIMELINE_PREVIEW = 4;

  function startOfDay(date) {
    var d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function dayKey(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function shortDate(value) {
    var d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function buildTrendBuckets(tasks) {
    var doneTasks = (tasks || []).filter(function (task) {
      return task.doneAt && task.segment !== 'cancelled' && task.status !== 'cancelled';
    });
    if (!doneTasks.length) return null;
    var byDay = {};
    var earliestCreated = null;
    doneTasks.forEach(function (task) {
      var doneDate = new Date(task.doneAt);
      if (Number.isNaN(doneDate.getTime())) return;
      var key = dayKey(startOfDay(doneDate));
      byDay[key] = (byDay[key] || 0) + 1;
      var created = task.createdAt ? new Date(task.createdAt) : null;
      if (created && !Number.isNaN(created.getTime()) && (!earliestCreated || created < earliestCreated)) earliestCreated = created;
    });
    var today = startOfDay(new Date());
    var build = function (bucketCount, daysPerBucket) {
      var windowStart = new Date(today);
      windowStart.setDate(windowStart.getDate() - (bucketCount * daysPerBucket - 1));
      if (earliestCreated) {
        var anchored = startOfDay(earliestCreated);
        if (anchored > windowStart) windowStart = anchored;
      }
      var buckets = [];
      var cursor = new Date(windowStart);
      while (cursor <= today) {
        var bucketEnd = new Date(cursor);
        bucketEnd.setDate(bucketEnd.getDate() + daysPerBucket - 1);
        var count = 0;
        var scan = new Date(cursor);
        while (scan <= bucketEnd && scan <= today) {
          count += byDay[dayKey(scan)] || 0;
          scan.setDate(scan.getDate() + 1);
        }
        buckets.push({ label: pad(cursor.getMonth() + 1) + '-' + pad(cursor.getDate()), count: count });
        cursor.setDate(cursor.getDate() + daysPerBucket);
      }
      return buckets;
    };
    var buckets = build(TREND_DAILY_DAYS, 1);
    if (buckets.filter(function (bucket) { return bucket.count > 0; }).length < 2) {
      buckets = build(TREND_WEEKLY_WEEKS, 7);
      if (buckets.filter(function (bucket) { return bucket.count > 0; }).length < 2) return null;
    }
    var cum = 0;
    buckets.forEach(function (bucket) {
      cum += bucket.count;
      bucket.cum = cum;
    });
    return buckets;
  }

  function renderTrend(tasks) {
    var buckets = buildTrendBuckets(tasks);
    if (!buckets || buckets.length < 2) return null;
    var max = buckets[buckets.length - 1].cum;
    if (max <= 0) return null;
    var last = buckets[buckets.length - 1];
    var wrap = node('div', 'g3');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', t('累计完成从 {a} 到 {b}，末桶 {c} 项', { a: buckets[0].cum, b: last.cum, c: last.count }));
    var body = node('div', 'g3-body');
    var yAxis = node('div', 'g3-yaxis');
    [max, Math.round(max / 2), 0].forEach(function (tick) {
      yAxis.appendChild(node('span', '', String(tick)));
    });
    var plot = node('div', 'g3-plot');
    var svg = svgEl('svg', { class: 'g3-svg', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' });
    var points = buckets.map(function (bucket, index) {
      var x = buckets.length > 1 ? (index * 100) / (buckets.length - 1) : 0;
      var y = 100 - (bucket.cum * 100) / max;
      return x.toFixed(2) + ',' + y.toFixed(2);
    });
    var area = svgEl('polygon', { class: 'g3-area', points: '0,100 ' + points.join(' ') + ' 100,100' });
    var line = svgEl('polyline', { class: 'g3-line', points: points.join(' ') });
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(area);
    svg.appendChild(line);
    plot.appendChild(svg);
    var endY = 100 - (last.cum * 100) / max;
    var endpoint = node('span', 'g3-endpoint');
    endpoint.style.top = endY.toFixed(2) + '%';
    plot.appendChild(endpoint);
    var endValue = node('span', 'g3-endvalue', String(last.cum));
    endValue.style.top = endY.toFixed(2) + '%';
    plot.appendChild(endValue);
    var xAxis = node('div', 'g3-xaxis');
    var midIndex = Math.floor((buckets.length - 1) / 2);
    [buckets[0], buckets[midIndex], buckets[buckets.length - 1]].forEach(function (bucket, index) {
      xAxis.appendChild(node('span', index === 1 ? 'g3-xaxis__mid' : '', bucket.label));
    });
    var plotCol = node('div', 'g3-plotcol');
    plotCol.appendChild(plot);
    plotCol.appendChild(xAxis);
    body.appendChild(yAxis);
    body.appendChild(plotCol);
    wrap.appendChild(body);
    return wrap;
  }

  /* --------------------------------------------- milestone timeline / nodes */

  // 时间线事件源（§5.2/§5.3，默认口径记录在案）：创建＝里程碑 createdAt；
  // 各阶段完成＝该阶段 displayStatus=done 且取其任务最大 updatedAt；下一节点＝
  // 生命周期内最早未完成任务的 updatedAt 或今天及以后的复核日（早于创建的写回
  // 与逾期复核属历史/风险行，不进时间线）。无阶段时节点行只显创建、时间线隐藏
  // （§8.3）；数据不足（<2 事件）时时间线隐藏。
  function byOldestWrite(a, b) {
    return String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')) || String(a.id || '').localeCompare(String(b.id || ''));
  }

  // 叙事连接符随语言：zh 全角冒号、en 半角冒号。
  function narrativeColon() {
    return LANG === 'en' ? ': ' : '：';
  }

  // 叙事句末标点随语言：zh 全角句号、en 半角句点。
  function narrativePeriod() {
    return LANG === 'en' ? '.' : '。';
  }

  function milestoneEvents(milestone) {
    var stages = (milestone.stages || []).filter(function (stage) { return !isPlaceholderStage(stage); });
    var events = [];
    if (milestone.createdAt) events.push({ label: t('创建'), at: milestone.createdAt });
    if (!stages.length) return events;
    stages.forEach(function (stage) {
      if (nodeDisplayState(stage) !== 'done') return;
      var at = null;
      (stage.tasks || []).forEach(function (task) {
        if (task.updatedAt && (!at || task.updatedAt > at)) at = task.updatedAt;
      });
      if (at) events.push({ label: stage.code + ' ' + t('完成'), at: at });
    });
    var live = collectNodeTasks(milestone).filter(function (task) {
      return !task.archived && task.segment !== 'done' && task.segment !== 'cancelled';
    });
    var candidates = [];
    if (live.length) {
      // 下一节点只取里程碑生命周期内的未来锚点：早于创建时点的写回属于历史
      // （且会让时间线倒序），复核日只取今天及以后的（逾期复核归总览风险行）。
      var createdKey = String(milestone.createdAt || '');
      var earliest = live.slice().sort(function (a, b) {
        return String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')) || compareActionableTasks(a, b);
      }).filter(function (task) {
        return Boolean(task.updatedAt) && (!createdKey || task.updatedAt >= createdKey);
      })[0];
      if (earliest) {
        candidates.push({ label: t('下一 {id}', { id: earliest.id }), at: earliest.updatedAt });
      }
      var todayKey = new Date().toISOString().slice(0, 10);
      live.forEach(function (task) {
        if (task.segment === 'blocked' && task.reviewOn && task.reviewOn >= todayKey) {
          candidates.push({ label: t('复核 {date}', { date: task.reviewOn }), at: task.reviewOn + 'T00:00:00' });
        }
      });
    }
    if (candidates.length) {
      candidates.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
      events.push(candidates[0]);
    }
    events.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
    return events;
  }

  // hero 节点行（§5.2 L1）：12px 单行「创建 → 各阶段完成 → 下一节点」，
  // 单行省略＋title 全文；无 createdAt 不渲染（§2.9②）。
  function milestoneNodeRow(milestone) {
    var events = milestoneEvents(milestone);
    if (!events.length) return null;
    var line = node('p', 'hero-nodes');
    events.forEach(function (event, index) {
      if (index) line.appendChild(node('span', 'hero-nodes__sep', '→'));
      var piece = node('span', 'hero-node');
      piece.appendChild(document.createTextNode(event.label + ' '));
      var time = node('time', '', shortDate(event.at));
      time.dateTime = event.at;
      time.title = formatDate(event.at);
      piece.appendChild(time);
      line.appendChild(piece);
    });
    line.title = events.map(function (event) { return event.label + ' ' + shortDate(event.at); }).join(' → ');
    return line;
  }

  // L2 时间线（§5.2/§5.3）：紧凑单轴 ≤4 节点＋展开；<2 事件隐藏（§8.3）。
  function milestoneTimeline(milestone) {
    var events = milestoneEvents(milestone);
    if (events.length < 2) return null;
    var section = node('section', 'scope-section ms-timeline-section');
    section.appendChild(sectionHeading(t('时间线'), t('{n} 个节点', { n: events.length }), null));
    var buildList = function (list) {
      var ol = node('ol', 'ms-timeline');
      list.forEach(function (event) {
        var li = node('li', 'ms-tl-node');
        li.appendChild(node('span', 'ms-tl-dot'));
        var text = node('span', 'ms-tl-text');
        text.appendChild(document.createTextNode(event.label + ' '));
        var time = node('time', '', shortDate(event.at));
        time.dateTime = event.at;
        time.title = formatDate(event.at);
        text.appendChild(time);
        li.appendChild(text);
        ol.appendChild(li);
      });
      return ol;
    };
    section.appendChild(buildList(events.slice(0, TIMELINE_PREVIEW)));
    var rest = events.slice(TIMELINE_PREVIEW);
    if (rest.length) {
      var more = node('details', 'ms-tl-more');
      more.dataset.foldKey = 'ms-timeline';
      more.appendChild(node('summary', '', t('展开其余 {n} 个节点', { n: rest.length })));
      more.appendChild(buildList(rest));
      section.appendChild(more);
    }
    return section;
  }

  /* ------------------------------------------------ container conclusions */

  // 拍板跳转（G5）：四页唯一写路径入口是跳转、不是页内写；携带会话与筛选上下文。
  function decisionUrl() {
    var params = new URLSearchParams(window.location.search);
    params.set('view', 'decision');
    return '/progress?' + params.toString();
  }

  // 容器结论卡（§4.2/§5.2/§6.2）：状态化问题＋短答＋可选风险行/脚。
  // 左 3px 语义边：需关注=amber、健康=green、阻塞=red、无数据=muted。
  function scopeConclusion(options) {
    var card = node('section', 'conclusion-card scope-conclusion conclusion-card--' + (options.tone || 'doing'));
    var heading = node('h2', 'conclusion-label', options.question);
    heading.id = 'scope-conclusion-heading';
    card.setAttribute('aria-labelledby', 'scope-conclusion-heading');
    card.appendChild(heading);
    card.appendChild(node('p', 'conclusion', options.answer));
    if (options.rows) card.appendChild(options.rows);
    if (options.foot) card.appendChild(options.foot);
    return card;
  }

  var RISK_PAGE_SIZE = 5;

  function riskRowFor(task, category) {
    var li = node('li', 'risk-row risk-row--' + category.kind);
    li.appendChild(node('span', 'risk-kind', category.label));
    var link = node('a', 'risk-task', task.id);
    link.href = '#' + task.id;
    var viewTitle = t('查看任务 {id}：{title}', { id: task.id, title: task.title });
    link.title = viewTitle;
    link.setAttribute('aria-label', viewTitle);
    li.appendChild(link);
    if (category.text) {
      var text = node('span', 'risk-text', category.text);
      if (category.fullText) text.title = category.fullText;
      li.appendChild(text);
    }
    var action = node('a', 'risk-action', category.actionLabel);
    action.href = category.actionHref;
    if (category.actionTitle) action.title = category.actionTitle;
    li.appendChild(action);
    return li;
  }

  // 总览结论卡（§6.2/§6.7/拍板①）：「现在怎么样」＋风险要点行＋条件拍板行。
  // 口径取舍（默认口径，记录在案）：风险要点覆盖结构投影可得字段
  // （blocked/复核逾期/stale）；「交付去向未推送」留在进度页分支 tab，
  // 不在总览重复实现。每任务只出现一次（逾期 > 阻塞 > stale 去重）。
  function overviewConclusion(data) {
    var tasks = data.tasks || [];
    var progress = data.progress || {};
    var total = Number(progress.total) || 0;
    var milestoneCount = Number((data.summary || {}).milestones) || 0;
    var live = tasks.filter(function (task) { return !task.archived && task.segment !== 'done' && task.segment !== 'cancelled'; });
    var blockedTasks = live.filter(function (task) { return task.segment === 'blocked'; });
    var overdueTasks = blockedTasks.filter(function (task) { return task.reviewOverdue; });
    var stuckTasks = blockedTasks.filter(function (task) { return !task.reviewOverdue; });
    var staleTasks = live.filter(function (task) { return task.segment !== 'blocked' && task.stale; });
    stuckTasks.sort(byOldestWrite);
    overdueTasks.sort(function (a, b) { return String(a.reviewOn || '').localeCompare(String(b.reviewOn || '')) || byOldestWrite(a, b); });
    staleTasks.sort(byOldestWrite);
    var riskTotal = stuckTasks.length + overdueTasks.length + staleTasks.length;
    var tone = 'neutral';
    var answer = '';
    var rowsNode = null;
    if (!total) {
      answer = milestoneCount ? t('里程碑已建好，还没有可统计的任务。') : t('项目还没有任务或里程碑。');
    } else if (riskTotal) {
      tone = 'amber';
      answer = t('整体推进中，但 {n} 项需要关注。', { n: riskTotal });
      var list = node('ul', 'risk-list');
      var shown = 0;
      var pushRisk = function (task, kind, label, text, fullText, actionLabel, actionHref, actionTitle) {
        if (shown >= RISK_PAGE_SIZE) return;
        shown += 1;
        list.appendChild(riskRowFor(task, { kind: kind, label: label, text: text, fullText: fullText, actionLabel: actionLabel, actionHref: actionHref, actionTitle: actionTitle }));
      };
      stuckTasks.forEach(function (task) {
        var reason = task.blockReason || task.title;
        pushRisk(task, 'blocked', t('阻塞'), shorten(reason, 92), reason.length > 92 ? reason : '', t('去拍板 →'), decisionUrl(), t('去拍板 →'));
      });
      overdueTasks.forEach(function (task) {
        pushRisk(task, 'overdue', t('待拍板逾期'), t('复核 {date} · 已逾期', { date: task.reviewOn }), '', t('查看 →'), '#' + task.id, t('打开任务 {id} 详情', { id: task.id }));
      });
      staleTasks.forEach(function (task) {
        var hours = ageHours(task.updatedAt);
        var ageText = hours === null ? t('无写回') : hours >= 48 ? t('{n} 天无写回', { n: Math.floor(hours / 24) }) : t('{n} 小时无写回', { n: Math.floor(hours) });
        pushRisk(task, 'stale', t('无写回'), ageText, '', t('查看 →'), '#' + task.id, t('打开任务 {id} 详情', { id: task.id }));
      });
      if (riskTotal > shown) {
        list.appendChild(node('li', 'risk-row risk-row--more muted', t('另有 {n} 项风险未列出，详见进度页。', { n: riskTotal - shown })));
      }
      rowsNode = list;
    } else {
      tone = 'green';
      answer = t('全部健康，无风险与延期项。');
    }
    // 脚条件行（拍板①）：仅 N>0 渲染；N＝全部阻塞任务（与进度页拍板 tab 同口径）。
    var foot = null;
    if (blockedTasks.length) {
      foot = node('div', 'concl-foot');
      foot.appendChild(node('span', 'concl-foot__text', t('待拍板 {n}', { n: blockedTasks.length })));
      var decide = node('a', 'concl-decide-link', t('去拍板 →'));
      decide.href = decisionUrl();
      foot.appendChild(decide);
    }
    return scopeConclusion({ tone: tone, question: t('现在怎么样？'), answer: answer, rows: rowsNode, foot: foot });
  }

  // 阶段结论卡（§4.2/§4.7）：状态化问题（还剩什么/做完了什么/卡在哪）＋短答；
  // 全完成时 green-soft 收口行移入脚（唯一载体）。
  function stageConclusion(milestone, stage) {
    var tasks = stage.tasks || [];
    var progress = stage.progress || {};
    var total = Number(progress.total) || 0;
    var done = Number(progress.done) || 0;
    var state = nodeDisplayState(stage);
    var blockedTasks = tasks.filter(function (task) { return !task.archived && task.segment === 'blocked'; });
    var active = tasks.filter(function (task) { return !task.archived && task.segment !== 'done' && task.segment !== 'cancelled'; });
    var question = t('这个阶段还剩什么？');
    var answer = '';
    var tone = 'doing';
    var foot = null;
    if (!total) {
      answer = t('这个阶段还没有任务。');
      tone = 'neutral';
    } else if (state === 'blocked') {
      question = t('卡在哪里？');
      tone = 'blocked';
      var firstBlocked = blockedTasks.slice().sort(byOldestWrite)[0];
      answer = t('阻塞 {n} 项', { n: blockedTasks.length }) + (firstBlocked && firstBlocked.blockReason ? narrativeColon() + shorten(firstBlocked.blockReason, 64) : '') + narrativePeriod();
    } else if (state === 'done') {
      question = t('这个阶段做完了什么？');
      tone = 'done';
      answer = t('已完成全部 {n} 项任务。', { n: done });
      foot = node('p', 'scope-done-note', t('阶段内任务已全部完成，可按组织流程归档。'));
    } else if (!active.length) {
      answer = t('已完成全部 {n} 项任务。', { n: done });
      tone = 'done';
    } else {
      var next = active.slice().sort(compareActionableTasks)[0];
      var hasLive = tasks.some(function (task) { return !task.archived && task.segment === 'doing'; });
      if (!done && !hasLive) answer = t('还未开始，共 {n} 项任务。', { n: total });
      else answer = t('还剩 {n} 项，下一项 {id}（{status}）。', { n: active.length, id: next.id, status: next.statusLabel || t('未知') });
    }
    return scopeConclusion({ tone: tone, question: question, answer: answer, foot: foot });
  }

  // 里程碑结论卡（§5.2/§5.3/§5.5）：交付了什么/卡在哪/能否收口＋脚＝交付物
  // 版本 chip 行（done 任务 doneVersionLabel 去重）＋全完成 green-soft 收口行
  // （唯一载体）＋阻塞时 [去拍板 →]。
  function milestoneConclusion(milestone) {
    var tasks = collectNodeTasks(milestone);
    var progress = milestone.progress || {};
    var total = Number(progress.total) || 0;
    var done = Number(progress.done) || 0;
    var state = nodeDisplayState(milestone);
    var blockedTasks = tasks.filter(function (task) { return !task.archived && task.segment === 'blocked'; });
    var active = tasks.filter(function (task) { return !task.archived && task.segment !== 'done' && task.segment !== 'cancelled'; });
    var question = t('推进得怎么样？');
    var answer = '';
    var tone = 'doing';
    var footChildren = [];
    var versions = [];
    var seenVersions = {};
    tasks.forEach(function (task) {
      if (task.segment !== 'done') return;
      var label = task.doneVersionLabel;
      if (!label || seenVersions[label]) return;
      seenVersions[label] = true;
      versions.push(label);
    });
    if (versions.length) {
      var chipRow = node('div', 'scope-concl-versions');
      chipRow.appendChild(node('span', 'scope-concl-versions__label', t('交付物')));
      versions.forEach(function (label) {
        var versionChip = node('span', 'meta-chip scope-version-chip', label);
        versionChip.title = t('交付版本 {version}', { version: label });
        chipRow.appendChild(versionChip);
      });
      footChildren.push(chipRow);
    }
    if (!total) {
      answer = t('这个里程碑还没有任务。');
      tone = 'neutral';
    } else if (state === 'blocked') {
      question = t('卡在哪里？');
      tone = 'blocked';
      var firstBlocked = blockedTasks.slice().sort(byOldestWrite)[0];
      answer = t('阻塞 {n} 项', { n: blockedTasks.length }) + (firstBlocked && firstBlocked.blockReason ? narrativeColon() + shorten(firstBlocked.blockReason, 64) : '') + narrativePeriod();
    } else if (state === 'done') {
      question = t('能否收口？');
      tone = 'done';
      answer = milestone.awaitingAcceptance ? t('已交付，待验收。') : t('已完成全部 {n} 项任务。', { n: done });
    } else if (milestone.awaitingAcceptance) {
      question = t('能否收口？');
      answer = t('已交付，待验收。');
    } else if (done > 0 || !active.length) {
      answer = t('已交付 {done}/{total} 项，还剩 {n} 项。', { done: done, total: total, n: active.length });
    } else {
      answer = t('还未开始，共 {n} 项任务。', { n: total });
    }
    if (state === 'done') footChildren.push(node('p', 'scope-done-note', t('里程碑内任务已全部完成，可按组织流程收口或归档。')));
    if (blockedTasks.length) {
      var decide = node('a', 'concl-decide-link', t('去拍板 →'));
      decide.href = decisionUrl();
      footChildren.push(decide);
    }
    var foot = footChildren.length ? node('div', 'concl-foot concl-foot--stack') : null;
    if (foot) footChildren.forEach(function (child) { foot.appendChild(child); });
    return scopeConclusion({ tone: tone, question: question, answer: answer, foot: foot });
  }

  // 兄弟阶段列表（§4.2 L3）：里程碑内全部阶段的行列表——mdot conic 环＋名称＋
  // N/M＋%＋[当前] 标记；当前阶段高亮。空时整块隐藏（§8.3）。
  function siblingStageSection(milestone, currentCode) {
    var stages = (milestone.stages || []).filter(function (stage) { return !isPlaceholderStage(stage); });
    if (!stages.length) return null;
    var section = node('section', 'scope-section');
    section.appendChild(sectionHeading(t('阶段列表与状态'), t('{n} 个', { n: stages.length }), null));
    var list = node('div', 'mlist scope-sibling-list');
    stages.forEach(function (stage) {
      var tone = statusTone(nodeDisplayState(stage));
      var isCurrent = stage.code === currentCode;
      var row = node('a', 'scope-stage-row scope-sibling-row' + (isCurrent ? ' scope-sibling-row--current' : ''));
      row.href = '#' + stage.target;
      row.dataset.stage = stage.code;
      row.title = t('打开阶段详情 · {code}', { code: stage.code });
      if (isCurrent) row.setAttribute('aria-current', 'page');
      var dot = node('span', 'mdot');
      dot.style.background = statusPie(stage.tasks || []);
      dot.style.borderColor = toneVar(tone);
      row.appendChild(dot);
      row.appendChild(node('span', 'scope-stage-row__name', stage.name));
      if (isCurrent) row.appendChild(node('span', 'mnow', t('当前')));
      var progress = stage.progress || {};
      var meta = node('span', 'scope-stage-row__meta');
      meta.appendChild(node('span', 'scope-card__counts', (Number(progress.done) || 0) + '/' + (Number(progress.total) || 0)));
      meta.appendChild(node('span', 'scope-stage-row__percent', (Number(progress.percent) || 0) + '%'));
      row.appendChild(meta);
      list.appendChild(row);
    });
    section.appendChild(list);
    return section;
  }

  var DESCRIPTION_SUMMARY_MAX = 108;

  /**
   * The header keeps one factual opening sentence from the original text.
   * Nothing is rewritten: long openings are cut at a character boundary and
   * the complete original (including links and line breaks) stays in the fold.
   */
  function descriptionDigest(value, max) {
    var raw = String(value == null ? '' : value).replace(/\r\n?/g, '\n').trim();
    if (!raw) return { summary: '', full: '', hasMore: false };
    var paragraphs = raw.split(/\n\s*\n/).map(function (part) { return part.trim(); }).filter(Boolean);
    var firstParagraph = (paragraphs[0] || raw).replace(/[ \t]*\n[ \t]*/g, ' ').replace(/[ \t]+/g, ' ').trim();
    var cut = -1;
    for (var i = 0; i < firstParagraph.length; i += 1) {
      var ch = firstParagraph.charAt(i);
      var next = firstParagraph.charAt(i + 1);
      var asciiStop = (ch === '.' || ch === '!' || ch === '?') && (!next || /\s/.test(next));
      if ('。！？'.indexOf(ch) >= 0 || asciiStop) {
        cut = i + 1;
        while (cut < firstParagraph.length && '”’」』）)】]'.indexOf(firstParagraph.charAt(cut)) >= 0) cut += 1;
        break;
      }
    }
    var summary = cut > 0 ? firstParagraph.slice(0, cut) : firstParagraph;
    var limit = max || DESCRIPTION_SUMMARY_MAX;
    if (summary.length > limit) {
      var slice = summary.slice(0, limit - 1).replace(/\s+$/, '');
      var partialUrl = slice.match(/https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]*$/);
      if (partialUrl) slice = slice.slice(0, partialUrl.index).replace(/\s+$/, '');
      summary = slice ? slice + '…' : summary.slice(0, limit - 1) + '…';
    }
    var normalizedFull = raw.replace(/\s+/g, ' ').trim();
    return { summary: summary, full: raw, hasMore: normalizedFull !== summary };
  }

  // Render raw descriptive text without interpreting HTML. Only plain http(s)
  // URLs become real anchors, opened separately from this local read-only page.
  function appendLinkedText(parent, text) {
    var raw = String(text == null ? '' : text);
    // ASCII URL characters only: CJK punctuation immediately after a link is
    // prose, not part of the address, even when there is no space before it.
    var pattern = /https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/g;
    var last = 0;
    var match;
    while ((match = pattern.exec(raw))) {
      if (match.index > last) parent.appendChild(document.createTextNode(raw.slice(last, match.index)));
      var url = match[0];
      var trailing = '';
      var changed = true;
      while (changed && url) {
        changed = false;
        var tail = url.charAt(url.length - 1);
        var opens = (url.match(/\(/g) || []).length;
        var closes = (url.match(/\)/g) || []).length;
        if ('.,;:!?，。；：！？、”’」』】'.indexOf(tail) >= 0 || (tail === ')' && closes > opens)) {
          trailing = tail + trailing;
          url = url.slice(0, -1);
          changed = true;
        }
      }
      if (url) {
        var anchor = node('a', 'scope-desc__link', url);
        anchor.href = url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        parent.appendChild(anchor);
      }
      if (trailing) parent.appendChild(document.createTextNode(trailing));
      last = match.index + match[0].length;
    }
    if (last < raw.length) parent.appendChild(document.createTextNode(raw.slice(last)));
  }

  // 结构页 hero（基线形态）：eyebrow＋H1＋chip 行＋bignum/pbar/counts＋剩余行＋描述。
  // 仓库·分支芯片已移入 ctxbar（P1 §1），hero 不再重复。总览页 ring=true 时
  // G1 环圈替代 pbar＋counts 行（§6.8）；nodes＝里程碑节点行（§5.2）。
  function scopeHero(options) {
    var head = node('header', 'hero scope-head');
    head.appendChild(scopeEyebrow(options.kindLabel, options.code || null));
    var top = node('div', 'hero-top');
    var title = node('h1', 'scope-title', options.title || '');
    title.id = 'scope-title';
    title.title = options.title || '';
    top.appendChild(title);
    var meta = node('div', 'hero-meta');
    meta.setAttribute('aria-label', t('{label}关键状态', { label: options.kindLabel }));
    (options.badges || []).forEach(function (entry) { meta.appendChild(entry); });
    if (options.activeFlag) meta.appendChild(chip(t('有任务进行中'), 'scope-active-chip'));
    top.appendChild(meta);
    head.appendChild(top);
    if (options.progress) {
      if (options.ring) {
        head.appendChild(heroFig(options.progress));
        head.appendChild(statusRing(options.progress));
      } else {
        head.appendChild(heroProgress(options.progress));
      }
    }
    if (options.nodes) head.appendChild(options.nodes);
    if (options.remain) head.appendChild(options.remain);
    var description = descriptionDigest(options.description);
    if (description.summary) {
      var summary = node('p', 'scope-desc scope-desc--summary');
      appendLinkedText(summary, description.summary);
      head.appendChild(summary);
      if (description.hasMore) {
        var more = node('details', 'scope-desc-more');
        more.dataset.foldKey = 'desc';
        more.appendChild(node('summary', '', t('查看完整说明')));
        var full = node('div', 'scope-desc scope-desc--full');
        appendLinkedText(full, description.full);
        more.appendChild(full);
        head.appendChild(more);
      }
    }
    return head;
  }

  function renderScope(data) {
    var project = data.project || {};
    var target = data.target || {};
    var kind = target.kind;
    var milestones = data.milestones || [];
    var currentMilestone = null;
    var currentStage = null;
    if (kind === 'milestone') currentMilestone = milestones.filter(function (item) { return item.code === target.code; })[0] || null;
    if (kind === 'stage') {
      milestones.forEach(function (item) {
        (item.stages || []).forEach(function (stage) {
          if (stage.code === target.code) { currentMilestone = item; currentStage = stage; }
        });
      });
    }
    if (kind !== 'overview' && (!currentMilestone || (kind === 'stage' && !currentStage))) {
      showError(t('没有找到这个页面'), t('项目结构已发生变化，请从项目总览重新进入。'), t('页面数据已重新读取，不会展示其他里程碑或阶段。'));
      return null;
    }

    var projectCrumb = { label: project.name || t('已登记项目'), target: kind === 'overview' ? null : 'overview', title: t('项目总览'), current: kind === 'overview' };
    var crumbs = [projectCrumb];
    if (kind === 'milestone') crumbs.push({ label: currentMilestone.name, target: null, current: true });
    if (kind === 'stage') {
      crumbs.push({ label: currentMilestone.name, target: currentMilestone.target, title: t('里程碑') });
      crumbs.push({ label: currentStage.name, target: null, current: true });
    }
    // ctxbar meta：仓库·分支芯片＋最近写回（结构页取全部任务的最新写回，缺省用 generatedAt）。
    var lastWriteAt = null;
    milestones.forEach(function (milestone) {
      (milestone.stages || []).forEach(function (stage) {
        (stage.tasks || []).forEach(function (task) {
          if (task.updatedAt && (!lastWriteAt || task.updatedAt > lastWriteAt)) lastWriteAt = task.updatedAt;
        });
      });
    });
    renderContextNav(project, crumbs, {
      branch: data.branch || null,
      repositories: Array.isArray(data.repositories) ? data.repositories : [],
      lastWrite: { at: lastWriteAt || data.generatedAt || null },
    });

    scopeBox.replaceChildren();
    var page = node('div', 'scope-page scope-page--' + kind);
    page.dataset.view = kind;
    if (target.code) page.dataset.code = target.code;
    var titleText = '';

    if (kind === 'overview') {
      titleText = t('项目总览');
      page.appendChild(scopeHero({
        kindLabel: t('项目'),
        code: null,
        title: titleText,
        badges: [node('span', 'meta-chip scope-project-chip', project.name || t('已登记项目'))],
        progress: data.progress || {},
        ring: true,
      }));
      // L2 模块①：结论卡「现在怎么样」＋风险要点行＋条件拍板行（§6.2/§6.7）。
      page.appendChild(overviewConclusion(data));
      // L2 模块②：进度图表＝G2 里程碑完成度子弹条（5 条＋展开）＋G3 完成趋势。
      var visibleMilestones = milestones.filter(function (item) { return item.code !== 'default' || item.progress.total > 0 || item.active; });
      var chartSection = node('section', 'scope-section');
      if (visibleMilestones.length) {
        chartSection.appendChild(sectionHeading(t('进度图表'), t('{n} 个', { n: visibleMilestones.length }), t('按里程碑对比完成度，趋势看完成节奏')));
        var list = node('div', 'mlist');
        var appendRow = function (target, item) {
          var pair = milestoneRow(item);
          target.appendChild(pair.row);
          target.appendChild(pair.body);
        };
        visibleMilestones.slice(0, MILESTONE_PAGE_SIZE).forEach(function (item) { appendRow(list, item); });
        chartSection.appendChild(list);
        var restMilestones = visibleMilestones.slice(MILESTONE_PAGE_SIZE);
        if (restMilestones.length) {
          var moreMilestones = node('details', 'scope-task-more g2-more');
          moreMilestones.dataset.foldKey = 'more-milestones';
          moreMilestones.appendChild(node('summary', '', t('展开其余 {n} 个里程碑', { n: restMilestones.length })));
          var moreList = node('div', 'mlist');
          restMilestones.forEach(function (item) { appendRow(moreList, item); });
          moreMilestones.appendChild(moreList);
          chartSection.appendChild(moreMilestones);
        }
        var trend = renderTrend(data.tasks || []);
        if (trend) {
          var trendBlock = node('div', 'g3-block');
          var trendHead = node('div', 'scope-subhead');
          trendHead.appendChild(node('h3', 'scope-subhead__title', t('完成趋势')));
          trendHead.appendChild(node('span', 'scope-subhead__hint', t('累计完成节奏；平段表示停滞')));
          trendBlock.appendChild(trendHead);
          trendBlock.appendChild(trend);
          chartSection.appendChild(trendBlock);
        }
      } else {
        // 无里程碑：图表模块隐藏，.empty 占 L2 槽（§6.8/§8.3）。
        chartSection.appendChild(node('p', 'empty-note scope-empty-card', t('还没有里程碑。创建里程碑和阶段后，这里会显示推进全貌。')));
      }
      page.appendChild(chartSection);
      // L3 关键指标行（D7 inline 非瓷贴）：置于里程碑列表之后（§6.2）。
      var stats = node('div', 'scope-stats');
      var visibleStagesCount = milestones.reduce(function (total, milestone) {
        return total + ((milestone.stages || []).filter(function (stage) { return !isPlaceholderStage(stage); }).length);
      }, 0);
      [
        [t('里程碑'), String((data.summary && data.summary.milestones) || 0)],
        [t('阶段'), String(visibleStagesCount)],
        [t('未归档任务'), String((data.summary && (data.summary.unarchived ?? data.summary.active)) || 0)],
        [t('已归档'), String((data.summary && data.summary.archived) || 0)],
      ].forEach(function (entry) {
        var stat = node('div', 'scope-stat');
        stat.appendChild(node('strong', '', entry[1]));
        stat.appendChild(node('span', '', entry[0]));
        stats.appendChild(stat);
      });
      page.appendChild(stats);
    } else if (kind === 'milestone') {
      titleText = currentMilestone.name;
      var milestoneHero = scopeHero({
        kindLabel: t('里程碑'),
        code: currentMilestone.code,
        title: titleText,
        badges: [orgBadge(nodeDisplayLabel(currentMilestone), statusTone(nodeDisplayState(currentMilestone))), chip(currentMilestone.code), orgBookkeepingChip(currentMilestone)].filter(Boolean),
        description: currentMilestone.description || null,
        progress: currentMilestone.progress,
        nodes: milestoneNodeRow(currentMilestone),
        remain: remainLine(currentMilestone),
      });
      page.appendChild(milestoneHero);
      // L2 模块①：结论卡（交付了什么/卡在哪/能否收口）＋脚（版本 chip 行/收口行/去拍板）。
      page.appendChild(milestoneConclusion(currentMilestone));
      var mDeps = dependencyLine(currentMilestone.dependsOn);
      if (mDeps) page.appendChild(mDeps);
      // L2 模块②：时间线（紧凑单轴 ≤4 节点＋展开；数据不足隐藏，§8.3）。
      var timeline = milestoneTimeline(currentMilestone);
      if (timeline) page.appendChild(timeline);

      var stages = (currentMilestone.stages || []).filter(function (stage) { return !isPlaceholderStage(stage); });
      var stagesSection = node('section', 'scope-section');
      stagesSection.appendChild(sectionHeading(t('阶段'), t('{n} 个', { n: stages.length }), t('里程碑按阶段推进，点击阶段查看所属任务')));
      if (stages.length) {
        var openStages = stages.filter(function (stage) { return nodeDisplayState(stage) !== 'done'; });
        var finishedStages = stages.filter(function (stage) { return nodeDisplayState(stage) === 'done'; });
        if (openStages.length) {
          var stageList = node('div', 'scope-stage-list');
          openStages.forEach(function (stage) { stageList.appendChild(stageRow(stage)); });
          stagesSection.appendChild(stageList);
        }
        if (finishedStages.length) {
          var doneFold = node('details', 'scope-done-stages');
          doneFold.dataset.foldKey = 'done-stages';
          var doneSummary = node('summary', 'scope-done-stages__summary');
          doneSummary.appendChild(node('span', '', t('已完成阶段')));
          doneSummary.appendChild(node('span', 'count-pill', String(finishedStages.length)));
          doneFold.appendChild(doneSummary);
          var doneList = node('div', 'scope-stage-list scope-stage-list--done');
          finishedStages.forEach(function (stage) { doneList.appendChild(doneStageRow(stage)); });
          doneFold.appendChild(doneList);
          stagesSection.appendChild(doneFold);
        }
      } else {
        stagesSection.appendChild(node('p', 'empty-note scope-empty-card', t('这个里程碑还没有阶段。')));
      }
      page.appendChild(stagesSection);

      var milestoneTasks = [];
      stages.forEach(function (stage) { milestoneTasks = milestoneTasks.concat(stage.tasks || []); });
      var mTasksSection = node('section', 'scope-section');
      mTasksSection.appendChild(sectionHeading(t('里程碑任务'), taskCountsLabel(currentMilestone.progress, milestoneTasks), t('点击任务打开只读任务详情')));
      mTasksSection.appendChild(taskCollection(milestoneTasks, t('这个里程碑还没有任务。')));
      page.appendChild(mTasksSection);
    } else {
      titleText = currentStage.name;
      var parentLink = node('a', 'meta-chip scope-parent-link', t('里程碑 · {name}', { name: currentMilestone.name }));
      parentLink.href = '#' + currentMilestone.target;
      parentLink.title = t('返回所属里程碑 {code}', { code: currentMilestone.code });
      var stageHero = scopeHero({
        kindLabel: t('阶段'),
        code: currentStage.code,
        title: titleText,
        badges: [orgBadge(nodeDisplayLabel(currentStage), statusTone(nodeDisplayState(currentStage))), parentLink, orgBookkeepingChip(currentStage)].filter(Boolean),
        description: currentStage.description || null,
        progress: currentStage.progress,
        remain: remainLine(currentStage),
      });
      page.appendChild(stageHero);
      // L2 模块①：结论叙事（还剩什么/做完了什么/卡在哪；全完成收口行入脚）。
      page.appendChild(stageConclusion(currentMilestone, currentStage));
      var sDeps = dependencyLine(currentStage.dependsOn);
      if (sDeps) page.appendChild(sDeps);

      var stageTasks = currentStage.tasks || [];
      var sTasksSection = node('section', 'scope-section');
      sTasksSection.appendChild(sectionHeading(t('阶段任务'), taskCountsLabel(currentStage.progress, stageTasks), t('点击任务打开只读任务详情')));
      sTasksSection.appendChild(taskCollection(stageTasks, t('这个阶段还没有任务。')));
      page.appendChild(sTasksSection);
      // L3：兄弟阶段列表（里程碑内全部阶段；当前高亮；空时隐藏，§8.3）。
      var siblings = siblingStageSection(currentMilestone, currentStage.code);
      if (siblings) page.appendChild(siblings);
    }

    activeDetail = null;
    activeScope = data;
    activeTaskId = null;
    pageRendered = true;
    scopeBox.appendChild(page);
    loading.hidden = true;
    errorBox.hidden = true;
    detailBox.hidden = true;
    scopeBox.hidden = false;
    document.title = (kind === 'overview' ? titleText + ' · ' + (project.name || '') : (kind === 'milestone' ? t('里程碑 · ') : t('阶段 · ')) + titleText) + ' — ptask';
    return data.target.target;
  }

  function render(data) {
    var project = data.project || {};
    var task = data.task || {};
    var rel = task.relations || {};
    // 切换任务先收起验收脚，再渲染结论卡：避免上一个任务的展开状态泄漏到新任务。
    if (activeTaskId !== task.id) acceptanceExpanded = false;
    var crumbs = [{ label: project.name || t('已登记项目'), target: 'overview', title: t('项目总览') }];
    if (rel.milestone && rel.milestone.code) {
      crumbs.push({ label: rel.milestone.name || rel.milestone.code, target: rel.milestone.code === 'default' ? 'M-default' : rel.milestone.code, title: t('里程碑') });
    }
    if (rel.stage && rel.stage.code) {
      crumbs.push({ label: rel.stage.name || rel.stage.code, target: rel.stage.code === 'default' ? 'S-default' : rel.stage.code, title: t('阶段') });
    }
    crumbs.push({ label: task.id || t('任务'), target: null, current: true });
    renderContextNav(project, crumbs, { lastWrite: { at: task.updatedAt || null } });
    activeScope = null;
    renderHero(task);
    renderConclusion(task);
    renderDecisionKey(task);
    renderNarrative(task);
    renderAttention(task);
    renderDetails(task);
    pageRendered = true;
    loading.hidden = true;
    errorBox.hidden = true;
    scopeBox.hidden = true;
    detailBox.hidden = false;
    document.title = task.id + ' · ' + task.title + ' — ptask';
    if (activeTaskId !== task.id) {
      if (activeTaskId !== null) {
        var openDetails = document.querySelectorAll('details');
        for (var detailIndex = 0; detailIndex < openDetails.length; detailIndex += 1) openDetails[detailIndex].open = false;
      }
      activeTaskId = task.id;
    }
    activeDetail = data;
    renderRelations(task);
    return data.task.id;
  }

  /* ---------------------------------------------------- 静默轮询（基线契约） */
  // 可见 3000ms／隐藏 10000ms；visibilitychange/online 立即补拉；
  // 指纹（updatedAt/状态集合/任务计数/分钟桶）变化才重渲染；不闪骨架、
  // 保留折叠 open 状态与滚动；错误时保留旧数据＋顶部追加错误卡。
  var POLL_VISIBLE = 3000;
  var POLL_HIDDEN = 10000;
  var pollTimer = null;
  var pollInFlight = false;
  var lastFingerprint = '';

  function schedulePoll(delay) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(pollOnce, delay);
  }

  function startPolling() {
    schedulePoll(document.hidden ? POLL_HIDDEN : POLL_VISIBLE);
  }

  // 指纹：任务页用 updatedAt/状态/计数集合；结构页用分支/节点状态与任务集合。
  // 分钟桶保证相对时间标签与新鲜度窗口随时间移动（无新写回也会刷新）。
  function fingerprintOf(payload, isTask) {
    if (isTask) {
      var task = payload.task || {};
      return JSON.stringify([
        task.id, task.status, task.workflowStatus, task.updatedAt, task.archived === true,
        (task.history || []).length, (task.pending || []).length, (task.decisions || []).length,
        task.doneVersionLabel || null, task.statusLabel || '',
        Math.floor(Date.now() / 60000),
      ]);
    }
    var nodeSignal = function (entry) {
      return [
        entry && entry.code, entry && entry.displayStatus,
        entry && entry.progress && entry.progress.done, entry && entry.progress && entry.progress.total,
        ((entry && entry.tasks) || []).map(function (task) { return [task.id, task.status, task.segment, task.archived === true, task.updatedAt]; }),
      ];
    };
    var milestones = payload.milestones || [];
    return JSON.stringify([
      payload.branch, (payload.repositories || []).length,
      milestones.map(function (milestone) { return [nodeSignal(milestone), (milestone.stages || []).map(nodeSignal)]; }),
      payload.summary,
      Math.floor(Date.now() / 60000),
    ]);
  }

  function captureFoldState() {
    var state = [];
    Array.prototype.forEach.call(document.querySelectorAll('details[data-fold-key]'), function (element) {
      state.push([element.getAttribute('data-fold-key'), element.open === true]);
    });
    return state;
  }

  function restoreFoldState(state) {
    state.forEach(function (entry) {
      var element = document.querySelector('details[data-fold-key="' + entry[0] + '"]');
      if (element) element.open = entry[1];
    });
  }

  // 轮询重渲染：不闪骨架、保留折叠 open 状态与滚动位置（scrollMemory 的页内等价物）。
  function rerenderSilent(payload, isTask) {
    var scrollY = typeof window.scrollY === 'number' ? window.scrollY : 0;
    var folds = captureFoldState();
    if (isTask) render(payload);
    else renderScope(payload);
    restoreFoldState(folds);
    if (typeof window.scrollTo === 'function') window.scrollTo(0, scrollY);
  }

  async function pollOnce() {
    if (pollInFlight) return;
    var parsed = parseLink();
    if (parsed.error) { schedulePoll(POLL_HIDDEN); return; }
    var isTask = parsed.kind === 'task';
    var routeKey = parsed.projectId + '|' + parsed.target;
    var url = isTask
      ? '/api/detail?id=' + encodeURIComponent(parsed.projectId) + '&task=' + encodeURIComponent(parsed.taskId)
      : '/api/structure?id=' + encodeURIComponent(parsed.projectId) + '&target=' + encodeURIComponent(parsed.target);
    pollInFlight = true;
    try {
      var response = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json', 'Accept-Language': String((navigator && navigator.language) || 'zh') } });
      var payload = null;
      try { payload = await response.json(); } catch (_) { payload = null; }
      var now = parseLink();
      // 导航已切换：新页面的 load() 负责渲染，本次轮询作废。
      if (now.error || now.projectId + '|' + now.target !== routeKey) return;
      if (!response.ok || !payload || payload.ok !== true) {
        var message = payload && payload.message ? payload.message : t('详情服务返回了无法识别的响应（HTTP {status}）。', { status: response.status });
        if (pageRendered) showStaleError(message);
        return;
      }
      var fingerprint = fingerprintOf(payload, isTask);
      if (fingerprint !== lastFingerprint || !pageRendered) {
        lastFingerprint = fingerprint;
        pageRendered = true;
        rerenderSilent(payload, isTask);
      }
      hideStaleError();
    } catch (_) {
      if (pageRendered) showStaleError(t('本机只读服务不可用'));
    } finally {
      pollInFlight = false;
      schedulePoll(document.hidden ? POLL_HIDDEN : POLL_VISIBLE);
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { clearTimeout(pollTimer); pollOnce(); }
    else schedulePoll(POLL_HIDDEN);
  });
  window.addEventListener('online', function () { clearTimeout(pollTimer); pollOnce(); });

  async function load() {
    var request = ++sequence;
    var intent = pendingIntent;
    pendingIntent = 'nav';
    activeDetail = null;
    activeScope = null;
    var parsed = parseLink();
    if (parsed.error) { showError(parsed.error[0], parsed.error[1], parsed.error[2]); return; }
    showLoading(parsed.kind);
    document.title = t('正在读取 — ptask');
    var isTask = parsed.kind === 'task';
    var url = isTask
      ? '/api/detail?id=' + encodeURIComponent(parsed.projectId) + '&task=' + encodeURIComponent(parsed.taskId)
      : '/api/structure?id=' + encodeURIComponent(parsed.projectId) + '&target=' + encodeURIComponent(parsed.target);
    try {
      var response = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json', 'Accept-Language': String((navigator && navigator.language) || 'zh') } });
      var payload = null;
      try { payload = await response.json(); } catch (_) { payload = null; }
      if (request !== sequence) return;
      if (!response.ok || !payload || payload.ok !== true) {
        var message = payload && payload.message ? payload.message : t('详情服务返回了无法识别的响应（HTTP {status}）。', { status: response.status });
        var error = serverError(payload || { message: message });
        showError(error[0], error[1], error[2]);
        startPolling();
        return;
      }
      // Commit the navigation trail before rendering so the contextual
      // 返回 / 前进 controls already reflect the page being shown.
      var target = isTask ? payload.task && payload.task.id : payload.target && payload.target.target;
      if (target) commitNavigation(target, intent);
      if (isTask) render(payload);
      else renderScope(payload);
      finishNavigationRestore();
      lastFingerprint = fingerprintOf(payload, isTask);
      startPolling();
    } catch (_) {
      if (request !== sequence) return;
      showError(t('无法连接详情服务'), t('没有收到本机详情服务的响应。服务可能已经停止，或端口已改变。'), t('请确认 ptask detail status，然后重新打开完整链接。'));
      startPolling();
    }
  }

  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button === 1 || event.button === 2 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var element = event.target;
    while (element && element.nodeType === 1) {
      if (element.tagName === 'A') {
        var href = element.getAttribute('href') || '';
        if (href.charAt(0) === '#') {
          if (href === '#' + currentTarget) {
            event.preventDefault();
            navigateTo(href.slice(1));
          } else {
            rememberScroll();
            navigating = true;
            pendingIntent = 'push';
          }
        }
        return;
      }
      element = element.parentNode;
    }
  });
  // Traversal moves the viewport before the new page has rendered. Freeze the
  // remembered positions during that window and restore them after rendering.
  window.addEventListener('popstate', function () {
    // Last chance to capture a scroll that happened just before Back/Forward.
    rememberScroll();
    navigating = true;
  });
  window.addEventListener('scroll', function () {
    if (!navigating) rememberScroll();
  }, { passive: true });
  window.addEventListener('hashchange', function () {
    navigating = true;
    load();
  });
  // 结论卡脚验收列表原地展开（L3）：按钮即时切换，不整页重渲染。
  var acceptanceToggle = byId('acceptance-toggle');
  if (acceptanceToggle) {
    acceptanceToggle.addEventListener('click', function () {
      acceptanceExpanded = !acceptanceExpanded;
      applyAcceptanceExpanded();
    });
  }
  // 错误卡重试：重新走完整 load()（重新解析链接、重拉数据、恢复骨架/内容）。
  var errorRetry = byId('error-retry');
  if (errorRetry) {
    errorRetry.addEventListener('click', function () { load(); });
  }
  applyStaticI18n();
  document.documentElement.lang = LANG === 'en' ? 'en' : 'zh-CN';
  load();
})();
