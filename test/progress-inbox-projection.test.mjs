/**
 * R1/R8 boss instruction channel projection without a real browser: the old
 * boss-inbox browser test only asserted /api/progress payload counts plus the
 * absence of a removed section. The API shape is covered here; DOM absence is
 * guarded by a static call-site check (renderBossInbox is dead code).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildProgressView } from '../lib/progress-data.js'

const BIN = fileURLToPath(new URL('../bin/ptask.mjs', import.meta.url))
const MIGRATE_BIN = fileURLToPath(new URL('../bin/ptask-migrate.mjs', import.meta.url))
const PICK_ENTRY = new Set(['init', 'migrate', 'backup', 'skills'])
const pickBin = (argv) => (Array.isArray(argv) && argv.some((value) => PICK_ENTRY.has(value)) ? MIGRATE_BIN : BIN)
const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

function cli(root, args, label) {
  const result = spawnSync(process.execPath, [pickBin(args), '--root', root, ...args, '--json'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
    env: { ...process.env, PTASK_SESSION: 'inbox-projection-test', PTASK_DETAIL_AUTOSTART: '0', PTASK_DAEMON: '0' },
  })
  assert.equal(result.status, 0, `${label || args.join(' ')}: ${result.stderr || result.stdout}`)
  return result.stdout && result.stdout.trim().startsWith('{') ? JSON.parse(result.stdout) : null
}

test('progress projection exposes BOSS-INBOX state: absent, counts, unread-first cap; removed inbox section has no render call site', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-inbox-projection-'))
  try {
    cli(root, ['init'])
    cli(root, ['task', 'create', '--title', '种子任务'])
    let view = await buildProgressView(root, CONFIG, { projectId: 'prj_inbox', reclaim: { enabled: false } })
    assert.equal(view.bossInbox.exists, false, 'no inbox file → exists:false')

    const inboxFile = path.join(root, 'docs', 'ptask', 'BOSS-INBOX.md')
    await mkdir(path.dirname(inboxFile), { recursive: true })
    await writeFile(inboxFile, ['- 加急：检查导出功能', '- 下周汇报进展', '- 补充安装文档'].join('\n'), 'utf8')
    cli(root, ['inbox', 'ack', '2'])
    const handled = cli(root, ['task', 'create', '--title', '检查导出功能'])
    cli(root, ['inbox', 'done', '3', '--task', handled.task.id])
    view = await buildProgressView(root, CONFIG, { projectId: 'prj_inbox', reclaim: { enabled: false } })
    assert.equal(view.bossInbox.exists, true)
    assert.equal(view.bossInbox.total, 3)
    assert.equal(view.bossInbox.unread, 1)
    assert.equal(view.bossInbox.acked, 1)
    assert.equal(view.bossInbox.done, 1)
    assert.ok(Array.isArray(view.bossInbox.items) && view.bossInbox.items.length >= 1)

    // R8: an OLD unread instruction stays visible even when newer read ones
    // would push it past the 5-item cap; unread comes first, newest-first.
    await writeFile(inboxFile, ['- 旧未读指令', '- 二', '- 三', '- 四', '- 五', '- 六', '- 七'].join('\n'), 'utf8')
    for (const n of [2, 3, 4, 5, 6, 7]) cli(root, ['inbox', 'ack', String(n)])
    view = await buildProgressView(root, CONFIG, { projectId: 'prj_inbox', reclaim: { enabled: false } })
    assert.equal(view.bossInbox.total, 7)
    assert.equal(view.bossInbox.unread, 1)
    assert.ok(view.bossInbox.items.length <= 5, 'projection stays capped at 5')
    assert.equal(view.bossInbox.items[0].n, 1, 'old unread instruction prioritized to the top')
    assert.equal(view.bossInbox.items[0].status, 'unread')
    assert.ok(view.bossInbox.items.some((item) => item.n === 1), 'old unread instruction is included, not hidden by newer read items')

    // The removed section is dead code: only the function declaration remains,
    // and the legacy paging controls are gone from the template.
    const js = await readFile(new URL('../templates/progress.js', import.meta.url), 'utf8')
    const calls = [...js.matchAll(/renderBossInbox\s*\(/g)].length
    assert.equal(calls, 1, 'renderBossInbox is defined once and never called (no inbox section rendered)')
    assert.doesNotMatch(js, /\.task-more\b|\.more-toggle\b|\.tl-more\b/, 'legacy paging controls stay removed')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
