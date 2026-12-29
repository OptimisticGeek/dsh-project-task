import test from 'node:test'
import assert from 'node:assert/strict'
import { testEnv } from '../test-support/home.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act, getPeople, getState, getTask, repairPeople } from '../lib/service.js'
import { storeFor } from '../lib/store.js'
import { normalizeConfig } from '../lib/config.js'
import { initOrg } from '../lib/org.js'

const CONFIG = normalizeConfig({
  version: { auto: false, require: false },
})

const ACTOR = 'codex:alice'
const PERSON = 'alice'

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-person-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function call(root, payload) {
  return act(root, CONFIG, { by: ACTOR, ...payload }, ACTOR)
}

function create(root, title, extra = {}) {
  return call(root, { action: 'create', title, ...extra })
}

function start(root, id) {
  return call(root, { action: 'start', id })
}

function done(root, id, extra = {}) {
  return call(root, { action: 'done', id, evidence: '用例通过', ...extra })
}

function gitAvailable() {
  try {
    return spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0
  } catch {
    return false
  }
}

test('service stores person in createdBy/holder/doneBy while history keeps the actor', async () => {
  await withRoot(async (root) => {
    await initOrg(root, CONFIG)
    const plain = await create(root, '普通任务')
    assert.equal(plain.task.createdBy, PERSON)
    assert.equal(plain.task.holder, PERSON, 'service create assigns the current person as the default owner')

    const assigned = await create(root, '显式负责人', { person: PERSON, holder: 'zhangsan' })
    assert.equal(assigned.task.createdBy, PERSON)
    assert.equal(assigned.task.holder, 'zhangsan')

    const claimed = await call(root, { action: 'claim', id: plain.task.id, holder: 'zhangsan' })
    assert.equal(claimed.board.tasks.find((task) => task.id === plain.task.id).holder, 'zhangsan')
    assert.equal(claimed.board.tasks.find((task) => task.id === plain.task.id).claimedBy, 'zhangsan')

    // release compares against the holder, so a different person needs --force
    await call(root, { action: 'release', id: plain.task.id, force: true })
    await start(root, plain.task.id)
    const finished = await done(root, plain.task.id)
    assert.equal(finished.board.tasks.find((task) => task.id === plain.task.id).doneBy, PERSON)

    const detail = await getTask(root, CONFIG, plain.task.id)
    assert.equal(detail.task.doneBy, PERSON)
    assert.equal(detail.history[0].by, ACTOR, 'history.by 仍是工具身份 actor')
  })
})

test('getPeople merges board people with the current person, sorted and deduplicated', async () => {
  await withRoot(async (root) => {
    await create(root, 'A')
    await create(root, 'B', { person: PERSON, holder: 'bob' })
    await create(root, 'C', { person: 'carol', holder: 'dave' })
    const { person, people } = await getPeople(root, CONFIG, { person: PERSON })
    assert.equal(person, PERSON)
    const names = people.map((entry) => entry.name)
    assert.deepEqual(names, [...names].sort((left, right) => left.localeCompare(right, 'zh-CN')))
    assert.deepEqual(names, ['alice', 'bob', 'carol', 'dave'])
    const alice = people.find((entry) => entry.name === 'alice')
    assert.equal(alice.source, 'me')
    assert.equal(alice.active, 2, 'alice 创建了 T-0001 且创建了 T-0002（person=alice）')
    assert.equal(alice.related, 2)
    const bob = people.find((entry) => entry.name === 'bob')
    assert.equal(bob.source, 'task')
    assert.equal(bob.active, 1)
    // A done task counts as done, not active; createdBy/doneBy of one task count once.
    await start(root, 'T-0001')
    await done(root, 'T-0001')
    const after = await getPeople(root, CONFIG, { person: PERSON })
    const aliceAfter = after.people.find((entry) => entry.name === 'alice')
    assert.equal(aliceAfter.done, 1)
    assert.equal(aliceAfter.active, 1)
    assert.equal(aliceAfter.related, 2)
  })
})

test('getPeople merges case variants of the same git author', async (t) => {
  await withRoot(async (root) => {
    if (!gitAvailable()) return t.skip('git 不可用')
    const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8', windowsHide: true })
    if (init.status !== 0) return t.skip('git init 失败')
    const commit = spawnSync(
      'git',
      ['-C', root, '-c', 'user.name=OptimisticGeek', '-c', 'user.email=git@example.com', 'commit', '--allow-empty', '-m', 'seed'],
      { encoding: 'utf8', windowsHide: true },
    )
    if (commit.status !== 0) return t.skip('git commit 失败')

    await create(root, 'A', { person: 'OptimisticGeek', holder: 'OptimisticGeek' })
    await create(root, 'B', { person: 'OptimisticGeek', holder: 'OptimisticGeek' })
    // Simulate a legacy/imported row with different casing.
    const store = storeFor(root, CONFIG)
    await store.mutate('test', 'tester', (board) => {
      const task = board.tasks.find((entry) => entry.title === 'B')
      task.holder = 'optimisticgeek'
      return { changedTasks: [task.id] }
    })

    const { people } = await getPeople(root, CONFIG, { person: 'optimisticGeek' })
    const matches = people.filter((entry) => entry.name.toLowerCase() === 'optimisticgeek')
    assert.equal(matches.length, 1, '同一人不应出现两条')
    assert.equal(matches[0].name, 'optimisticGeek', '当前操作人的大小写优先')
    assert.equal(matches[0].source, 'me')
    assert.equal(matches[0].active, 2, '两条任务都应计入同一人')
  })
})

test('create and claim reject owners outside git history', async (t) => {
  await withRoot(async (root) => {
    if (!gitAvailable()) return t.skip('git 不可用')
    const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8', windowsHide: true })
    if (init.status !== 0) return t.skip('git init 失败')
    const commit = spawnSync(
      'git',
      ['-C', root, '-c', 'user.name=GoodPerson', '-c', 'user.email=git@example.com', 'commit', '--allow-empty', '-m', 'seed'],
      { encoding: 'utf8', windowsHide: true },
    )
    if (commit.status !== 0) return t.skip('git commit 失败')
    await assert.rejects(create(root, '非法', { person: 'GoodPerson', holder: 'bad:tool' }), /git 记录中的人员/)
    const ok = await create(root, '合法', { person: 'GoodPerson', holder: 'GoodPerson' })
    assert.equal(ok.task.holder, 'GoodPerson')
    await assert.rejects(call(root, { action: 'claim', id: ok.task.id, holder: 'bad:tool' }), /git 记录中的人员/)
  })
})

test('assignment actions treat holder casing variants as the same person and keep one stored spelling', async () => {
  await withRoot(async (root) => {
    const created = await create(root, '大小写认领', { person: 'Alice', holder: 'Alice' })
    assert.equal(created.task.holder, 'Alice')
    // Another person may directly claim a task that has not started; ownership transfers.
    const second = await create(root, '开放认领', { person: 'Alice', holder: 'Alice' })
    const taken = await call(root, { action: 'claim', id: second.task.id, holder: 'Bob', person: 'Bob' })
    const takenTask = taken.board.tasks.find((task) => task.id === second.task.id)
    assert.equal(takenTask.holder, 'Bob')
    assert.equal(takenTask.claimedBy, 'Bob')
    assert.equal(takenTask.status, 'doing')
    assert.equal(takenTask.createdBy, 'Alice')
    // The same person may start, release and complete with any casing; storage keeps the original spelling.
    const started = await call(root, { action: 'start', id: created.task.id, holder: 'alice', person: 'alice' })
    assert.equal(started.task.status, 'doing')
    assert.equal(started.task.holder, 'Alice')
    assert.equal(started.task.claimedBy, 'Alice')
    const released = await call(root, { action: 'release', id: created.task.id, person: 'ALICE' })
    assert.equal(released.board.tasks.find((task) => task.id === 'T-0001').holder, null)
    assert.equal(released.board.tasks.find((task) => task.id === 'T-0001').releasedBy, 'Alice')
    await call(root, { action: 'start', id: created.task.id, holder: 'aLiCe', person: 'aLiCe' })
    const finished = await call(root, { action: 'done', id: created.task.id, evidence: '通过', version: 'v1', person: 'alice' })
    const task = finished.board.tasks.find((entry) => entry.id === 'T-0001')
    assert.equal(task.doneBy, 'Alice')
    assert.equal(task.holder, 'Alice')
    const names = [task.createdBy, task.claimedBy, task.doneBy, task.releasedBy, task.holder].filter(Boolean)
    assert.deepEqual([...new Set(names)], ['Alice'])
  })
})

test('getState projects one canonical casing for legacy mixed-case task rows', async () => {
  await withRoot(async (root) => {
    await create(root, '旧数据甲', { person: 'Alice', holder: 'Alice' })
    await create(root, '旧数据乙', { person: 'Alice', holder: 'Alice' })
    const store = storeFor(root, CONFIG)
    await store.mutate('test', 'tester', (board) => {
      board.tasks[0].holder = 'alice'
      board.tasks[0].claimedBy = 'ALICE'
      board.tasks[1].createdBy = 'alice'
      return { changedTasks: ['T-0001', 'T-0002'] }
    })
    const state = await getState(root, CONFIG, { cwd: root })
    const first = state.board.tasks.find((task) => task.id === 'T-0001')
    const second = state.board.tasks.find((task) => task.id === 'T-0002')
    assert.equal(first.holder, 'alice')
    assert.equal(first.claimedBy, 'alice')
    assert.equal(first.createdBy, 'alice')
    assert.equal(second.createdBy, 'alice')
    assert.equal(second.holder, 'alice')
    const { people } = await getPeople(root, CONFIG, { person: 'Alice' })
    const matches = people.filter((entry) => entry.name.toLowerCase() === 'alice')
    assert.equal(matches.length, 1)
    assert.equal(matches[0].related, 2, 'both legacy rows count under one person')
  })
})

test('repairPeople canonicalizes case variants, not only invalid names', async (t) => {
  await withRoot(async (root) => {
    if (!gitAvailable()) return t.skip('git 不可用')
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root, windowsHide: true }).status, 0)
    const commit = spawnSync('git', ['-C', root, '-c', 'user.name=GoodPerson', '-c', 'user.email=git@example.com', 'commit', '--allow-empty', '-m', 'seed'], { windowsHide: true })
    if (commit.status !== 0) return t.skip('git commit 失败')
    await create(root, '甲', { person: 'GoodPerson', holder: 'GoodPerson' })
    await call(root, { action: 'start', id: 'T-0001', person: 'GoodPerson' })
    await call(root, { action: 'done', id: 'T-0001', person: 'GoodPerson', version: 'v1', evidence: '通过' })
    const store = storeFor(root, CONFIG)
    await store.mutate('test', 'tester', (board) => {
      const task = board.tasks[0]
      task.holder = 'goodperson'
      task.createdBy = 'GOODPERSON'
      task.claimedBy = 'Goodperson'
      task.doneBy = 'goodPerson'
      task.releasedBy = 'auto'
      return { changedTasks: [task.id] }
    })
    const argv = spawnSync(process.execPath, [new URL('../test-support/legacy-cli.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '--root', root, 'admin', 'repair-people', '--person', 'goodPerson', '--json'], { encoding: 'utf8', windowsHide: true, env: testEnv() })
    assert.equal(argv.status, 0, argv.stderr)
    const report = JSON.parse(argv.stdout)
    assert.equal(report.person, 'goodPerson')
    assert.ok(report.changes.some((change) => change.field === 'holder' && change.from === 'goodperson'))
    const stored = await store.read()
    const task = stored.tasks[0]
    assert.deepEqual([task.holder, task.createdBy, task.claimedBy, task.doneBy].filter(Boolean), ['goodPerson', 'goodPerson', 'goodPerson', 'goodPerson'])
    assert.equal(task.holder, 'goodPerson', 'stored casing matches requested canonical spelling')
    assert.equal(task.releasedBy, 'auto', 'system person values (auto-reclaim facts) are never rewritten')

    // Archived rows are read surfaces too: repair must reach them.
    const cli = (args) => spawnSync(process.execPath, [new URL('../test-support/legacy-cli.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '--root', root, ...args, '--json'], { encoding: 'utf8', windowsHide: true, env: testEnv() })
    const archiveRun = cli(['admin', 'archive', 'T-0001'])
    assert.equal(archiveRun.status, 0, archiveRun.stderr)
    await store.mutateArchive('test', 'tester', (doc) => {
      const archived = doc.tasks.find((entry) => entry.id === 'T-0001')
      archived.holder = 'goodperson'
      archived.createdBy = 'GOODPERSON'
      return { changedTasks: ['T-0001'] }
    })
    const argv2 = cli(['admin', 'repair-people', '--person', 'goodPerson'])
    assert.equal(argv2.status, 0, argv2.stderr)
    const report2 = JSON.parse(argv2.stdout)
    assert.ok(report2.changes.some((change) => change.id === 'T-0001' && change.field === 'holder' && change.from === 'goodperson'), 'archive holder is repaired')
    const storedArchive = await store.readArchive()
    const archivedTask = storedArchive.tasks.find((entry) => entry.id === 'T-0001')
    assert.equal(archivedTask.holder, 'goodPerson')
    assert.equal(archivedTask.createdBy, 'goodPerson')
  })
})

test('git validation accepts any casing and stores canonical casing for new writes', async (t) => {
  await withRoot(async (root) => {
    if (!gitAvailable()) return t.skip('git 不可用')
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root, windowsHide: true }).status, 0)
    const commit = spawnSync('git', ['-C', root, '-c', 'user.name=GoodPerson', '-c', 'user.email=git@example.com', 'commit', '--allow-empty', '-m', 'seed'], { windowsHide: true })
    if (commit.status !== 0) return t.skip('git commit 失败')
    const made = await create(root, '合法', { person: 'goodperson', holder: 'GOODPERSON' })
    assert.equal(made.task.holder, 'GoodPerson')
    assert.equal(made.task.createdBy, 'GoodPerson')
    const claimed = await call(root, { action: 'claim', id: made.task.id, holder: 'goodperson', person: 'GOODPERSON' })
    assert.equal(claimed.board.tasks[0].holder, 'GoodPerson')
    const finished = await call(root, { action: 'done', id: made.task.id, evidence: '通过', version: 'v1', person: 'goodperson' })
    assert.equal(finished.board.tasks[0].doneBy, 'GoodPerson')
  })
})
