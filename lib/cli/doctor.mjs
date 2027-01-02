/**
 * `ptask doctor`: explain exactly which data files, config, git resolver and
 * skill installs the current invocation will use, and surface file health
 * issues (ignored config keys, dependency cycles, missing context, stale
 * resources).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { configIssues, pathsOf } from '../config.js'
import { globalDatabasePath, projectExists } from '../database.js'
import { storeFor } from '../store.js'
import { orgStoreFor } from '../org.js'
import { DEFAULT_VERSION } from '../model.js'
import { shortHashFromGitDir } from '../version.js'
import { findDependencyCycle } from '../deps.js'
import { hasGitUser, actorHint } from '../actor.js'
import { daemonStatus } from '../daemon/client.mjs'
import { cleanupLegacySkillLinks } from '../skill-links.js'
import { findLegacyStoreFiles, archiveLegacyStoreFiles } from '../fs-store.js'
import { isFileLedger } from '../ledger/file-ledger.js'
import { inspectLocks, resetStaleLocks, processDiagnostics, repairProcessDiagnostics, formatLockLine } from '../lock-diagnose.js'
import { bool } from './args.mjs'
import { write, writeJson } from './output.mjs'

const PACKAGE = fileURLToPath(new URL('../../package.json', import.meta.url))

/**
 * T-0545: graded node runtime check (pure, unit-testable).
 * engines asks for Node 24+, but node:sqlite ships experimentally from 22.5 —
 * a runtime in [22.5, 24) genuinely works (the CLI imports node:sqlite before
 * doctor ever runs), so it reports warn with the delta explained instead of a
 * fail that contradicts the passing database check. Only <22.5 truly lacks the
 * built-in SQLite and fails.
 */
export function nodeCheck(versionString) {
  const parts = String(versionString || '').split('.')
  const major = Number(parts[0])
  const minor = Number(parts[1] || '0')
  if (!Number.isFinite(major)) return { status: 'fail', detail: '未知 Node 版本，需 Node 22.5+（建议 24+）的内置 SQLite' }
  if (major >= 24) return { status: 'ok', detail: '内置 SQLite 稳定支持' }
  if (major === 23 || (major === 22 && minor >= 5)) {
    return { status: 'warn', detail: '内置 SQLite 实验特性可用（本进程即在其上运行）；engines 要求 ≥24，建议升级获得稳定支持' }
  }
  return { status: 'fail', detail: '缺少可用的内置 SQLite（需 Node 22.5+，建议 24+）' }
}

/**
 * T-0549: collect task-ID references (T-xxxx) from project markdown docs and
 * diff them against the current ledger. This catches IDs that are simply
 * absent (typos, other projects, stale documents); it cannot catch the more
 * dangerous collision case (an ID that exists but means something else) —
 * agents must still verify semantics with task show (doc-writing rule 9).
 */
const DOC_SCAN_FILE_CAP = 200

export function scanDocTaskIds(root, ledgerIds) {
  const known = new Set(ledgerIds || [])
  const docsDir = path.join(root, 'docs')
  const unknown = new Map()
  let files = 0
  let refs = 0
  const stack = [docsDir]
  while (stack.length && files < DOC_SCAN_FILE_CAP) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (files >= DOC_SCAN_FILE_CAP) break
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') stack.push(full)
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
      files += 1
      let text
      try {
        text = readFileSync(full, 'utf8')
      } catch {
        continue
      }
      for (const match of text.matchAll(/\bT-\d{3,6}\b/g)) {
        refs += 1
        const id = match[0]
        if (!known.has(id) && !unknown.has(id)) unknown.set(id, path.relative(root, full))
      }
    }
  }
  return { files, refs, unknown: [...unknown.keys()].sort(), where: unknown }
}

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
  // T-0602: lock status / reset entry points (read-only or stale-only reclaim).
  if (bool(flags['lock-status'])) {
    const locks = inspectLocks(ctx.root)
    if (bool(flags.json)) writeJson({ ok: true, action: 'doctor_lock_status', locks })
    else write(locks.map(formatLockLine).join('\n'))
    return
  }
  if (bool(flags['lock-reset'])) {
    const result = resetStaleLocks(ctx.root)
    if (bool(flags.json)) writeJson({ ok: true, action: 'doctor_lock_reset', ...result })
    else {
      const removed = result.locks.filter((entry) => entry.removed)
      const kept = result.locks.filter((entry) => !entry.removed)
      write([
        removed.length
          ? `已回收 stale 锁 ${removed.length} 个：${removed.map((entry) => `${entry.label}（${entry.reason}，PID ${entry.holder?.pid ?? '?'}）`).join('；')}`
          : '没有可回收的 stale 锁',
        ...kept.map((entry) => `保留活锁：${entry.label}（PID ${entry.holder?.pid ?? '?'}，${entry.reason}）`),
      ].join('\n'))
    }
    return
  }
  const pkg = readVersion()
  const paths = pathsOf(ctx.root, ctx.config)
  const database = globalDatabasePath()
  // org v2 schema guard: every read path opens the global DB and refuses the
  // stage-era v1 schema (tasks.stage_code). Detect it once up front and point
  // at the one-time migration instead of crashing mid-checklist.
  let schemaOutdated = null
  let hasBoard = false
  try {
    hasBoard = projectExists(ctx.root)
  } catch (error) {
    if (error && error.code === 'SCHEMA_OUTDATED') schemaOutdated = error
    else throw error
  }
  if (schemaOutdated) {
    const checks = [
      { name: 'package', status: 'ok', detail: `${pkg.name}@${pkg.version}` },
      { name: 'root', status: 'ok', detail: ctx.root },
      { name: 'database', status: 'fail', detail: `${database}：${schemaOutdated.message}` },
      {
        name: 'fix',
        status: 'warn',
        detail:
          '运行 ptask-migrate org-v2：自动全量备份后执行；阶段层整体丢弃、既有里程碑归入历史基线版本 v0.1.0、tasks 表列 stage_code → milestone_code',
      },
    ]
    if (bool(flags.json)) {
      writeJson({ ok: false, code: 'SCHEMA_OUTDATED', action: 'doctor', message: schemaOutdated.message, checks })
      return
    }
    const symbol = { ok: '✅', warn: '⚠', fail: '❌' }
    write(
      [
        `ptask ${pkg.version} · ${paths.root}`,
        ...checks.map((check) => `${symbol[check.status] || '·'} ${check.name.padEnd(8)} ${check.detail}`),
      ].join('\n'),
    )
    return
  }
  const store = storeFor(ctx.root, ctx.config)
  const board = store.readSync()
  const archive = await store.readArchive()
  let org = null
  let orgError = null
  if (hasBoard) {
    try {
      org = await orgStoreFor(ctx.root, ctx.config).read()
    } catch (error) {
      orgError = error
    }
  }
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const nodeCheckResult = nodeCheck(process.versions.node)
  const legacySkillLinks = cleanupLegacySkillLinks({ root: ctx.root, repair: bool(flags.repair) })
  // T-0546: legacy file-store leftovers under docs/ptask (pre-SQLite migration).
  const legacyStoreFiles = findLegacyStoreFiles(ctx.root)
  const legacyStoreMoved = legacyStoreFiles.length && bool(flags.repair) ? archiveLegacyStoreFiles(ctx.root).moved : []
  // T-0549: doc task-ID reference spot-check against the ledger.
  const docTaskIdScan = scanDocTaskIds(ctx.root, [
    ...((board && board.tasks) || []).map((task) => task.id),
    ...((archive && archive.tasks) || []).map((task) => task.id),
  ])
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
  const ignoredConfig = configIssues(ctx.rawConfig || {})
  const ignoredMessages = [
    ...ignoredConfig.retired.map((entry) => `${entry.key}（已停用：${entry.reason}）`),
    ...ignoredConfig.unknown.map((entry) => `${entry.key}（未知键）`),
  ]
  const daemon = await daemonStatus({ timeoutMs: 600 }).catch(() => ({ ok: true, running: false }))
  let lockRepair = null
  let processRepair = null
  if (bool(flags.repair)) {
    lockRepair = resetStaleLocks(ctx.root)
    processRepair = repairProcessDiagnostics(processDiagnostics())
  }
  const locks = inspectLocks(ctx.root)
  const processes = processDiagnostics()
  const existingLocks = locks.filter((entry) => entry.exists)
  const staleLocks = locks.filter((entry) => entry.stale)

  // org v2 health: single active version, milestone version ownership and
  // tasks referencing a missing milestone. validateOrg already guards the org
  // document itself; these surface the cross-document invariants doctor is
  // supposed to see (org v2: 版本→里程碑→任务, no stages).
  let orgCheck = null
  if (org) {
    const versionCodes = new Set(org.versions.map((entry) => entry.code))
    const milestoneCodes = new Set(org.milestones.map((entry) => entry.code))
    orgCheck = {
      activeVersions: org.versions.filter((entry) => entry.status === 'active').map((entry) => entry.code),
      orphanMilestones: org.milestones
        .filter((entry) => entry.code !== 'default' && (!entry.versionCode || !versionCodes.has(entry.versionCode)))
        .map((entry) => entry.code),
      orphanTasks: [...(board?.tasks || []), ...(archive?.tasks || [])]
        .filter((task) => !milestoneCodes.has(task.milestoneCode))
        .map((task) => task.id),
    }
  }
  const orgIssues = orgCheck ? orgCheck.activeVersions.length > 1 || orgCheck.orphanMilestones.length > 0 || orgCheck.orphanTasks.length > 0 : false
  const orgDetail = !hasBoard
    ? '（未初始化，运行 ptask-migrate init）'
    : orgError
      ? `org 文档不可读：${orgError.message}；如提示版本/结构问题可运行 ptask-migrate org-v2`
      : `SQLite（V ${org.versions.length} / M ${org.milestones.length}）${
          org.versions.some((entry) => entry.code === DEFAULT_VERSION) ? ' · 含基线版本 v0.1.0（不可删除）' : ''
        }${
          orgCheck.activeVersions.length > 1
            ? `；⚠ 多个 active 版本：${orgCheck.activeVersions.join('、')}（版本是发布火车，同一时刻只允许一个：先 release/archive 再 activate）`
            : orgCheck.orphanMilestones.length
              ? `；⚠ 里程碑未归属有效版本：${orgCheck.orphanMilestones.join('、')}（milestone update <code> --version <版本号> 修复）`
              : orgCheck.orphanTasks.length
                ? `；⚠ ${orgCheck.orphanTasks.length} 条任务指向不存在的里程碑：${orgCheck.orphanTasks.slice(0, 5).join('、')}${orgCheck.orphanTasks.length > 5 ? ' 等' : ''}（update --milestone 修复）`
                : ' · 单 active、里程碑版本归属一致'
        }`

  const isFileMode = isFileLedger(ctx.root)
  const checks = [
    { name: 'package', status: 'ok', detail: `${pkg.name}@${pkg.version}` },
    // T-0545: graded node check — engines asks for 24+, but node:sqlite ships
    // experimentally from 22.5 and this very process runs on it; a warn keeps
    // the signal honest instead of contradicting the passing database check.
    { name: 'node', status: nodeCheckResult.status, detail: `${process.versions.node}（${nodeCheckResult.detail}）` },
    { name: 'root', status: 'ok', detail: ctx.root },
    {
      name: 'database',
      status: hasBoard ? 'ok' : 'warn',
      detail: isFileMode
        ? `docs/ptask（文件账本 Markdown 事实源${board ? `，revision ${board.revision}，${board.tasks.length} 条活跃` : ''}；SQLite 仅索引/缓存）`
        : `${database}${board ? `（revision ${board.revision}，${board.tasks.length} 条活跃；全局 SQLite 主库）` : '（未初始化，运行 ptask-migrate init）'}${board ? '；⚠ 仍在全局 SQLite 主库：可迁移到文件账本（docs/ptask Markdown 为事实源）——先 ptask-migrate files --dry-run 对账，确认后 ptask-migrate files 执行' : ''}`,
    },
    { name: 'org', status: !hasBoard ? 'warn' : orgError || orgIssues ? 'fail' : 'ok', detail: isFileMode ? orgDetail.replace(/^SQLite（/, '文件账本（') : orgDetail },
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
      name: 'legacyStore',
      status: legacyStoreFiles.length && !legacyStoreMoved.length ? 'warn' : 'ok',
      detail: legacyStoreFiles.length
        ? legacyStoreMoved.length
          ? `已归档 ${legacyStoreMoved.length} 个旧版任务文件到 docs/ptask/.legacy-archive/（当前台账在全局 SQLite，旧文件与台账无关）`
          : `发现 ${legacyStoreFiles.length} 个旧版任务文件（${legacyStoreFiles.map((file) => path.basename(file)).slice(0, 4).join('、')}${legacyStoreFiles.length > 4 ? ' 等' : ''}）：当前台账在全局 SQLite（见 database 行），旧文件与台账无关；doctor --repair 归档`
        : '无旧版任务文件残留',
    },
    {
      name: 'docTaskIds',
      status: docTaskIdScan.unknown.length ? 'warn' : 'ok',
      detail: docTaskIdScan.unknown.length
        ? `文档引用的任务 ID 有 ${docTaskIdScan.unknown.length} 个不在当前台账（${docTaskIdScan.unknown.slice(0, 8).join('、')}${docTaskIdScan.unknown.length > 8 ? ' 等' : ''}）：可能是其他项目的 ID 或笔误；引用任务 ID 前先 task show 验证语义`
        : `扫描 ${docTaskIdScan.files} 个 md 文件，任务 ID 引用 ${docTaskIdScan.refs} 处均在台账中`,
    },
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
      name: 'legacySkills',
      status: legacySkillLinks.copies.length ? 'warn' : legacySkillLinks.links.length && !bool(flags.repair) ? 'warn' : 'ok',
      detail: legacySkillLinks.links.length || legacySkillLinks.copies.length
        ? [
            legacySkillLinks.removed.length ? `已移除旧链接 ${legacySkillLinks.removed.length} 个` : legacySkillLinks.links.length ? `发现旧技能链接 ${legacySkillLinks.links.length} 个（运行 ptask doctor --repair 清理）` : '',
            legacySkillLinks.copies.length ? `保留用户副本/目录 ${legacySkillLinks.copies.length} 个：${legacySkillLinks.copies.map((item) => item.path).join('、')}` : '',
          ].filter(Boolean).join('；')
        : '无旧 skills 残留入口',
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
      name: 'locks',
      status: staleLocks.length ? 'warn' : 'ok',
      detail: existingLocks.length
        ? [
            staleLocks.length
              ? `发现 stale 锁 ${staleLocks.length} 个：${staleLocks.map((entry) => `${entry.label}（${entry.reason}，PID ${entry.holder?.pid ?? '?'}）`).join('；')}${bool(flags.repair) ? '' : '；运行 ptask doctor --repair 回收（或 --lock-status 查看）'}`
              : `锁文件 ${existingLocks.length} 个均有活持有者：${existingLocks.map(formatLockLine).join('；')}`,
            lockRepair && lockRepair.removed ? `；已回收 stale 锁 ${lockRepair.removed} 个` : '',
          ].join('')
        : '未发现残留锁文件（无 stale 锁）',
    },
    {
      name: 'processes',
      status: processes.orphanWorkers.length || processes.agedClients.length ? 'warn' : 'ok',
      detail: [
        `daemon worker 活跃 PID ${processes.activeWorkerPid ?? '无'}`,
        `孤儿 worker ${processes.orphanWorkers.length} 个${processes.orphanWorkers.length ? `（PID ${processes.orphanWorkers.slice(0, 6).map((entry) => entry.pid).join('、')}${processes.orphanWorkers.length > 6 ? ' 等' : ''}）` : ''}`,
        `超龄 CLI ${processes.agedClients.length} 个（阈值 ${Math.round(processes.cliMaxAgeMs / 60000)} 分钟${processes.agedClients.length ? `，PID ${processes.agedClients.slice(0, 6).map((entry) => entry.pid).join('、')}` : ''}）`,
        processes.orphanWorkers.length || processes.agedClients.length ? '运行 ptask doctor --repair 清理' : '',
      ].filter(Boolean).join(' · ') + (processRepair && processRepair.total
        ? `；已清理孤儿 worker ${processRepair.killedWorkers.length} 个、超龄 CLI ${processRepair.killedClients.length} 个、失效登记 ${processRepair.deadEntries} 条`
        : ''),
    },
  ]

  if (bool(flags.json)) {
    writeJson({ ok: true, action: 'doctor', checks, paths: { ...paths, tags: undefined }, actor: info, legacySkillLinks })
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
