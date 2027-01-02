/**
 * `ptask index ...` — manage the disposable SQLite index that follows
 * docs/ptask/** (the Markdown source of truth). Nothing here rewrites
 * Markdown files; every command only reads files and updates the cache.
 */
import { DocIndex } from '../index/sync.js'
import { DocError } from '../docs/codec.js'
import { TodoError } from '../model.js'
import { bool, many, one } from './args.mjs'
import { write, writeJson } from './output.mjs'

function textOf(value) {
  return value !== undefined && value !== true ? String(value) : undefined
}

function emit(flags, payload, text) {
  if (bool(flags.json)) writeJson(payload)
  else write(text)
}

function errorLines(errors, limit = 8) {
  if (!errors || !errors.length) return ''
  const lines = errors.slice(0, limit).map((entry) => `  - ${entry.path}: ${entry.code || 'ERROR'} ${entry.message || ''}`.trimEnd())
  if (errors.length > limit) lines.push(`  … 另有 ${errors.length - limit} 条，见 ptask index status --json`)
  return `\n问题：\n${lines.join('\n')}`
}

function syncText(label, stats) {
  return `${label}：解析 ${stats.parsed || 0} 个文件；新增 ${stats.inserted || 0}、更新 ${stats.updated || 0}、仅更新 stat ${stats.statOnly || 0}、无变化 ${stats.noop || 0}、删除 ${stats.deleted || 0}、非法 ${stats.invalid || 0}、冲突 ${stats.conflicts || 0}、忽略 ${stats.ignored || 0}、重试 ${stats.retries || 0}。${errorLines(stats.errors)}`
}

function statusText(s) {
  if (!s.initialized) {
    return `索引尚未初始化。\n索引库：${s.dbPath}\n运行 ptask index rebuild 从 docs/ptask 冷启动建立索引。`
  }
  const git = s.git.recordedTree === s.git.currentTree || (!s.git.recordedTree && !s.git.currentTree)
    ? '与 HEAD 一致'
    : `落后于 HEAD（记录 ${s.git.recordedTree || '无'} → 当前 ${s.git.currentTree || '无'}）`
  const lines = [
    `索引库：${s.dbPath}`,
    `状态：已初始化 · schema v${s.schemaVersion} · 引擎 ${s.engineVersion} · 单一热库（无 FTS/关系表/统计表）`,
    `热库范围（1+N+1）：active ${s.hot?.active || '无'} · N=${s.hot?.n ?? '-'} · 收录版本 ${s.hot?.versions?.length ? s.hot.versions.join('、') : '无'} + 需求池`,
    `文档：版本 ${s.counts.versions} · 里程碑 ${s.counts.milestones} · 任务 ${s.counts.tasks} · 文件记录 ${s.counts.files}`,
    `git：${git}`,
    `时间：cold ${s.lastColdAt || '-'} · reconcile ${s.lastReconcileAt || '-'} · sync ${s.lastSyncAt || '-'} · verify ${s.lastVerifyAt || '-'}`,
    `待处理：脏路径 ${s.counts.dirty} · 错误 ${s.counts.errors}`,
  ]
  if (s.errors.length) {
    lines.push('问题：')
    for (const entry of s.errors.slice(0, 20)) lines.push(`  - ${entry.path}: ${entry.code} ${entry.message}`)
    if (s.errors.length > 20) lines.push(`  … 另有 ${s.errors.length - 20} 条`)
  }
  return lines.join('\n')
}

export async function indexCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'status'
  const restArgs = (ctx.positional || []).slice(1).filter((value) => value !== true).map(String)
  let idx = null
  try {
    idx = new DocIndex({ root: ctx.root, config: ctx.config, dbPath: textOf(one(flags.db)) })
    switch (action) {
      case 'status': {
        const status = idx.status()
        if (bool(flags.json)) writeJson(status)
        else write(statusText(status))
        return
      }
      case 'init': {
        const result = await idx.initAsync({ force: bool(flags.force) })
        emit(flags, { ok: true, action: 'index_init', ...result }, `索引已就绪：${result.alreadyInitialized ? '此前已初始化' : `冷启动解析 ${result.parsed} 个文档、非法 ${result.invalid || 0}、重复 ${result.duplicates || 0}、未识别 ${result.unknown || 0}`}`)
        return
      }
      case 'sync': {
        if (bool(flags.git)) {
          const result = await idx.syncGitAsync()
          emit(flags, { ok: true, action: 'index_sync_git', ...result }, result.changed
            ? syncText(`git 树差异同步（${result.changes || 0} 个变更路径${result.fallback ? `，回退原因 ${result.fallback}` : ''}${result.advanced === false ? '，游标未推进' : ''}）`, result.stats || {})
            : 'git 树未变化，无需同步。')
          return
        }
        const paths = [...many(flags.path), ...restArgs]
        if (paths.length) {
          if (!idx.isInitialized()) await idx.initAsync()
          const stats = await idx.syncPathsAsync(paths, { reason: 'cli' })
          emit(flags, { ok: true, action: 'index_sync_paths', paths, stats }, syncText(`已同步 ${paths.length} 个指定路径`, stats))
          return
        }
        if (!idx.isInitialized()) {
          const built = await idx.initAsync()
          emit(flags, { ok: true, action: 'index_sync', initialized: true, cold: built, stats: built.drained || {} }, `索引冷启动完成（解析 ${built.parsed} 个文档）。`)
          return
        }
        const stats = await idx.drainAsync()
        emit(flags, { ok: true, action: 'index_sync', stats }, syncText('已排空待处理队列', stats))
        return
      }
      case 'reconcile': {
        const result = await idx.reconcileAsync()
        emit(flags, { ok: true, action: 'index_reconcile', ...result }, `${syncText(`对账完成（stat 扫描 ${result.scanned ?? 0} 个候选、移除 ${result.removed ?? 0} 个失效行）`, result)}`)
        return
      }
      case 'verify': {
        const result = await idx.verifyDeepAsync()
        emit(flags, { ok: true, action: 'index_verify', deep: true, ...result }, `深度校验完成：读取并比对 ${result.checked ?? 0} 个文件，修复 ${result.repaired ?? 0} 个索引条目、移除 ${result.removed ?? 0} 个失效行、非法 ${result.invalid ?? 0} 个。${errorLines(result.errors)}`)
        return
      }
      case 'rebuild': {
        const result = await idx.rebuildAsync()
        emit(flags, { ok: true, action: 'index_rebuild', ...result }, `索引已重建：解析 ${result.parsed} 个文档、非法 ${result.invalid || 0}、重复 ${result.duplicates || 0}、未识别 ${result.unknown || 0}。${errorLines(result.errors)}`)
        return
      }
      case 'watch': {
        if (!idx.isInitialized()) await idx.initAsync()
        const debounceMs = Number(textOf(one(flags.debounce)) || 250)
        const gitPollMs = Number(textOf(one(flags['git-poll'])) || 3000)
        const watcher = idx.startWatcher({ debounceMs, gitPollMs })
        if (bool(flags.json)) writeJson({ ok: true, action: 'index_watch', watching: true, dbPath: idx.dbPath, debounceMs, gitPollMs })
        else write(`正在监听 docs/ptask 与 git 变更（防抖 ${debounceMs}ms，git 轮询 ${gitPollMs}ms，Ctrl+C 退出）…`)
        await new Promise((resolve) => {
          const stop = () => { watcher.stop(); resolve() }
          process.once('SIGINT', stop)
          process.once('SIGTERM', stop)
          if (idx.dbPath) { /* keep reference for liveness */ }
        })
        return
      }
      default:
        throw new TodoError('INVALID', `未知 index 子命令：${action}（可用：status/init/sync/reconcile/verify/rebuild/watch）`)
    }
  } catch (error) {
    if (error instanceof DocError) throw new TodoError(error.code === 'CONFLICT' ? 'CONFLICT' : 'INVALID', error.message)
    throw error
  } finally {
    try { idx?.close() } catch { /* ignore */ }
  }
}
