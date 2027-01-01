/**
 * Edge sanitization for user-supplied text fields (task titles, milestone
 * names/deliverables).
 *
 * Why: shell dialect mixing (bash-style escaped quotes inside PowerShell)
 * leaves stray backslashes/quotes wrapping a value — PowerShell treats the
 * backslash as a literal character and the quote as a delimiter — and the CLI
 * stores whatever it is given, so the corruption becomes permanent ledger
 * data. Trimming edge characters here with a stderr warning keeps --json
 * stdout clean while making the cleanup visible instead of silent.
 */
const EDGE_CHARS = new Set(['\\', '"', "'", '\u201c', '\u201d', '\u2018', '\u2019'])

export function sanitizeEdgeText(value) {
  if (typeof value !== 'string') return { value, cleaned: false }
  const trimmed = value.trim()
  let start = 0
  let end = trimmed.length
  while (start < end && EDGE_CHARS.has(trimmed[start])) start += 1
  while (end > start && EDGE_CHARS.has(trimmed[end - 1])) end -= 1
  const cleaned = trimmed.slice(start, end)
  return { value: cleaned, cleaned: cleaned !== value }
}

/** Warn on stderr (never stdout: --json consumers parse stdout). */
export function warnSanitized(field) {
  process.stderr.write(
    `⚠ 入参清洗：${field} 的首尾空白/反斜杠/引号已去除；pwsh 传文本请用单引号或落脚本文件。\n`,
  )
}
