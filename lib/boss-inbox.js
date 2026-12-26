/**
 * Boss instruction channel (4.9 delegation, task 4).
 *
 * The boss edits a plain-text inbox directly; the agent reads it at agreed
 * checkpoints (start/resume/important milestones) with top priority. The
 * file is the entry point — ptask never rewrites the boss's text. ptask
 * adds only structure: a per-item read/done state in a sidecar file, keyed
 * by a content hash so instructions survive reordering (duplicate lines
 * share state by design; documented in the skill).
 *
 * Advisory by contract: unread instructions surface in `status`/`closeout`
 * as a reminder, they never gate the ledger (work spawned by instructions
 * becomes ordinary tasks, and tasks gate closeout as usual).
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { writeAtomic } from './fs-store.js'
import { TodoError, nowIso } from './model.js'

export const BOSS_INBOX_FILENAME = 'BOSS-INBOX.md'
export const BOSS_INBOX_STATE_FILENAME = '.boss-inbox-state.json'

export function bossInboxPath(root) {
  return path.join(root, 'docs', 'ptask', BOSS_INBOX_FILENAME)
}

export function bossInboxStatePath(root) {
  return path.join(root, 'docs', 'ptask', BOSS_INBOX_STATE_FILENAME)
}

/**
 * R16 (boss-approved page-write route A): append ONE instruction line to the
 * boss inbox. The inbox is line-based, so newlines are folded to spaces and
 * the text is length-capped; existing lines are never rewritten. This is the
 * write path behind the progress page's restricted localhost endpoint — the
 * CLI `ptask inbox` remains the other entry point. Validation only; the file
 * stays the boss's plain-text file.
 */
export const BOSS_INBOX_MAX_LINE = 500

export function appendInboxLine(root, text, options = {}) {
  const value = String(text == null ? '' : text).replace(/[\r\n]+/g, ' ').trim()
  if (!value) throw new TodoError('INVALID', '指令内容不能为空')
  if (value.length > BOSS_INBOX_MAX_LINE) {
    throw new TodoError('INVALID', `指令过长（上限 ${BOSS_INBOX_MAX_LINE} 字）：${value.length} 字`)
  }
  const file = options.file ? path.resolve(String(options.file)) : bossInboxPath(root)
  mkdirSync(path.dirname(file), { recursive: true })
  appendFileSync(file, `${value}\n`, 'utf8')
  // T-0396: stamp the issue time into the sidecar so the page can show
  // 下发时间 per instruction; lines written before this carry none.
  try {
    const state = readInboxState(root)
    const hash = inboxItemHash(value)
    const entry = state.items[hash] || (state.items[hash] = {})
    if (!entry.issuedAt) entry.issuedAt = nowIso()
    const stateFile = bossInboxStatePath(root)
    const tmp = `${stateFile}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tmp, stateFile)
  } catch {
    /* stamping is advisory; the instruction line itself is already written */
  }
  return { ok: true, file, text: value }
}

/** Content hash keying the ack/done sidecar (reorder-stable by design). */
export function inboxItemHash(text) {
  return createHash('sha1').update(String(text).replace(/\s+/g, ' ').trim().toLowerCase()).digest('hex').slice(0, 16)
}

/**
 * Parse instructions from the inbox text. An instruction is a list item
 * (`- `, `* `, `1. `, `1) `) or a bare non-empty line that is not a heading
 * or a single-line HTML comment. Order is preserved; blank lines and
 * headings are ignored so the boss can keep the file tidy.
 */
export function parseInbox(text) {
  const items = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) continue
    if (line.startsWith('<!--') && line.endsWith('-->')) continue
    const match = /^([-*]|\d+[.)])\s+(.+)$/.exec(line)
    const content = (match ? match[2] : line).trim()
    if (!content) continue
    items.push({ text: content, hash: inboxItemHash(content) })
  }
  return items
}

export function readInboxState(root) {
  try {
    const parsed = JSON.parse(readFileSync(bossInboxStatePath(root), 'utf8'))
    if (parsed && parsed.version === 1 && parsed.items && typeof parsed.items === 'object') return parsed
  } catch {
    /* missing or corrupt → fresh state */
  }
  return { version: 1, items: {} }
}

export async function writeInboxState(root, state) {
  await writeAtomic(bossInboxStatePath(root), `${JSON.stringify(state, null, 2)}\n`)
}

/** List instructions with per-item state (unread/acked/done). */
export function listInbox(root, options = {}) {
  const file = options.file ? path.resolve(String(options.file)) : bossInboxPath(root)
  if (!existsSync(file)) {
    return { ok: true, exists: false, file, items: [], unread: 0, acked: 0, done: 0 }
  }
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  const state = readInboxState(root)
  const items = parseInbox(text).map((item, index) => {
    const entry = state.items[item.hash] || null
    const status = entry && entry.doneAt ? 'done' : entry && entry.ackAt ? 'acked' : 'unread'
    return {
      n: index + 1,
      text: item.text,
      status,
      readAt: (entry && entry.ackAt) || null,
      doneAt: (entry && entry.doneAt) || null,
      // R3: the task that handled this instruction (set via `inbox --task`).
      task: (entry && entry.task) || null,
      // T-0396: issue time stamped at write (null for pre-stamp lines).
      issuedAt: (entry && entry.issuedAt) || null,
    }
  })
  return {
    ok: true,
    exists: true,
    file,
    items,
    unread: items.filter((item) => item.status === 'unread').length,
    acked: items.filter((item) => item.status === 'acked').length,
    done: items.filter((item) => item.status === 'done').length,
  }
}

function resolveSelector(items, selector) {
  const text = String(selector || '').trim()
  if (!text) return null
  if (text.toLowerCase() === 'all') return items
  if (/^\d+$/.test(text)) {
    const n = Number(text)
    const found = items.filter((item) => item.n === n)
    if (!found.length) return null
    return found
  }
  const needle = text.toLowerCase()
  const matched = items.filter((item) => item.text.toLowerCase().includes(needle))
  return matched.length ? matched : null
}

/**
 * Mark instruction(s) as acked or done. Selector: a 1-based number, `all`,
 * or a case-insensitive text substring (every match — documented).
 *
 * R3: `options.task` records which task handled the instruction (closes the
 * boss loop: instruction → task → visible on the progress page). Format is
 * validated (T-xxxx) but existence is NOT — the inbox stays self-contained
 * and never reads the ledger.
 */
export async function updateInbox(root, selector, action, options = {}) {
  if (!['ack', 'done'].includes(action)) throw new TodoError('INVALID', `inbox 动作非法：${action}（ack/done）`)
  const task = options.task === undefined || options.task === null || String(options.task).trim() === '' ? null : String(options.task).trim()
  if (task && !/^T-\d{4,}$/i.test(task)) throw new TodoError('INVALID', `--task 需要任务编号（如 T-0042），当前：${task}`)
  // R5: canonicalize to the ledger's T-xxxx form. A lowercase/mixed reference
  // (e.g. "t-0042") would otherwise store verbatim and the progress page's
  // detail link would not resolve. Digits have no case, so uppercasing is safe.
  const canonicalTask = task ? task.toUpperCase() : null
  const listed = listInbox(root, options)
  if (!listed.exists) throw new TodoError('NOT_FOUND', `未找到老板指令文件：${listed.file}`)
  const matches = resolveSelector(listed.items, selector)
  if (!matches || !matches.length) throw new TodoError('NOT_FOUND', `没有匹配的老板指令：${selector}（编号、--all 或文本子串）`)
  const state = readInboxState(root)
  const at = new Date().toISOString()
  for (const item of matches) {
    // listInbox display items carry no hash; recompute it from the text so
    // the sidecar key always matches the parse-side hash.
    const key = inboxItemHash(item.text)
    const entry = state.items[key] || {}
    if (action === 'ack') {
      if (!entry.ackAt) entry.ackAt = at
    } else {
      entry.ackAt = entry.ackAt || at
      entry.doneAt = at
    }
    if (canonicalTask) entry.task = canonicalTask
    state.items[key] = entry
  }
  await writeInboxState(root, state)
  return { ok: true, action, updated: matches.map((item) => item.n), count: matches.length, task: canonicalTask }
}
