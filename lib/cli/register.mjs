/** Best-effort auto-registration after a successful project command. */
import path from 'node:path'
import { registerProject } from '../global-config.js'
import { storeFor } from '../store.js'

function displayNameFor(ctx, board) {
  const fromBoard = board && typeof board.project === 'string' ? board.project : ''
  const raw = fromBoard && fromBoard !== 'project' ? fromBoard : path.basename(ctx.root) || '未命名项目'
  return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120) || '未命名项目'
}

export async function registerCurrentProject(ctx) {
  const board = storeFor(ctx.root, ctx.config).readSync()
  const name = displayNameFor(ctx, board)
  return registerProject({ root: ctx.root, board: ctx.config.store.path, name })
}
