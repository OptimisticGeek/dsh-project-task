/**
 * Resolve the project root of one Session or one CLI invocation.
 *
 * SQLite is authoritative: the nearest ancestor with a project row wins, even
 * over a nested repository. Only an unimported legacy project may be located
 * by its old snapshot marker so the first read can migrate it; after that the
 * marker is deleted. Git remains the fallback for brand-new directories.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { findProjectRootInDatabase } from './database.js'
import { fail } from './model.js'
import { mainWorktreeRoot } from './git.js'

const BOARD = path.join('docs', 'ptask', 'tasks.json')
const MAX_DEPTH = 9

function candidatesOf(cwd) {
  const candidates = []
  let current = path.resolve(cwd)
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    candidates.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return candidates
}

/** Pure resolver used by the CLI and the session-bound plugin wrapper. */
export function resolveProjectRootFromCwd(cwd) {
  if (!cwd || typeof cwd !== 'string') fail('NO_PROJECT', '没有可用的工作目录')
  // A linked task worktree shares the project's git repository and ledger.
  // Resolve it to the main checkout before the database lookup so running a
  // command in a task worktree never creates a second project or board.
  const linkedMain = mainWorktreeRoot(cwd)
  if (linkedMain && path.resolve(linkedMain) !== path.resolve(cwd)) {
    const fromWorktree = findProjectRootInDatabase(linkedMain)
    if (fromWorktree) return fromWorktree
  }
  const candidates = candidatesOf(cwd)
  const registered = findProjectRootInDatabase(cwd)
  if (registered) return registered
  // Compatibility only for an unimported old project; the one-time SQLite
  // import removes this marker. New/upgraded projects resolve from rows above.
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, BOARD))) return candidate
  }
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, '.git'))) return candidate
  }
  return path.resolve(cwd)
}

/**
 * Cwd recorded on the Session header; survives a host without the
 * `workingDirectory` service (older builds, minimal profiles).
 * @param {object} session - Session object.
 * @returns {string} absolute directory or ''.
 */
function headerCwdOf(session) {
  const cwd = session && session.header && session.header.cwd
  return typeof cwd === 'string' && cwd ? cwd : ''
}

/**
 * Effective directory of one Session: the `workingDirectory` service owns live
 * directory changes, so prefer it; fall back to the Session header when the
 * service is absent or throws instead of failing the whole page.
 * @param {object} ctx - host plugin context.
 * @param {object} session - Session object.
 * @returns {string} absolute directory or ''.
 */
export function sessionCwdOf(ctx, session) {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory) {
    try {
      const cwd = workingDirectory.get(session)
      if (cwd) return cwd
    } catch {
      /* fall through to the Session header */
    }
  }
  return headerCwdOf(session)
}

/**
 * @param {object} ctx - host plugin context.
 * @param {object} session - Session object.
 * @returns {string} absolute project root.
 */
export function resolveProjectRoot(ctx, session) {
  const cwd = sessionCwdOf(ctx, session)
  if (!cwd) fail('NO_PROJECT', '该会话没有记录工作目录（workingDirectory 服务与会话头均无），请先在会话中打开一个项目目录')
  return resolveProjectRootFromCwd(cwd)
}
