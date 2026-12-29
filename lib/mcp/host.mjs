/**
 * Host-owned MCP lifecycle.
 *
 * The user settings page writes `mcp.json`; this runtime is the only consumer
 * that validates and applies it. It keeps the embedded HTTP owner, the DSH
 * mcpManager registration and the running config in sync by watching the
 * config file. Invalid changes are reported in `mcp-state.json` and leave the
 * last valid service untouched.
 */
import { unwatchFile, watchFile } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mcpConfigPath, readMcpConfig } from './config.mjs'
import { clearMcpApplyError, setMcpApplyError } from './owner.mjs'
import { startHostMcpService } from './server.mjs'

const PTASK_BIN = fileURLToPath(new URL('../../bin/ptask.mjs', import.meta.url))

function configKey(config) {
  return JSON.stringify({
    dshTransport: config.dshTransport,
    http: {
      host: config.http.host,
      port: config.http.port,
      path: config.http.path,
      token: config.http.token,
      allowRemote: config.http.allowRemote,
    },
  })
}

/**
 * Start watching `mcp.json` and apply the effective config.
 * @param {object} options
 * @param {object} options.mcpManager - DSH MCP manager (`register(name, entry)`).
 * @param {{warn?: Function}} [options.logger] - plugin logger.
 * @param {number} [options.watchIntervalMs] - polling interval for the file watcher.
 * @param {number} [options.debounceMs] - debounce before re-reading the file.
 */
export function startHostMcpRuntime(options = {}) {
  const mcpManager = options.mcpManager
  const logger = options.logger
  const watchIntervalMs = Number.isFinite(options.watchIntervalMs) && options.watchIntervalMs > 0 ? options.watchIntervalMs : 250
  const debounceMs = Number.isFinite(options.debounceMs) && options.debounceMs >= 0 ? options.debounceMs : 80

  let disposed = false
  let registration = null
  let service = null
  let currentKey = null
  let applying = Promise.resolve()
  let debounceTimer = null
  let watchPath = null

  function warn(message) {
    try {
      logger?.warn?.(message)
    } catch {
      /* logging must not break MCP lifecycle */
    }
  }

  function report(error, action) {
    const message = error && error.message ? String(error.message) : String(error)
    warn(`dsh-project-task: ${action}失败：${message}`)
    try {
      setMcpApplyError(message)
    } catch {
      /* state reporting is best effort */
    }
  }

  function clearError() {
    try {
      clearMcpApplyError()
    } catch {
      /* state reporting is best effort */
    }
  }

  async function stopCurrent() {
    if (registration) {
      const old = registration
      registration = null
      try {
        old.dispose?.()
      } catch (error) {
        warn(`dsh-project-task: 释放 MCP 注册失败：${error?.message || error}`)
      }
    }
    if (service) {
      const old = service
      service = null
      try {
        await old.close?.()
      } catch (error) {
        warn(`dsh-project-task: 停止 MCP HTTP 失败：${error?.message || error}`)
      }
    }
    currentKey = null
  }

  function registerService(config, started) {
    if (!mcpManager || typeof mcpManager.register !== 'function') {
      throw new Error('当前 DSH 缺少 mcpManager 服务，无法自动注册 MCP')
    }
    if (config.dshTransport === 'http') {
      return mcpManager.register('ptask', {
        transport: 'streamable-http',
        url: started.url,
        ...(config.http.token ? { headers: { Authorization: `Bearer ${config.http.token}` } } : {}),
      })
    }
    return mcpManager.register('ptask', {
      transport: 'stdio',
      command: process.execPath,
      args: [PTASK_BIN, 'mcp', 'serve'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    })
  }

  async function applyNow() {
    if (disposed) return
    let config
    try {
      config = readMcpConfig().config
    } catch (error) {
      report(error, '应用 MCP 配置')
      return
    }
    if (disposed) return

    if (!config.enabled) {
      await stopCurrent()
      clearError()
      return
    }

    const key = configKey(config)
    if (service && key === currentKey) {
      clearError()
      return
    }

    let started = null
    try {
      await stopCurrent()
      if (disposed) return
      started = await startHostMcpService({ config })
      if (disposed) {
        await started.close?.().catch(() => {})
        return
      }
      service = started
      if (!started.enabled) {
        service = null
        return
      }
      registration = registerService(config, started)
      currentKey = key
      clearError()
    } catch (error) {
      // If a new HTTP owner started in this attempt, release it before
      // reporting the failure; the old service is already stopped.
      if (service === started) await stopCurrent()
      report(error, '启动/注册 MCP 服务')
    }
  }

  function enqueueApply() {
    applying = applying.then(() => applyNow(), () => applyNow())
    return applying
  }

  function scheduleApply() {
    if (disposed) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      if (!disposed) void enqueueApply()
    }, debounceMs)
    debounceTimer.unref?.()
  }

  return {
    start() {
      if (disposed) return Promise.resolve()
      watchPath = mcpConfigPath()
      watchFile(watchPath, { interval: watchIntervalMs, persistent: false }, scheduleApply)
      return enqueueApply()
    },
    async dispose() {
      if (disposed) return
      disposed = true
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      if (watchPath) {
        unwatchFile(watchPath)
        watchPath = null
      }
      await applying.catch(() => {})
      await stopCurrent()
      clearError()
    },
    reload() {
      return enqueueApply()
    },
    whenIdle() {
      return applying
    },
  }
}
