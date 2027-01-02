#!/usr/bin/env node
/**
 * ptask-doc — version documentation/resource index entry (v0.6.0).
 *
 * index.md in docs/ptask/{version}/ is the resource pointer page for that
 * version. This CLI makes the pointer lifecycle explicit instead of
 * rule-based:
 *   list      merge/dedupe resource pointers across versions (or one version)
 *   supersede redirect an outdated living doc to its successor (old file is
 *             marked superseded + every index.md pointer is rewritten)
 *   scaffold  create the index.md skeleton for a version directory
 *
 * Entity ledger work stays in `ptask`; this entry never touches tasks.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_SELF = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const HELP = [
  'ptask-doc — Version documentation/resource index (index.md pointer management)',
  '',
  'Usage: ptask-doc <subcommand> [parameters] [--project DIR] [--json]',
  '',
  'Subcommands:',
  '  list [--version <code>] [--query <text>] [--json]',
  '      List version documentation resources; without --version, merges index.md pointers of all versions',
  '      and deduplicates by target path (latest version entry wins); also includes living documents in docs/proposals/',
  '  supersede <oldDoc> <newDoc> --reason "<text>" [--json]',
  '      Mark old document as superseded (frontmatter status/superseded-by + first-line notice), and batch-redirect pointers in all version index.md',
  '  scaffold <version> [--force] [--json]',
  '      Generate skeleton index.md for docs/ptask/{version}/ (skips if it already exists)',
  '',
  'Notes: Entity ledger (task/version/milestone) uses `ptask`; initialization/migration/backup uses `ptask-migrate`.',
]

function fail(code, message) {
  process.stderr.write(`[${code}] ${message}\n`)
  process.exitCode = 1
}

function write(text) {
  const value = String(text ?? '')
  process.stdout.write(value.endsWith('\n') ? value : `${value}\n`)
}

function resolveRoot(flags) {
  const explicit = flags.project !== undefined && flags.project !== true ? String(flags.project) : ''
  if (explicit) return path.resolve(explicit)
  let dir = process.cwd()
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(path.join(dir, 'docs', 'ptask'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}

function versionDirs(root) {
  const base = path.join(root, 'docs', 'ptask')
  let out = []
  try {
    out = readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^v[\w.+-]+$/.test(entry.name) && existsSync(path.join(base, entry.name, 'info.md')))
      .map((entry) => entry.name)
  } catch { /* no ledger yet */ }
  return out.sort((a, b) => {
    const pa = a.replace(/^v/, '').split('.').map(Number)
    const pb = b.replace(/^v/, '').split('.').map(Number)
    for (let i = 0; i < 3; i += 1) {
      const left = Number.isFinite(pa[i]) ? pa[i] : 0
      const right = Number.isFinite(pb[i]) ? pb[i] : 0
      if (left !== right) return left - right
    }
    return a.localeCompare(b)
  })
}

function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) return {}
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim()
  }
  return meta
}

function parseIndexEntries(root, version) {
  const file = path.join(root, 'docs', 'ptask', version, 'index.md')
  if (!existsSync(file)) return []
  const entries = []
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  let section = ''
  for (const line of lines) {
    const heading = /^##\s+(.*)$/.exec(line)
    if (heading) { section = heading[1].trim(); continue }
    if (!line.startsWith('|') || /指针/.test(line) || /^\|[\s-|]*\|$/.test(line)) continue
    const cells = line.split('|').map((cell) => cell.trim()).filter((cell) => cell !== '')
    if (cells.length < 3) continue
    const pointerRaw = (cells[2] || '').split(/\s+/)[0]
    if (!pointerRaw || !/\.(md|json|png|log)$/i.test(pointerRaw)) continue
    const resolved = pointerRaw.startsWith('docs/')
      ? path.join(root, ...pointerRaw.split('/'))
      : path.join(root, 'docs', 'ptask', version, ...pointerRaw.split('/'))
    entries.push({
      title: cells[0] || '',
      type: cells[1] || '',
      pointer: pointerRaw,
      status: cells[3] || '',
      note: cells[4] || '',
      updated: cells[5] || '',
      section,
      version,
      resolved,
    })
  }
  return entries
}

function proposalDocs(root) {
  const dir = path.join(root, 'docs', 'proposals')
  const out = []
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.md')) continue
    const abs = path.join(dir, name)
    const text = readFileSync(abs, 'utf8')
    const meta = parseFrontmatter(text)
    out.push({
      title: meta.title || name.replace(/\.md$/, ''),
      type: '方案',
      pointer: `docs/proposals/${name}`,
      status: meta.status || 'draft',
      note: meta.summary || '',
      updated: meta.updated || '',
      section: '方案与设计',
      version: null,
      resolved: abs,
    })
  }
  return out
}

function dedupe(entries) {
  const byPath = new Map()
  for (const entry of entries) {
    const key = path.resolve(entry.resolved).toLowerCase()
    const seen = byPath.get(key)
    if (!seen) {
      byPath.set(key, { ...entry, versions: entry.version ? [entry.version] : [] })
      continue
    }
    if (entry.version) seen.versions.push(entry.version)
    // later (higher) version entries win for pointer metadata
    if (entry.version && seen.version && entry.version > seen.version) {
      Object.assign(seen, { ...entry, versions: seen.versions })
    }
  }
  return [...byPath.values()]
}

function listCommand(root, flags) {
  const all = versionDirs(root)
  const rawWanted = flags.version !== undefined && flags.version !== true ? String(flags.version) : null
  const wanted = rawWanted ? (all.includes(rawWanted) ? rawWanted : (all.includes(`v${rawWanted}`) ? `v${rawWanted}` : rawWanted)) : null
  if (wanted && !all.includes(wanted)) {
    fail('NOT_FOUND', `版本目录不存在：docs/ptask/${wanted}（可用：${all.join('、') || '无'}）`)
    return
  }
  const versions = wanted ? [wanted] : all
  const entries = []
  for (const version of versions) entries.push(...parseIndexEntries(root, version))
  const proposals = proposalDocs(root).filter((doc) => !wanted || doc.status !== 'superseded')
  const merged = dedupe([...entries, ...proposals])
  const query = flags.query !== undefined && flags.query !== true ? String(flags.query) : null
  const filtered = query
    ? merged.filter((entry) => `${entry.title} ${entry.type} ${entry.pointer} ${entry.note}`.toLowerCase().includes(query.toLowerCase()))
    : merged
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, action: 'doc_list', root, versionsScanned: versions, count: filtered.length, resources: filtered }, null, 2)}\n`)
    return
  }
  if (!filtered.length) { write('没有匹配的文档资源。'); return }
  write(filtered.map((entry) => {
    const scope = entry.versions?.length ? `（版本: ${entry.versions.join('、')}）` : ''
    return `[${entry.status || '-'}] ${entry.pointer} — ${entry.title}${scope}${entry.note ? `；${entry.note}` : ''}`
  }).join('\n'))
}

function atomicWrite(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`)
  writeFileSync(tmp, text, 'utf8')
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      // renameSync may hit transient EPERM on Windows; retry after a short pause
      renameSync(tmp, file)
      return
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 + attempt * 20)
    }
  }
  throw new Error(`无法原子写入：${file}`)
}

function applySupersede(text, newPath, reason, at) {
  let out = text
  const banner = `> ⚠ 本文档已被 \`${newPath}\` 替代（${reason}）于 ${at}；本文件自此刻起只读，禁止再修改。`
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(out)
  if (fm) {
    let head = fm[1]
    head = /(^|\n)status:[^\n]*/.test(head)
      ? head.replace(/(^|\n)status:[^\n]*/, `$1status: superseded`)
      : `${head}\nstatus: superseded`
    head = /(^|\n)superseded-by:[^\n]*/.test(head)
      ? head.replace(/(^|\n)superseded-by:[^\n]*/, `$1superseded-by: ${newPath}`)
      : `${head}\nsuperseded-by: ${newPath}`
    out = `---\n${head}\n---${out.slice(fm[0].length)}`
    if (!/已被 .*替代/.test(out)) {
      const rest = out.slice(out.indexOf('---', 3) + 3).replace(/^\r?\n/, '')
      out = `${out.slice(0, out.indexOf('---', 3) + 3)}\n\n${banner}\n${rest}`
    }
  } else {
    out = `---\nstatus: superseded\nsuperseded-by: ${newPath}\n---\n\n${banner}\n${out}`
  }
  return out
}

function supersedeCommand(root, args, flags) {
  const positional = args.filter((value) => value !== true)
  const [oldRel, newRel] = positional
  const reason = flags.reason !== undefined && flags.reason !== true ? String(flags.reason) : ''
  if (!oldRel || !newRel) { fail('INVALID', '用法：ptask-doc supersede <旧文档> <新文档> --reason "说明"（路径相对项目根，如 docs/proposals/x.md）'); return }
  if (!reason) { fail('INVALID', 'supersede 必须 --reason "替代原因"'); return }
  const oldAbs = path.resolve(root, oldRel)
  const newAbs = path.resolve(root, newRel)
  if (!existsSync(oldAbs)) { fail('NOT_FOUND', `旧文档不存在：${oldRel}`); return }
  if (!existsSync(newAbs)) { fail('NOT_FOUND', `新文档不存在：${newRel}`); return }
  if (path.resolve(oldAbs) === path.resolve(newAbs)) { fail('INVALID', '新旧文档相同'); return }
  const at = new Date().toISOString()
  const oldText = readFileSync(oldAbs, 'utf8')
  writeFileSync(path.join(path.dirname(oldAbs), `.${path.basename(oldAbs)}.pre-supersede-${Date.now()}.bak`), oldText, 'utf8')
  atomicWrite(oldAbs, applySupersede(oldText, newRel, reason, at))
  const rewritten = []
  for (const version of versionDirs(root)) {
    const indexFile = path.join(root, 'docs', 'ptask', version, 'index.md')
    if (!existsSync(indexFile)) continue
    const text = readFileSync(indexFile, 'utf8')
    if (!text.includes(oldRel)) continue
    const count = text.split(oldRel).length - 1
    atomicWrite(indexFile, text.replaceAll(oldRel, newRel))
    rewritten.push({ version, file: `docs/ptask/${version}/index.md`, pointers: count })
  }
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, action: 'doc_supersede', old: oldRel, new: newRel, reason, supersededAt: at, indexRedirects: rewritten }, null, 2)}\n`)
    return
  }
  write([
    `已废弃 ${oldRel} → 指向 ${newRel}（${reason}）`,
    rewritten.length ? `已重定向 ${rewritten.length} 个版本 index.md：${rewritten.map((entry) => `${entry.version}(${entry.pointers} 处)`).join('、')}` : '没有版本 index.md 引用旧文档（无需重定向）',
    `备份：${path.join(path.dirname(oldAbs), '.').replace(root + path.sep, '')}/.pre-supersede-*.bak`,
  ].join('\n'))
}

function scaffoldCommand(root, args, flags) {
  const version = args.find((value) => value !== true)
  if (!version) { fail('INVALID', '用法：ptask-doc scaffold <版本号>（如 0.6.0 / v0.6.0）'); return }
  const code = version.startsWith('v') ? version : `v${version}`
  const dir = path.join(root, 'docs', 'ptask', code)
  if (!existsSync(path.join(dir, 'info.md'))) { fail('NOT_FOUND', `版本目录不存在：docs/ptask/${code}（先用 ptask-migrate/ptask 建版本）`); return }
  const file = path.join(dir, 'index.md')
  if (existsSync(file) && !flags.force) { fail('INVALID', `已存在：docs/ptask/${code}/index.md（--force 覆盖）`); return }
  const skeleton = [
    `# ${code} 资源索引`, '',
    '> 本文件是该版本的资源指针页：只登记"路径 + 状态 + 一句话说明"，不复制内容；',
    '> 被指向的方案/规划升级时整篇重写活文档（路径不变），本页指针保持有效。', '',
    '## 方案与设计（docs/proposals/ 活文档指针）', '',
    '| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |',
    '|---|---|---|---|---|---|',
    '', '## 开发规划（版本自有）', '',
    '| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |',
    '|---|---|---|---|---|---|',
    `| ${code} 开发规划 | 规划 | plan.md | draft | 里程碑/任务/验收口径 | ${new Date().toISOString().slice(0, 10)} |`,
    '', '## 验收与证据', '',
    '| 资源 | 类型 | 指针 | 状态 | 说明 | 更新 |',
    '|---|---|---|---|---|---|',
    '', '',
  ].join('\n')
  atomicWrite(file, skeleton)
  if (flags.json) { process.stdout.write(`${JSON.stringify({ ok: true, action: 'doc_scaffold', file: `docs/ptask/${code}/index.md` })}\n`); return }
  write(`已生成 docs/ptask/${code}/index.md 骨架`)
}

async function main(argv) {
  const parsed = (() => {
    // minimal arg parse (no ledger flags needed): keep --project/--version/--query/--reason/--force/--json
    const args = []
    const flags = {}
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i]
      if (arg === '--help' || arg === '-h') flags.help = true
      else if (arg === '--json') flags.json = true
      else if (arg === '--force') flags.force = true
      else if (arg === '--project') flags.project = argv[++i]
      else if (arg === '--version') flags.version = argv[++i]
      else if (arg === '--query') flags.query = argv[++i]
      else if (arg === '--reason') flags.reason = argv[++i]
      else if (arg.startsWith('--')) { flags[arg.slice(2)] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true }
      else args.push(arg)
    }
    return { command: args.shift() || null, args, flags }
  })()
  const flags = parsed.flags

  if (!parsed.command || flags.help) { process.stdout.write(`${HELP.join('\n')}\n`); return }
  const root = resolveRoot(flags)
  if (parsed.command === 'list') return listCommand(root, flags)
  if (parsed.command === 'supersede') return supersedeCommand(root, parsed.args, flags)
  if (parsed.command === 'scaffold') return scaffoldCommand(root, parsed.args, flags)
  fail('INVALID', `未知子命令：${parsed.command}。运行 ptask-doc --help 查看用法`)
}

await main(process.argv.slice(2))
