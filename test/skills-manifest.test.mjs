import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { testEnv } from '../test-support/home.mjs'
import { cleanupLegacySkillLinks } from '../lib/skill-links.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN = path.join(ROOT, 'bin', 'ptask.mjs')
const MIGRATE_BIN = path.join(ROOT, 'bin', 'ptask-migrate.mjs')
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const SKILL = path.join(ROOT, 'skills', 'ptask-workflow', 'SKILL.md')
const DOC_WRITING = path.join(ROOT, 'skills', 'ptask-workflow', 'references', 'doc-writing.md')
const TESTING_REF = path.join(ROOT, 'skills', 'ptask-workflow', 'references', 'testing.md')
const ACCEPTANCE_REF = path.join(ROOT, 'skills', 'ptask-workflow', 'references', 'acceptance.md')
const TEAM_REF = path.join(ROOT, 'skills', 'ptask-workflow', 'references', 'team-parallel.md')

test('the new skill manifest is valid and thin; old skills and MCP stay retired', () => {
  assert.equal(existsSync(path.join(ROOT, 'skill')), false, 'old skill/ directory stays removed')
  assert.equal(existsSync(path.join(ROOT, 'lib', 'mcp')), false, 'MCP implementation is removed')
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.files.some((entry) => String(entry).startsWith('skill/')), false)
  assert.ok(pkg.files.includes('skills'), 'package ships the new skills/ source')

  const content = readFileSync(SKILL, 'utf8')
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/)
  assert.ok(match, 'SKILL.md has YAML frontmatter')
  const front = match[1]
  const body = match[2].trim()
  assert.match(front, /^name: ptask-workflow$/m)
  assert.match(front, /^version: \d+\.\d+\.\d+$/m)
  assert.match(front, /^version: 0\.5\.2$/m, 'skill version matches the project version v0.5.2')
  const description = front.match(/^description:\s*"?(.*?)"?$/m)
  assert.ok(description, 'description is present')
  assert.ok(description[1].length <= 320, `description stays within 320 chars (${description[1].length} chars)`)
  for (const phrase of ['ptask 项目开发生命周期协调', '版本→里程碑→任务', '建版本', '里程碑', '推进', '阻塞', '交接', '验收', '发版', '继续上次工作', 'ptask status', 'task list --ready', '纯查询', '不加载', '接管', '释放占用', '关闭里程碑', '验收证据', '签收', '版本说明', 'changelog', '版本/里程碑进度']) {
    assert.ok(description[1].includes(phrase), `description names the lifecycle, triggers and boundary: ${phrase}`)
  }
  // T-0575: 规则 10 实战守则指针入正文，细节在 references/ops-practice.md；上限相应放宽。
  assert.ok(body.length <= 1500, `skill body stays thin (${body.length} chars)`)
  assert.ok(body.includes('纯查询/解释/一次性只读检查不加载本技能'), 'skill body carries the routing boundary hint')
  for (const phrase of ['status --sessions', 'task start <id> --takeover', '进度页/看板以 `status` 为准']) {
    assert.ok(body.includes(phrase), `skill body routes the takeover/progress scenarios: ${phrase}`)
  }
  assert.doesNotMatch(content, /MCP|mcp|project-task-board|boss-communication|SuperAgent/, 'new skill is CLI-only and does not revive old skills')
  for (const phrase of ['version suggest', 'milestone list', '--accept-mode', '--evidence', '--sign-off', 'task complete', '--closeout']) {
    assert.ok(body.includes(phrase), `skill keeps core rule: ${phrase}`)
  }
  assert.ok(body.includes('7. **文档**'), 'skill adds the doc-writing rule as rule 7')
  for (const phrase of ['references/doc-writing.md', '只写最终态', '整篇重写', '--append', '同一事实只写一次', '按模板与篇幅']) {
    assert.ok(body.includes(phrase), `rule 7 keeps doc-writing constraint: ${phrase}`)
  }
  assert.ok(existsSync(DOC_WRITING), 'skills/ptask-workflow/references/doc-writing.md ships with the skill')
  const docWriting = readFileSync(DOC_WRITING, 'utf8')
  assert.doesNotMatch(docWriting, /MCP|mcp|project-task-board|boss-communication|SuperAgent/, 'references stay CLI-only too')
  for (const heading of ['五类文档', '硬规则', '模板', '错误 → 正确', '自检']) {
    assert.ok(docWriting.includes(heading), `doc-writing reference keeps section: ${heading}`)
  }
  for (const rule of ['只写最终状态', '整篇重写', '同一事实只写一次', '对照预期目标', '证据分层', '按模板与篇幅', '--append', '只在验收/发版/最终结果变化时重写']) {
    assert.ok(docWriting.includes(rule), `doc-writing reference keeps rule: ${rule}`)
  }

  assert.ok(body.includes('8. **测试**'), 'skill adds the testing rule as rule 8')
  for (const phrase of ['references/testing.md', '按改动选测', '浏览器层独立', '不计入全量', '非必要不用', '全量（不含浏览器）只在发版/里程碑验收/用户要求时', '子代理已测未变不重跑', '发版前必须全量测试通过']) {
    assert.ok(body.includes(phrase), `rule 8 keeps testing constraint: ${phrase}`)
  }
  assert.ok(existsSync(TESTING_REF), 'skills/ptask-workflow/references/testing.md ships with the skill')
  const testingRef = readFileSync(TESTING_REF, 'utf8')
  assert.doesNotMatch(testingRef, /MCP|mcp|project-task-board|boss-communication|SuperAgent/, 'testing reference stays CLI-only too')
  for (const phrase of ['跨项目通用', 'T0', 'T1', 'T2', 'T3', '子代理', '不重跑', '发版前硬门槛', '发版、发布、部署、对外交付之前', '全量测试', '没有自动化全量测试', '不得假设通过', '真实浏览器测试的使用规则', '触发条件', '反例', '日常不默认跑浏览器层', '范围不明', '不要默认全量', '不包含真实浏览器', '不计入全量']) {
    assert.ok(testingRef.includes(phrase), `testing reference keeps: ${phrase}`)
  }

  assert.ok(body.includes('9. **验收与并行**'), 'skill adds the acceptance/parallel rule as rule 9')
  for (const phrase of ['references/acceptance.md', 'team-parallel.md', '开发/自测≠验收', '测试通过≠验收通过≠用户签收']) {
    assert.ok(body.includes(phrase), `rule 9 keeps acceptance/parallel constraint: ${phrase}`)
  }
  assert.ok(existsSync(ACCEPTANCE_REF), 'skills/ptask-workflow/references/acceptance.md ships with the skill')
  const acceptanceRef = readFileSync(ACCEPTANCE_REF, 'utf8')
  for (const heading of ['验收主体独立', '验收标准来自用户原话与任务 goal', '用户视角验收', '运行态验收', '交付物清单', '错误 → 正确']) {
    assert.ok(acceptanceRef.includes(heading), `acceptance reference keeps section: ${heading}`)
  }
  for (const rule of ['测试通过 ≠ 验收通过 ≠ 用户签收', '不得写「全绿」', '决策卡', '凭据不落聊天', '完整运行周期']) {
    assert.ok(acceptanceRef.includes(rule), `acceptance reference keeps rule: ${rule}`)
  }
  assert.ok(existsSync(TEAM_REF), 'skills/ptask-workflow/references/team-parallel.md ships with the skill')
  const teamRef = readFileSync(TEAM_REF, 'utf8')
  for (const heading of ['台账唯一真相', '依赖语义与契约先行', '子代理协议', '负责人（lead）职责', '自检']) {
    assert.ok(teamRef.includes(heading), `team-parallel reference keeps section: ${heading}`)
  }
  for (const rule of ['soft', 'dependency update', '不绕过硬校验', '不得自称「唯一进度真相源」']) {
    assert.ok(teamRef.includes(rule), `team-parallel reference keeps rule: ${rule}`)
  }

  const result = spawnSync(process.execPath, [BIN, 'skill', 'status', '--json'], {
    cwd: ROOT, env: testEnv({ PTASK_ACTOR: 'tester', PTASK_SESSION: 'skills-manifest' }), encoding: 'utf8', windowsHide: true,
  })
  assert.equal(result.status, 5)
  assert.match(result.stderr, /未知命令：skill/)
  assert.doesNotMatch(result.stderr, /已移除|请改用/)
})

test('the doc-writing reference is readable through the installed skill directory link', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ptask-skill-refs-'))
  try {
    const result = spawnSync(process.execPath, [MIGRATE_BIN, 'skills', 'install', '--project', root, '--json'], {
      cwd: ROOT, env: testEnv({ PTASK_SESSION: 'skills-manifest' }), encoding: 'utf8', windowsHide: true,
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const installed = path.join(root, '.agents', 'skills', 'ptask-workflow')
    assert.equal(existsSync(path.join(installed, 'SKILL.md')), true, 'SKILL.md is reachable through the link')
    assert.equal(existsSync(path.join(installed, 'references', 'doc-writing.md')), true, 'references/ is reachable through the link')
    assert.equal(readFileSync(path.join(installed, 'references', 'doc-writing.md'), 'utf8'), readFileSync(DOC_WRITING, 'utf8'))
    assert.equal(existsSync(path.join(installed, 'references', 'acceptance.md')), true, 'acceptance reference is reachable through the link')
    assert.equal(existsSync(path.join(installed, 'references', 'team-parallel.md')), true, 'team-parallel reference is reachable through the link')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('legacy skill link cleanup removes only links into this plugin and keeps copies', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ptask-skill-links-'))
  try {
    const home = path.join(base, 'home')
    const root = path.join(base, 'project')
    const oldSource = path.join(base, 'dsh-project-todo', 'skill', 'project-task-board')
    mkdirSync(oldSource, { recursive: true })
    mkdirSync(path.join(home, '.dsh', 'skills'), { recursive: true })
    mkdirSync(path.join(root, '.agents', 'skills'), { recursive: true })
    const link = path.join(home, '.dsh', 'skills', 'project-task-board')
    symlinkSync(oldSource, link, process.platform === 'win32' ? 'junction' : 'dir')
    const copy = path.join(root, '.agents', 'skills', 'project-task-board')
    mkdirSync(copy, { recursive: true })
    writeFileSync(path.join(copy, 'SKILL.md'), 'user copy', 'utf8')

    const inspect = cleanupLegacySkillLinks({ root, home, repair: false })
    assert.equal(inspect.links.length, 1)
    assert.equal(inspect.removed.length, 0)
    assert.ok(existsSync(link))
    assert.ok(existsSync(copy))

    const repaired = cleanupLegacySkillLinks({ root, home, repair: true })
    assert.equal(repaired.removed.length, 1)
    assert.equal(existsSync(link), false)
    assert.ok(existsSync(oldSource), 'source directory is never deleted')
    assert.ok(existsSync(path.join(copy, 'SKILL.md')), 'user copy is never deleted')
    assert.ok(repaired.copies.some((entry) => entry.path === copy))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
