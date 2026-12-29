/**
 * Boss instruction channel (4.9 delegation, task 4): BOSS-INBOX.md + ptask inbox.
 *
 * The boss edits a plain-text inbox; the agent reads it at checkpoints with
 * top priority. These tests cover parsing (headings/lists/bare lines/comments),
 * ack/done state in the sidecar (content-hash keyed → reorder-stable), the
 * advisory surfacing in status/closeout (never gating), --file override and
 * the JSON contract.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { testEnv } from '../test-support/home.mjs'
import { appendInboxLine, listInbox } from '../lib/boss-inbox.js'

const BIN = fileURLToPath(new URL('../test-support/legacy-cli.mjs', import.meta.url))

async function withRoot(runTest) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-inbox-'))
  try {
    await runTest(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function run(root, args) {
  return spawnSync(process.execPath, [BIN, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...testEnv(), PTASK_SESSION: 'inbox-test-session' },
  })
}

function json(root, args) {
  const result = run(root, [...args, '--json'])
  return { status: result.status, data: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, stdout: result.stdout }
}

async function writeInbox(root, content) {
  const file = path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
  return file
}

test('inbox lists instructions with parsing rules and guidance when absent', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)

    // Absent file → guidance, not an error.
    const absent = json(root, ['inbox'])
    assert.equal(absent.status, 0)
    assert.equal(absent.data.exists, false)
    const absentText = run(root, ['inbox'])
    assert.match(absentText.stdout, /未找到老板指令文件/)
    assert.match(absentText.stdout, /BOSS-INBOX\.md/)

    // Parsing: headings/blank/comments ignored; list markers stripped; order kept.
    await writeInbox(
      root,
      ['# 老板指令', '', '这是裸行指令。', '- 列表指令甲', '* 列表指令乙', '1. 编号指令丙', '<!-- 单行注释忽略 -->', '', '   ', '-  带额外空格的指令丁  '].join('\n'),
    )
    const listed = json(root, ['inbox'])
    assert.equal(listed.status, 0, listed.stderr)
    assert.equal(listed.data.exists, true)
    assert.deepEqual(
      listed.data.items.map((item) => item.text),
      ['这是裸行指令。', '列表指令甲', '列表指令乙', '编号指令丙', '带额外空格的指令丁'],
    )
    assert.deepEqual(listed.data.items.map((item) => item.status), ['unread', 'unread', 'unread', 'unread', 'unread'])
    assert.equal(listed.data.unread, 5)
    const text = run(root, ['inbox'])
    assert.match(text.stdout, /共 5 条 · 未读 5/)
    assert.match(text.stdout, /⚠ 未读/)
    assert.match(text.stdout, /最高优先级响应/)
  })
})

test('ack/done persist in the sidecar, survive reordering, and resolve selectors', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    await writeInbox(root, ['- 指令甲', '- 指令乙', '- 指令丙'].join('\n'))

    // ack by number, done by number.
    assert.equal(json(root, ['inbox', 'ack', '1']).status, 0)
    assert.equal(json(root, ['inbox', 'done', '2']).status, 0)
    let listed = json(root, ['inbox'])
    assert.deepEqual(listed.data.items.map((item) => item.status), ['acked', 'done', 'unread'])
    assert.equal(listed.data.unread, 1)
    assert.equal(listed.data.acked, 1)
    assert.equal(listed.data.done, 1)
    assert.ok(listed.data.items[0].readAt, 'ack stamps a time')

    // State survives reordering (content-hash keyed).
    await writeInbox(root, ['- 指令丙', '- 指令甲', '- 指令乙'].join('\n'))
    listed = json(root, ['inbox'])
    const byText = Object.fromEntries(listed.data.items.map((item) => [item.text, item.status]))
    assert.equal(byText['指令甲'], 'acked')
    assert.equal(byText['指令乙'], 'done')
    assert.equal(byText['指令丙'], 'unread')

    // Substring selector + --all.
    assert.equal(json(root, ['inbox', 'ack', '指令丙']).status, 0)
    listed = json(root, ['inbox'])
    assert.equal(listed.data.unread, 0)
    assert.equal(json(root, ['inbox', 'done', '--all']).status, 0)
    listed = json(root, ['inbox'])
    assert.equal(listed.data.done, 3)

    // Unknown selector → NOT_FOUND, nothing changed.
    const missing = run(root, ['inbox', 'ack', '99'])
    assert.equal(missing.status, 3)
    assert.match(missing.stderr, /NOT_FOUND/)
    assert.equal(json(root, ['inbox']).data.done, 3)

    // --file override points at another location.
    const other = path.join(root, 'custom-inbox.md')
    await writeFile(other, '- 外部指令\n', 'utf8')
    const custom = json(root, ['inbox', '--file', other])
    assert.equal(custom.status, 0)
    assert.equal(custom.data.items[0].text, '外部指令')
    // Default inbox untouched by the custom ack.
    assert.equal(json(root, ['inbox', 'ack', '--all', '--file', other]).status, 0)
    assert.equal(json(root, ['inbox']).data.unread, 0)
  })
})

test('status and closeout surface unread instructions as an advisory (never gating)', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const id = json(root, ['create', '--title', '普通任务']).data.task.id

    // No inbox yet → zero unread, no noise.
    let status = json(root, ['status'])
    assert.equal(status.data.bossInboxUnread, 0)
    assert.doesNotMatch(run(root, ['status']).stdout, /老板指令/)

    // Two unread instructions → surfaced in status and closeout.
    await writeInbox(root, ['- 加急：检查 X', '- 下周汇报 Y'].join('\n'))
    status = json(root, ['status'])
    assert.equal(status.data.bossInboxUnread, 2)
    const statusText = run(root, ['status'])
    assert.match(statusText.stdout, /老板指令 2 条未读/)
    assert.match(statusText.stdout, /最高优先级响应/)

    const closeout = json(root, ['closeout'])
    assert.equal(closeout.status, 0, 'unread instructions never gate closeout')
    assert.equal(closeout.data.bossInboxUnread, 2)
    assert.equal(closeout.data.clear, false, 'the open task still gates closeout — that part is unchanged')
    const closeoutText = run(root, ['closeout'])
    assert.match(closeoutText.stdout, /老板指令 2 条未读/)
    assert.match(closeoutText.stdout, /转任务跟踪/)

    // Responding (ack) clears the reminder.
    assert.equal(json(root, ['inbox', 'ack', '--all']).status, 0)
    status = json(root, ['status'])
    assert.equal(status.data.bossInboxUnread, 0)
    assert.doesNotMatch(run(root, ['status']).stdout, /老板指令/)
  })
})

test('R3: --task records the handling task (loop closure) and validates the id', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    await writeInbox(root, ['- 加急：检查导出功能', '- 普通：补充文档'].join('\n'))

    // Invalid task id refused, nothing written.
    const bad = run(root, ['inbox', 'done', '1', '--task', 'not-a-task'])
    assert.equal(bad.status, 5)
    assert.match(bad.stderr, /--task 需要任务编号/)
    assert.equal(json(root, ['inbox']).data.items[0].task, null)

    // Valid linkage on done.
    const done = json(root, ['inbox', 'done', '1', '--task', 'T-0042'])
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.data.task, 'T-0042')
    const listed = json(root, ['inbox'])
    assert.equal(listed.data.items[0].task, 'T-0042')
    assert.equal(listed.data.items[1].task, null)
    assert.match(run(root, ['inbox']).stdout, /T-0042/, 'list text shows the handling task')

    // ack can record a task too (agent links when it starts working).
    assert.equal(json(root, ['inbox', 'ack', '2', '--task', 'T-0043']).status, 0)
    assert.equal(json(root, ['inbox']).data.items[1].task, 'T-0043')
  })
})

test('R5: parser handles CRLF/BOM/unicode/long lines/mixed markers; --task canonicalizes to T-xxxx', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    const longLine = '长'.repeat(200)
    // BOM + CRLF + heading + mixed list markers + bare line + comment + unicode + long line.
    const content = '\uFEFF# 标题\r\n- 列表甲\r\n* 列表乙\r\n1. 编号丙\r\n裸行丁\r\n<!-- 注释 -->\r\n- ' + longLine
    await writeInbox(root, content)
    const listed = json(root, ['inbox'])
    assert.equal(listed.status, 0, listed.stderr)
    assert.deepEqual(
      listed.data.items.map((item) => item.text),
      ['列表甲', '列表乙', '编号丙', '裸行丁', longLine],
      'BOM/heading/comment stripped, markers removed, CRLF handled, long line kept whole',
    )
    // --task canonicalization: a lowercase reference is stored in ledger form.
    assert.equal(json(root, ['inbox', 'done', '1', '--task', 't-0042']).data.task, 'T-0042')
    assert.equal(json(root, ['inbox']).data.items[0].task, 'T-0042')
    // Mixed case likewise.
    assert.equal(json(root, ['inbox', 'done', '2', '--task', 'T-0043']).data.task, 'T-0043')
  })
})

test('R6: next/continue surface unread boss instructions as an advisory (never gating the claim)', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    assert.equal(json(root, ['create', '--title', '待领取任务甲']).status, 0)
    assert.equal(json(root, ['create', '--title', '待领取任务乙']).status, 0)
    await writeInbox(root, '- 加急：检查导出功能')

    // Has-claim text branch: claims a task AND reminds about the unread instruction.
    const nextText = run(root, ['next'])
    assert.equal(nextText.status, 0, nextText.stderr)
    assert.match(nextText.stdout, /已领取/)
    assert.match(nextText.stdout, /老板指令 1 条未读/)
    assert.match(nextText.stdout, /最高优先级响应/)

    // Has-claim JSON branch: carries the unread count alongside the claim.
    const nextJson = json(root, ['next'])
    assert.equal(nextJson.status, 0, nextJson.stderr)
    assert.equal(nextJson.data.claimed.length, 1)
    assert.equal(nextJson.data.bossInboxUnread, 1)

    // No-claim text branch: nothing left to claim, but the advisory still shows.
    const nextEmpty = run(root, ['next'])
    assert.equal(nextEmpty.status, 0, nextEmpty.stderr)
    assert.match(nextEmpty.stdout, /当前没有可领取的任务/)
    assert.match(nextEmpty.stdout, /老板指令 1 条未读/)

    // No-claim JSON branch: empty claim + unread count (advisory never gates).
    const nextEmptyJson = json(root, ['next'])
    assert.equal(nextEmptyJson.status, 0, nextEmptyJson.stderr)
    assert.deepEqual(nextEmptyJson.data.claimed, [])
    assert.equal(nextEmptyJson.data.bossInboxUnread, 1)

    // Acking the instruction clears the advisory everywhere.
    assert.equal(run(root, ['inbox', 'ack', '--all']).status, 0)
    const nextClean = run(root, ['next'])
    assert.equal(nextClean.status, 0, nextClean.stderr)
    assert.doesNotMatch(nextClean.stdout, /老板指令/)
    assert.equal(json(root, ['next']).data.bossInboxUnread, 0)
  })
})

test('R9: suggest surfaces unread boss instructions as an advisory (never gating the recommendation)', async () => {
  await withRoot(async (root) => {
    assert.equal(run(root, ['init']).status, 0)
    await writeInbox(root, '- 加急：检查导出功能')

    // No ready task yet: the unread-instruction advisory is the actionable signal.
    const empty = run(root, ['suggest'])
    assert.equal(empty.status, 0, empty.stderr)
    assert.match(empty.stdout, /当前没有就绪任务/)
    assert.match(empty.stdout, /老板指令 1 条未读/)

    // With a ready task: recommendation + advisory (top priority, surfaced first).
    assert.equal(json(root, ['create', '--title', '待开工任务']).status, 0)
    const suggested = run(root, ['suggest'])
    assert.equal(suggested.status, 0, suggested.stderr)
    assert.match(suggested.stdout, /建议开工/)
    assert.match(suggested.stdout, /老板指令 1 条未读/)
    assert.match(suggested.stdout, /最高优先级/)

    // JSON carries the unread count alongside the recommendation.
    const suggestedJson = json(root, ['suggest'])
    assert.equal(suggestedJson.status, 0, suggestedJson.stderr)
    assert.equal(suggestedJson.data.bossInboxUnread, 1)
    assert.ok(suggestedJson.data.task, 'the recommendation itself is still present')

    // Acking the instruction clears the advisory; the recommendation remains.
    assert.equal(run(root, ['inbox', 'ack', '--all']).status, 0)
    const clean = run(root, ['suggest'])
    assert.equal(clean.status, 0, clean.stderr)
    assert.match(clean.stdout, /建议开工/)
    assert.doesNotMatch(clean.stdout, /老板指令/)
    assert.equal(json(root, ['suggest']).data.bossInboxUnread, 0)
  })
})

test('appendInboxLine stamps issuedAt so the page can show issue time (T-0396)', async () => {
  await withRoot(async (root) => {
    appendInboxLine(root, '新指令带下发时间')
    const listed = listInbox(root)
    assert.equal(listed.items.length, 1)
    assert.ok(listed.items[0].issuedAt, 'issue time stamped at write')
    assert.equal(listed.items[0].status, 'unread')
  })
})
