/**
 * Automatic Git probing only.
 *
 * Git management features (branch/worktree/merge/hook/link/audit/delivery
 * tracking) were removed in 0.5.0. These read-only helpers remain only for
 * automatic done-evidence/version hints and the Git author fallback used by
 * identity resolution. Every call degrades to empty data outside a repository
 * or when git is unavailable.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { findRepoRoot } from './actor.js'

const run = promisify(execFile)

/** Commits whose subject mentions a task code; [] when git is unavailable. */
export async function relatedCommits(dir, taskId, limit = 5) {
  const repo = findRepoRoot(dir)
  if (!repo) return []
  try {
    const { stdout } = await run(
      'git',
      ['-C', repo, 'log', '-n', String(limit), `--grep=${taskId}`, '--format=%h%x09%s'],
      { timeout: 3000, windowsHide: true, encoding: 'utf8' },
    )
    return String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [hash, ...subject] = line.split('\t')
        return { hash: hash || '', subject: subject.join('\t') }
      })
  } catch {
    return []
  }
}

/** One-line evidence string for `complete`; '' when nothing is found. */
export async function autoEvidence(dir, taskId) {
  const commits = await relatedCommits(dir, taskId, 3)
  if (!commits.length) return ''
  return commits.map((commit) => `${commit.hash} ${commit.subject}`).join('; ').slice(0, 500)
}

/** Distinct commit author names from the repository containing `dir`. */
export async function listGitAuthors(dir, limit = 3000) {
  const repo = findRepoRoot(dir)
  if (!repo) return []
  const depth = Math.max(1, Math.min(10000, Number(limit) || 3000))
  try {
    const { stdout } = await run('git', ['-C', repo, 'log', '-n', String(depth), '--format=%an'], {
      timeout: 4000,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
    })
    const names = new Set()
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const name = line.trim()
      if (name) names.add(name)
    }
    return [...names]
  } catch {
    return []
  }
}

/** True when the given commit exists; used only by automatic version probing. */
export async function commitExists(dir, commit) {
  const value = String(commit || '').trim()
  if (!value) return false
  const repo = findRepoRoot(dir)
  if (!repo) return false
  try {
    await run('git', ['-C', repo, 'cat-file', '-e', `${value}^{commit}`], { timeout: 2000, windowsHide: true })
    return true
  } catch {
    return false
  }
}
