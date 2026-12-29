/**
 * Filesystem helpers for incremental indexing: stat tuples, content hashes,
 * racy-window marking and a consistent read snapshot.
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

/** 2 seconds in nanoseconds: files modified closer to the read than this are re-checked on the next reconcile (racy-clean). */
export const RACY_WINDOW_NS = 2_000_000_000n

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

/** Stat tuple used to decide "needs re-read". mtime_ns is kept as a decimal string (SQLite-safe, exact). */
export function statOf(absPath, options = {}) {
  const st = options.follow === false ? statSync(absPath, { bigint: true, throwIfNoEntry: false }) : statSync(absPath, { bigint: true, throwIfNoEntry: false })
  if (!st) return null
  if (!st.isFile()) return null
  const nowNs = BigInt(Date.now()) * 1_000_000n
  return {
    mtimeNs: String(st.mtimeNs),
    size: Number(st.size),
    ino: String(st.ino),
    racy: Boolean(options.racy === 'always') || (options.racy !== 'never' && st.mtimeNs >= nowNs - RACY_WINDOW_NS),
  }
}

export function sameStatTuple(a, b) {
  if (!a || !b) return false
  const aMtime = a.mtime_ns !== undefined ? a.mtime_ns : a.mtimeNs
  const bMtime = b.mtime_ns !== undefined ? b.mtime_ns : b.mtimeNs
  const aIno = a.ino === undefined || a.ino === null ? '' : String(a.ino)
  const bIno = b.ino === undefined || b.ino === null ? '' : String(b.ino)
  return String(aMtime) === String(bMtime) && Number(a.size) === Number(b.size) && aIno === bIno
}

/** Stat a path and return its tuple as stored in `files` (`mtime_ns`, `size`, `ino`), or null when absent. */
export function fileTuple(absPath) {
  const stat = statOf(absPath)
  return stat ? { mtime_ns: stat.mtimeNs, size: stat.size, ino: stat.ino } : null
}

/**
 * Read a file together with a stat tuple that is guaranteed to belong to the
 * bytes returned: if the file changes between the pre-stat and post-stat the
 * read is retried. Returns {content, stat, racy, sha256} or null when the file
 * disappeared.
 */
export function readSnapshot(absPath, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    const before = statOf(absPath, { racy: 'never' })
    if (!before) return null
    let content
    try {
      content = readFileSync(absPath)
    } catch (error) {
      if (error && error.code === 'ENOENT') return null
      throw error
    }
    const after = statOf(absPath, { racy: 'never' })
    if (!after) return null
    if (before.mtimeNs !== after.mtimeNs || before.size !== after.size || before.ino !== after.ino) continue
    const nowNs = BigInt(Date.now()) * 1_000_000n
    const racy = BigInt(after.mtimeNs) >= nowNs - RACY_WINDOW_NS
    return { content, stat: { ...after, racy }, sha256: sha256Hex(content), racy }
  }
  return { unstable: true }
}
