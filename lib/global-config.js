/**
 * Machine-local detail registry for ptask.
 *
 * The only global file is `~/.config/ptask/config.json` on every platform.
 * It is an index: project identifier, display name, canonical root and task
 * board location. Task bodies and credentials never belong here.
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TodoError } from './model.js'
import { sleep, writeAtomic } from './fs-store.js'
import { acquireLock as unifiedAcquireLock, LockError } from './lock.js'
import { projectKey, projectRecordByKey } from './database.js'

export const DEFAULT_DETAIL_PORT = 41739
export const GLOBAL_CONFIG_VERSION = 1
export const LOCAL_IDENTITY_PATH = path.join('docs', 'ptask', '.local-project.json')
export const GIT_IDENTITY_PATH = path.join('.git', 'ptask-detail.json')

const PROJECT_ID_RE = /^prj_[0-9a-f]{24}$/
const LOCK_WAIT_MS = 15_000
const LOCK_STALE_MS = 60_000
const LOCK_RETRY_MS = 25

class RegistryCorruptError extends Error {}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function homeDir() {
  return os.homedir()
}

export function globalConfigPath(home = homeDir()) {
  return path.join(home, '.config', 'ptask', 'config.json')
}

export function defaultRegistry() {
  return { version: GLOBAL_CONFIG_VERSION, port: DEFAULT_DETAIL_PORT, projects: {} }
}

export function parseDetailPort(value, label = '端口') {
  let number
  if (typeof value === 'number') {
    number = value
  } else if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    number = Number(value)
  } else {
    fail('INVALID', `${label} 必须是 1024–65535 之间的整数，收到：${String(value)}`)
  }
  if (!Number.isSafeInteger(number) || number < 1024 || number > 65535) {
    fail('INVALID', `${label} 必须是 1024–65535 之间的整数，收到：${String(value)}`)
  }
  return number
}

/** Port priority: --port, environment, user config, built-in default. */
export function resolveDetailPort({ flag, env = process.env, config } = {}) {
  if (flag !== undefined) return { port: parseDetailPort(flag, '--port'), source: 'flag', label: '--port 参数' }
  for (const key of ['PTASK_PORT', 'PTASK_DETAIL_PORT']) {
    if (env && env[key] !== undefined && env[key] !== '') {
      return { port: parseDetailPort(String(env[key]), `环境变量 ${key}`), source: 'env', label: `环境变量 ${key}` }
    }
  }
  if (config && config.port !== undefined) {
    return { port: parseDetailPort(config.port, '全局配置 port'), source: 'config', label: '用户配置' }
  }
  return { port: DEFAULT_DETAIL_PORT, source: 'default', label: '默认值' }
}

/**
 * Persist the detail-service listening port into the global registry
 * (`config.port`, the same field resolveDetailPort reads back). Used when a
 * service starts/restarts on its persisted port, or when port fallback picks
 * another available port. Writes under the registry lock and preserves
 * projects/other fields.
 */
export async function persistDetailPort(port, { home = homeDir() } = {}) {
  const normalized = parseDetailPort(port, '详情服务端口')
  return withRegistryLock(home, async (file) => {
    const loaded = await readOrRepairUnderLock(file)
    const config = loaded.config
    if (config.port === normalized) {
      return { port: normalized, changed: false, configPath: file, warning: loaded.warning || null }
    }
    config.port = normalized
    await writeAtomic(file, `${JSON.stringify(config, null, 2)}\n`)
    return { port: normalized, changed: true, configPath: file, warning: loaded.warning || null }
  })
}

function isInsideRoot(root, target) {
  const relative = path.relative(root, target)
  return Boolean(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function samePath(left, right) {
  const a = path.resolve(String(left || ''))
  const b = path.resolve(String(right || ''))
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function validateRegistry(raw) {
  if (!isPlainObject(raw)) throw new RegistryCorruptError('全局详情配置必须是 JSON 对象')
  if (raw.version !== GLOBAL_CONFIG_VERSION) throw new RegistryCorruptError(`不支持的全局详情配置版本：${String(raw.version)}`)
  let port = DEFAULT_DETAIL_PORT
  if (raw.port !== undefined) {
    // An invalid port is a user-facing configuration error, not damaged JSON:
    // report it explicitly instead of silently replacing the chosen port.
    if (typeof raw.port !== 'number' || !Number.isInteger(raw.port) || raw.port < 1024 || raw.port > 65535) {
      fail('INVALID', `全局配置 port 必须是 1024–65535 之间的整数，收到：${String(raw.port)}`)
    }
    port = raw.port
  }
  if (raw.projects !== undefined && !isPlainObject(raw.projects)) {
    throw new RegistryCorruptError('全局详情配置的 projects 必须是对象')
  }
  const projects = {}
  for (const [id, entry] of Object.entries(raw.projects || {})) {
    if (!id || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id) || ['__proto__', 'prototype', 'constructor'].includes(id)) {
      throw new RegistryCorruptError('项目标识非法')
    }
    if (!isPlainObject(entry)) throw new RegistryCorruptError(`项目 ${id} 的登记不是对象`)
    if (typeof entry.name !== 'string' || !entry.name.trim()) throw new RegistryCorruptError(`项目 ${id} 缺少显示名称`)
    if (typeof entry.root !== 'string' || !entry.root.trim() || !path.isAbsolute(entry.root)) {
      throw new RegistryCorruptError(`项目 ${id} 的根目录不是绝对路径`)
    }
    if (typeof entry.board !== 'string' || !entry.board.trim() || path.isAbsolute(entry.board)) {
      throw new RegistryCorruptError(`项目 ${id} 的任务数据位置必须是相对路径`)
    }
    const root = path.resolve(entry.root)
    const boardPath = path.resolve(root, entry.board)
    if (!isInsideRoot(root, boardPath)) throw new RegistryCorruptError(`项目 ${id} 的任务数据位置越出项目根目录`)
    projects[id] = { ...entry, name: entry.name.trim(), root, board: entry.board }
  }
  return { ...raw, version: GLOBAL_CONFIG_VERSION, port, projects }
}

async function parseRegistryText(text) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new RegistryCorruptError(`JSON 无法解析：${error.message}`)
  }
  return validateRegistry(raw)
}

async function acquireRegistryLock(lockFile) {
  try {
    const release = await unifiedAcquireLock(lockFile, {
      timeoutMs: LOCK_WAIT_MS,
      staleMs: LOCK_STALE_MS,
      retryMs: LOCK_RETRY_MS,
      holder: 'global-config',
      command: 'global-config',
      label: '全局详情配置正被另一个 ptask 进程更新，请稍后重试',
    })
    return async () => { await release() }
  } catch (error) {
    if (error instanceof LockError) {
      if (error.code === 'CONFLICT') throw new TodoError('CONFLICT', error.message, error.data)
      throw new TodoError('IO_ERROR', `无法创建全局详情配置锁：${error.message}`)
    }
    throw error
  }
}

async function withRegistryLock(home, operation) {
  const file = globalConfigPath(home)
  await mkdir(path.dirname(file), { recursive: true })
  const release = await acquireRegistryLock(`${file}.lock`)
  try {
    return await operation(file)
  } finally {
    await release()
  }
}

async function backupCorrupt(file, raw) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const suffix = attempt ? `-${attempt}` : ''
    const backup = `${file}.corrupt-${stamp}-${process.pid}${suffix}.bak`
    try {
      await writeFile(backup, raw, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      return backup
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  throw new Error('无法创建全局详情配置的损坏备份')
}

/** Caller holds the registry lock. Repairs malformed JSON after preserving it. */
async function readOrRepairUnderLock(file) {
  let raw = null
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (raw !== null) {
    try {
      const config = await parseRegistryText(raw)
      return { config, created: false, repaired: false, backupPath: null, warning: null }
    } catch (error) {
      if (!(error instanceof RegistryCorruptError)) throw error
      const backupPath = await backupCorrupt(file, raw)
      const config = defaultRegistry()
      await writeAtomic(file, `${JSON.stringify(config, null, 2)}\n`)
      return {
        config,
        created: false,
        repaired: true,
        backupPath,
        warning: `全局详情配置损坏，原文件已备份到 ${backupPath} 并重建；请在各项目重新运行 ptask 恢复登记。`,
      }
    }
  }
  const config = defaultRegistry()
  await mkdir(path.dirname(file), { recursive: true })
  await writeAtomic(file, `${JSON.stringify(config, null, 2)}\n`)
  return { config, created: true, repaired: false, backupPath: null, warning: null }
}

/**
 * Load the global registry. By default a missing file is created and a
 * malformed file is backed up then rebuilt. `repair: false` is read-only and
 * used by request handlers after the service has already started.
 */
export async function loadRegistry({ home = homeDir(), repair = true } = {}) {
  const file = globalConfigPath(home)
  if (!repair) {
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') fail('PARSE_ERROR', `全局详情配置不存在：${file}`)
      throw error
    }
    try {
      const config = await parseRegistryText(raw)
      return { config, path: file, created: false, repaired: false, backupPath: null, warning: null }
    } catch (error) {
      if (error instanceof RegistryCorruptError) {
        fail('PARSE_ERROR', `全局详情配置损坏：${file}。请运行 ptask doctor 检查。`)
      }
      throw error
    }
  }
  // Fast path: no lock for a valid, existing file.
  try {
    const raw = await readFile(file, 'utf8')
    const config = await parseRegistryText(raw)
    return { config, path: file, created: false, repaired: false, backupPath: null, warning: null }
  } catch (error) {
    if (!(error instanceof RegistryCorruptError) && error.code !== 'ENOENT') throw error
  }
  return withRegistryLock(home, async (lockedFile) => {
    const result = await readOrRepairUnderLock(lockedFile)
    return { ...result, path: lockedFile }
  })
}

async function identityFileOf(root) {
  // A Git checkout carries `.git` when the working directory is moved, without
  // tracking the machine-local identifier in the public repository.
  const dotgit = path.join(root, '.git')
  try {
    const info = await stat(dotgit)
    if (info.isDirectory()) return path.join(root, GIT_IDENTITY_PATH)
    if (info.isFile()) {
      // Worktrees and submodules use a `gitdir: ...` file. Keep the identity
      // inside that private Git directory instead of the working tree.
      const pointer = await readFile(dotgit, 'utf8')
      const found = pointer.match(/^gitdir:\s*(.+?)\s*$/m)
      if (found) {
        const gitDir = path.resolve(root, found[1])
        if ((await stat(gitDir)).isDirectory()) return path.join(gitDir, 'ptask-detail.json')
      }
    }
  } catch { /* no usable .git metadata; use the ignored local file */ }
  return path.join(root, LOCAL_IDENTITY_PATH)
}

export async function localIdentityFile(root) {
  return identityFileOf(root)
}

export async function readLocalIdentity(root) {
  return readLocalIdentityFile(await identityFileOf(root))
}

async function readLocalIdentityFile(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    fail('PARSE_ERROR', `项目本地详情标识损坏：${file}：${error.message}`)
  }
  if (!isPlainObject(parsed) || parsed.version !== 1 || typeof parsed.id !== 'string' || !PROJECT_ID_RE.test(parsed.id)) {
    fail('PARSE_ERROR', `项目本地详情标识损坏：${file}`)
  }
  return parsed.id
}

function newProjectId() {
  return `prj_${randomBytes(12).toString('hex')}`
}

async function uniqueProjectId(projects) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = newProjectId()
    if (!Object.hasOwn(projects, id)) return id
  }
  throw new Error('无法生成唯一的项目标识')
}

async function canonicalRootOf(root) {
  const resolved = path.resolve(String(root || ''))
  let canonical
  try {
    canonical = await realpath(resolved)
  } catch (error) {
    fail('NO_PROJECT', `项目根目录不存在或不可访问：${resolved}（${error.code || error.message}）`)
  }
  const info = await stat(canonical)
  if (!info.isDirectory()) fail('NO_PROJECT', `项目根目录不是目录：${canonical}`)
  return canonical
}

/**
 * Registry-only metadata. SQLite is the task source, so this path is a stable
 * label kept for compatibility and is never required to exist on disk.
 */
function boardRelativeToRoot(root, boardInput) {
  const raw = String(boardInput || 'docs/ptask/tasks.json').trim() || 'docs/ptask/tasks.json'
  if (path.isAbsolute(raw)) fail('NO_PROJECT', '任务数据位置必须是项目内的相对路径')
  const candidate = path.resolve(root, raw)
  if (!isInsideRoot(root, candidate)) fail('NO_PROJECT', '任务数据位置必须位于项目根目录内，未登记详情')
  return path.relative(root, candidate).split(path.sep).join('/')
}

/**
 * Register or refresh one project. The generated identifier is persisted in
 * the project's private local state file so moving the directory keeps it.
 */
export async function registerProject({ root, board, name, home = homeDir() } = {}) {
  const canonicalRoot = await canonicalRootOf(root)
  // SQLite row presence is the authority. No task snapshot file is needed.
  const projectRow = projectRecordByKey(projectKey(canonicalRoot))
  if (!projectRow) fail('NO_PROJECT', `项目尚未写入全局 SQLite，无法登记详情：${canonicalRoot}；请先运行 ptask init 或任意成功的项目命令`)
  const relativeBoard = boardRelativeToRoot(canonicalRoot, board)
  const fallbackName = path.basename(canonicalRoot) || '未命名项目'
  const displayName = String(name || '').trim() || projectRow.name || fallbackName
  // Fast path: unchanged registration must not take the global registry lock on
  // every write command (it serializes all concurrent CLI invocations).
  try {
    const file = globalConfigPath(home)
    const config = await parseRegistryText(await readFile(file, 'utf8'))
    const localId = await readLocalIdentity(canonicalRoot)
    const entry = localId ? config.projects[localId] : null
    const duplicate = Object.entries(config.projects).some(([otherId, other]) => otherId !== localId && samePath(other.root, canonicalRoot))
    if (entry && samePath(entry.root, canonicalRoot) && entry.name === displayName && entry.board === relativeBoard && !duplicate) {
      return {
        id: localId, name: displayName, root: canonicalRoot, board: relativeBoard, configPath: file,
        created: false, updated: false, repaired: false, backupPath: null, warning: null,
      }
    }
  } catch { /* fall through to locked read/repair/write */ }
  return withRegistryLock(home, async (file) => {
    const loaded = await readOrRepairUnderLock(file)
    const config = loaded.config
    const projects = config.projects
    let localId = await readLocalIdentity(canonicalRoot)
    if (!localId) {
      const sameRoot = Object.entries(projects).find(([, entry]) => samePath(entry.root, canonicalRoot))
      localId = sameRoot ? sameRoot[0] : await uniqueProjectId(projects)
    } else if (Object.hasOwn(projects, localId) && !samePath(projects[localId].root, canonicalRoot)) {
      // A copied directory carries the old identity. If the original project is
      // still present with that identity, give the copy a new stable identifier;
      // otherwise the old root disappeared and this is a move.
      let originalAlive = false
      try {
        const oldRoot = projects[localId].root
        const oldId = await readLocalIdentity(oldRoot)
        originalAlive = oldId === localId && Boolean(projectRecordByKey(projectKey(oldRoot)))
      } catch {
        originalAlive = false
      }
      if (originalAlive) localId = await uniqueProjectId(projects)
    }
    for (const [otherId, entry] of Object.entries(projects)) {
      if (otherId !== localId && samePath(entry.root, canonicalRoot)) delete projects[otherId]
    }
    const previous = projects[localId] || null
    const entry = { ...(previous || {}), name: displayName, root: canonicalRoot, board: relativeBoard }
    const changed = !previous || previous.name !== entry.name || !samePath(previous.root, entry.root) || previous.board !== entry.board
    projects[localId] = entry
    const identityFile = await identityFileOf(canonicalRoot)
    const storedId = await readLocalIdentity(canonicalRoot)
    if (storedId !== localId) {
      await mkdir(path.dirname(identityFile), { recursive: true })
      await writeAtomic(identityFile, `${JSON.stringify({ version: 1, id: localId }, null, 2)}\n`)
    }
    if (changed) await writeAtomic(file, `${JSON.stringify(config, null, 2)}\n`)
    return {
      id: localId,
      name: displayName,
      root: canonicalRoot,
      board: relativeBoard,
      configPath: file,
      created: !previous,
      updated: Boolean(previous) && changed,
      repaired: loaded.repaired,
      backupPath: loaded.backupPath,
      warning: loaded.warning,
    }
  })
}

export function isGeneratedProjectId(id) {
  return typeof id === 'string' && PROJECT_ID_RE.test(id)
}

/** Validate that the root exists and its project row is present in SQLite. No snapshot file is required. */
export async function validateProjectEntry(entry) {
  if (!isPlainObject(entry)) return { valid: false, reason: '登记信息不是对象' }
  if (typeof entry.root !== 'string' || !entry.root || !path.isAbsolute(entry.root)) {
    return { valid: false, reason: '项目根目录不是绝对路径' }
  }
  const root = path.resolve(entry.root)
  let rootInfo
  try {
    rootInfo = await stat(root)
  } catch (error) {
    return { valid: false, reason: `项目根目录不存在或不可访问（${error.code || 'ERROR'}）` }
  }
  if (!rootInfo.isDirectory()) return { valid: false, reason: '项目根目录不是目录' }
  const boardPath = typeof entry.board === 'string' && entry.board && !path.isAbsolute(entry.board) ? path.resolve(root, entry.board) : null
  if (boardPath && !isInsideRoot(root, boardPath)) return { valid: false, reason: '登记的任务路径标签越出项目根目录' }
  let row
  try {
    row = projectRecordByKey(projectKey(root))
  } catch (error) {
    return { valid: false, reason: `全局 SQLite 无法读取：${error.message}` }
  }
  if (!row) return { valid: false, reason: '全局 SQLite 中没有该项目的任务数据（根目录可能已移动，请在项目目录重新运行 ptask）' }
  return { valid: true, root, boardPath: boardPath || row.root, projectId: row.id }
}

/** Remove one registry entry only; project data and its local identifier stay. */
export async function removeProject(id, { home = homeDir() } = {}) {
  if (typeof id !== 'string' || !id.trim()) fail('INVALID', '移除登记需要项目标识')
  return withRegistryLock(home, async (file) => {
    const loaded = await readOrRepairUnderLock(file)
    const config = loaded.config
    if (!Object.hasOwn(config.projects, id)) {
      fail('NOT_FOUND', `没有项目登记：${id}`)
    }
    const removed = config.projects[id]
    delete config.projects[id]
    await writeAtomic(file, `${JSON.stringify(config, null, 2)}\n`)
    return {
      removed: true,
      id,
      name: removed.name,
      configPath: file,
      repaired: loaded.repaired,
      backupPath: loaded.backupPath,
      warning: loaded.warning,
    }
  })
}

/** Resolve one registry key without ever interpreting it as a path. */
export function registryEntry(config, id) {
  if (typeof id !== 'string' || !id || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id)) return null
  if (!config || !isPlainObject(config.projects) || !Object.hasOwn(config.projects, id)) return null
  return config.projects[id]
}

export async function listRegistrations({ home = homeDir() } = {}) {
  const loaded = await loadRegistry({ home, repair: true })
  const projects = []
  for (const [id, entry] of Object.entries(loaded.config.projects)) {
    const pathState = await validateProjectEntry(entry)
    projects.push({ ...entry, id, valid: pathState.valid, reason: pathState.valid ? null : pathState.reason })
  }
  return { ...loaded, projects }
}
