/**
 * T-0381 (R20, direction C): local reply-history corpus for the progress
 * page's quick-reply "history reference" suggestions. Pure read-only
 * functions over committed data — no writes, no external calls, no LLM.
 *
 * Sources:
 *  - Boss instruction lines (BOSS-INBOX.md): a line like 「任务 T-0375：允许」
 *    is a real boss reply; the text after the task reference is the reply body.
 *  - Task decision records (context.decisions): decisions recorded by the
 *    agent (including the boss's 拍板); the task title supplies context.
 *
 * Matching is deliberately simple — CJK character bigrams + ASCII word tokens
 * with a shared-token threshold. Suggestions are a reference aid with
 * traceable citations (task id shown), not semantic search; a weak match is
 * simply not suggested.
 */

const TASK_REF_RE = /T-\d{4,}/i

/** Token set: lowercase ASCII words (≥3 chars) + CJK character bigrams. */
export function tokenize(text) {
  const clean = String(text || '').toLowerCase()
  const tokens = new Set()
  for (const match of clean.matchAll(/[a-z0-9][a-z0-9._-]{2,}/g)) tokens.add(match[0])
  for (const run of clean.match(/[\u4e00-\u9fff]+/g) || []) {
    if (run.length === 1) {
      tokens.add(run)
      continue
    }
    for (let i = 0; i + 1 < run.length; i += 1) tokens.add(run.slice(i, i + 2))
  }
  return tokens
}

export function countShared(a, b) {
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared
}

export function jaccard(a, b) {
  const shared = countShared(a, b)
  const union = a.size + b.size - shared
  return union ? shared / union : 0
}

/**
 * Build the corpus. `state` is the board state ({board:{tasks}}); `inboxListing`
 * is a listInbox() result (the FULL listing — the page projection is capped
 * and too small for a corpus). Entries: {source, taskId, taskTitle, text[, at]}.
 */
export function buildReplyCorpus(state, inboxListing, options = {}) {
  const cap = Number(options.cap) > 0 ? Number(options.cap) : 300
  const tasks = (state && state.board && state.board.tasks) || []
  const titleOf = new Map(tasks.map((task) => [task.id, task.title || '']))
  const entries = []
  for (const item of (inboxListing && inboxListing.items) || []) {
    const line = String(item.text || '')
    const ref = line.match(TASK_REF_RE)
    if (!ref) continue
    const taskId = ref[0].toUpperCase()
    const body = line.slice(ref.index + ref[0].length).replace(/^[：:\s]+/, '').trim()
    if (!body) continue
    entries.push({ source: 'inbox', taskId, taskTitle: titleOf.get(taskId) || '', text: body.slice(0, 200) })
  }
  for (const task of tasks) {
    const decisions = task.context && Array.isArray(task.context.decisions) ? task.context.decisions : []
    for (const entry of decisions) {
      const body = String((entry && entry.text) || '').trim()
      if (!body) continue
      entries.push({ source: 'decision', taskId: task.id, taskTitle: task.title || '', text: body.slice(0, 300), at: (entry && entry.at) || null })
    }
  }
  return entries.slice(-cap)
}

/**
 * Frequent short replies: inbox bodies used ≥ minCount times (default 2),
 * newest-independent frequency ranking, capped. Decision texts are long-form
 * and excluded — they feed similar-cases, not frequency.
 */
export function commonReplies(entries, options = {}) {
  const minCount = Number(options.minCount) > 0 ? Number(options.minCount) : 2
  const limit = Number(options.limit) > 0 ? Number(options.limit) : 3
  const counts = new Map()
  for (const entry of entries || []) {
    if (entry.source !== 'inbox') continue
    const key = String(entry.text || '').replace(/\s+/g, ' ').trim().toLowerCase()
    if (key.length < 2 || key.length > 120) continue
    const hit = counts.get(key)
    if (hit) {
      hit.count += 1
      continue
    }
    counts.set(key, { text: String(entry.text).trim(), count: 1, taskId: entry.taskId || null })
  }
  return [...counts.values()]
    .filter((item) => item.count >= minCount)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
}

/**
 * Similar past replies for a query token set. An entry is suggested when it
 * shares ≥ minShared tokens (default 3 — bigram overlap is a weak signal, so
 * require a few); ranked by shared count, then jaccard. Each result carries
 * the source task id for a traceable citation.
 */
export function similarCases(queryTokens, entries, options = {}) {
  const limit = Number(options.limit) > 0 ? Number(options.limit) : 3
  const minShared = Number(options.minShared) > 0 ? Number(options.minShared) : 3
  const scored = []
  for (const entry of entries || []) {
    const entryTokens = tokenize(`${entry.taskTitle || ''} ${entry.text || ''}`)
    const shared = countShared(queryTokens, entryTokens)
    if (shared < minShared) continue
    scored.push({ entry, shared, score: jaccard(queryTokens, entryTokens) })
  }
  scored.sort((a, b) => b.shared - a.shared || b.score - a.score)
  return scored.slice(0, limit).map(({ entry, shared, score }) => ({
    taskId: entry.taskId,
    taskTitle: entry.taskTitle,
    text: entry.text,
    source: entry.source,
    shared,
    score: Number(score.toFixed(3)),
  }))
}