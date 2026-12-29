/**
 * Read-only git plumbing used by the incremental indexer. Nothing here
 * mutates the repository; git operations (pull/commit/merge) stay with the
 * user/agent and the index simply follows the resulting working tree + HEAD.
 */
import { execFileSync } from 'node:child_process'

function git(root, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch (error) {
    if (allowFail) return null
    throw error
  }
}

/** Tree object of HEAD (`HEAD^{tree}`), or null when the repo has no commit yet / is not a git repo. */
export function gitHeadTree(root) {
  const out = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}'], { allowFail: true })
  return out ? out.trim() || null : null
}

/** Commit hash of HEAD, or null. */
export function gitHeadCommit(root) {
  const out = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowFail: true })
  return out ? out.trim() || null : null
}

/** Resolve `<tree>^{tree}`; null when the object is not present locally (gc'd / never fetched). */
export function resolveTree(root, ref) {
  if (!ref) return null
  const out = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], { allowFail: true })
  return out ? out.trim() || null : null
}

/**
 * Changed paths between two tree objects under docs/ptask, rename detection on.
 * Returns [{ status: 'A'|'M'|'D'|'R'|'C'|'T', path, oldPath? }].
 * Tree-to-tree diff works the same for pull, merge, rebase, reset and branch
 * switches. Returns null when the diff cannot be computed (missing old tree).
 */
export function gitDiffNameStatus(root, oldTree, newTree, pathspec = 'docs/ptask') {
  if (!oldTree || !newTree) return null
  const out = git(root, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', oldTree, newTree, '--', pathspec], { allowFail: true })
  if (out == null) return null
  const tokens = out.split('\0')
  const changes = []
  let i = 0
  while (i < tokens.length) {
    const status = tokens[i]
    if (!status) { i++; continue }
    const code = status[0]
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i + 1]
      const newPath = tokens[i + 2]
      if (newPath !== undefined) changes.push({ status: code, oldPath, path: newPath })
      i += 3
    } else {
      const path = tokens[i + 1]
      if (path !== undefined) changes.push({ status: code, path })
      i += 2
    }
  }
  return changes
}

export function isGitWorkTree(root) {
  const out = git(root, ['rev-parse', '--is-inside-work-tree'], { allowFail: true })
  return Boolean(out && out.trim() === 'true')
}
