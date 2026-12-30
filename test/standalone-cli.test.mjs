import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanupWorld, freePort, makeWorld } from '../test-support/detail-helpers.mjs'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

/** Deliberately minimal environment: no DSH, Electron, plugin host or task-mode variables. */
function externalToolEnv(world, extra = {}) {
  const env = { HOME: world.home, USERPROFILE: world.home, PTASK_DETAIL_AUTOSTART: '0', PTASK_DAEMON: '0' }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PATH', 'TEMP', 'TMP', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  // Simulate another AI coding tool's environment rather than DSH.
  env.CODEX_HOME = path.join(world.home, '.codex')
  env.CLAUDE_CODE_ENTRYPOINT = 'cli'
  return { ...env, ...extra }
}

function run(world, cwd, args, extra = {}) {
  const env = externalToolEnv(world, extra)
  assert.equal(Object.keys(env).some((key) => key.startsWith('DSH_') || key === 'ELECTRON_RUN_AS_NODE'), false)
  return spawnSync(process.execPath, [BIN, ...args], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 20_000 })
}

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return result.stdout
}

test('ptask core works end-to-end outside DSH and without task mode, and progress opens as a plain browser URL', async () => {
  const world = await makeWorld()
  let servicePid = null
  try {
    const root = path.join(world.projects, 'standalone-ledger')
    await mkdir(root, { recursive: true })
    const gitConfig = spawnSync('git', ['config', '--file', path.join(world.home, '.gitconfig'), 'user.name', 'ExternalToolUser'], { encoding: 'utf8', windowsHide: true })
    assert.equal(gitConfig.status, 0, gitConfig.stderr)

    const help = ok(run(world, root, ['--help']), 'standalone help')
    assert.match(help, /ptask <命令>/)
    assert.doesNotMatch(help, /DSH|任务模式|superagent|worktree/, 'default help for external tools presents generic ptask core only')
    ok(run(world, root, ['init']), 'init without DSH')
    const who = JSON.parse(ok(run(world, root, ['whoami', '--json']), 'whoami without DSH'))
    assert.equal(who.actor, 'ExternalToolUser')
    assert.equal(who.tool, 'codex', 'optional tool hint recognizes another AI tool')

    const created = JSON.parse(ok(run(world, root, ['create', '--title', '在别的 AI 工具里建单', '--priority', 'P1', '--json']), 'create'))
    assert.equal(created.ok, true)
    assert.equal(created.task.createdBy, 'ExternalToolUser')
    const id = created.task.id
    ok(run(world, root, ['start', id, '--json']), 'start')
    ok(run(world, root, ['note', 'progress', id, '接口已完成，正在验证边界输入', '--json']), 'note progress')
    ok(run(world, root, ['note', 'decision', id, '采用 SQLite 单库，不引入外部服务', '--json']), 'note decision')
    const done = JSON.parse(ok(run(world, root, ['done', id, '--version', 'v1.0.0', '--evidence', '单元测试 35/35 通过；边界输入验证完成。', '--json']), 'done'))
    assert.equal(done.ok, true)
    const ready = JSON.parse(ok(run(world, root, ['ready', '--limit', '3', '--json']), 'ready'))
    assert.deepEqual(ready.tasks || [], [], 'completed task left the queue')
    const show = JSON.parse(ok(run(world, root, ['show', id, '--json', '--full']), 'show full'))
    assert.equal(show.task.doneVersion, 'v1.0.0')
    assert.equal(show.task.context.progress, '接口已完成，正在验证边界输入')
    ok(run(world, root, ['admin', 'archive', id, '--json']), 'archive')
    const second = JSON.parse(ok(run(world, root, ['create', '--title', '进度页仍可查看的项目', '--json']), 'second'))
    assert.equal(second.ok, true)

    // Task-mode leader policy is removed: the old policy adapter is a loud
    // removal and is never loaded by core commands.
    const policy = run(world, root, ['policy', 'show', '--json'])
    assert.equal(policy.status, 5, 'the retired policy adapter is removed')
    assert.match(policy.stderr, /已移除/)

    // Plain loopback HTTP progress URL that any browser can open, with no DSH host.
    const port = await freePort()
    const linked = JSON.parse(ok(run(world, root, ['progress', 'link', '--json'], { PTASK_PORT: String(port) }), 'progress link'))
    assert.equal(linked.ok, true)
    assert.deepEqual(linked.refresh, { visibleMs: 3000, hiddenMs: 10000, mode: 'poll' })
    assert.equal(linked.url, `http://127.0.0.1:${port}/progress?id=${encodeURIComponent(linked.project.id)}`)
    assert.equal(linked.session, null, 'standalone callers without a session keep the plain project URL')
    const sessionLinked = JSON.parse(ok(run(world, root, ['progress', 'link', '--json', '--session', 'session-external-demo'], { PTASK_PORT: String(port) }), 'progress link with session'))
    assert.equal(sessionLinked.session, 'session-external-demo')
    assert.equal(sessionLinked.url, `http://127.0.0.1:${port}/progress?id=${encodeURIComponent(linked.project.id)}&session=session-external-demo`)
    assert.ok(sessionLinked.markdown.includes(sessionLinked.url))
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()
    servicePid = health.service?.pid ?? health.pid ?? null
    assert.equal(health.ok, true)
    // R16 route A (boss-approved): the service is no longer purely read-only —
    // it exposes two restricted localhost write endpoints; reads stay read-only.
    assert.equal(health.readOnly, false)
    assert.deepEqual(health.restrictedWrites, ['/api/boss-instruction', '/api/task-action'])
    const projection = await (await fetch(`http://127.0.0.1:${port}/api/progress?id=${encodeURIComponent(linked.project.id)}`)).json()
    assert.equal(projection.ok, true)
    assert.equal(projection.project.name, 'standalone-ledger')
    assert.equal(projection.tasks.length, 1)
    assert.equal(projection.tasks[0].title, '进度页仍可查看的项目')
    assert.equal(projection.counts.done + projection.counts.open >= 1, true)
    const html = await (await fetch(linked.url)).text()
    assert.match(html, /\/assets\/progress\.js/)
    assert.doesNotMatch(html, /dsh-project-task\/client|sidebarRight|task-mode/)
  } finally {
    if (servicePid) {
      try { process.kill(servicePid) } catch { /* already stopped */ }
    }
    await cleanupWorld(world)
  }
})
