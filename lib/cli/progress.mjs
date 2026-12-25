/** CLI entry for the read-only, periodically refreshed project progress link. */
import { TodoError } from '../model.js'
import { homeDir, loadRegistry, resolveDetailPort, registryEntry } from '../global-config.js'
import { ensureDetailService } from './detail.mjs'
import { registerCurrentProject } from './register.mjs'
import { bool, one } from './args.mjs'
import { write, writeJson } from './output.mjs'

export async function progressCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'link'
  if (action !== 'link') throw new TodoError('INVALID', `未知 progress 子命令：${action}。可用：link [--markdown] [--port N] [--session <会话id|短码>]`)
  const registered = await registerCurrentProject(ctx)
  const home = homeDir()
  const loaded = await loadRegistry({ home })
  const entry = registryEntry(loaded.config, registered.id)
  if (!entry) throw new TodoError('NO_PROJECT', '当前项目尚未登记，无法生成进度链接。')
  const portFlag = Object.hasOwn(flags, 'port') ? one(flags.port) : undefined
  const portInfo = resolveDetailPort({ flag: portFlag, env: process.env, config: loaded.config })
  const ensured = await ensureDetailService(portInfo.port)
  // Session-aware links let the read-only page resolve the current executor
  // and offer the optional "current session only" filter. Standalone callers
  // outside DSH have no session id and keep the plain project URL.
  const sessionRaw = Object.hasOwn(flags, 'session') ? one(flags.session) : String(process.env.DSH_SESSION_ID || '')
  const sessionId = String(sessionRaw || '').trim()
  const url = `http://127.0.0.1:${portInfo.port}/progress?id=${encodeURIComponent(registered.id)}${sessionId ? `&session=${encodeURIComponent(sessionId)}` : ''}`
  const projectName = entry.name || ctx.root.split(/[\\/]/).pop() || '项目'
  const markdown = `[${projectName} · 项目进度](${url})`
  if (bool(flags.json)) {
    writeJson({
      ok: true, action: 'progress_link', url, markdown, readOnly: true,
      port: portInfo.port, serviceStarted: ensured.started,
      project: { id: registered.id, name: projectName },
      session: sessionId || null,
      refresh: { visibleMs: 3000, hiddenMs: 10000, mode: 'poll' },
    })
  } else {
    write(bool(flags.markdown) ? markdown : url)
  }
}
