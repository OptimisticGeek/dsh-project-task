/**
 * Local MCP HTTP ownership state.
 *
 * The beta prototype uses one state file per MCP config directory as both an
 * exclusive owner lock and the record of the actual listening endpoint. A
 * process that finds a healthy owner with the same configuration reuses that
 * endpoint instead of binding another port. Stale locks (dead PID) are taken
 * over; a live owner with a different configuration is reported, never
 * silently ignored.
 */
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { mcpStatePath } from './config.mjs'

export const MAX_OWNER_ATTEMPTS = 25
export const OWNER_RETRY_MS = 100

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function configFingerprint(config) {
  return createHash('sha256')
    .update(JSON.stringify({
      host: config.http.host,
      port: config.http.port,
      path: config.http.path,
      token: config.http.token,
      allowRemote: config.http.allowRemote,
    }))
    .digest('hex')
}

export function pidAlive(pid) {
  const value = Number(pid)
  if (!Number.isInteger(value) || value <= 0) return false
  try {
    process.kill(value, 0)
    return true
  } catch (error) {
    return error && error.code === 'EPERM'
  }
}

export function readMcpState(statePath = mcpStatePath()) {
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'))
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

function safeUnlink(statePath) {
  try {
    unlinkSync(statePath)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
}

export function stateUrl(state) {
  const host = String(state.host || '')
  const authority = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `http://${authority}:${state.port}${state.path || '/mcp'}`
}

/** Send one authenticated MCP ping to a recorded owner endpoint. */
export async function pingOwner(state, config, timeoutMs = 700) {
  if (!state || !state.port) return false
  try {
    const response = await fetch(stateUrl(state), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.http.token ? { authorization: `Bearer ${config.http.token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'owner-ping', method: 'ping' }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return false
    const body = await response.json()
    return body && body.jsonrpc === '2.0' && body.id === 'owner-ping' && body.result && typeof body.result === 'object'
  } catch {
    return false
  }
}

/**
 * Reserve ownership or join an existing healthy owner.
 * @returns {Promise<{owned: boolean, statePath: string, state: object, reused?: boolean}>}
 */
export async function acquireHttpOwnership(config, options = {}) {
  const statePath = options.statePath || mcpStatePath()
  const hash = configFingerprint(config)
  mkdirSync(path.dirname(statePath), { recursive: true })
  const attempts = options.attempts || MAX_OWNER_ATTEMPTS
  const retryMs = options.retryMs ?? OWNER_RETRY_MS
  let lastSeen = null
  let unreadableAttempts = 0

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const fd = openSync(statePath, 'wx')
      try {
        const state = {
          pid: process.pid,
          state: 'starting',
          configHash: hash,
          host: config.http.host,
          port: config.http.port,
          path: config.http.path,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        writeFileSync(fd, `${JSON.stringify(state)}\n`, 'utf8')
      } finally {
        closeSync(fd)
      }
      return { owned: true, statePath, config, state: readMcpState(statePath) }
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error
    }

    const existing = readMcpState(statePath)
    if (!existing) {
      // A concurrent writer may have just created an empty/partial file. A
      // file that stays unreadable is a crashed owner and must not wedge every
      // future MCP start.
      unreadableAttempts += 1
      lastSeen = 'owner state is not readable yet'
      if (unreadableAttempts >= 5) {
        safeUnlink(statePath)
        unreadableAttempts = 0
      } else {
        await sleep(retryMs)
      }
      continue
    }
    unreadableAttempts = 0
    lastSeen = existing
    if (!pidAlive(existing.pid)) {
      safeUnlink(statePath)
      continue
    }
    if (existing.configHash !== hash) {
      // Beta states written before config fingerprints were added can still be
      // reused when they answer this process's current credentials; otherwise
      // a live owner with a genuinely different configuration is a conflict.
      if (!existing.configHash && (await pingOwner(existing, config))) {
        return { owned: false, statePath, config, state: existing, reused: true }
      }
      throw new Error(
        `MCP HTTP 已由 PID ${existing.pid} 以不同配置运行（端口 ${existing.port ?? '未知'}）；请先停止该 MCP 服务，或使用同一份 MCP 配置`,
      )
    }
    if (existing.state === 'ready' && (await pingOwner(existing, config))) {
      return { owned: false, statePath, config, state: existing, reused: true }
    }
    // A live owner may still be starting/binding or in the middle of a
    // restart. Wait briefly before deciding it is unusable.
    if (existing.state === 'starting' || attempt + 1 < attempts) {
      await sleep(retryMs)
      continue
    }
  }

  const state = readMcpState(statePath)
  if (state && !pidAlive(state.pid)) {
    safeUnlink(statePath)
    return acquireHttpOwnership(config, { ...options, attempts: 3 })
  }
  throw new Error(
    `MCP HTTP owner PID ${state?.pid ?? (typeof lastSeen === 'object' ? lastSeen.pid : 'unknown')} 未就绪或不可达；未抢占其监听端口`,
  )
}

/** Record the actual endpoint after the HTTP server is listening. */
export function markOwnerReady(ownership, endpoint) {
  if (!ownership?.owned) return
  const previous = readMcpState(ownership.statePath) || {}
  const state = {
    ...previous,
    pid: process.pid,
    state: 'ready',
    host: endpoint.host,
    port: endpoint.port,
    path: endpoint.path,
    url: endpoint.url,
    configHash: configFingerprint(ownership.config),
    updatedAt: new Date().toISOString(),
  }
  writeFileSync(ownership.statePath, `${JSON.stringify(state)}\n`, 'utf8')
}

/** Remove the state file only when this process still owns it. */
export function releaseHttpOwnership(ownership) {
  if (!ownership?.owned) return
  const current = readMcpState(ownership.statePath)
  if (!current || Number(current.pid) !== process.pid) return
  safeUnlink(ownership.statePath)
}

/**
 * Record an MCP configuration/application failure for the settings page.
 *
 * The owner state file stays the single runtime-status source. When this
 * process owns it, the error is attached to the running state; when no live
 * owner exists, a pid-less error state is written (the next owner start
 * treats it as stale and replaces it). A live owner owned by another process
 * is never overwritten.
 */
export function setMcpApplyError(message, statePath = mcpStatePath()) {
  const text = String(message || '').trim() || 'MCP 配置应用失败'
  const now = new Date().toISOString()
  const current = readMcpState(statePath)
  if (current && Number(current.pid) !== process.pid && pidAlive(current.pid)) return false
  mkdirSync(path.dirname(statePath), { recursive: true })
  if (!current || !pidAlive(current.pid)) {
    writeFileSync(statePath, `${JSON.stringify({ pid: 0, state: 'error', error: text, applyError: text, applyErrorAt: now, updatedAt: now })}\n`, 'utf8')
    return true
  }
  writeFileSync(statePath, `${JSON.stringify({ ...current, applyError: text, applyErrorAt: now })}\n`, 'utf8')
  return true
}

/** Clear the settings-visible apply error without disturbing a live owner. */
export function clearMcpApplyError(statePath = mcpStatePath()) {
  const current = readMcpState(statePath)
  if (!current) return
  if (Number(current.pid) === process.pid) {
    if (!('applyError' in current) && !('applyErrorAt' in current)) return
    const next = { ...current }
    delete next.applyError
    delete next.applyErrorAt
    writeFileSync(statePath, `${JSON.stringify(next)}\n`, 'utf8')
    return
  }
  if (current.state === 'error' && (Number(current.pid) === 0 || !pidAlive(current.pid))) safeUnlink(statePath)
}
