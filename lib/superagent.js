/**
 * SuperAgent coordinator ledger (plugin-internal orchestration).
 *
 * 0.5.0 removed Git management: dispatches no longer reserve branches or
 * worktrees and no longer merge code. This ledger only tracks independent
 * main-session assignments, reports and fallback decisions. It is not part of
 * the public CLI or MCP surface.
 */
import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fail } from './model.js'
import { writeAtomic } from './fs-store.js'
import { getState } from './service.js'
import { projectPolicy } from './leader-policy.js'

const ACTIVE = ['queued', 'running', 'ready']

export function superagentPath(env = process.env) {
  return env.PTASK_SUPERAGENT_STATE || path.join(os.homedir(), '.config', 'ptask', 'superagent.json')
}

function readState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && parsed.version === 1 && Array.isArray(parsed.dispatches)) return parsed
  } catch (error) {
    if (error.code !== 'ENOENT') fail('PARSE_ERROR', `SuperAgent 派工台账无法读取：${error.message}`)
  }
  return { version: 1, nextId: 1, dispatches: [] }
}

async function writeState(file, state) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`)
}

function findDispatch(state, id) {
  const item = state.dispatches.find((entry) => entry.id === String(id).toUpperCase())
  if (!item) fail('NOT_FOUND', `没有派工 ${id}`)
  return item
}

export function assignmentText(record) {
  return [
    `你是 SuperAgent 派发的主代理，只负责交付任务 ${record.taskId}《${record.taskTitle}》。`,
    `交付目标与验收：${record.taskBrief || '按 ptask 任务记录完成并验证'}`,
    `请通过 ptask task start ${record.taskId} 开工，按新 CLI 写回进度/证据并用 ptask task complete 完成（证据必须真实）；不要自行合并代码或切换其他任务。`,
    '完成后通过 SuperAgent 插件接口报告 ready 与交付摘要，不要直接联系用户。',
  ].join('\n')
}

/** Create one durable assignment. Git worktree/branch integration is retired. */
export async function dispatchTask(root, config, id, options = {}) {
  const file = options.stateFile || superagentPath()
  const policy = projectPolicy(root, { file: options.policyFile })
  if (!policy.superAgent?.enabled) fail('FORBIDDEN', 'SuperAgent 尚未启用：请先在「插件 → 任务」的 SuperAgent 配置中启用')
  if (options.bypassPolicy !== true) {
    const ready = await getState(root, config, { cwd: root })
    const task = ready.board.tasks.find((entry) => entry.id === String(id))
    if (!task) fail('NOT_FOUND', `没有任务 ${id}`)
    if (!task.isReady) fail('NOT_READY', `${id} 尚不可派发：只派发无持有者且硬依赖/前置已满足的叶子任务`)
  }
  const state = readState(file)
  const running = state.dispatches.filter((entry) => ACTIVE.includes(entry.status))
  const limit = policy.limits.maxParallel
  if (running.length >= limit) fail('CAPACITY', `SuperAgent 并发主会话上限 ${limit} 已满；先收集/完成已有派工`)
  const board = await getState(root, config, { cwd: root })
  const task = board.board.tasks.find((entry) => entry.id === String(id))
  if (!task) fail('NOT_FOUND', `没有任务 ${id}`)
  if (state.dispatches.some((entry) => entry.taskId === task.id && ACTIVE.includes(entry.status))) fail('CONFLICT', `${task.id} 已有活动派工`)
  const at = new Date().toISOString()
  const record = {
    id: `SA-${String(state.nextId).padStart(4, '0')}`,
    root,
    projectName: task.milestoneName || board.board.project || path.basename(root),
    taskId: task.id,
    taskTitle: task.title,
    taskBrief: task.notes || task.context?.goal || '',
    milestoneCode: task.milestoneCode || null,
    milestoneName: task.milestoneName || null,
    status: 'queued',
    createdAt: at,
    updatedAt: at,
    attempts: 0,
    ownerSession: null,
    report: null,
    error: null,
  }
  state.dispatches.push(record)
  state.nextId += 1
  await writeState(file, state)
  return {
    ok: true,
    action: 'superagent_dispatch',
    dispatch: record,
    assignment: assignmentText(record),
    capacity: { used: running.length + 1, max: limit },
  }
}

export async function fallbackDispatch(id, options = {}) {
  const file = options.stateFile || superagentPath()
  const state = readState(file)
  const item = findDispatch(state, id)
  if (item.status !== 'queued') fail('CONFLICT', `${item.id} 当前状态 ${item.status}，只有尚未开工的 queued 派工可回退当前会话`)
  const policy = projectPolicy(item.root, { file: options.policyFile })
  if (policy.superAgent.onFailure !== 'fallback-current') fail('FORBIDDEN', `本项目 onFailure=${policy.superAgent.onFailure}；只有用户选择 fallback-current（回退到当前会话继续）时才可回退当前会话`)
  const reason = String(options.reason || '').trim()
  if (!reason) fail('INVALID', 'fallback 需要具体失败原因 --reason')
  item.status = 'fallback_current'
  item.error = reason.slice(0, 1000)
  item.updatedAt = new Date().toISOString()
  await writeState(file, state)
  return {
    ok: true,
    action: 'superagent_fallback',
    dispatch: item,
    instruction: `按用户配置 onFailure=fallback-current，由当前协调主会话直接接手 ${item.taskId}《${item.taskTitle}》，不另开主会话或子代理。请运行 ptask task start ${item.taskId}，在当前会话实际完成、验证、写回进度并完成。`,
  }
}

export async function startDispatch(id, options = {}) {
  const file = options.stateFile || superagentPath()
  const state = readState(file)
  const item = findDispatch(state, id)
  if (item.status === 'running') return { ok: true, dispatch: item }
  if (!['queued', 'failed', 'blocked'].includes(item.status)) fail('CONFLICT', `${item.id} 当前状态 ${item.status}，不能开工`)
  item.status = 'running'
  item.ownerSession = options.sessionId ? String(options.sessionId) : item.ownerSession || 'main-session'
  item.updatedAt = new Date().toISOString()
  item.error = null
  await writeState(file, state)
  return { ok: true, action: 'superagent_start', dispatch: item }
}

export async function reportDispatch(id, options = {}) {
  const allowed = ['ready', 'blocked', 'failed']
  if (!allowed.includes(options.status)) fail('INVALID', `report --status 只能是 ${allowed.join('/')}`)
  const summary = String(options.summary || '').trim()
  if (!summary) fail('INVALID', 'report 需要交付摘要 --summary')
  const file = options.stateFile || superagentPath()
  const state = readState(file)
  const item = findDispatch(state, id)
  if (item.status !== 'running') fail('CONFLICT', `${item.id} 当前状态 ${item.status}，只有 running 可报告结果`)
  item.status = options.status
  item.report = { status: options.status, summary: summary.slice(0, 1000), at: new Date().toISOString() }
  item.updatedAt = item.report.at
  await writeState(file, state)
  return { ok: true, action: 'superagent_report', dispatch: item }
}

/** Record a blocker/conflict without any Git merge bookkeeping. */
export async function markDispatchConflict(id, options = {}) {
  const reason = String(options.reason || '').trim()
  if (!reason) fail('INVALID', 'conflict 需要冲突路径或原因 --reason')
  const file = options.stateFile || superagentPath()
  const state = readState(file)
  const item = findDispatch(state, id)
  if (!['ready', 'running'].includes(item.status)) fail('CONFLICT', `${item.id} 当前状态 ${item.status}，不能记录冲突`)
  item.status = 'blocked'
  item.error = reason.slice(0, 1000)
  item.updatedAt = new Date().toISOString()
  await writeState(file, state)
  return { ok: true, action: 'superagent_conflict', dispatch: item }
}

/** Collect a completed agent result. Code integration is left to the user/Agent. */
export async function collectDispatch(root, config, id, options = {}) {
  const file = options.stateFile || superagentPath()
  const state = readState(file)
  const item = findDispatch(state, id)
  if (item.root !== root) fail('CONFLICT', `${item.id} 属于另一个项目，不能在此收集`)
  if (item.status === 'collected') return { ok: true, action: 'superagent_collect', dispatch: item }
  if (item.status !== 'ready') fail('CONFLICT', `${item.id} 当前状态 ${item.status}，只有 ready 可收集`)
  const board = await getState(root, config, { cwd: root })
  const task = board.board.tasks.find((entry) => entry.id === item.taskId)
  if (!task || task.status !== 'done') fail('CONFLICT', `${item.taskId} 尚未完成；请先用真实证据完成 ptask 任务再收集派工`)
  item.status = 'collected'
  item.updatedAt = new Date().toISOString()
  await writeState(file, state)
  return { ok: true, action: 'superagent_collect', dispatch: item, merge: null }
}

export async function superagentStatus(options = {}) {
  const file = options.stateFile || superagentPath()
  const state = readState(file)
  const rows = state.dispatches.filter((entry) => !options.root || entry.root === options.root)
  return {
    ok: true,
    path: file,
    counts: Object.fromEntries([...new Set(rows.map((row) => row.status))].map((status) => [status, rows.filter((row) => row.status === status).length])),
    dispatches: rows,
  }
}

export function activeDispatchFor(root, taskId, options = {}) {
  try {
    const file = options.stateFile || superagentPath(options.env || process.env)
    const state = readState(file)
    return state.dispatches.find((entry) => entry.root === root && entry.taskId === String(taskId) && ACTIVE.includes(entry.status)) || null
  } catch {
    return null
  }
}
