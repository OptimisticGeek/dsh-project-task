/**
 * `ptask doctor`: explain exactly which data files, config, git resolver and
 * skill installs the current invocation will use, and surface file health
 * issues (ignored config keys, dependency cycles, missing context, stale
 * resources).
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configIssues, pathsOf } from '../config.js'
import { globalDatabasePath, projectExists } from '../database.js'
import { storeFor } from '../store.js'
import { orgStoreFor } from '../org.js'
import { shortHashFromGitDir } from '../version.js'
import { findDependencyCycle } from '../deps.js'
import { hasGitUser, actorHint } from '../actor.js'
import { daemonStatus } from '../daemon/client.mjs'
import { auditBranches, readBranchAuditCache, writeBranchAuditCache } from '../branch-audit.js'
import { skillReport } from './skill.mjs'
import { bool } from './args.mjs'
import { write, writeJson } from './output.mjs'

const PACKAGE = fileURLToPath(new URL('../../package.json', import.meta.url))

function readVersion() {
  try {
    return JSON.parse(readFileSync(PACKAGE, 'utf8'))
  } catch {
    return { version: 'unknown', name: 'dsh-project-task' }
  }
}

function rawBoardVersion(file) {
  try {
    return Number(JSON.parse(readFileSync(file, 'utf8')).version)
  } catch {
    return 0
  }
}

export async function doctorCommand(ctx, flags) {
  const pkg = readVersion()
  const paths = pathsOf(ctx.root, ctx.config)
  const store = storeFor(ctx.root, ctx.config)
  const board = store.readSync()
  const archive = await store.readArchive()
  const org = await orgStoreFor(ctx.root, ctx.config).read()
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const skills = skillReport(ctx, flags)
  const hasBoard = projectExists(ctx.root)
  const database = globalDatabasePath()
  const historyStats = hasBoard && ctx.config.history.enabled !== false ? await store.historyStats() : { count: 0, bytes: 0 }
  const hasConfig = existsSync(paths.config)
  const gitHash = shortHashFromGitDir(ctx.cwd) || shortHashFromGitDir(ctx.root)
  const info = ctx.actorInfo || { source: 'flag', gitName: '', hasPrefix: true }
  const cycle = board ? findDependencyCycle(board) : null
  const known = new Map([...(board?.tasks || []), ...(archive?.tasks || [])].map((task) => [task.id, task]))
  const cancelledDeps = board
    ? board.tasks.flatMap((task) =>
        (task.dependsOn || [])
          .filter((dep) => {
            const target = known.get(dep.id)
            return !target || target.status === 'cancelled'
          })
          .map((dep) => `${task.id}→${dep.id}`),
      )
    : []
  const tasks = board?.tasks || []
  // T-0318 denoise: goal is an optional field. A project that never used it is
  // not broken — warning about a 100% "missing" rate there was pure noise
  // (real projects had 371/371 tasks without goal). Flag only when the project
  // actually uses goal and active tasks are missing it.
  const withGoal = tasks.filter((task) => task.context?.goal).length
  const activeMissingGoal = tasks.filter((task) => ['open', 'doing', 'blocked'].includes(task.status) && !task.context?.goal).length
  const missingGoal = tasks.length ? Math.round(((tasks.length - withGoal) / tasks.length) * 100) : 0
  const staleCount = tasks.reduce((total, task) => total + (task.resources || []).filter((resource) => resource.status === 'superseded').length, 0)
  const skillEntries = skills.results.flatMap((row) => row.skills.map((item) => ({ target: row.name, ...item })))
  const skillDrift = skillEntries.some((item) => item.state !== 'linked')
  const ignoredConfig = configIssues(ctx.rawConfig || {})
  const ignoredMessages = [
    ...ignoredConfig.retired.map((entry) => `${entry.key}（已停用：${entry.reason}）`),
    ...ignoredConfig.unknown.map((entry) => `${entry.key}（未知键）`),
  ]
  const daemon = await daemonStatus({ timeoutMs: 600 }).catch(() => ({ ok: true, running: false }))
  // T-0321: branch-overdue audit. Cache-first; doctor is the low-frequency
  // self-check command, so it refreshes the cache when stale. Best-effort:
  // an audit failure never fails the doctor itself.
  let branchAudit = null
  let branchAuditCached = false
  if (ctx.config.branchAudit?.enabled !== false) {
    try {
      const cachedAudit = await readBranchAuditCache(ctx.root, ctx.config)
      if (cachedAudit.fresh) {
        branchAudit = cachedAudit.data
        branchAuditCached = true
      } else {
        branchAudit = await auditBranches(ctx.root, ctx.config)
        if (branchAudit?.ok) await writeBranchAuditCache(ctx.root, branchAudit)
      }
    } catch {
      branchAudit = null
    }
  }

  const checks = [
    { name: 'package', status: 'ok', detail: `${pkg.name}@${pkg.version}` },
    { name: 'node', status: nodeMajor >= 24 ? 'ok' : 'fail', detail: `${process.versions.node}（需要 Node 24+ 的内置 SQLite）` },
    { name: 'root', status: 'ok', detail: ctx.root },
    {
      name: 'database',
      status: hasBoard ? 'ok' : 'warn',
      detail: `${database}${board ? `（revision ${board.revision}，${board.tasks.length} 条活跃；全局 SQLite 主库）` : '（未初始化，运行 ptask init）'}`,
    },
    { name: 'org', status: hasBoard ? 'ok' : 'warn', detail: `SQLite（M ${org.milestones.length} / S ${org.stages.length}）` },
    { name: 'archive', status: 'ok', detail: `SQLite（归档 ${archive.tasks.length} 条）` },
    {
      name: 'history',
      status: ctx.config.history.enabled === false ? 'warn' : 'ok',
      detail: ctx.config.history.enabled === false
        ? 'SQLite 历史已关闭'
        : `SQLite（${historyStats.count} 条 · ${Math.round((historyStats.bytes / 1024) * 10) / 10} KB${ctx.config.history.retentionDays > 0 ? ` · 保留 ${ctx.config.history.retentionDays} 天（可 admin history-prune）` : ' · 永久保留；可 admin history-prune --older-than-days N 清理'}）`,
    },
    { name: 'backups', status: 'ok', detail: '项目内不再保留任务 JSON 快照；整项目备份仅通过「插件 → 任务」配置区或 admin backup-export/import 显式导入导出' },
    {
      name: 'config',
      status: ignoredMessages.length ? 'warn' : 'ok',
      detail: `${paths.config}${hasConfig ? '' : '（使用默认值）'}${ignoredMessages.length ? `；以下配置未生效，可删除：${ignoredMessages.join('；')}` : ''}`,
    },
    { name: 'git', status: gitHash ? 'ok' : 'warn', detail: gitHash ? `HEAD ${gitHash}` : '当前目录无 git，完成时需 --version' },
    {
      name: 'actor',
      status: info.hasPrefix || !hasGitUser(ctx.cwd) || info.source === 'username' ? 'ok' : 'warn',
      detail: `${ctx.actor}（${info.personSource || info.source}${info.gitName && info.source !== 'username' ? `，git=${info.gitName}` : ''}）${actorHint(info) && info.source !== 'username' ? ` — ${actorHint(info)}` : ''}`,
    },
    {
      name: 'deps',
      status: cycle ? 'fail' : cancelledDeps.length ? 'warn' : 'ok',
      detail: cycle
        ? `成环：${cycle.join(' → ')}`
        : cancelledDeps.length
          ? `指向取消/缺失任务的依赖：${cancelledDeps.join('、')}`
          : '无任务依赖成环',
    },
    {
      name: 'context',
      status: withGoal > 0 && activeMissingGoal > 0 ? 'warn' : 'ok',
      detail:
        withGoal === 0
          ? '未使用 context.goal（可选字段：note goal <id> "目标" 设置）'
          : `目标缺失率 ${missingGoal}%${activeMissingGoal ? `；open/doing/blocked 中 ${activeMissingGoal} 条未设置（note goal 补充）` : ''}`,
    },
    { name: 'resources', status: staleCount ? 'warn' : 'ok', detail: `过期资料引用 ${staleCount} 条` },
    {
      name: 'skills',
      status: skillDrift ? 'warn' : 'ok',
      detail: skillEntries.map((item) => `${item.target}/${item.name}:${item.state}`).join(' '),
    },
    {
      name: 'daemon',
      status: !daemon.running ? 'ok' : daemon.codeStale ? 'warn' : 'ok',
      detail: !daemon.running
        ? '未运行（下次普通 ptask 调用自动启动）'
        : daemon.codeStale
          ? `运行中 PID ${daemon.pid} 版本 ${daemon.version}，但 worker 代码指纹 ${daemon.codeStamp || '未知'} ≠ 当前 ${daemon.codeStampCurrent || '未知'}：执行 ptask daemon restart（或升级版本）后新代码才会生效`
          : `运行中 PID ${daemon.pid} 版本 ${daemon.version}，代码指纹与当前一致`,
    },
    {
      name: 'branches',
      status: !branchAudit || branchAudit.ok === false || branchAudit.summary.bySeverity.red === 0 ? 'ok' : 'warn',
      detail: !branchAudit
        ? '分支审计未启用'
        : branchAudit.ok === false
          ? `跳过（${branchAudit.error}）`
          : `${branchAuditCached ? '缓存' : '已刷新'}：非默认本地分支 ${branchAudit.summary.branches} · 已合并 ${branchAudit.summary.merged} · 补丁等价 ${branchAudit.summary.patchEquivalent} · 未合并 ${branchAudit.summary.unique}（红 ${branchAudit.summary.bySeverity.red} / 橙 ${branchAudit.summary.bySeverity.orange} / 黄 ${branchAudit.summary.bySeverity.yellow}）· 仅本地 ${branchAudit.summary.localOnly} · 脏工作树 ${branchAudit.summary.dirtyWorktrees} · stash ${branchAudit.summary.stashes}${branchAudit.summary.bySeverity.red ? '；ptask worktree audit 查看明细' : ''}`,
    },
  ]

  if (bool(flags.json)) {
    writeJson({ ok: true, action: 'doctor', checks, paths: { ...paths, tags: undefined }, skills, actor: info })
    return
  }
  const symbol = { ok: '✅', warn: '⚠', fail: '❌' }
  write(
    [
      `ptask ${pkg.version} · ${paths.root}`,
      ...checks.map((check) => `${symbol[check.status] || '·'} ${check.name.padEnd(8)} ${check.detail}`),
    ].join('\n'),
  )
}
