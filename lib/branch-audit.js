/**
 * Read-only branch-overdue audit (T-0321).
 *
 * Real repositories drift: worktrees stay registered, local branches fall
 * behind and go stale, and nothing tells the owner. This module scans the
 * REAL git state (branches, worktrees, dirty files, stashes) and grades each
 * unmerged local branch by how far behind the default branch and how old its
 * tip is; local-only (no upstream/remote twin) or dirty branches escalate.
 *
 * Hard rules:
 * - read-only: only read-only git subcommands run, and `status --porcelain`
 *   uses `--no-optional-locks` so even the index stat cache is not refreshed.
 *   ptask never writes git — merging/cleaning stays the agent's decision.
 * - no model involvement: pure computation over git output ("不唤醒 LLM").
 * - cache-first: `worktree audit`/`doctor` run and cache the result;
 *   `status`/`closeout` only read a fresh cache so they stay fast and pure.
 *
 * Classification per non-default local branch:
 * - merged: the default branch already contains it (cleanable);
 * - patch-equivalent: every unique patch is already applied on the default
 *   branch (cherry-picked; `git cherry` reports only "-") — also cleanable;
 * - unique: has unapplied work → graded yellow/orange/red by thresholds.
 *
 * Thresholds (config branchAudit.*, defaults per the task brief): yellow at
 * behind≥30 or age≥2d, orange at behind≥70 or age≥5d, red at behind≥100 or
 * age≥10d or local-only or dirty.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { writeAtomic } from './fs-store.js'

const run = promisify(execFile)
const GIT_TIMEOUT_MS = 5000
const DAY_MS = 86_400_000

const DEFAULT_THRESHOLDS = {
  yellowBehind: 30,
  orangeBehind: 70,
  redBehind: 100,
  yellowDays: 2,
  orangeDays: 5,
  redDays: 10,
  maxBranches: 300,
}

async function git(cwd, args) {
  const { stdout } = await run('git', ['-C', cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  return String(stdout || '')
}

async function gitTry(cwd, args) {
  try {
    return { ok: true, out: await git(cwd, args) }
  } catch {
    return { ok: false, out: '' }
  }
}

function lines(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

async function defaultBranchOf(cwd) {
  for (const candidate of ['main', 'master']) {
    const res = await gitTry(cwd, ['rev-parse', '--verify', `refs/heads/${candidate}`])
    if (res.ok) return candidate
  }
  const head = await gitTry(cwd, ['symbolic-ref', '--short', 'HEAD'])
  return head.ok ? head.out.trim() : ''
}

async function worktreesOf(cwd) {
  const res = await gitTry(cwd, ['worktree', 'list', '--porcelain'])
  if (!res.ok) return []
  const entries = []
  let current = null
  const flush = () => {
    if (current) entries.push(current)
    current = null
  }
  for (const line of res.out.split(/\r?\n/)) {
    if (!line.trim()) {
      flush()
      continue
    }
    const space = line.indexOf(' ')
    const key = space < 0 ? line : line.slice(0, space)
    const value = space < 0 ? '' : line.slice(space + 1)
    if (key === 'worktree') {
      flush()
      current = { path: value, branch: null, head: '', bare: false, detached: false }
    } else if (!current) continue
    else if (key === 'HEAD') current.head = value
    else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '')
    else if (key === 'bare') current.bare = true
    else if (key === 'detached') current.detached = true
  }
  flush()
  return entries
}

/** Uncommitted change counts for one checkout; null when git fails there. */
async function dirtyOf(worktreePath) {
  // --no-optional-locks: even the index stat cache must not be refreshed —
  // the audit is strictly read-only.
  const res = await gitTry(worktreePath, ['--no-optional-locks', 'status', '--porcelain'])
  if (!res.ok) return null
  let tracked = 0
  let untracked = 0
  for (const line of lines(res.out)) {
    if (line.startsWith('??')) untracked += 1
    else tracked += 1
  }
  return { tracked, untracked, total: tracked + untracked }
}

function severityOf({ behind, ageDays, localOnly, dirty }, th) {
  if (behind >= th.redBehind || ageDays >= th.redDays || localOnly || (dirty && dirty.total > 0)) return 'red'
  if (behind >= th.orangeBehind || ageDays >= th.orangeDays) return 'orange'
  if (behind >= th.yellowBehind || ageDays >= th.yellowDays) return 'yellow'
  return 'none'
}

/**
 * Audit one repository. Best-effort by contract: a non-git directory returns
 * { ok:false, error } and callers degrade quietly.
 * @returns {Promise<object>} audit result (see module header for the shape)
 */
export async function auditBranches(root, config = {}, options = {}) {
  const startedAt = Date.now()
  const generatedAt = new Date().toISOString()
  const cfg = config?.branchAudit || {}
  const th = {}
  for (const key of Object.keys(DEFAULT_THRESHOLDS)) {
    const value = Number(cfg[key])
    th[key] = Number.isFinite(value) && value >= 0 ? value : DEFAULT_THRESHOLDS[key]
  }
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now()

  const repoCheck = await gitTry(root, ['rev-parse', '--git-dir'])
  if (!repoCheck.ok) {
    return { ok: false, root, generatedAt, error: '不是 git 仓库（或 git 不可用）', summary: null, warnings: [], branches: [] }
  }

  const defaultBranch = await defaultBranchOf(root)
  if (!defaultBranch) {
    return { ok: false, root, generatedAt, error: '无法确定默认分支（无 main/master 且 HEAD 分离）', summary: null, warnings: [], branches: [] }
  }

  // One ref listing feeds branches, upstreams and tip times.
  const refsRes = await gitTry(root, ['for-each-ref', 'refs/heads', '--format=%(refname:short)\t%(upstream:short)\t%(committerdate:unix)'])
  const branchesRef = refsRes.ok
    ? lines(refsRes.out).map((line) => {
        const [name, upstream, tip] = line.split('\t')
        return { name: name || '', upstream: upstream || '', tipUnix: Number(tip) || 0 }
      })
    : []

  // One listing each for merged set, remote twins, worktrees and stashes.
  const mergedRes = await gitTry(root, ['branch', '--merged', defaultBranch, '--format=%(refname:short)'])
  const mergedSet = new Set(mergedRes.ok ? lines(mergedRes.out) : [])
  const remotesRes = await gitTry(root, ['for-each-ref', 'refs/remotes', '--format=%(refname)'])
  const remoteRefs = remotesRes.ok ? lines(remotesRes.out) : []
  const worktrees = await worktreesOf(root)
  const worktreeByBranch = new Map(worktrees.filter((entry) => entry.branch).map((entry) => [entry.branch, entry]))
  const stashRes = await gitTry(root, ['stash', 'list'])
  const stashCount = stashRes.ok ? lines(stashRes.out).length : 0

  let branchList = branchesRef.filter((branch) => branch.name && branch.name !== defaultBranch)
  let truncated = false
  if (branchList.length > th.maxBranches) {
    branchList = [...branchList].sort((left, right) => right.tipUnix - left.tipUnix).slice(0, th.maxBranches)
    truncated = true
  }

  const dirtyCache = new Map()
  const branches = []
  for (const branch of branchList) {
    const ageDays = branch.tipUnix > 0 ? Math.max(0, (nowMs - branch.tipUnix * 1000) / DAY_MS) : null
    const remoteTwin = remoteRefs.some((ref) => ref.endsWith(`/${branch.name}`))
    const localOnly = !branch.upstream && !remoteTwin
    const isMerged = mergedSet.has(branch.name)

    if (isMerged) {
      branches.push({ branch: branch.name, state: 'merged', severity: 'none', behind: null, ahead: null, ageDays, localOnly, remoteTwin, patchEquivalent: false, dirty: null, worktree: null, reasons: [] })
      continue
    }

    // ahead/behind vs the default branch in one call.
    const countsRes = await gitTry(root, ['rev-list', '--left-right', '--count', `${defaultBranch}...${branch.name}`])
    const [behindText, aheadText] = countsRes.ok ? countsRes.out.trim().split(/\s+/) : ['', '']
    const behind = Number.parseInt(behindText, 10)
    const ahead = Number.parseInt(aheadText, 10)

    // Patch-equivalence: `git cherry` marks applied patches with "-".
    const cherryRes = await gitTry(root, ['cherry', defaultBranch, branch.name])
    const cherryLines = cherryRes.ok ? lines(cherryRes.out) : []
    const patchEquivalent = cherryLines.length > 0 && cherryLines.every((line) => line.startsWith('-'))

    const worktree = worktreeByBranch.get(branch.name) || null
    let dirty = null
    if (worktree) {
      if (!dirtyCache.has(worktree.path)) dirtyCache.set(worktree.path, await dirtyOf(worktree.path))
      dirty = dirtyCache.get(worktree.path)
    }

    const state = patchEquivalent ? 'patch-equivalent' : 'unique'
    const reasons = []
    let severity = 'none'
    if (state === 'unique') {
      severity = severityOf({ behind: Number.isFinite(behind) ? behind : 0, ageDays: ageDays ?? 0, localOnly, dirty }, th)
      if (Number.isFinite(behind) && behind > 0) reasons.push(`落后默认分支 ${defaultBranch} ${behind} 个提交`)
      if (ageDays !== null && ageDays >= th.yellowDays) reasons.push(`最新提交已 ${Math.round(ageDays)} 天`)
      if (localOnly) reasons.push('无上游跟踪且无远端同名分支（仅本地）')
      if (dirty && dirty.total > 0) reasons.push(`工作树有未提交改动（tracked ${dirty.tracked} / untracked ${dirty.untracked}）`)
    } else {
      reasons.push('补丁内容已等价应用于默认分支（cherry-pick），可清理')
    }

    branches.push({
      branch: branch.name,
      state,
      severity,
      behind: Number.isFinite(behind) ? behind : null,
      ahead: Number.isFinite(ahead) ? ahead : null,
      ageDays: ageDays === null ? null : Math.round(ageDays * 10) / 10,
      localOnly,
      remoteTwin,
      patchEquivalent,
      dirty,
      worktree: worktree ? worktree.path : null,
      reasons,
    })
  }

  // Checkouts without a mapped branch (e.g. the main worktree on the default
  // branch) still count toward the dirty-worktree summary.
  for (const worktree of worktrees) {
    if (worktree.bare || dirtyCache.has(worktree.path)) continue
    dirtyCache.set(worktree.path, await dirtyOf(worktree.path))
  }

  const severityRank = { red: 0, orange: 1, yellow: 2, none: 3 }
  const warnings = branches
    .filter((branch) => branch.severity !== 'none')
    .sort((left, right) => severityRank[left.severity] - severityRank[right.severity] || (right.behind ?? 0) - (left.behind ?? 0))
  const bySeverity = { red: 0, orange: 0, yellow: 0 }
  for (const branch of warnings) bySeverity[branch.severity] += 1

  return {
    ok: true,
    root,
    generatedAt,
    durationMs: Date.now() - startedAt,
    defaultBranch,
    truncated,
    summary: {
      branches: branchList.length,
      merged: branches.filter((branch) => branch.state === 'merged').length,
      patchEquivalent: branches.filter((branch) => branch.state === 'patch-equivalent').length,
      unique: branches.filter((branch) => branch.state === 'unique').length,
      localOnly: branches.filter((branch) => branch.localOnly).length,
      dirtyWorktrees: worktrees.filter((entry) => !entry.bare && (dirtyCache.get(entry.path)?.total || 0) > 0).length,
      stashes: stashCount,
      worktrees: worktrees.filter((entry) => !entry.bare).length,
      bySeverity,
    },
    warnings,
    branches,
  }
}

/** Cache file for one project root: <dir>/<basename>-<sha1(prefix)>.json */
export function branchAuditCachePath(root, env = process.env) {
  const explicit = String(env?.PTASK_BRANCH_AUDIT_DIR || '').trim()
  const dir = explicit || path.join(os.homedir(), '.config', 'ptask', 'branch-audit')
  const resolved = path.resolve(String(root || ''))
  const digest = createHash('sha1').update(resolved).digest('hex').slice(0, 10)
  const safe = path.basename(resolved).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40) || 'project'
  return path.join(dir, `${safe}-${digest}.json`)
}

/**
 * Read the cached audit. `fresh` respects branchAudit.cacheSeconds (0 disables
 * freshness — every read runs fresh via the caller). Never throws.
 */
export async function readBranchAuditCache(root, config = {}, options = {}) {
  const file = branchAuditCachePath(root, options.env || process.env)
  try {
    const info = await stat(file)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    const cacheSeconds = Number(config?.branchAudit?.cacheSeconds ?? 300)
    const ageMs = Date.now() - info.mtimeMs
    const fresh = cacheSeconds > 0 ? ageMs <= cacheSeconds * 1000 : false
    return { fresh, data: parsed, ageMs, file }
  } catch {
    return { fresh: false, data: null, ageMs: null, file }
  }
}

/** Write the audit cache; best-effort (returns null on failure). */
export async function writeBranchAuditCache(root, result, options = {}) {
  try {
    const file = branchAuditCachePath(root, options.env || process.env)
    await mkdir(path.dirname(file), { recursive: true })
    await writeAtomic(file, `${JSON.stringify(result, null, 2)}\n`)
    return file
  } catch {
    return null
  }
}

/** Compact one-line summary for text output. */
export function formatBranchAudit(result) {
  if (!result || result.ok === false) return `分支审计不可用：${result?.error || '未知原因'}`
  const summary = result.summary
  const lines = [
    `分支审计 ${result.generatedAt}（默认分支 ${result.defaultBranch}，${summary.branches} 个非默认本地分支 · ${result.durationMs ?? 0}ms）`,
    `已合并 ${summary.merged} · 补丁等价 ${summary.patchEquivalent} · 未合并 ${summary.unique} · 仅本地 ${summary.localOnly} · 脏工作树 ${summary.dirtyWorktrees} · stash ${summary.stashes}`,
  ]
  if (result.truncated) lines.push(`（分支数超过上限，仅审计最新 ${summary.branches} 个）`)
  if (!result.warnings.length) {
    lines.push('没有逾期分支警告。')
    return lines.join('\n')
  }
  lines.push(`逾期警告 ${result.warnings.length} 条（红 ${summary.bySeverity.red} / 橙 ${summary.bySeverity.orange} / 黄 ${summary.bySeverity.yellow}）：`)
  for (const warning of result.warnings) {
    lines.push(`  [${warning.severity}] ${warning.branch}${warning.worktree ? `（工作树 ${warning.worktree}）` : ''}：${warning.reasons.join('；') || '—'}`)
  }
  lines.push('处理建议：合并或推送后清理；ptask 不代执行 git。')
  return lines.join('\n')
}
