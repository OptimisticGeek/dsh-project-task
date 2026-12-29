/**
 * Entry point for the global `ptask` command.
 *
 * The primary surface is short verbs (`ptask show`, `ptask ready`). The
 * historical domain form (`ptask task show`) remains as a hidden alias.
 */
import { bool, parseArgs } from '../lib/cli/args.mjs'
import { makeContext } from '../lib/cli/context.mjs'
import {
  blockCommand,
  claimCommand,
  closeoutCommand,
  continueCommand,
  createCommand,
  doneCommand,
  getCommand,
  initCommand,
  listCommand,
  nextCommand,
  pingCommand,
  releaseCommand,
  status,
  timelineCommand,
  updateCommand,
  whoami,
} from '../lib/cli/commands.mjs'
import { taskCommand } from '../lib/cli/task.mjs'
import { sessionCommand } from '../lib/cli/session-cmd.mjs'
import { inboxCommand } from '../lib/cli/inbox.mjs'
import { milestoneCommand, versionCommand } from '../lib/cli/org.mjs'
import { contextCommand } from '../lib/cli/context-cmd.mjs'
import { resCommand } from '../lib/cli/res.mjs'
import { preCommand } from '../lib/cli/pre.mjs'
import { causeCommand } from '../lib/cli/cause.mjs'
import { gitCommand } from '../lib/cli/git.mjs'
import { indexCommand } from '../lib/cli/index.mjs'
import { adminCommand } from '../lib/cli/admin.mjs'
import { migrateCommand } from '../lib/cli/migrate.mjs'
import { doctorCommand } from '../lib/cli/doctor.mjs'
import { detailCommand, warmDetailService } from '../lib/cli/detail.mjs'
import { progressCommand } from '../lib/cli/progress.mjs'
import { registerCurrentProject } from '../lib/cli/register.mjs'
import { printHelp } from '../lib/cli/help.mjs'
import { rejectRemovedCommand } from '../lib/cli/removed.mjs'
import { TASK_SHORT, schemaJson } from '../lib/cli/schema.mjs'
import { write, writeJson } from '../lib/cli/output.mjs'
import { TodoError } from '../lib/model.js'
import { reclaimStaleTasks } from '../lib/service.js'
import { touchHeartbeat } from '../lib/presence.js'

/**
 * Pure read commands that must not mutate the ledger — not even through the
 * lazy auto-reclaim sweep. Mutating commands keep sweeping; `--no-sweep`
 * opts any single invocation out explicitly.
 */
function isReadOnlyInvocation(command, args) {
  // inbox list/ack/done only touch the boss-inbox sidecar, never the ledger.
  const READ_ONLY_VERBS = new Set(['status', 'list', 'get', 'show', 'ready', 'suggest', 'timeline', 'whoami', 'closeout', 'session', 'sessions', 'progress', 'ping', 'inbox'])
  if (READ_ONLY_VERBS.has(command)) return true
  if (command === 'task') {
    const action = args[0] || 'list'
    if (['ready', 'show', 'get', 'list', 'status', 'suggest'].includes(action)) return true
    if (action === 'dep' && (!args[1] || args[1] === 'list')) return true
    return false
  }
  // Top-level short verbs of the task domain (schema.mjs TASK_SHORT).
  if (command === 'dep') return !args[0] || args[0] === 'list'
  if (command === 'note') return args[0] === 'get'
  if (['milestone', 'version', 'res', 'pre', 'cause'].includes(command)) return ['list', 'get', 'chain'].includes(args[0])
  if (command === 'admin') return ['check', 'people', 'export', 'templates', 'backup-export'].includes(args[0])
  if (command === 'index') return ['status'].includes(args[0])
  if (command === 'policy') return ['show', 'profiles'].includes(args[0])
  if (command === 'worktree') return args[0] === 'status' || args[0] === 'audit'
  if (command === 'superagent') return args[0] === 'status'
  return false
}

/** Tool version, or null when package.json is unavailable. */
async function toolVersion() {
  try {
    const { readFileSync } = await import('node:fs')
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return pkg.version || null
  } catch {
    return null
  }
}

const CORE = {
  status,
  closeout: closeoutCommand,
  inbox: inboxCommand,
  list: listCommand,
  get: getCommand,
  next: nextCommand,
  continue: continueCommand,
  create: createCommand,
  claim: claimCommand,
  unclaim: releaseCommand,
  release: releaseCommand,
  block: blockCommand,
  done: doneCommand,
  update: updateCommand,
  timeline: timelineCommand,
  whoami,
  ping: pingCommand,
  init: initCommand,
}

const DOMAINS = {
  task: taskCommand,
  milestone: milestoneCommand,
  version: versionCommand,
  context: contextCommand,
  res: resCommand,
  pre: preCommand,
  cause: causeCommand,
  git: gitCommand,
  index: indexCommand,
}

export async function main(argv) {
  const parsed = parseArgs(argv)
  const flags = parsed.flags

  // The one-time org-v2 migration runs while the database is still on the v1
  // schema. Lift the schema guard for this process only — startup code
  // (username/presence resolution) may read the untouched settings/projects
  // tables; the migration functions restore the flag when they finish, and
  // task-table writes remain blocked by the missing-column SQL errors anyway.
  if (parsed.command === 'migrate' && (parsed.args[0] === 'org-v2' || parsed.args[0] === 'version-v0.1.0')) {
    process.env.PTASK_MIGRATING = '1'
  }

  if (flags.version === true && !parsed.command) {
    const version = await toolVersion()
    write(`ptask ${version || 'unknown'}`)
    return
  }

  if (!parsed.command || parsed.command === 'help' || flags.help === true) {
    // `ptask show --help` resolves to the task domain's `get` action.
    const isHelpVerb = parsed.command === 'help'
    const target = isHelpVerb ? parsed.args[0] : parsed.command
    const targetAction = isHelpVerb ? parsed.args[1] : parsed.args[0]
    const helpAction = TASK_SHORT.get(target) || targetAction
    // `sessions` is a top-level alias of `session list`; `context` an alias of `note`.
    const helpTarget = target === 'context' ? 'note' : target === 'sessions' ? 'session' : target && TASK_SHORT.has(target) ? 'task' : target
    printHelp(helpTarget, helpAction, { all: bool(flags.all) })
    return
  }

  if (parsed.command === 'schema') {
    writeJson(schemaJson(await toolVersion()))
    return
  }

  // Retired command families (stage layer, org v2) get a guided refusal here,
  // before any project resolution — the error must not depend on cwd.
  rejectRemovedCommand(parsed.command)

  // Global detail commands do not require a project and never register one.
  if (parsed.command === 'detail') {
    await detailCommand(parsed, flags)
    return
  }

  // 0.5.0-beta: local MCP service. Configuration is read internally by the
  // MCP process; this CLI entry only starts the service (no config flags).
  if (parsed.command === 'mcp') {
    const action = parsed.args && parsed.args[0] ? parsed.args[0] : 'serve'
    if (action !== 'serve') throw new TodoError('INVALID', `未知 mcp 子命令：${action}（仅 serve）`)
    const { serveMcp } = await import('../lib/mcp/server.mjs')
    await serveMcp()
    return
  }

  const ctx = makeContext(flags, parsed.command)
  ctx.positional = parsed.args

  // Presence heartbeat: every project command records that this session is
  // here, so cross-session takeover guidance has a recency signal. Inside the
  // daemon the per-request env identifies the issuing session. Best effort —
  // presence must never fail or even slow the command.
  if (ctx.session) {
    try {
      touchHeartbeat(ctx.session, { command: parsed.command })
    } catch {
      /* advisory only */
    }
  }

  // A failed project command must not leave a registry entry behind. After a
  // successful one, registration is best-effort and its diagnostics go to stderr.
  const runProject = async (operation) => {
    // Lazy lease maintenance for standalone ptask in any AI tool: mutating
    // project commands first return abandoned doing claims to the ready pool.
    // Pure read commands (`status`, `session`, `show`, ...) stay read-only;
    // `--no-sweep` opts any invocation out; explicit reclaim inspection keeps
    // its preview semantics; bootstrap and migration commands never sweep.
    const explicitReclaim = parsed.command === 'admin' && parsed.args[0] === 'reclaim-stale'
    const readOnly = isReadOnlyInvocation(parsed.command, parsed.args)
    if (!explicitReclaim && !bool(flags['no-sweep']) && !readOnly && !['init', 'migrate', 'doctor', 'index'].includes(parsed.command)) {
      try {
        const swept = await reclaimStaleTasks(ctx.root, ctx.config, { cwd: ctx.cwd })
        if (swept.reclaimed && swept.reclaimed.length) {
          process.stderr.write(`↻ 自动回收 ${swept.reclaimed.length} 个长期无写回的任务占用：${swept.reclaimed.map((item) => `${item.id}（原负责人 ${item.previousHolder || '未指派'}）`).join('、')}；已释放回待办，未标记完成或归档。\n`)
        }
      } catch {
        // Lazy maintenance is best-effort and silent on failure: the real
        // command must still report its own parse/project error unchanged.
      }
    }
    await operation()
    // `index` works on docs/ptask alone (no legacy SQLite project required).
    if (parsed.command !== 'index') {
      try {
        const registration = await registerCurrentProject(ctx)
        if (registration.warning) process.stderr.write(`⚠ ${registration.warning}\n`)
      } catch (error) {
        const reason = error && error.message ? error.message : String(error)
        process.stderr.write(`⚠ 项目详情登记失败：${reason}；详情链接暂不可用（不影响本次 ptask 操作）。\n`)
      }
    }
    // Every successful project command warms the local read-only detail service.
    // Warm-up is best-effort and never changes this command's output or status;
    // `detail link` still waits for readiness and reports any real failure.
    try {
      await warmDetailService()
    } catch {
      /* A failed warm-up must not turn an already successful ptask command into a failure. */
    }
  }

  if (parsed.command === 'note') {
    ctx.positional = parsed.args
    await runProject(() => contextCommand(ctx, flags))
    return
  }

  if (parsed.command === 'progress') {
    ctx.positional = parsed.args
    await runProject(() => progressCommand(ctx, flags))
    return
  }

  if (parsed.command === 'session' || parsed.command === 'sessions') {
    ctx.positional = parsed.args
    await runProject(() => sessionCommand(ctx, flags, parsed.command === 'session' ? 'one' : 'list'))
    return
  }

  // Optional DSH integrations are loaded only when explicitly invoked. Core
  // ptask commands never import the DSH task-mode policy, SuperAgent ledger or
  // worktree registry, so ptask runs unchanged from any other AI tool.
  if (parsed.command === 'policy' || parsed.command === 'worktree' || parsed.command === 'superagent') {
    ctx.positional = parsed.args
    await runProject(async () => {
      if (parsed.command === 'policy') return (await import('../lib/cli/policy.mjs')).policyCommand(ctx, flags)
      if (parsed.command === 'worktree') return (await import('../lib/cli/worktree.mjs')).worktreeCommand(ctx, flags)
      return (await import('../lib/cli/superagent.mjs')).superagentCommand(ctx, flags)
    })
    return
  }

  if (TASK_SHORT.has(parsed.command)) {
    ctx.positional = [TASK_SHORT.get(parsed.command), ...parsed.args]
    await runProject(() => taskCommand(ctx, flags))
    return
  }

  if (parsed.command in DOMAINS) {
    await runProject(() => DOMAINS[parsed.command](ctx, flags))
    return
  }

  if (parsed.command in CORE) {
    await runProject(() => CORE[parsed.command](ctx, flags))
    return
  }

  if (parsed.command === 'admin') {
    ctx.positional = parsed.args
    await runProject(() => adminCommand(ctx, flags))
    return
  }

  if (parsed.command === 'migrate') {
    // Dry-run is strictly read-only: no auto-registration, warm-up or implicit import.
    if (bool(flags['dry-run'])) await migrateCommand(ctx, flags)
    else await runProject(() => migrateCommand(ctx, flags))
    return
  }

  if (parsed.command === 'doctor') {
    await runProject(() => doctorCommand(ctx, flags))
    return
  }

  throw new TodoError('INVALID', `未知命令：${parsed.command}。运行 ptask --help 查看可用命令。`)
}

