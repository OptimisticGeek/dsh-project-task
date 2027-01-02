import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { cleanupWorld, initProject, makeWorld, runCli } from '../test-support/detail-helpers.mjs'

function ok(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout)
}

function failJson(result, label) {
  assert.notEqual(result.status, 0, `${label}: unexpectedly succeeded`)
  const line = result.stderr.split(/\r?\n/).filter((value) => value.trim().startsWith('{')).pop()
  assert.ok(line, `${label}: expected JSON error on stderr, got: ${result.stderr}`)
  return JSON.parse(line)
}

test('T-0608/T-0600: unclosed version gate returns terminal structured error with escape commands; --force release parks blocked tasks and records audit', async () => {
  const world = await makeWorld()
  try {
    const root = await initProject(world, 'force-closeout')
    const run = (args) => runCli(world, root, [...args, '--by', 'tester', '--json'])
    ok(run(['version', 'create', 'v1.0.0', '--name', '当前版本', '--description', '目标/范围/验收口径', '--activate']), 'create v1')
    const m1 = ok(run(['milestone', 'create', '--name', '里程碑一', '--description', '目标', '--deliverable', '交付物']), 'm1').milestone
    const a = ok(run(['create', '--title', '被卡住的任务', '--milestone', m1.code]), 'create a').task.id
    ok(run(['start', a]), 'start a')
    ok(run(['block', a, '--reason', '等待外部依赖', '--waiting-on', 'client']), 'block a')
    ok(run(['version', 'create', 'v2.0.0', '--name', '下一版本', '--description', '目标/范围/验收口径']), 'create v2')
    const m2 = ok(run(['milestone', 'create', '--name', '里程碑二', '--version', 'v2.0.0', '--description', '目标', '--deliverable', '交付物']), 'm2').milestone
    const b = ok(run(['create', '--title', '下一版本任务', '--milestone', m2.code]), 'create b').task.id

    // Starting v2's task is refused with a terminal, non-retryable gate error carrying executable escape commands.
    const gate = failJson(run(['start', b]), 'start b while v1 unclosed')
    assert.equal(gate.ok, false)
    assert.equal(gate.code, 'CONFLICT')
    assert.equal(gate.retryable, false)
    assert.equal(gate.terminal, true)
    assert.equal(gate.gate, 'version-closure')
    assert.deepEqual(gate.unfinished, [a])
    assert.deepEqual(gate.unaccepted, [m1.code])
    assert.ok(typeof gate.hint === 'string' && gate.hint.length > 0)
    assert.ok(Array.isArray(gate.commands))
    assert.ok(gate.commands.some((cmd) => cmd.includes('ptask version release v1.0.0 --force --reason')))
    assert.ok(gate.commands.some((cmd) => cmd.includes('ptask version archive v1.0.0 --force --reason')))

    // Force release without a reason is refused.
    const noReason = failJson(run(['version', 'release', 'v1.0.0', '--force']), 'force without reason')
    assert.equal(noReason.code, 'INVALID')

    // Force release with reason: closes version, parks blocked task to 需求池, records audit.
    const forced = ok(run(['version', 'release', 'v1.0.0', '--force', '--reason', '客户要求先发火车，阻塞任务下版继续']), 'force release')
    assert.equal(forced.version.status, 'released')
    assert.equal(forced.forcedCloseout.forced, true)
    assert.equal(forced.forcedCloseout.reason, '客户要求先发火车，阻塞任务下版继续')
    assert.deepEqual(forced.forcedCloseout.parkedTasks, [{ id: a, from: m1.code, to: 'default' }])
    const auditPath = path.join(root, 'docs', 'ptask', '_meta', 'force-closeouts.json')
    assert.equal(forced.forcedCloseout.auditPath, auditPath)
    assert.equal(existsSync(auditPath), true, 'audit record written')
    const audit = JSON.parse(readFileSync(auditPath, 'utf8'))
    assert.equal(audit.length, 1)
    assert.equal(audit[0].version, 'v1.0.0')
    assert.equal(audit[0].action, 'release')
    assert.equal(audit[0].reason, '客户要求先发火车，阻塞任务下版继续')
    assert.deepEqual(audit[0].parkedTasks, [{ id: a, from: m1.code, to: 'default' }])

    // The blocked task kept its real status but no longer belongs to the closed version.
    const tasks = ok(run(['list', '--all']), 'list tasks').tasks
    const parked = tasks.find((task) => task.id === a)
    assert.equal(parked.status, 'blocked')
    assert.equal(parked.milestoneCode, 'default')

    // Train moves: starting v2's task now auto-activates v2.0.0.
    const started = ok(run(['start', b]), 'start b after force release')
    assert.equal(started.versionActivation.activated, 'v2.0.0')
    assert.equal(started.versionActivation.released, null, 'v1.0.0 was already released by the forced closeout')
  } finally {
    await cleanupWorld(world)
  }
})

test('T-0608: version archive --force parks blocked tasks, records audit and is idempotent', async () => {
  const world = await makeWorld()
  try {
    const root = await initProject(world, 'force-archive')
    const run = (args) => runCli(world, root, [...args, '--by', 'tester', '--json'])
    ok(run(['version', 'create', 'v3.0.0', '--name', '废弃规划', '--description', '目标/范围/验收口径']), 'create v3 planning')
    const m = ok(run(['milestone', 'create', '--name', '里程碑', '--version', 'v3.0.0', '--description', '目标', '--deliverable', '交付物']), 'milestone').milestone
    const t = ok(run(['create', '--title', '阻塞任务', '--milestone', m.code]), 'create task').task.id
    ok(run(['start', t]), 'start task')
    ok(run(['block', t, '--reason', '等待供应商', '--waiting-on', 'client']), 'block task')

    const archived = ok(run(['version', 'archive', 'v3.0.0', '--force', '--reason', '版本废弃，任务回需求池']), 'force archive')
    assert.equal(archived.version.status, 'archived')
    assert.equal(archived.forcedCloseout.forced, true)
    assert.deepEqual(archived.forcedCloseout.parkedTasks, [{ id: t, from: m.code, to: 'default' }])
    const tasks = ok(run(['list', '--all']), 'list').tasks
    assert.equal(tasks.find((task) => task.id === t).milestoneCode, 'default')

    // Second force archive is idempotent (no duplicate audit entry).
    const again = ok(run(['version', 'archive', 'v3.0.0', '--force', '--reason', '重复调用']), 'repeat force archive')
    assert.match(again.message, /已是 archived/)
    const audit = JSON.parse(readFileSync(path.join(root, 'docs', 'ptask', '_meta', 'force-closeouts.json'), 'utf8'))
    assert.equal(audit.length, 1, 'no duplicate audit entry on idempotent retry')
    assert.equal(audit[0].action, 'archive')
  } finally {
    await cleanupWorld(world)
  }
})

test('T-0600: reportError emits structured retryable/holder/hint fields in JSON and human-readable hints in text mode', async () => {
  const { reportError } = await import('../lib/cli/output.mjs')
  const { LockError } = await import('../lib/lock.js')
  const error = new LockError('CONFLICT', '索引同步锁被其他进程占用', {
    retryable: true, retryAfterMs: 120, holder: { pid: 4242, session: 'session-x' }, hint: '稍后重试；或运行 ptask doctor 查看锁状态',
  })
  const writeStderr = process.stderr.write
  let captured = ''
  const oldExit = process.exitCode
  try {
    process.stderr.write = (chunk) => { captured += String(chunk); return true }
    reportError(error, true)
    const payload = JSON.parse(captured.trim())
    assert.equal(payload.ok, false)
    assert.equal(payload.code, 'CONFLICT')
    assert.equal(payload.retryable, true)
    assert.equal(payload.retryAfterMs, 120)
    assert.equal(payload.holder.pid, 4242)
    assert.match(payload.hint, /doctor/)
    assert.equal(payload.data.retryable, true, 'raw data block retained')
    captured = ''
    reportError(error, false)
    assert.match(captured, /^\[CONFLICT\] 索引同步锁被其他进程占用/)
    assert.match(captured, /提示：稍后重试；或运行 ptask doctor 查看锁状态/)
  } finally {
    process.stderr.write = writeStderr
    process.exitCode = oldExit
  }
})
