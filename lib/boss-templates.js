/**
 * T-0381 (R20, direction H6 file tier): the boss's own pinned quick-instruction
 * file. Read-only — the boss edits docs/ptask/BOSS-TEMPLATES.md directly (the
 * same plain-text channel habit as BOSS-INBOX.md); the progress page renders
 * the lines as 「我的常用」 chips and fills them verbatim. A missing/corrupt
 * file degrades to {exists:false} — the page simply shows no group.
 *
 * Convention: one instruction per line; blank lines, `#` headings and
 * single-line HTML comments are ignored; list markers (- / * / 1.) are
 * stripped. No browser storage is involved (R16 boundary stays intact).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export const BOSS_TEMPLATES_FILENAME = 'BOSS-TEMPLATES.md'
export const BOSS_TEMPLATES_MAX_LINES = 10
export const BOSS_TEMPLATE_MAX_LINE = 200

export function bossTemplatesPath(root) {
  return path.join(root, 'docs', 'ptask', BOSS_TEMPLATES_FILENAME)
}

export function readBossTemplates(root) {
  const file = bossTemplatesPath(root)
  if (!existsSync(file)) return { exists: false, file, lines: [] }
  try {
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !(line.startsWith('<!--') && line.endsWith('-->')))
      .map((line) => line.replace(/^([-*]|\d+[.)])\s+/, '').trim())
      .filter(Boolean)
      .slice(0, BOSS_TEMPLATES_MAX_LINES)
      .map((line) => line.slice(0, BOSS_TEMPLATE_MAX_LINE))
    return { exists: true, file, lines }
  } catch {
    return { exists: false, file, lines: [] }
  }
}