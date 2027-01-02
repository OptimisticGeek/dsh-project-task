/**
 * T-0601: CLI-level bounded retry + per-operation hard timeout.
 *
 * Retry applies only to structured retryable CONFLICTs (lock acquisition
 * failures raised before any state mutation), at most 2 times by default,
 * waiting retryAfterMs. Non-retryable / terminal errors (version gates, token
 * mismatch) are never retried. The hard timeout releases every lock this
 * process still holds before failing, so a stuck operation cannot poison the
 * ledger for other sessions.
 */
import { releaseAllHeldLocksSync } from '../lock.js'
import { TodoError } from '../model.js'

export const DEFAULT_OP_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_RETRIES = 2

export function opTimeoutMs(env = process.env) {
  const raw = env?.PTASK_OP_TIMEOUT_MS
  if (raw === undefined || raw === '') return DEFAULT_OP_TIMEOUT_MS
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.floor(value)
}

export function maxRetries(env = process.env) {
  const value = Number(env?.PTASK_RETRY_MAX)
  if (!Number.isFinite(value) || value < 0) return DEFAULT_MAX_RETRIES
  return Math.min(5, Math.floor(value))
}

export function isRetryableError(error) {
  return Boolean(error && error.code === 'CONFLICT' && error.data && error.data.retryable === true)
}

export async function withOpTimeout(fn, { timeoutMs = opTimeoutMs(), env } = {}) {
  void env
  if (!(timeoutMs > 0)) return fn()
  let timer = null
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const releases = releaseAllHeldLocksSync()
      const releasedLocks = releases.filter((entry) => entry && entry.released === true).length
      reject(new TodoError('TIMEOUT', `操作超过硬超时 ${timeoutMs}ms，已主动释放持有的锁并中止`, {
        retryable: false,
        terminal: true,
        timeoutMs,
        releasedLocks,
        hint: '检查是否有卡死锁或孤儿进程：ptask doctor --repair；确需更长操作时间可调大 PTASK_OP_TIMEOUT_MS',
      }))
    }, timeoutMs)
  })
  try {
    return await Promise.race([Promise.resolve().then(fn), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function runWithResilience(fn, { timeoutMs = opTimeoutMs(), retries = maxRetries(), sleep = defaultSleep } = {}) {
  let attempt = 0
  for (;;) {
    try {
      return await withOpTimeout(fn, { timeoutMs })
    } catch (error) {
      if (!isRetryableError(error) || attempt >= retries) throw error
      const wait = Math.max(0, Math.min(Number(error.data?.retryAfterMs) || 100, 2_000))
      attempt += 1
      await sleep(wait)
    }
  }
}
