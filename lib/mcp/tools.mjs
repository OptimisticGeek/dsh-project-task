/**
 * Business tools for the ptask MCP service.
 *
 * This beta adapter reuses the existing task-management CLI/core in-process so
 * the MCP contract can be validated before the old CLI is removed. Calls are
 * serialized because the legacy command layer writes through process.stdout.
 */
import { readFileSync } from 'node:fs'
import { main as legacyMain } from '../cli/main.mjs'
import { actionsOf } from '../cli/catalog.mjs'
import { GUIDES, GUIDE_TOPICS, guideUri } from './guides.mjs'

const pkgVersion = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '0.5.0'
  } catch {
    return '0.5.0'
  }
})()

export const SERVER_NAME = 'ptask'
export const SERVER_VERSION = pkgVersion

const COMMON_CONTEXT = {
  project: { type: 'string', description: '项目根路径（可选；作为定位参考，不传时使用服务默认项目/当前目录）' },
  session: { type: 'string', description: '可选会话参考标签，可由外部工具传入 DSH_SESSION_ID 等；仅记录参考' },
  actor: { type: 'string', description: '可选操作者/工具身份参考，例如 dsh:agent；仅记录参考' },
}

// MCP action enums are derived from the same catalog as the public CLI; only
// the CLI-only heartbeat action is filtered out of the agent-facing surface.
const TASK_ACTIONS = actionsOf('task').filter((action) => action !== 'heartbeat')
const VERSION_ACTIONS = actionsOf('version')
const MILESTONE_ACTIONS = actionsOf('milestone')
const INBOX_ACTIONS = actionsOf('inbox')

const TOOL_DEFS = [
  {
    name: 'status',
    description: '查看项目任务现状：当前版本、就绪/进行中任务摘要、未读老板指令等，用于决定下一步。',
    inputSchema: { type: 'object', properties: { ...COMMON_CONTEXT }, additionalProperties: false },
  },
  {
    name: 'task',
    description: '项目任务管理：查询、创建、更新、开工、完成、阻塞/解除、释放、交接、重开、写回与依赖。',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_CONTEXT,
        action: {
          type: 'string',
          enum: TASK_ACTIONS,
          description: '要执行的任务管理动作',
        },
        id: { type: 'string', description: '任务编号，如 T-0007' },
        title: { type: 'string' },
        status: { type: 'string' },
        milestone: { type: 'string' },
        priority: { type: 'string' },
        notes: { type: 'string' },
        goal: { type: 'string' },
        parent: { type: 'string' },
        text: { type: 'string' },
        kind: { type: 'string', enum: ['decision', 'progress', 'goal', 'loop'], description: 'note 动作的写回类型' },
        evidence: { type: 'string' },
        version: { type: 'string' },
        reason: { type: 'string' },
        waitingOn: { type: 'string' },
        owner: { type: 'string' },
        reviewOn: { type: 'string' },
        next: { type: 'string' },
        note: { type: 'string' },
        append: { type: 'boolean' },
        clear: { type: 'boolean' },
        close: { type: 'number' },
        takeover: { type: 'boolean' },
        full: { type: 'boolean' },
        context: { type: 'boolean' },
        ready: { type: 'boolean' },
        blocked: { type: 'boolean' },
        archived: { type: 'boolean' },
        query: { type: 'string' },
        limit: { type: 'number' },
        op: { type: 'string', enum: ['list', 'add', 'remove'], description: 'dependency 动作的子操作' },
        blockedBy: { type: ['string', 'array'], items: { type: 'string' }, description: '依赖任务编号（add/create）' },
        type: { type: 'string', enum: ['hard', 'soft'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'version',
    description: '版本管理：候选版本号、创建、查询、更新、版本文档/说明、汇总和发版。',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_CONTEXT,
        action: { type: 'string', enum: VERSION_ACTIONS },
        code: { type: 'string', description: '版本号，如 v0.5.0' },
        name: { type: 'string' },
        description: { type: 'string' },
        status: { type: 'string' },
        activate: { type: 'boolean' },
        milestone: { type: 'string' },
        title: { type: 'string' },
        text: { type: 'string' },
        append: { type: 'boolean' },
        noSync: { type: 'boolean' },
        notesFile: { type: 'string', description: '可选定稿文件路径' },
        force: { type: 'boolean' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'milestone',
    description: '里程碑管理：创建、查询、更新目标/交付物/验收标准与验收证据。',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_CONTEXT,
        action: { type: 'string', enum: MILESTONE_ACTIONS },
        code: { type: 'string', description: '里程碑编码，如 M-0001' },
        name: { type: 'string' },
        version: { type: 'string' },
        description: { type: 'string' },
        deliverable: { type: 'string' },
        criteria: { type: 'string' },
        status: { type: 'string' },
        evidence: { type: 'string' },
        signOff: { type: 'string' },
        acceptMode: { type: 'string', enum: ['self', 'user', 'customer'] },
        reason: { type: 'string' },
        active: { type: 'boolean' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'inbox',
    description: '读取老板指令并回执（ack/done），可绑定承接任务。',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_CONTEXT,
        action: { type: 'string', enum: INBOX_ACTIONS },
        id: { type: ['string', 'number'], description: '指令编号或文本子串' },
        all: { type: 'boolean' },
        task: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'guide',
    description: '读取项目任务管理使用指南（长规则按需读，不一次加载全部）。',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_CONTEXT,
        action: { type: 'string', enum: ['list', 'read'] },
        topic: { type: 'string', enum: GUIDE_TOPICS },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
]

export const TOOLS = TOOL_DEFS
export const TOOL_NAMES = TOOL_DEFS.map((tool) => tool.name)

export const SERVER_INSTRUCTIONS = [
  'ptask MCP 只提供项目任务管理：status / task / version / milestone / inbox / guide。',
  '开始工作先用 status 查看当前版本、就绪任务、阻塞与未读指令；再用 task 领受、推进、写回和完成任务。',
  '版本号必须由用户确认；里程碑创建前先查重且 description/deliverable 必填；完成任务必须有真实证据。',
  'guide 提供按需使用说明；不要编造证据、不要绕过用户确认。',
  'project/session/actor 是可选定位与参考参数，不是严格流程约束或授权凭证。',
].join('\n')

let queued = Promise.resolve()

/** Serialize legacy CLI calls because the old layer writes to process stdout. */
function serialized(task) {
  const run = queued.then(task, task)
  queued = run.then(() => undefined, () => undefined)
  return run
}

function addFlags(argv, pairs) {
  for (const [flag, value] of pairs) {
    if (value === undefined || value === null || value === false) continue
    if (value === true) argv.push(`--${flag}`)
    else if (Array.isArray(value)) {
      for (const item of value) if (item !== undefined && item !== null) argv.push(`--${flag}`, String(item))
    } else argv.push(`--${flag}`, String(value))
  }
  return argv
}

async function runLegacyCli(argv, { session } = {}) {
  return serialized(async () => {
    const out = []
    const err = []
    const originalOut = process.stdout.write
    const originalErr = process.stderr.write
    const oldSession = process.env.PTASK_SESSION
    const oldDetail = process.env.PTASK_DETAIL_AUTOSTART
    const oldExit = process.exitCode
    process.stdout.write = (chunk, encoding, callback) => {
      out.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding || 'utf8'))
      if (typeof encoding === 'function') encoding()
      else if (typeof callback === 'function') callback()
      return true
    }
    process.stderr.write = (chunk, encoding, callback) => {
      err.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding || 'utf8'))
      if (typeof encoding === 'function') encoding()
      else if (typeof callback === 'function') callback()
      return true
    }
    try {
      if (session) process.env.PTASK_SESSION = String(session)
      process.env.PTASK_DETAIL_AUTOSTART = '0'
      await legacyMain([...argv, '--json'])
      const text = out.join('').trim()
      if (!text) return { ok: true, summary: '', data: {} }
      const lines = text.split(/\r?\n/).filter((line) => line.trim())
      let parsed = null
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          parsed = JSON.parse(lines[i])
          break
        } catch {
          /* keep looking for the JSON document */
        }
      }
      if (parsed === null) return { ok: false, error: { code: 'PARSE_ERROR', message: `CLI 未返回 JSON：${text.slice(0, 300)}` } }
      return parsed
    } catch (error) {
      return {
        ok: false,
        error: {
          code: typeof error?.code === 'string' ? error.code : 'ERROR',
          message: error?.message ? String(error.message) : String(error),
          ...(error?.data && typeof error.data === 'object' ? { data: error.data } : {}),
        },
        stderr: err.join('').trim() || undefined,
      }
    } finally {
      process.stdout.write = originalOut
      process.stderr.write = originalErr
      if (oldSession === undefined) delete process.env.PTASK_SESSION
      else process.env.PTASK_SESSION = oldSession
      if (oldDetail === undefined) delete process.env.PTASK_DETAIL_AUTOSTART
      else process.env.PTASK_DETAIL_AUTOSTART = oldDetail
      process.exitCode = oldExit
    }
  })
}

function clean(value) {
  if (Array.isArray(value)) return value.map(clean)
  if (!value || typeof value !== 'object') return value
  const output = {}
  for (const [key, child] of Object.entries(value)) {
    if (['root', 'path', 'workspace', 'branch', 'branchSource', 'doneBranch', 'worktreePath', 'worktreeBase', 'mergedInto', 'mergedAt', 'mergeCommit', 'awaitingMerge', 'deliveredCommit', 'deliveryCapturedAt', 'branchWarnings', 'branchAudit'].includes(key)) continue
    if (key === 'history' || key === 'relatedCommits') continue
    output[key] = clean(child)
  }
  return output
}

function contextArgs(args) {
  const argv = []
  const project = args.project || args.root
  if (project && typeof project === 'string') argv.push('--project', project)
  if (args.actor && typeof args.actor === 'string') argv.push('--actor', args.actor)
  return argv
}

async function runTask(args) {
  const action = args.action
  const ctx = contextArgs(args)
  const flags = []
  if (!args.id && !['list', 'create'].includes(action)) throw new Error('task 需要 id')
  switch (action) {
    case 'list':
      addFlags(flags, [['status', args.status], ['milestone', args.milestone], ['blocked', args.blocked], ['ready', args.ready], ['archived', args.archived], ['query', args.query], ['limit', args.limit]])
      return runLegacyCli([...ctx, 'task', 'list', ...flags], args)
    case 'show':
      addFlags(flags, [['full', args.full], ['context', args.context]])
      return runLegacyCli([...ctx, 'task', 'show', String(args.id), ...flags], args)
    case 'create': {
      if (!args.title) throw new Error('task create 需要 title')
      addFlags(flags, [['title', args.title], ['milestone', args.milestone], ['priority', args.priority], ['notes', args.notes], ['goal', args.goal], ['parent', args.parent], ['blocked-by', args.blockedBy]])
      return runLegacyCli([...ctx, 'task', 'create', ...flags], args)
    }
    case 'update':
      addFlags(flags, [['title', args.title], ['priority', args.priority], ['notes', args.notes], ['goal', args.goal], ['milestone', args.milestone], ['parent', args.parent]])
      return runLegacyCli([...ctx, 'task', 'update', String(args.id), ...flags], args)
    case 'start':
      if (args.takeover) return runLegacyCli([...ctx, 'task', 'start', String(args.id), '--takeover', ...(args.full ? ['--full'] : [])], args)
      return runLegacyCli([...ctx, 'task', 'start', String(args.id), ...(args.full ? ['--full'] : [])], args)
    case 'complete':
      addFlags(flags, [['evidence', args.evidence], ['version', args.version]])
      return runLegacyCli([...ctx, 'task', 'complete', String(args.id), ...flags], args)
    case 'block':
      if (!args.reason) throw new Error('task block 需要 reason')
      addFlags(flags, [['reason', args.reason], ['waiting-on', args.waitingOn], ['owner', args.owner], ['review-on', args.reviewOn]])
      return runLegacyCli([...ctx, 'task', 'block', String(args.id), ...flags], args)
    case 'unblock':
      return runLegacyCli([...ctx, 'task', 'unblock', String(args.id)], args)
    case 'reopen':
      return runLegacyCli([...ctx, 'task', 'reopen', String(args.id)], args)
    case 'release':
      addFlags(flags, [['note', args.note]])
      return runLegacyCli([...ctx, 'task', 'release', String(args.id), ...flags], args)
    case 'handoff':
      if (!args.note) throw new Error('task handoff 需要 note')
      addFlags(flags, [['note', args.note], ['next', args.next], ['waiting-on', args.waitingOn]])
      return runLegacyCli([...ctx, 'task', 'handoff', String(args.id), ...flags], args)
    case 'note': {
      const kind = args.kind || 'progress'
      const text = args.text ?? args.note ?? ''
      if (!args.id) throw new Error('task note 需要 id')
      addFlags(flags, [['kind', kind], ['append', args.append], ['clear', args.clear], ['close', args.close]])
      if (kind === 'goal' && args.clear) return runLegacyCli([...ctx, 'task', 'note', String(args.id), '--kind', 'goal', '--clear', ...flags], args)
      if (!text && !(kind === 'loop' && args.close !== undefined)) throw new Error('task note 需要 text')
      return runLegacyCli([...ctx, 'task', 'note', String(args.id), '--kind', kind, String(text), ...flags], args)
    }
    case 'dependency': {
      const op = args.op || 'list'
      if (!['list', 'add', 'remove'].includes(op)) throw new Error('dependency op 只能是 list/add/remove')
      if (op === 'list') return runLegacyCli([...ctx, 'task', 'dependency', 'list', String(args.id)], args)
      const target = Array.isArray(args.blockedBy) ? args.blockedBy[0] : args.blockedBy
      if (!target) throw new Error('task dependency add/remove 需要 blockedBy')
      addFlags(flags, [['blocked-by', target], ['type', args.type], ['note', args.note]])
      return runLegacyCli([...ctx, 'task', 'dependency', op, String(args.id), ...flags], args)
    }
    default:
      throw new Error(`未知 task 动作：${action}`)
  }
}

async function runVersion(args) {
  const ctx = contextArgs(args)
  const action = args.action
  const flags = []
  if (!['suggest', 'list'].includes(action) && !args.code) throw new Error(`version ${action} 需要 code`)
  switch (action) {
    case 'suggest':
      return runLegacyCli([...ctx, 'version', 'suggest'], args)
    case 'create':
      addFlags(flags, [['name', args.name], ['description', args.description], ['activate', args.activate]])
      return runLegacyCli([...ctx, 'version', 'create', String(args.code), ...flags], args)
    case 'list':
      return runLegacyCli([...ctx, 'version', 'list'], args)
    case 'update':
      addFlags(flags, [['name', args.name], ['description', args.description], ['status', args.status]])
      return runLegacyCli([...ctx, 'version', 'update', String(args.code), ...flags], args)
    case 'note': {
      if (!args.milestone) throw new Error('version note 需要 milestone')
      if (!args.text) throw new Error('version note 需要 text')
      addFlags(flags, [['milestone', args.milestone], ['title', args.title], ['text', args.text], ['append', args.append], ['no-sync', args.noSync]])
      return runLegacyCli([...ctx, 'version', 'note', String(args.code), ...flags], args)
    }
    case 'notes':
      return runLegacyCli([...ctx, 'version', 'notes', String(args.code)], args)
    case 'compile':
      addFlags(flags, [['force', args.force], ['notes-file', args.notesFile]])
      return runLegacyCli([...ctx, 'version', 'compile', String(args.code), ...flags], args)
    case 'release':
      addFlags(flags, [['notes-file', args.notesFile]])
      return runLegacyCli([...ctx, 'version', 'release', String(args.code), ...flags], args)
    default:
      throw new Error(`未知 version 动作：${action}`)
  }
}

async function runMilestone(args) {
  const ctx = contextArgs(args)
  const action = args.action
  const flags = []
  if (action === 'update' && !args.code) throw new Error('milestone update 需要 code')
  switch (action) {
    case 'create':
      if (!args.name) throw new Error('milestone create 需要 name')
      addFlags(flags, [['name', args.name], ['version', args.version], ['description', args.description], ['deliverable', args.deliverable], ['criteria', args.criteria], ['accept-mode', args.acceptMode], ['reason', args.reason]])
      return runLegacyCli([...ctx, 'milestone', 'create', ...flags], args)
    case 'list':
      addFlags(flags, [['version', args.version], ['active', args.active]])
      return runLegacyCli([...ctx, 'milestone', 'list', ...flags], args)
    case 'update':
      addFlags(flags, [['name', args.name], ['description', args.description], ['deliverable', args.deliverable], ['criteria', args.criteria], ['status', args.status], ['evidence', args.evidence], ['sign-off', args.signOff], ['accept-mode', args.acceptMode], ['reason', args.reason], ['version', args.version]])
      return runLegacyCli([...ctx, 'milestone', 'update', String(args.code), ...flags], args)
    default:
      throw new Error(`未知 milestone 动作：${action}`)
  }
}

async function runInbox(args) {
  const ctx = contextArgs(args)
  const action = args.action
  if (action === 'list') return runLegacyCli([...ctx, 'inbox', 'list'], args)
  if (!['ack', 'done'].includes(action)) throw new Error(`未知 inbox 动作：${action}`)
  const flags = []
  addFlags(flags, [['all', args.all], ['task', args.task]])
  const selector = args.id !== undefined && args.id !== null && args.id !== '' ? String(args.id) : undefined
  if (!selector && !args.all) throw new Error(`inbox ${action} 需要 id 或 all`)
  return runLegacyCli([...ctx, 'inbox', action, ...(selector ? [selector] : []), ...flags], args)
}

function runGuide(args) {
  if (args.action === 'list') {
    return {
      ok: true,
      action: 'guide_list',
      guides: GUIDE_TOPICS.map((topic) => ({ topic, uri: guideUri(topic), title: GUIDES[topic].title })),
    }
  }
  if (args.action === 'read') {
    const topic = String(args.topic || '')
    if (!GUIDES[topic]) return { ok: false, error: { code: 'NOT_FOUND', message: `没有指南主题：${topic}` } }
    return { ok: true, action: 'guide_read', topic, uri: guideUri(topic), title: GUIDES[topic].title, text: GUIDES[topic].text }
  }
  throw new Error(`未知 guide 动作：${args.action}`)
}

export function toolDefinitions() {
  return TOOL_DEFS
}

export function resourceList() {
  return GUIDE_TOPICS.map((topic) => ({
    uri: guideUri(topic),
    name: `guide/${topic}`,
    description: GUIDES[topic].title,
    mimeType: 'text/markdown',
  }))
}

export function readResource(uri) {
  const prefix = 'ptask://guide/'
  if (!String(uri).startsWith(prefix)) return null
  const topic = String(uri).slice(prefix.length)
  const guide = GUIDES[topic]
  if (!guide) return null
  return { uri: String(uri), mimeType: 'text/markdown', text: guide.text }
}

export async function callTool(name, args = {}) {
  try {
    let result
    if (name === 'status') result = await runLegacyCli([...contextArgs(args), 'status'], args)
    else if (name === 'task') result = await runTask(args)
    else if (name === 'version') result = await runVersion(args)
    else if (name === 'milestone') result = await runMilestone(args)
    else if (name === 'inbox') result = await runInbox(args)
    else if (name === 'guide') result = runGuide(args)
    else return { ok: false, error: { code: 'NOT_FOUND', message: `未知工具：${name}` } }
    if (result && result.ok === false) return result
    return { ok: true, summary: result?.message || result?.summary || '', data: clean(result), ...(result?.text && name === 'guide' ? { text: result.text } : {}) }
  } catch (error) {
    return { ok: false, error: { code: typeof error?.code === 'string' ? error.code : 'ERROR', message: error?.message ? String(error.message) : String(error) } }
  }
}
