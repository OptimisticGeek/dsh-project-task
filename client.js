/**
 * Browser half of `dsh-project-task`.
 *
 * Surfaces:
 *   - Plugin settings page (`plugins.bundle.config`): task-mode policy, skills,
 *     version content, usernames and JSON backup/restore.
 *   - Conversation header: one icon button that opens the project progress page
 *     in the right sidebar's Browser tab and reuses an existing tab.
 *   - Task-mode auto-open watcher: reveals the progress page once when a task
 *     genuinely starts in a task-mode session.
 *
 * The legacy "任务" conversation view has been removed; task writes belong to
 * the Agent through `ptask`, not here.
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
    /**
     * Browser-local memory of session ids that already spent their one
     * progress auto-open. The reveal is deliberately once-per-session-id and
     * survives GUI reloads: once it fired — even if the user closed the page
     * afterwards — only a manual click on the header entry may open the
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

    /**
     * Short-lived browser cache of each session's progress URL. The header
     * entry prefetches it when the conversation mounts (and the auto-open
     * watcher refreshes it), so a click opens the right sidebar immediately
     * instead of waiting for a round trip.
     */
    const PROGRESS_LINK_TTL_MS = 15000
    const progressLinkCache = new Map()

    function peekProgressUrl(sessionId) {
      const entry = progressLinkCache.get(String(sessionId || ''))
      if (entry && entry.url && Date.now() - entry.at <= PROGRESS_LINK_TTL_MS) return entry.url
      return ''
    }

    function rememberProgressUrl(sessionId, url) {
      const session = String(sessionId || '')
      if (!session || !url) return
      progressLinkCache.set(session, { url: String(url), at: Date.now() })
    }

    /** Resolve (or reuse an in-flight request for) one session's progress URL via the lightweight Host endpoint. */
    function loadProgressUrl(sessionId) {
      const session = String(sessionId || '')
      const cached = progressLinkCache.get(session)
      if (cached && cached.promise) return cached.promise
      const previousUrl = cached && cached.url ? cached.url : ''
      const previousAt = cached && cached.at ? cached.at : 0
      const promise = (async () => {
        const data = await call(`/progress-link?sessionId=${encodeURIComponent(session)}`)
        const detail = data && data.detail
        if (!detail || detail.available !== true || !detail.origin || !detail.projectId) {
          throw new Error(detail && detail.error ? String(detail.error) : '项目进度地址暂不可用')
        }
        const url = `${String(detail.origin).replace(/\/+$/, '')}/progress?id=${encodeURIComponent(detail.projectId)}${session ? `&session=${encodeURIComponent(session)}` : ''}`
        progressLinkCache.set(session, { url, at: Date.now() })
        return url
      })()
      progressLinkCache.set(session, { url: previousUrl, at: previousAt, promise })
      promise.catch(() => {
        const current = progressLinkCache.get(session)
        if (current && current.promise === promise) {
          if (previousUrl) progressLinkCache.set(session, { url: previousUrl, at: previousAt })
          else progressLinkCache.delete(session)
        }
      })
      return promise
    }

    /** Explain a 404 from the carrier: the route is missing, not the data. */
    function hostHalfHint() {
      const zh = typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '')
      return zh
        ? 'Host 半边未加载或版本不一致（HTTP 404）：页面可能已加载新 Client，但 Host 插件尚未重载。请在「插件」页重新启用 dsh-project-task 触发重载（无需完整重启）；仍失败再重启 DSH，并确认插件行在 profile 的 dsh.profile.bundles 中、ui.enabled 未被关闭。'
        : 'Host half is not loaded or is out of date (HTTP 404): the page may be running a newer Client while the Host plugin was not reloaded. Re-enable dsh-project-task on the Plugins page to trigger recomposition (no full restart needed); restart DSH only if that still fails, and check the plugin row in the profile bundles and that ui.enabled is not disabled.'
    }
    /** Group skill targets into the two collapsible sections shown in settings. */
    function skillTargetGroup(target) {
      if (!target) return 'uninstalled'
      if (target.group === 'installed' || target.group === 'uninstalled') return target.group
      return target.state === 'linked' && target.versionMatch !== false ? 'installed' : 'uninstalled'
    }
    function splitSkillTargets(targets) {
      const uninstalled = []
      const installed = []
      for (const target of Array.isArray(targets) ? targets : []) {
        (skillTargetGroup(target) === 'installed' ? installed : uninstalled).push(target)
      }
      return { uninstalled, installed }
    }
    /** Prefer the Host-provided prompt; keep a client fallback for older Host halves. */
    function skillCommandFor(info) {
      if (!info) return ''
      if (info && typeof info.command === 'string' && info.command.trim()) return info.command
      const name = info.skill || 'ptask-workflow'
      const source = String(info.source || `skills/${name}`).replace(/[\\/]+$/, '')
      const sep = source.includes('\\') ? '\\' : '/'
      const parts = source.split(/[\\/]/)
      const skillsDir = parts[parts.length - 1] === name ? parts.slice(0, -1).join(sep) : source
      return `请将 ${skillsDir} 下的每个 skill 子目录以目录软链接（Windows 无法创建符号链接时用 NTFS junction）安装到你的用户级 skills 目录，已有同名旧链接则替换，遇到同名非目录文件跳过并告知，不改源目录、不删其他 skill，完成后确认各 SKILL.md 可读并告知安装路径。`
    }

    const DICT = {
      zh: {
        status: '状态',
        block: '阻塞',
        export: '导出', import: '导入',
        milestone: '里程碑',
        settingsTitle: '插件设置',
        settingsSubtitle: '按功能分组配置任务、技能与数据。',
        settingsGroupsLabel: '设置分组',
        settingsGroupTask: '任务',
        settingsGroupSkills: '技能',
        settingsGroupContent: '内容与索引',
        settingsGroupData: '显示与数据',
        settingsAccountTitle: '身份',
        settingsProjectsLabel: '项目',
        settingsProjectPickerHint: '选择要配置的项目',
        settingsGlobalLabel: '全局用户名',
        settingsGlobalHint: '未设置项目用户名时使用；默认取 Git 用户名',
        settingsGlobalPlaceholder: '例如：张三',
        settingsProjectLabel: '项目用户名',
        settingsProjectHint: '优先于全局用户名；留空则使用全局用户名',
        settingsProjectPlaceholder: '留空以继承全局用户名',
        settingsSaveGlobal: '保存全局用户名',
        settingsSaveProject: '保存项目用户名',
        settingsSaved: '用户名已保存',
        settingsBackupTitle: '备份与恢复',
        settingsBackupHint: '导出生成 JSON 备份；导入会替换所选项目的任务、归档、组织和历史。',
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
        settingsPromptHint: '用于版本文档与版本说明；保存在本机，对所有项目生效，保存后立即生效。',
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
        settingsHotHint: '热库保留当前版本、最近 N 个活跃版本和需求池；默认 3，可填 0–20，保存后立即重建。',
        settingsHotStorage: '存储位置：~/.config/ptask/hot-versions.json',
        settingsHotRange: '范围 0–20',
        settingsHotSave: '保存活跃范围',
        settingsHotSaving: '正在保存并重算…',
        settingsHotSaved: '活跃范围已保存，热库已按新 N 重算',
        settingsHotInvalid: '活跃索引版本数 N 必须是 0–20 之间的整数',
        settingsSkillsTitle: '技能一键安装',
        settingsSkillsHint: '以链接安装 ptask-workflow；只显示当前项目和已安装的常用 agent 目录。',
        settingsSkillsInstall: '一键安装 / 更新',
        settingsSkillsWorking: '正在安装…',
        settingsSkillsDone: '已安装/更新 {changed} 个目标；{linked} 个已是最新；跳过 {skipped} 个冲突',
        settingsSkillsFailed: '；失败 {failed} 个',
        settingsSkillsJunctionNote: '（{junction} 个因 Windows 权限使用 junction 链接）',
        settingsSkillsEmpty: '暂无检测到的可安装目标',
        settingsSkillsProject: '当前项目',
        settingsSkillsStateLinked: '已安装（链接）',
        settingsSkillsStateMissing: '未安装',
        settingsSkillsStateOutdated: '版本不一致（需更新/覆盖）',
        settingsSkillsStateCopy: '副本（非链接，需转换）',
        settingsSkillsStateRelink: '链接指向别处（需重链）',
        settingsSkillsStateConflict: '已占用（跳过）',
        settingsSkillsGroupUninstalled: '未安装',
        settingsSkillsGroupInstalled: '已安装',
        settingsSkillsGroupToggle: '展开或折叠{group}',
        settingsSkillsEmptyUninstalled: '暂无待处理项',
        settingsSkillsEmptyInstalled: '暂无已安装项',
        settingsSkillsCopy: '复制 Skill 命令',
        settingsSkillsCopied: '已复制，可直接粘贴给 agent 工具',
        settingsSkillsCopyFailed: '复制失败，请检查浏览器剪贴板权限后重试',
        settingsSkillsCurrentVersion: '当前 skill 版本：{version}',
        settingsSkillsVersionMismatch: '已安装 {installed}，当前 {current}',
        settingsModeNeedProject: '请先初始化并打开一个项目',
        settingsModeNeedProfile: '请选择默认档位',
        settingsModeSaving: '正在保存…',
        settingsModeSave: '保存任务模式设置',
        settingsModeSaved: '任务模式设置已保存，下一次读取策略的负责人将立即采用',
        settingsModeTitle: '任务模式设置',
        settingsModeProfileLabel: '项目默认档位',
        settingsModeProfileHint: '负责人可自主决定的范围与一次推进的停止点',
        settingsModeProfileNone: '请选择档位（由你决定）',
        settingsModeCustomSuffix: '（自定义）',
        settingsLimitStopLabel: '推进到哪里停',
        settingsLimitStopTask: '做完一个任务',
        settingsLimitStopMilestone: '做完一个里程碑',
        settingsLimitStopGoal: '到最终目标交付',
        settingsLimitAutoLabel: '边界后自动续跑',
        settingsLimitAutoHint: '到达任务/里程碑边界后汇报并继续；仅对已启动的持续目标有效，最终目标总会停止。',
        settingsLimitParallelLabel: '并行上限（单负责人）',
        settingsLimitAttemptsLabel: '同一问题最多尝试次数',
        settingsPermissionsTitle: '权限配置（任务模式）',
        settingsPermissionsHint: '先请示＝停下等批准；先做后报＝可决定并写回说明；自主处理＝档位内自行判断。修改会保存为项目自定义档位。',
        settingsPermissionAsk: '先请示',
        settingsPermissionNotify: '先做后报',
        settingsPermissionSelf: '自主处理',
        /* v3 */
        group: '分组', milestone: '里程碑',
        /* table / filters */
        /* list view switch */
        /* people + archive */
        /* left-sidebar progress panel */
        progressEntry: '项目进度',
        dockError: '打不开项目进度页',
      },
      en: {
        status: 'Status',
        block: 'Block',
        export: 'Export', import: 'Import',
        milestone: 'Milestone',
        settingsTitle: 'Plugin settings',
        settingsSubtitle: 'Configure tasks, skills, and data by group.',
        settingsGroupsLabel: 'Settings groups',
        settingsGroupTask: 'Task',
        settingsGroupSkills: 'Skills',
        settingsGroupContent: 'Content & index',
        settingsGroupData: 'Display & data',
        settingsAccountTitle: 'Identity',
        settingsProjectsLabel: 'Project',
        settingsProjectPickerHint: 'Choose the project to configure',
        settingsGlobalLabel: 'Global username',
        settingsGlobalHint: 'Used when a project has no username; defaults to your Git user name',
        settingsGlobalPlaceholder: 'For example: Alex',
        settingsProjectLabel: 'Project username',
        settingsProjectHint: 'Overrides the global username; leave empty to inherit it',
        settingsProjectPlaceholder: 'Leave empty to inherit the global username',
        settingsSaveGlobal: 'Save global username',
        settingsSaveProject: 'Save project username',
        settingsSaved: 'Username saved',
        settingsBackupTitle: 'Backup & restore',
        settingsBackupHint: 'Export creates a JSON backup; import replaces the selected project’s tasks, archive, organization, and history.',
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
        settingsPromptHint: 'Used for version documents and notes; stored locally for all projects and effective immediately.',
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
        settingsHotHint: 'The hot index keeps the active version, N recent versions, and the demand pool; default 3, range 0–20, rebuilt immediately on save.',
        settingsHotStorage: 'Stored at ~/.config/ptask/hot-versions.json',
        settingsHotRange: 'Range 0–20',
        settingsHotSave: 'Save hot scope',
        settingsHotSaving: 'Saving and rebuilding…',
        settingsHotSaved: 'Hot scope saved; the hot index was rebuilt for the new N',
        settingsHotInvalid: 'Active index version count N must be an integer between 0 and 20',
        settingsSkillsTitle: 'One-click skill install',
        settingsSkillsHint: 'Link ptask-workflow; only the current project and installed common agent directories are shown.',
        settingsSkillsInstall: 'Install / update',
        settingsSkillsWorking: 'Installing…',
        settingsSkillsDone: 'Installed/updated {changed} target(s); {linked} already up to date; skipped {skipped} conflict(s)',
        settingsSkillsFailed: '; {failed} failed',
        settingsSkillsJunctionNote: ' ({junction} used a junction link because of Windows permissions)',
        settingsSkillsEmpty: 'No installable target detected',
        settingsSkillsProject: 'Current project',
        settingsSkillsStateLinked: 'Installed (link)',
        settingsSkillsStateMissing: 'Not installed',
        settingsSkillsStateOutdated: 'Version mismatch (update/overwrite)',
        settingsSkillsStateCopy: 'Copy, not a link (convert)',
        settingsSkillsStateRelink: 'Link points elsewhere (relink)',
        settingsSkillsStateConflict: 'Occupied (skipped)',
        settingsSkillsGroupUninstalled: 'Not installed',
        settingsSkillsGroupInstalled: 'Installed',
        settingsSkillsGroupToggle: 'Expand or collapse {group}',
        settingsSkillsEmptyUninstalled: 'Nothing pending',
        settingsSkillsEmptyInstalled: 'Nothing installed yet',
        settingsSkillsCopy: 'Copy Skill command',
        settingsSkillsCopied: 'Copied; paste it to your agent tool',
        settingsSkillsCopyFailed: 'Copy failed; check the browser clipboard permission and try again',
        settingsSkillsCurrentVersion: 'Current skill version: {version}',
        settingsSkillsVersionMismatch: 'installed {installed}, current {current}',
        settingsModeTitle: 'Task mode settings',
        settingsModeNeedProject: 'Open or initialize a project first',
        settingsModeNeedProfile: 'Choose a default gear',
        settingsModeSaving: 'Saving…',
        settingsModeSave: 'Save task mode settings',
        settingsModeSaved: 'Task mode settings saved; leaders read the new policy immediately',
        settingsModeProfileLabel: 'Project default gear',
        settingsModeProfileHint: 'What the leader may decide and where a run stops',
        settingsModeProfileNone: 'Choose a gear (your decision)',
        settingsModeCustomSuffix: ' (custom)',
        settingsLimitStopLabel: 'Stop after',
        settingsLimitStopTask: 'One task',
        settingsLimitStopMilestone: 'One milestone',
        settingsLimitStopGoal: 'Goal delivery',
        settingsLimitAutoLabel: 'Continue after a boundary',
        settingsLimitAutoHint: 'Report and continue at a task/milestone boundary; only for an already-started sustained goal. The final goal always stops.',
        settingsLimitParallelLabel: 'Parallel limit (single leader)',
        settingsLimitAttemptsLabel: 'Attempts per problem',
        settingsPermissionsTitle: 'Permissions (task mode)',
        settingsPermissionsHint: 'Ask first = stop for approval; Decide and report = act and write back; Act autonomously = decide within the gear. Changes save a project custom gear.',
        settingsPermissionAsk: 'Ask first',
        settingsPermissionNotify: 'Decide and report',
        settingsPermissionSelf: 'Act autonomously',
        /* v3 */
        group: 'Group', milestone: 'Milestone',
        /* table / filters */
        /* list view switch */
        /* people + archive */
        /* left-sidebar progress panel */
        progressEntry: 'Project Progress',
        dockError: 'Cannot open the project progress page',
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
        if (response.status === 404) throw new Error(`${message}；插件 Host/Client 版本可能不一致，请在「插件」页重新启用插件触发重载（无需完整重启），仍失败再重启 DSH`)
        throw new Error(message || 'HTTP ' + response.status)
      }
      if (payload && payload.ok === false) throw new Error(payload.message || '操作失败')
      return payload
    }

    const CSS = [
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
      '.dpt-settings-foot{margin:0;padding:0 2px;color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.dpt-settings-section{display:flex;flex-direction:column;gap:7px}',
      '.dpt-settings-section-title{margin:0;padding:0 2px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:650;letter-spacing:.02em}',
      '.dpt-mode-card{padding:4px 12px}',
      '.dpt-mode-primary{padding:10px 4px}',
      '.dpt-settings-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px 14px;align-items:end;padding:10px 4px 12px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-settings-field{display:flex;flex-direction:column;gap:5px;min-width:0}',
      '.dpt-settings-field .dpt-settings-select,.dpt-settings-field .dpt-settings-input{width:100%;min-width:0}',
      '.dpt-settings-check{flex-direction:row;align-items:center;gap:7px;align-self:end;min-height:30px;font-size:12.5px;color:var(--dsw-alias-label-primary);cursor:pointer}',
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
      '.dpt-skill-group{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-skill-group-head{display:flex;align-items:center;justify-content:space-between;gap:8px 14px;flex-wrap:wrap;width:100%;padding:10px 16px;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;font-weight:650;text-align:left;cursor:pointer}',
      '.dpt-skill-group-head:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dpt-skill-group-head:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.dpt-skill-group-title{display:inline-flex;align-items:center;gap:7px;min-width:0}',
      '.dpt-skill-group-caret{display:inline-block;flex:none;width:7px;height:7px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);opacity:.7;transition:transform .15s ease}',
      '.dpt-skill-group-caret--open{transform:rotate(45deg)}',
      '.dpt-skill-group-count{display:inline-flex;align-items:center;justify-content:center;min-width:19px;height:18px;padding:0 5px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:10.5px;font-weight:650;font-variant-numeric:tabular-nums}',
      '.dpt-skill-group--uninstalled .dpt-skill-group-count{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 38%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 9%,var(--dsw-alias-bg-layer-1))}',
      '.dpt-skill-group-body .dpt-settings-row{padding:11px 16px}',
      '.dpt-skill-group-body .dpt-settings-row:first-child{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-skill-group-empty{padding:9px 16px 12px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11.5px}',
      '.dpt-skill-state{text-align:right;overflow-wrap:anywhere}',
      '.dpt-skill-group--uninstalled .dpt-skill-state{color:var(--dsw-alias-state-warn-primary)}',
      '.dpt-skill-actions{padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dpt-prompt-card{padding:12px 14px;display:flex;flex-direction:column;gap:9px}',
      '.dpt-prompt-copy{padding:0;gap:4px;align-items:flex-start}',
      '.dpt-settings-textarea{width:100%;min-height:280px;max-height:70vh;padding:10px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.55;resize:vertical;outline:none;tab-size:2}',
      '.dpt-settings-textarea:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 15%,transparent)}',
      '.dpt-prompt-actions{justify-content:flex-start;padding:0}',
      '.dpt-prompt-meta{color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1.5;overflow-wrap:anywhere}',
      '.dpt-settings-message{margin:0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '@media (max-width:520px){.dpt-settings-row{align-items:stretch;gap:10px}.dpt-settings-control,.dpt-settings-form{width:100%}.dpt-settings-option{flex:1 1 auto}.dpt-settings-input,.dpt-settings-select{flex:1 1 160px;min-width:0}.dpt-settings-form{justify-content:flex-start}}',
      // Hierarchy is carried by type, spacing and hairlines instead of nested
      // bordered cards. Colour is reserved for status dots, tiny progress
      // segments and priority text; surfaces stay quiet in dark and light.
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
        /** Resolve a DSH client service from the plugin context or an injected scope. */
        const dshService = (name, source) => {
          const from = source || ctx
          return from && typeof from.get === 'function' ? from.get(name) : undefined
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
         * manual click on the header entry may open it again.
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
            // GUI reload. Reopening is a manual header-button click away, so skip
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
              if (url) rememberProgressUrl(sessionId, url)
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
        /**
         * Native Settings → Task view: task-mode policy, skills, version content,
         * usernames and JSON backup/restore. Task content itself is never edited here.
         */
        /**
         * Native Settings → Task view: display preferences, usernames and
         * JSON backup/restore. Task content itself is never edited here.
         */
        function TaskSettings() {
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
          const [skillsInfo, setSkillsInfo] = useState(null)
          const [openSkillGroups, setOpenSkillGroups] = useState({ uninstalled: true, installed: false })
          const [settingsGroup, setSettingsGroup] = useState('task')
          const [busy, setBusy] = useState('')
          const [message, setMessage] = useState(null)
          const mounted = useRef(true)
          const fileInput = useRef(null)
          const skillGroupTouched = useRef(false)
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
              const data = await call('/settings/task-mode?projectId=' + encodeURIComponent(projectId == null ? '' : projectId))
              if (mounted.current) adoptMode(data)
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [])

          const loadPrompt = useCallback(async (projectId) => {
            try {
              const data = await call('/settings/version-prompt?projectId=' + encodeURIComponent(projectId == null ? '' : projectId))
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
              const data = await call('/settings/hot-versions?projectId=' + encodeURIComponent(projectId == null ? '' : projectId))
              if (mounted.current) {
                setHotVersionsInfo(data)
                setHotVersions(String(data.hotVersions ?? ''))
              }
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [])

          const adoptSkillsInfo = useCallback((data) => {
            setSkillsInfo(data)
            if (skillGroupTouched.current) return
            const grouped = splitSkillTargets(data && data.targets)
            setOpenSkillGroups({
              uninstalled: grouped.uninstalled.length > 0 || grouped.installed.length === 0,
              installed: grouped.installed.length > 0 && grouped.uninstalled.length === 0,
            })
          }, [])

          const loadSkills = useCallback(async (projectId) => {
            try {
              const data = await call('/settings/skills?projectId=' + encodeURIComponent(projectId == null ? '' : projectId))
              if (mounted.current) adoptSkillsInfo(data)
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [adoptSkillsInfo])

          const loadSettings = useCallback(async () => {
            try {
              const data = await call('/settings?projectId=')
              if (!mounted.current) return
              adoptSettings(data)
              await loadMode(data.selectedProjectId)
              await loadPrompt(data.selectedProjectId)
              await loadHotVersions(data.selectedProjectId)
              await loadSkills(data.selectedProjectId)
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            }
          }, [loadMode, loadPrompt, loadHotVersions, loadSkills])

          useEffect(() => {
            loadSettings()
          }, [loadSettings])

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
            loadHotVersions(id)
            loadSkills(id)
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

          const installSkillsAll = async () => {
            if (!skillsInfo || !Array.isArray(skillsInfo.targets) || !skillsInfo.targets.length) return
            setBusy('skills')
            setMessage(null)
            try {
              const data = await call('/settings/skills/install', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ projectId: skillsInfo.projectId ?? (selectedId ? Number(selectedId) : undefined), targets: skillsInfo.targets.map((target) => target.id) }),
              })
              if (!mounted.current) return
              const view = data && data.view ? data.view : null
              if (view) adoptSkillsInfo(view)
              const results = Array.isArray(data?.results) ? data.results : []
              const skipped = results.filter((item) => item && item.status === 'skipped').length
              const failed = results.filter((item) => item && item.status === 'failed').length
              const changed = results.filter((item) => item && (item.status === 'installed' || item.status === 'updated')).length
              const unchanged = results.filter((item) => item && item.status === 'linked').length
              const junction = results.filter((item) => item && item.linkType === 'junction').length
              let text = t('settingsSkillsDone').replace('{changed}', String(changed)).replace('{linked}', String(unchanged)).replace('{skipped}', String(skipped))
              if (failed) text += t('settingsSkillsFailed').replace('{failed}', String(failed))
              if (junction) text += t('settingsSkillsJunctionNote').replace('{junction}', String(junction))
              setMessage({ kind: failed || skipped ? 'err' : 'ok', text })
            } catch (cause) {
              if (mounted.current) setMessage({ kind: 'err', text: cause.message || String(cause) })
            } finally {
              if (mounted.current) setBusy('')
            }
          }

          const toggleSkillGroup = (key) => {
            skillGroupTouched.current = true
            setOpenSkillGroups((current) => ({ ...current, [key]: !current[key] }))
          }

          const copySkillCommand = async () => {
            const text = skillCommandFor(skillsInfo)
            if (!text) return
            setMessage(null)
            try {
              const clipboard =
                (typeof window !== 'undefined' && window.navigator && window.navigator.clipboard) ||
                (typeof navigator !== 'undefined' && navigator ? navigator.clipboard : null)
              if (!clipboard || typeof clipboard.writeText !== 'function') {
                if (mounted.current) setMessage({ kind: 'err', text: t('settingsSkillsCopyFailed') })
                return
              }
              await clipboard.writeText(text)
              if (mounted.current) setMessage({ kind: 'ok', text: t('settingsSkillsCopied') })
            } catch (cause) {
              if (mounted.current) {
                const detail = cause && cause.message ? `：${cause.message}` : ''
                setMessage({ kind: 'err', text: `${t('settingsSkillsCopyFailed')}${detail}` })
              }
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
          const settingsGroups = [
            ['task', t('settingsGroupTask')],
            ['skills', t('settingsGroupSkills')],
            ['content', t('settingsGroupContent')],
            ['data', t('settingsGroupData')],
          ]
          const chooseSettingsGroup = (group) => {
            setSettingsGroup(group)
            setMessage(null)
          }
          const skillTargets = skillsInfo && Array.isArray(skillsInfo.targets) ? skillsInfo.targets : []
          const skillGroups = splitSkillTargets(skillTargets)
          const skillCommand = skillCommandFor(skillsInfo)
          const skillStateLabel = (target) => t({
            linked: 'settingsSkillsStateLinked',
            missing: 'settingsSkillsStateMissing',
            outdated: 'settingsSkillsStateOutdated',
            copy: 'settingsSkillsStateCopy',
            relink: 'settingsSkillsStateRelink',
            conflict: 'settingsSkillsStateConflict',
          }[target.state] || 'settingsSkillsStateConflict')
          const renderSkillRow = (target, groupKey) => {
            const mismatch = target.versionMatch === false && target.state !== 'missing'
              ? ` · ${t('settingsSkillsVersionMismatch').replace('{installed}', target.installedVersion || '—').replace('{current}', target.currentVersion || (skillsInfo && skillsInfo.currentVersion) || '—')}`
              : ''
            return h(
              'div',
              { key: target.id, className: 'dpt-settings-row', 'data-skill-target': target.id, 'data-skill-state': target.state, 'data-skill-group-item': groupKey },
              h(
                'div',
                { className: 'dpt-settings-copy' },
                h('span', { className: 'dpt-settings-label' }, target.id === 'project' ? t('settingsSkillsProject') : target.label),
                h('span', { className: 'dpt-settings-hint' }, target.path + (target.note ? ` — ${target.note}` : '')),
              ),
              h('span', { className: 'dpt-settings-hint dpt-skill-state', 'data-field': `skill-state-${target.id}` }, skillStateLabel(target) + mismatch),
            )
          }
          const renderSkillGroup = (key, labelKey, emptyKey, items) => {
            const open = Boolean(openSkillGroups[key])
            const panelId = `dpt-skill-group-${key}`
            return h(
              'section',
              { key, className: `dpt-skill-group dpt-skill-group--${key}`, 'data-skill-group': key },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dpt-skill-group-head',
                  'data-action': `toggle-skill-group-${key}`,
                  'data-skill-group-toggle': key,
                  'aria-expanded': open,
                  'aria-controls': panelId,
                  'aria-label': t('settingsSkillsGroupToggle').replace('{group}', t(labelKey)),
                  onClick: () => toggleSkillGroup(key),
                },
                h(
                  'span',
                  { className: 'dpt-skill-group-title' },
                  h('span', { className: 'dpt-skill-group-caret' + (open ? ' dpt-skill-group-caret--open' : ''), 'aria-hidden': true }),
                  h('span', {}, t(labelKey)),
                  h('span', { className: 'dpt-skill-group-count', 'data-field': `skill-group-count-${key}` }, String(items.length)),
                ),
              ),
              h(
                'div',
                { id: panelId, className: 'dpt-skill-group-body', 'data-skill-group-panel': key, hidden: !open },
                items.length
                  ? items.map((target) => renderSkillRow(target, key))
                  : h('div', { className: 'dpt-skill-group-empty', 'data-skill-group-empty': key }, t(emptyKey)),
              ),
            )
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
              { className: 'dpt-settings-section', 'data-section': 'skills', hidden: settingsGroup !== 'skills' },
              h(
                'div',
                { className: 'dpt-settings-card dpt-skills-card' },
                h(
                  'div',
                  { className: 'dpt-settings-row' },
                  h(
                    'div',
                    { className: 'dpt-settings-copy' },
                    h('span', { className: 'dpt-settings-label' }, t('settingsSkillsTitle')),
                    h('span', { className: 'dpt-settings-hint' }, t('settingsSkillsHint')),
                    skillsInfo && skillsInfo.currentVersion
                      ? h('span', { className: 'dpt-settings-hint', 'data-field': 'skill-current-version' }, t('settingsSkillsCurrentVersion').replace('{version}', String(skillsInfo.currentVersion)))
                      : null,
                  ),
                ),
                skillTargets.length
                  ? [
                      renderSkillGroup('uninstalled', 'settingsSkillsGroupUninstalled', 'settingsSkillsEmptyUninstalled', skillGroups.uninstalled),
                      renderSkillGroup('installed', 'settingsSkillsGroupInstalled', 'settingsSkillsEmptyInstalled', skillGroups.installed),
                    ]
                  : h('div', { className: 'dpt-settings-row' }, h('span', { className: 'dpt-settings-hint' }, t('settingsSkillsEmpty'))),
                h(
                  'div',
                  { className: 'dpt-settings-actions dpt-skill-actions' },
                  h(
                    'button',
                    { type: 'button', className: 'dpt-settings-action dpt-settings-action--primary', 'data-action': 'install-skills', disabled: Boolean(busy) || !skillTargets.length, onClick: installSkillsAll },
                    busy === 'skills' ? t('settingsSkillsWorking') : t('settingsSkillsInstall'),
                  ),
                  h(
                    'button',
                    { type: 'button', className: 'dpt-settings-action', 'data-action': 'copy-skill-command', disabled: Boolean(busy) || !skillCommand, onClick: copySkillCommand },
                    t('settingsSkillsCopy'),
                  ),
                ),
              ),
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

        const tabUrlOf = (tab) => {
          const params = tab && tab.params
          return (params && typeof params.url === 'string' && params.url) || (tab && typeof tab.url === 'string' && tab.url) || ''
        }
        /** Focus an already-open progress tab for this session (expanding a collapsed dock), or null. */
        const focusOpenProgressTab = (sidebar, sessionId, url) => {
          try {
            const tabs = typeof sidebar.tabsIn === 'function' ? sidebar.tabsIn(sessionId) : []
            const reusable = [...(tabs || [])].find((tab) => tab && tab.kind === 'browser' && tabUrlOf(tab) === url)
            if (!reusable || typeof sidebar.focus !== 'function') return null
            sidebar.focus(reusable.id)
            if (typeof sidebar.isExpanded === 'function' && !sidebar.isExpanded() && typeof sidebar.toggleExpanded === 'function') {
              sidebar.toggleExpanded()
            }
            return reusable
          } catch {
            return null
          }
        }
        /**
         * Open the project progress page for one session in the right sidebar's
         * Browser tab, reusing an existing tab on the same link instead of
         * stacking duplicates.
         */
        const openProgressPage = async (sessionId, sidebarArg) => {
          const sidebar = sidebarArg || dshService('sidebarRight')
          if (!sidebar || typeof sidebar.openTab !== 'function') throw new Error('右侧栏服务不可用')
          // A fresh prefetched URL opens the tab synchronously; only a cold or
          // expired entry waits for the lightweight progress-link request.
          const url = peekProgressUrl(sessionId) || await loadProgressUrl(sessionId)
          if (focusOpenProgressTab(sidebar, sessionId, url)) return { url, reused: true }
          sidebar.openTab('browser', { params: { url } })
          return { url, reused: false }
        }

        /** Header entry icon: ascending bars in the host's currentColor. */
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

        const PROGRESS_ENTRY_CSS = [
          '.dpt-progress-entry-wrap{position:relative;display:inline-flex;flex:none}',
          '.dpt-progress-entry{display:inline-flex;flex:none;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
          '@media (hover:hover){.dpt-progress-entry:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
          '.dpt-progress-entry:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
          '.dpt-progress-entry:disabled{opacity:.45;cursor:default}',
          '.dpt-progress-entry svg{display:block}',
          '.dpt-progress-error{position:absolute;top:34px;right:0;z-index:60;display:block;max-width:260px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-2));box-shadow:0 8px 24px var(--dsw-alias-border-l2);color:var(--dsw-alias-state-error-primary);font-size:11.5px;line-height:1.5;white-space:normal}',
        ].join('\n')

        /**
         * Conversation-header entry to the project progress page. Registered in
         * the right-aligned utilities list, so it sits left of the overflow menu
         * and the right-sidebar toggle. A click resolves this session's project
         * and opens (or focuses) the progress page in a right-sidebar Browser tab.
         */
        function ProgressHeaderButton(props) {
          const sessionId = props && props.sessionId ? String(props.sessionId) : ''
          const [busy, setBusy] = useState(false)
          const [error, setError] = useState('')
          const mounted = useRef(true)
          useEffect(() => {
            mounted.current = true
            if (sessionId) loadProgressUrl(sessionId).catch(() => {})
            return () => { mounted.current = false }
          }, [sessionId])
          const open = async () => {
            if (busy) return
            setBusy(true)
            setError('')
            try {
              await openProgressPage(sessionId)
            } catch (cause) {
              if (mounted.current) setError(cause && cause.message ? String(cause.message) : String(cause))
            } finally {
              if (mounted.current) setBusy(false)
            }
          }
          return h(
            'span',
            { className: 'dpt-progress-entry-wrap' },
            h('style', null, PROGRESS_ENTRY_CSS),
            h('button', {
              type: 'button',
              className: 'dpt-progress-entry',
              'data-action': 'open-progress',
              'aria-label': t('progressEntry'),
              title: t('progressEntry'),
              disabled: busy,
              onClick: () => { void open() },
            }, h(ProgressEntryIcon, { size: 16 })),
            error
              ? h('span', { className: 'dpt-progress-error', role: 'alert' }, `${t('dockError')}: ${error}`)
              : null,
          )
        }

        // The right-sidebar services are provided by a sibling client plugin
        // (ui-sidebar-right) whose apply can finish after ours. Calling
        // ctx.get() synchronously here would silently get undefined and leave
        // the auto-open watcher unregistered until a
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
        whenService(['sidebarRight', 'sidebarRightTabs'], 'dsh-project-task: progress auto-open', (scope) =>
          startProgressWatch(scope.sidebarRight || dshService('sidebarRight', scope), scope.sidebarRightTabs || dshService('sidebarRightTabs', scope)))
        // Conversation header: the icon entry opens the project progress page in
        // the right sidebar. It is the last utilities entry (order 10), beside
        // the overflow menu and the right-sidebar toggle.
        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register({ name: 'conversation.session.header.utilities', id: 'project-progress', order: 10 }, ProgressHeaderButton),
        )
        // Bundle-owned configuration belongs on Plugins → Tasks itself, not
        // behind a nested row Configure page. DSH renders this keyed slot
        // between the bundle description and its rows.
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register({ name: 'plugins.bundle.config', key: 'dsh-project-task' }, TaskSettings),
        )
      },
    }
  },
})
