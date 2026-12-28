/**
 * T-0323: documentation ↔ CLI contract.
 *
 * The prompt/skill/CLI trio had drifted (unblock/reopen, goal, priority were
 * all documented differently than they behaved). Responsibility boundaries:
 * CLI schema/help owns syntax, the skill owns the operating paradigm, the
 * task-mode prompt keeps only DSH-specific rules and points at the skill.
 *
 * This test enforces the syntax side: every `ptask ...` example in the skill
 * references must name a command the router knows, and every flag it uses must
 * exist on that command's schema action (strict for the high-frequency task
 * short verbs, command-wide union for ambiguous usages). Real drift caught
 * while writing it: res add documented --name/--path the CLI never read,
 * cause add/remove documented --cause instead of --type/--ref, timeline was
 * missing --scope/--q, list was missing --full, admin backup-export/import
 * were absent from the schema.
 *
 * Flag-level checks for worktree/policy/progress/superagent (custom help
 * handlers outside the schema registry) are a documented follow-up; their
 * verb-level routing is enforced by cli-command-contract.test.mjs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { GLOBAL_FLAGS, TASK_SHORT, schemaJson } from '../lib/cli/schema.mjs'

const REFS_DIR = fileURLToPath(new URL('../skill/project-task-board/references/', import.meta.url))
const SCHEMA = schemaJson(null)
const GLOBAL_FLAG_NAMES = new Set(GLOBAL_FLAGS.map((flag) => flag.name.replace(/^--/, '')))

/**
 * Legacy top-level aliases outside the schema registry (verb-level routing is
 * covered by cli-command-contract.test.mjs). R2 moved worktree/policy/
 * progress/superagent INTO the schema registry, so they now get full
 * flag-level validation like every other command.
 */
const CUSTOM_HELP_COMMANDS = new Set(['next', 'continue', 'claim', 'unclaim', 'sessions'])

const DOC_FILES = [
  'cli.md',
  'branch-hygiene.md',
  'protocol.md',
  'tools.md',
  'governance.md',
  'detail.md',
  'versioning.md',
  'admin.md',
  'superagent.md',
  'blocking.md',
  'delegation.md',
]

function commandEntry(name) {
  return SCHEMA.commands.find((command) => command.name === name) || null
}

/** Allowed flag names for one occurrence: strict action, or command-wide union. */
function allowedFlags(entry, actionName) {
  const allowed = new Set(GLOBAL_FLAG_NAMES)
  const actions = actionName
    ? entry.actions.filter((action) => action.name === actionName)
    : entry.actions
  for (const action of actions) {
    for (const flag of action.flags || []) allowed.add(String(flag.name).replace(/^--/, ''))
  }
  return allowed
}

/** Every `ptask ...` example in a markdown doc (inline code + code-block lines). */
function ptaskOccurrences(text) {
  const found = []
  for (const line of text.split('\n')) {
    // Lines documenting REMOVED commands mention them on purpose (`ptask tag`).
    if (line.includes('移除')) continue
    for (const match of line.matchAll(/`ptask\s+([^`\n]+)`/g)) found.push(match[1])
    const trimmed = line.trim()
    if (trimmed.startsWith('ptask ')) found.push(trimmed.slice('ptask '.length))
  }
  return found
}

function flagNames(fragment) {
  return [...fragment.matchAll(/--([a-z][a-z0-9-]*)/g)].map((match) => match[1])
}

test('skill doc examples only use commands and flags the CLI schema knows', () => {
  const problems = []
  let occurrences = 0
  for (const file of DOC_FILES) {
    const text = readFileSync(path.join(REFS_DIR, file), 'utf8')
    for (const occurrence of ptaskOccurrences(text)) {
      const tokens = occurrence.split(/\s+/)
      const command = tokens[0]
      // Placeholders like `ptask <命令> ...` and option-only invocations.
      if (!/^[a-z][a-z0-9-]*$/.test(command)) continue
      if (command === 'help' || command === 'schema') continue
      occurrences += 1
      const label = `${file}: ptask ${occurrence.slice(0, 70)}`

      // 1. The command must be routable at all.
      const entry = commandEntry(command)
      const isShortVerb = TASK_SHORT.has(command)
      const isSpecial = CUSTOM_HELP_COMMANDS.has(command)
      if (!entry && !isShortVerb && !isSpecial) {
        problems.push(`${label} — unknown command`)
        continue
      }
      // Custom-help commands: verb-level routing is covered elsewhere; flag
      // names are not schema-validated (documented follow-up).
      if (isSpecial) continue

      // 2. Flags must exist on the resolved action.
      if (isShortVerb) {
        const allowed = allowedFlags(commandEntry('task'), TASK_SHORT.get(command))
        for (const flag of flagNames(occurrence)) {
          if (!allowed.has(flag)) problems.push(`${label} — task ${TASK_SHORT.get(command)} has no --${flag}`)
        }
        continue
      }
      const rest = tokens.slice(1)
      const positional = rest.find((token) => !token.startsWith('--') && !token.startsWith('<') && !token.startsWith('['))
      const actionName = positional && entry.actions.some((action) => action.name === positional) ? positional : null
      const allowed = allowedFlags(entry, actionName)
      for (const flag of flagNames(occurrence)) {
        if (!allowed.has(flag)) problems.push(`${label} — ${command}${actionName ? ` ${actionName}` : ''} has no --${flag}`)
      }
    }
  }
  // Coverage sanity: the docs really do reference a meaningful command surface.
  assert.ok(occurrences >= 60, `expected broad coverage, parsed ${occurrences} occurrences`)
  assert.deepEqual(problems, [], `doc↔CLI drift found:\n${problems.join('\n')}`)
})

test('schema advertises the commands the docs rely on (spot checks)', () => {
  const admin = commandEntry('admin')
  for (const action of ['backup-export', 'backup-import', 'history-prune', 'import-file', 'export']) {
    assert.ok(admin.actions.some((entry) => entry.name === action), `schema admin has ${action}`)
  }
  const task = commandEntry('task')
  const done = task.actions.find((entry) => entry.name === 'done')
  for (const flag of ['--evidence', '--version', '--allow-empty-evidence', '--awaiting-merge-owner', '--merge-due']) {
    assert.ok(done.flags.some((entry) => entry.name === flag), `schema done documents ${flag}`)
  }
  const timeline = commandEntry('timeline').actions.find((entry) => entry.name === '(default)')
  const timelineFlags = new Set(timeline.flags.map((flag) => flag.name))
  assert.ok(timelineFlags.has('--scope') && timelineFlags.has('--q'), 'schema timeline documents --scope/--q')
  const list = task.actions.find((entry) => entry.name === 'list')
  assert.ok(list.flags.some((flag) => flag.name === '--full'), 'schema list documents --full')
  assert.ok(Array.isArray(SCHEMA.topLevelTaskVerbs) && SCHEMA.topLevelTaskVerbs.includes('unblock'), 'schema exposes top-level verbs')
  // R2: the four DSH-adjacent commands are schema registry entries now.
  const worktree = commandEntry('worktree')
  assert.ok(worktree, 'schema has worktree')
  const record = worktree.actions.find((entry) => entry.name === 'record')
  const recordFlags = new Set(record.flags.map((flag) => flag.name))
  for (const flag of ['--branch', '--path', '--base']) assert.ok(recordFlags.has(flag), `worktree record documents ${flag}`)
  const merged = worktree.actions.find((entry) => entry.name === 'mark-merged')
  const mergedFlags = new Set(merged.flags.map((flag) => flag.name))
  for (const flag of ['--into', '--commit']) assert.ok(mergedFlags.has(flag), `worktree mark-merged documents ${flag}`)
  assert.ok(worktree.actions.some((entry) => entry.name === 'audit'), 'worktree has audit')
  const policy = commandEntry('policy')
  assert.ok(policy && ['show', 'profiles', 'set', 'define', 'remove'].every((name) => policy.actions.some((entry) => entry.name === name)), 'policy documents all five actions')
  const progress = commandEntry('progress')
  assert.ok(progress && progress.actions.some((entry) => entry.name === 'link'), 'progress documents link')
  const superagent = commandEntry('superagent')
  assert.ok(superagent && ['status', 'dispatch', 'start', 'report', 'collect', 'fallback', 'conflict'].every((name) => superagent.actions.some((entry) => entry.name === name)), 'superagent documents all seven actions')
})
