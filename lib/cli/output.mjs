/**
 * Output contract for `ptask`.
 *
 * Text goes to stdout normally. With `--json`, stdout carries exactly one JSON
 * document and all diagnostics go to stderr. Exit codes let shell scripts
 * branch without parsing text.
 */
import { TodoError } from '../model.js'

export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  CONFLICT: 4,
  INVALID: 5,
  PARSE_ERROR: 6,
  IO_ERROR: 6,
  NO_PROJECT: 7,
  DEPENDENCY_CYCLE: 8,
  TAG_NOT_FOUND: 9,
  NOT_READY: 10,
  /** Cross-session hold: another live session owns the task. Guided refusal —
   *  check `ptask status --sessions`, then `ptask task start <id> --takeover` when it is gone. */
  SESSION_HELD: 11,
  LINK_FAILED: 1,
  TIMEOUT: 12,
}

export function exitCodeOf(error) {
  if (error instanceof TodoError && EXIT[error.code] !== undefined) return EXIT[error.code]
  if (error && typeof error.code === 'string' && EXIT[error.code] !== undefined) return EXIT[error.code]
  return EXIT.ERROR
}

export function write(text) {
  const value = String(text ?? '')
  process.stdout.write(value.endsWith('\n') ? value : `${value}\n`)
}

/** CLI JSON never exposes retired task fields; legacy stored values stay untouched on disk. */
function withoutRetiredTaskFields(value) {
  if (Array.isArray(value)) return value.map(withoutRetiredTaskFields)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, child] of Object.entries(value)) {
    if (key === 'urgency' || key === 'tags') continue
    out[key] = withoutRetiredTaskFields(child)
  }
  return out
}

export function writeJson(value) {
  process.stdout.write(`${JSON.stringify(withoutRetiredTaskFields(value))}\n`)
}

export function reportError(error, json) {
  const code = error instanceof TodoError
    ? error.code
    : error && typeof error.code === 'string' && EXIT[error.code] !== undefined
      ? error.code
      : 'IO_ERROR'
  const message = error && error.message ? error.message : String(error)
  const data = error && error.data && typeof error.data === 'object' ? error.data : null
  if (json) {
    const payload = { ok: false, code, message }
    // Structured detail travels with the error so `--json` consumers can
    // branch without parsing the message (T-0600): retryable / retryAfterMs /
    // holder / hint at the top level, plus the raw data block.
    if (data) {
      for (const key of [
        'retryable', 'retryAfterMs', 'holder', 'hint', 'terminal', 'commands',
        'gate', 'timeoutMs', 'releasedLocks', 'unfinished', 'unaccepted',
      ]) {
        if (data[key] !== undefined) payload[key] = data[key]
      }
      payload.data = data
    }
    process.stderr.write(`${JSON.stringify(payload)}\n`)
  } else {
    const lines = [`[${code}] ${message}`]
    if (data && data.hint) lines.push(`提示：${data.hint}`)
    if (Array.isArray(data?.commands)) {
      for (const command of data.commands) lines.push(`可执行命令：${command}`)
    }
    process.stderr.write(`${lines.join('\n')}\n`)
  }
  process.exitCode = exitCodeOf(error)
}

/** Map a service result to the JSON payload, dropping the full board. */
export function resultPayload(action, result) {
  const payload = { ok: true, action, message: result.message }
  for (const field of [
    'task',
    'version',
    'versionSource',
    'versionWarning',
    'mergeWarning',
    'goal',
    'noop',
    'versions',
    'currentVersion',
    'activated',
    'blockMeta',
    'decisionRequest',
    'claimed',
    'skipped',
    'available',
    'warning',
    'suggestedDecision',
    'warnings',
    'evidence',
    'unlocked',
    'milestone',
    'notes',
    'archive',
    'coverage',
    'docHint',
    'archived',
    'moved',
    'brief',
  'handoff',
    'reclaimed',
    'forcedCloseout',
    'candidates',
    'activeHolds',
    'checked',
    'versionActivation',
  'afterMs',
  'disabled',
  'dryRun',
  'resources',
    'resource',
    'precondition',
    'edge',
    'id',
    'title',
    'up',
    'down',
    'cycle',
  ]) {
    if (result[field] !== undefined) payload[field] = result[field]
  }
  return payload
}

/**
 * Text hint appended to `task done` when the task closed a milestone: the
 * acceptance event is still missing (tasks done ≠ milestone accepted), so the
 * hint spells out the acceptance step — criteria check, evidence-gated close,
 * sign-off when required — and only then the archive command (ask the user).
 * 需求池（default）不归档，因此不出这条提示。
 */
export function doneMilestoneHint(result) {
  const milestone = result && result.milestone
  if (!milestone || milestone.complete !== true) return ''
  if (milestone.archivable === false || milestone.code === 'default') return ''
  const criteria = milestone.acceptanceCriteriaCount
    ? `对照其 ${milestone.acceptanceCriteriaCount} 条验收标准`
    : '先 milestone update 补填 --criteria 再对照验收标准'
  const signOff =
    milestone.acceptMode && milestone.acceptMode !== 'self'
      ? ` --sign-off "用户签收凭证"`
      : ''
  return (
    `\n里程碑 ${milestone.code} 任务已全部完成，进入待验收：任务完成不等于验收——请${criteria}逐项核验，` +
    `验收通过后关闭：ptask milestone update ${milestone.code} --status done --evidence "交付物与验证方式"${signOff}；` +
    `需用户签收时保持未结束并明确请求确认。归档前先询问用户：任务归档用 ptask task update <id> --archived（批量归档无直接替代，逐条处理）`
  )
}
