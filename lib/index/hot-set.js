/**
 * Hot-version scope (1 + N + 1) and the user-adjustable N setting.
 *
 *   hot = { active version } ∪ { N most recently active other versions } ∪ { demand pool }
 *
 * N comes from the plugin-wide setting file `~/.config/ptask/hot-versions.json`
 * (env PTASK_HOT_VERSIONS overrides for tests/ops); default 3, allowed 0..20.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decodeDocument } from '../docs/codec.js'
import { DOCS_DIR, versionLocation } from '../docs/layout.js'

export const DEFAULT_HOT_VERSIONS = 3
export const MAX_HOT_VERSIONS = 20

function settingsFile(home) {
  return path.join(home, '.config', 'ptask', 'hot-versions.json')
}

function normalizeHotCount(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null
  if (typeof value === 'string' && value.trim() === '') return null
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0 || n > MAX_HOT_VERSIONS) return null
  return n
}

/** Effective N: env override (tests/ops) > plugin settings file > default 3. */
export function readHotVersionCount({ home = os.homedir(), env = process.env } = {}) {
  if (env && env.PTASK_HOT_VERSIONS !== undefined && env.PTASK_HOT_VERSIONS !== '') {
    const n = normalizeHotCount(env.PTASK_HOT_VERSIONS)
    if (n !== null) return n
  }
  try {
    const raw = JSON.parse(readFileSync(settingsFile(home), 'utf8'))
    const n = normalizeHotCount(raw && raw.hotVersions)
    if (n !== null) return n
  } catch { /* default */ }
  return DEFAULT_HOT_VERSIONS
}

/** Persist N from the plugin settings page; rejects values outside 0..20. */
export function writeHotVersionCount(value, { home = os.homedir() } = {}) {
  const n = normalizeHotCount(value)
  if (n === null) throw new Error(`活跃索引版本数 N 必须是 0–${MAX_HOT_VERSIONS} 之间的整数，收到：${String(value)}`)
  const file = settingsFile(home)
  mkdirSync(path.dirname(file), { recursive: true })
  const payload = { version: 1, hotVersions: n, updatedAt: new Date().toISOString() }
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return { hotVersions: n, path: file, updatedAt: payload.updatedAt }
}

function newestMtimeMs(dir) {
  let newest = 0
  const walk = (current) => {
    let entries
    try { entries = readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        try { newest = Math.max(newest, statSync(full).mtimeMs) } catch { /* ignore */ }
      }
    }
  }
  walk(dir)
  return newest
}

function ms(value) {
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

/** List version directories with their parsed summary and activity timestamp. */
export function scanVersions(root, config) {
  const base = path.join(root, ...DOCS_DIR.split('/'))
  const out = []
  let dirs = []
  try { dirs = readdirSync(base, { withFileTypes: true }) } catch { return out }
  for (const entry of dirs) {
    if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name.startsWith('.')) continue
    const infoPath = path.join(base, entry.name, 'info.md')
    if (!existsSync(infoPath)) continue
    let version = null
    try {
      const text = readFileSync(infoPath, 'utf8')
      version = decodeDocument('version', text, versionLocation(entry.name))
    } catch { continue }
    const dir = path.join(base, entry.name)
    const activity = Math.max(newestMtimeMs(dir), ms(version.updatedAt), ms(version.releasedAt), ms(version.activatedAt), ms(version.createdAt))
    out.push({
      id: version.code,
      name: version.name,
      status: version.status,
      order: Number(version.order) || 0,
      activatedAt: version.activatedAt || null,
      createdAt: version.createdAt || null,
      releasedAt: version.releasedAt || null,
      activity,
      doc: version,
    })
  }
  return out
}

/**
 * Resolve the active set: active version (if any) + N most recently active
 * other versions + the always-hot demand pool. Returns ordered version ids
 * (active first) and a Set for path routing.
 */
export function computeHotSet(root, config, { home = os.homedir(), env = process.env, n } = {}) {
  const limit = n === undefined ? readHotVersionCount({ home, env }) : normalizeHotCount(n) ?? DEFAULT_HOT_VERSIONS
  const versions = scanVersions(root, config)
  const active = versions.find((entry) => entry.status === 'active') || null
  const others = versions.filter((entry) => !active || entry.id !== active.id)
    .sort((left, right) => right.activity - left.activity || left.order - right.order || String(left.id).localeCompare(String(right.id)))
  const picked = others.slice(0, limit)
  const ordered = [...(active ? [active] : []), ...picked]
  return {
    n: limit,
    active: active ? active.id : null,
    hotVersions: ordered.map((entry) => entry.id),
    hotSet: new Set(ordered.map((entry) => entry.id)),
    versions,
    pool: true,
  }
}

/** True when a classified path belongs to the hot scope (pool is always hot). */
export function inHotScope(location, hotSet) {
  if (!location) return false
  if (!location.versionId) return true // _pool/default
  return hotSet.has(location.versionId)
}
