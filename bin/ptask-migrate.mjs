#!/usr/bin/env node
/**
 * ptask-migrate — setup / migration / backup entry.
 *
 * Moved out of the daily `ptask` surface (0.6.0 refactor): project init,
 * legacy-ledger migration, backup export/import, skill installation and the
 * future version-upgrade steps live here so the resident CLI stays a small
 * coordination surface. Runs directly (never daemon-proxied) and reuses the
 * same handlers/lib as `ptask`.
 */
import '../lib/quiet-sqlite-warning.js'
import { bool, parseArgs } from '../lib/cli/args.mjs'
import { makeContext, resolveRoot } from '../lib/cli/context.mjs'
import { NEXT_HANDLERS } from '../lib/cli/next-commands.mjs'
import { reportError, write, writeJson } from '../lib/cli/output.mjs'

const HELP = [
  'ptask-migrate — 初始化 / 迁移 / 备份 / 技能安装（独立运维入口）',
  '',
  '用法：ptask-migrate <子命令> [参数] [--project DIR] [--actor NAME] [--json]',
  '',
  '子命令：',
  '  init                初始化项目任务库',
  '  migrate <动作>      台账迁移：files / org-v2 / version-v0.1.0 / default-done（--dry-run 只预览）',
  '  files|org-v2|version-v0.1.0|default-done  等同 migrate <动作>',
  '  backup export       导出备份到 stdout',
  '  backup import       从备份文件导入',
  '  backup import-file  从 md/xlsx/json 任务清单导入任务',
  '  skills install      安装内置 skills（软连接到项目 .agents/skills）',
  '  upgrade             升级项目文档/台账布局到当前版本（--dry-run 只预览；幂等可重跑）',
  '',
  '说明：日常协调（task/version/milestone/status）请使用 `ptask`；文档资料用 `ptask-doc`。',
]

async function main(argv) {
  const parsed = parseArgs(argv)
  const flags = parsed.flags

  if (!parsed.command || parsed.command === 'help' || flags.help === true) {
    write(HELP.join('\n'))
    return
  }

  const sub = parsed.command
  const rest = [...parsed.args]

  if (sub === 'help' || false) {
    write(HELP.join('\n'))
    return
  }

  if (sub === 'upgrade') {
    const { upgradeProject, formatUpgrade } = await import('../lib/upgrade.js')
    const root = resolveRoot(flags)
    const result = upgradeProject(root, { dryRun: bool(flags['dry-run']) })
    if (bool(flags.json)) writeJson(result)
    else write(formatUpgrade(result))
    return
  }

  if (sub === 'skills') {
    // Skill install never needs a ledger: skip the project guard on purpose.
    const action = rest[0] && !rest[0].startsWith('-') ? rest[0] : null
    if (action !== 'install') {
      throw Object.assign(new Error('skills 仅支持 install：ptask-migrate skills install [--project DIR]'), { code: 'INVALID' })
    }
    const { skillsCommand } = await import('../lib/cli/skills.mjs')
    await skillsCommand({ root: resolveRoot(flags), positional: [action, ...rest.slice(1)] }, flags)
    return
  }

  const MIGRATE_ACTIONS = ['files', 'org-v2', 'version-v0.1.0', 'default-done']
  let resolved = sub
  let resolvedRest = rest
  if (MIGRATE_ACTIONS.includes(sub)) {
    resolved = 'migrate'
    resolvedRest = [sub, ...rest]
  }
  if (!['init', 'migrate', 'backup'].includes(resolved)) {
    throw Object.assign(new Error(`未知子命令：${sub}。运行 ptask-migrate --help 查看用法`), { code: 'INVALID' })
  }

  const ctx = makeContext(flags, resolved)
  ctx.positional = resolvedRest

  if (resolved === 'backup' && (!resolvedRest.length || resolvedRest[0].startsWith('-'))) {
    throw Object.assign(new Error('backup 需要子命令：export / import / import-file'), { code: 'INVALID' })
  }

  const handler = NEXT_HANDLERS[resolved]
  if (!handler) throw Object.assign(new Error(`子命令不可用：${resolved}`), { code: 'INVALID' })
  await handler(ctx, flags)
}

const argv = process.argv.slice(2)
try {
  await main(argv)
} catch (error) {
  reportError(error, argv.includes('--json'))
}
