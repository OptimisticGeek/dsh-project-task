/** `ptask skills install` — install the bundled skill by symlink. */
import { TodoError } from '../model.js'
import { installSkill } from '../skills-install.js'
import { bool } from './args.mjs'
import { write, writeJson } from './output.mjs'

export async function skillsCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'install'
  if (action !== 'install') throw new TodoError('INVALID', `未知 skills 子命令：${action}（可用：install）`)
  const result = installSkill({ root: ctx.root })
  if (bool(flags.json)) writeJson(result)
  else write(result.message)
}
