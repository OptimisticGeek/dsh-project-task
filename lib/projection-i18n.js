/**
 * Copy-layer localization for the read-only page projections. The zh strings
 * stay the source of truth; an en request receives English chrome labels for
 * the same projection fields (status, org status, progress group, history
 * action, conclusion narrative). Task data is never translated.
 */
export function pickLang(acceptLanguage) {
  const first = String(acceptLanguage || '').split(',')[0].trim()
  return /^en/i.test(first || 'zh') ? 'en' : 'zh'
}

export function isEn(lang) {
  return lang === 'en'
}

export const STATUS_TEXT_EN = {
  open: 'Not started',
  doing: 'In progress',
  blocked: 'Blocked',
  done: 'Done',
  cancelled: 'Cancelled',
  partial: 'Partially complete',
}

export const ORG_STATUS_TEXT_EN = {
  active: 'In progress',
  pending: 'Pending',
  done: 'Done',
  archived: 'Archived',
  skipped: 'Skipped',
  blocked_by_upstream: 'Upstream unfinished',
}

export const GROUP_TEXT_EN = {
  doing: 'In progress',
  open: 'Ready',
  blocked: 'Blocked',
  done: 'Done',
  cancelled: 'Cancelled',
}

export const HISTORY_TEXT_EN = {
  create: 'Created task',
  start: 'Started working',
  update: 'Updated task info',
  done: 'Completed task',
  block: 'Marked blocked',
  unblock: 'Unblocked',
  release: 'Released task',
  claim: 'Claimed task',
  reopen: 'Reopened',
  archive: 'Archived task',
  unarchive: 'Unarchived',
  delete: 'Deleted task',
  context_progress: 'Updated progress',
  context_decision: 'Recorded decision',
  context_loop: 'Recorded open loop',
  context_loop_close: 'Closed open loop',
  dep_add: 'Added dependency',
  dep_remove: 'Removed dependency',
  res_add: 'Registered resource',
  res_approve: 'Approved resource',
  res_supersede: 'Resource superseded',
  pre_add: 'Registered precondition',
  pre_remove: 'Removed precondition',
  pre_confirm: 'Confirmed precondition',
  cause_add: 'Registered cause',
  cause_remove: 'Removed cause',
  sync_parents: 'Synced parent summary',
  backfill: 'Backfilled completion',
  archive_batch: 'Batch archived',
  reclaim_stale: 'Auto-reclaimed stale claim',
  takeover: 'Taken over across sessions',
}
