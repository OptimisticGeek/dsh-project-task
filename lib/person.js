/**
 * Human identity helpers. Assignee names are case-insensitive everywhere:
 * "optimisticGeek" and "OptimisticGeek" identify the same person. Storage and
 * display use one preferred casing per identity; comparisons use personKey().
 * The canonical spelling order is: configured username (plugin settings),
 * then the most frequent existing task spelling, then the git author spelling,
 * then the input — so every surface (whoami, board, filters, statistics)
 * reports one name per person.
 */
export const PERSON_FIELDS = Object.freeze(['holder', 'createdBy', 'claimedBy', 'doneBy', 'releasedBy', 'archivedBy'])
const SYSTEM_PEOPLE = new Set(['auto', 'system'])

/** Canonical comparison key; empty means unassigned. */
export function personKey(value) {
  return String(value == null ? '' : value).trim().toLowerCase()
}

/** True when both non-empty names identify the same person, ignoring case and surrounding space. */
export function samePerson(left, right) {
  const key = personKey(left)
  return Boolean(key) && key === personKey(right)
}

/** Keep task data that is not a person (for example archivedBy: "auto") intact. */
export function isSystemPerson(value) {
  return SYSTEM_PEOPLE.has(personKey(value))
}

/**
 * Choose one preferred display/storage casing per case-insensitive identity.
 * Explicit `prefer` names win (used by repair, by getPeople for the active
 * person, and by the service layer for the configured username); otherwise the
 * most frequent existing task spelling wins, then the supplied
 * candidate/authors order. Unknown names keep their trimmed input.
 */
export function preferredPersonNames({ tasks = [], candidates = [], prefer = [] } = {}) {
  const counts = new Map()
  const note = (raw) => {
    const name = String(raw == null ? '' : raw).trim()
    const key = personKey(name)
    if (!key || isSystemPerson(name)) return
    if (!counts.has(key)) counts.set(key, new Map())
    const variants = counts.get(key)
    variants.set(name, (variants.get(name) || 0) + 1)
  }
  for (const task of tasks) {
    if (!task || typeof task !== 'object') continue
    for (const field of PERSON_FIELDS) note(task[field])
  }
  const preferred = new Map()
  for (const raw of prefer) {
    const name = String(raw == null ? '' : raw).trim()
    const key = personKey(name)
    if (key) preferred.set(key, name)
  }
  for (const [key, variants] of counts) {
    if (preferred.has(key)) continue
    let best = null
    for (const [name, count] of variants) {
      if (!best || count > best.count) best = { name, count }
    }
    preferred.set(key, best.name)
  }
  for (const raw of candidates) {
    const name = String(raw == null ? '' : raw).trim()
    const key = personKey(name)
    if (key && !preferred.has(key)) preferred.set(key, name)
  }
  return preferred
}

/** Resolve a name to its preferred casing; empty remains empty and unknown input is only trimmed. */
export function canonicalPersonName(value, preferred) {
  const name = String(value == null ? '' : value).trim()
  const key = personKey(name)
  if (!key) return ''
  return (preferred && preferred.get(key)) || name
}

/** Mutate person fields on a task copy using the supplied canonical map. */
export function normalizeTaskPeople(task, preferred) {
  if (!task || typeof task !== 'object') return task
  for (const field of PERSON_FIELDS) {
    if (typeof task[field] !== 'string' || !task[field].trim()) continue
    if (isSystemPerson(task[field])) continue
    task[field] = canonicalPersonName(task[field], preferred)
  }
  return task
}

/** Normalize a list of tasks (copies supplied by the caller) for display. */
export function normalizeTasksPeople(tasks, preferred) {
  for (const task of tasks || []) normalizeTaskPeople(task, preferred)
  return tasks
}
