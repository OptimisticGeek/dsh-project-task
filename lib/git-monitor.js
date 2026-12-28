/**
 * Background git delivery monitor.
 *
 * `syncGitDelivery` is the only writer of git_repo_sync / git_task_state.
 * Detail pages only read those SQLite rows. Git is invoked read-only here:
 * the single permitted remote side effect is `git fetch --prune --no-tags`
 * updating remote-tracking refs; working trees, branches and history are not
 * modified.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import { findRepoRoot } from './actor.js'
import { readGitRepoState, readGitTaskStates, saveGitRepoState, saveGitTaskState } from './database.js'
import { discoverWorkspaceRepositories } from './git.js'
import { act } from './service.js'
import { storeFor } from './store.js'

const run = promisify(execFile)
const HEX = /^[0-9a-f]{4,40}$/i
const FULL = /^[0-9a-f]{40}$/i

export const GIT_DELIVERY_STATES = ['mainline', 'local_main_only', 'tracked', 'orphaned', 'unknown']

async function git(repo, args, timeout = 8000) {
  try {
    const { stdout } = await run('git', ['-C', repo, ...args], { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    return { ok: true, stdout: String(stdout || '').trim(), code: 0, error: '' }
  } catch (error) {
    return { ok: false, stdout: String(error.stdout || '').trim(), code: typeof error.code === 'number' ? error.code : 1, error: String(error.stderr || error.message || '').trim() }
  }
}

function shortFingerprint(value) {
  return createHash('sha1').update(JSON.stringify(value)).digest('hex')
}

/**
 * Pick the remote to inspect without assuming it is called "origin".
 * Precedence: explicit option, configured remote name, "origin" when present,
 * otherwise the repository's first configured remote. Each nested workspace
 * repository resolves independently because remotes can differ per repo.
 */
async function resolveRemote(repo, options = {}, config = {}) {
  const configured = options.remote || config?.git?.remoteName
  const listed = await git(repo, ['remote'])
  const names = listed.ok ? listed.stdout.split(/\r?\n/).map((name) => name.trim()).filter(Boolean) : []
  let remote = 'origin'
  if (configured) remote = String(configured)
  else if (names.includes('origin')) remote = 'origin'
  else if (names.length) remote = names[0]
  return { remote, hasRemote: names.includes(remote) }
}

/**
 * Ahead/behind between a local tip and its remote-tracking twin. `ahead` is
 * commits the local branch has that the remote does not (unpushed work);
 * `behind` is commits the remote has that the local branch does not. Returns
 * null when either tip is missing or the comparison fails, so callers can
 * treat it as "no push fact" rather than guessing.
 */
async function pushSync(repo, localTip, remoteTip) {
  if (!localTip || !remoteTip) return null
  const result = await git(repo, ['rev-list', '--left-right', '--count', `${localTip}...${remoteTip}`])
  if (!result.ok) return null
  const parts = String(result.stdout || '').trim().split(/\s+/)
  const ahead = Number(parts[0])
  const behind = Number(parts[1])
  return {
    hasRemoteTwin: true,
    ahead: Number.isFinite(ahead) && ahead >= 0 ? ahead : null,
    behind: Number.isFinite(behind) && behind >= 0 ? behind : null,
  }
}

/**
 * Working-tree status for the local branches being considered for attention.
 * Only counts entries from `git status --porcelain` (tracked modifications /
 * untracked entries); it never writes and never exposes worktree paths.
 */
async function dirtyWorktreesFor(repo, branchNames) {
  const wanted = new Set(branchNames)
  const result = new Map()
  if (!wanted.size) return result
  const listed = await git(repo, ['worktree', 'list', '--porcelain'])
  if (!listed.ok) return result
  const entries = []
  let current = null
  for (const line of listed.stdout.split(/\r?\n/)) {
    if (!line.trim()) { if (current) { entries.push(current); current = null } continue }
    if (line.startsWith('worktree ')) current = { path: line.slice('worktree '.length), branch: null }
    else if (current && line.startsWith('branch refs/heads/')) current.branch = line.slice('branch refs/heads/'.length)
  }
  if (current) entries.push(current)
  for (const entry of entries) {
    if (!entry.branch || !wanted.has(entry.branch)) continue
    const status = await git(entry.path, ['status', '--porcelain=v1', '--untracked-files=normal'], 15000)
    if (!status.ok) continue
    const lines = status.stdout.split(/\r?\n/).filter(Boolean)
    const untracked = lines.filter((line) => line.startsWith('?? ')).length
    result.set(entry.branch, { tracked: lines.length - untracked, untracked, total: lines.length })
  }
  return result
}

function taskDeliverySignature(task) {
  return shortFingerprint({
    deliveredCommit: task.deliveredCommit || null,
    doneVersion: task.doneVersion || null,
    doneVersionSource: task.doneVersionSource || null,
    doneBranch: task.doneBranch || null,
    branch: task.branch || null,
    branchSource: task.branchSource || null,
  })
}

async function resolveRef(repo, ref) {
  if (!ref) return null
  const result = await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  return result.ok && FULL.test(result.stdout) ? result.stdout.toLowerCase() : null
}

function currentBranchName(repo) {
  return git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then((r) => (r.ok ? r.stdout : null))
}

async function detectDefaultBranch(repo, remote, configured) {
  if (configured) return String(configured)
  const remoteHead = await git(repo, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`])
  if (remoteHead.ok && remoteHead.stdout.startsWith(`${remote}/`)) return remoteHead.stdout.slice(remote.length + 1)
  for (const candidate of ['main', 'master']) {
    if (await resolveRef(repo, `refs/heads/${candidate}`)) return candidate
    if (await resolveRef(repo, `refs/remotes/${remote}/${candidate}`)) return candidate
  }
  return (await currentBranchName(repo)) || 'main'
}

/**
 * Canonical branch inventory: one entry per short branch name, merging the
 * local branch and the configured remote's tracking branch of the same name.
 * The newer tip wins (remote on a tie), while localTip / remoteTip keep both
 * observed tips for the branch-level merge graph. The default branch is
 * included (isDefault) so progress can show it as the merge target.
 */
async function listAllBranches(repo, remote, defaultBranch, hasRemote, nowMs, activeWindowDays) {
  const patterns = hasRemote ? [`refs/remotes/${remote}`, 'refs/heads'] : ['refs/heads']
  const result = await git(repo, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(committerdate:unix)', ...patterns])
  const byName = new Map()
  if (result.ok) {
    for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
      const [ref, tip, unix] = line.split('\t')
      if (!ref || ref.endsWith('/HEAD')) continue
      let name = ''
      let isRemote = false
      if (hasRemote && ref.startsWith(`refs/remotes/${remote}/`)) { name = ref.slice(`refs/remotes/${remote}/`.length); isRemote = true }
      else if (ref.startsWith('refs/heads/')) name = ref.slice('refs/heads/'.length)
      else continue
      if (!name) continue
      const ms = Number(unix) * 1000
      const sha = String(tip || '').toLowerCase()
      const tipMs = Number.isFinite(ms) ? ms : 0
      const tipAt = Number.isFinite(ms) ? new Date(ms).toISOString() : null
      let entry = byName.get(name)
      if (!entry) {
        entry = { name, isDefault: name === defaultBranch, ref, remote: isRemote, tip: sha, tipAt, tipMs, localTip: null, remoteTip: null }
        byName.set(name, entry)
      }
      if (isRemote) entry.remoteTip = sha
      else entry.localTip = sha
      const existing = byName.get(name)
      // Remote-tracking refs are refreshed by fetch and win over a stale local twin.
      if (tipMs > existing.tipMs || (tipMs === existing.tipMs && isRemote && !existing.remote)) {
        existing.ref = ref
        existing.remote = isRemote
        existing.tip = sha
        existing.tipAt = tipAt
        existing.tipMs = tipMs
      }
    }
  }
  const activeWindowMs = Math.max(1, Number(activeWindowDays) || 14) * 86400000
  const all = [...byName.values()].map((entry) => ({ ...entry, local: Boolean(entry.localTip), remoteTracked: Boolean(entry.remoteTip), active: entry.tipMs > 0 && nowMs - entry.tipMs <= activeWindowMs }))
  all.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.tipMs - a.tipMs || a.name.localeCompare(b.name))
  return all
}

/**
 * Branch-level merge graph, derived only from refs already read by the
 * background scanner. A non-default branch is the subject; "mergedInto"
 * records the destinations that decided its verdict (default branch targets
 * when merged/local-only, other branch targets when merged only elsewhere),
 * and "contains" lists the pending branches already merged into it (the
 * default branch lists every mainline branch). For-each-ref --merged is
 * evaluated against each target tip, so no working tree, index or ref is
 * modified.
 */
async function inspectBranchGraph(repo, remote, hasRemote, defaultBranch, inventory, localMainTip, remoteMainTip, checkedAt) {
  const patterns = hasRemote ? ['refs/heads', `refs/remotes/${remote}`] : ['refs/heads']
  const branches = inventory
  const namesByTip = new Map()
  for (const entry of branches) {
    if (!entry.tip) continue
    if (!namesByTip.has(entry.tip)) namesByTip.set(entry.tip, new Set())
    namesByTip.get(entry.tip).add(entry.name)
  }
  const mergedCache = new Map()
  const mergedNames = async (tip) => {
    if (!tip) return null
    if (mergedCache.has(tip)) return mergedCache.get(tip)
    const result = await git(repo, ['for-each-ref', `--merged=${tip}`, '--format=%(refname)%09%(objectname)', ...patterns])
    let names = null
    if (result.ok) {
      names = new Set()
      for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
        const [, sha] = line.split('\t')
        const hit = namesByTip.get(String(sha || '').toLowerCase())
        if (hit) for (const name of hit) names.add(name)
      }
    }
    mergedCache.set(tip, names)
    return names
  }
  const localDefaultName = defaultBranch
  const remoteDefaultName = remote ? `${remote}/${defaultBranch}` : null
  const localHits = await mergedNames(localMainTip)
  const remoteHits = await mergedNames(remoteMainTip)
  const targets = new Map()
  for (const entry of branches) {
    if (!entry.isDefault) targets.set(entry.name, await mergedNames(entry.tip))
  }
  const counts = { merged: 0, merged_elsewhere: 0, local_only: 0, unmerged: 0, unknown: 0 }
  // Pass 1: classify every non-default branch and record raw containment.
  const facts = branches.map((entry) => {
    if (entry.isDefault) {
      return { entry, isDefault: true, state: 'default', localMainContains: null, remoteMainContains: null, branchContainers: [], rawContains: [] }
    }
    const localMainContains = localHits ? localHits.has(entry.name) : null
    const remoteMainContains = remoteHits ? remoteHits.has(entry.name) : null
    const branchContainers = []
    for (const target of branches) {
      if (target.isDefault || target.name === entry.name || target.tip === entry.tip) continue
      if (targets.get(target.name)?.has(entry.name)) branchContainers.push(target.name)
    }
    const rawContains = []
    for (const target of branches) {
      if (target.isDefault || target.name === entry.name || target.tip === entry.tip) continue
      if (targets.get(entry.name)?.has(target.name)) rawContains.push(target.name)
    }
    branchContainers.sort((a, b) => a.localeCompare(b))
    rawContains.sort((a, b) => a.localeCompare(b))
    let state
    if (!entry.tip || (localMainContains === null && remoteMainContains === null)) state = 'unknown'
    else if (remoteMainContains === true || (!hasRemote && localMainContains === true)) state = 'merged'
    else if (localMainContains === true) state = 'local_only'
    else if (branchContainers.length) state = 'merged_elsewhere'
    else if (localMainContains === false || remoteMainContains === false) state = 'unmerged'
    else state = 'unknown'
    counts[state] += 1
    return { entry, isDefault: false, state, localMainContains, remoteMainContains, branchContainers, rawContains }
  })
  const stateByName = new Map(facts.filter((fact) => !fact.isDefault).map((fact) => [fact.entry.name, fact.state]))
  // Pass 2: destinations depend on the verdict. Mainline branches report
  // default targets only; pending branches report the other branch(es) that
  // already contain them. `contains` on a feature branch lists only pending
  // branches merged into it, so mainline ancestors inherited from main are not
  // repeated as noise; the default branch lists every mainline branch.
  const described = facts.map((fact) => {
    const entry = fact.entry
    if (fact.isDefault) return { ...entry, state: 'default', lonely: false, patchEquivalent: false, patchEquivalentIn: null, dirty: null, mergedInto: [], contains: [], localMainContains: null, remoteMainContains: null, checkedAt }
    const mergedInto = []
    if (fact.state === 'merged' || fact.state === 'local_only') {
      if (fact.localMainContains === true) mergedInto.push({ name: localDefaultName, kind: 'default' })
      if (fact.remoteMainContains === true) mergedInto.push({ name: remoteDefaultName, kind: 'remote' })
    } else if (fact.state === 'merged_elsewhere') {
      for (const name of fact.branchContainers) mergedInto.push({ name, kind: 'branch' })
    }
    const contains = fact.rawContains.filter((name) => stateByName.get(name) === 'merged_elsewhere')
    // Lonely = a terminal sink of the merge graph: never contained in the
    // local/remote default branch and not contained in any other branch either.
    // It may have older branches merged into itself, but nothing continues it
    // toward main. Sharing an ancient fork commit is not a merge relationship.
    const lonely = fact.state === 'unmerged'
    return { ...entry, state: fact.state, lonely, patchEquivalent: false, patchEquivalentIn: null, dirty: null, localMainContains: fact.localMainContains, remoteMainContains: fact.remoteMainContains, mergedInto, contains, checkedAt }
  })
  const defaultEntry = described.find((entry) => entry.isDefault)
  if (defaultEntry) {
    defaultEntry.contains = facts
      .filter((fact) => !fact.isDefault && (fact.localMainContains === true || fact.remoteMainContains === true))
      .map((fact) => fact.entry.name)
      .sort((a, b) => a.localeCompare(b))
  }
  // Content-level equivalence and uncommitted work complete the graph view:
  // a terminal can already have its tip patch applied upstream (cherry-pick /
  // squash) and still carry dirty files in its checkout. Inspect only branches
  // currently classified as lonely candidates; merged branches need neither.
  const candidates = described.filter((entry) => !entry.isDefault && entry.state === 'unmerged')
  const dirtyByBranch = await dirtyWorktreesFor(repo, candidates.filter((entry) => entry.local === true && entry.localTip === entry.tip).map((entry) => entry.name))
  const mainRefs = []
  if (remoteMainTip) mainRefs.push({ tip: remoteMainTip, label: remoteDefaultName })
  if (localMainTip && localMainTip !== remoteMainTip) mainRefs.push({ tip: localMainTip, label: localDefaultName })
  for (const entry of candidates) {
    for (const ref of mainRefs) {
      const marked = await git(repo, ['cherry', '-v', ref.tip, entry.tip])
      if (!marked.ok) continue
      const equivalentTip = marked.stdout.split(/\r?\n/).some((line) => {
        if (!line.startsWith('- ')) return false
        const sha = line.slice(2).trim().split(/\s+/)[0]
        return sha === entry.tip
      })
      if (equivalentTip) { entry.patchEquivalent = true; entry.patchEquivalentIn = ref.label; break }
    }
    entry.dirty = dirtyByBranch.get(entry.name) || null
  }
  // Local-vs-remote push status is only meaningful when the repository has a
  // remote. Without one there is nothing to push to, so no fact is attached
  // rather than implying every branch is unpushed.
  if (hasRemote) {
    for (const entry of described) {
      if (entry.isDefault) {
        entry.push = remoteMainTip ? await pushSync(repo, localMainTip, remoteMainTip) : { hasRemoteTwin: false, ahead: null, behind: null }
        continue
      }
      // A remote-only branch has no local checkout to push; skip the fact.
      if (!entry.localTip) { entry.push = null; continue }
      entry.push = entry.remoteTip ? await pushSync(repo, entry.localTip, entry.remoteTip) : { hasRemoteTwin: false, ahead: null, behind: null }
    }
  }
  return { branches: described, counts }
}

function emptyBranchCounts() {
  return { merged: 0, merged_elsewhere: 0, local_only: 0, unmerged: 0, unknown: 0 }
}

/**
 * Branch-status scan for a project root that is not itself a Git work tree but
 * directly contains nested repositories (for example `api/`, `web/`). Each
 * primary checkout is inspected with the same read-only branch inventory and
 * merge graph as a single repository. Task delivery verdicts remain tied to
 * single-repository projects; a workspace has no project-level delivery
 * commit, so only the repository branch snapshot is written. The stored
 * branches_json is a workspace wrapper whose entries contain safe folder names
 * and branch metadata only (never host paths).
 */
async function syncWorkspaceBranchGraph(root, config, options, previousRepo, scannedAt, nowMs) {
  const repositories = discoverWorkspaceRepositories(root)
  if (!repositories.length) return null
  const activeWindowDays = Math.max(1, Number(options.activeWindowDays) || 14)
  const fetchTimeoutMs = Number(options.fetchTimeoutMs) || 30000
  const stored = previousRepo && !Array.isArray(previousRepo.branches) && previousRepo.branches && previousRepo.branches.kind === 'workspace'
    ? previousRepo.branches.repositories || []
    : []
  const previousByName = new Map(stored.filter((entry) => entry && typeof entry.name === 'string').map((entry) => [entry.name, entry]))
  const snapshots = []
  const attributionContexts = new Map()
  let anyFetch = false
  for (const item of repositories) {
    const previous = previousByName.get(item.name) || null
    const top = await git(item.root, ['rev-parse', '--show-toplevel'])
    if (!top.ok) {
      snapshots.push({ name: item.name, defaultBranch: previous?.defaultBranch || null, remoteName: previous?.remoteName || null, scanOk: false, scannedAt, error: `not a git work tree: ${top.error.slice(0, 120)}`, mainTip: previous?.mainTip || null, remoteTip: previous?.remoteTip || null, fingerprint: previous?.fingerprint || null, counts: previous?.counts || emptyBranchCounts(), branches: Array.isArray(previous?.branches) ? previous.branches : [] })
      continue
    }
    const { remote, hasRemote } = await resolveRemote(item.root, options, config)
    const doFetch = options.fetch !== false && hasRemote
    if (doFetch) {
      const fetched = await git(item.root, ['fetch', '--prune', '--no-tags', remote], fetchTimeoutMs)
      if (!fetched.ok) {
        snapshots.push({ name: item.name, defaultBranch: previous?.defaultBranch || null, remoteName: previous?.remoteName || remote, scanOk: false, scannedAt, error: `fetch failed: ${fetched.error.slice(0, 200)}`, mainTip: previous?.mainTip || null, remoteTip: previous?.remoteTip || null, fingerprint: previous?.fingerprint || null, counts: previous?.counts || emptyBranchCounts(), branches: Array.isArray(previous?.branches) ? previous.branches : [] })
        continue
      }
      anyFetch = true
    }
    const defaultBranch = await detectDefaultBranch(item.root, remote, options.mainBranch || config?.git?.mainBranch)
    const mainTip = await resolveRef(item.root, `refs/heads/${defaultBranch}`)
    const remoteTip = hasRemote ? await resolveRef(item.root, `refs/remotes/${remote}/${defaultBranch}`) : null
    const inventory = await listAllBranches(item.root, remote, defaultBranch, hasRemote, nowMs, activeWindowDays)
    const graph = await inspectBranchGraph(item.root, remote, hasRemote, defaultBranch, inventory, mainTip, remoteTip, scannedAt)
    const fingerprint = shortFingerprint({ repo: item.name, defaultBranch, mainTip, remoteTip, branches: inventory.map((entry) => [entry.name, entry.tip, entry.localTip || null, entry.remoteTip || null, entry.active]) })
    snapshots.push({ name: item.name, defaultBranch, remoteName: hasRemote ? remote : null, scanOk: true, scannedAt, error: doFetch ? null : (hasRemote ? 'fetch skipped' : 'no remote'), mainTip: mainTip || null, remoteTip: remoteTip || null, fingerprint, counts: graph.counts, branches: graph.branches })
    attributionContexts.set(item.name, { repo: item.root, branches: graph.branches, mainTip, remoteTip })
  }
  if (attributionContexts.size) {
    // Task completions belong to the workspace, not to one nested repository.
    // Resolve their explicit delivery hashes against every successfully scanned
    // repository, then attribute branch-only commits independently per repo.
    const taskRecords = attributionTasks(await storeFor(root, config).read())
    const resolved = await resolveTaskDeliveries([...attributionContexts.values()].map((context) => context.repo), taskRecords)
    const branchNameCounts = new Map()
    for (const context of attributionContexts.values()) {
      for (const entry of context.branches) {
        if (entry.isDefault) continue
        branchNameCounts.set(entry.name, (branchNameCounts.get(entry.name) || 0) + 1)
      }
    }
    for (const context of attributionContexts.values()) {
      await annotateBranchAttribution(context.repo, context.branches, {
        tasks: taskRecords, deliveries: resolved.byRepo.get(context.repo), resolutionCounts: resolved.resolutionCounts,
        mainTip: context.mainTip, remoteTip: context.remoteTip, branchNameCounts,
      })
      await annotatePushAttribution(context.repo, context.branches, {
        tasks: taskRecords, deliveries: resolved.byRepo.get(context.repo), resolutionCounts: resolved.resolutionCounts,
      })
    }
  }
  const failed = snapshots.filter((entry) => !entry.scanOk)
  const scanOk = failed.length === 0
  const wrapper = {
    version: 1,
    kind: 'workspace',
    scannedAt,
    repositories: snapshots.map((entry) => ({
      name: entry.name, defaultBranch: entry.defaultBranch, remoteName: entry.remoteName, scanOk: entry.scanOk,
      scannedAt: entry.scannedAt, error: entry.error, mainTip: entry.mainTip, remoteTip: entry.remoteTip,
      counts: entry.counts, branches: entry.branches,
    })),
  }
  const fingerprint = shortFingerprint({ workspace: 'branches-v1', repositories: snapshots.map((entry) => [entry.name, entry.scanOk, entry.fingerprint]) })
  saveGitRepoState(root, { repoRoot: root, defaultBranch: null, remoteName: null, scanOk, scannedAt, error: scanOk ? null : `${failed.map((entry) => entry.name).join(', ')} failed`, fingerprint, branches: wrapper })
  const aggregate = emptyBranchCounts()
  let branchCount = 0
  for (const entry of snapshots) {
    branchCount += entry.branches.filter((branch) => !branch.isDefault).length
    for (const key of Object.keys(aggregate)) aggregate[key] += Number(entry.counts && entry.counts[key]) || 0
  }
  return {
    ok: scanOk, action: 'git_sync', workspace: true, repoRoot: root, defaultBranch: null, remote: null,
    fetched: anyFetch, inspected: 0, updated: snapshots.length, unchanged: 0, scannedAt, branchCount,
    branchStates: aggregate,
    repositories: snapshots.map((entry) => ({ name: entry.name, ok: entry.scanOk, error: entry.error || null, branchCount: entry.branches.filter((branch) => !branch.isDefault).length, branchStates: entry.counts })),
    alerts: [],
  }
}

function deliveryLookup(task) {
  if (task.deliveredCommit && FULL.test(task.deliveredCommit)) return { label: task.deliveredCommit.toLowerCase(), problem: null }
  const label = String(task.doneVersion || '').trim()
  // A release tag/label is not a commit and stays unverifiable. A short or
  // full hexadecimal version, however, can be checked directly even when it
  // was supplied with --version (older completions predate the structured
  // deliveredCommit snapshot). Only a real resolvable commit is accepted.
  if (!HEX.test(label)) return { label: null, problem: label ? (task.doneVersionSource === 'manual' ? 'manual_version' : 'version_not_commit') : 'no_version' }
  return { label: label.toLowerCase(), problem: null }
}

function deliveryFromResolved(task, resolved) {
  const lookup = deliveryLookup(task)
  if (lookup.problem) return { commit: null, problem: lookup.problem }
  const full = resolved.get(lookup.label) || null
  if (full) return { commit: full, problem: null }
  return { commit: null, problem: task.doneVersionSource === 'manual' && !task.deliveredCommit ? 'manual_version' : 'commit_not_found' }
}

/** Resolve every recorded short/full commit label in one git process. */
function resolveCommitsBatch(repo, labels) {
  if (!labels.length) return Promise.resolve(new Map())
  return new Promise((resolve) => {
    const child = spawn('git', ['-C', repo, 'cat-file', '--batch-check=%(objectname) %(objecttype)'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const lines = stdout.split(/\r?\n/)
      const result = new Map()
      labels.forEach((label, index) => {
        const [hash, type] = String(lines[index] || '').trim().split(/\s+/)
        result.set(label, type === 'commit' && FULL.test(hash || '') ? hash.toLowerCase() : null)
      })
      resolve(result)
    }
    const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } finish() }, 15000)
    child.once('error', finish)
    child.once('close', finish)
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', () => {})
    child.stdin.on('error', () => {})
    child.stdin.end(labels.map((label) => `${label}^{commit}`).join('\n') + '\n')
  })
}

const UNATTRIBUTED_COMMIT_LIMIT = 20

function attributionText(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Done leaf tasks are the only records that can carry a delivered commit. */
function attributionTasks(board) {
  const tasks = Array.isArray(board?.tasks) ? board.tasks : []
  return tasks.filter((task) => task && task.status === 'done' && task.role !== 'container' && !tasks.some((child) => child.parentId === task.id))
}

/**
 * Resolve each done task's explicitly recorded commit in every candidate
 * repository. `resolutionCounts` counts repositories that contain the commit:
 * a task whose commit resolves in more than one independent repository cannot
 * be assigned to either one from the task record alone.
 */
async function resolveTaskDeliveries(repos, tasks) {
  const byRepo = new Map()
  const resolutionCounts = new Map()
  const lookups = new Map()
  const labels = new Set()
  for (const task of tasks) {
    const lookup = deliveryLookup(task)
    lookups.set(task.id, lookup)
    if (!lookup.problem && lookup.label) labels.add(lookup.label)
  }
  for (const repo of repos) {
    const resolved = await resolveCommitsBatch(repo, [...labels])
    const deliveries = new Map()
    for (const task of tasks) {
      const lookup = lookups.get(task.id)
      if (lookup.problem || !lookup.label) continue
      const full = resolved.get(lookup.label) || null
      if (!full) continue
      deliveries.set(task.id, full)
      resolutionCounts.set(task.id, (resolutionCounts.get(task.id) || 0) + 1)
    }
    byRepo.set(repo, deliveries)
  }
  return { byRepo, resolutionCounts }
}

/**
 * Explain which ptask completions are carried only by a lonely branch and
 * which commits on it have no task delivery record. Read-only: commit
 * ancestry is compared against the effective main tip; nothing is checked out
 * or changed. Tasks are attributed only from explicit, resolvable delivery
 * hashes (never from prose or task titles), and a completion recorded on the
 * branch whose hash is not part of its branch-only history is listed as
 * pending rather than silently counted as delivered there.
 */
async function annotateBranchAttribution(repo, branches, { tasks, deliveries, resolutionCounts, mainTip, remoteTip, branchNameCounts: sharedBranchCounts = null }) {
  const candidates = branches.filter((entry) => !entry.isDefault && entry.state === 'unmerged' && entry.tip)
  if (!candidates.length) return
  const effectiveMainTip = remoteTip || mainTip || null
  const mainHistory = await reachableSet(repo, effectiveMainTip)
  if (!mainHistory) return
  const branchNameCounts = sharedBranchCounts || new Map()
  if (!sharedBranchCounts) {
    for (const entry of branches) {
      if (entry.isDefault) continue
      branchNameCounts.set(entry.name, (branchNameCounts.get(entry.name) || 0) + 1)
    }
  }
  const ordered = [...tasks].sort((left, right) => String(left.id).localeCompare(String(right.id), undefined, { numeric: true }))
  for (const entry of candidates) {
    const listed = await git(repo, ['rev-list', entry.tip, `^${effectiveMainTip}`])
    if (!listed.ok) continue
    const unique = listed.stdout.split(/\s+/).filter((sha) => FULL.test(sha))
    const uniqueSet = new Set(unique)
    const linkedTasks = []
    const linkedIds = new Set()
    for (const task of ordered) {
      const commit = deliveries.get(task.id) || null
      if (!commit || !uniqueSet.has(commit) || (resolutionCounts.get(task.id) || 0) !== 1) continue
      linkedIds.add(task.id)
      linkedTasks.push({ id: String(task.id), title: attributionText(task.title, 160), commit })
    }
    const taskCommits = new Set()
    for (const task of ordered) {
      const commit = deliveries.get(task.id) || null
      if (commit && (resolutionCounts.get(task.id) || 0) === 1) taskCommits.add(commit)
    }
    const unknown = unique.filter((sha) => !taskCommits.has(sha))
    const shown = unknown.slice(0, UNATTRIBUTED_COMMIT_LIMIT)
    const subjects = new Map()
    const times = new Map()
    if (shown.length) {
      const described = await git(repo, ['show', '-s', '--format=%H%x09%ct%x09%s', ...shown])
      if (described.ok) {
        for (const line of described.stdout.split(/\r?\n/)) {
          const first = line.indexOf('\t')
          const second = first >= 0 ? line.indexOf('\t', first + 1) : -1
          if (first < 0 || second < 0) continue
          const sha = line.slice(0, first).toLowerCase()
          if (FULL.test(sha)) {
            subjects.set(sha, attributionText(line.slice(second + 1), 160))
            const seconds = Number(line.slice(first + 1, second))
            if (Number.isFinite(seconds) && seconds > 0) times.set(sha, new Date(seconds * 1000).toISOString())
          }
        }
      }
    }
    const commitRecord = (sha) => ({
      sha,
      subject: subjects.get(sha) || '',
      ...(times.has(sha) ? { at: times.get(sha) } : {}),
    })
    const pendingTasks = []
    for (const task of ordered) {
      if (task.doneBranch !== entry.name || linkedIds.has(task.id)) continue
      const lookup = deliveryLookup(task)
      const commit = deliveries.get(task.id) || null
      let reason
      if (!lookup.problem && !commit) reason = 'commit_not_found'
      else if (lookup.problem) reason = 'no_commit_hash'
      else if ((resolutionCounts.get(task.id) || 0) > 1) reason = 'ambiguous_repository'
      else if (branchNameCounts.get(entry.name) > 1) reason = 'ambiguous_branch'
      else if (mainHistory.has(commit)) reason = 'already_in_main'
      else reason = 'not_in_branch'
      pendingTasks.push({
        id: String(task.id),
        title: attributionText(task.title, 160),
        version: attributionText(task.doneVersion || task.deliveredCommit || '', 80) || null,
        commit,
        reason,
      })
    }
    entry.attribution = {
      linkedTasks,
      pendingTasks,
      unattributedCommits: shown.map(commitRecord),
      unattributedCommitCount: unknown.length,
      uniqueCommitCount: unique.length,
      truncated: unknown.length > shown.length,
    }
  }
}

/**
 * For branches that have a remote twin and unpushed local commits (ahead > 0),
 * list the unpushed commits and the tasks that explicitly delivered them, in
 * the same style as the lonely-branch attribution block. Reuses the identical
 * task-matching rule: only unambiguous delivery hashes (resolvable in exactly
 * one repository) are linked. Read-only; never pushes or changes anything.
 */
async function annotatePushAttribution(repo, branches, { tasks, deliveries, resolutionCounts }) {
  const candidates = branches.filter((entry) => entry.push && entry.push.hasRemoteTwin === true && Number(entry.push.ahead) > 0 && entry.localTip && entry.remoteTip)
  if (!candidates.length) return
  const ordered = [...tasks].sort((left, right) => String(left.id).localeCompare(String(right.id), undefined, { numeric: true }))
  const taskCommits = new Set()
  for (const task of ordered) {
    const commit = deliveries.get(task.id) || null
    if (commit && (resolutionCounts.get(task.id) || 0) === 1) taskCommits.add(commit)
  }
  for (const entry of candidates) {
    const listed = await git(repo, ['rev-list', entry.localTip, `^${entry.remoteTip}`])
    if (!listed.ok) { entry.pushDetail = null; continue }
    const unpushed = listed.stdout.split(/\s+/).filter((sha) => FULL.test(sha))
    const unpushedSet = new Set(unpushed)
    const linkedTasks = []
    for (const task of ordered) {
      const commit = deliveries.get(task.id) || null
      if (!commit || !unpushedSet.has(commit) || (resolutionCounts.get(task.id) || 0) !== 1) continue
      linkedTasks.push({ id: String(task.id), title: attributionText(task.title, 160), commit })
    }
    const unknown = unpushed.filter((sha) => !taskCommits.has(sha))
    const shown = unknown.slice(0, UNATTRIBUTED_COMMIT_LIMIT)
    const subjects = new Map()
    const times = new Map()
    if (shown.length) {
      const described = await git(repo, ['show', '-s', '--format=%H%x09%ct%x09%s', ...shown])
      if (described.ok) {
        for (const line of described.stdout.split(/\r?\n/)) {
          const first = line.indexOf('\t')
          const second = first >= 0 ? line.indexOf('\t', first + 1) : -1
          if (first < 0 || second < 0) continue
          const sha = line.slice(0, first).toLowerCase()
          if (FULL.test(sha)) {
            subjects.set(sha, attributionText(line.slice(second + 1), 160))
            const seconds = Number(line.slice(first + 1, second))
            if (Number.isFinite(seconds) && seconds > 0) times.set(sha, new Date(seconds * 1000).toISOString())
          }
        }
      }
    }
    const commitRecord = (sha) => ({
      sha,
      subject: subjects.get(sha) || '',
      ...(times.has(sha) ? { at: times.get(sha) } : {}),
    })
    entry.pushDetail = {
      linkedTasks,
      unpushedCommits: shown.map(commitRecord),
      unpushedCommitCount: unknown.length,
      uniqueCommitCount: unpushed.length,
      truncated: unknown.length > shown.length,
    }
  }
}

async function reachableSet(repo, tip) {
  if (!tip) return null
  const result = await git(repo, ['rev-list', tip])
  if (!result.ok) return null
  return new Set(result.stdout.split(/\s+/).filter(Boolean).map((value) => value.toLowerCase()))
}

async function branchesContaining(repo, commit, remote, candidates) {
  if (!candidates.length) return []
  const allowed = new Set(candidates.map((entry) => entry.name))
  const result = await git(repo, ['branch', '-a', '--contains', commit, '--format=%(refname)'])
  if (!result.ok) return []
  const hits = new Set()
  for (const ref of result.stdout.split(/\r?\n/).filter(Boolean)) {
    let name = ''
    if (ref.startsWith('refs/remotes/')) {
      const rest = ref.slice('refs/remotes/'.length)
      if (rest.startsWith(`${remote}/`)) name = rest.slice(remote.length + 1)
    } else if (ref.startsWith('refs/heads/')) name = ref.slice('refs/heads/'.length)
    if (name && allowed.has(name)) hits.add(name)
  }
  return [...hits].sort()
}

async function inspectSourceBranch(repo, commit, sourceBranch, branches, nowMs, activeWindowMs) {
  if (!sourceBranch) return { sourceTipSha: null, sourceTipAt: null, sourceAheadCount: null, sourceActive: null }
  let entry = branches.find((item) => item.name === sourceBranch) || null
  if (!entry) {
    // The attribution branch may have fallen outside the snapshot (or been
    // deleted). Resolve it explicitly before drawing a conclusion.
    const ref = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${sourceBranch}`])
    const remoteRef = ref.ok ? null : await git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${sourceBranch}`])
    const tip = ref.ok ? ref.stdout : remoteRef?.ok ? remoteRef.stdout : null
    if (tip && FULL.test(tip)) {
      const stamp = await git(repo, ['show', '-s', '--format=%ct', tip])
      const ms = Number(stamp.stdout) * 1000
      entry = { name: sourceBranch, tip: tip.toLowerCase(), tipAt: Number.isFinite(ms) ? new Date(ms).toISOString() : null, tipMs: Number.isFinite(ms) ? ms : 0 }
    }
  }
  if (!entry) return { sourceTipSha: null, sourceTipAt: null, sourceAheadCount: null, sourceActive: false }
  const ancestor = await git(repo, ['merge-base', '--is-ancestor', commit, entry.tip])
  let ahead = null
  if (ancestor.code === 0 && entry.tip !== commit) {
    const count = await git(repo, ['rev-list', '--count', `${commit}..${entry.tip}`])
    if (count.ok && /^\d+$/.test(count.stdout)) ahead = Number(count.stdout)
  }
  return {
    sourceTipSha: entry.tip, sourceTipAt: entry.tipAt || null,
    sourceAheadCount: ahead,
    sourceActive: typeof entry.active === 'boolean' ? entry.active : entry.tipMs > 0 && nowMs - entry.tipMs <= activeWindowMs,
  }
}

/**
 * Run one idempotent background pass. Returns a compact summary; never throws
 * for repository/network failures — they are recorded as scan_ok=0 while the
 * previous per-task verdicts remain untouched.
 */
export async function syncGitDelivery(root, config, options = {}) {
  const nowMs = Number(options.nowMs) || Number(process.env.PTASK_GIT_NOW_MS) || Date.now()
  const scannedAt = new Date(nowMs).toISOString()
  const repo = findRepoRoot(root) || root
  const { remote, hasRemote } = await resolveRemote(repo, options, config)
  // Keep the last successful branch snapshot available when this pass fails
  // before any ref can be inspected, so one failed fetch never erases it.
  const previousRepo = readGitRepoState(root)
  const top = await git(repo, ['rev-parse', '--show-toplevel'])
  if (!top.ok) {
    const workspace = await syncWorkspaceBranchGraph(root, config, options, previousRepo, scannedAt, nowMs)
    if (workspace) return workspace
    saveGitRepoState(root, { repoRoot: repo, remoteName: remote, scanOk: false, scannedAt, error: 'not a git repository', branches: previousRepo?.branches || [] })
    return { ok: false, action: 'git_sync', error: 'not a git repository', updated: 0 }
  }
  const repoRoot = top.stdout
  const doFetch = options.fetch !== false && hasRemote
  if (doFetch) {
    const fetched = await git(repo, ['fetch', '--prune', '--no-tags', remote], Number(options.fetchTimeoutMs) || 30000)
    if (!fetched.ok) {
      saveGitRepoState(root, { repoRoot, remoteName: remote, scanOk: false, scannedAt, error: `fetch failed: ${fetched.error.slice(0, 200)}`, branches: previousRepo?.branches || [] })
      return { ok: false, action: 'git_sync', error: 'fetch failed', updated: 0 }
    }
  }
  const defaultBranch = await detectDefaultBranch(repo, remote, options.mainBranch || config?.git?.mainBranch)
  const mainRefName = `refs/heads/${defaultBranch}`
  const remoteRefName = `refs/remotes/${remote}/${defaultBranch}`
  const mainTip = await resolveRef(repo, mainRefName)
  const remoteTip = hasRemote ? await resolveRef(repo, remoteRefName) : null
  const activeWindowDays = Math.max(1, Number(options.activeWindowDays) || 14)
  const activeWindowMs = activeWindowDays * 86400000
  const limit = Math.max(1, Math.min(200, Number(options.candidateLimit) || 30))
  const inventory = await listAllBranches(repo, remote, defaultBranch, hasRemote, nowMs, activeWindowDays)
  const branches = inventory.filter((entry) => !entry.isDefault)
  const activeBranches = branches.filter((entry) => entry.active)
  const candidates = activeBranches.slice(0, limit)
  const branchGraph = await inspectBranchGraph(repo, remote, hasRemote, defaultBranch, inventory, mainTip, remoteTip, scannedAt)
  // Any ref movement or active-window boundary changes this fingerprint. An
  // unchanged repository plus an unchanged task receipt skips all git work for
  // that task on later passes; subsequent polling is cheap after one warm pass.
  const repoFingerprint = shortFingerprint({ graph: 2, defaultBranch, mainTip, remoteTip, branches: inventory.map((entry) => [entry.name, entry.tip, entry.localTip || null, entry.remoteTip || null, entry.active]) })

  const board = await storeFor(root, config).read()
  const previous = new Map(readGitTaskStates(root).map((entry) => [entry.taskId, entry]))
  const inspectable = board.tasks.filter((task) => task.status === 'done' && task.role !== 'container' && !board.tasks.some((child) => child.parentId === task.id))
  // Attribution is recomputed every pass because completions can change while
  // refs stay put; it only touches the lonely candidates of this repository.
  const attribution = await resolveTaskDeliveries([repo], inspectable)
  await annotateBranchAttribution(repo, branchGraph.branches, {
    tasks: inspectable, deliveries: attribution.byRepo.get(repo), resolutionCounts: attribution.resolutionCounts,
    mainTip, remoteTip,
  })
  await annotatePushAttribution(repo, branchGraph.branches, {
    tasks: inspectable, deliveries: attribution.byRepo.get(repo), resolutionCounts: attribution.resolutionCounts,
  })
  const memo = new Map()
  let updated = 0
  let unchanged = 0
  let inspected = inspectable.length
  const pending = []
  for (const task of inspectable) {
    const old = previous.get(task.id) || null
    const signature = taskDeliverySignature(task)
    if (old && previousRepo?.scanOk === true && previousRepo.fingerprint === repoFingerprint && old.evidence?.inputSignature === signature) {
      unchanged += 1
      continue
    }
    pending.push({ task, old, signature })
  }

  const labels = [...new Set(pending.map((entry) => deliveryLookup(entry.task).label).filter(Boolean))]
  const resolved = await resolveCommitsBatch(repo, labels)
  const localHistory = await reachableSet(repo, mainTip)
  const remoteHistory = await reachableSet(repo, remoteTip)
  const branchHistory = new Map()
  const branchHits = async (commit) => {
    const missing = [...new Set(activeBranches.map((entry) => entry.tip).filter((tip) => tip && !branchHistory.has(tip)))]
    if (missing.length) {
      const loaded = await Promise.all(missing.map(async (tip) => [tip, await reachableSet(repo, tip)]))
      loaded.forEach(([tip, set]) => branchHistory.set(tip, set))
    }
    const hits = new Set()
    for (const entry of activeBranches) {
      if (branchHistory.get(entry.tip)?.has(commit)) hits.add(entry.name)
    }
    return [...hits].sort()
  }

  for (const { task, old, signature } of pending) {
    const delivered = deliveryFromResolved(task, resolved)
    const sourceBranch = task.doneBranch || (task.branchSource === 'worktree' ? task.branch : null) || null
    const baseEvidence = { activeWindowDays, candidateLimit: limit, defaultBranch, activeCandidates: candidates.map((entry) => entry.name), inputSignature: signature }
    let computed
    if (!delivered.commit) {
      computed = {
        state: 'unknown', deliveredCommit: null, localMainContains: null, remoteMainContains: null,
        mainRef: mainTip ? mainRefName : null, remoteRef: remoteTip ? remoteRefName : null,
        sourceBranch, sourceTipSha: null, sourceTipAt: null, activeBranches: [],
        reason: delivered.problem, evidence: { ...baseEvidence, reason: delivered.problem },
      }
    } else {
      const commit = delivered.commit
      let base = memo.get(commit)
      if (!base) {
        // `git rev-list` sets are built once per ref and shared across every
        // task, replacing hundreds of per-task merge-base/branch processes.
        const local = mainTip ? (localHistory ? localHistory.has(commit) : null) : null
        const remoteContained = remoteTip ? (remoteHistory ? remoteHistory.has(commit) : null) : null
        let state
        let reason = ''
        let hits = []
        if (local === null && remoteContained === null) { state = 'unknown'; reason = 'no_main_ref' }
        else if (remoteContained === true || (!hasRemote && local === true)) { state = 'mainline'; reason = 'contained_in_main' }
        else if (local === true) { state = 'local_main_only'; reason = 'not_in_remote_main' }
        else {
          // The top-N list is only a scan budget. Every active branch is
          // checked, including one beyond the candidate budget.
          hits = await branchHits(commit)
          state = hits.length ? 'tracked' : 'orphaned'
          reason = hits.length ? 'contained_in_active_branch' : 'not_in_main_or_active_branch'
        }
        base = {
          state, deliveredCommit: commit, localMainContains: local, remoteMainContains: remoteContained,
          mainRef: mainTip ? mainRefName : null, remoteRef: remoteTip ? remoteRefName : null,
          activeBranches: hits, reason,
        }
        memo.set(commit, base)
      }
      computed = { ...base, sourceBranch, sourceTipSha: null, sourceTipAt: null, evidence: { ...baseEvidence } }
      if (computed.state === 'tracked' || computed.state === 'orphaned') {
        const source = await inspectSourceBranch(repo, commit, sourceBranch, branches, nowMs, activeWindowMs)
        Object.assign(computed, source)
        computed.evidence = { ...computed.evidence, ...source }
      }
    }
    let riskSince = old?.riskSince || null
    if (computed.state === 'orphaned') {
      if (!riskSince) riskSince = scannedAt
    } else if (computed.state === 'unknown' && old?.state === 'orphaned' && riskSince) {
      // Transient unknown result: pause the clock instead of resetting it.
    } else {
      riskSince = null
    }
    const fingerprint = shortFingerprint({ commit: computed.deliveredCommit, state: computed.state, mainRef: computed.mainRef, local: computed.localMainContains, remote: computed.remoteMainContains, hits: computed.activeBranches, sourceBranch: computed.sourceBranch, sourceTipSha: computed.sourceTipSha, sourceAheadCount: computed.sourceAheadCount, reason: computed.reason, inputSignature: signature, repoFingerprint })
    const next = { ...computed, taskId: task.id, fingerprint, checkedAt: scannedAt, riskSince, alertTaskId: old?.alertTaskId || null }
    if (old && old.fingerprint === fingerprint && old.state === next.state && old.riskSince === next.riskSince && old.alertTaskId === next.alertTaskId && old.sourceTipSha === next.sourceTipSha) {
      unchanged += 1
      continue
    }
    saveGitTaskState(root, task.id, next)
    updated += 1
  }

  // Confirmed inactivity for a full grace period creates one system notice
  // task. The original task is never reopened or modified.
  const alerts = []
  const graceHours = options.riskGraceHours !== undefined ? Math.max(0, Number(options.riskGraceHours)) : Math.max(0, Number(config?.git?.riskGraceHours ?? 24))
  const graceMs = graceHours * 3600000
  if (graceMs !== Infinity) {
    const actor = options.actor || '分支监测'
    const person = options.person || actor
    for (const state of readGitTaskStates(root)) {
      if (state.state !== 'orphaned' || !state.riskSince || state.alertTaskId) continue
      if (nowMs - Date.parse(state.riskSince) < graceMs) continue
      const original = board.tasks.find((task) => task.id === state.taskId)
      if (!original) continue
      const short = String(state.deliveredCommit || '').slice(0, 7)
      const branch = state.sourceBranch || '未记录归属分支'
      const title = `[分支提醒] ${state.taskId} 交付提交 ${short} 疑似遗漏`
      const notes = `原任务 ${state.taskId}《${original.title}》的交付提交 ${state.deliveredCommit}（完成时分支 ${branch}）自 ${state.riskSince} 起超过 ${graceHours} 小时既未进入主分支，也未被活跃分支包含；最近检测 ${state.checkedAt}。请核对并合并，或由用户确认处理。`
      try {
        const created = await act(root, config, { action: 'create', title, priority: 'P1', notes, by: actor, person }, actor, { cwd: options.cwd || root })
        state.alertTaskId = created.task.id
        saveGitTaskState(root, state.taskId, { ...state, checkedAt: scannedAt })
        updated += 1
        alerts.push({ taskId: state.taskId, alertTaskId: created.task.id })
      } catch (error) {
        // A notification failure must not corrupt the delivery verdict.
        alerts.push({ taskId: state.taskId, alertTaskId: null, error: String(error?.message || error) })
      }
    }
  }

  saveGitRepoState(root, {
    repoRoot, defaultBranch, remoteName: remote, scanOk: true, scannedAt, error: doFetch ? null : (hasRemote ? 'fetch skipped' : 'no remote'),
    fingerprint: repoFingerprint, branches: branchGraph.branches,
  })
  return { ok: true, action: 'git_sync', repoRoot, defaultBranch, remote, fetched: doFetch, inspected, updated, unchanged, scannedAt, branchCount: branches.length, branchStates: branchGraph.counts, activeCandidates: candidates.map((entry) => entry.name), alerts }
}
