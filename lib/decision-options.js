/**
 * Decision-option extraction shared by the progress projection (T-0391) and the
 * block-time advisory (T-0392): best-effort parsing of explicit options from
 * free text. Card-less items can still offer problem-specific choices on the
 * 待你拍板 panel, and blocking agents can be handed ready-made options at the
 * moment they block — the decision card belongs at block time, this is the
 * fallback that makes the missing card recoverable.
 *
 * Strict patterns only and at least two matches; returns [] when nothing parses.
 * Never invents options beyond the text itself.
 */

export function deriveDecisionOptions(text) {
  const source = String(text || '').trim()
  if (!source) return []
  const segments = source.split(/[;；\n]/).map((segment) => segment.trim()).filter(Boolean)
  const collect = (matcher) => {
    const found = []
    for (const segment of segments) {
      const match = matcher.exec(segment)
      if (match) found.push({ mark: match[1], body: match[2].trim() })
    }
    return found.length >= 2 ? found.slice(0, 4) : []
  }
  let picked =
    collect(/^.*?([A-Z])\)\s*(.+)$/) ||
    collect(/^.*?([①②③④⑤⑥⑦⑧⑨])\s*(.+)$/) ||
    collect(/^.*?(\d{1,2})[.、)]\s*(.+)$/)
  if (!picked.length) {
    const vs = /[（(]([^（()]*vs[^（()]*)[）)]/.exec(source)
    if (vs) {
      const parts = vs[1].split(/\s*vs\s*/).map((part) => part.trim()).filter(Boolean)
      if (parts.length >= 2) {
        picked = parts.slice(0, 4).map((part, index) => ({ mark: String.fromCharCode(65 + index), body: part }))
      }
    }
  }
  if (!picked.length) return []
  const recommend = /推荐[：:]\s*([^\s】｜|，。;；]+)/.exec(source)
  return picked.map((entry) => ({
    // T-0393: full label — the panel renders options as full-width rows, so the
    // label must never truncate (the old 14-char cut hid half of every option).
    label: `${entry.mark}) ${entry.body}`,
    sendText: entry.body,
    recommended: Boolean(recommend && (entry.mark === recommend[1] || entry.body.includes(recommend[1]))),
  }))
}

/** Free text to parse for a blocked item — block reason first, then the newest open loop. */
export function awaitingSourceText(task) {
  if (task && task.reason) return task.reason
  const loops = (task && task.context && Array.isArray(task.context.openLoops) ? task.context.openLoops : [])
  return loops.length ? loops[loops.length - 1].text : ''
}