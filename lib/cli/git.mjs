/**
 * `ptask git ...` — link the project to a repository and manage the optional
 * prepare-commit-msg hook.
 */
import path from 'node:path'
import { installHook, linkRepo, uninstallHook } from '../git.js'
import { syncGitDelivery } from '../git-monitor.js'
import { TodoError } from '../model.js'
import { bool, one } from './args.mjs'
import { write, writeJson } from './output.mjs'

export async function gitCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'link'
  const dir = one(flags.dir) && one(flags.dir) !== true ? path.resolve(String(one(flags.dir))) : ctx.cwd
  if (action === 'link') {
    const result = await linkRepo(ctx.root, ctx.config, dir)
    if (bool(flags.json)) writeJson({ ok: true, action: 'git_link', ...result })
    else write(`已关联仓库：${result.value}\n配置：${result.file}`)
    return
  }
  if (action === 'hook') {
    const sub = (ctx.positional && ctx.positional[1]) || 'install'
    if (sub === 'install') {
      const result = await installHook(dir, { force: bool(flags.force) })
      if (bool(flags.json)) writeJson({ ok: true, action: 'git_hook_install', ...result })
      else write(`已安装 prepare-commit-msg 钩子：${result.path}`)
      return
    }
    if (sub === 'uninstall') {
      const result = await uninstallHook(dir, { force: bool(flags.force) })
      if (bool(flags.json)) writeJson({ ok: true, action: 'git_hook_uninstall', ...result })
      else write(result.removed ? `已移除钩子：${result.path}` : `没有钩子：${result.path}`)
      return
    }
    throw new TodoError('INVALID', `未知 git hook 子命令：${sub}（install/uninstall）`)
  }
  if (action === 'sync') {
    const options = {
      fetch: !bool(flags['no-fetch']),
      activeWindowDays: one(flags['active-window-days']) && one(flags['active-window-days']) !== true ? Number(one(flags['active-window-days'])) : undefined,
      candidateLimit: one(flags.limit) && one(flags.limit) !== true ? Number(one(flags.limit)) : undefined,
      mainBranch: one(flags['main-branch']) && one(flags['main-branch']) !== true ? String(one(flags['main-branch'])) : undefined,
      riskGraceHours: one(flags['risk-hours']) && one(flags['risk-hours']) !== true && Number.isFinite(Number(one(flags['risk-hours']))) ? Number(one(flags['risk-hours'])) : undefined,
      actor: ctx.actor,
      person: ctx.person,
      cwd: ctx.cwd,
    }
    const once = async () => {
      const result = await syncGitDelivery(ctx.root, ctx.config, options)
      if (bool(flags.json)) writeJson(result)
      else if (result.workspace) write(result.ok ? `多仓库工作区分支状态同步完成：扫描 ${result.updated} 个仓库，共 ${result.branchCount} 个非默认分支` : `多仓库工作区分支状态同步部分失败：${result.error}`)
      else write(result.ok ? `Git 交付同步完成：检查 ${result.inspected}，更新 ${result.updated}，未变 ${result.unchanged}；${result.defaultBranch}，活跃候选 ${result.activeCandidates.length}` : `Git 交付同步失败：${result.error}`)
      return result
    }
    if (bool(flags.watch)) {
      const seconds = Math.max(30, Number(one(flags.interval)) || 300)
      for (;;) {
        await once()
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
      }
    }
    const result = await once()
    if (!result.ok) process.exitCode = 1
    return
  }
  throw new TodoError('INVALID', `未知 git 子命令：${action}（link/hook/sync）`)
}
