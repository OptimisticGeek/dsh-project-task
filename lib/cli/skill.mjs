/**
 * CLI surface over `../skills.js`: install every catalog skill into the
 * directories each AI coding tool scans. The same multi-skill primitives back
 * the Web "first run" panel, so both surfaces always agree about targets,
 * skills and state.
 */
import os from 'node:os'
import path from 'node:path'
import { TodoError } from '../model.js'
import { bool, list, one } from './args.mjs'
import { write, writeJson } from './output.mjs'
import {
  SKILL_NAMES,
  SKILL_SOURCE,
  SKILL_TARGETS,
  SKILLS,
  installSkills,
  removeSkills,
  skillStatus,
} from '../skills.js'

function selectedTargets(flags) {
  const raw = list(flags.targets)
  if (!raw.length || raw.includes('all')) return SKILL_TARGETS
  const targets = [...new Set(raw)]
  const unknown = targets.filter((name) => !SKILL_TARGETS.includes(name))
  if (unknown.length) throw new TodoError('INVALID', `未知技能目标：${unknown.join('、')}`)
  return targets
}

function selectedSkills(flags) {
  const raw = [...list(flags.skills), ...list(flags.skill)]
  if (!raw.length || raw.includes('all')) return SKILL_NAMES
  const skills = [...new Set(raw)]
  const unknown = skills.filter((name) => !SKILL_NAMES.includes(name))
  if (unknown.length) throw new TodoError('INVALID', `未知技能：${unknown.join('、')}（可用：${SKILL_NAMES.join('、')}）`)
  return skills
}

function catalog() {
  return SKILLS.map(({ name, source }) => ({ name, source }))
}

function resultLabel(item) {
  return `${item.target || item.name}/${item.skill || item.name}`
}

function resultLines(results) {
  return results.map((item) => {
    const state = item.state || (item.removed ? 'removed' : 'skipped')
    const suffix = item.error ? ` — ${item.error}` : ''
    return `  ${resultLabel(item).padEnd(34)} ${state.padEnd(8)} ${item.path}${suffix}`
  })
}

export async function skillCommand(ctx, flags) {
  const action = (ctx.positional && ctx.positional[0]) || 'status'
  const home = one(flags.home) ? path.resolve(String(one(flags.home))) : os.homedir()
  const targets = selectedTargets(flags)
  const skills = selectedSkills(flags)

  if (action === 'install') {
    if (bool(flags.copy)) throw new TodoError('INVALID', '技能安装只支持指向插件源码的软链接，已取消 --copy 副本模式')
    const results = installSkills(ctx.root, home, targets, { force: bool(flags.force), skills })
    if (bool(flags.json)) {
      writeJson({ ok: true, action: 'skill_install', source: SKILL_SOURCE, skills: catalog(), results })
    } else {
      write([`技能安装结果：`, ...resultLines(results)].join('\n'))
    }
    const failed = results.filter((item) => item.state !== 'linked')
    if (failed.length) {
      const code = failed.some((item) => item.state === 'conflict') ? 'CONFLICT' : 'LINK_FAILED'
      throw new TodoError(code, `部分技能未安装：${failed.map((item) => `${resultLabel(item)} ${item.state}`).join('、')}`)
    }
    return
  }

  if (action === 'status') {
    const report = skillStatus(ctx.root, home, targets, { skills })
    if (bool(flags.json)) {
      writeJson({ ok: true, action: 'skill_status', source: SKILL_SOURCE, skills: catalog(), results: report })
      return
    }
    const lines = [`技能源：`, ...catalog().map((item) => `  ${item.name.padEnd(22)} ${item.source}`)]
    for (const row of report) {
      if (row.skills.length) {
        for (const item of row.skills) lines.push(`  ${`${row.name}/${item.name}`.padEnd(34)} ${item.state.padEnd(8)} ${item.path}`)
      } else {
        lines.push(`  ${row.name.padEnd(34)} ${String(row.state).padEnd(8)}`)
      }
    }
    write(lines.join('\n'))
    return
  }

  if (action === 'remove') {
    const results = removeSkills(ctx.root, home, targets, { skills })
    if (bool(flags.json)) {
      writeJson({ ok: true, action: 'skill_remove', skills: catalog(), results })
      return
    }
    write(resultLines(results).join('\n'))
    return
  }

  throw new TodoError('INVALID', `未知 skill 子命令：${action}（install/status/remove）`)
}

/** Non-printing status used by `ptask doctor`. */
export function skillReport(ctx, flags) {
  const home = one(flags.home) ? path.resolve(String(one(flags.home))) : os.homedir()
  return {
    source: SKILL_SOURCE,
    skills: catalog(),
    results: skillStatus(ctx.root, home, selectedTargets(flags), { skills: selectedSkills(flags) }),
  }
}

export { SKILL_SOURCE }
