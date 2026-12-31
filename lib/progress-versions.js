/**
 * Progress-page projection for version documents and release readiness.
 *
 * Version documents are milestone-level: each milestone writes
 * `docs/versions/<version>_M-xxxx.md`, and `<version>.md` is the compiled or
 * hand-finalized version notes. Pure data shaping lives here so tests can
 * exercise it without the service layer: `releaseCheckOf` computes the release
 * checklist from derived version counters plus whether version notes exist;
 * `projectVersionDocs` turns raw `readVersionDocs` output into the page shape
 * (bounded content, milestone lookup, no absolute paths); `enrichVersion`
 * combines both for one version and never throws to the page
 * (unreadable/broken documents degrade to empty docs).
 */
import { isDraftNotesContent, readVersionDocs } from './version-notes.js'

/** Per-document content cap in the API payload (characters, UTF-16 units). */
export const VERSION_DOC_CONTENT_MAX = 20000

function toCount(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
}

function safeRelativeDir(value) {
  if (typeof value !== 'string') return ''
  const clean = value.trim().replace(/\\/g, '/')
  if (!clean) return ''
  if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return ''
  if (clean.split('/').includes('..')) return ''
  return clean
}

/** Clip one document to the payload limit on a character boundary. */
export function clipVersionContent(content, max = VERSION_DOC_CONTENT_MAX) {
  const value = typeof content === 'string' ? content : ''
  const limit = toCount(max) || VERSION_DOC_CONTENT_MAX
  if (value.length <= limit) return { content: value, truncated: false }
  let cut = limit
  const last = value.charCodeAt(cut - 1)
  // Never split a surrogate pair at the cut.
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1
  return { content: value.slice(0, cut), truncated: true }
}

/** True when notes content carries the auto-draft banner or machine marker. */
function contentLooksLikeDraft(content) {
  return isDraftNotesContent(content)
}

/** Raw (readVersionDocs-shaped) empty result, also used when a read fails. */
export function emptyRawVersionDocs(code = '') {
  return {
    code: typeof code === 'string' ? code : '',
    notes: { exists: false, fileName: code ? `${code}.md` : '', title: '', content: '', updatedAt: null, draft: false },
    milestoneDocs: [],
    archived: { exists: false, dir: '', archivedAt: null, milestoneDocs: [] },
  }
}

/** Projected (page-facing) empty docs. */
export function emptyVersionDocs(code = '') {
  return {
    notes: {
      exists: false,
      fileName: code ? `${code}.md` : '',
      title: '',
      content: '',
      updatedAt: null,
      truncated: false,
      draft: false,
    },
    milestoneDocs: [],
    archived: { exists: false, dir: '', archivedAt: null, milestoneDocs: [] },
  }
}

/** True when the version notes document exists and has non-whitespace content. */
export function notesPresentOf(rawDocs) {
  const notes = rawDocs && typeof rawDocs === 'object' ? rawDocs.notes : null
  return Boolean(notes && notes.exists === true && typeof notes.content === 'string' && notes.content.trim())
}

/**
 * True when the version notes are still an auto-generated mechanical draft:
 * the raw notes carry `draft: true`, or (defensively, even when the field is
 * absent) the content contains the machine marker or the visible draft
 * label/banner. Human-finalized notes never carry either signature.
 */
export function notesDraftOf(rawDocs) {
  const notes = rawDocs && typeof rawDocs === 'object' ? rawDocs.notes : null
  if (!notes || typeof notes !== 'object') return false
  if (notes.draft === true) return true
  return contentLooksLikeDraft(notes.content)
}

/**
 * Release readiness checklist for one version:
 * ready = all tasks done && nothing awaiting acceptance && all milestones
 * accepted && version notes present, non-empty and finalized (not an auto
 * draft). `reasons` carries short plain-language gaps (empty when ready).
 */
export function releaseCheckOf(version, notesPresent = false, notesDraft = false) {
  const source = version && typeof version === 'object' ? version : {}
  const progress = source.progress && typeof source.progress === 'object' ? source.progress : {}
  const total = toCount(progress.total)
  const done = toCount(progress.done)
  const milestoneCount = toCount(source.milestoneCount)
  const doneMilestoneCount = Math.min(toCount(source.doneMilestoneCount), milestoneCount)
  const awaitingCount = toCount(source.awaitingAcceptanceCount)
  const tasksCleared = total > 0 && done === total
  const milestonesAccepted = milestoneCount > 0 && doneMilestoneCount === milestoneCount
  const awaitingAcceptance = awaitingCount > 0
  const notesReady = notesPresent === true && notesDraft !== true
  const reasons = []
  if (!tasksCleared) {
    reasons.push(total === 0 ? '版本下还没有任务' : `任务尚未全部完成（${done}/${total}）`)
  }
  if (!milestonesAccepted) {
    if (milestoneCount === 0) reasons.push('版本下还没有里程碑')
    else reasons.push(`还有 ${Math.max(milestoneCount - doneMilestoneCount, awaitingCount)} 个里程碑待验收`)
  } else if (awaitingAcceptance) {
    reasons.push(`还有 ${awaitingCount} 个里程碑待验收`)
  }
  if (!notesReady) {
    reasons.push(notesPresent === true && notesDraft === true
      ? '版本说明还是机械草稿，尚未定稿'
      : '版本说明尚未填写')
  }
  const ready = tasksCleared && !awaitingAcceptance && milestonesAccepted && notesReady
  return { ready, tasksCleared, milestonesAccepted, awaitingAcceptance, notesPresent: notesReady, reasons }
}

/** Display label of a milestone entry: accepts `label` or `milestoneLabel`. */
function milestoneLabelOf(milestone) {
  if (!milestone || typeof milestone !== 'object') return null
  if (typeof milestone.label === 'string' && milestone.label.trim()) return milestone.label
  if (typeof milestone.milestoneLabel === 'string' && milestone.milestoneLabel.trim()) return milestone.milestoneLabel
  return null
}

/**
 * Turn raw `readVersionDocs` output into the page shape. Pure and defensive:
 * missing/malformed input yields empty structures; milestone documents (active
 * and archived) are matched by `milestoneCode` against the passed decorated
 * milestones (code/name/label|milestoneLabel/status); content is bounded to
 * VERSION_DOC_CONTENT_MAX chars with a `truncated` flag; archived.dir is a safe
 * root-relative path (never absolute).
 */
export function projectVersionDocs(rawDocs, milestones = []) {
  const raw = rawDocs && typeof rawDocs === 'object' ? rawDocs : {}
  const milestoneIndex = new Map()
  for (const milestone of Array.isArray(milestones) ? milestones : []) {
    if (!milestone || typeof milestone !== 'object') continue
    if (typeof milestone.code === 'string' && milestone.code && !milestoneIndex.has(milestone.code)) {
      milestoneIndex.set(milestone.code, milestone)
    }
  }
  const notesRaw = raw.notes && typeof raw.notes === 'object' ? raw.notes : {}
  const notesExists = notesRaw.exists === true
  const notesClip = clipVersionContent(notesRaw.content)
  const notesDraft = notesExists && (notesRaw.draft === true || contentLooksLikeDraft(notesRaw.content))
  const notes = {
    exists: notesExists,
    fileName: typeof notesRaw.fileName === 'string' ? notesRaw.fileName : '',
    title: typeof notesRaw.title === 'string' ? notesRaw.title : '',
    content: notesExists ? notesClip.content : '',
    updatedAt: typeof notesRaw.updatedAt === 'string' ? notesRaw.updatedAt : null,
    truncated: notesExists ? notesClip.truncated : false,
    draft: notesDraft,
  }

  const projectMilestoneDoc = (item, archived) => {
    const source = item && typeof item === 'object' ? item : {}
    const milestoneCode = typeof source.milestoneCode === 'string' ? source.milestoneCode : ''
    const milestone = milestoneIndex.get(milestoneCode) || null
    const clip = clipVersionContent(source.content)
    const projected = {
      milestoneCode,
      fileName: typeof source.fileName === 'string' ? source.fileName : '',
      title: typeof source.title === 'string' && source.title.trim() ? source.title : milestoneCode,
      content: clip.content,
      updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
      truncated: clip.truncated,
      milestoneFound: Boolean(milestone),
      milestoneName: milestone ? String(milestone.name || '') : null,
      milestoneLabel: milestoneLabelOf(milestone),
      milestoneStatus: milestone && typeof milestone.status === 'string' && milestone.status ? milestone.status : null,
    }
    if (archived) {
      projected.archivedAt = typeof source.archivedAt === 'string' ? source.archivedAt : null
    }
    return projected
  }

  const milestoneDocs = (Array.isArray(raw.milestoneDocs) ? raw.milestoneDocs : [])
    .filter((item) => item && typeof item === 'object')
    .map((item) => projectMilestoneDoc(item, false))
  const archivedRaw = raw.archived && typeof raw.archived === 'object' ? raw.archived : {}
  const archived = {
    exists: archivedRaw.exists === true,
    dir: safeRelativeDir(archivedRaw.dir),
    archivedAt: typeof archivedRaw.archivedAt === 'string' ? archivedRaw.archivedAt : null,
    milestoneDocs: (Array.isArray(archivedRaw.milestoneDocs) ? archivedRaw.milestoneDocs : [])
      .filter((item) => item && typeof item === 'object')
      .map((item) => projectMilestoneDoc(item, true)),
  }
  return { notes, milestoneDocs, archived }
}

/**
 * Enrich one progress-page version with `docs` and `releaseCheck`. Reads the
 * version documents from disk (failures degrade to empty docs — a broken
 * document never breaks the page) and keeps every existing version field.
 * `context.milestones` is the decorated milestone list used to resolve
 * milestone documents; `context.boardTasks` is accepted for backwards
 * compatibility and ignored (documents attach to milestones, not tasks).
 */
export function enrichVersion(version, context = {}) {
  const source = version && typeof version === 'object' ? version : {}
  const { root, config, milestones = [] } = context && typeof context === 'object' ? context : {}
  const code = typeof source.code === 'string' ? source.code : ''
  let rawDocs = null
  if (root && code) {
    try {
      rawDocs = readVersionDocs(root, config, code)
    } catch {
      rawDocs = null
    }
  }
  const notesPresent = rawDocs ? notesPresentOf(rawDocs) : false
  const notesDraft = rawDocs ? notesDraftOf(rawDocs) : false
  const docs = rawDocs ? projectVersionDocs(rawDocs, milestones) : emptyVersionDocs(code)
  return {
    ...source,
    releaseCheck: releaseCheckOf(source, notesPresent, notesDraft),
    docs,
  }
}

/** Enrich a list of versions; non-array input yields an empty list. */
export function enrichVersions(versions, context = {}) {
  return (Array.isArray(versions) ? versions : []).map((version) => enrichVersion(version, context))
}
