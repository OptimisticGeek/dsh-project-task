/**
 * Active task storage is the global SQLite database. The former file-backed
 * TodoStore was removed with project snapshot generation; legacy files are
 * only read by lib/database.js's one-time migration path.
 */
import path from 'node:path'
import { SqliteTodoStore } from './database.js'
import { STORE_VERSION, ARCHIVE_VERSION } from './model.js'

export { SqliteTodoStore }
export { writeAtomic } from './fs-store.js'

const stores = new Map()
export function storeFor(root, config) {
  // Include effective config so a project config edit never reuses a stale store instance.
  const key = `${path.resolve(root)}|${JSON.stringify(config)}`
  let store = stores.get(key)
  if (!store) {
    store = new SqliteTodoStore(path.resolve(root), config)
    stores.set(key, store)
  }
  return store
}

export const VERSIONS = { store: STORE_VERSION, archive: ARCHIVE_VERSION }
