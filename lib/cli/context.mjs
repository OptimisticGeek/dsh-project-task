/**
 * Resolve the pieces every `ptask` command needs: project root, actor and
 * effective config.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { configFor, normalizeConfig, readProjectConfigSync } from '../config.js'
import { resolveProjectRootFromCwd } from '../project.js'
import { resolveActor as resolveActorInfo, resolveSession } from '../actor.js'
import { configuredUsernames, projectExists } from '../database.js'
import { isFileLedger } from '../ledger/file-ledger.js'
import { fail } from '../model.js'
import { one } from './args.mjs'

/** Commands that are allowed to create a fresh store. */
const BOOTSTRAP = new Set(['init', 'migrate', 'doctor', 'index'])

/**
 * When `--root` is explicit, a missing store means a typo, not a new project.
 * Without this guard `task create --root /tmp/typo` silently created a whole
 * second board in a throwaway directory — the original mistake went unnoticed
 * until someone read the JSON.
 */
function assertExplicitProject(root, config, command) {
  if (BOOTSTRAP.has(command)) return
  const storeFile = path.resolve(root, config.store.path)
  if (projectExists(root) || existsSync(storeFile) || isFileLedger(root)) return
  fail(
    'NO_PROJECT',
    `--project/--root 指向的目录没有任务库：${root}\n` +
      `  期望：docs/ptask 文件账本（由 ptask-migrate init 初始化或 ptask-migrate files 迁移）\n` +
      `  路径写错请修正 --root/--project；新项目请先运行：ptask-migrate --root ${root} init`,
  )
}

export function resolveRoot(flags) {
  const explicit = flags.project !== undefined ? flags.project : flags.root
  if (explicit !== undefined && explicit !== true) return path.resolve(String(one(explicit)))
  if (process.env.PTASK_ROOT || process.env.ptask_ROOT) return path.resolve(process.env.PTASK_ROOT || process.env.ptask_ROOT)
  return resolveProjectRootFromCwd(process.cwd())
}

export function resolveActor(flags, root) {
  // Identity belongs to the target ledger, never to the caller's checkout.
  // Running from a different repository (or any arbitrary tool directory) must
  // not change the actor, creator or holder of this project's tasks.
  const identityDir = root
  let usernames = { globalUsername: '', projectUsername: '', effectiveUsername: '', source: '' }
  try { usernames = configuredUsernames(root) } catch { /* identity lookup must not block project resolution */ }
  return resolveActorInfo({
    by: one(flags.actor !== undefined ? flags.actor : flags.by),
    root,
    cwd: identityDir,
    env: process.env,
    preferredPerson: usernames.effectiveUsername,
    preferredSource: usernames.source === 'project' ? 'project-username' : usernames.source === 'global' ? 'global-username' : '',
  })
}

/** Best-effort hint for diagnostics; the actor is never derived from it. */
export function toolHint() {
  if (process.env.DSH_SESSION_ID || process.env.DSH_HOME) return 'dsh'
  const keys = Object.keys(process.env)
  if (keys.some((key) => key.startsWith('WORKBUDDY'))) return 'workbuddy'
  if (keys.some((key) => key.startsWith('ZCODE'))) return 'zcode'
  if (keys.some((key) => key.startsWith('CODEX'))) return 'codex'
  return 'cli'
}

function loadConfig(root, flags) {
  const file = one(flags.config)
  if (file && file !== true) {
    const target = path.resolve(root, String(file))
    let parsed
    try {
      parsed = JSON.parse(readFileSync(target, 'utf8'))
    } catch (error) {
      fail('PARSE_ERROR', `配置文件读取失败：${target}：${error.message}`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('PARSE_ERROR', `配置文件读取失败：${target}：必须是对象`)
    }
    return { raw: parsed, config: normalizeConfig(parsed) }
  }
  return { raw: readProjectConfigSync(root), config: configFor(root, {}) }
}

export function resolveConfig(root, flags) {
  return loadConfig(root, flags).config
}

export function makeContext(flags, command) {
  const root = resolveRoot(flags)
  const { raw: rawConfig, config } = loadConfig(root, flags)
  const explicitRoot = Boolean(flags.project || flags.root) || Boolean(process.env.PTASK_ROOT || process.env.ptask_ROOT)
  if (explicitRoot) assertExplicitProject(root, config, command)
  const info = resolveActor(flags, root)
  return {
    root,
    actor: info.actor,
    actorInfo: info,
    // Human identity for person fields (createdBy/holder/doneBy/archivedBy);
    // `actor` stays the tool-facing identity recorded in history.
    person: info.person,
    // Session identity (PTASK_SESSION > DSH_SESSION_ID) used for claim guards,
    // provenance and display; null when neither is set (UI/host/plain terminal).
    session: resolveSession(process.env),
    rawConfig,
    config,
    cwd: process.cwd(),
    tool: toolHint(),
  }
}
