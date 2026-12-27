/**
 * Refresh the charts-demo snapshot from a live detail server (default port 41739).
 * The demo page is same-origin-free (static server), so it reads this snapshot
 * instead of calling the API directly (the detail server enforces same-origin).
 * Usage: node tools/refresh-charts-demo-snapshot.mjs [projectId] [port]
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const projectId = process.argv[2] || 'prj_e01c4bd95801eeaef4791479'
const port = process.argv[3] || '41739'
const base = `http://127.0.0.1:${port}`

const progressRes = await fetch(`${base}/api/progress?id=${encodeURIComponent(projectId)}`)
if (!progressRes.ok) throw new Error(`progress API ${progressRes.status}`)
const progress = await progressRes.json()

const structureRes = await fetch(`${base}/api/structure?id=${encodeURIComponent(projectId)}&target=overview`)
if (!structureRes.ok) throw new Error(`structure API ${structureRes.status}`)
const structure = await structureRes.json()

const taskFields = ['id', 'title', 'status', 'group', 'holder', 'milestoneCode', 'milestoneName', 'stageName', 'priority', 'createdAt', 'updatedAt', 'doneAt', 'lastActivityAt', 'stale', 'reason', 'reviewOn', 'reviewOverdue', 'waitingOn']
const pick = (obj, fields) => Object.fromEntries(fields.filter((f) => obj[f] !== undefined).map((f) => [f, obj[f]]))

// The progress API's tasks carry no createdAt; the structure projection does.
// Merge it per id so burn-up "committed" and milestone scope lines are real data.
const createdAtById = new Map((structure.tasks || []).map((t) => [t.id, t.createdAt]))

const snapshot = {
  fetchedAt: new Date().toISOString(),
  project: progress.project,
  progress: {
    project: progress.project,
    counts: progress.counts,
    summary: progress.summary,
    milestones: (progress.milestones || []).map((m) => ({
      code: m.code, name: m.name, status: m.status, effectiveStatus: m.effectiveStatus,
      awaitingAcceptance: m.awaitingAcceptance, progress: m.progress, order: m.order,
      createdAt: m.createdAt, updatedAt: m.updatedAt,
    })),
    tasks: (progress.tasks || []).map((t) => {
      const row = pick(t, taskFields)
      if (row.createdAt === undefined) {
        const merged = createdAtById.get(t.id)
        if (merged !== undefined) row.createdAt = merged
      }
      return row
    }),
    awaitingDecision: progress.awaitingDecision || [],
  },
  structure: {
    milestones: (structure.milestones || []).map((m) => ({
      code: m.code, name: m.name, displayStatus: m.displayStatus, progress: m.progress,
      stages: (m.stages || []).map((s) => ({ code: s.code, name: s.name, displayStatus: s.displayStatus, progress: s.progress })),
    })),
  },
}

const dir = path.join(process.cwd(), 'docs', 'prototype', 'charts-demo')
const out = path.join(dir, 'snapshot.json')
await writeFile(out, JSON.stringify(snapshot))
// Embed the snapshot into index.html so the demo renders with zero network fetches
// (embedded viewers, file:// opens and CSP contexts all block cross-file fetches).
const htmlPath = path.join(dir, 'index.html')
const begin = '/*__SNAPSHOT_BEGIN__*/'
const end = '/*__SNAPSHOT_END__*/'
const html = await readFile(htmlPath, 'utf8')
const b = html.indexOf(begin)
const e = html.indexOf(end)
if (b !== -1 && e > b) {
  await writeFile(htmlPath, html.slice(0, b + begin.length) + JSON.stringify(snapshot) + html.slice(e))
  console.log('snapshot embedded into index.html')
}
console.log('snapshot written:', out, '· tasks', snapshot.progress.tasks.length, '· milestones', snapshot.progress.milestones.length)