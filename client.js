/**
 * Browser half of `dsh-project-task`.
 *
 * Read-only view with two local surfaces:
 *   - 聚焦看板 / Focus board (default): recommends one task and at most two
 *     alternatives using task facts only; no command snippets or prompts.
 *   - 任务全景 / Task panorama (secondary): version → milestone → parent task →
 *     leaf task hierarchy. Only leaf tasks show a textual status; summaries
 *     show multi-segment progress bars in the shared status palette.
 * The legacy task board, filters, quick capture, mutation buttons, modal
 * editors and skill installer are gone. Writes belong to the Agent, not here.
 *
 * React.createElement only (no JSX), no dependencies, one inline stylesheet.
 */
window.__ModuleLoader__.load({
  id: 'dsh-project-task',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const BASE = '/api/dsh-project-task'
    /** Low-frequency task-mode watch: progress auto-open does not need real-time polling. */
    const PROGRESS_WATCH_POLL_MS = 4000
    /** Right-sidebar entry id; the docked tab body shares this id. */
    const PROGRESS_PANEL_ID = 'dsh-project-task-progress'
    /**
     * Browser-local memory of session ids that already spent their one
     * progress auto-open. The reveal is deliberately once-per-session-id and
     * survives GUI reloads: once it fired — even if the user closed the page
     * afterwards — only a manual click on the sidebar entry may open the
     * board again for that session id.
     */
    const AUTO_OPENED_SESSIONS_KEY = 'dsh-project-task-auto-opened-sessions-v1'
    const AUTO_OPENED_SESSIONS_LIMIT = 500

    function readAutoOpenedSessions() {
      try {
        const raw = typeof window !== 'undefined' && window.localStorage ? window.localStorage.getItem(AUTO_OPENED_SESSIONS_KEY) : null
        const parsed = raw ? JSON.parse(raw) : []
        if (!Array.isArray(parsed)) return new Set()
        return new Set(parsed.filter((id) => typeof id === 'string' && id.trim()).slice(-AUTO_OPENED_SESSIONS_LIMIT))
      } catch {
        return new Set()
      }
    }

    function rememberAutoOpenedSession(opened, sessionId) {
      opened.add(sessionId)
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(AUTO_OPENED_SESSIONS_KEY, JSON.stringify([...opened].slice(-AUTO_OPENED_SESSIONS_LIMIT)))
        }
      } catch {
        /* Best-effort memory: the in-memory set still gates this session. */
      }
    }

    /** Explain a 404 from the carrier: the route is missing, not the data. */
    function hostHalfHint() {
      const zh = typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '')
      return zh
        ? 'Host 半边未加载：/api/dsh-project-task 路由未注册（HTTP 404）。请重启 DSH，并确认插件行在 profile 的 dsh.profile.bundles 中、ui.enabled 未被关闭。'
        : 'Host half not loaded: the /api/dsh-project-task route is not registered (HTTP 404). Restart DSH, then check the plugin row in the profile bundles and that ui.enabled is not disabled.'
    }
    const PRIORITIES = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5']
    const STATUS_ZH = { open: '未开始', doing: '进行中', blocked: '受阻', done: '已完成', cancelled: '已取消' }
    const STATUS_EN = { open: 'Not started', doing: 'In progress', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' }
    const ACTION_ZH = {
      create: '新建', update: '修改', claim_batch: '批量认领', release: '释放',
      release_batch: '批量释放', done: '完成', block: '阻塞', unblock: '解除阻塞', reopen: '恢复',
      delete: '删除', purge: '彻底删除', import: '导入',
      auto_archive: '自动归档', reclaim_stale: '自动回收', start: '开工',
      dep_add: '加依赖', dep_remove: '去依赖', dependency_resolved: '依赖解锁',
      context_decision: '记录决策', context_progress: '更新进度', context_loop: '记录未关闭',
      context_loop_close: '关闭未关闭', res_add: '加资料', res_approve: '批准资料',
      res_supersede: '替换资料', pre_add: '加前置', pre_remove: '去前置', pre_confirm: '确认前置',
      cause_add: '记录因果', cause_remove: '移除因果',
    }
    const ACTION_EN = {
      create: 'created', update: 'updated', claim_batch: 'claimed batch', release: 'released',
      release_batch: 'released batch', done: 'completed', block: 'blocked', unblock: 'unblocked',
      reopen: 'reopened', delete: 'deleted', purge: 'purged',
      import: 'imported', auto_archive: 'auto-archived', reclaim_stale: 'reclaimed', start: 'started',
      dep_add: 'dependency added', dep_remove: 'dependency removed', dependency_resolved: 'dependency resolved',
      context_decision: 'decision logged', context_progress: 'progress updated', context_loop: 'open loop added',
      context_loop_close: 'open loop closed', res_add: 'resource added', res_approve: 'resource approved',
      res_supersede: 'resource superseded', pre_add: 'precondition added', pre_remove: 'precondition removed',
      pre_confirm: 'precondition confirmed', cause_add: 'cause added', cause_remove: 'cause removed',
    }
    /** Two read-only surfaces: the focus board and the panorama. The preferred one opens first. */
    const VIEW_FOCUS = 'focus'
    const VIEW_PANORAMA = 'panorama'
    const VIEW_MODES = [VIEW_FOCUS, VIEW_PANORAMA]
    /** One tone per task status; the same variables colour leaf pills and progress segments. */
    const STATUS_TONE = Object.freeze({ open: 'info', doing: 'debug', blocked: 'warn', done: 'success', cancelled: 'error' })
    const TONE_ORDER = ['info', 'debug', 'warn', 'success', 'error']
    const SEGMENT_ORDER = ['success', 'debug', 'warn', 'info', 'error']
    /** Task-list order: in progress > ready > blocked > completed > cancelled. */
    const STATUS_ORDER = ['doing', 'ready', 'blocked', 'done', 'cancelled']
    const ACTIVE_STATUSES = new Set(['doing', 'ready', 'blocked'])
    const STATUS_FILTERS = ['active', ...STATUS_ORDER, 'all']
    const SORT_MODES = ['priority', 'updated', 'created']
    /**
     * Browser-local display preferences, shared by the Tasks tab and the native
     * task settings page. They apply across projects and never touch task data.
     */
    const VIEW_PREFS_KEY = 'dsh-project-task-view-prefs-v1'
    const DEFAULT_PREFS = Object.freeze({ view: VIEW_FOCUS, status: 'active', owner: 'all', sort: 'priority' })
    const prefsListeners = new Set()

    function normalizeViewPrefs(parsed) {
      const value = parsed && typeof parsed === 'object' ? parsed : {}
      return {
        view: VIEW_MODES.includes(value.view) ? value.view : DEFAULT_PREFS.view,
        status: STATUS_FILTERS.includes(value.status) ? value.status : DEFAULT_PREFS.status,
        owner: typeof value.owner === 'string' && value.owner.trim() ? (['all', 'unassigned'].includes(value.owner) ? value.owner : value.owner.trim().toLowerCase()) : DEFAULT_PREFS.owner,
        sort: SORT_MODES.includes(value.sort) ? value.sort : DEFAULT_PREFS.sort,
      }
    }

    function readViewPrefs() {
      try {
        const raw = typeof window !== 'undefined' && window.localStorage ? window.localStorage.getItem(VIEW_PREFS_KEY) : null
        return normalizeViewPrefs(raw ? JSON.parse(raw) : {})
      } catch {
        return { ...DEFAULT_PREFS }
      }
    }

    function subscribeViewPrefs(listener) {
      prefsListeners.add(listener)
      return () => prefsListeners.delete(listener)
    }

    function saveViewPrefs(prefs) {
      const next = normalizeViewPrefs(prefs)
      try {
        if (typeof window !== 'undefined' && window.localStorage) window.localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify(next))
      } catch {
        /* Preference persistence is best-effort; the current session still works. */
      }
      for (const listener of [...prefsListeners]) {
        try {
          listener(next)
        } catch {
          /* One surface failing to refresh must not block another. */
        }
      }
      return next
    }

    /** Last project opened in the Tasks tab; helps Settings preselect it. */
    let activeTaskProject = null
    const taskRefreshListeners = new Set()
    function subscribeTaskRefresh(listener) {
      taskRefreshListeners.add(listener)
      return () => taskRefreshListeners.delete(listener)
    }
    function refreshTaskViews() {
      for (const listener of [...taskRefreshListeners]) {
        try { listener() } catch { /* another surface can still refresh */ }
      }
    }

    const DICT = {
      zh: {
        nav: '任务', title: '任务', loading: '读取任务 …', refresh: '刷新',
        priority: '优先级', status: '状态',
        tabBlocked: '被阻塞',
        done: '完成', block: '阻塞', unblock: '恢复', release: '释放', reopen: '恢复',
        detail: '详情', openDetail: '打开任务详情链接', detailUnavailable: '详情链接暂不可用', openInSession: '在会话中打开', save: '保存', close: '关闭',
        children: '子任务', parent: '父任务', history: '最近变更', notes: '备注',
        releaseMine: '释放我的',
        export: '导出', import: '导入', exportMd: '导出 Markdown', exportXlsx: '导出 Excel',
        exportHtml: '导出 HTML 汇报页',
        exportAll: '含归档', importHint: '支持 .md / .xlsx', needHolder: '先填写会话名（持有者）',
        viewReadOnly: '只读视图',
        viewReadOnlyHint: '这里只展示任务信息与建议，不修改任务。想做什么，直接告诉 Agent 即可。',
        focusTitle: '现在做什么',
        focusDoNext: '建议优先关注',
        focusContinue: '正在推进',
        focusReasonReady: '{priority} 优先 · 已满足开工条件',
        focusReasonDoing: '由你负责 · {priority} · 正在推进',
        focusNext: '其他可开始的任务',
        viewFocus: '聚焦看板',
        viewPanorama: '任务全景',
        projectOverview: '项目总览',
        overviewHint: '版本、里程碑与全部任务',
        openOverview: '打开项目总览',
        openMilestone: '打开里程碑详情',
        milestone: '里程碑',
        version: '版本',
        currentScope: '当前任务归属',
        overallProgress: '总体进度',
        panoSubtitle: '版本包含里程碑，里程碑包含任务。',
        panoMilestoneTasks: '里程碑内任务',
        panoOverall: '总体进度',
        progressTitle: '完成进度',
        statusFilterLabel: '状态',
        filterActive: '活跃',
        filterAll: '全部',
        ownerFilterLabel: '负责人',
        ownerAll: '全部',
        ownerUnassigned: '未指派',
        sortLabel: '排序',
        sortPriority: '状态 → 优先级',
        sortUpdated: '状态 → 最近更新',
        sortCreated: '状态 → 创建时间',
        prefsSavedHint: '筛选与排序偏好会自动保存，重新打开后继续使用。',
        settingsTitle: '插件设置',
        settingsSubtitle: '按功能分组配置任务、MCP、提示词与数据。',
        settingsGroupsLabel: '设置分组',
        settingsGroupTask: '任务',
        settingsGroupContent: '内容与索引',
        settingsGroupMcp: 'MCP 服务',
        settingsGroupData: '显示与数据',
        settingsViewSectionTitle: '任务视图',
        settingsViewLabel: '默认视图',
        settingsViewHint: '打开任务页时先展示的内容',
        settingsSortLabel: '任务全景排序',
        settingsSortHint: '同一状态内的任务顺序',
        settingsFoot: '视图与排序偏好仅保存在当前浏览器，对所有项目生效。',
        settingsAccountTitle: '身份',
        settingsProjectsLabel: '项目',
        settingsProjectPickerHint: '选择要配置用户名或导入、导出备份的项目',
        settingsGlobalLabel: '全局用户名',
        settingsGlobalHint: '没有设置项目用户名时使用；首次初始化默认取用户全局 Git 名称',
        settingsGlobalPlaceholder: '例如：张三',
        settingsProjectLabel: '项目用户名',
        settingsProjectHint: '优先于全局用户名；留空则使用全局用户名',
        settingsProjectPlaceholder: '留空以继承全局用户名',
        settingsSaveGlobal: '保存全局用户名',
        settingsSaveProject: '保存项目用户名',
        settingsSaved: '用户名已保存',
        settingsLoading: '读取设置…',
        settingsBackupTitle: '备份与恢复',
        settingsBackupHint: '导出只在下载时生成 JSON 备份，不写入项目文件；导入会用备份替换所选项目的任务、归档、组织和历史。',
        settingsExport: '导出备份',
        settingsImport: '导入备份',
        settingsExportDone: '备份已导出，项目 JSON 快照已刷新',
        settingsImportDone: '备份已导入，任务页正在刷新',
        settingsImportConfirm: '导入会替换所选项目的任务、归档、组织和历史，确定继续吗？',
        settingsNeedProject: '请先初始化并打开一个项目',
        settingsImporting: '正在导入…',
        settingsExporting: '正在导出…',
        settingsPromptTitle: '提示词',
        settingsPromptLabel: '版本说明生成提示词',
        settingsPromptHint: '用于版本文档与版本说明的写作标准。保存在本机插件配置，对所有项目生效；保存或恢复默认后立即生效（已打开的旧页面刷新后读取新内容）。',
        settingsPromptSourceDefault: '当前使用默认提示词',
        settingsPromptSourceCustom: '当前使用自定义提示词',
        settingsPromptStorage: '存储位置：~/.config/ptask/version-notes-prompt.json',
        settingsPromptSave: '保存提示词',
        settingsPromptSaving: '正在保存…',
        settingsPromptReset: '恢复默认',
        settingsPromptResetting: '正在恢复…',
        settingsPromptSaved: '提示词已保存，新内容立即生效',
        settingsPromptResetDone: '已恢复默认提示词并保存生效',
        settingsPromptEmpty: '提示词不能为空',
        settingsHotTitle: '活跃索引版本数',
        settingsHotLabel: '除当前激活版本外，热库额外保留最近活跃的版本数量 N',
        settingsHotHint: '热库只保留一个 SQLite 文件：当前激活版本 + N 个最近活跃版本 + 需求池。默认 3，可填 0–20；保存后立即按新范围重建活跃库，冷版本不建库、仍直接读文件。',
        settingsHotStorage: '存储位置：~/.config/ptask/hot-versions.json',
        settingsHotRange: '范围 0–20',
        settingsHotSave: '保存活跃范围',
        settingsHotSaving: '正在保存并重算…',
        settingsHotSaved: '活跃范围已保存，热库已按新 N 重算',
        settingsHotInvalid: '活跃索引版本数 N 必须是 0–20 之间的整数',
        settingsModeNeedProject: '请先初始化并打开一个项目',
        settingsModeNeedProfile: '请选择默认档位',
        settingsModeSaving: '正在保存…',
        settingsModeSave: '保存任务模式设置',
        settingsModeSaved: '任务模式设置已保存，下一次读取策略的负责人将立即采用',
        settingsModeTitle: '任务模式设置',
        settingsModeProfileLabel: '项目默认档位',
        settingsModeProfileHint: '决定任务模式负责人能自主决定什么、一次自主推进到哪里停',
        settingsModeProfileNone: '请选择档位（由你决定）',
        settingsModeCustomSuffix: '（自定义）',
        settingsLimitStopLabel: '推进到哪里停',
        settingsLimitStopHint: '一次自主推进的停止点',
        settingsLimitStopTask: '做完一个任务',
        settingsLimitStopMilestone: '做完一个里程碑',
        settingsLimitStopGoal: '到最终目标交付',
        settingsLimitAutoLabel: '边界后自动续跑',
        settingsLimitAutoHint: '到达任务/里程碑边界后汇报并继续；仅对用户已明确启动的持续目标有效。最终目标总会停止，不代替用户开工。',
        settingsLimitParallelLabel: '并行上限（单负责人）',
        settingsLimitAttemptsLabel: '同一问题最多尝试次数',
        settingsLimitAttemptsHint: '防止死循环重试',
        settingsPermissionsTitle: '权限配置（任务模式）',
        settingsPermissionsHint: '先请示＝到这一步停下等用户批准；先做后报＝可决定并执行，须写回并在检查点说明；自主处理＝在档位边界内自行判断。修改任一权限会保存为项目自定义档位，内置档位保持只读。',
        settingsPermissionAsk: '先请示',
        settingsPermissionNotify: '先做后报',
        settingsPermissionSelf: '自主处理',
        filteredEmptyTitle: '没有符合条件的任务',
        filteredEmptyHint: '调整状态颜色或负责人筛选即可查看其他任务。',
        panoMilestone: '里程碑',
        panoVersion: '版本',
        panoParent: '父任务',
        panoReady: '可开始',
        panoDoing: '进行中',
        panoBlocked: '受阻',
        panoDone: '已完成',
        panoCancelled: '已取消',
        panoEmptyTitle: '还没有任务',
        panoEmptyHint: '告诉 Agent 想做什么，任务会在这里按层级展开。',
        focusDoing: '进行中',
        focusReady: '可开始',
        focusBlocked: '已阻塞',
        focusEmptyTitle: '现在没有可推进的任务',
        focusEmptyQueue: '暂时没有可就绪的任务。可以先看看等待中的事项，或告诉 Agent 下一件想推进的小事。',
        focusEmptyFirst: '这里还没有任务',
        focusEmptyFirstHint: '想做什么，直接告诉 Agent 即可；这里只负责告诉你现在最该关注什么。',
        updatedPrefix: '更新',
        exportDone: '已开始下载',
        versionLabel: '版本', versionMissing: '未记录版本',
        versionPlanning: '规划中', versionActive: '进行中', versionReleased: '已发版', versionArchived: '已归档',
        doneVersionLabel: '完成版本',
        evidence: '验收证据', evidencePlaceholder: '可选：验证方式、命令或产物路径',
        /* v3 */
        version: '版本', group: '分组', milestone: '里程碑', inbox: '需求池',
        graphExpand: '展开全部', graphCollapse: '收起',
        sectionGoal: '目标', sectionProgress: '进度', sectionDecisions: '决策',
        sectionResources: '资料', sectionOpenLoops: '未关闭事项',
        sectionPreconditions: '前置条件', sectionBlocking: '受阻',
        sectionDependencies: '依赖', sectionContext: '任务上下文', sectionCauses: '因果',
        sectionCommits: '相关提交', noExtraInfo: '暂无上下文、依赖、前置、资料或因果记录',
        sectionRelations: '关联图谱', latest: '最新', blocked: '受阻', summary: '汇总', thisTask: '本任务', upstream: '上游', downstream: '下游', system: '系统', noRelations: '暂无父任务、子任务、依赖或前置条件',
        resDraft: '草稿', resApproved: '已批准', resSuperseded: '已替换',
        preTaskDone: '任务完成', preTagDone: '标签任务完成', preResourceApproved: '资料已批准',
        preCommitExists: '提交已存在', preManualConfirm: '人工确认',
        statusActive: '进行中', statusArchived: '已归档', statusPending: '待开始',
        statusSkipped: '已跳过', statusBlockedUpstream: '上游未完成',
        missingTask: '任务不存在', optional: '可选', archivedShort: '已归档',
        effectiveStatus: '实际状态',
        /* table / filters */
        needPerson: '请输入负责人名称',
        owner: '负责人', actorLabel: '操作人', actions: '操作', updatedTime: '更新时间',
        /* list view switch */
        treeToggleExpand: '展开', treeToggleCollapse: '收起', treeStatus: '状态', treeOwner: '负责人',
        /* people + archive */
        peoplePick: '已选 {n} 人',
        /* left-sidebar progress panel */
        progressEntry: '项目进度',
        dockError: '打不开项目进度页',
        sessionBadgeLabel: '项目任务：进行中 {doing} · 待办 {open} · 受阻 {blocked} · 已完成 {done}',
        /* MCP service settings */
        settingsMcpTitle: 'MCP 服务',
        settingsMcpHint: '保存只写入 mcp.json；MCP 服务会在后台读取、校验并应用，失败原因显示在运行状态里。',
        settingsMcpEnabled: '启用 MCP 服务',
        settingsMcpEnabledHint: '启用后随插件运行自动开启本地 HTTP；关闭后同时停止 HTTP，不影响任务页与新 CLI。',
        settingsMcpEnabledCheck: '启用',
        settingsMcpTransportLabel: 'DSH 自动注册传输',
        settingsMcpTransportHint: 'DSH 只注册一种传输，避免工具重复；外部宿主可直连本地 HTTP 或走 stdio。',
        settingsMcpTransportStdio: 'stdio（默认）',
        settingsMcpTransportHttp: 'streamable-http',
        settingsMcpHostLabel: '监听地址',
        settingsMcpHostHint: '默认 127.0.0.1；非回环地址必须同时允许远程并提供非空 token，否则服务拒绝启动。',
        settingsMcpPortLabel: '端口',
        settingsMcpPortHint: '1024–65535，默认 41740；被占用时自动回退并记录实际端口。',
        settingsMcpPathLabel: '路径',
        settingsMcpPathHint: '默认 /mcp。',
        settingsMcpRemoteLabel: '允许非回环监听',
        settingsMcpRemoteHint: '显式允许远程绑定；必须同时提供非空 token。',
        settingsMcpRemoteCheck: '允许',
        settingsMcpTokenLabel: 'Bearer token',
        settingsMcpTokenHint: 'token 不会回显在页面或日志中；留空表示保持现有值。',
        settingsMcpTokenKeep: '留空保持不变',
        settingsMcpTokenSetPlaceholder: '输入新 token',
        settingsMcpTokenSet: '已设置 token',
        settingsMcpTokenUnset: '未设置 token',
        settingsMcpTokenClear: '清除现有 token',
        settingsMcpSave: '保存 MCP 配置',
        settingsMcpSaving: '正在保存…',
        settingsMcpSaved: 'MCP 配置已保存，服务将在后台校验并应用；可刷新运行状态查看结果',
        settingsMcpRefresh: '刷新运行状态',
        settingsMcpRefreshing: '正在刷新…',
        settingsMcpLoading: '读取 MCP 配置…',
        settingsMcpRuntimeTitle: '运行状态',
        settingsMcpRuntimeSource: '状态来自 mcp-state.json',
        settingsMcpRuntimeStatusLabel: '当前状态',
        settingsMcpRuntimeRunning: '运行中',
        settingsMcpRuntimeStarting: '启动中',
        settingsMcpRuntimeStopped: '未运行',
        settingsMcpRuntimeDisabled: '已停用',
        settingsMcpRuntimeStale: '状态残留（进程已退出）',
        settingsMcpRuntimeError: '应用失败',
        settingsMcpRuntimeUrl: 'HTTP 地址',
        settingsMcpRuntimePid: 'PID',
        settingsMcpRuntimeUpdated: '状态更新于',
        settingsMcpConfigError: '当前 mcp.json 无法直接读取，保存将用表单内容重建',
        settingsMcpNoManager: '当前 DSH 缺少 mcpManager 服务，MCP 工具不会自动注册；任务页与新 CLI 仍可使用，请升级 DSH 或在外部宿主手动配置。',
        settingsMcpApplyError: '新配置未应用',
        settingsMcpStorage: '配置位置',
        settingsMcpStateStorage: '状态位置',
        settingsMcpSyncTitle: '配置复制与同步',
        settingsMcpSyncHint: '只复制配置和写入目标文件，不测试连接、不管理 MCP 运行时；同步会合并已有条目并保留其他配置。使用已保存的 mcp.json；修改监听地址或 token 后请先保存 MCP 配置。',
        settingsMcpSyncTransportLabel: '同步传输方式',
        settingsMcpSyncTransportHint: '决定复制片段和同步配置使用本地进程（stdio）还是 HTTP。',
        settingsMcpSyncStdio: 'stdio（本地进程）',
        settingsMcpSyncHttp: 'http（Streamable HTTP）',
        settingsMcpCopyLabel: '复制格式',
        settingsMcpCopyHint: '生成可直接粘贴到目标配置文件的片段，并标明格式；若已设置 token，片段会包含 Bearer token，请只粘贴到可信位置。',
        settingsMcpCopyAction: '复制配置',
        settingsMcpCopyBusy: '正在生成…',
        settingsMcpCopied: '已复制 {format} 配置片段',
        settingsMcpCopySecret: '（包含 Bearer token）',
        settingsMcpCopyUnsupported: '当前环境不支持剪贴板写入，请检查浏览器权限',
        settingsMcpSyncAgentsLabel: '外部 agent 目标',
        settingsMcpSyncAgentsHint: '勾选要同步的 agent，并确认每个 agent 的配置文件路径；支持多个目标一次写入。',
        settingsMcpSyncFileLabel: '配置文件',
        settingsMcpSyncExternalAction: '同步到所选 agent',
        settingsMcpSyncExternalBusy: '正在同步…',
        settingsMcpSyncNone: '请至少选择一个外部 agent',
        settingsMcpSynced: '已同步到 {count} 个外部 agent；已有配置已合并。',
        settingsMcpSyncDshTitle: '同步到 DSH agent',
        settingsMcpSyncDshHint: '使用 DSH 原生 mcp-manager 配置行写入当前 profile；若 DSH 已通过本插件自动注册 ptask，则不会重复写入。',
        settingsMcpSyncDshAction: '同步到 DSH agent',
        settingsMcpSyncDshBusy: '正在同步…',
        settingsMcpSyncDshAuto: 'DSH 已通过插件自动注册 ptask，无需重复写入',
        settingsMcpSyncDshPath: 'Profile patch',
        settingsMcpSyncDshUnavailable: '当前 DSH 缺少 mcpManager/configEditor，无法写入',
        settingsMcpSyncDshInserted: '已写入 DSH MCP 配置行（mcp-server-ptask）',
        settingsMcpSyncDshUpdated: '已更新 DSH MCP 配置行（mcp-server-ptask）',
        settingsMcpSyncDshAlready: 'DSH 已通过插件自动注册 ptask，未新增重复配置',
        settingsMcpSyncDshChecking: '正在检查 DSH 配置…',
        settingsMcpSyncDisabled: 'MCP 服务当前已禁用；复制仍可用，同步前请先启用并保存。',
      },
      en: {
        nav: 'Tasks', title: 'Tasks', loading: 'Loading tasks …', refresh: 'Refresh',
        priority: 'Priority', status: 'Status',
        tabBlocked: 'Blocked',
        done: 'Done', block: 'Block', unblock: 'Unblock', release: 'Release', reopen: 'Reopen',
        detail: 'Details', openDetail: 'Open task detail link', detailUnavailable: 'Detail link is temporarily unavailable', openInSession: 'Open in session', save: 'Save', close: 'Close',
        children: 'Children', parent: 'Parent', history: 'Recent changes', notes: 'Notes',
        releaseMine: 'Release mine',
        export: 'Export', import: 'Import', exportMd: 'Export Markdown', exportXlsx: 'Export Excel',
        exportHtml: 'Export HTML report',
        exportAll: 'with archive', importHint: 'Supports .md / .xlsx', needHolder: 'Enter a session name first',
        viewReadOnly: 'Read-only view',
        viewReadOnlyHint: 'This view only shows task information and suggestions; it never changes tasks. Just tell the Agent what you want to do.',
        focusTitle: 'What to do now',
        focusDoNext: 'Suggested focus',
        focusContinue: 'In progress',
        focusReasonReady: '{priority} first · ready for work',
        focusReasonDoing: 'Owned by you · {priority} · in progress',
        focusNext: 'Other ready tasks',
        viewFocus: 'Focus board',
        viewPanorama: 'Task panorama',
        projectOverview: 'Project overview',
        overviewHint: 'Versions, milestones and all tasks',
        openOverview: 'Open project overview',
        openMilestone: 'Open milestone details',
        milestone: 'Milestone',
        version: 'Version',
        currentScope: 'Current task belongs to',
        overallProgress: 'Overall progress',
        panoSubtitle: 'Versions contain milestones, and milestones contain tasks.',
        panoMilestoneTasks: 'Tasks in this milestone',
        panoOverall: 'Overall progress',
        progressTitle: 'Completion progress',
        statusFilterLabel: 'Status',
        filterActive: 'Active',
        filterAll: 'All',
        ownerFilterLabel: 'Owner',
        ownerAll: 'All',
        ownerUnassigned: 'Unassigned',
        sortLabel: 'Sort',
        sortPriority: 'Status → Priority',
        sortUpdated: 'Status → Recently updated',
        sortCreated: 'Status → Created',
        prefsSavedHint: 'Filters and sorting are saved automatically for your next visit.',
        settingsTitle: 'Plugin settings',
        settingsSubtitle: 'Configure tasks, MCP, prompts, and data by group.',
        settingsGroupsLabel: 'Settings groups',
        settingsGroupTask: 'Task',
        settingsGroupContent: 'Content & index',
        settingsGroupMcp: 'MCP service',
        settingsGroupData: 'Display & data',
        settingsViewSectionTitle: 'Task view',
        settingsViewLabel: 'Default view',
        settingsViewHint: 'What to show first when you open the Tasks tab',
        settingsSortLabel: 'Panorama order',
        settingsSortHint: 'Order of tasks within each status',
        settingsFoot: 'View and sort preferences are saved only in this browser and shared across projects.',
        settingsAccountTitle: 'Identity',
        settingsProjectsLabel: 'Project',
        settingsProjectPickerHint: 'Choose the project to configure usernames or import/export backups for',
        settingsGlobalLabel: 'Global username',
        settingsGlobalHint: 'Used when a project has no username; defaults to your global Git user.name at initialization',
        settingsGlobalPlaceholder: 'For example: Alex',
        settingsProjectLabel: 'Project username',
        settingsProjectHint: 'Overrides the global username; leave empty to inherit it',
        settingsProjectPlaceholder: 'Leave empty to inherit the global username',
        settingsSaveGlobal: 'Save global username',
        settingsSaveProject: 'Save project username',
        settingsSaved: 'Username saved',
        settingsLoading: 'Loading settings…',
        settingsBackupTitle: 'Backup & restore',
        settingsBackupHint: 'Export generates a downloadable JSON backup only and writes no project files. Import replaces the selected project’s tasks, archive, organization and history with that backup.',
        settingsExport: 'Export backup',
        settingsImport: 'Import backup',
        settingsExportDone: 'Backup exported and project JSON snapshots refreshed',
        settingsImportDone: 'Backup imported. Refreshing the task page.',
        settingsImportConfirm: 'Import will replace the selected project’s tasks, archive, organization and history. Continue?',
        settingsNeedProject: 'Initialize and open a project first',
        settingsImporting: 'Importing…',
        settingsExporting: 'Exporting…',
        settingsPromptTitle: 'Prompt',
        settingsPromptLabel: 'Version-notes generation prompt',
        settingsPromptHint: 'Writing standard for milestone version documents and version notes. Stored in local plugin settings for all projects; saving or restoring the default takes effect immediately (already-open pages pick it up on refresh).',
        settingsPromptSourceDefault: 'Using the default prompt',
        settingsPromptSourceCustom: 'Using a custom prompt',
        settingsPromptStorage: 'Stored at ~/.config/ptask/version-notes-prompt.json',
        settingsPromptSave: 'Save prompt',
        settingsPromptSaving: 'Saving…',
        settingsPromptReset: 'Restore default',
        settingsPromptResetting: 'Restoring…',
        settingsPromptSaved: 'Prompt saved; the new content is effective immediately',
        settingsPromptResetDone: 'Default prompt restored and saved',
        settingsPromptEmpty: 'The prompt cannot be empty',
        settingsHotTitle: 'Active index versions',
        settingsHotLabel: 'Extra recently active versions N kept hot besides the active version',
        settingsHotHint: 'The hot index is a single SQLite file holding the active version + N most recently active other versions + the demand pool. Default 3, range 0–20; saving rebuilds the hot scope immediately, while cold versions stay as plain Markdown.',
        settingsHotStorage: 'Stored at ~/.config/ptask/hot-versions.json',
        settingsHotRange: 'Range 0–20',
        settingsHotSave: 'Save hot scope',
        settingsHotSaving: 'Saving and rebuilding…',
        settingsHotSaved: 'Hot scope saved; the hot index was rebuilt for the new N',
        settingsHotInvalid: 'Active index version count N must be an integer between 0 and 20',
        settingsModeTitle: 'Task mode settings',
        settingsModeNeedProject: 'Open or initialize a project first',
        settingsModeNeedProfile: 'Choose a default gear',
        settingsModeSaving: 'Saving…',
        settingsModeSave: 'Save task mode settings',
        settingsModeSaved: 'Task mode settings saved; leaders read the new policy immediately',
        settingsModeProfileLabel: 'Project default gear',
        settingsModeProfileHint: 'Controls what the task-mode leader may decide and where an autonomous run stops',
        settingsModeProfileNone: 'Choose a gear (your decision)',
        settingsModeCustomSuffix: ' (custom)',
        settingsLimitStopLabel: 'Stop after',
        settingsLimitStopHint: 'Boundary of one autonomous run',
        settingsLimitStopTask: 'One task',
        settingsLimitStopMilestone: 'One milestone',
        settingsLimitStopGoal: 'Goal delivery',
        settingsLimitAutoLabel: 'Continue after a boundary',
        settingsLimitAutoHint: 'Report and continue at a task/milestone boundary; only inside an explicitly started sustained goal. The final goal always stops; never starts work for the user.',
        settingsLimitParallelLabel: 'Parallel limit (single leader)',
        settingsLimitAttemptsLabel: 'Attempts per problem',
        settingsLimitAttemptsHint: 'Prevents endless retries',
        settingsPermissionsTitle: 'Permissions (task mode)',
        settingsPermissionsHint: 'Ask first = stop for approval; Decide and report = act, write back and tell the user at the next checkpoint; Act autonomously = decide inside the gear boundary. Changing a permission saves a project custom gear; built-ins stay read-only.',
        settingsPermissionAsk: 'Ask first',
        settingsPermissionNotify: 'Decide and report',
        settingsPermissionSelf: 'Act autonomously',
        filteredEmptyTitle: 'No tasks match these filters',
        filteredEmptyHint: 'Adjust the status colour or owner filter to see other tasks.',
        panoMilestone: 'Milestone',
        panoVersion: 'Version',
        panoParent: 'Parent task',
        panoReady: 'Ready',
        panoDoing: 'In progress',
        panoBlocked: 'Blocked',
        panoDone: 'Done',
        panoCancelled: 'Cancelled',
        panoEmptyTitle: 'No tasks yet',
        panoEmptyHint: 'Tell the Agent what you want to do; tasks will appear here in their hierarchy.',
        focusDoing: 'In progress',
        focusReady: 'Ready',
        focusBlocked: 'Blocked',
        focusEmptyTitle: 'Nothing to move forward right now',
        focusEmptyQueue: 'No task is ready yet. Check what is waiting, or tell the Agent the next small thing to move forward.',
        focusEmptyFirst: 'No tasks here yet',
        focusEmptyFirstHint: 'Just tell the Agent what you want to do; this view only shows what deserves attention.',
        updatedPrefix: 'Updated',
        exportDone: 'Download started',
        versionLabel: 'Version', versionMissing: 'No version recorded',
        versionPlanning: 'Planning', versionActive: 'In progress', versionReleased: 'Released', versionArchived: 'Archived',
        doneVersionLabel: 'Completion version',
        evidence: 'Acceptance evidence', evidencePlaceholder: 'Optional: how it was verified',
        /* v3 */
        version: 'Version', group: 'Group', milestone: 'Milestone', inbox: 'Inbox',
        graphExpand: 'Expand all', graphCollapse: 'Collapse',
        sectionGoal: 'Goal', sectionProgress: 'Progress', sectionDecisions: 'Decisions',
        sectionResources: 'Resources', sectionOpenLoops: 'Open loops',
        sectionPreconditions: 'Preconditions', sectionBlocking: 'Blocked by',
        sectionDependencies: 'Dependencies', sectionContext: 'Context', sectionCauses: 'Causes',
        sectionCommits: 'Related commits', noExtraInfo: 'No context, dependencies, preconditions, resources or causes',
        sectionRelations: 'Relations', latest: 'Latest', blocked: 'Blocked', summary: 'Summary', thisTask: 'Current task', upstream: 'Upstream', downstream: 'Downstream', system: 'System', noRelations: 'No parent, child, dependency or precondition',
        resDraft: 'draft', resApproved: 'approved', resSuperseded: 'superseded',
        preTaskDone: 'task done', preTagDone: 'tag done', preResourceApproved: 'resource approved',
        preCommitExists: 'commit exists', preManualConfirm: 'manual confirm',
        statusActive: 'Active', statusArchived: 'Archived', statusPending: 'Pending',
        statusSkipped: 'Skipped', statusBlockedUpstream: 'Blocked by upstream',
        missingTask: 'Missing task', optional: 'optional', archivedShort: 'archived',
        effectiveStatus: 'effective',
        /* table / filters */
        needPerson: 'Enter an owner name',
        owner: 'Owner', actorLabel: 'Actor', actions: 'Actions', updatedTime: 'Updated',
        /* list view switch */
        treeToggleExpand: 'Expand', treeToggleCollapse: 'Collapse', treeStatus: 'Status', treeOwner: 'Owner',
        /* people + archive */
        peoplePick: '{n} selected',
        /* left-sidebar progress panel */
        progressEntry: 'Project Progress',
        dockError: 'Cannot open the project progress page',
        sessionBadgeLabel: 'Project tasks: {doing} in progress · {open} to do · {blocked} blocked · {done} done',
        /* MCP service settings */
        settingsMcpTitle: 'MCP service',
        settingsMcpHint: 'Saving only writes mcp.json; the MCP service reads, validates and applies it in the background. Failures appear in runtime status.',
        settingsMcpEnabled: 'Enable MCP service',
        settingsMcpEnabledHint: 'When enabled, the local HTTP endpoint starts with the plugin and stops when disabled. The Tasks page and new CLI are unaffected.',
        settingsMcpEnabledCheck: 'Enabled',
        settingsMcpTransportLabel: 'DSH auto-registration transport',
        settingsMcpTransportHint: 'DSH registers one transport to avoid duplicate tools; external hosts can use local HTTP or stdio.',
        settingsMcpTransportStdio: 'stdio (default)',
        settingsMcpTransportHttp: 'streamable-http',
        settingsMcpHostLabel: 'Listen host',
        settingsMcpHostHint: 'Defaults to 127.0.0.1. A non-loopback host requires remote access enabled and a non-empty token, or the service refuses to start.',
        settingsMcpPortLabel: 'Port',
        settingsMcpPortHint: '1024–65535, default 41740; falls back automatically when occupied and records the actual port.',
        settingsMcpPathLabel: 'Path',
        settingsMcpPathHint: 'Defaults to /mcp.',
        settingsMcpRemoteLabel: 'Allow non-loopback listen',
        settingsMcpRemoteHint: 'Explicitly allows remote binding; requires a non-empty token.',
        settingsMcpRemoteCheck: 'Allow',
        settingsMcpTokenLabel: 'Bearer token',
        settingsMcpTokenHint: 'The token is never echoed on the page or in logs; leave blank to keep the current value.',
        settingsMcpTokenKeep: 'Leave blank to keep',
        settingsMcpTokenSetPlaceholder: 'Enter a new token',
        settingsMcpTokenSet: 'Token set',
        settingsMcpTokenUnset: 'No token',
        settingsMcpTokenClear: 'Clear existing token',
        settingsMcpSave: 'Save MCP config',
        settingsMcpSaving: 'Saving…',
        settingsMcpSaved: 'MCP config saved; the service will validate and apply it in the background. Refresh runtime status for the result.',
        settingsMcpRefresh: 'Refresh status',
        settingsMcpRefreshing: 'Refreshing…',
        settingsMcpLoading: 'Loading MCP config…',
        settingsMcpRuntimeTitle: 'Runtime status',
        settingsMcpRuntimeSource: 'Status comes from mcp-state.json',
        settingsMcpRuntimeStatusLabel: 'Current state',
        settingsMcpRuntimeRunning: 'Running',
        settingsMcpRuntimeStarting: 'Starting',
        settingsMcpRuntimeStopped: 'Not running',
        settingsMcpRuntimeDisabled: 'Disabled',
        settingsMcpRuntimeStale: 'Stale state (process exited)',
        settingsMcpRuntimeError: 'Apply failed',
        settingsMcpRuntimeUrl: 'HTTP URL',
        settingsMcpRuntimePid: 'PID',
        settingsMcpRuntimeUpdated: 'Status updated',
        settingsMcpConfigError: 'The current mcp.json cannot be read; saving rebuilds it from this form',
        settingsMcpNoManager: 'This DSH lacks the mcpManager service, so MCP tools are not auto-registered. The Tasks page and new CLI still work; upgrade DSH or configure an external host manually.',
        settingsMcpApplyError: 'New config was not applied',
        settingsMcpStorage: 'Config file',
        settingsMcpStateStorage: 'State file',
        settingsMcpSyncTitle: 'Copy & sync',
        settingsMcpSyncHint: 'Only copies config and writes target files; it does not test connections or manage the MCP runtime. Sync merges existing entries and preserves other settings. It uses the saved mcp.json; save MCP config after changing the host or token.',
        settingsMcpSyncTransportLabel: 'Sync transport',
        settingsMcpSyncTransportHint: 'Chooses whether copied snippets and synced configs use a local process (stdio) or HTTP.',
        settingsMcpSyncStdio: 'stdio (local process)',
        settingsMcpSyncHttp: 'http (Streamable HTTP)',
        settingsMcpCopyLabel: 'Copy format',
        settingsMcpCopyHint: 'Generates a paste-ready snippet for the target file and names its format. If a token is set, the snippet includes the Bearer token; paste only into trusted locations.',
        settingsMcpCopyAction: 'Copy config',
        settingsMcpCopyBusy: 'Generating…',
        settingsMcpCopied: 'Copied {format} config snippet',
        settingsMcpCopySecret: '(includes Bearer token)',
        settingsMcpCopyUnsupported: 'Clipboard write is unavailable; check browser permissions',
        settingsMcpSyncAgentsLabel: 'External agent targets',
        settingsMcpSyncAgentsHint: 'Pick the agents to sync and confirm each agent config path; multiple targets are written in one go.',
        settingsMcpSyncFileLabel: 'Config file',
        settingsMcpSyncExternalAction: 'Sync to selected agents',
        settingsMcpSyncExternalBusy: 'Syncing…',
        settingsMcpSyncNone: 'Select at least one external agent',
        settingsMcpSynced: 'Synced {count} external agent(s); existing config was merged.',
        settingsMcpSyncDshTitle: 'Sync to DSH agent',
        settingsMcpSyncDshHint: 'Writes a DSH-native mcp-manager row into the current profile. If DSH already has ptask through this plugin auto-registration, no duplicate row is added.',
        settingsMcpSyncDshAction: 'Sync to DSH agent',
        settingsMcpSyncDshBusy: 'Syncing…',
        settingsMcpSyncDshAuto: 'DSH already has ptask through plugin auto-registration; no duplicate write is needed',
        settingsMcpSyncDshPath: 'Profile patch',
        settingsMcpSyncDshUnavailable: 'This DSH lacks mcpManager/configEditor; cannot write',
        settingsMcpSyncDshInserted: 'Added the DSH MCP row (mcp-server-ptask)',
        settingsMcpSyncDshUpdated: 'Updated the DSH MCP row (mcp-server-ptask)',
        settingsMcpSyncDshAlready: 'DSH already has ptask through plugin auto-registration; no duplicate row was added',
        settingsMcpSyncDshChecking: 'Checking DSH config…',
        settingsMcpSyncDisabled: 'MCP service is disabled; copy still works, but enable and save it before syncing.',
      },
    }

    async function call(subpath, init) {
      const headers = Object.assign({}, init && init.headers)
      headers['x-dsh-project-task-client'] = '1'
      const response = await window.fetch(BASE + subpath, Object.assign({}, init, { headers }))
      let payload = null
      try {
        payload = await response.json()
      } catch {
        /* non-JSON */
      }
      if (!response.ok) {
        const message = payload && payload.message
        if (response.status === 404 && !message) throw new Error(hostHalfHint())
        if (response.status === 404) throw new Error(`${message}；插件 Host/Client 版本可能不一致，重启 DSH 或统一版本`)
        throw new Error(message || 'HTTP ' + response.status)
      }
      if (payload && payload.ok === false) throw new Error(payload.message || '操作失败')
      return payload
    }

    /** Copy text through the Clipboard API, with a legacy textarea fallback. */
    async function writeClipboard(text) {
      try {
        const clipboard = window.navigator && window.navigator.clipboard
        if (clipboard && typeof clipboard.writeText === 'function') {
          await clipboard.writeText(text)
          return true
        }
      } catch {
        /* fall back to execCommand below */
      }
      try {
        const doc = window.document
        if (!doc || !doc.body || typeof doc.createElement !== 'function' || typeof doc.execCommand !== 'function') return false
        const area = doc.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.left = '-9999px'
        doc.body.appendChild(area)
        area.select()
        const copied = doc.execCommand('copy')
        doc.body.removeChild(area)
        return copied === true
      } catch {
        return false
      }
    }

    /** Order by `order`, then code; `lastCode` is pinned to the end. */
    function compareNodes(left, right, lastCode) {
      const leftLast = Boolean(lastCode) && left.code === lastCode
      const rightLast = Boolean(lastCode) && right.code === lastCode
      if (leftLast !== rightLast) return leftLast ? 1 : -1
      const leftOrder = Number.isFinite(Number(left.order)) ? Number(left.order) : 0
      const rightOrder = Number.isFinite(Number(right.order)) ? Number(right.order) : 0
      if (leftOrder !== rightOrder) return leftOrder - rightOrder
      return String(left.code || '').localeCompare(String(right.code || ''))
    }

    function sortNodes(nodes, lastCode) {
      return [...nodes].sort((left, right) => compareNodes(left, right, lastCode))
    }

    function priorityRankOf(priority) {
      const index = PRIORITIES.indexOf(priority)
      return index === -1 ? PRIORITIES.length : index
    }

    function progressText(progress) {
      if (!progress) return ''
      const done = Number(progress.done)
      const total = Number(progress.total)
      if (!Number.isFinite(total) || total <= 0) return ''
      return `${Number.isFinite(done) ? done : 0}/${total}`
    }

    function paramsText(params) {
      if (!params || typeof params !== 'object') return ''
      const parts = Object.entries(params)
        .filter(([, value]) => value !== null && value !== undefined && value !== '')
        .map(([key, value]) => `${key}=${String(value)}`)
      return parts.length ? ` · ${parts.join(' ')}` : ''
    }

    function shortTime(value) {
      if (!value) return '—'
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = (number) => String(number).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function taskVersion(task) {
      if (!task) return ''
      return String(task.doneVersion || task.version || '').trim()
    }

    function taskEvidence(task) {
      if (!task) return ''
      return String(task.doneEvidence || task.evidence || '').trim()
    }

    const CSS = [
      '.dsh-project-task{--dpt-tone-success:#3fb950;--dpt-tone-debug:#a371f7;--dpt-tone-warn:#d29922;--dpt-tone-error:#f85149;--dpt-tone-info:#58a6ff;box-sizing:border-box;height:100%;min-height:0;overflow:auto;padding:14px 18px 32px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.4}',
      '.dpt-tone--success{--tone:var(--dpt-tone-success)}',
      '.dpt-tone--debug{--tone:var(--dpt-tone-debug)}',
      '.dpt-tone--warn{--tone:var(--dpt-tone-warn)}',
      '.dpt-tone--error{--tone:var(--dpt-tone-error)}',
      '.dpt-tone--info{--tone:var(--dpt-tone-info)}',
      '.dsh-project-task *{box-sizing:border-box}',
      '.dpt-inner{max-width:1400px;margin:0 auto}',
      '.dpt-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:6px}',
      '.dpt-title{margin:0;font-size:16px;font-weight:650;letter-spacing:-0.01em}',
      '.dpt-sub{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:11px;word-break:break-all}',
      '.dpt-actions{display:flex;align-items:center;gap:5px;flex-wrap:wrap}',
      '.dpt-btn{height:24px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}',
      '.dpt-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}',
      '.dpt-btn:disabled{opacity:.45;cursor:default}',
      '.dpt-focus{display:flex;flex-direction:column;gap:8px}',
      '.dpt-focus-top{display:flex;align-items:flex-end;justify-content:space-between;gap:8px;flex-wrap:wrap}',
      '.dpt-focus-title{margin:0;font-size:15px;font-weight:650;letter-spacing:-0.01em}',
      '.dpt-focus-hint{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.dpt-focus-stats{display:flex;align-items:center;gap:5px;flex-wrap:wrap}',
      '.dpt-focus-stat{padding:2px 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dpt-focus-card{padding:12px 14px;border:1px solid var(--dsw-alias-border-l1);border-left:3px solid var(--dsw-alias-brand-primary);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-focus-primary{display:flex;flex-direction:column;gap:6px}',
      '.dpt-focus-session-row{display:flex;justify-content:flex-end}',
      '.dpt-focus-session-btn{height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;font-weight:550;cursor:pointer;white-space:nowrap}',
      '.dpt-focus-session-btn:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-focus-session-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dpt-focus-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-secondary)}',
      '.dpt-focus-kicker{color:var(--dsw-alias-brand-primary);font-weight:650}',
      '.dpt-focus-task-title{margin:5px 0 0;font-size:16px;line-height:1.35;font-weight:650}',
      '.dpt-focus-desc{margin:5px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55;white-space:pre-wrap}',
      '.dpt-focus-primary-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:9px}',
      '.dpt-focus-empty{padding:16px 14px;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.dpt-focus-empty strong{display:block;margin-bottom:3px;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:650}',
      '.dpt-focus-next{display:flex;flex-direction:column;gap:3px}',
      '.dpt-focus-next-head{margin-bottom:1px;color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:600}',
      '.dpt-focus-next-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:5px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);cursor:pointer}',
      '.dpt-focus-next-row:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-focus-next-title{flex:1;min-width:160px;font-size:12px;font-weight:550}',
      '.dpt-focus-guide{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 9px;border:1px dashed var(--dsw-alias-border-l1);border-radius:7px;color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.dpt-focus-readonly{flex:1;min-width:220px}',
      '.dpt-nav{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-nav-btn{height:24px;padding:0 10px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;font-weight:550;cursor:pointer;white-space:nowrap}',
      '.dpt-nav-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-nav-btn--on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l2);font-weight:700}',
      '.dpt-panorama{display:flex;flex-direction:column;gap:6px;margin-top:2px}',
      '.dpt-pano-hero{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-pano-title{margin:0;font-size:15px;font-weight:680;letter-spacing:-0.01em}',
      '.dpt-pano-sub{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:11px}',
      '.dpt-pano-overall{flex:1 1 220px;max-width:340px;min-width:200px}',
      '.dpt-pano-overview-meta{display:flex;align-items:baseline;justify-content:space-between;gap:6px;margin-bottom:3px;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dpt-pano-overview-value{font-size:12px;font-weight:700;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}',
      '.dpt-progress-track{display:flex;align-items:stretch;width:100%;height:5px;border-radius:999px;overflow:hidden;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-progress-track--lg{height:8px}',
      '.dpt-progress-seg{display:block;height:100%;min-width:0;background:var(--tone)}',
      '.dpt-progress-seg+.dpt-progress-seg{box-shadow:inset 1px 0 0 color-mix(in srgb,var(--dsw-alias-bg-base) 65%,transparent)}',
      '.dpt-pano-toolbar{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;padding:4px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-status-filter{display:flex;align-items:center;gap:3px;flex-wrap:wrap}',
      '.dpt-status-filter-label{padding-right:2px;color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}',
      '.dpt-status-btn{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;font-weight:550;cursor:pointer;white-space:nowrap}',
      '.dpt-status-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dpt-status-btn--on{color:var(--tone,var(--dsw-alias-label-primary));border-color:color-mix(in srgb,var(--tone,var(--dsw-alias-border-l2)) 50%,transparent);background:color-mix(in srgb,var(--tone,var(--dsw-alias-bg-layer-2)) 14%,transparent);font-weight:700}',
      '.dpt-status-btn--neutral{--tone:var(--dsw-alias-label-secondary)}',
      '.dpt-status-btn-dot{width:6px;height:6px;flex:none;border-radius:50%;background:var(--tone)}',
      '.dpt-pano-list{display:flex;flex-direction:column;gap:10px}',
      '.dpt-pano-milestone{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}',
      '.dpt-pano-milestone-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 11px;background:transparent;cursor:default;border-bottom:1px solid transparent}',
      '.dpt-pano-milestone--open .dpt-pano-milestone-head{border-bottom-color:var(--dsw-alias-border-l1)}',
      '.dpt-pano-milestone-head:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-pano-milestone-name{font-size:13.5px;font-weight:720;letter-spacing:-0.01em;line-height:1.35}',
      '.dpt-pano-kind{flex:none;padding:0 6px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:650;line-height:18px}',
      '.dpt-pano-kind--version{border-color:color-mix(in srgb,var(--dpt-tone-info) 30%,var(--dsw-alias-border-l1));color:var(--dpt-tone-info);background:color-mix(in srgb,var(--dpt-tone-info) 8%,transparent)}',
      '.dpt-pano-progress{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex:1 1 160px;min-width:130px;max-width:300px;margin-left:auto}',
      '.dpt-pano-progress .dpt-progress-track{flex:1;min-width:76px}',
      '.dpt-pano-progress-value{flex:none;min-width:34px;text-align:right;color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums}',
      '.dpt-pano-body{display:flex;flex-direction:column;gap:8px;padding:8px 9px 9px}',
      '.dpt-pano-versionbox{margin:0;padding:0;border:1px solid color-mix(in srgb,var(--dpt-tone-info) 26%,var(--dsw-alias-border-l1));border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}',
      '.dpt-pano-versionbox--active{border-color:color-mix(in srgb,var(--dpt-tone-info) 55%,var(--dsw-alias-border-l1))}',
      '.dpt-pano-versionbox-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 8px;background:color-mix(in srgb,var(--dpt-tone-info) 7%,var(--dsw-alias-bg-layer-1));cursor:default}',
      '.dpt-pano-versionbox-head:hover{background:color-mix(in srgb,var(--dpt-tone-info) 11%,var(--dsw-alias-bg-layer-1))}',
      '.dpt-pano-versionbox-name{font-size:13px;font-weight:700;line-height:1.35;color:var(--dsw-alias-label-primary)}',
      '.dpt-pano-versionbox-status{flex:none;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:10.5px;font-weight:650;line-height:1.5;white-space:nowrap}',
      '.dpt-pano-versionbox--active .dpt-pano-versionbox-status{color:var(--dpt-tone-info);border-color:color-mix(in srgb,var(--dpt-tone-info) 40%,var(--dsw-alias-border-l1))}',
      '.dpt-pano-versionbox-body{padding:8px 10px 10px;border-top:1px solid color-mix(in srgb,var(--dpt-tone-info) 20%,var(--dsw-alias-border-l1))}',
      '.dpt-pano-caption{display:flex;align-items:center;gap:5px;margin:0 0 6px 1px;color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:650;letter-spacing:.02em}',
      '.dpt-pano-tasks{display:flex;flex-direction:column;gap:3px;margin:0;padding-left:11px;border-left:1px solid color-mix(in srgb,var(--dpt-tone-info) 30%,var(--dsw-alias-border-l1))}',
      '.dpt-pano-task-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-height:27px;padding:3px 7px;border:1px solid transparent;border-left:2px solid var(--tone,var(--dsw-alias-border-l1));border-radius:5px;background:color-mix(in srgb,var(--tone,var(--dsw-alias-bg-layer-1)) 5%,var(--dsw-alias-bg-layer-1));cursor:pointer}',
      '.dpt-pano-task-row:hover{border-color:var(--dsw-alias-border-l2);border-left-color:var(--tone,var(--dsw-alias-border-l2));background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-pano-task-row--parent{--tone:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-pano-caret{width:16px;height:17px;flex:none;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:10px;line-height:17px;cursor:pointer}',
      '.dpt-pano-caret:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dpt-pano-id{padding:0 4px;border:1px solid var(--dsw-alias-border-l1);border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:16px;white-space:nowrap}',
      '.dpt-pano-task-title{flex:1;min-width:150px;font-size:11.5px;font-weight:560;line-height:1.35;word-break:break-word}',
      '.dpt-pano-task-row--done .dpt-pano-task-title{color:var(--dsw-alias-label-secondary)}',
      '.dpt-pano-task-row--parent .dpt-pano-task-title{font-weight:650}',
      '.dpt-pano-meta{display:inline-flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:11px}',
      '.dpt-pano-owner{max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dpt-pano-time{font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.dpt-pano-version{padding:0 4px;border:1px solid var(--dsw-alias-border-l1);border-radius:4px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap}',
      '.dpt-pano-status{display:inline-flex;align-items:center;gap:4px;flex:none;height:20px;padding:0 7px;border:1px solid color-mix(in srgb,var(--tone) 42%,transparent);border-radius:999px;background:color-mix(in srgb,var(--tone) 12%,transparent);color:var(--tone);font-size:11px;font-weight:650;white-space:nowrap}',
      '.dpt-pano-status-dot{width:5px;height:5px;flex:none;border-radius:50%;background:var(--tone)}',
      '.dpt-pano-children{display:flex;flex-direction:column;gap:3px;margin:1px 0 1px 12px;padding-left:8px;border-left:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-pano-empty{padding:20px 14px;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);text-align:center;color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.dpt-pano-empty strong{display:block;margin-bottom:2px;color:var(--dsw-alias-label-primary);font-size:13px}',
      '.dpt-task{cursor:pointer}',
      '.dpt-task:hover td{background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:16px;padding:0 5px;border:1px solid var(--dsw-alias-border-l1);border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;letter-spacing:0}',
      '.dpt-badge{font-size:11px;line-height:16px;padding:0 5px;border-radius:4px;border:1px solid currentColor;white-space:nowrap}',
      '.dpt-badge--P0{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);font-weight:700}',
      '.dpt-badge--P1{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 13%, transparent);font-weight:600}',
      '.dpt-badge--P2{color:var(--dsw-alias-brand-primary)}',
      '.dpt-badge--P3{color:var(--dsw-alias-label-secondary)}',
      '.dpt-badge--P4,.dpt-badge--P5{color:var(--dsw-alias-state-idle-primary)}',
      '.dpt-badge--doing,.dpt-badge--blocked,.dpt-badge--done,.dpt-badge--cancelled{font-weight:500}',
      '.dpt-badge--blocked{color:var(--dsw-alias-state-warn-primary);border-color:currentColor}',
      '.dpt-badge--done{color:var(--dsw-alias-state-success-primary);border-color:currentColor}',
      '.dpt-badge--active{color:var(--dsw-alias-brand-primary);border-color:currentColor}',
      '.dpt-badge--archived{color:var(--dsw-alias-label-secondary);border-color:currentColor}',
      '.dpt-badge--pending{color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l1)}',
      '.dpt-badge--skipped{color:var(--dsw-alias-state-idle-primary);border-color:currentColor}',
      '.dpt-alert,.dpt-notice{margin:0 0 10px;padding:7px 11px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);font-size:12px;white-space:pre-wrap}',
      '.dpt-alert{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)}',
      '.dpt-notice--ok{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}',
      '.dpt-notice--err{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.dpt-empty{padding:32px 0;text-align:center;color:var(--dsw-alias-label-secondary);border:1px dashed var(--dsw-alias-border-l1);border-radius:8px}',
      '.dpt-menu{position:relative;display:inline-block}',
      '.dpt-menu-panel{position:absolute;top:30px;right:0;z-index:45;min-width:180px;padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-overlay);box-shadow:0 8px 24px var(--dsw-alias-border-l2)}',
      '.dpt-menu-panel button{display:block;width:100%;padding:6px 9px;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;white-space:nowrap}',
      '.dpt-menu-panel button:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-dt-ico{width:13px;height:13px;flex:none}',
      '.dpt-settings{box-sizing:border-box;display:flex;flex-direction:column;gap:16px;padding:2px 0 24px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}',
      '.dpt-settings *{box-sizing:border-box}',
      '.dpt-settings-head{display:flex;flex-direction:column;gap:3px}',
      '.dpt-settings-title{margin:0;font-size:16px;font-weight:650;letter-spacing:-.01em}',
      '.dpt-settings-sub{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.dpt-settings-tabs{display:flex;flex-wrap:wrap;gap:4px;align-self:flex-start;max-width:100%;padding:3px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-settings-tab{display:inline-flex;align-items:center;height:30px;padding:0 12px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}',
      '.dpt-settings-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-settings-tab--on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l2);font-weight:650;box-shadow:0 1px 2px color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent)}',
      '.dpt-settings-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dpt-settings [hidden]{display:none!important}',
      '.dpt-settings-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}',
      '.dpt-settings-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:14px 16px;flex-wrap:wrap}',
      '.dpt-settings-row+.dpt-settings-row{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-settings-copy{flex:1 1 180px;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.dpt-settings-label{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dpt-settings-hint{font-size:11.5px;color:var(--dsw-alias-label-secondary)}',
      '.dpt-settings-control{display:inline-flex;align-items:center;gap:2px;max-width:100%;padding:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);flex-wrap:wrap}',
      '.dpt-settings-option{height:28px;padding:0 11px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:550;cursor:pointer;white-space:nowrap}',
      '.dpt-settings-option:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-settings-option--on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l2);font-weight:650;box-shadow:0 1px 2px color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent)}',
      '.dpt-settings-option:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dpt-settings-foot{margin:0;padding:0 2px;color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.dpt-settings-section{display:flex;flex-direction:column;gap:7px}',
      '.dpt-settings-section-title{margin:0;padding:0 2px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:650;letter-spacing:.02em}',
      '.dpt-mode-card{padding:4px 12px}',
      '.dpt-mode-primary{padding:10px 4px}',
      '.dpt-settings-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px 14px;align-items:end;padding:10px 4px 12px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-settings-field{display:flex;flex-direction:column;gap:5px;min-width:0}',
      '.dpt-settings-field .dpt-settings-select,.dpt-settings-field .dpt-settings-input{width:100%;min-width:0}',
      '.dpt-settings-check{flex-direction:row;align-items:center;gap:7px;align-self:end;min-height:30px;font-size:12.5px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.dpt-settings-sync-head{display:flex;flex-direction:column;gap:2px;padding:12px 16px 2px}',
      '.dpt-settings-sync-actions{padding:0 16px 10px}',
      '.dpt-settings-sync-agents{display:flex;flex-direction:column;gap:6px;padding:6px 16px 10px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-settings-sync-target{display:flex;align-items:center;gap:10px;min-height:30px}',
      '.dpt-settings-sync-target .dpt-settings-check{flex:0 0 auto;align-self:center;min-height:24px;min-width:96px}',
      '.dpt-settings-sync-target .dpt-settings-input{flex:1 1 260px;min-width:0}',
      '.dpt-settings-checks{display:flex;flex-wrap:wrap;gap:8px 20px;padding:6px 4px 10px}',
      '.dpt-settings-checks .dpt-settings-check{min-height:24px;align-self:center}',
      '.dpt-mode-notice{padding:0 4px 8px}',
      '.dpt-permission-card{padding:6px 12px 10px}',
      '.dpt-permission-group{padding:8px 0}',
      '.dpt-permission-group+.dpt-permission-group{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-permission-group-title{font-size:12px;font-weight:650;color:var(--dsw-alias-label-secondary);padding:0 4px 6px}',
      '.dpt-permission-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px 14px;padding:0 4px}',
      '.dpt-field-label{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dpt-permission-grid .dpt-settings-select{height:28px;font-size:11.5px}',
      '.dpt-settings-input,.dpt-settings-select{height:30px;min-width:220px;max-width:100%;padding:0 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;outline:none}',
      '.dpt-settings-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:.78}',
      '.dpt-settings-input:focus,.dpt-settings-select:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 15%,transparent)}',
      '.dpt-settings-form{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;max-width:100%}',
      '.dpt-settings-select{min-width:150px}',
      '.dpt-settings-action{height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}',
      '.dpt-settings-action:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l2)}',
      '.dpt-settings-action--primary{color:var(--dsw-alias-brand-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,var(--dsw-alias-bg-layer-1))}',
      '.dpt-settings-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dpt-settings-action:disabled{opacity:.5;cursor:default}',
      '.dpt-settings-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dpt-prompt-card{padding:12px 14px;display:flex;flex-direction:column;gap:9px}',
      '.dpt-prompt-copy{padding:0;gap:4px;align-items:flex-start}',
      '.dpt-settings-textarea{width:100%;min-height:280px;max-height:70vh;padding:10px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.55;resize:vertical;outline:none;tab-size:2}',
      '.dpt-settings-textarea:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 15%,transparent)}',
      '.dpt-prompt-actions{justify-content:flex-start;padding:0}',
      '.dpt-prompt-meta{color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1.5;overflow-wrap:anywhere}',
      '.dpt-settings-message{margin:0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '.dpt-settings-message--ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,var(--dsw-alias-border-l1));color:var(--dsw-alias-state-success-primary)}',
      '.dpt-settings-message--err{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,var(--dsw-alias-border-l1));color:var(--dsw-alias-state-error-primary)}',
      '.dpt-settings-action--danger{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,var(--dsw-alias-border-l1))}',
      '.dpt-focus-card--link{display:block;color:inherit;text-decoration:none;cursor:pointer;transition:border-color .15s ease,background .15s ease}',
      '.dpt-focus-card--link:hover{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-focus-more{color:var(--dsw-alias-brand-primary);font-size:12px;font-weight:600}',
      '.dpt-focus-more--off{color:var(--dsw-alias-label-secondary);font-weight:400}',
      '.dpt-focus-next-row{color:inherit;text-decoration:none}',
      '.dpt-pano-task-row{color:inherit;text-decoration:none}',
      '.dpt-pano-link{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:0;color:inherit;text-decoration:none}',
      '.dpt-focus-card--link:focus-visible,.dpt-focus-next-row:focus-visible,.dpt-pano-task-row:focus-visible,.dpt-pano-link:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dpt-focus-context{display:flex;align-items:stretch;gap:6px;flex-wrap:wrap;min-width:0}',
      '.dpt-focus-overview{display:flex;align-items:center;gap:8px;flex:1 1 240px;min-width:0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:linear-gradient(135deg,color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,var(--dsw-alias-bg-layer-1)),var(--dsw-alias-bg-layer-1) 66%);color:inherit;text-decoration:none}',
      '.dpt-focus-overview--link{cursor:pointer;transition:border-color .15s ease,background .15s ease}',
      '.dpt-focus-overview--link:hover{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-focus-overview:focus-visible,.dpt-focus-scope-chip--link:focus-visible,.dpt-pano-overall--link:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dpt-focus-overview-icon{display:inline-flex;flex:none;align-items:center;justify-content:center;width:27px;height:27px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);color:var(--dsw-alias-brand-primary)}',
      '.dpt-focus-overview-copy{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}',
      '.dpt-focus-overview-label{font-size:12.5px;font-weight:680;color:var(--dsw-alias-label-primary);line-height:1.35}',
      '.dpt-focus-overview-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary);line-height:1.45;overflow-wrap:anywhere}',
      '.dpt-focus-ctx-arrow{flex:none;color:var(--dsw-alias-brand-primary);font-size:12px;font-weight:650;line-height:1}',
      '.dpt-focus-scope{display:flex;align-items:center;gap:5px;flex-wrap:wrap;flex:0 1 auto;min-width:0;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-focus-scope-label{flex:none;color:var(--dsw-alias-label-secondary);font-size:10.5px}',
      '.dpt-focus-scope-links{display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-width:0}',
      '.dpt-focus-scope-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;min-height:23px;padding:2px 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:10.5px;line-height:1.4;text-decoration:none}',
      '.dpt-focus-scope-chip--link{cursor:pointer;transition:border-color .15s ease,background .15s ease}',
      '.dpt-focus-scope-chip--link:hover{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,var(--dsw-alias-bg-layer-2))}',
      '.dpt-focus-scope-kind{flex:none;color:var(--dsw-alias-label-secondary);font-weight:550}',
      '.dpt-focus-scope-name{font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}',
      '.dpt-pano-overall--link{display:block;color:inherit;text-decoration:none;padding:3px 5px;margin:-3px -5px;border-radius:7px;cursor:pointer;transition:background .15s ease}',
      '.dpt-pano-overall--link:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-pano-overall--link:hover .dpt-pano-overview-value{color:var(--dsw-alias-brand-primary)}',
      '.dpt-pano-overview-label{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0}',
      '.dpt-pano-scope-open{flex:none;color:var(--dsw-alias-brand-primary);font-size:10px;font-weight:650;line-height:1.2}',
      '.dpt-pano-milestone-head .dpt-pano-kind{color:var(--dsw-alias-brand-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 36%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,var(--dsw-alias-bg-base))}',
      '.dpt-pano-scope-link{padding:1px 2px;border-radius:5px;gap:6px}',
      '.dpt-pano-scope-link--static{cursor:default}',
      '.dpt-pano-scope-link:not(.dpt-pano-scope-link--static):hover .dpt-pano-versionbox-name,.dpt-pano-scope-link:not(.dpt-pano-scope-link--static):hover .dpt-pano-milestone-name{color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:3px}',
      '@media (max-width:520px){.dpt-settings-row{align-items:stretch;gap:10px}.dpt-settings-control,.dpt-settings-form{width:100%}.dpt-settings-option{flex:1 1 auto}.dpt-settings-input,.dpt-settings-select{flex:1 1 160px;min-width:0}.dpt-settings-form{justify-content:flex-start}.dpt-settings-sync-target{flex-wrap:wrap}.dpt-settings-sync-target .dpt-settings-input{flex-basis:100%}}',
      // ── Calm list redesign (T-0268) ─────────────────────────────────────
      // Hierarchy is carried by type, spacing and hairlines instead of nested
      // bordered cards. Colour is reserved for status dots, tiny progress
      // segments and priority text; surfaces stay quiet in dark and light.
      '.dsh-project-task{--dpt-tone-success:var(--dsw-alias-state-success-primary,#3fb950);--dpt-tone-debug:#a78bfa;--dpt-tone-warn:var(--dsw-alias-state-warn-primary,#d29922);--dpt-tone-error:var(--dsw-alias-state-error-primary,#f85149);--dpt-tone-info:var(--dsw-alias-brand-primary,#58a6ff);padding:16px 20px 40px;line-height:1.45}',
      '.dpt-inner{max-width:1120px}',
      '.dpt-head{align-items:center;gap:8px 12px;margin-bottom:10px}',
      '.dpt-title{font-size:15px;font-weight:650;line-height:1.3}',
      '.dpt-sub{margin-top:1px;font-size:10.5px;line-height:1.4;opacity:.85;word-break:normal}',
      '.dpt-actions{gap:3px}',
      '.dpt-btn{height:26px;padding:0 9px;border-color:transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:11.5px;font-weight:550;transition:background .12s ease,color .12s ease}',
      '.dpt-btn:hover:not(:disabled){border-color:transparent;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dpt-btn:focus-visible,.dpt-nav-btn:focus-visible,.dpt-status-btn:focus-visible,.dpt-pano-caret:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dpt-nav{gap:2px;padding:2px;border-color:transparent;border-radius:9px;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-nav-btn{height:24px;padding:0 10px;border-radius:6px;font-size:11.5px;font-weight:550;transition:background .12s ease,color .12s ease}',
      '.dpt-nav-btn:hover{background:transparent;color:var(--dsw-alias-label-primary)}',
      '.dpt-nav-btn--on,.dpt-nav-btn--on:hover{border-color:transparent;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:650;box-shadow:0 1px 2px color-mix(in srgb,var(--dsw-alias-bg-base) 55%,transparent)}',
      '.dpt-menu-panel{top:31px;min-width:196px;padding:5px;border-radius:10px;box-shadow:0 12px 30px color-mix(in srgb,var(--dsw-alias-bg-base) 72%,transparent)}',
      '.dpt-panorama{gap:0;margin-top:0}',
      '.dpt-pano-hero{align-items:flex-end;gap:8px 20px;padding:2px 2px 10px;border:0;border-radius:0;background:transparent}',
      '.dpt-pano-title{margin:0;font-size:14px;font-weight:650;letter-spacing:-.01em;line-height:1.35}',
      '.dpt-pano-sub{margin-top:2px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.45}',
      '.dpt-pano-overall{flex:0 1 290px;min-width:190px;max-width:320px}',
      '.dpt-pano-overview-meta{margin-bottom:5px;font-size:11px;line-height:1.3}',
      '.dpt-pano-overview-value{font-size:11.5px;font-weight:650}',
      '.dpt-pano-overall--link{padding:0;margin:0;border-radius:6px;transition:none}',
      '.dpt-pano-overall--link:hover{background:transparent}',
      '.dpt-pano-scope-open{color:var(--dsw-alias-label-secondary);font-size:10px;font-weight:550;opacity:.78;transition:color .12s ease,opacity .12s ease}',
      '.dpt-pano-scope-link:hover .dpt-pano-scope-open{color:var(--dsw-alias-brand-primary);opacity:1}',
      '.dpt-progress-track{height:4px;border:0;background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-progress-track--lg{height:5px}',
      '.dpt-progress-seg{opacity:.9}',
      '.dpt-progress-seg+.dpt-progress-seg{box-shadow:inset 1px 0 0 color-mix(in srgb,var(--dsw-alias-bg-base) 78%,transparent)}',
      '.dpt-pano-toolbar{align-items:center;gap:6px 12px;padding:0 2px 8px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:0;background:transparent}',
      '.dpt-status-filter{gap:2px}',
      '.dpt-status-filter-label{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
      '.dpt-status-btn{gap:5px;height:24px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:550;transition:background .12s ease,color .12s ease}',
      '.dpt-status-btn:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dpt-status-btn--on,.dpt-status-btn--on:hover{border:0;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:650}',
      '.dpt-status-btn--neutral .dpt-status-btn-dot{display:none}',
      '.dpt-status-btn-dot{width:5px;height:5px;opacity:.92}',
      '.dpt-pano-prefs{display:flex;align-items:center;gap:4px;margin-left:auto}',
      '.dpt-pref{position:relative;display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}',
      '.dpt-pref::after{content:"";position:absolute;right:9px;top:50%;width:5px;height:5px;border-right:1.25px solid currentColor;border-bottom:1.25px solid currentColor;transform:translateY(-68%) rotate(45deg);pointer-events:none;opacity:.7}',
      '.dpt-pref-select{appearance:none;-webkit-appearance:none;height:24px;min-width:82px;padding:0 24px 0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;font-weight:550;cursor:pointer;outline:none;transition:background .12s ease,border-color .12s ease}',
      '.dpt-pref-select:hover{background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-pref-select:focus-visible{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent)}',
      '.dpt-pref-select option{background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary)}',
      '.dpt-pano-list{gap:0;padding-top:2px}',
      '.dpt-pano-milestone{padding:10px 0 4px;border:0;border-radius:0;background:transparent;overflow:visible;box-shadow:none}',
      '.dpt-pano-milestone+.dpt-pano-milestone{margin-top:2px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-pano-milestone-head{gap:4px;padding:2px 2px 4px;border-bottom:0;border-radius:6px;background:transparent}',
      '.dpt-pano-milestone-head:hover,.dpt-pano-milestone--open .dpt-pano-milestone-head{border-bottom-color:transparent;background:transparent}',
      '.dpt-pano-body{gap:0;padding:0 0 2px 12px}',
      '.dpt-pano-versionbox{margin:0;padding:0;border:0;border-radius:0;background:transparent;overflow:visible}',
      '.dpt-pano-versionbox-head{gap:4px;padding:3px 4px 3px 2px;border-radius:6px;background:transparent}',
      '.dpt-pano-versionbox-head:hover{background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-pano-versionbox-body{padding:0 0 4px 20px;border-top:0}',
      '.dpt-pano-caption{gap:0;margin:1px 0 3px 1px;color:var(--dsw-alias-label-secondary);font-size:10px;font-weight:550;letter-spacing:.04em;opacity:.72}',
      '.dpt-pano-versionbox+.dpt-pano-versionbox .dpt-pano-caption{display:none}',
      '.dpt-pano-tasks{gap:0;margin-left:2px;padding-left:10px;border-left:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-pano-children{gap:0;margin:0 0 1px 10px;padding-left:10px;border-left:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-pano-kind{padding:0;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:9.5px;font-weight:650;line-height:1.4;letter-spacing:.08em;opacity:.78}',
      '.dpt-pano-milestone-head .dpt-pano-kind{border:0;background:transparent;color:var(--dsw-alias-label-secondary);opacity:.8}',
      '.dpt-pano-kind--versionbox,.dpt-pano-versionbox-head .dpt-pano-kind{border:0;background:transparent;color:var(--dsw-alias-brand-primary);opacity:.92}',
      '.dpt-pano-milestone-name{font-size:14px;font-weight:680;line-height:1.4;letter-spacing:-.012em}',
      '.dpt-pano-versionbox-name{font-size:12.5px;font-weight:600;line-height:1.4}',
      '.dpt-pano-link{gap:6px}',
      '.dpt-pano-scope-link{padding:0;gap:6px}',
      '.dpt-pano-progress{flex:0 1 190px;gap:8px;min-width:118px;max-width:230px;margin-left:auto}',
      '.dpt-pano-progress .dpt-progress-track{flex:1;min-width:60px}',
      '.dpt-pano-progress-value{min-width:28px;color:var(--dsw-alias-label-secondary);font-size:10.5px;font-weight:550;opacity:.9}',
      '.dpt-pano-caret{display:inline-grid;place-items:center;width:18px;height:22px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:0;line-height:0;transition:background .12s ease,color .12s ease}',
      '.dpt-pano-caret::before{content:"";display:block;width:5px;height:5px;border-right:1.4px solid currentColor;border-bottom:1.4px solid currentColor;transform:translateY(-1.5px) rotate(45deg);transition:transform .12s ease}',
      '.dpt-pano-caret[aria-expanded="false"]::before{transform:translateX(-1.5px) rotate(-45deg)}',
      '.dpt-pano-caret:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dpt-pano-task-row{display:grid;grid-template-columns:auto auto minmax(0,1fr) auto;grid-template-areas:"status id title meta";align-items:center;column-gap:8px;row-gap:1px;min-height:29px;padding:4px 8px;border:0;border-radius:6px;background:transparent;transition:background .12s ease}',
      '.dpt-pano-task-row:hover{border:0;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-pano-task-row:not(.dpt-pano-task-row--parent)>.dpt-pano-status{grid-area:status}',
      '.dpt-pano-task-row:not(.dpt-pano-task-row--parent)>.dpt-pano-id{grid-area:id}',
      '.dpt-pano-task-row:not(.dpt-pano-task-row--parent)>.dpt-pano-task-title{grid-area:title}',
      '.dpt-pano-task-row:not(.dpt-pano-task-row--parent)>.dpt-pano-meta{grid-area:meta}',
      '.dpt-pano-task-row--parent{display:flex;align-items:center;flex-wrap:nowrap;gap:2px;min-height:29px;padding:3px 8px 3px 0;border-radius:6px;background:transparent}',
      '.dpt-pano-task-row--parent:hover{background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-pano-status{gap:5px;height:auto;padding:0;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:10.5px;font-weight:550;line-height:1.4}',
      '.dpt-pano-task-row.dpt-tone--debug .dpt-pano-status{color:color-mix(in srgb,var(--tone) 72%,var(--dsw-alias-label-primary));font-weight:650}',
      '.dpt-pano-task-row.dpt-tone--warn .dpt-pano-status{color:color-mix(in srgb,var(--tone) 72%,var(--dsw-alias-label-primary));font-weight:600}',
      '.dpt-pano-status-dot{width:5px;height:5px;opacity:.95}',
      '.dpt-pano-id{padding:0;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:10px;line-height:1.4;letter-spacing:.01em;opacity:.78}',
      '.dpt-pano-task-title{min-width:0;font-size:12px;font-weight:500;line-height:1.45;letter-spacing:.002em}',
      '.dpt-pano-task-row--parent .dpt-pano-task-title{font-weight:600}',
      '.dpt-pano-task-row.dpt-tone--debug .dpt-pano-task-title{font-weight:600}',
      '.dpt-pano-task-row.dpt-tone--warn .dpt-pano-task-title{font-weight:550}',
      '.dpt-pano-task-row--done .dpt-pano-task-title{color:var(--dsw-alias-label-secondary);font-weight:450}',
      '.dpt-pano-task-row.dpt-tone--error .dpt-pano-status,.dpt-pano-task-row.dpt-tone--error .dpt-pano-task-title,.dpt-pano-task-row.dpt-tone--error .dpt-pano-meta{opacity:.62}',
      '.dpt-pano-meta{gap:5px 7px;color:var(--dsw-alias-label-secondary);font-size:10.5px;line-height:1.4}',
      '.dpt-pano-owner{max-width:118px;opacity:.86}',
      '.dpt-pano-time{font-size:10px;letter-spacing:.01em;opacity:.78}',
      '.dpt-pano-version{padding:0;border:0;border-radius:0;color:var(--dsw-alias-label-secondary);font-size:10px;line-height:1.4;opacity:.86}',
      '.dpt-badge{padding:0;border:0;border-radius:0;background:transparent;font-family:inherit;font-size:10px;font-weight:650;letter-spacing:.03em;line-height:1.4}',
      '.dpt-badge--P0{color:var(--dpt-tone-error);font-weight:700}',
      '.dpt-badge--P1{color:color-mix(in srgb,var(--dpt-tone-warn) 78%,var(--dsw-alias-label-secondary))}',
      '.dpt-badge--P2{color:var(--dsw-alias-label-secondary);font-weight:600}',
      '.dpt-badge--P3{color:var(--dsw-alias-label-secondary);opacity:.78}',
      '.dpt-badge--P4,.dpt-badge--P5{color:var(--dsw-alias-label-secondary);opacity:.65}',
      '.dpt-code{padding:0;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:10.5px;line-height:1.4;letter-spacing:.01em;opacity:.82}',
      '.dpt-pano-empty{padding:36px 16px;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;background:transparent}',
      '.dpt-focus{gap:14px}',
      '.dpt-focus-top{gap:8px 12px}',
      '.dpt-focus-title{font-size:16px;font-weight:680;letter-spacing:-.012em;line-height:1.35}',
      '.dpt-focus-hint{margin-top:3px;color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.dpt-focus-stats{gap:14px;padding-bottom:2px}',
      '.dpt-focus-stat{display:inline-flex;align-items:center;gap:5px;padding:0;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums}',
      '.dpt-focus-stat::before{content:"";width:5px;height:5px;border-radius:50%;background:var(--dpt-tone-info);opacity:.9}',
      '.dpt-focus-stat:nth-child(1)::before{background:var(--dpt-tone-debug)}',
      '.dpt-focus-stat:nth-child(2)::before{background:var(--dpt-tone-info)}',
      '.dpt-focus-stat:nth-child(3)::before{background:var(--dpt-tone-warn)}',
      '.dpt-focus-context{align-items:center;gap:2px 6px}',
      '.dpt-focus-overview{gap:9px;padding:6px 8px;border:0;border-radius:8px;background:transparent}',
      '.dpt-focus-overview--link{transition:background .12s ease}',
      '.dpt-focus-overview--link:hover{border-color:transparent;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-focus-overview-icon{width:24px;height:24px;border-radius:7px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,transparent);color:var(--dsw-alias-brand-primary)}',
      '.dpt-focus-overview-label{font-size:12px;font-weight:650;line-height:1.4}',
      '.dpt-focus-overview-meta{color:var(--dsw-alias-label-secondary);font-size:10.5px;line-height:1.45;opacity:.9}',
      '.dpt-focus-ctx-arrow{color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:550;line-height:1;opacity:.7}',
      '.dpt-focus-scope{gap:5px;padding:4px 6px;border:0;border-radius:0;background:transparent}',
      '.dpt-focus-scope-label{color:var(--dsw-alias-label-secondary);font-size:10.5px;opacity:.82}',
      '.dpt-focus-scope-links{gap:2px 8px}',
      '.dpt-focus-scope-chip{gap:4px;min-height:24px;padding:2px 5px;border:0;border-radius:6px;background:transparent;font-size:10.5px;transition:background .12s ease}',
      '.dpt-focus-scope-chip--link{cursor:pointer}',
      '.dpt-focus-scope-chip--link:hover{border-color:transparent;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-focus-scope-kind{color:var(--dsw-alias-label-secondary);font-weight:500;opacity:.78}',
      '.dpt-focus-scope-name{color:var(--dsw-alias-label-primary);font-weight:600}',
      '.dpt-focus-card{padding:16px 18px 14px;border:1px solid var(--dsw-alias-border-l1);border-left:2px solid var(--dsw-alias-brand-primary);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-focus-card--link{transition:background .15s ease,border-color .15s ease}',
      '.dpt-focus-card--link:hover{border-color:var(--dsw-alias-border-l2);border-left-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 88%,var(--dsw-alias-bg-layer-2))}',
      '.dpt-focus-meta{gap:7px;font-size:11px}',
      '.dpt-focus-kicker{font-size:11px;font-weight:650;letter-spacing:.01em}',
      '.dpt-focus-task-title{margin:7px 0 0;font-size:17px;font-weight:670;line-height:1.4;letter-spacing:-.01em}',
      '.dpt-focus-desc{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;margin:6px 0 0;font-size:12px;line-height:1.65}',
      '.dpt-focus-primary-actions{margin-top:10px}',
      '.dpt-focus-more{font-size:11.5px;font-weight:600}',
      '.dpt-focus-next{gap:0}',
      '.dpt-focus-next-head{margin:0 0 2px 2px;color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:600;letter-spacing:.01em}',
      '.dpt-focus-next-row{gap:8px;padding:7px 8px;border:0;border-radius:6px;background:transparent;transition:background .12s ease}',
      '.dpt-focus-next-row:hover{border-color:transparent;background:var(--dsw-alias-bg-layer-1)}',
      '.dpt-focus-next-title{font-size:12px;font-weight:500;line-height:1.45}',
      '.dpt-focus-guide{margin-top:1px;padding:2px;border:0;border-radius:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.55;opacity:.86}',
      '.dpt-focus-readonly{min-width:0;flex:1 1 auto}',
      '.dpt-focus-empty{padding:26px 18px;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;background:transparent}',
      '@media (max-width:640px){.dsh-project-task{padding:14px 14px 32px}.dpt-head{align-items:flex-start;gap:6px 8px}.dpt-actions{gap:1px}.dpt-pano-hero{align-items:stretch;gap:8px 12px}.dpt-pano-overall{flex:1 1 100%;max-width:none}.dpt-pano-toolbar{gap:6px}.dpt-status-btn{padding:0 6px;font-size:10.5px}.dpt-pano-prefs{margin-left:0}.dpt-pano-body{padding-left:6px}.dpt-pano-versionbox-body{padding-left:15px}.dpt-pano-progress{flex-basis:150px;max-width:190px}.dpt-pano-task-row:not(.dpt-pano-task-row--parent){grid-template-columns:auto auto minmax(0,1fr);grid-template-areas:"status id meta" "title title title";row-gap:2px;padding:6px 8px}.dpt-focus-stats{gap:10px}}',
      '@media (prefers-reduced-motion:reduce){.dsh-project-task *,.dsh-project-task *::before,.dsh-project-task *::after{transition:none!important}}',
      /* left-sidebar progress panel */
      '.dpt-dock-error{display:flex;flex-direction:column;gap:6px;align-items:flex-start;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-dock-error strong{font-size:13px;color:var(--dsw-alias-label-primary)}',
      '.dpt-dock-error p{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
    ].join('\n')

    function StyleTag() {
      return h('style', null, CSS)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const snapshot = ctx.locale && ctx.locale.getLocale ? ctx.locale.getLocale() : null
        const active = (snapshot && snapshot.active) || (typeof navigator !== 'undefined' && /^zh/i.test(navigator.language) ? 'zh' : 'en')
        const zh = /^zh/i.test(active)
        const dict = zh ? DICT.zh : DICT.en
        const t = (key) => (dict[key] !== undefined ? dict[key] : DICT.en[key] !== undefined ? DICT.en[key] : key)
        // org v2 version lifecycle labels (release train: planning → active → released → archived).
        const versionStatusLabel = (status) =>
          ({ planning: t('versionPlanning'), active: t('versionActive'), released: t('versionReleased'), archived: t('versionArchived') })[status] || status || ''
        /**
         * Hand an HTTP(S) task URL to DSH's native Browser tab. Destination
         * follows the same ui-chat linkOpening preference as message links;
         * when the native sidebar is unavailable, the browser handles target=_blank.
         */
        const dshService = (name, source) => {
          const from = source || ctx
          return from && typeof from.get === 'function' ? from.get(name) : undefined
        }
        /** Session id attached to a task: live holder session first, then creator session. */
        const taskSessionId = (task) => {
          if (!task || typeof task !== 'object') return ''
          return String(task.holderSession || task.createdSession || '').trim()
        }
        /** True when the task has a linked session and DSH exposes the navigation service. */
        const canOpenTaskSession = (task) => {
          if (!taskSessionId(task)) return false
          const workspace = dshService('uiWorkspace')
          return Boolean(workspace && typeof workspace.openSession === 'function')
        }
        /** Navigate to the task's associated session through DSH uiWorkspace; best effort. */
        const openTaskSession = (task) => {
          const sessionId = taskSessionId(task)
          const workspace = dshService('uiWorkspace')
          if (!sessionId || !workspace || typeof workspace.openSession !== 'function') return false
          try {
            workspace.openSession(sessionId)
            return true
          } catch {
            return false
          }
        }
        /**
         * Sidebar Session-row task badge: read-only, batched by session id and
         * cached briefly so mounting many rows never fires one request per row.
         * The store only holds opaque task counters; it never writes the board.
         */
        const SESSION_BADGE_TTL_MS = 30000
        const SESSION_BADGE_BATCH_MS = 20
        const SESSION_BADGE_LIMIT = 100
        const createSessionBadgeStore = () => {
          const cache = new Map()
          const listeners = new Map()
          const pending = new Set()
          let timer = null
          let inFlight = false
          const now = () => Date.now()
          const notify = (ids) => {
            for (const id of ids) {
              for (const listener of [...(listeners.get(id) || [])]) {
                try {
                  listener()
                } catch {
                  /* one row failing to refresh must not block the others */
                }
              }
            }
          }
          const schedule = () => {
            if (timer !== null || inFlight) return
            timer = setTimeout(() => {
              timer = null
              void flush()
            }, SESSION_BADGE_BATCH_MS)
          }
          const flush = async () => {
            if (inFlight) return
            const ids = [...pending].slice(0, SESSION_BADGE_LIMIT)
            for (const id of ids) pending.delete(id)
            if (!ids.length) return
            if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
              for (const id of ids) if (!cache.has(id)) cache.set(id, { summary: null, at: now() })
              notify(ids)
              return
            }
            inFlight = true
            try {
              const response = await window.fetch(
                `${BASE}/session-badges?ids=${encodeURIComponent(ids.join(','))}`,
                { cache: 'no-store', headers: { 'x-dsh-project-task-client': '1', Accept: 'application/json' } },
              )
              let payload = null
              try {
                payload = await response.json()
              } catch {
                payload = null
              }
              if (!response.ok || !payload || payload.ok === false) throw new Error('session badge request failed')
              const sessions = payload.sessions && typeof payload.sessions === 'object' ? payload.sessions : {}
              for (const id of ids) {
                const item = sessions[id]
                const counts = item && item.counts && typeof item.counts === 'object' ? item.counts : null
                cache.set(id, { summary: counts ? { counts } : null, at: now() })
              }
            } catch {
              for (const id of ids) {
                if (cache.has(id)) cache.get(id).at = now()
                else cache.set(id, { summary: null, at: now() })
              }
            } finally {
              inFlight = false
              notify(ids)
              if (pending.size) schedule()
            }
          }
          const ensure = (id) => {
            if (!id) return
            const entry = cache.get(id)
            if (entry && now() - entry.at < SESSION_BADGE_TTL_MS) return
            if (pending.has(id)) return
            pending.add(id)
            schedule()
          }
          return {
            peek(id) {
              const entry = id ? cache.get(id) : null
              return entry ? entry.summary : null
            },
            subscribe(id, listener) {
              if (!id) return () => {}
              let group = listeners.get(id)
              if (!group) {
                group = new Set()
                listeners.set(id, group)
              }
              group.add(listener)
              ensure(id)
              return () => {
                group.delete(listener)
                if (!group.size) listeners.delete(id)
              }
            },
          }
        }
        const sessionBadgeStore = createSessionBadgeStore()
        function SessionTaskBadge(props) {
          const sessionId = props && typeof props.sessionId === 'string' ? props.sessionId.trim() : ''
          const [, setTick] = useState(0)
          useEffect(() => {
            if (!sessionId) return undefined
            return sessionBadgeStore.subscribe(sessionId, () => setTick((value) => value + 1))
          }, [sessionId])
          const summary = sessionId ? sessionBadgeStore.peek(sessionId) : null
          const counts = summary && summary.counts ? summary.counts : null
          if (!counts) return null
          const open = Number(counts.open) || 0
          const doing = Number(counts.doing) || 0
          const blocked = Number(counts.blocked) || 0
          const done = Number(counts.done) || 0
          const total = Number(counts.total) || 0
          if (total <= 0) return null
          const active = Number.isFinite(Number(counts.active)) ? Number(counts.active) : open + doing + blocked
          const tone = blocked > 0 ? 'warn' : doing > 0 ? 'doing' : open > 0 ? 'open' : 'done'
          const toneColor =
            tone === 'warn'
              ? 'var(--dsw-alias-state-warn-primary,#d29922)'
              : tone === 'doing'
                ? 'var(--dsw-alias-brand-primary,#58a6ff)'
                : tone === 'open'
                  ? 'var(--dsw-alias-label-secondary,#8b949e)'
                  : 'var(--dsw-alias-state-success-primary,#3fb950)'
          const label = t('sessionBadgeLabel')
            .replace('{doing}', String(doing))
            .replace('{open}', String(open))
            .replace('{blocked}', String(blocked))
            .replace('{done}', String(done))
          return h(
            'span',
            {
              className: 'dpt-session-badge dpt-session-badge--' + tone,
              role: 'img',
              title: label,
              'aria-label': label,
              'data-session-badge': sessionId,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '2px',
                flex: 'none',
                height: '16px',
                padding: '0 4px 0 3px',
                borderRadius: '999px',
                color: toneColor,
                backgroundColor: 'color-mix(in srgb, currentColor 12%, transparent)',
                fontSize: '10px',
                fontWeight: 650,
                lineHeight: '1',
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: '0',
                whiteSpace: 'nowrap',
                userSelect: 'none',
              },
            },
            h(
              'svg',
              {
                viewBox: '0 0 16 16',
                width: 11,
                height: 11,
                'aria-hidden': true,
                focusable: false,
                style: { display: 'block', flex: 'none' },
              },
              h('path', {
                d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h7',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.5,
                strokeLinecap: 'round',
              }),
            ),
            h('span', { 'aria-hidden': 'true', style: { display: 'block' } }, active > 0 ? String(active) : '✓'),
          )
        }
        /**
         * Task-mode progress auto-reveal. This is a best-effort side effect
         * owned by the on-screen root conversation: it only wakes for the
         * built-in task-mode preset and never writes task data. The board is
         * revealed at most once per session id, and only after that session id
         * has actually been detected and a task genuinely enters `doing`: a
         * newly created or reloaded session never pops the board open just
         * because the shared project board already has work running, and an
         * absent session id never opens anything. Ordinary
         * progress/notes/completion writes never re-trigger it either. Once
         * the one auto-open for a session id is spent — even if the user
         * closes the page, starts more tasks, or reloads the GUI — only a
         * manual click on the sidebar entry may open it again.
         * The page refreshes itself; this watcher only handles presentation.
         */
        const startProgressWatch = (sidebarArg, tabsArg) => {
          const sidebar = sidebarArg || dshService('sidebarRight')
          if (!sidebar || typeof sidebar.openTab !== 'function') return () => {}
          if (typeof window === 'undefined' || typeof window.setInterval !== 'function' || typeof window.clearInterval !== 'function') return () => {}
          const records = new Map()
          /** Session ids that already spent their one auto-open (browser-local). */
          const autoOpened = readAutoOpenedSessions()
          let disposed = false
          let inFlight = false
          const mountedSession = () => {
            try { return sidebar.mounted && typeof sidebar.mounted.getSnapshot === 'function' ? sidebar.mounted.getSnapshot() : undefined } catch { return undefined }
          }
          const tabsOf = (sessionId) => {
            try { return typeof sidebar.tabsIn === 'function' ? [...(sidebar.tabsIn(sessionId) || [])] : [] } catch { return [] }
          }
          const revealProgress = (sessionId, url, record) => {
            try {
              // Prefer the tab this watcher already owns: bring it to the front
              // and expand a collapsed dock instead of reloading/resetting it.
              // Never touch any other Browser tab the user opened.
              if (record.tabId) {
                const previous = tabsOf(sessionId).find((tab) => tab.id === record.tabId)
                if (previous) {
                  if (typeof sidebar.focus === 'function') {
                    sidebar.focus(previous.id)
                    if (typeof sidebar.isExpanded === 'function' && !sidebar.isExpanded() && typeof sidebar.toggleExpanded === 'function') {
                      sidebar.toggleExpanded()
                    }
                    return true
                  }
                  // Older hosts without focus: recreate only our own tab so the
                  // docked open still expands and focuses it.
                  if (typeof sidebar.close === 'function') sidebar.close(previous.id)
                }
                record.tabId = null
              }
              // Reuse an already-open browser tab on our progress page instead
              // of stacking duplicates across plugin reloads (the historical
              // source of leftover progress tabs).
              const urlOf = (tab) => {
                const params = tab && tab.params
                return (params && typeof params.url === 'string' && params.url) || (tab && typeof tab.url === 'string' && tab.url) || ''
              }
              const reusable = tabsOf(sessionId).find((tab) => tab.kind === 'browser' && urlOf(tab) === url)
              if (reusable && typeof sidebar.focus === 'function') {
                sidebar.focus(reusable.id)
                if (typeof sidebar.isExpanded === 'function' && !sidebar.isExpanded() && typeof sidebar.toggleExpanded === 'function') {
                  sidebar.toggleExpanded()
                }
                record.tabId = reusable.id
                return true
              }
              // The Browser tab type may register a tick after sidebarRight
              // exists; keep the pending reveal until `browser` is available
              // instead of throwing inside openTab.
              const tabTypes = tabsArg || dshService('sidebarRightTabs')
              if (!tabTypes || typeof tabTypes.get !== 'function' || tabTypes.get('browser') === undefined) return false
              const before = new Set(tabsOf(sessionId).map((tab) => tab.id))
              sidebar.openTab('browser', { params: { url } })
              const capture = () => {
                if (disposed) return
                try {
                  const created = tabsOf(sessionId).find((tab) => tab.kind === 'browser' && !before.has(tab.id))
                  if (created) record.tabId = created.id
                } catch { /* tab inventory is optional */ }
              }
              capture()
              if (!record.tabId && typeof setTimeout === 'function') setTimeout(capture, 0)
              return true
            } catch {
              return false
            }
          }
          const poll = async () => {
            if (disposed || inFlight) return
            const sessionId = mountedSession()
            // No session id has been detected yet (a brand-new session is not
            // named on screen): never open anything for it.
            if (!sessionId) return
            // Once per session id: a session that already auto-opened its
            // board is never auto-opened again — not by later task starts, not
            // after the user closed the page, not after a preset switch or a
            // GUI reload. Reopening is a manual sidebar click away, so skip
            // polling it entirely.
            if (autoOpened.has(sessionId)) return
            inFlight = true
            try {
              const response = await window.fetch(`${BASE}/progress-watch?sessionId=${encodeURIComponent(sessionId)}`, {
                cache: 'no-store',
                headers: { 'x-dsh-project-task-client': '1', Accept: 'application/json' },
              })
              let data = null
              try { data = await response.json() } catch { data = null }
              if (disposed || !response.ok || !data || data.ok !== true) return
              if (mountedSession() !== sessionId) return
              if (!data.taskMode || data.taskMode.active !== true) {
                // Keep ownership of our own tab so returning to task mode can
                // reveal it again without opening a duplicate.
                const parked = records.get(sessionId)
                if (parked) {
                  parked.doing = new Set()
                  parked.pendingOpen = false
                }
                return
              }
              if (!data.activity) return
              const doing = Array.isArray(data.activity.doing) ? data.activity.doing.filter((id) => typeof id === 'string') : []
              let record = records.get(sessionId)
              if (!record) {
                // First detection of this session id: baseline whatever is
                // already running. Entering a session — brand new or reloaded
                // — is not a start event, so the board stays put until a task
                // genuinely begins; merely having old/open/completed tasks is
                // not a reason to open either.
                record = { doing: new Set(doing), tabId: null, pendingOpen: false }
                records.set(sessionId, record)
              } else {
                // Only a task newly entering doing is a start/resume event. Notes,
                // progress, decisions, completion and reclaim never set this.
                const started = doing.some((id) => !record.doing.has(id))
                record.doing = new Set(doing)
                if (started) record.pendingOpen = true
              }
              const url = data.progress && data.progress.available === true ? String(data.progress.url || '') : ''
              if (record.pendingOpen && url && revealProgress(sessionId, url, record)) {
                record.pendingOpen = false
                // The one auto-open for this session id is now spent: remember
                // it so no later start, page close or GUI reload re-triggers
                // the reveal. Reopening is manual-click only.
                rememberAutoOpenedSession(autoOpened, sessionId)
              }
            } catch {
              /* Auto-open is optional: a closed detail service or offline host never breaks chat. */
            } finally {
              inFlight = false
            }
          }
          const timer = window.setInterval(() => { void poll() }, PROGRESS_WATCH_POLL_MS)
          void poll()
          return () => {
            disposed = true
            window.clearInterval(timer)
          }
        }
        const openTaskLink = (url) => {
          let destination = 'sidebar'
          try {
            const snapshot = dshService('configForms')?.get?.('ui-chat')?.getSnapshot?.()
            destination = snapshot?.value?.linkOpening || snapshot?.linkOpening || 'sidebar'
          } catch { /* default matches DSH's link behavior */ }
          const sidebar = dshService('sidebarRight')
          const tabs = dshService('sidebarRightTabs')
          if (destination === 'sidebar' && sidebar && typeof sidebar.openTab === 'function' && tabs && typeof tabs.get === 'function' && tabs.get('browser') !== undefined) {
            sidebar.openTab('browser', { params: { url } })
            return true
          }
          if (destination === 'new-tab' && typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(url, '_blank', 'noopener,noreferrer')
            return true
          }
          return false
        }
        const taskLinkProps = (href) => ({
          href,
          target: '_blank',
          rel: 'noopener noreferrer',
          onClick: (event) => {
            if (!event || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            if (openTaskLink(href)) event.preventDefault()
          },
        })
        const statusLabel = (status) => (zh ? STATUS_ZH : STATUS_EN)[status] || status || '—'
        const actionLabel = (action) => (zh ? ACTION_ZH : ACTION_EN)[action] || action
        const orgStatusLabel = (value) => {
          if (!value) return '—'
          if (value === 'blocked_by_upstream') return t('statusBlockedUpstream')
          if (value === 'active') return t('statusActive')
          if (value === 'archived') return t('statusArchived')
          if (value === 'pending') return t('statusPending')
          if (value === 'skipped') return t('statusSkipped')
          if (value === 'done') return statusLabel('done')
          return String(value)
        }
        const orgBadgeClass = (value) => {
          if (value === 'blocked_by_upstream') return 'dpt-badge--blocked'
          if (value === 'done') return 'dpt-badge--done'
          if (value === 'archived') return 'dpt-badge--archived'
          if (value === 'pending') return 'dpt-badge--pending'
          if (value === 'skipped') return 'dpt-badge--skipped'
          return 'dpt-badge--active'
        }
        const nodeName = (node) => (node && node.name) || (node && node.code === 'default' ? t('inbox') : (node && node.code) || '—')
        const preTypeLabel = (type) =>
          ({
            task_done: t('preTaskDone'),
            tag_done: t('preTagDone'),
            resource_approved: t('preResourceApproved'),
            commit_exists: t('preCommitExists'),
            manual_confirm: t('preManualConfirm'),
          })[type] || type || '—'
        const resStatusLabel = (status) =>
          ({ draft: t('resDraft'), approved: t('resApproved'), superseded: t('resSuperseded') })[status] || status || '—'

        function TaskView(props) {
          const sessionId = props && props.sessionId
          const [board, setBoard] = useState(null)
          const [archived, setArchived] = useState([])
          const [milestones, setMilestones] = useState([])
          // org v2: versions group milestones (版本 → 里程碑 → 任务); the stage
          // layer is retired (boss decision 2026-12-28).
          const [versions, setVersions] = useState([])
          const [currentVersion, setCurrentVersion] = useState(null)
          const [actor, setActor] = useState(null)
          const [error, setError] = useState('')
          const [notice, setNotice] = useState(null)
          const [detailInfo, setDetailInfo] = useState(null)
          const [prefs, setPrefsState] = useState(readViewPrefs)
          const view = prefs.view
          const [treeCollapsed, setTreeCollapsed] = useState(() => new Set())
          const [exportOpen, setExportOpen] = useState(false)
          const mounted = useRef(true)

          useEffect(() => () => {
            mounted.current = false
          }, [])

          const query = '?sessionId=' + encodeURIComponent(sessionId || '')

          const load = useCallback(async () => {
            if (!sessionId) return
            try {
              const data = await call('/state' + query)
              if (!mounted.current) return
              setBoard(data.board)
              setArchived(data.archived || [])
              setMilestones(data.milestones || [])
              setVersions(data.versions || [])
              setCurrentVersion(data.currentVersion || null)
              setActor(data.actor || null)
              setDetailInfo(data.detail || null)
              if (data.database && data.database.id) activeTaskProject = { id: data.database.id, name: data.board?.project || '' }
              setError('')
            } catch (cause) {
              if (mounted.current) setError(cause.message || String(cause))
            }
          }, [query, sessionId])

          useEffect(() => {
            load()
          }, [load])

          // Display preferences can change on the native task settings page
          // while this tab stays mounted; reflect accepted changes immediately.
          useEffect(() => subscribeViewPrefs(setPrefsState), [])
          // Snapshot import and username changes in Settings refresh this view.
          useEffect(() => subscribeTaskRefresh(load), [load])

          /** Ordinary loopback HTTP links; DSH/browser handles every click. */
          const detailHref = (target) => {
            if (!detailInfo || !detailInfo.available || !detailInfo.origin || !detailInfo.projectId) return null
            const origin = String(detailInfo.origin).replace(/\/+$/, '')
            return `${origin}/detail?id=${encodeURIComponent(detailInfo.projectId)}#${encodeURIComponent(target)}`
          }
          const taskHref = (taskId) => detailHref(taskId)

          const activeTasks = (board && board.tasks) || []
          const archivedTasks = archived || []
          const allTasks = [...activeTasks, ...archivedTasks]
          const mePerson = (actor && (actor.person || actor.actor)) || ''
          const personKey = (value) => String(value == null ? '' : value).trim().toLowerCase()
          const isContainerOf = (task) => activeTasks.some((candidate) => candidate.parentId === task.id)
          const effectiveOf = (task) => task.effectiveStatus || task.status
          const isReadyOf = (task) => {
            if (typeof task.isReady === 'boolean') return task.isReady
            return task.status === 'open' && !task.holder && !isContainerOf(task) && effectiveOf(task) === 'open'
          }

          // Focus board ordering matches the read-only recommendation semantics.
          const focusRank = (left, right) =>
            priorityRankOf(left.priority) - priorityRankOf(right.priority) ||
            (Number(right.urgency) || 0) - (Number(left.urgency) || 0) ||
            String(left.createdAt || '').localeCompare(String(right.createdAt || '')) ||
            String(left.id).localeCompare(String(right.id))
          const myFocusKey = personKey(mePerson)
          const focusDoingAll = activeTasks.filter((task) => task.status === 'doing')
          const focusDoingMine = focusDoingAll
            .filter((task) => myFocusKey && personKey(task.holder) === myFocusKey)
            .sort(focusRank)
          const focusReady = activeTasks.filter(isReadyOf).sort(focusRank)
          const focusPrimary = focusDoingMine[0] || focusReady[0] || null
          const focusPrimaryDoing = Boolean(focusPrimary && focusPrimary.status === 'doing')
          const focusAlternatives = (focusPrimaryDoing ? focusReady : focusReady.filter((task) => !focusPrimary || task.id !== focusPrimary.id)).slice(0, 2)
          const focusCounts = {
            doing: focusDoingAll.length,
            ready: focusReady.length,
            blocked: activeTasks.filter((task) => task.status !== 'done' && task.status !== 'cancelled' && effectiveOf(task) === 'blocked').length,
          }

          const sortedMilestones = sortNodes((milestones || []).filter((entry) => entry && entry.code), 'default')
          const milestoneByCode = new Map(sortedMilestones.map((entry) => [entry.code, entry]))
          const sortedVersions = sortNodes((versions || []).filter((entry) => entry && entry.code), null)
          const versionByCode = new Map(sortedVersions.map((entry) => [entry.code, entry]))
          // A task hangs on its milestone directly; the version comes from it.
          const milestoneCodeOf = (task) => task.milestoneCode || 'default'
          const milestoneNodeOf = (task) => milestoneByCode.get(milestoneCodeOf(task)) || null
          const versionNodeOf = (task) => {
            const milestone = milestoneNodeOf(task)
            return (milestone && milestone.versionCode && versionByCode.get(milestone.versionCode)) || null
          }
          const nodeName = (node) => (node && node.name) || (node && node.code === 'default' ? t('inbox') : (node && node.code) || '—')
          // Whole-project pulse for the focus board. Leaf tasks only, including
          // archived work, matching the panorama's 总体进度 calculation.
          const parentTaskIds = new Set(allTasks.filter((task) => task.parentId).map((task) => task.parentId))
          const focusLeafTasks = allTasks.filter((task) => !parentTaskIds.has(task.id))
          const focusOverall = {
            done: focusLeafTasks.filter((task) => task.status === 'done').length,
            total: focusLeafTasks.length,
          }

          /** Status tone for a leaf task; summary rows never call this for a text badge. */
          const leafStatusOf = (task) => {
            if (task.status === 'done') return { key: 'done', tone: 'success', label: t('panoDone') }
            if (task.status === 'cancelled') return { key: 'cancelled', tone: 'error', label: t('panoCancelled') }
            if (effectiveOf(task) === 'blocked') return { key: 'blocked', tone: 'warn', label: t('panoBlocked') }
            if (task.status === 'doing') return { key: 'doing', tone: 'debug', label: t('panoDoing') }
            if (isReadyOf(task)) return { key: 'ready', tone: 'info', label: t('panoReady') }
            return { key: 'ready', tone: 'info', label: statusLabel('open') }
          }

          const updatePrefs = (patch) => {
            setPrefsState(saveViewPrefs({ ...prefs, ...patch }))
          }

          const toggleTreeNode = (key) => {
            setTreeCollapsed((previous) => {
              const next = new Set(previous)
              if (next.has(key)) next.delete(key)
              else next.add(key)
              return next
            })
          }

          const downloadExport = async (format, scope) => {
            try {
              const response = await window.fetch(`${BASE}/export?sessionId=${encodeURIComponent(sessionId || '')}&format=${format}&scope=${scope}`, {
                headers: { 'x-dsh-project-task-client': '1' },
              })
              const contentType = response.headers.get('content-type') || ''
              if (!response.ok || contentType.includes('application/json')) {
                // The host answers failures with a JSON body; surface the real
                // message instead of downloading it under an .xlsx extension.
                let message = `HTTP ${response.status}`
                try {
                  const payload = await response.json()
                  if (payload && payload.message) message = payload.message
                } catch {
                  /* keep the HTTP status text */
                }
                throw new Error(message)
              }
              const blob = await response.blob()
              const disposition = response.headers.get('content-disposition') || ''
              const match = /filename="([^"]+)"/.exec(disposition)
              const filename = match ? decodeURIComponent(match[1]) : `tasks-${scope}.${format}`
              const url = URL.createObjectURL(blob)
              const anchor = document.createElement('a')
              anchor.href = url
              anchor.download = filename
              document.body.appendChild(anchor)
              anchor.click()
              anchor.remove()
              URL.revokeObjectURL(url)
              setNotice({ kind: 'ok', text: t('exportDone') })
            } catch (cause) {
              setNotice({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              setExportOpen(false)
            }
          }

        const dtIconPaths = {
          target: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M12 12h.01'],
          activity: ['M3 12h4l2-6 4 12 2-6h6'],
          check: ['m5 12 4 4L19 6'],
          checkcircle: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'm8 12 3 3 5-6'],
          warning: ['M10.3 4.1 2.2 18.2a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 4.1a2 2 0 0 0-3.4 0Z', 'M12 9v4', 'M12 17h.01'],
          file: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6', 'M8 13h8', 'M8 17h6'],
          link: ['M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2', 'M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2'],
          history: ['M3 12a9 9 0 1 0 2.6-6.4L3 8', 'M3 3v5h5', 'M12 7.5V12l3 2'],
          user: ['M20 21a8 8 0 1 0-16 0', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
          flag: ['M5 21V4', 'M5 4h11l-2 4 2 4H5'],
          cube: ['M12 2 3 7v10l9 5 9-5V7Z', 'M3 7l9 5 9-5', 'M12 12v10'],
          calendar: ['M4 6h16v15H4Z', 'M8 3v6', 'M16 3v6', 'M4 11h16'],
          archive: ['M4 4h16v5H4Z', 'M6 9v11h12V9', 'M10 13h4'],
          layers: ['m12 2 9 5-9 5-9-5Z', 'm3 12 9 5 9-5', 'm3 17 9 5 9-5'],
          git: ['M6 3v12a3 3 0 0 0 3 3h9', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'],
          circle: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z'],
          x: ['M6 6l12 12', 'M18 6 6 18'],
        }
        const dtIcon = (name) => {
          const paths = dtIconPaths[name] || dtIconPaths.circle
          return h('svg', {
            className: 'dpt-dt-ico', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
          }, paths.map((d, index) => h('path', { key: index, d })))
        }
          const exportMenu = h(
            'div',
            { className: 'dpt-menu' },
            h('button', { className: 'dpt-btn', onClick: () => setExportOpen(!exportOpen) }, t('export')),
            exportOpen
              ? h(
                  'div',
                  { className: 'dpt-menu-panel' },
                  h('button', { onClick: () => downloadExport('md', 'active') }, t('exportMd')),
                  h('button', { onClick: () => downloadExport('xlsx', 'active') }, t('exportXlsx')),
                  // HTML is a self-contained offline report (see templates/report.html).
                  h('button', { onClick: () => downloadExport('html', 'active') }, t('exportHtml')),
                  h('button', { onClick: () => downloadExport('md', 'all') }, `${t('exportMd')}（${t('exportAll')}）`),
                  h('button', { onClick: () => downloadExport('xlsx', 'all') }, `${t('exportXlsx')}（${t('exportAll')}）`),
                  h('button', { onClick: () => downloadExport('html', 'all') }, `${t('exportHtml')}（${t('exportAll')}）`),
                )
              : null,
          )

          const renderFocus = () => {
            const primary = focusPrimary
            const isDoing = focusPrimaryDoing
            const primaryMilestone = primary ? milestoneNodeOf(primary) : null
            // org v2: the version chip is informational — versions have no
            // own detail page, so it renders as a static chip.
            const primaryVersion = primary ? versionNodeOf(primary) : null
            const overviewHref = detailHref('overview')
            const primaryMilestoneHref = primaryMilestone ? detailHref(primaryMilestone.code === 'default' ? 'M-default' : primaryMilestone.code) : null
            const raw = primary ? String(primary.context?.goal || primary.notes || '').trim() : ''
            const description = raw.length > 160 ? `${raw.slice(0, 160)}…` : raw
            const reason = primary
              ? (isDoing ? t('focusReasonDoing') : t('focusReasonReady'))
                  .replace('{priority}', primary.priority || 'P2')
              : ''
            return h(
              'div',
              { className: 'dpt-focus' },
              h(
                'div',
                { className: 'dpt-focus-top' },
                h(
                  'div',
                  null,
                h('h2', { className: 'dpt-focus-title' }, primary ? t('focusTitle') : t('focusEmptyTitle')),
                  h('p', { className: 'dpt-focus-hint' }, primary ? reason : activeTasks.length ? t('focusEmptyQueue') : t('focusEmptyFirstHint')),
                ),
                h(
                  'div',
                  { className: 'dpt-focus-stats' },
                  h('span', { className: 'dpt-focus-stat' }, `${t('focusDoing')} ${focusCounts.doing}`),
                  h('span', { className: 'dpt-focus-stat' }, `${t('focusReady')} ${focusCounts.ready}`),
                  focusCounts.blocked ? h('span', { className: 'dpt-focus-stat' }, `${t('focusBlocked')} ${focusCounts.blocked}`) : null,
                ),
              ),
              h(
                'div',
                { className: 'dpt-focus-context' },
                h(
                  overviewHref ? 'a' : 'div',
                  {
                    className: 'dpt-focus-overview' + (overviewHref ? ' dpt-focus-overview--link' : ''),
                    'data-scope': 'overview',
                    title: overviewHref ? t('openOverview') : undefined,
                    ...(overviewHref ? taskLinkProps(overviewHref) : {}),
                  },
                  h('span', { className: 'dpt-focus-overview-icon' }, dtIcon('target')),
                  h(
                    'span',
                    { className: 'dpt-focus-overview-copy' },
                    h('span', { className: 'dpt-focus-overview-label' }, t('projectOverview')),
                    h('span', { className: 'dpt-focus-overview-meta' }, `${t('overallProgress')} ${focusOverall.done}/${focusOverall.total} · ${t('overviewHint')}`),
                  ),
                  overviewHref ? h('span', { className: 'dpt-focus-ctx-arrow', 'aria-hidden': 'true' }, '↗') : null,
                ),
                primaryMilestone && (primaryVersion || primaryMilestone.code !== 'default')
                  ? h(
                      'div',
                      { className: 'dpt-focus-scope' },
                      h('span', { className: 'dpt-focus-scope-label' }, t('currentScope')),
                      h(
                        'div',
                        { className: 'dpt-focus-scope-links' },
                        primaryVersion
                          ? h(
                              'span',
                              {
                                className: 'dpt-focus-scope-chip',
                                'data-scope': 'version',
                                title: primaryVersion.name && primaryVersion.name !== primaryVersion.code ? primaryVersion.name : undefined,
                              },
                              h('span', { className: 'dpt-focus-scope-kind' }, t('version')),
                              h('span', { className: 'dpt-focus-scope-name' }, nodeName(primaryVersion)),
                            )
                          : null,
                        h(
                          primaryMilestoneHref ? 'a' : 'span',
                          {
                            className: 'dpt-focus-scope-chip' + (primaryMilestoneHref ? ' dpt-focus-scope-chip--link' : ''),
                            'data-scope': 'milestone',
                            title: primaryMilestoneHref ? t('openMilestone') + ' · ' + primaryMilestone.code : undefined,
                            ...(primaryMilestoneHref ? taskLinkProps(primaryMilestoneHref) : {}),
                          },
                          h('span', { className: 'dpt-focus-scope-kind' }, t('milestone')),
                          h('span', { className: 'dpt-focus-scope-name' }, nodeName(primaryMilestone)),
                          primaryMilestoneHref ? h('span', { className: 'dpt-focus-ctx-arrow', 'aria-hidden': 'true' }, '↗') : null,
                        ),
                      ),
                    )
                  : null,
              ),
              primary
                ? h('div', { className: 'dpt-focus-primary' }, [
                    h(
                      taskHref(primary.id) ? 'a' : 'section',
                      {
                        key: 'card',
                        className: 'dpt-focus-card' + (taskHref(primary.id) ? ' dpt-focus-card--link' : ''),
                        'data-task': primary.id,
                        title: taskHref(primary.id) ? t('openDetail') : undefined,
                        ...(taskHref(primary.id) ? taskLinkProps(taskHref(primary.id)) : {}),
                      },
                      h(
                        'div',
                        { className: 'dpt-focus-meta' },
                        h('span', { className: 'dpt-focus-kicker' }, isDoing ? t('focusContinue') : t('focusDoNext')),
                        h('span', { className: 'dpt-code' }, primary.id),
                        h('span', { className: 'dpt-badge dpt-badge--' + primary.priority }, primary.priority),
                        primary.holder ? h('span', null, `${t('owner')} ${primary.holder}${primary.holderSession ? '@' + String(primary.holderSession).replace(/^session-/, '').slice(0, 8) : ''}`) : null,
                      ),
                      h('h3', { className: 'dpt-focus-task-title' }, primary.title),
                      description ? h('p', { className: 'dpt-focus-desc' }, description) : null,
                      h(
                        'div',
                        { className: 'dpt-focus-primary-actions' },
                        h('span', { className: 'dpt-focus-more' + (taskHref(primary.id) ? '' : ' dpt-focus-more--off') }, taskHref(primary.id) ? t('detail') + ' ↗' : t('detailUnavailable')),
                      ),
                    ),
                    canOpenTaskSession(primary)
                      ? h(
                          'div',
                          { key: 'session', className: 'dpt-focus-session-row' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dpt-focus-session-btn',
                              title: t('openInSession'),
                              onClick: (event) => {
                                if (event && typeof event.preventDefault === 'function') event.preventDefault()
                                if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
                                openTaskSession(primary)
                              },
                            },
                            t('openInSession'),
                          ),
                        )
                      : null,
                  ])
                : h(
                    'div',
                    { className: 'dpt-focus-empty' },
                    h('strong', null, activeTasks.length ? t('focusEmptyTitle') : t('focusEmptyFirst')),
                    h('span', null, activeTasks.length ? t('focusEmptyQueue') : t('focusEmptyFirstHint')),
                  ),
              focusAlternatives.length
                ? h(
                    'section',
                    { className: 'dpt-focus-next' },
                    h('div', { className: 'dpt-focus-next-head' }, t('focusNext')),
                    ...focusAlternatives.map((task) =>
                      h(
                        taskHref(task.id) ? 'a' : 'div',
                        { className: 'dpt-focus-next-row', key: task.id, title: taskHref(task.id) ? t('openDetail') + ' ' + task.id : t('detailUnavailable'), ...(taskHref(task.id) ? taskLinkProps(taskHref(task.id)) : {}) },
                        h('span', { className: 'dpt-code' }, task.id),
                        h('span', { className: 'dpt-focus-next-title' }, task.title),
                        h('span', { className: 'dpt-badge dpt-badge--' + task.priority }, task.priority),
                      ),
                    ),
                  )
                : null,
              h(
                'div',
                { className: 'dpt-focus-guide' },
                h('span', { className: 'dpt-focus-readonly' }, t('viewReadOnlyHint')),
              ),
            )
          }

          const renderPanorama = () => {
            const byParent = new Map()
            for (const task of allTasks) {
              if (!task.parentId) continue
              if (!byParent.has(task.parentId)) byParent.set(task.parentId, [])
              byParent.get(task.parentId).push(task)
            }
            const childrenAll = (task) => byParent.get(task.id) || []
            const isSummary = (task) => task.role === 'container' || childrenAll(task).length > 0
            const leafOwnerOf = (task) => task.holder || (task.status === 'done' ? task.doneBy : '') || ''
            const ownerKeyOf = (value) => String(value == null ? '' : value).trim().toLowerCase()
            const leavesOf = (task) => (isSummary(task) ? childrenAll(task).flatMap((child) => leavesOf(child)) : [task])
            const visibleLeaf = (task) => {
              const key = leafStatusOf(task).key
              const statusMatch = prefs.status === 'active' ? ACTIVE_STATUSES.has(key) : prefs.status === 'all' ? true : key === prefs.status
              if (!statusMatch) return false
              if (prefs.owner === 'all') return true
              const owner = ownerKeyOf(leafOwnerOf(task))
              if (prefs.owner === 'unassigned') return !owner
              return owner === prefs.owner
            }
            const visibleLeavesOf = (task) => (isSummary(task) ? childrenAll(task).flatMap(visibleLeavesOf) : visibleLeaf(task) ? [task] : [])
            const summarize = (leaves) => {
              const counts = { success: 0, debug: 0, warn: 0, error: 0, info: 0 }
              for (const leaf of leaves) counts[leafStatusOf(leaf).tone] += 1
              return { total: leaves.length, done: counts.success, counts }
            }
            const progressBar = (summary, large) =>
              h(
                'div',
                {
                  className: 'dpt-progress-track' + (large ? ' dpt-progress-track--lg' : ''),
                  role: 'progressbar',
                  'aria-valuemin': 0,
                  'aria-valuemax': summary.total,
                  'aria-valuenow': summary.done,
                },
                SEGMENT_ORDER.map((tone) => {
                  const count = summary.counts[tone]
                  if (!count) return null
                  return h('span', {
                    key: tone,
                    className: 'dpt-progress-seg dpt-tone--' + tone,
                    style: { width: `${(count * 100) / summary.total}%` },
                  })
                }),
              )
            const summaryMeta = (summary) =>
              h(
                'div',
                { className: 'dpt-pano-progress', title: t('progressTitle') },
                h('span', { className: 'dpt-pano-progress-value' }, `${summary.done}/${summary.total}`),
                progressBar(summary, false),
              )
            const toggleButton = (key, collapsedValue) =>
              h(
                'button',
                {
                  className: 'dpt-pano-caret',
                  title: collapsedValue ? t('treeToggleExpand') : t('treeToggleCollapse'),
                  'aria-expanded': !collapsedValue,
                  onClick: () => toggleTreeNode(key),
                },
                collapsedValue ? '▸' : '▾',
              )

            // Whole-scope progress always uses every leaf, independent of display filters.
            const overall = summarize(allTasks.filter((task) => !isSummary(task)))
            // Owner options are keyed case-insensitively: one person gets one option and one count.
            const ownerLabels = new Map()
            for (const task of allTasks.filter((candidate) => !isSummary(candidate))) {
              const raw = String(leafOwnerOf(task) || '').trim()
              const key = ownerKeyOf(raw)
              if (key && !ownerLabels.has(key)) ownerLabels.set(key, raw)
            }
            if (prefs.owner !== 'all' && prefs.owner !== 'unassigned' && !ownerLabels.has(prefs.owner)) ownerLabels.set(prefs.owner, prefs.owner)
            const ownerNames = [...ownerLabels.entries()].sort((left, right) => left[1].localeCompare(right[1], zh ? 'zh-CN' : 'en'))

            const statusRank = (task) => {
              const visible = visibleLeavesOf(task)
              if (!visible.length) return STATUS_ORDER.length
              return Math.min(...visible.map((leaf) => STATUS_ORDER.indexOf(leafStatusOf(leaf).key)))
            }
            const taskSort = (left, right) => {
              const byStatus = statusRank(left) - statusRank(right)
              if (byStatus !== 0) return byStatus
              if (prefs.sort === 'updated') {
                const byUpdated = String(right.updatedAt || '').localeCompare(String(left.updatedAt || ''))
                if (byUpdated !== 0) return byUpdated
              } else if (prefs.sort === 'created') {
                const byCreated = String(right.createdAt || '').localeCompare(String(left.createdAt || ''))
                if (byCreated !== 0) return byCreated
              } else {
                const byPriority = priorityRankOf(left.priority) - priorityRankOf(right.priority)
                if (byPriority !== 0) return byPriority
                const byUpdated = String(right.updatedAt || '').localeCompare(String(left.updatedAt || ''))
                if (byUpdated !== 0) return byUpdated
              }
              return String(left.id).localeCompare(String(right.id))
            }
            const renderLeaf = (task) => {
              if (!visibleLeaf(task)) return null
              const status = leafStatusOf(task)
              const owner = leafOwnerOf(task)
              const ownerDisplay = task.holder && task.holderSession ? `${task.holder}@${String(task.holderSession).replace(/^session-/, '').slice(0, 8)}` : owner
              const href = taskHref(task.id)
              return h(
                href ? 'a' : 'div',
                {
                  key: task.id,
                  className:
                    'dpt-pano-task-row dpt-task dpt-tone--' + status.tone +
                    (task.status === 'done' ? ' dpt-pano-task-row--done' : ''),
                  'data-level': 'task',
                  title: href ? t('openDetail') + ' ' + task.id : t('detailUnavailable'),
                  ...(href ? taskLinkProps(href) : {}),
                },
                h('span', { className: 'dpt-pano-status' }, h('span', { className: 'dpt-pano-status-dot' }), status.label),
                h('span', { className: 'dpt-pano-id' }, task.id),
                h('span', { className: 'dpt-pano-task-title' }, task.title),
                h(
                  'span',
                  { className: 'dpt-pano-meta' },
                  h('span', { className: 'dpt-badge dpt-badge--' + (task.priority || 'P2'), title: t('priority') }, task.priority || '—'),
                  owner ? h('span', { className: 'dpt-pano-owner', title: `${t('owner')} ${ownerDisplay}` }, ownerDisplay) : null,
                  task.status === 'done' && taskVersion(task) ? h('span', { className: 'dpt-pano-version', title: t('versionLabel') }, `${t('versionLabel')} ${taskVersion(task)}`) : null,
                  h('span', { className: 'dpt-pano-time', title: task.updatedAt || '' }, shortTime(task.updatedAt || task.statusChangedAt)),
                ),
              )
            }
            const renderTaskNode = (task) => {
              if (!isSummary(task)) return renderLeaf(task)
              const children = childrenAll(task).filter((child) => visibleLeavesOf(child).length > 0).sort(taskSort)
              if (!children.length) return null
              const key = 'task:' + task.id
              const isCollapsed = treeCollapsed.has(key)
              return h(
                'div',
                { key: task.id, className: 'dpt-pano-task-group', 'data-level': 'task-group' },
                h(
                  'div',
                  { className: 'dpt-pano-task-row dpt-pano-task-row--parent dpt-task' },
                  toggleButton(key, isCollapsed),
                  h(
                    taskHref(task.id) ? 'a' : 'div',
                    {
                      className: 'dpt-pano-link',
                      title: taskHref(task.id) ? t('openDetail') + ' ' + task.id : t('detailUnavailable'),
                      ...(taskHref(task.id) ? taskLinkProps(taskHref(task.id)) : {}),
                    },
                    h('span', { className: 'dpt-pano-kind' }, t('panoParent')),
                    h('span', { className: 'dpt-pano-id' }, task.id),
                    h('span', { className: 'dpt-pano-task-title' }, task.title),
                    summaryMeta(summarize(leavesOf(task))),
                  ),
                ),
                !isCollapsed ? h('div', { className: 'dpt-pano-children' }, children.map((child) => renderTaskNode(child)).filter(Boolean)) : null,
              )
            }
            // org v2 panorama: 版本 → 里程碑 → 任务. Legacy rows referencing a
            // missing milestone get a synthetic node so no task disappears;
            // milestones without a version render after the version groups.
            const viewMilestones = [...sortedMilestones]
            for (const task of allTasks) {
              const code = milestoneCodeOf(task)
              if (!viewMilestones.some((milestone) => milestone.code === code)) {
                viewMilestones.push({ code, name: task.milestoneName || code, versionCode: null, order: 999 })
              }
            }
            const viewMilestoneOrder = sortNodes(viewMilestones, 'default')
            const viewVersions = [...sortedVersions]
            for (const milestone of viewMilestones) {
              const code = milestone.versionCode
              if (code && !viewVersions.some((version) => version.code === code)) {
                viewVersions.push({ code, name: code, status: 'planning', order: 900 })
              }
            }
            const viewVersionOrder = sortNodes(viewVersions, null)
            const renderMilestone = (milestone) => {
              const tasksIn = allTasks.filter((task) => milestoneCodeOf(task) === milestone.code)
              if (!tasksIn.length) return null
              const ids = new Set(tasksIn.map((task) => task.id))
              const roots = tasksIn.filter((task) => !task.parentId || !ids.has(task.parentId)).filter((task) => visibleLeavesOf(task).length > 0).sort(taskSort)
              if (!roots.length) return null
              const key = 'milestone:' + milestone.code
              const isCollapsed = treeCollapsed.has(key)
              const milestoneHref = detailHref(milestone.code === 'default' ? 'M-default' : milestone.code)
              return h(
                'section',
                {
                  key: milestone.code,
                  className: 'dpt-pano-milestone' + (isCollapsed ? '' : ' dpt-pano-milestone--open'),
                  'data-level': 'milestone',
                  'data-milestone': milestone.code,
                  'aria-label': t('panoMilestone') + ' ' + nodeName(milestone),
                },
                h(
                  'div',
                  { className: 'dpt-pano-milestone-head', title: milestone.milestoneLabel || milestone.code },
                  toggleButton(key, isCollapsed),
                  h(
                    milestoneHref ? 'a' : 'div',
                    {
                      className: 'dpt-pano-link dpt-pano-scope-link' + (milestoneHref ? '' : ' dpt-pano-scope-link--static'),
                      'data-scope': 'milestone',
                      title: milestoneHref ? t('openMilestone') + ' · ' + milestone.code : undefined,
                      ...(milestoneHref ? taskLinkProps(milestoneHref) : {}),
                    },
                    h('span', { className: 'dpt-pano-kind' }, t('panoMilestone')),
                    h('span', { className: 'dpt-pano-milestone-name' }, nodeName(milestone)),
                    summaryMeta(summarize(tasksIn.filter((task) => !isSummary(task)))),
                    milestoneHref ? h('span', { className: 'dpt-pano-scope-open', 'aria-hidden': 'true', title: t('openMilestone') }, '↗') : null,
                  ),
                ),
                !isCollapsed
                  ? h(
                      'div',
                      { className: 'dpt-pano-body' },
                      h(
                        'div',
                        { className: 'dpt-pano-caption' },
                        h('span', { className: 'dpt-pano-caption-text' }, t('panoMilestoneTasks')),
                      ),
                      h('div', { className: 'dpt-pano-tasks' }, roots.map((task) => renderTaskNode(task)).filter(Boolean)),
                    )
                  : null,
              )
            }
            const renderVersion = (version) => {
              const tasksIn = allTasks.filter((task) => {
                const milestone = milestoneNodeOf(task)
                return Boolean(milestone && milestone.versionCode === version.code)
              })
              if (!tasksIn.length) return null
              const milestonesIn = viewMilestoneOrder.filter((milestone) => milestone.versionCode === version.code)
              const rendered = milestonesIn.map((milestone) => renderMilestone(milestone)).filter(Boolean)
              if (!rendered.length) return null
              const key = 'version:' + version.code
              const isCollapsed = treeCollapsed.has(key)
              const statusLabel = versionStatusLabel(version.status)
              return h(
                'section',
                {
                  key: version.code,
                  className:
                    'dpt-pano-versionbox' + (isCollapsed ? '' : ' dpt-pano-versionbox--open') +
                    (version.status === 'active' ? ' dpt-pano-versionbox--active' : ''),
                  'data-level': 'version',
                  'data-version': version.code,
                  'aria-label': t('panoVersion') + ' ' + nodeName(version),
                },
                h(
                  'div',
                  { className: 'dpt-pano-versionbox-head', title: version.code },
                  toggleButton(key, isCollapsed),
                  h(
                    'div',
                    { className: 'dpt-pano-link dpt-pano-scope-link dpt-pano-scope-link--static', 'data-scope': 'version' },
                    h('span', { className: 'dpt-pano-kind dpt-pano-kind--versionbox' }, t('panoVersion')),
                    h('span', { className: 'dpt-pano-versionbox-name' }, nodeName(version)),
                    statusLabel ? h('span', { className: 'dpt-pano-versionbox-status' }, statusLabel) : null,
                    summaryMeta(summarize(tasksIn.filter((task) => !isSummary(task)))),
                  ),
                ),
                !isCollapsed ? h('div', { className: 'dpt-pano-body' }, rendered) : null,
              )
            }

            if (!allTasks.length) {
              return h(
                'div',
                { className: 'dpt-panorama' },
                h('div', { className: 'dpt-pano-empty' }, h('strong', null, t('panoEmptyTitle')), h('span', null, t('panoEmptyHint'))),
              )
            }

            const statusChoices = [
              { key: 'active', label: t('filterActive'), tone: '' },
              { key: 'doing', label: t('panoDoing'), tone: 'debug' },
              { key: 'ready', label: t('panoReady'), tone: 'info' },
              { key: 'blocked', label: t('panoBlocked'), tone: 'warn' },
              { key: 'done', label: t('panoDone'), tone: 'success' },
              { key: 'cancelled', label: t('panoCancelled'), tone: 'error' },
              { key: 'all', label: t('filterAll'), tone: '' },
            ]
            const toolbar = h(
              'div',
              { className: 'dpt-pano-toolbar' },
              h(
                'div',
                { className: 'dpt-status-filter', role: 'radiogroup', 'aria-label': t('statusFilterLabel') },
                h('span', { className: 'dpt-status-filter-label' }, t('statusFilterLabel')),
                statusChoices.map((choice) => {
                  const chosen = prefs.status === choice.key
                  return h(
                    'button',
                    {
                      key: choice.key,
                      type: 'button',
                      role: 'radio',
                      'aria-checked': chosen,
                      className:
                        'dpt-status-btn' + (choice.tone ? ` dpt-tone--${choice.tone}` : ' dpt-status-btn--neutral') +
                        (chosen ? ' dpt-status-btn--on' : ''),
                      onClick: () => updatePrefs({ status: choice.key }),
                    },
                    h('span', { className: 'dpt-status-btn-dot' }),
                    choice.label,
                  )
                }),
              ),
              h(
                'div',
                { className: 'dpt-pano-prefs' },
                h(
                  'label',
                  { className: 'dpt-pref' },
                  h('span', null, t('ownerFilterLabel')),
                  h(
                    'select',
                    {
                      className: 'dpt-pref-select',
                      'data-pref': 'owner',
                      value: prefs.owner,
                      title: t('ownerFilterLabel'),
                      'aria-label': t('ownerFilterLabel'),
                      onChange: (event) => updatePrefs({ owner: event.target.value }),
                    },
                    h('option', { value: 'all' }, t('ownerAll')),
                    h('option', { value: 'unassigned' }, t('ownerUnassigned')),
                    ownerNames.map(([key, name]) => h('option', { key, value: key }, name)),
                  ),
                ),
              ),
            )
            const renderedVersions = viewVersionOrder.map((version) => renderVersion(version)).filter(Boolean)
            const renderedUnversioned = viewMilestoneOrder
              .filter((milestone) => !milestone.versionCode)
              .map((milestone) => renderMilestone(milestone))
              .filter(Boolean)
            const overviewHref = detailHref('overview')
            return h(
              'section',
              { className: 'dpt-panorama', 'aria-label': t('viewPanorama') },
              h(
                'div',
                { className: 'dpt-pano-hero' },
                h('div', null, h('h2', { className: 'dpt-pano-title' }, t('viewPanorama')), h('p', { className: 'dpt-pano-sub' }, t('panoSubtitle'))),
                h(
                  overviewHref ? 'a' : 'div',
                  {
                    className: 'dpt-pano-overall' + (overviewHref ? ' dpt-pano-overall--link' : ''),
                    'data-scope': 'overview',
                    title: overviewHref ? t('openOverview') : undefined,
                    ...(overviewHref ? taskLinkProps(overviewHref) : {}),
                  },
                  h(
                    'div',
                    { className: 'dpt-pano-overview-meta' },
                    h(
                      'span',
                      { className: 'dpt-pano-overview-label' },
                      h('span', null, t('panoOverall')),
                      overviewHref ? h('span', { className: 'dpt-pano-scope-open' }, t('projectOverview') + ' ↗') : null,
                    ),
                    h('span', { className: 'dpt-pano-overview-value' }, `${overall.done}/${overall.total}`),
                  ),
                  progressBar(overall, true),
                ),
              ),
              toolbar,
              renderedVersions.length || renderedUnversioned.length
                ? h('div', { className: 'dpt-pano-list' }, renderedVersions.concat(renderedUnversioned))
                : h('div', { className: 'dpt-pano-empty' }, h('strong', null, t('filteredEmptyTitle')), h('span', null, t('filteredEmptyHint'))),
            )
          }

          const isFocus = view === VIEW_FOCUS
          return h(
            'div',
            { className: 'dsh-project-task' },
            h(StyleTag),
            h(
              'div',
              { className: 'dpt-inner' },
              h(
                'header',
                { className: 'dpt-head' },
                h(
                  'div',
                  null,
                  h('h1', { className: 'dpt-title' }, t('title')),
                  h('p', { className: 'dpt-sub' }, board ? t('viewReadOnly') : t('loading')),
                ),
                h(
                  'div',
                  { className: 'dpt-actions' },
                  h(
                    'div',
                    { className: 'dpt-nav', role: 'group', 'aria-label': t('viewReadOnly') },
                    h(
                      'button',
                      { className: 'dpt-nav-btn' + (isFocus ? ' dpt-nav-btn--on' : ''), 'aria-pressed': isFocus, onClick: () => updatePrefs({ view: VIEW_FOCUS }) },
                      t('viewFocus'),
                    ),
                    h(
                      'button',
                      { className: 'dpt-nav-btn' + (!isFocus ? ' dpt-nav-btn--on' : ''), 'aria-pressed': !isFocus, onClick: () => updatePrefs({ view: VIEW_PANORAMA }) },
                      t('viewPanorama'),
                    ),
                  ),
                  exportMenu,
                  h('button', { className: 'dpt-btn', onClick: load }, t('refresh')),
                ),
              ),
              error ? h('div', { className: 'dpt-alert' }, error) : null,
              notice ? h('div', { className: 'dpt-notice dpt-notice--' + notice.kind }, notice.text) : null,
              board ? (isFocus ? renderFocus() : renderPanorama()) : h('p', { className: 'dpt-empty' }, t('loading')),
              exportOpen ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 44, background: 'transparent' }, onClick: () => setExportOpen(false) }) : null,
            ),
          )
        }

        /**
         * Native Settings → Task view: display preferences, usernames and
         * JSON backup/restore. Task content itself is never edited here.
         */
        function TaskSettings() {
          const [prefs, setPrefsState] = useState(readViewPrefs)
          const [settings, setSettings] = useState(null)
          const [globalName, setGlobalName] = useState('')
          const [projectName, setProjectName] = useState('')
          const [selectedId, setSelectedId] = useState('')
          const [modeInfo, setModeInfo] = useState(null)
          const [modeProfile, setModeProfile] = useState('')
          const [modeLimits, setModeLimits] = useState({})
          const [modePermissions, setModePermissions] = useState({})
          const [promptInfo, setPromptInfo] = useState(null)
          const [promptText, setPromptText] = useState('')
          const [hotVersionsInfo, setHotVersionsInfo] = useState(null)
          const [hotVersions, setHotVersions] = useState('')
          const [mcpInfo, setMcpInfo] = useState(null)
          const [mcpConfig, setMcpConfig] = useState(null)
          const [mcpToken, setMcpToken] = useState('')
          const [mcpClearToken, setMcpClearToken] = useState(false)
          const [mcpSync, setMcpSync] = useState(null)
          const [mcpSyncTransport, setMcpSyncTransport] = useState('stdio')
          const [mcpSyncTargets, setMcpSyncTargets] = useState({})
          const [mcpCopyFormat, setMcpCopyFormat] = useState('generic-json')
          const [settingsGroup, setSettingsGroup] = useState('task')
          const [busy, setBusy] = useState('')
          const [message, setMessage] = useState(null)
          const mounted = useRef(true)
          const fileInput = useRef(null)
          useEffect(() => () => { mounted.current = false }, [])

          const adoptSettings = (data, preferredId) => {
            setSettings(data)
            setGlobalName(data.globalUsername || '')
            const projects = data.projects || []
            const wanted = String(preferredId == null ? (selectedId || (data.selectedProjectId == null ? '' : data.selectedProjectId)) : preferredId)
            const selected = projects.find((project) => String(project.id) === wanted) || projects.find((project) => project.id === data.selectedProjectId) || projects[0] || null
            setSelectedId(selected ? String(selected.id) : '')
            setProjectName(selected ? selected.username || '' : '')
          }

          const adoptMode = (data) => {
            setModeInfo(data)
            setModeProfile(data.defaultProfile || '')
            setModeLimits({ ...(data.limits || {}) })
            setModePermissions({ ...(data.permissions || {}) })
          }

          const loadMode = useCallback(async (projectId) => {
            try {
              const data = await call('/settings/task-mode?projectId=' + encodeURIComponent(projectId == null ? activeTaskProject?.id || '' : projectId))
              if (mounted.current) adoptMode(data)
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [])

          const loadPrompt = useCallback(async (projectId) => {
            try {
              const data = await call('/settings/version-prompt?projectId=' + encodeURIComponent(projectId == null ? activeTaskProject?.id || '' : projectId))
              if (mounted.current) {
                setPromptInfo(data)
                setPromptText(data.prompt || '')
              }
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [])

          const loadHotVersions = useCallback(async (projectId) => {
            try {
              const data = await call('/settings/hot-versions?projectId=' + encodeURIComponent(projectId == null ? activeTaskProject?.id || '' : projectId))
              if (mounted.current) {
                setHotVersionsInfo(data)
                setHotVersions(String(data.hotVersions ?? ''))
              }
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [])

          const adoptMcp = useCallback((data, keepDraft) => {
            if (!mounted.current) return
            setMcpInfo(data)
            if (keepDraft) return
            setMcpConfig(data && data.config ? data.config : null)
            setMcpToken('')
            setMcpClearToken(false)
          }, [])

          const loadMcp = useCallback(async (keepDraft = false) => {
            try {
              const data = await call('/settings/mcp')
              adoptMcp(data, keepDraft)
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [adoptMcp])

          const adoptMcpSync = useCallback((data, keepDraft = false) => {
            if (!mounted.current) return
            setMcpSync(data)
            if (keepDraft) return
            const config = data && data.config ? data.config : {}
            setMcpSyncTransport(config.transport === 'http' ? 'http' : 'stdio')
            const targets = {}
            for (const target of config.targets || []) {
              if (!target || !target.id) continue
              targets[target.id] = { enabled: target.enabled === true, file: target.file || '' }
            }
            setMcpSyncTargets(targets)
          }, [])

          const loadMcpSync = useCallback(async (keepDraft = false) => {
            try {
              const data = await call('/settings/mcp-sync')
              adoptMcpSync(data, keepDraft)
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [adoptMcpSync])

          const loadSettings = useCallback(async () => {
            try {
              const data = await call('/settings?projectId=' + encodeURIComponent(activeTaskProject?.id || ''))
              if (!mounted.current) return
              adoptSettings(data)
              await loadMode(data.selectedProjectId)
              await loadPrompt(data.selectedProjectId)
              await loadHotVersions(data.selectedProjectId)
              await loadMcp()
              await loadMcpSync()
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [loadMode, loadPrompt, loadHotVersions, loadMcp, loadMcpSync])

          useEffect(() => {
            const off = subscribeViewPrefs(setPrefsState)
            loadSettings()
            return off
          }, [loadSettings])

          const change = (patch) => setPrefsState(saveViewPrefs({ ...prefs, ...patch }))
          const choice = (setting, value, label, current) =>
            h(
              'button',
              {
                key: value,
                type: 'button',
                role: 'radio',
                'aria-checked': current === value,
                'data-setting': setting,
                'data-value': value,
                className: 'dpt-settings-option' + (current === value ? ' dpt-settings-option--on' : ''),
                onClick: () => change({ [setting]: value }),
              },
              label,
            )
          const row = (setting, label, hint, choices) =>
            h(
              'div',
              { className: 'dpt-settings-row' },
              h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, label), h('span', { className: 'dpt-settings-hint' }, hint)),
              h(
                'div',
                { className: 'dpt-settings-control', role: 'radiogroup', 'aria-label': label },
                choices.map(([value, text]) => choice(setting, value, text, prefs[setting])),
              ),
            )

          const saveUsername = async (scope) => {
            setBusy(scope)
            setMessage(null)
            try {
              const body = scope === 'global'
                ? { scope, username: globalName }
                : { scope, projectId: Number(selectedId), username: projectName }
              const data = await call('/settings/username', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              })
              if (!mounted.current) return
              adoptSettings(data, selectedId)
              setMessage({ kind: 'ok', text: t('settingsSaved') })
              refreshTaskViews()
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const pickProject = (event) => {
            const id = String(event.target.value || '')
            setSelectedId(id)
            const selected = ((settings && settings.projects) || []).find((project) => String(project.id) === id)
            setProjectName(selected ? selected.username || '' : '')
            setMessage(null)
            loadMode(id)
            loadPrompt(id)
          }

          const chooseModeProfile = (id) => {
            setModeProfile(id)
            const profile = ((modeInfo && modeInfo.profiles) || []).find((item) => item.id === id)
            if (profile) {
              setModeLimits({ ...(profile.limits || {}) })
              setModePermissions({ ...(profile.permissions || {}) })
            }
            setMessage(null)
          }

          const saveTaskMode = async () => {
            if (!selectedId) {
              setMessage({ kind: 'err', text: t('settingsModeNeedProject') })
              return
            }
            if (!modeProfile) {
              setMessage({ kind: 'err', text: t('settingsModeNeedProfile') })
              return
            }
            setBusy('task-mode')
            setMessage(null)
            try {
              const payload = { projectId: Number(selectedId) }
              if (modeProfile) {
                payload.defaultProfile = modeProfile
                payload.limits = modeLimits
                const selectedProfile = ((modeInfo && modeInfo.profiles) || []).find((item) => item.id === modeProfile)
                if (selectedProfile && JSON.stringify(selectedProfile.permissions) !== JSON.stringify(modePermissions)) payload.permissions = modePermissions
              }
              const data = await call('/settings/task-mode', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload),
              })
              if (!mounted.current) return
              adoptMode(data)
              setMessage({ kind: 'ok', text: t('settingsModeSaved') })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const savePrompt = async (reset = false) => {
            if (!reset && !String(promptText || '').trim()) {
              setMessage({ kind: 'err', text: t('settingsPromptEmpty') })
              return
            }
            const key = reset ? 'prompt-reset' : 'prompt'
            setBusy(key)
            setMessage(null)
            try {
              const data = await call('/settings/version-prompt', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  ...(selectedId ? { projectId: Number(selectedId) } : {}),
                  ...(reset ? { reset: true } : { prompt: promptText }),
                }),
              })
              if (!mounted.current) return
              setPromptInfo(data)
              setPromptText(data.prompt || '')
              setMessage({ kind: 'ok', text: reset ? t('settingsPromptResetDone') : t('settingsPromptSaved') })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const saveHotVersions = async () => {
            const raw = String(hotVersions == null ? '' : hotVersions).trim()
            const n = Number(raw)
            const max = Number(hotVersionsInfo?.maxHotVersions ?? 20)
            if (raw === '' || !Number.isInteger(n) || n < 0 || n > max) {
              setMessage({ kind: 'err', text: t('settingsHotInvalid') })
              return
            }
            setBusy('hot-versions')
            setMessage(null)
            try {
              const data = await call('/settings/hot-versions', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ hotVersions: n, ...(selectedId ? { projectId: Number(selectedId) } : {}) }),
              })
              if (!mounted.current) return
              setHotVersionsInfo(data)
              setHotVersions(String(data.hotVersions ?? n))
              const failed = Array.isArray(data.affected) ? data.affected.filter((item) => item && item.error) : []
              if (failed.length) setMessage({ kind: 'err', text: `${t('settingsHotSaved')}: ${failed.map((item) => item.error).join('; ')}` })
              else setMessage({ kind: 'ok', text: t('settingsHotSaved') })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const setMcpHttp = (patch) => setMcpConfig((current) => (current ? { ...current, http: { ...current.http, ...patch } } : current))

          const saveMcp = async () => {
            if (!mcpConfig) return
            setBusy('mcp')
            setMessage(null)
            try {
              const http = mcpConfig.http || {}
              const payload = {
                enabled: Boolean(mcpConfig.enabled),
                dshTransport: mcpConfig.dshTransport === 'http' ? 'http' : 'stdio',
                http: {
                  host: String(http.host == null ? '' : http.host),
                  port: http.port === '' || http.port == null ? '' : http.port,
                  path: String(http.path == null ? '' : http.path),
                  allowRemote: Boolean(http.allowRemote),
                  ...(mcpClearToken ? { clearToken: true } : {}),
                  ...(!mcpClearToken && mcpToken ? { token: mcpToken } : {}),
                },
              }
              const data = await call('/settings/mcp', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload),
              })
              if (!mounted.current) return
              adoptMcp(data, false)
              setMessage({ kind: 'ok', text: t('settingsMcpSaved') })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const refreshMcp = async () => {
            setBusy('mcp-refresh')
            setMessage(null)
            try {
              await loadMcp(true)
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const updateMcpSyncTarget = (id, patch) => {
            setMcpSyncTargets((current) => ({
              ...current,
              [id]: { ...(current[id] || { enabled: false, file: '' }), ...patch },
            }))
          }

          const copyMcp = async () => {
            setBusy('mcp-copy')
            setMessage(null)
            try {
              const data = await call('/settings/mcp-sync', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'copy', format: mcpCopyFormat, transport: mcpSyncTransport }),
              })
              if (!data || typeof data.snippet !== 'string') throw new Error(t('settingsMcpCopyUnsupported'))
              if (!(await writeClipboard(data.snippet))) throw new Error(t('settingsMcpCopyUnsupported'))
              if (!mounted.current) return
              const label = data.label || data.format || mcpCopyFormat
              setMessage({
                kind: 'ok',
                text: t('settingsMcpCopied').replace('{format}', label) + (data.containsSecret ? ' ' + t('settingsMcpCopySecret') : ''),
              })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const syncMcpExternal = async () => {
            const selected = Object.values(mcpSyncTargets).filter((target) => target && target.enabled === true)
            if (!selected.length) {
              setMessage({ kind: 'err', text: t('settingsMcpSyncNone') })
              return
            }
            setBusy('mcp-sync')
            setMessage(null)
            try {
              const data = await call('/settings/mcp-sync', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'sync', transport: mcpSyncTransport, targets: mcpSyncTargets }),
              })
              if (!mounted.current) return
              if (data.view) adoptMcpSync(data.view, false)
              setMessage({ kind: 'ok', text: t('settingsMcpSynced').replace('{count}', String((data.results || []).length)) })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const syncMcpDsh = async () => {
            setBusy('mcp-sync-dsh')
            setMessage(null)
            try {
              const data = await call('/settings/mcp-sync', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'dsh', transport: mcpSyncTransport }),
              })
              if (!mounted.current) return
              if (data.view) adoptMcpSync(data.view, false)
              const key = data.action === 'already-registered'
                ? 'settingsMcpSyncDshAlready'
                : data.action === 'updated'
                  ? 'settingsMcpSyncDshUpdated'
                  : 'settingsMcpSyncDshInserted'
              setMessage({ kind: 'ok', text: t(key) })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const exportBackup = async () => {
            if (!selectedId) {
              setMessage({ kind: 'err', text: t('settingsNeedProject') })
              return
            }
            setBusy('export')
            setMessage(null)
            try {
              const response = await window.fetch(`${BASE}/settings/export?projectId=${encodeURIComponent(selectedId)}`, {
                headers: { 'x-dsh-project-task-client': '1' },
              })
              // A successful backup is itself JSON sent as an attachment;
              // failures use a non-2xx JSON payload instead.
              if (!response.ok) {
                let text = `HTTP ${response.status}`
                try {
                  const payload = await response.json()
                  if (payload && payload.message) text = payload.message
                } catch { /* keep the HTTP status */ }
                throw new Error(text)
              }
              const blob = await response.blob()
              const disposition = response.headers.get('content-disposition') || ''
              const match = /filename="([^"]+)"/.exec(disposition)
              const filename = match ? decodeURIComponent(match[1]) : 'ptask-backup.json'
              const url = URL.createObjectURL(blob)
              const anchor = document.createElement('a')
              anchor.href = url
              anchor.download = filename
              document.body.appendChild(anchor)
              anchor.click()
              anchor.remove()
              URL.revokeObjectURL(url)
              if (mounted.current) setMessage({ kind: 'ok', text: t('settingsExportDone') })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const importBackup = async (event) => {
            const input = event.target
            const file = input.files && input.files[0]
            if (!file) return
            if (!selectedId) {
              setMessage({ kind: 'err', text: t('settingsNeedProject') })
              input.value = ''
              return
            }
            if (typeof window.confirm === 'function' && !window.confirm(t('settingsImportConfirm'))) {
              input.value = ''
              return
            }
            setBusy('import')
            setMessage(null)
            try {
              const text = await file.text()
              const data = await call('/settings/import', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ projectId: Number(selectedId), text }),
              })
              if (!mounted.current) return
              adoptSettings(data.settings || data, selectedId)
              setMessage({ kind: 'ok', text: `${t('settingsImportDone')}（${data.tasks} / ${data.archived}）` })
              refreshTaskViews()
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
              try { input.value = '' } catch { /* ignored */ }
            }
          }

          const projects = (settings && settings.projects) || []
          const modeProfiles = (modeInfo && modeInfo.profiles) || []
          const modeGroups = (modeInfo && modeInfo.groups) || []
          const permissionLabel = (value) => t(({ ask: 'settingsPermissionAsk', notify: 'settingsPermissionNotify', self: 'settingsPermissionSelf' })[value] || 'settingsPermissionAsk')
          const boolSetting = (field, label, hint, checked, onChange, disabled) =>
            h(
              'div',
              { className: 'dpt-settings-row' },
              h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, label), h('span', { className: 'dpt-settings-hint' }, hint)),
              h('input', { type: 'checkbox', 'data-field': field, checked: Boolean(checked), disabled: Boolean(disabled), onChange: (event) => onChange(event.target.checked) }),
            )
          const numberSetting = (field, label, hint, value, min, max, onChange) =>
            h(
              'div',
              { className: 'dpt-settings-row' },
              h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, label), h('span', { className: 'dpt-settings-hint' }, hint)),
              h('input', { type: 'number', className: 'dpt-settings-input', 'data-field': field, min, max, value: value == null ? '' : value, onChange: (event) => onChange(Number(event.target.value)) }),
            )
          const selectSetting = (field, label, hint, value, options, onChange) =>
            h(
              'div',
              { className: 'dpt-settings-row' },
              h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, label), h('span', { className: 'dpt-settings-hint' }, hint)),
              h('select', { className: 'dpt-settings-select', 'data-field': field, value: value == null ? '' : String(value), onChange: (event) => onChange(event.target.value) }, options.map(([optionValue, text]) => h('option', { key: optionValue, value: optionValue }, text))),
            )
          const mcpRuntime = (mcpInfo && mcpInfo.runtime) || {}
          const mcpRuntimeLabel = (() => {
            if (mcpRuntime.state === 'ready' && mcpRuntime.running) return t('settingsMcpRuntimeRunning')
            if (mcpRuntime.state === 'starting') return t('settingsMcpRuntimeStarting')
            if (mcpRuntime.state === 'error') return t('settingsMcpRuntimeError')
            if (mcpRuntime.state === 'stale') return t('settingsMcpRuntimeStale')
            if (mcpConfig && mcpConfig.enabled === false) return t('settingsMcpRuntimeDisabled')
            return t('settingsMcpRuntimeStopped')
          })()
          const mcpSyncDsh = mcpSync && mcpSync.dsh ? mcpSync.dsh : null
          const mcpSyncDshLabel = (() => {
            if (!mcpSync) return t('settingsMcpSyncDshChecking')
            if (!mcpSyncDsh) return t('settingsMcpSyncDshUnavailable')
            if (mcpSyncDsh.autoRegistered) return t('settingsMcpSyncDshAuto')
            if (!mcpSyncDsh.available) return t('settingsMcpSyncDshUnavailable')
            return `${t('settingsMcpSyncDshPath')}: ${mcpSyncDsh.patchFile || '—'}`
          })()
          const settingsGroups = [
            ['task', t('settingsGroupTask')],
            ['content', t('settingsGroupContent')],
            ['mcp', t('settingsGroupMcp')],
            ['data', t('settingsGroupData')],
          ]
          const chooseSettingsGroup = (group) => {
            setSettingsGroup(group)
            setMessage(null)
          }
          return h(
            'section',
            { className: 'dpt-settings', 'aria-label': t('settingsTitle') },
            h(StyleTag),
            h(
              'header',
              { className: 'dpt-settings-head' },
              h('h2', { className: 'dpt-settings-title' }, t('settingsTitle')),
              h('p', { className: 'dpt-settings-sub' }, t('settingsSubtitle')),
            ),
            h(
              'div',
              { className: 'dpt-settings-tabs', role: 'group', 'aria-label': t('settingsGroupsLabel') },
              settingsGroups.map(([id, label]) => h('button', {
                key: id,
                type: 'button',
                className: 'dpt-settings-tab' + (settingsGroup === id ? ' dpt-settings-tab--on' : ''),
                'data-settings-tab': id,
                'aria-pressed': settingsGroup === id,
                onClick: () => chooseSettingsGroup(id),
              }, label)),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'task-mode', hidden: settingsGroup !== 'task' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsModeTitle')),
              h(
                'div',
                { className: 'dpt-settings-card dpt-mode-card' },
                h(
                  'div',
                  { className: 'dpt-settings-row dpt-mode-primary' },
                  h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, t('settingsModeProfileLabel')), h('span', { className: 'dpt-settings-hint' }, t('settingsModeProfileHint'))),
                  h(
                    'div',
                    { className: 'dpt-settings-form' },
                    h(
                      'select',
                      { className: 'dpt-settings-select', 'data-field': 'mode-profile', value: modeProfile, onChange: (event) => chooseModeProfile(event.target.value) },
                      [h('option', { key: '', value: '' }, t('settingsModeProfileNone')), ...modeProfiles.map((profile) => h('option', { key: profile.id, value: profile.id }, profile.builtin ? profile.name : `${profile.name}${t('settingsModeCustomSuffix')}`))],
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'dpt-settings-grid' },
                  h('label', { className: 'dpt-settings-field' }, h('span', { className: 'dpt-settings-label' }, t('settingsLimitStopLabel')),
                    h('select', { className: 'dpt-settings-select', 'data-field': 'limit-stop-after', value: modeLimits.stopAfter || 'milestone', onChange: (event) => { const stopAfter = event.target.value; setModeLimits({ ...modeLimits, stopAfter, ...(stopAfter === 'goal' ? { autoContinue: false } : {}) }) } }, [['task', t('settingsLimitStopTask')], ['milestone', t('settingsLimitStopMilestone')], ['goal', t('settingsLimitStopGoal')]].map(([value, text]) => h('option', { key: value, value }, text)))),
                  h('label', { className: 'dpt-settings-field dpt-settings-check', title: t('settingsLimitAutoHint') },
                    h('input', { type: 'checkbox', 'data-field': 'limit-auto-continue', checked: Boolean(modeLimits.autoContinue), disabled: (modeLimits.stopAfter || 'milestone') === 'goal', onChange: (event) => setModeLimits({ ...modeLimits, autoContinue: event.target.checked }) }),
                    h('span', {}, t('settingsLimitAutoLabel')),
                  ),
                  h('label', { className: 'dpt-settings-field' }, h('span', { className: 'dpt-settings-label' }, t('settingsLimitParallelLabel')),
                    h('input', { type: 'number', className: 'dpt-settings-input', 'data-field': 'limit-max-parallel', min: 1, max: 8, value: modeLimits.maxParallel == null ? '' : modeLimits.maxParallel, onChange: (event) => setModeLimits({ ...modeLimits, maxParallel: Number(event.target.value) }) })),
                  h('label', { className: 'dpt-settings-field' }, h('span', { className: 'dpt-settings-label' }, t('settingsLimitAttemptsLabel')),
                    h('input', { type: 'number', className: 'dpt-settings-input', 'data-field': 'limit-max-attempts', min: 1, max: 20, value: modeLimits.maxAttempts == null ? '' : modeLimits.maxAttempts, onChange: (event) => setModeLimits({ ...modeLimits, maxAttempts: Number(event.target.value) }) })),
                ),
                modeInfo && modeInfo.notice ? h('p', { className: 'dpt-settings-foot dpt-mode-notice' }, modeInfo.notice) : null,
              ),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'permissions', hidden: settingsGroup !== 'task' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsPermissionsTitle')),
              h(
                'div',
                { className: 'dpt-settings-card dpt-permission-card' },
                modeGroups.map((group) => h(
                  'div',
                  { key: group.key, className: 'dpt-permission-group', 'data-permission-group': group.key },
                  h('div', { className: 'dpt-permission-group-title' }, group.label),
                  h('div', { className: 'dpt-permission-grid' }, group.items.map((item) => h(
                    'label',
                    { className: 'dpt-settings-field', key: item.key, 'data-permission-row': item.key, title: item.label },
                    h('span', { className: 'dpt-field-label' }, item.label),
                    h('select', { className: 'dpt-settings-select', 'data-permission': item.key, value: modePermissions[item.key] || 'ask', onChange: (event) => setModePermissions({ ...modePermissions, [item.key]: event.target.value }) }, ['ask', 'notify', 'self'].map((value) => h('option', { key: value, value }, permissionLabel(value)))),
                  ))),
                )),
              ),
              h('p', { className: 'dpt-settings-foot' }, t('settingsPermissionsHint')),
            ),
            h(
              'div',
              { className: 'dpt-settings-actions', 'data-section': 'task-actions', hidden: settingsGroup !== 'task' },
              h('button', { type: 'button', className: 'dpt-settings-action dpt-settings-action--primary', 'data-action': 'save-task-mode', disabled: Boolean(busy) || !selectedId, onClick: saveTaskMode }, busy === 'task-mode' ? t('settingsModeSaving') : t('settingsModeSave')),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'version-prompt', hidden: settingsGroup !== 'content' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsPromptTitle')),
              h(
                'div',
                { className: 'dpt-settings-card dpt-prompt-card' },
                h(
                  'div',
                  { className: 'dpt-settings-row dpt-prompt-copy' },
                  h(
                    'div',
                    { className: 'dpt-settings-copy' },
                    h('label', { className: 'dpt-settings-label', htmlFor: 'dpt-version-prompt' }, t('settingsPromptLabel')),
                    h('span', { className: 'dpt-settings-hint' }, t('settingsPromptHint')),
                    promptInfo ? h('span', { className: 'dpt-prompt-meta', 'data-field': 'version-prompt-source' }, `${promptInfo.custom ? t('settingsPromptSourceCustom') : t('settingsPromptSourceDefault')} · ${t('settingsPromptStorage')}`) : null,
                  ),
                ),
                h('textarea', {
                  id: 'dpt-version-prompt',
                  className: 'dpt-settings-textarea',
                  'data-field': 'version-prompt',
                  rows: 14,
                  spellCheck: false,
                  value: promptText,
                  disabled: Boolean(busy) || !promptInfo,
                  onChange: (event) => setPromptText(event.target.value),
                }),
                h(
                  'div',
                  { className: 'dpt-settings-actions dpt-prompt-actions' },
                  h(
                    'button',
                    { type: 'button', className: 'dpt-settings-action dpt-settings-action--primary', 'data-action': 'save-version-prompt', disabled: Boolean(busy) || !promptInfo || !String(promptText || '').trim(), onClick: () => savePrompt(false) },
                    busy === 'prompt' ? t('settingsPromptSaving') : t('settingsPromptSave'),
                  ),
                  h(
                    'button',
                    { type: 'button', className: 'dpt-settings-action', 'data-action': 'reset-version-prompt', disabled: Boolean(busy) || !promptInfo, onClick: () => savePrompt(true) },
                    busy === 'prompt-reset' ? t('settingsPromptResetting') : t('settingsPromptReset'),
                  ),
                ),
              ),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'hot-versions', hidden: settingsGroup !== 'content' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsHotTitle')),
              h(
                'div',
                { className: 'dpt-settings-card' },
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h(
                    'div',
                    { className: 'dpt-settings-copy' },
                    h('label', { className: 'dpt-settings-label', htmlFor: 'dpt-hot-versions' }, t('settingsHotLabel')),
                    h('span', { className: 'dpt-settings-hint' }, t('settingsHotHint')),
                    hotVersionsInfo ? h('span', { className: 'dpt-prompt-meta', 'data-field': 'hot-versions-meta' }, `${t('settingsHotRange')} · ${hotVersionsInfo.hot && hotVersionsInfo.hot.length ? hotVersionsInfo.hot.join(', ') : '—'} · ${t('settingsHotStorage')}`) : null,
                  ),
                  h(
                    'div',
                    { className: 'dpt-settings-control' },
                    h('input', {
                      id: 'dpt-hot-versions',
                      type: 'number',
                      className: 'dpt-settings-input',
                      'data-field': 'hot-versions',
                      min: 0,
                      max: hotVersionsInfo?.maxHotVersions ?? 20,
                      step: 1,
                      value: hotVersions,
                      disabled: Boolean(busy) || !hotVersionsInfo,
                      onChange: (event) => setHotVersions(event.target.value),
                    }),
                  ),
                ),
                h(
                  'div',
                  { className: 'dpt-settings-actions' },
                  h(
                    'button',
                    { type: 'button', className: 'dpt-settings-action dpt-settings-action--primary', 'data-action': 'save-hot-versions', disabled: Boolean(busy) || !hotVersionsInfo, onClick: saveHotVersions },
                    busy === 'hot-versions' ? t('settingsHotSaving') : t('settingsHotSave'),
                  ),
                ),
              ),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'mcp', hidden: settingsGroup !== 'mcp' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsMcpTitle')),
              mcpConfig
                ? h(
                    'div',
                    { className: 'dpt-settings-card' },
                    mcpInfo && mcpInfo.configError
                      ? h('p', { className: 'dpt-settings-message dpt-settings-message--err', 'data-field': 'mcp-config-error' }, `${t('settingsMcpConfigError')} — ${mcpInfo.configError}`)
                      : null,
                    h(
                      'div',
                      { className: 'dpt-settings-row' },
                      h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpEnabled')), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpEnabledHint'))),
                      h('label', { className: 'dpt-settings-check' }, h('input', { type: 'checkbox', 'data-field': 'mcp-enabled', checked: Boolean(mcpConfig.enabled), onChange: (event) => setMcpConfig((current) => (current ? { ...current, enabled: event.target.checked } : current)) }), h('span', {}, t('settingsMcpEnabledCheck'))),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-grid' },
                      h('label', { className: 'dpt-settings-field' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpTransportLabel')), h('select', { className: 'dpt-settings-select', 'data-field': 'mcp-transport', value: mcpConfig.dshTransport, onChange: (event) => setMcpConfig((current) => (current ? { ...current, dshTransport: event.target.value } : current)) }, [['stdio', t('settingsMcpTransportStdio')], ['http', t('settingsMcpTransportHttp')]].map(([value, text]) => h('option', { key: value, value }, text))), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpTransportHint'))),
                      h('label', { className: 'dpt-settings-field' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpHostLabel')), h('input', { className: 'dpt-settings-input', 'data-field': 'mcp-host', type: 'text', value: mcpConfig.http.host == null ? '' : mcpConfig.http.host, onChange: (event) => setMcpHttp({ host: event.target.value }) }), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpHostHint'))),
                      h('label', { className: 'dpt-settings-field' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpPortLabel')), h('input', { className: 'dpt-settings-input', 'data-field': 'mcp-port', type: 'number', min: 1024, max: 65535, step: 1, value: mcpConfig.http.port == null ? '' : mcpConfig.http.port, onChange: (event) => setMcpHttp({ port: event.target.value }) }), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpPortHint'))),
                      h('label', { className: 'dpt-settings-field' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpPathLabel')), h('input', { className: 'dpt-settings-input', 'data-field': 'mcp-path', type: 'text', value: mcpConfig.http.path == null ? '' : mcpConfig.http.path, onChange: (event) => setMcpHttp({ path: event.target.value }) }), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpPathHint'))),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-row' },
                      h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpRemoteLabel')), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpRemoteHint'))),
                      h('label', { className: 'dpt-settings-check' }, h('input', { type: 'checkbox', 'data-field': 'mcp-allow-remote', checked: Boolean(mcpConfig.http.allowRemote), onChange: (event) => setMcpHttp({ allowRemote: event.target.checked }) }), h('span', {}, t('settingsMcpRemoteCheck'))),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-row' },
                      h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpTokenLabel')), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpTokenHint')), h('span', { className: 'dpt-prompt-meta', 'data-field': 'mcp-token-state' }, mcpConfig.http.tokenSet ? t('settingsMcpTokenSet') : t('settingsMcpTokenUnset'))),
                      h(
                        'div',
                        { className: 'dpt-settings-form' },
                        h('input', { className: 'dpt-settings-input', 'data-field': 'mcp-token', type: 'password', autoComplete: 'new-password', placeholder: mcpConfig.http.tokenSet ? t('settingsMcpTokenKeep') : t('settingsMcpTokenSetPlaceholder'), value: mcpToken, disabled: Boolean(busy) || mcpClearToken, onChange: (event) => { setMcpToken(event.target.value); if (event.target.value) setMcpClearToken(false) } }),
                        mcpConfig.http.tokenSet ? h('label', { className: 'dpt-settings-check' }, h('input', { type: 'checkbox', 'data-field': 'mcp-clear-token', checked: mcpClearToken, onChange: (event) => { setMcpClearToken(event.target.checked); if (event.target.checked) setMcpToken('') } }), h('span', {}, t('settingsMcpTokenClear'))) : null,
                      ),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-actions' },
                      h('button', { type: 'button', className: 'dpt-settings-action dpt-settings-action--primary', 'data-action': 'save-mcp', disabled: Boolean(busy) || !mcpConfig, onClick: saveMcp }, busy === 'mcp' ? t('settingsMcpSaving') : t('settingsMcpSave')),
                    ),
                  )
                : h('p', { className: 'dpt-settings-foot' }, t('settingsMcpLoading')),
              h(
                'div',
                { className: 'dpt-settings-card', 'data-mcp-runtime': mcpRuntime.state || 'not-running' },
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpRuntimeTitle')), h('span', { className: 'dpt-settings-hint' }, t('settingsMcpRuntimeSource'))),
                  h('div', { className: 'dpt-settings-form' }, h('button', { type: 'button', className: 'dpt-settings-action', 'data-action': 'refresh-mcp', disabled: Boolean(busy), onClick: refreshMcp }, busy === 'mcp-refresh' ? t('settingsMcpRefreshing') : t('settingsMcpRefresh'))),
                ),
                mcpInfo && mcpInfo.mcpManagerAvailable === false ? h('p', { className: 'dpt-settings-message dpt-settings-message--err', 'data-field': 'mcp-no-manager' }, t('settingsMcpNoManager')) : null,
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-label' }, t('settingsMcpRuntimeStatusLabel')), h('span', { className: 'dpt-settings-hint', 'data-field': 'mcp-runtime-state' }, mcpRuntimeLabel)),
                  h('div', { className: 'dpt-settings-form' }, h('span', { className: 'dpt-settings-hint', 'data-field': 'mcp-runtime-url' }, `${t('settingsMcpRuntimeUrl')}: ${mcpRuntime.url || '—'}`)),
                ),
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-hint', 'data-field': 'mcp-runtime-pid' }, `${t('settingsMcpRuntimePid')}: ${mcpRuntime.pid == null ? '—' : mcpRuntime.pid}`), h('span', { className: 'dpt-settings-hint', 'data-field': 'mcp-runtime-updated' }, `${t('settingsMcpRuntimeUpdated')}: ${mcpRuntime.updatedAt ? shortTime(mcpRuntime.updatedAt) : '—'}`)),
                ),
                mcpRuntime.applyError ? h('p', { className: 'dpt-settings-message dpt-settings-message--err', 'data-field': 'mcp-apply-error' }, `${t('settingsMcpApplyError')} — ${mcpRuntime.applyError}`) : null,
              ),
              mcpSync
                ? h(
                    'div',
                    { className: 'dpt-settings-card', 'data-section': 'mcp-sync' },
                    h(
                      'div',
                      { className: 'dpt-settings-sync-head' },
                      h('span', { className: 'dpt-settings-label' }, t('settingsMcpSyncTitle')),
                      h('span', { className: 'dpt-settings-hint' }, t('settingsMcpSyncHint')),
                    ),
                    mcpSync.config && mcpSync.config.enabled === false
                      ? h('p', { className: 'dpt-settings-message dpt-settings-message--err', 'data-field': 'mcp-sync-disabled' }, t('settingsMcpSyncDisabled'))
                      : null,
                    h(
                      'div',
                      { className: 'dpt-settings-grid' },
                      h(
                        'label',
                        { className: 'dpt-settings-field' },
                        h('span', { className: 'dpt-settings-label' }, t('settingsMcpSyncTransportLabel')),
                        h(
                          'select',
                          { className: 'dpt-settings-select', 'data-field': 'mcp-sync-transport', value: mcpSyncTransport, disabled: Boolean(busy), onChange: (event) => setMcpSyncTransport(event.target.value === 'http' ? 'http' : 'stdio') },
                          [['stdio', t('settingsMcpSyncStdio')], ['http', t('settingsMcpSyncHttp')]].map(([value, text]) => h('option', { key: value, value }, text)),
                        ),
                        h('span', { className: 'dpt-settings-hint' }, t('settingsMcpSyncTransportHint')),
                      ),
                      h(
                        'div',
                        { className: 'dpt-settings-field' },
                        h('span', { className: 'dpt-settings-label' }, t('settingsMcpCopyLabel')),
                        h(
                          'div',
                          { className: 'dpt-settings-form' },
                          h(
                            'select',
                            { className: 'dpt-settings-select', 'data-field': 'mcp-sync-format', value: mcpCopyFormat, disabled: Boolean(busy), onChange: (event) => setMcpCopyFormat(event.target.value) },
                            (mcpSync.copyFormats || []).map((format) => h('option', { key: format.id, value: format.id }, format.label)),
                          ),
                          h('button', { type: 'button', className: 'dpt-settings-action', 'data-action': 'copy-mcp', disabled: Boolean(busy), onClick: copyMcp }, busy === 'mcp-copy' ? t('settingsMcpCopyBusy') : t('settingsMcpCopyAction')),
                        ),
                        h('span', { className: 'dpt-settings-hint' }, t('settingsMcpCopyHint')),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-row' },
                      h(
                        'div',
                        { className: 'dpt-settings-copy' },
                        h('span', { className: 'dpt-settings-label' }, t('settingsMcpSyncAgentsLabel')),
                        h('span', { className: 'dpt-settings-hint' }, t('settingsMcpSyncAgentsHint')),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-sync-agents' },
                      ((mcpSync.config && mcpSync.config.targets) || []).map((target) => {
                        const draft = mcpSyncTargets[target.id] || { enabled: target.enabled === true, file: target.file || '' }
                        return h(
                          'div',
                          { key: target.id, className: 'dpt-settings-sync-target', 'data-agent': target.id },
                          h(
                            'label',
                            { className: 'dpt-settings-check' },
                            h('input', { type: 'checkbox', 'data-field': `mcp-sync-agent-${target.id}`, checked: draft.enabled === true, disabled: Boolean(busy), onChange: (event) => updateMcpSyncTarget(target.id, { enabled: event.target.checked }) }),
                            h('span', {}, target.label || target.id),
                          ),
                          h('input', { type: 'text', className: 'dpt-settings-input', 'data-field': `mcp-sync-agent-${target.id}-file`, value: draft.file || '', disabled: Boolean(busy), 'aria-label': `${target.label || target.id} ${t('settingsMcpSyncFileLabel')}`, onChange: (event) => updateMcpSyncTarget(target.id, { file: event.target.value }) }),
                        )
                      }),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-actions dpt-settings-sync-actions' },
                      h('button', { type: 'button', className: 'dpt-settings-action dpt-settings-action--primary', 'data-action': 'sync-mcp-external', disabled: Boolean(busy), onClick: syncMcpExternal }, busy === 'mcp-sync' ? t('settingsMcpSyncExternalBusy') : t('settingsMcpSyncExternalAction')),
                      h('button', { type: 'button', className: 'dpt-settings-action', 'data-action': 'sync-mcp-dsh', disabled: Boolean(busy) || Boolean(mcpSyncDsh && !mcpSyncDsh.available), onClick: syncMcpDsh }, busy === 'mcp-sync-dsh' ? t('settingsMcpSyncDshBusy') : t('settingsMcpSyncDshAction')),
                    ),
                    h(
                      'div',
                      { className: 'dpt-settings-row' },
                      h(
                        'div',
                        { className: 'dpt-settings-copy' },
                        h('span', { className: 'dpt-settings-label' }, t('settingsMcpSyncDshTitle')),
                        h('span', { className: 'dpt-settings-hint' }, t('settingsMcpSyncDshHint')),
                        h('span', { className: 'dpt-settings-hint', 'data-field': 'mcp-sync-dsh-info' }, mcpSyncDshLabel + (mcpSyncDsh && mcpSyncDsh.message ? ` · ${mcpSyncDsh.message}` : '')),
                      ),
                    ),
                  )
                : null,
              mcpInfo ? h('p', { className: 'dpt-settings-foot', 'data-field': 'mcp-storage' }, `${t('settingsMcpStorage')}: ${mcpInfo.storage} · ${t('settingsMcpStateStorage')}: ${mcpInfo.stateStorage}`) : null,
              h('p', { className: 'dpt-settings-foot' }, t('settingsMcpHint')),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'view', hidden: settingsGroup !== 'data' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsViewSectionTitle')),
              h(
                'div',
                { className: 'dpt-settings-card' },
                row('view', t('settingsViewLabel'), t('settingsViewHint'), [
                  [VIEW_FOCUS, t('viewFocus')],
                  [VIEW_PANORAMA, t('viewPanorama')],
                ]),
                row('sort', t('settingsSortLabel'), t('settingsSortHint'), [
                  ['priority', t('sortPriority')],
                  ['updated', t('sortUpdated')],
                  ['created', t('sortCreated')],
                ]),
              ),
              h('p', { className: 'dpt-settings-foot' }, t('settingsFoot')),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'identity', hidden: settingsGroup !== 'data' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsAccountTitle')),
              h(
                'div',
                { className: 'dpt-settings-card' },
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h('div', { className: 'dpt-settings-copy' }, h('label', { className: 'dpt-settings-label', htmlFor: 'dpt-global-username' }, t('settingsGlobalLabel')), h('span', { className: 'dpt-settings-hint' }, t('settingsGlobalHint'))),
                  h(
                    'div',
                    { className: 'dpt-settings-form' },
                    h('input', { id: 'dpt-global-username', className: 'dpt-settings-input', 'data-field': 'global-username', type: 'text', maxLength: 80, placeholder: t('settingsGlobalPlaceholder'), value: globalName, onChange: (event) => setGlobalName(event.target.value) }),
                    h('button', { type: 'button', className: 'dpt-settings-action', 'data-action': 'save-global-username', disabled: Boolean(busy) || !settings, onClick: () => saveUsername('global') }, t('settingsSaveGlobal')),
                  ),
                ),
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h('div', { className: 'dpt-settings-copy' }, h('label', { className: 'dpt-settings-label', htmlFor: 'dpt-project-picker' }, t('settingsProjectsLabel')), h('span', { className: 'dpt-settings-hint' }, t('settingsProjectPickerHint'))),
                  h(
                    'div',
                    { className: 'dpt-settings-form' },
                    h(
                      'select',
                      { id: 'dpt-project-picker', className: 'dpt-settings-select', 'data-field': 'project-picker', value: selectedId, disabled: !projects.length, onChange: pickProject },
                      projects.map((project) => h('option', { key: project.id, value: String(project.id) }, `${project.name} · ${project.username || t('settingsProjectPlaceholder')}`)),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h('div', { className: 'dpt-settings-copy' }, h('label', { className: 'dpt-settings-label', htmlFor: 'dpt-project-username' }, t('settingsProjectLabel')), h('span', { className: 'dpt-settings-hint' }, t('settingsProjectHint'))),
                  h(
                    'div',
                    { className: 'dpt-settings-form' },
                    h('input', { id: 'dpt-project-username', className: 'dpt-settings-input', 'data-field': 'project-username', type: 'text', maxLength: 80, placeholder: globalName ? `${t('settingsProjectPlaceholder')}（${globalName}）` : t('settingsProjectPlaceholder'), value: projectName, onChange: (event) => setProjectName(event.target.value) }),
                    h('button', { type: 'button', className: 'dpt-settings-action', 'data-action': 'save-project-username', disabled: Boolean(busy) || !settings || !selectedId, onClick: () => saveUsername('project') }, t('settingsSaveProject')),
                  ),
                ),
              ),
            ),
            h(
              'div',
              { className: 'dpt-settings-section', 'data-section': 'backup', hidden: settingsGroup !== 'data' },
              h('h3', { className: 'dpt-settings-section-title' }, t('settingsBackupTitle')),
              h(
                'div',
                { className: 'dpt-settings-card' },
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h('div', { className: 'dpt-settings-copy' }, h('span', { className: 'dpt-settings-hint' }, t('settingsBackupHint'))),
                  h(
                    'div',
                    { className: 'dpt-settings-actions' },
                    h('button', { type: 'button', className: 'dpt-settings-action', 'data-action': 'export-backup', disabled: Boolean(busy) || !selectedId, onClick: exportBackup }, busy === 'export' ? t('settingsExporting') : t('settingsExport')),
                    h('button', { type: 'button', className: 'dpt-settings-action dpt-settings-action--primary', 'data-action': 'import-backup', disabled: Boolean(busy) || !selectedId, onClick: () => { if (fileInput.current) fileInput.current.click() } }, busy === 'import' ? t('settingsImporting') : t('settingsImport')),
                    h('input', { ref: fileInput, 'data-field': 'backup-file', type: 'file', accept: '.json,application/json', style: { display: 'none' }, onChange: importBackup }),
                  ),
                ),
              ),
            ),
            message ? h('p', { className: 'dpt-settings-message dpt-settings-message--' + message.kind, role: 'status' }, message.text) : null,
          )
        }

        /** Left-sidebar entry icon: ascending bars in the host's currentColor. */
        function ProgressEntryIcon({ size }) {
          const edge = typeof size === 'number' && Number.isFinite(size) ? size : 16
          return h('svg', {
            viewBox: '0 0 16 16',
            width: edge,
            height: edge,
            'aria-hidden': true,
            focusable: false,
            style: { display: 'block' },
          },
            h('path', { d: 'M2.5 13.5h11', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
            h('rect', { x: 3.4, y: 8.2, width: 2.4, height: 3.9, rx: 0.9, fill: 'currentColor', opacity: 0.5 }),
            h('rect', { x: 6.8, y: 5.6, width: 2.4, height: 6.5, rx: 0.9, fill: 'currentColor', opacity: 0.75 }),
            h('rect', { x: 10.2, y: 3, width: 2.4, height: 9.1, rx: 0.9, fill: 'currentColor' }),
          )
        }

        /**
         * UI-less handoff body for the right-sidebar capsule: the URL page is
         * the only progress surface, so this body resolves the session's
         * project, opens it in the shell's in-page Browser tab and closes its
         * own dock tab. The success path renders nothing, so a click reaches
         * the URL page in one step with no intermediate window; only a failed
         * handoff renders an error card.
         * When this session's dock already carries a browser tab on the same
         * progress link — an earlier click, the auto-open watcher, or a
         * restored layout — the handoff focuses and reuses that tab instead of
         * stacking a duplicate; reopening never piles up copies.
         */
        function ProgressDockHandoff() {
          const [error, setError] = useState('')
          const mounted = useRef(true)

          useEffect(() => () => {
            mounted.current = false
          }, [])

          useEffect(() => {
            let retried = false
            const sidebar = dshService('sidebarRight')
            const mountedSession = () => {
              try {
                return sidebar && sidebar.mounted && typeof sidebar.mounted.getSnapshot === 'function'
                  ? sidebar.mounted.getSnapshot()
                  : ''
              } catch {
                return ''
              }
            }
            const closeOwn = () => {
              try {
                const tabs = sidebar && typeof sidebar.tabsIn === 'function' ? sidebar.tabsIn(mountedSession()) : []
                const mine = (tabs || []).find((tab) => tab && tab.kind === PROGRESS_PANEL_ID)
                if (mine && typeof sidebar.close === 'function') {
                  sidebar.close(mine.id)
                  return true
                }
              } catch { /* the tab inventory is optional */ }
              return false
            }
            const run = async () => {
              try {
                if (!sidebar || typeof sidebar.openTab !== 'function') throw new Error('右侧栏服务不可用')
                const dockSession = mountedSession() || ''
                const data = await call(`/state?sessionId=${encodeURIComponent(dockSession)}`)
                const detail = data && data.detail
                if (!detail || detail.available !== true || !detail.origin || !detail.projectId) {
                  throw new Error(detail && detail.error ? String(detail.error) : '项目进度地址暂不可用')
                }
                const url = `${String(detail.origin).replace(/\/+$/, '')}/progress?id=${encodeURIComponent(detail.projectId)}${dockSession ? `&session=${encodeURIComponent(dockSession)}` : ''}`
                // Reuse instead of stack: match an already-open browser tab on
                // this exact progress link (same rule the auto-open watcher
                // uses) and focus it — expanding a collapsed dock — instead of
                // opening another copy of the page.
                const urlOf = (tab) => {
                  const params = tab && tab.params
                  return (params && typeof params.url === 'string' && params.url) || (tab && typeof tab.url === 'string' && tab.url) || ''
                }
                let reusable
                try {
                  const tabs = typeof sidebar.tabsIn === 'function' ? sidebar.tabsIn(mountedSession()) : []
                  reusable = [...(tabs || [])].find((tab) => tab && tab.kind === 'browser' && urlOf(tab) === url)
                } catch {
                  reusable = undefined
                }
                if (reusable && typeof sidebar.focus === 'function') {
                  sidebar.focus(reusable.id)
                  if (typeof sidebar.isExpanded === 'function' && !sidebar.isExpanded() && typeof sidebar.toggleExpanded === 'function') {
                    sidebar.toggleExpanded()
                  }
                } else {
                  sidebar.openTab('browser', { params: { url } })
                }
                if (!closeOwn() && !retried) {
                  retried = true
                  setTimeout(() => { closeOwn() }, 250)
                }
              } catch (cause) {
                if (mounted.current) setError(cause.message || String(cause))
              }
            }
            void run()
          }, [])

          if (error) {
            return h('div', { className: 'dsh-project-task' },
              h(StyleTag),
              h('div', { className: 'dpt-dock-error', role: 'alert' },
                h('strong', null, t('dockError')),
                h('p', null, error),
              ),
            )
          }
          // Success renders nothing: the dock tab closes before any relay UI
          // could be perceived and the URL page carries the click onward.
          return null
        }

        /**
         * Register the right-sidebar page type and its guide capsule through
         * the same public path the shipped tabs use. The capsule hands its
         * click to the in-page Browser tab that shows the URL page; the dock
         * body is an UI-less handoff that closes itself right after.
         */
        const registerProgressDockTab = (tabsArg) => {
          const tabs = tabsArg || dshService('sidebarRightTabs')
          if (!tabs || typeof tabs.register !== 'function') return () => {}
          const dispose = tabs.register({
            id: PROGRESS_PANEL_ID,
            kind: PROGRESS_PANEL_ID,
            title: () => t('progressEntry'),
            guide: [{
              id: PROGRESS_PANEL_ID,
              order: 30,
              title: () => t('progressEntry'),
              description: () => t('ppGuideDescription'),
              icon: ProgressEntryIcon,
            }],
          })
          return () => {
            try {
              if (typeof dispose === 'function') dispose()
            } catch { /* the tab service already went away */ }
          }
        }

        // The right-sidebar services are provided by a sibling client plugin
        // (ui-sidebar-right) whose apply can finish after ours. Calling
        // ctx.get() synchronously here would silently get undefined and leave
        // the guide entry and the auto-open watcher unregistered until a
        // plugin restart. Cordis injection defers the work until the services
        // exist and disposes/re-runs it when they are withdrawn and re-provided.
        const whenService = (deps, label, run) => {
          if (typeof ctx.inject === 'function') {
            ctx.inject(deps, (scope) => {
              if (typeof scope.effect === 'function') scope.effect(() => run(scope), label)
              else run(scope)
            })
            return
          }
          // Older client contexts without ctx.inject: best-effort immediate attempt.
          if (typeof ctx.effect === 'function') ctx.effect(() => run(ctx), label)
        }
        whenService(['sidebarRightTabs'], 'dsh-project-task: right sidebar dock tab', (scope) =>
          registerProgressDockTab(scope.sidebarRightTabs || dshService('sidebarRightTabs', scope)))
        whenService(['sidebarRight', 'sidebarRightTabs'], 'dsh-project-task: progress auto-open', (scope) =>
          startProgressWatch(scope.sidebarRight || dshService('sidebarRight', scope), scope.sidebarRightTabs || dshService('sidebarRightTabs', scope)))
        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register({ name: 'conversation.view', id: 'task', order: 5, label: () => t('nav') }, TaskView),
        )
        // Bundle-owned configuration belongs on Plugins → Tasks itself, not
        // behind a nested row Configure page. DSH renders this keyed slot
        // between the bundle description and its rows.
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register({ name: 'plugins.bundle.config', key: 'dsh-project-task' }, TaskSettings),
        )
        // Right sidebar: the docked body hands the capsule click to the shell's in-page Browser tab.
        // above; the guide capsule is the entry the user clicks. Owner props
        // switch the panel into its narrow-column presentation.
        ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register({ name: 'sidebar.right.pane.tab', key: PROGRESS_PANEL_ID }, ProgressDockHandoff),
        )
        // Sidebar Session rows: a read-only task badge, shown only when the
        // session's project has tasks; batched and cached in the client store.
        ctx.slots.inject('sidebar.session.row.trailing', () =>
          ctx.slots.register(
            { name: 'sidebar.session.row.trailing', id: 'task-badge', order: 20 },
            SessionTaskBadge,
          ),
        )
      },
    }
  },
})
