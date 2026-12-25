/**
 * Formatting helpers for human-readable delivery evidence.
 *
 * Evidence is often a compact semicolon/period separated log written for the
 * ledger. The detail page presents the same facts as scannable points instead
 * of a single technical paragraph. Splitting is punctuation-aware: separators
 * inside parentheses, Chinese quotes or braces never break a point apart.
 */

function clean(value) {
  return typeof value === 'string' ? value.trim() : ''
}

const PAIRS = new Map([
  ['（', '）'],
  ['(', ')'],
  ['[', ']'],
  ['【', '】'],
  ['{', '}'],
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
])

/** Split at top-level sentence/semicolon boundaries without breaking nested asides. */
export function splitEvidencePoints(value) {
  const input = clean(value)
  if (!input) return []
  const points = []
  let current = ''
  const stack = []
  const push = () => {
    const item = current
      .replace(/^\s*\d{4}-\d{2}-\d{2}[：:]\s*/, '')
      .replace(/^[•·\-*\s]+/, '')
      .replace(/[。；;\s]+$/g, '')
      .trim()
    if (item) points.push(item)
    current = ''
  }
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    const expected = stack.length ? stack[stack.length - 1] : null
    if (expected !== null && char === expected) {
      stack.pop()
      current += char
      continue
    }
    if (PAIRS.has(char)) {
      stack.push(PAIRS.get(char))
      current += char
      continue
    }
    if (expected === null && (char === '；' || char === ';' || char === '\n' || char === '。')) {
      push()
      continue
    }
    current += char
  }
  push()
  return points
}

/** A standalone commit reference is metadata, not a human result statement. */
export function isCommitMetadataPoint(value) {
  const text = clean(value).replace(/[。；;]+$/g, '').trim()
  if (!text) return false
  if (/^提交(?:记录)?(?:见)?[\s：:]*[0-9a-f]{6,40}(?:[+＋][0-9a-f]{6,40})?(?:[，,\s].*)?$/i.test(text) && text.length <= 90) return true
  if (/^提交记录见/.test(text) && text.length <= 90) return true
  if (/^(?:commit|committed|git\s+commit)\b/i.test(text) && text.length <= 90) return true
  return false
}

/** Presentable result/verification points from evidence or substantive progress. */
export function deliveryPointsOf(value) {
  return splitEvidencePoints(value)
    .map((point) => point.replace(/[，,]+$/g, '').trim())
    .filter((point) => point && !isCommitMetadataPoint(point))
}

// A recorded version can be a placeholder rather than something a reader can
// identify a delivery by. These values stay in the raw ledger, but the UI
// omits them instead of printing a distracting "HEAD" badge.
const LOW_INFORMATION_VERSION = /^(?:head(?:\s*(?:\^|~)[0-9~^@]*)?|head\s*->.*|working[-\s]?tree|worktree|uncommitted|dirty|local|unknown|none|null|undefined|n\/?a|tbd|todo|pending|snapshot|latest|dev|development|master|main|未提交|未发布|未知|暂无|无|待定|快照|本地|当前工作区|临时|[-—_.]+)$/i

/** Return a version that identifies a delivery, or null for placeholder metadata. */
export function meaningfulVersion(value) {
  const text = clean(value).replace(/\s+/g, ' ')
  if (!text || LOW_INFORMATION_VERSION.test(text)) return null
  return text
}

const SOURCE_DETAIL_POINT = /^(?:lib|src|app|templates?|test|tests|docs|packages?|bin|presets?|tools|scripts|components?|server|client)[\\/][^\s，。；;：:]*/i
const VERIFICATION_LOG_POINT = /^(?:\$ |>\s*)?(?:node\s+--test\b|node\s+--check\b|npm\s+(?:run\s+)?(?:test|build|lint|typecheck)\b|npm\s+run\b|pnpm\s+(?:run\s+)?(?:test|build|lint|typecheck)?\b|yarn\s+\w+|npx\s+\w+|pytest\b|cargo\s+test\b|go\s+test\b|dotnet\s+test\b|git\s+(?:diff|status|log)\b|tsc\b|eslint\b|vitest\b|playwright\b)/i

/** A path-led implementation note is supporting detail, not the headline result. */
export function isImplementationDetailPoint(value) {
  const text = clean(value).replace(/^[•·\-*\s]+/, '')
  return Boolean(text) && SOURCE_DETAIL_POINT.test(text)
}

/** Raw command/check logs remain factual verification, but follow human outcomes. */
export function isVerificationLogPoint(value) {
  const text = clean(value).replace(/^[•·\-*\s]+/, '')
  return Boolean(text) && VERIFICATION_LOG_POINT.test(text)
}

/**
 * Order already-split delivery points for the conclusion card without editing
 * their text: outcomes first, raw verification commands next, and source-file
 * implementation notes only as a last-resort fallback when nothing else was
 * written. Source notes stay available in the raw acceptance records.
 */
export function humanFacingPoints(points) {
  const list = (Array.isArray(points) ? points : []).map((point) => clean(point)).filter(Boolean)
  if (list.length <= 1) return list
  const human = list.filter((point) => !isImplementationDetailPoint(point))
  const chosen = human.length ? human : list
  const rank = (point) => (isVerificationLogPoint(point) ? 1 : 0)
  return chosen.map((point, index) => ({ point, index }))
    .sort((a, b) => rank(a.point) - rank(b.point) || a.index - b.index)
    .map((entry) => entry.point)
}
