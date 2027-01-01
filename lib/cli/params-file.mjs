/**
 * `--params-file <FILE>` — read this invocation's parameters from a JSON document.
 *
 * Why: long Chinese payloads on the command line are easy to mangle through pwsh/cmd
 * quoting; a JSON file keeps them verbatim. The file maps parameter names (without the
 * leading `--`) to values; command-line flags with the same name win. Every field is
 * validated against the command catalog before any handler runs, so a bad file fails
 * loudly instead of partially executing; errors name the file and the offending field
 * (or line/column for JSON syntax errors).
 */
import { existsSync, readFileSync } from 'node:fs'
import { TodoError } from '../model.js'
import { COMMANDS } from './catalog.mjs'

/** Invocation-level flags also accepted inside a params file. */
const GLOBAL_KINDS = { project: 'value', actor: 'value', json: 'boolean', 'no-sweep': 'boolean' }

function specName(spec) {
  return String(spec.name || spec).replace(/^--/, '').split(/\s+/)[0]
}

/** Kind map (value/boolean) for the resolved command+action, plus invocation flags. */
function collectKinds(commandName, action) {
  const command = COMMANDS.find((entry) => entry.name === commandName) || null
  const kinds = new Map()
  if (command) {
    for (const spec of command.flags || []) kinds.set(specName(spec), String(spec.name).includes('<') ? 'value' : 'boolean')
    const entry = (command.actions || []).find((candidate) => candidate.name === action)
    if (entry) for (const spec of entry.params || []) kinds.set(specName(spec), String(spec.name).includes('<') ? 'value' : 'boolean')
  }
  for (const [key, kind] of Object.entries(GLOBAL_KINDS)) kinds.set(key, kind)
  return kinds
}

/** (line X column Y) suffix for JSON.parse position errors. */
function locate(text, message) {
  let index = -1
  const match = /position (\d+)/.exec(String(message))
  if (match) index = Number(match[1])
  if (index < 0) {
    // Node 22+ drops "at position" but keeps a surrounding snippet in the message.
    const snippet = /\.\.\."([\s\S]*?)"\s+is not valid JSON/.exec(String(message))
    if (snippet) index = text.indexOf(snippet[1])
  }
  if (index < 0) return ''
  const before = text.slice(0, index)
  const line = before.split('\n').length
  const column = index - (before.lastIndexOf('\n') + 1) + 1
  return `（第 ${line} 行第 ${column} 列）`
}

/** Merge `--params-file` into flags; throws with file+field (or line/column) on any problem. */
export function applyParamsFile(commandName, action, flags) {
  const raw = flags['params-file']
  if (raw === undefined) return
  if (raw === true) throw new TodoError('INVALID', '--params-file 需要文件路径')
  const file = String(raw)
  if (!existsSync(file)) throw new TodoError('NOT_FOUND', `参数文件不存在：${file}`)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new TodoError('IO_ERROR', `参数文件读取失败：${file}：${error.message}`)
  }
  text = text.replace(/^\uFEFF/, '')
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    throw new TodoError('INVALID', `参数文件 JSON 解析失败：${file}${locate(text, error.message)}：${error.message}`)
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new TodoError('INVALID', `参数文件必须为 JSON 对象（字段名→值）：${file}`)
  }
  const kinds = collectKinds(commandName, action)
  const overridden = []
  for (const [rawKey, value] of Object.entries(doc)) {
    const key = String(rawKey).replace(/^--/, '')
    const kind = kinds.get(key)
    if (!kind) {
      const available = [...kinds.keys()].sort().join('、')
      throw new TodoError('INVALID', `参数文件存在未知字段 "${rawKey}"：${file}；该命令可用字段：${available}`)
    }
    if (kind === 'boolean') {
      if (typeof value !== 'boolean') throw new TodoError('INVALID', `参数文件字段类型不符 "${key}"：${file}；期望布尔值，实际 ${JSON.stringify(value)}`)
    } else if (Array.isArray(value)) {
      if (!value.every((item) => typeof item === 'string' || typeof item === 'number')) {
        throw new TodoError('INVALID', `参数文件字段类型不符 "${key}"：${file}；数组元素须为字符串或数字`)
      }
    } else if (typeof value !== 'string' && typeof value !== 'number') {
      throw new TodoError('INVALID', `参数文件字段类型不符 "${key}"：${file}；期望字符串/数字/字符串数组，实际 ${JSON.stringify(value)}`)
    }
    if (flags[key] !== undefined) {
      overridden.push(key)
      continue
    }
    flags[key] = value
  }
  if (overridden.length) {
    process.stderr.write(`ℹ 命令行同名参数优先，已忽略参数文件字段：${overridden.map((item) => '--' + item).join('、')}\n`)
  }
}
