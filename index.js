/**
 * Host entry of `dsh-project-task`.
 *
 * Model-facing tools are intentionally absent: the command surface is the
 * global `ptask` CLI shipped by this package. The plugin keeps the Web view,
 * per-session project resolution, and one short dynamic summary so an agent
 * that never loaded the skill still knows a board exists.
 *
 * The summary is deliberately cheap: it reads only the active board (no
 * archive, org or tags), skips sub-agents, and is bounded to 160 characters.
 * A bounded rule pointer (≤600 characters including the summary) is appended
 * when the project has a ledger: load the skill, write final-state docs, check
 * closeout, and do not create goals or run unattended without an explicit ask.
 */
import { API_CHANNEL, registerConnectionRoutes, registerHttp } from './lib/http.js'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { projectExists } from './lib/database.js'
import { isFileLedger } from './lib/ledger/file-ledger.js'
import { resolveProjectRoot } from './lib/project.js'
import { storeFor } from './lib/store.js'
import { counts } from './lib/model.js'
import { renderSummary } from './lib/view.js'
import { configFor, normalizeConfig } from './lib/config.js'

export const name = 'dsh-project-task'
const HTTP_PREFIX = '/dsh-project-task'

/** Local host liveness snapshot read by the CLI (O1): live agent/session ids. */
function publishHostAgents(ids, startedAt) {
  try {
    const explicit = String(process.env.PTASK_HOST_AGENTS_FILE || '').trim()
    const file = explicit || path.join(os.homedir(), '.config', 'ptask', 'host-agents.json')
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify({ version: 1, hostPid: process.pid, hostStartedAt: startedAt, updatedAt: new Date().toISOString(), agents: [...ids].sort() })}\n`, 'utf8')
  } catch {
    /* liveness publishing is best effort and never breaks the host plugin */
  }
}

function agentSessionIds(agent) {
  const ids = []
  if (agent && agent.id) ids.push(String(agent.id))
  const headerId = agent && agent.session && agent.session.header && agent.session.header.id
  if (headerId) ids.push(String(headerId))
  return [...new Set(ids)]
}

/**
 * Run one Web-half effect, keeping a readable reason in the host log instead of
 * letting the host half fail silently while the client half keeps the tab.
 * @param {object} ctx - scoped plugin context (needs `logger.warn`).
 * @param {string} action - what was being registered, for the message.
 * @param {() => Function} run - effect body returning its disposer.
 * @returns {Function} the effect disposer, or a no-op.
 */
function guarded(ctx, action, run) {
  try {
    return run()
  } catch (error) {
    ctx.logger?.warn?.(`${name}: ${action}失败：${error?.message || error}；任务页接口会返回 404`)
    return () => {}
  }
}

/** True when this agent is a delegated sub-agent rather than the root session. */
function isSubagent(agent) {
  const header = agent?.session?.header
  if (!header) return false
  return header.origin === 'subagent' || Boolean(header.parentSession) || Number(header.delegationDepth || 0) > 0
}

/** Constant rule pointer appended to the ledger summary for root agents. */
const DOC_POINTER =
  '项目有 ptask 台账：先加载 ptask-workflow，按其文档规则只写最终态、整篇重写；收口前用 `ptask status --closeout` 核对；非用户明确要求不要 create_goal 或无人值守。'
const CONTEXT_MAX_CHARS = 600

/** True only for an initialized project ledger; a plain directory stays silent and untouched. */
function ledgerExists(root) {
  if (projectExists(root) || isFileLedger(root)) return true
  return existsSync(path.join(root, 'docs', 'ptask', 'tasks.json'))
}

/** Short summary + rule pointer for one root agent's prompt context. */
function agentTodoText(ctx, configOf, agent) {
  if (isSubagent(agent)) return ''
  try {
    const root = resolveProjectRoot(ctx, agent.session)
    const config = configOf(root)
    if (!ledgerExists(root)) return ''
    const board = storeFor(root, config).readSync()
    if (!board) return ''
    const summary = renderSummary({ board, counts: counts(board) }, { limit: 1, maxChars: 160 })
    const text = `${summary}\n${DOC_POINTER}`
    return text.length <= CONTEXT_MAX_CHARS ? text : `${text.slice(0, CONTEXT_MAX_CHARS - 1)}…`
  } catch {
    return ''
  }
}

/**
 * @param {object} ctx - plugin context.
 * @param {object} rawConfig - the row's config.
 */
export function apply(ctx, rawConfig) {
  const base = normalizeConfig(rawConfig)
  const configOf = (root) => configFor(root, rawConfig)
  const agentScopes = new Map()
  const liveAgents = new Set()
  const hostStartedAt = new Date().toISOString()
  const publishLive = () => publishHostAgents(liveAgents, hostStartedAt)

  if (base.ui.enabled) {
    // Portable path: exact Fetch routes on DSH's shared /api channel. A
    // shell-owned carrier (the desktop `dsh-app://` window) dispatches that
    // channel too, so the read-only page needs no webServer port or origin —
    // only the client half's relative GETs below /api.
    ctx.inject(['connection'], (scoped) => {
      scoped.effect(() =>
        guarded(scoped, `注册 ${API_CHANNEL}${HTTP_PREFIX} 接口`, () =>
          registerConnectionRoutes(scoped, configOf, HTTP_PREFIX),
        ),
      )
    })

    // Legacy Web-carrier route: keeps an already-cached page and hosts that
    // predate the connection Fetch registry working when webServer exists.
    ctx.inject(['webServer'], (scoped) => {
      scoped.effect(() => guarded(scoped, `注册 ${HTTP_PREFIX} 路由`, () => registerHttp(scoped, configOf, HTTP_PREFIX)))
    })
  } else {
    // The Web half is off by config, so the tab would answer 404 forever.
    ctx.logger?.warn?.(
      `${name}: ui.enabled=false，未注册 Web 路由，任务页接口会返回 404；删除该配置或设为 true 后重启 DSH`,
    )
  }

  ctx.on('agent/created', (payload) => {
    const agent = payload && payload.agent
    if (!agent) return
    for (const id of agentSessionIds(agent)) liveAgents.add(id)
    publishLive()
    if (payload.source === 'compact') return
    if (isSubagent(agent)) return
    try {
      const disposer = agent.ctx.effect(() => {
        const systemPrompt = agent.ctx.get('systemPrompt')
        if (!systemPrompt) return () => {}
        return systemPrompt.context({
          name,
          order: 950,
          text: () => agentTodoText(ctx, configOf, agent),
        })
      })
      agentScopes.set(agent.id, disposer)
    } catch (error) {
      ctx.logger?.warn?.(`${name}: 无法注册会话上下文：${error.message}`)
    }
  })

  ctx.on('agent/disposed', (payload) => {
    const agent = payload && payload.agent
    if (agent) {
      for (const id of agentSessionIds(agent)) liveAgents.delete(id)
      publishLive()
      agentScopes.delete(agent.id)
    }
  })

  ctx.effect(() => () => {
    for (const disposer of agentScopes.values()) {
      try {
        disposer()
      } catch {
        /* already disposed with the agent */
      }
    }
    agentScopes.clear()
    liveAgents.clear()
    publishLive()
  })
}
