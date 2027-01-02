/**
 * Read-only branch overview projection (v0.5.3, T-0578/T-0581).
 *
 * On-demand incremental projection of real git state for the progress page
 * 「分支」tab. Hard rules: read-only git only (never write/fetch/prune);
 * no model involvement; incremental cache in process memory; the ledger stays
 * the source of truth for tasks (read per request).
 *
 * Multi-repo: discoverRepos() walks the project root recursively (pruning
 * node_modules/.git/hidden/build dirs) and returns every nested git repo;
 * each repo is projected independently and commit pools never mix. A task's
 * commit anchor belongs to the repo containing that commit; tasks without a
 * commit stay global (time-matching or unmatched). Single-repo projects keep
 * the exact single-repo behavior via top-level mirrors.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { findRepoRoot } from './actor.js'

const run = promisify(execFile)
const GIT_TIMEOUT_MS = 5000
const T_RE = /T-\d{4,}/
const HASH_RE = /^[0-9a-f]{7,40}$/i
const PLACEHOLDER_RE = /^(HEAD|working-tree-.*)$/i
const PRUNE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next'])

async function git(repo, args) {
  const { stdout } = await run('git', ['-C', repo, ...args], {
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return String(stdout || '')
}

async function gitOk(repo, args) {
  try {
    await git(repo, args)
    return true
  } catch {
    return false
  }
}

function lines(text) {
  return String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
}

/** Per-repo in-memory cache store; call once per process, pass to builds. */
export function makeBranchStore() {
  return new Map()
}

/** Recursively discover git repos under root (relative paths, '' = root). */
export function discoverRepos(root) {
  const out = []
  const walk = (dir, rel, depth) => {
    if (depth > 6) return
    if (existsSync(path.join(dir, '.git'))) out.push({ rel, abs: dir })
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || PRUNE_DIRS.has(e.name)) continue
      walk(path.join(dir, e.name), rel ? rel + '/' + e.name : e.name, depth + 1)
    }
  }
  walk(root, '', 0)
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

async function projectRepo(repo, rel, tasks, store, opts) {
  let c = store.get(repo)
  if (!c) {
    c = { refs: new Map(), subjectByHash: new Map(), commitTimeByHash: new Map(), mainTrees: new Set(), remote: null, remoteSet: null, remoteSetTip: null, logDirty: true, tagResolve: new Map() }
    store.set(repo, c)
  }
  const refLines = lines(await git(repo, ['for-each-ref', 'refs/heads', 'refs/remotes', '--format=%(refname)\t%(objectname)\t%(upstream:short)\t%(symref)']))
  const refs = []
  const remoteRefs = new Map()
  const remoteHead = new Map()
  for (const l of refLines) {
    const [full, tip, upstream, symref] = l.split('\t')
    if (full.startsWith('refs/remotes/')) {
      if (full.endsWith('/HEAD')) {
        if (symref) {
          remoteHead.set(full.slice('refs/remotes/'.length, -'/HEAD'.length), symref.split('/').pop())
        }
        continue
      }
      remoteRefs.set(full.slice('refs/remotes/'.length), tip)
      continue
    }
    if (!full.startsWith('refs/heads/')) continue
    refs.push({ name: full.slice('refs/heads/'.length), tip, upstream: upstream || null })
  }
  const mainRef = refs.find((r) => r.name === 'main') || refs.find((r) => r.name === 'master') || refs[0]
  const mainName = mainRef ? mainRef.name : 'main'
  // Remote tracking follows the main branch's upstream (origin/master, …),
  // never a hardcoded origin/main.
  const mainUpstream = mainRef ? mainRef.upstream : null
  // Remote decision rules (never a hardcoded remote name):
  // R1 main branch upstream (repo config) when its tracking ref exists;
  // R2 remotes whose HEAD symref points at the main branch and that carry
  //    <remote>/<main>; R3 any remote carrying <remote>/<main>;
  // R4 multiple candidates: prefer origin/<main>, else sorted-first; the pick
  //    plus the candidate list are exposed so the UI can flag ambiguity.
  let candidates = []
  if (mainUpstream && remoteRefs.has(mainUpstream)) {
    candidates = [mainUpstream]
  } else {
    for (const [r, b] of remoteHead) {
      if (b === mainName && remoteRefs.has(r + '/' + mainName)) candidates.push(r + '/' + mainName)
    }
    if (!candidates.length) {
      for (const name of [...remoteRefs.keys()].sort()) {
        if (name.endsWith('/' + mainName)) candidates.push(name)
      }
    }
  }
  const remoteAmbiguous = candidates.length > 1
  let remoteRef = null
  if (candidates.length) {
    const preferred = 'origin/' + mainName
    remoteRef = remoteAmbiguous
      ? (candidates.includes(preferred) ? preferred : candidates.slice().sort()[0])
      : candidates[0]
  }
  const remoteTip = remoteRef ? remoteRefs.get(remoteRef) : null
  const nowNames = new Set(refs.map((r) => r.name))
  for (const name of [...c.refs.keys()]) if (!nowNames.has(name)) c.refs.delete(name)

  const refreshSubjects = async () => {
    for (const l of lines(await git(repo, ['log', '--all', '--format=%H\t%ct\t%s']))) {
      const i = l.indexOf('\t')
      const j = l.indexOf('\t', i + 1)
      const h = l.slice(0, i)
      c.subjectByHash.set(h, l.slice(j + 1))
      c.commitTimeByHash.set(h, Number(l.slice(i + 1, j)))
    }
    c.mainTrees = new Set(lines(await git(repo, ['log', '--format=%T', mainName])))
  }

  let mainChanged = !c.refs.get(mainName)
  const changedNames = new Set()
  for (const r of refs) {
    const prev = c.refs.get(r.name)
    if (!prev) {
      const set = new Set(lines(await git(repo, ['rev-list', r.name])))
      c.refs.set(r.name, { tip: r.tip, set, state: null, cherryMinus: new Set() })
      c.logDirty = true
      changedNames.add(r.name)
    } else if (prev.tip !== r.tip) {
      const anc = await gitOk(repo, ['merge-base', '--is-ancestor', prev.tip, r.tip])
      if (anc) {
        for (const h of lines(await git(repo, ['rev-list', r.tip, '^' + prev.tip]))) prev.set.add(h)
        for (const l of lines(await git(repo, ['log', '--format=%H\t%ct\t%s', r.tip, '^' + prev.tip]))) {
          const i = l.indexOf('\t')
          const j = l.indexOf('\t', i + 1)
          const h = l.slice(0, i)
          c.subjectByHash.set(h, l.slice(j + 1))
          c.commitTimeByHash.set(h, Number(l.slice(i + 1, j)))
        }
        if (r.name === mainName) {
          for (const t of lines(await git(repo, ['log', '--format=%T', r.tip, '^' + prev.tip]))) c.mainTrees.add(t)
        }
      } else {
        prev.set = new Set(lines(await git(repo, ['rev-list', r.tip])))
        prev.state = null
        prev.tree = null
        c.logDirty = true
      }
      prev.tree = null
      prev.tip = r.tip
      changedNames.add(r.name)
      if (r.name === mainName) mainChanged = true
    }
  }
  if (c.logDirty) {
    await refreshSubjects()
    c.logDirty = false
  }
  const mainEntry = c.refs.get(mainName)
  const mainSet = mainEntry ? mainEntry.set : new Set()
  const mainSubjects = new Set()
  for (const h of mainSet) mainSubjects.add(c.subjectByHash.get(h) || '')

  let remoteSet = null
  if (remoteTip) {
    if (!c.remoteSet || c.remoteSetTip !== remoteTip) {
      c.remoteSet = new Set(lines(await git(repo, ['rev-list', remoteTip])))
      c.remoteSetTip = remoteTip
    }
    remoteSet = c.remoteSet
  }

  const fullByShort = new Map()
  for (const h of c.subjectByHash.keys()) fullByShort.set(h.slice(0, 7).toLowerCase(), h)
  const anchorByTask = new Map()
  for (const t of tasks || []) {
    if (opts.anchorTaken.has(t.id)) continue
    const dv = String(t.doneVersion || '')
    if (HASH_RE.test(dv)) {
      const full = fullByShort.get(dv.slice(0, 7).toLowerCase()) || (c.subjectByHash.has(dv) ? dv : null)
      if (full) {
        opts.anchorTaken.add(t.id)
        anchorByTask.set(t.id, full)
      }
    }
  }
  for (const t of tasks || []) {
    if (opts.anchorTaken.has(t.id)) continue
    const dv = String(t.doneVersion || '')
    if (!dv || HASH_RE.test(dv) || PLACEHOLDER_RE.test(dv)) continue
    if (c.tagResolve.has(dv)) {
      const hit = c.tagResolve.get(dv)
      if (hit) {
        opts.anchorTaken.add(t.id)
        anchorByTask.set(t.id, hit)
      }
      continue
    }
    let resolved = null
    if (await gitOk(repo, ['rev-parse', '--verify', dv + '^{commit}'])) {
      resolved = (await git(repo, ['rev-parse', dv + '^{commit}'])).trim()
    }
    c.tagResolve.set(dv, resolved)
    if (resolved) {
      opts.anchorTaken.add(t.id)
      anchorByTask.set(t.id, resolved)
    }
  }

  const main = { name: mainName, remote: remoteRef, remoteCandidates: candidates, remoteAmbiguous, ahead: 0, behind: 0, unpushed: [] }
  if (remoteRef) {
    const prevRemote = c.remote
    if (!prevRemote || prevRemote.tip !== remoteTip || mainChanged) {
      const aheadHashes = lines(await git(repo, ['rev-list', remoteRef + '..' + mainName]))
      const behindHashes = lines(await git(repo, ['rev-list', mainName + '..' + remoteRef]))
      c.remote = {
        tip: remoteTip,
        ahead: aheadHashes.length,
        behind: behindHashes.length,
        unpushed: aheadHashes.map((h) => ({ hash: h.slice(0, 7), subject: c.subjectByHash.get(h) || '' })),
      }
    }
    main.ahead = c.remote.ahead
    main.behind = c.remote.behind
    main.unpushed = c.remote.unpushed
  }

  // Classification follows the 0.4.x git-monitor semantics: a branch is merged
  // when its tip is reachable from main (squash tree-equality included) or from
  // any other branch (merged_elsewhere); patch-equivalent (cherry) into main or
  // any branch also counts as landed. Only branches not merged into anything
  // stay "independent" — the sole rows the page shows.
  const branchEntries = refs.filter((r) => r.name !== mainName).map((r) => ({ r, e: c.refs.get(r.name) }))
  const reclassifyAll = mainChanged || changedNames.size > 0 || branchEntries.some(({ e }) => e.state === null)
  const perBranch = []
  for (const { r, e } of branchEntries) {
    if (reclassifyAll || e.state === null) {
      e.mergedInto = null
      if (mainSet.has(e.tip)) {
        e.state = 'merged'
        e.cherryMinus = new Set()
      } else {
        let into = null
        for (const other of branchEntries) {
          if (other.r.name !== r.name && other.e.set.has(e.tip)) { into = other.r.name; break }
        }
        const tipTree = (await gitOk(repo, ['rev-parse', e.tip + '^{tree}'])) ? (await git(repo, ['rev-parse', e.tip + '^{tree}'])).trim() : ''
        // Squash into another branch shows as tip-tree equality (cherry between
        // branches is unreliable: it prints nothing when the target already
        // contains all non-merge commits, which is not patch equivalence).
        let squashInto = null
        if (tipTree && branchEntries.length <= 12) {
          for (const other of branchEntries) {
            if (other.r.name === r.name) continue
            // Tree equality only signals a squash when neither tip is an
            // ancestor of the other: a merge commit's tree can coincidentally
            // equal the merged branch's tip tree.
            if (await gitOk(repo, ['merge-base', '--is-ancestor', other.e.tip, e.tip])) continue
            if (await gitOk(repo, ['merge-base', '--is-ancestor', e.tip, other.e.tip])) continue
            if (!other.e.tree) {
              other.e.tree = (await gitOk(repo, ['rev-parse', other.e.tip + '^{tree}'])) ? (await git(repo, ['rev-parse', other.e.tip + '^{tree}'])).trim() : ''
            }
            if (other.e.tree && other.e.tree === tipTree) { squashInto = other.r.name; break }
          }
        }
        if (tipTree && c.mainTrees.has(tipTree)) {
          e.state = 'merged'
          e.cherryMinus = new Set()
        } else if (into || squashInto) {
          e.state = 'merged_elsewhere'
          e.mergedInto = into || squashInto
          e.cherryMinus = new Set()
        } else {
          const ch = lines(await git(repo, ['cherry', mainName, r.name]))
          e.cherryMinus = new Set()
          for (const l of ch) {
            if (l.startsWith('-')) e.cherryMinus.add(l.split(' ')[1])
          }
          let landed = !ch.some((l) => l.startsWith('+'))
          let how = landed ? 'cherry' : null
          if (!landed) {
            // Squash/rebase with identical subjects: the content already sits
            // on main even though patch-ids differ (subject heuristic).
            const uniq = [...e.set].filter((h) => !mainSet.has(h))
            if (uniq.length && uniq.every((h) => mainSubjects.has(c.subjectByHash.get(h) || ''))) { landed = true; how = 'subject' }
          }
          e.state = landed ? (how === 'subject' ? 'merged' : 'patch_equivalent') : 'independent'
          if (landed) e.mergedInto = mainName
        }
      }
    }
    perBranch.push({ r, e })
  }

  const titleById = new Map()
  for (const t of tasks || []) if (t && t.id) titleById.set(t.id, String(t.title || ''))

  const branches = []
  const subjectHits = new Map()
  for (const { r, e } of perBranch) {
    const onBranch = new Set()
    for (const [tid, h] of anchorByTask) if (e.set.has(h) && !mainSet.has(h)) onBranch.add(tid)
    for (const h of e.set) {
      if (mainSet.has(h)) continue
      const m = T_RE.exec(c.subjectByHash.get(h) || '')
      if (m) {
        onBranch.add(m[0])
        if (!subjectHits.has(m[0])) subjectHits.set(m[0], { hash: h, branch: r.name })
      }
    }
    branches.push({ name: r.name, tip: e.tip.slice(0, 7), state: e.state, lastAt: new Date((c.commitTimeByHash.get(e.tip) || 0) * 1000).toISOString(), tasks: [...onBranch].sort().map((id) => ({ id, title: titleById.get(id) || '' })) })
  }
  branches.sort((a, b) => a.name.localeCompare(b.name))

  const union = new Set()
  for (const e of c.refs.values()) for (const h of e.set) union.add(h)
  const anchorValues = new Set(anchorByTask.values())
  const pool = [...union].filter((h) => !anchorValues.has(h) && !T_RE.test(c.subjectByHash.get(h) || ''))
    .map((h) => ({ hash: h, subject: c.subjectByHash.get(h) || '', ctime: c.commitTimeByHash.get(h) || 0 }))
    .sort((a, b) => a.ctime - b.ctime || a.hash.localeCompare(b.hash))

  // Linked worktrees are counted, not listed (old 0.4.x multi-repo parity).
  let worktrees = 0
  if (await gitOk(repo, ['worktree', 'list', '--porcelain'])) {
    worktrees = Math.max(0, lines(await git(repo, ['worktree', 'list', '--porcelain'])).filter((l) => l.startsWith('worktree ')).length - 1)
  }

  const baseline = remoteSet || mainSet
  const contentLanded = (h) => {
    if (baseline.has(h)) return true
    const tipOf = (name) => (c.refs.get(name) ? c.refs.get(name).tip : null)
    return perBranch.some(({ e }) => (e.state === 'patch_equivalent' || e.state === 'merged_elsewhere') && baseline.has(e.mergedInto ? tipOf(e.mergedInto) : e.tip))
  }

  return {
    rel,
    main,
    branches,
    anchorByTask,
    pool,
    contentLanded,
    mainSet,
    perBranch,
    remote: !!remoteSet,
    subjectOf: (h) => c.subjectByHash.get(h) || '',
    branchesOf: (h) => refs.filter((r) => c.refs.get(r.name).set.has(h)).map((r) => r.name),
    remoteHas: (h) => (remoteSet ? remoteSet.has(h) : null),
    inBaseline: (h) => baseline.has(h),
    worktrees,
    titleById,
    subjectHits,
  }
}

/**
 * Build the read-only branch overview. Returns { available, repos: [...], ... }
 * with top-level mirrors of the single repo when there is exactly one.
 * extra: { pendingVersions, matchWindow: { beforeHours, afterHours } }.
 */
export async function buildBranchOverview(dir, tasks, store, extra = {}) {
  const empty = {
    available: false,
    reason: 'NOT_A_REPOSITORY',
    computedAt: new Date().toISOString(),
    pendingVersions: [],
    repos: [],
    main: null,
    branches: [],
    unlandedTasks: [],
    commitWithoutTask: [],
    taskLinks: [],
    ambiguousGroups: [],
    unmatchedTaskIds: [],
  }
  const root = findRepoRoot(dir) || dir
  const discovered = discoverRepos(root)
  if (!discovered.length) return empty
  const opts = { anchorTaken: new Set() }
  const parts = []
  for (const r of discovered) {
    parts.push(await projectRepo(r.abs, r.rel, tasks, store, opts))
  }

  const win = (extra && extra.matchWindow) || {}
  const beforeMs = (Number.isFinite(win.beforeHours) ? win.beforeHours : 72) * 3600000
  const afterMs = (Number.isFinite(win.afterHours) ? win.afterHours : 24) * 3600000
  const claimed = new Set()
  const timeMatchByTask = new Map()
  const groupBy = new Map()
  const unmatchedTaskIds = []
  const doneNoAnchor = (tasks || [])
    .filter((t) => t && t.status === 'done' && !opts.anchorTaken.has(t.id))
    .sort((a, b) => Date.parse(a.doneAt || '') - Date.parse(b.doneAt || ''))
  for (const t of doneNoAnchor) {
    const at = Date.parse(t.doneAt || t.updatedAt || '')
    if (!Number.isFinite(at)) {
      unmatchedTaskIds.push(t.id)
      continue
    }
    let settled = false
    for (const p of parts) {
      // Landed (baseline) commits are never confirmation candidates: work that
      // already merged+pushed needs no confirmation.
      const cands = p.pool.filter((x) => {
        if (claimed.has(x.hash) || p.inBaseline(x.hash)) return false
        const ct = x.ctime * 1000
        return ct >= at - beforeMs && ct <= at + afterMs
      })
      if (cands.length === 1) {
        claimed.add(cands[0].hash)
        timeMatchByTask.set(t.id, { rel: p.rel, hash: cands[0].hash })
        settled = true
        break
      }
      if (cands.length > 1) {
        // Tasks sharing the same candidate set collapse into one group row.
        const sig = cands.map((x) => x.hash).join(',')
        if (!groupBy.has(sig)) {
          groupBy.set(sig, {
            rel: p.rel,
            candidates: cands.map((x) => ({ hash: x.hash.slice(0, 7), subject: x.subject })),
            tasks: [],
          })
        }
        groupBy.get(sig).tasks.push({ id: t.id, title: String(t.title || '') })
        settled = true
        break
      }
    }
    if (!settled) unmatchedTaskIds.push(t.id)
  }
  unmatchedTaskIds.sort()
  for (const g of groupBy.values()) g.tasks.sort((a, b) => a.id.localeCompare(b.id))
  const ambiguousOut = [...groupBy.values()].sort((a, b) => (a.tasks[0] ? a.tasks[0].id : '').localeCompare(b.tasks[0] ? b.tasks[0].id : ''))

  const reposOut = parts.map((p) => {
    const taskLinks = []
    for (const [tid, h] of p.anchorByTask) {
      taskLinks.push({ id: tid, title: p.titleById.get(tid) || '', commit: h.slice(0, 7), subject: p.subjectOf(h), basis: 'direct' })
    }
    for (const t of doneNoAnchor) {
      const m = timeMatchByTask.get(t.id)
      if (m && m.rel === p.rel) taskLinks.push({ id: t.id, title: String(t.title || ''), commit: m.hash.slice(0, 7), subject: p.subjectOf(m.hash), basis: 'time' })
    }
    taskLinks.sort((a, b) => a.id.localeCompare(b.id))
    const unlandedTasks = []
    for (const t of tasks || []) {
      if (!t || t.status !== 'done') continue
      const tm = timeMatchByTask.get(t.id)
      let h = p.anchorByTask.get(t.id) || (tm && tm.rel === p.rel ? tm.hash : null)
      // Subject-convention fallback: done tasks whose doneVersion is a
      // placeholder still count as unlanded when their T- id appears in an
      // independent branch's commit subjects (their work sits on a branch).
      if (!h) {
        const hit = p.subjectHits.get(t.id)
        if (hit) h = hit.hash
      }
      if (!h || p.contentLanded(h)) continue
      const onBranches = p.perBranch.filter(({ e }) => e.set.has(h)).map(({ r }) => r.name)
      if (!onBranches.length && p.mainSet.has(h) && p.remote && p.remoteHas(h) === false) onBranches.push('main·未推送')
      unlandedTasks.push({ id: t.id, title: String(t.title || ''), commit: h.slice(0, 7), onBranches: onBranches.sort() })
      const ui = unmatchedTaskIds.indexOf(t.id)
      if (ui >= 0) unmatchedTaskIds.splice(ui, 1)
    }
    unlandedTasks.sort((a, b) => a.id.localeCompare(b.id))
    // Landed records (merged into main AND pushed, i.e. in the baseline set)
    // are never shown; only not-landed commits stay in the unmapped pool.
    const commitWithoutTask = p.pool.filter((x) => !claimed.has(x.hash) && !p.inBaseline(x.hash)).map((x) => {
      const mm = /M-\d{4,}/.exec(x.subject)
      return { hash: x.hash.slice(0, 7), subject: x.subject, milestone: mm ? mm[0] : null, branches: p.branchesOf(x.hash).sort() }
    })
    commitWithoutTask.sort((a, b) => a.hash.localeCompare(b.hash))
    return {
      path: p.rel === '' ? '.' : p.rel,
      name: p.rel === '' ? 'main' : p.rel,
      worktrees: p.worktrees,
      main: p.main,
      branches: p.branches,
      unlandedTasks,
      taskLinks,
      ambiguousGroups: ambiguousOut.filter((g) => g.rel === p.rel),
      commitWithoutTask,
    }
  })

  const out = {
    available: true,
    reason: null,
    computedAt: new Date().toISOString(),
    pendingVersions: (extra && Array.isArray(extra.pendingVersions) ? extra.pendingVersions : []).slice(),
    repos: reposOut,
    ambiguousGroups: ambiguousOut,
    unmatchedTaskIds,
    main: null,
    branches: [],
    unlandedTasks: [],
    commitWithoutTask: [],
    taskLinks: [],
  }
  if (reposOut.length === 1) {
    const one = reposOut[0]
    out.main = one.main
    out.branches = one.branches
    out.unlandedTasks = one.unlandedTasks
    out.taskLinks = one.taskLinks
    out.commitWithoutTask = one.commitWithoutTask
  }
  return out
}