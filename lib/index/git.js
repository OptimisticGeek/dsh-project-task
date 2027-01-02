/**
 * Read-only git plumbing used by the incremental indexer. Nothing here
 * mutates the repository; git operations (pull/commit/merge) stay with the
 * user/agent and the index simply follows the resulting working tree + HEAD.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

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

/** Locate the git dir governing `root` by walking up (like git itself); null when not a repo. */
function locateGitDir(root) {
  let dir = path.resolve(root)
  for (;;) {
    const dotGit = path.join(dir, '.git')
    try {
      const st = statSync(dotGit)
      if (st.isDirectory()) return { gitDir: dotGit, commonDir: dotGit }
      const text = readFileSync(dotGit, 'utf8')
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(text)
      if (match) {
        const gitDir = path.resolve(dir, match[1])
        let commonDir = gitDir
        try {
          const common = readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()
          if (common) commonDir = path.resolve(gitDir, common)
        } catch { /* no commondir */ }
        return { gitDir, commonDir }
      }
    } catch { /* keep walking up */ }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * Cheap fingerprint of the current HEAD commit source. `git rev-parse` spawns a
 * process (~100ms on Windows) which dominated the ledger write-lock hold time;
 * the tree of a commit is immutable, so caching by (gitdir, HEAD, ref hash)
 * avoids spawning git on every write while still invalidating on checkout/commit.
 * Returns { nonGit: true } | { key } | null (cannot resolve cheaply -> spawn git).
 */
function headFingerprint(root) {
  const gd = locateGitDir(root)
  if (!gd) return { nonGit: true }
  let head
  try { head = readFileSync(path.join(gd.gitDir, 'HEAD'), 'utf8').trim() } catch { return null }
  let refPart = ''
  const match = /^ref:\s*(.+)$/.exec(head)
  if (match) {
    const ref = match[1].trim()
    let refText = null
    for (const base of [gd.commonDir, gd.gitDir]) {
      try { refText = readFileSync(path.join(base, ...ref.split('/')), 'utf8').trim(); break } catch { /* try next */ }
    }
    if (refText === null) {
      for (const base of [gd.commonDir, gd.gitDir]) {
        try {
          const packed = readFileSync(path.join(base, 'packed-refs'), 'utf8')
          const line = packed.split(/\r?\n/).find((entry) => entry && !entry.startsWith('#') && entry.endsWith(` ${ref}`))
          refText = line ? line.split(' ')[0] : 'unborn'
          break
        } catch { /* no packed refs */ }
      }
    }
    refPart = `|${ref}|${refText ?? 'unborn'}`
  }
  return { key: `${gd.gitDir}|${head}${refPart}` }
}

const headTreeCache = new Map()

/** Tree object of HEAD (`HEAD^{tree}`), or null when the repo has no commit yet / is not a git repo. */
export function gitHeadTree(root) {
  const envOverride = process.env.GIT_DIR || process.env.GIT_WORK_TREE
  const fp = envOverride ? null : headFingerprint(root)
  if (fp && fp.nonGit) return null
  if (fp && headTreeCache.has(fp.key)) return headTreeCache.get(fp.key)
  const out = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}'], { allowFail: true })
  const tree = out ? out.trim() || null : null
  if (fp) {
    if (headTreeCache.size > 200) headTreeCache.clear()
    headTreeCache.set(fp.key, tree)
  }
  return tree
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
