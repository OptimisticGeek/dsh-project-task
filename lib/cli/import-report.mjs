/**
 * Shared report formatting for task-file imports (T-0547).
 *
 * Used by the production `ptask-migrate backup import-file` action and by the
 * legacy test harness's admin import-file — one formatter, two callers.
 */
/** Text report for `import-file`; JSON imports carry a per-row result list. */
function formatImportReport(result) {
  const lines = []
  const prefix = result.dryRun ? '预览导入' : '导入完成'
  if (result.created === undefined) {
    lines.push(`${prefix}：导入 ${result.imported} 条，跳过 ${result.skipped} 条`)
  } else {
    lines.push(
      `${prefix}：新建 ${result.created} · 更新 ${result.updated} · 未变 ${result.unchanged} · 失败 ${result.failed}（共 ${result.total} 条）`,
    )
    const idsOf = (kind) => result.rows.filter((row) => row.result === kind).map((row) => row.id || row.title)
    for (const [label, kind] of [
      ['新建', 'created'],
      ['更新', 'updated'],
    ]) {
      const ids = idsOf(kind)
      if (!ids.length) continue
      lines.push(`  ${label}：${ids.slice(0, 8).join('、')}${ids.length > 8 ? ` 等 ${ids.length} 条` : ''}`)
    }
    const failed = result.rows.filter((row) => row.result === 'failed')
    if (failed.length) {
      lines.push('  失败明细：')
      for (const row of failed.slice(0, 10)) lines.push(`    ${row.id || row.title || '(无标识)'} — ${row.reason}`)
    }
    const missing = result.rows.filter((row) => row.missingDeps && row.missingDeps.length)
    if (missing.length) {
      lines.push('  依赖未找到（这些依赖已跳过，任务本身照常导入）：')
      for (const row of missing.slice(0, 10)) lines.push(`    ${row.id || row.title} → ${row.missingDeps.join('、')}`)
    }
  }
  if (result.warning) lines.push(`⚠ ${result.warning}`)
  if (result.dryRun) lines.push('未写盘；去掉 --dry-run 执行。')
  return lines.join('\n')
}

export { formatImportReport }
