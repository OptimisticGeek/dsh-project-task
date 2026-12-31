import test from 'node:test'
import assert from 'node:assert/strict'
import '../test-support/home.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { act } from '../lib/service.js'
import { buildProgressView } from '../lib/progress-data.js'
import {
  VERSION_DOC_CONTENT_MAX,
  clipVersionContent,
  emptyRawVersionDocs,
  emptyVersionDocs,
  enrichVersion,
  enrichVersions,
  notesPresentOf,
  notesDraftOf,
  projectVersionDocs,
  releaseCheckOf,
} from '../lib/progress-versions.js'
import { archiveMilestoneDocs, compileVersionNotes, VERSION_NOTES_DRAFT_BANNER, writeVersionNote } from '../lib/version-notes.js'

const CONFIG = {
  batch: { claimLimit: 3 },
  history: { enabled: true },
  version: { auto: false, require: false, gitDir: '' },
  context: { maxDecisions: 50, maxOpenLoops: 20 },
}

// 人工定稿正文（不得包含草稿横幅或机器标记）。
const FINAL_NOTES = [
  '# v0.1.0 版本说明',
  '',
  '## 主要变更',
  '',
  '- 新增版本数据投影与进度页发版核对',
  '',
  '## 使用与验证',
  '',
  '- 单元测试与真实浏览器验证通过',
].join('\n')

const CUSTOM_FINAL_NOTES = [
  '# v0.3.0 版本说明',
  '',
  '## 主要变更',
  '',
  '- 自定义版本目录',
].join('\n')

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-progress-versions-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** 递归检查页面数据中不含项目根路径与绝对路径字符串。 */
function assertNoRootLeak(value, root, where = 'value') {
  const forbidden = [...new Set([root, root.replace(/\\/g, '/'), root.replace(/\//g, '\\')])]
  const walk = (node, trail) => {
    if (typeof node === 'string') {
      for (const token of forbidden) assert.equal(node.includes(token), false, `${trail} 不得包含项目根路径`)
      assert.equal(/^[A-Za-z]:[\\/]/.test(node), false, `${trail} 不得是绝对 Windows 路径`)
      assert.equal(node.startsWith('/'), false, `${trail} 不得是绝对 POSIX 路径`)
      return
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${trail}[${index}]`))
      return
    }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) walk(child, `${trail}.${key}`)
    }
  }
  walk(value, where)
  assert.equal(JSON.stringify(value).includes(root), false, `${where} 的 JSON 序列化结果不得包含项目根路径`)
}

const releaseInput = (patch = {}) => ({
  progress: { done: 2, total: 2 },
  milestoneCount: 2,
  doneMilestoneCount: 2,
  awaitingAcceptanceCount: 0,
  ...patch,
})

test('releaseCheckOf：任务清空、里程碑验收、待验收与版本说明共同决定就绪与原因', () => {
  const ready = releaseCheckOf(releaseInput(), true)
  assert.deepEqual(ready, {
    ready: true,
    tasksCleared: true,
    milestonesAccepted: true,
    awaitingAcceptance: false,
    notesPresent: true,
    reasons: [],
  }, '四项都满足时 ready 为 true 且 reasons 为空')
  assert.deepEqual(Object.keys(ready), ['ready', 'tasksCleared', 'milestonesAccepted', 'awaitingAcceptance', 'notesPresent', 'reasons'], 'releaseCheck 字段契约为六项')

  const empty = releaseCheckOf({ progress: { done: 0, total: 0 }, milestoneCount: 0, doneMilestoneCount: 0, awaitingAcceptanceCount: 0 }, false)
  assert.deepEqual(empty, {
    ready: false,
    tasksCleared: false,
    milestonesAccepted: false,
    awaitingAcceptance: false,
    notesPresent: false,
    reasons: ['版本下还没有任务', '版本下还没有里程碑', '版本说明尚未填写'],
  }, '空版本逐项列出缺失原因')

  const incomplete = releaseCheckOf(releaseInput({ progress: { done: 1, total: 3 } }), true)
  assert.equal(incomplete.tasksCleared, false)
  assert.equal(incomplete.ready, false)
  assert.equal(incomplete.milestonesAccepted, true)
  assert.deepEqual(incomplete.reasons, ['任务尚未全部完成（1/3）'], '任务未全部完成时给出 x/y 进度原因')

  const awaiting = releaseCheckOf(releaseInput({ doneMilestoneCount: 1, awaitingAcceptanceCount: 1 }), true)
  assert.deepEqual(awaiting, {
    ready: false,
    tasksCleared: true,
    milestonesAccepted: false,
    awaitingAcceptance: true,
    notesPresent: true,
    reasons: ['还有 1 个里程碑待验收'],
  }, '任务全部完成但有里程碑待验收时不就绪')

  const manyAwaiting = releaseCheckOf(releaseInput({ milestoneCount: 3, doneMilestoneCount: 1, awaitingAcceptanceCount: 2 }), true)
  assert.deepEqual(manyAwaiting.reasons, ['还有 2 个里程碑待验收'], '待验收与未完成里程碑都计入待验收数量')
  assert.equal(manyAwaiting.awaitingAcceptance, true)

  const inconsistent = releaseCheckOf(releaseInput({ milestoneCount: 1, doneMilestoneCount: 1, awaitingAcceptanceCount: 1 }), true)
  assert.equal(inconsistent.milestonesAccepted, true)
  assert.equal(inconsistent.awaitingAcceptance, true)
  assert.equal(inconsistent.ready, false, '存在待验收项时绝不就绪')
  assert.deepEqual(inconsistent.reasons, ['还有 1 个里程碑待验收'], '里程碑已标验收但仍有待验收项时也给出原因')

  const noNotes = releaseCheckOf(releaseInput(), false)
  assert.equal(noNotes.ready, false)
  assert.equal(noNotes.notesPresent, false)
  assert.deepEqual(noNotes.reasons, ['版本说明尚未填写'], '缺少版本说明时给出原因')

  const draftNotes = releaseCheckOf(releaseInput(), true, true)
  assert.deepEqual(draftNotes, {
    ready: false,
    tasksCleared: true,
    milestonesAccepted: true,
    awaitingAcceptance: false,
    notesPresent: false,
    reasons: ['版本说明还是机械草稿，尚未定稿'],
  }, '版本说明是机械草稿时不就绪并给出草稿原因')
  assert.deepEqual(Object.keys(draftNotes), ['ready', 'tasksCleared', 'milestonesAccepted', 'awaitingAcceptance', 'notesPresent', 'reasons'], '草稿分支同样保持六字段契约')
  assert.equal(releaseCheckOf(releaseInput(), true, false).ready, true, '显式非草稿与旧两参数调用保持就绪')
  const missingDespiteDraftFlag = releaseCheckOf(releaseInput(), false, true)
  assert.equal(missingDespiteDraftFlag.ready, false)
  assert.equal(missingDespiteDraftFlag.notesPresent, false)
  assert.deepEqual(missingDespiteDraftFlag.reasons, ['版本说明尚未填写'], '缺少说明时按尚未填写给原因，草稿标记不覆盖缺失')

  const bothGaps = releaseCheckOf(releaseInput({ progress: { done: 0, total: 2 }, awaitingAcceptanceCount: 1, doneMilestoneCount: 1 }), false)
  assert.deepEqual(bothGaps.reasons, ['任务尚未全部完成（0/2）', '还有 1 个里程碑待验收', '版本说明尚未填写'], '多项缺口同时列出')

  const defensive = releaseCheckOf(null, false)
  assert.equal(defensive.ready, false)
  assert.deepEqual(defensive.reasons, ['版本下还没有任务', '版本下还没有里程碑', '版本说明尚未填写'], '空对象/畸形输入不抛错')
  const negative = releaseCheckOf({ progress: { done: -1, total: -3 }, milestoneCount: -2, doneMilestoneCount: -1, awaitingAcceptanceCount: -1 }, true)
  assert.equal(negative.ready, false)
  assert.equal(negative.tasksCleared, false)
  assert.equal(negative.milestonesAccepted, false)
  assert.equal(negative.awaitingAcceptance, false, '负数计数归一为 0')
})

test('clipVersionContent：按字符上限裁剪并标记 truncated，不拆代理对', () => {
  assert.deepEqual(clipVersionContent('短内容'), { content: '短内容', truncated: false })
  assert.deepEqual(clipVersionContent(null), { content: '', truncated: false })
  const long = 'x'.repeat(VERSION_DOC_CONTENT_MAX + 5)
  const clipped = clipVersionContent(long)
  assert.equal(clipped.content.length, VERSION_DOC_CONTENT_MAX, '默认上限 20000 字符')
  assert.equal(clipped.truncated, true)
  assert.equal(clipped.content, long.slice(0, VERSION_DOC_CONTENT_MAX))
  assert.equal(VERSION_DOC_CONTENT_MAX, 20000)

  const emoji = 'ab😀c'
  const cut = clipVersionContent(emoji, 3)
  assert.equal(cut.truncated, true)
  assert.equal(cut.content, 'ab', '截断点落在代理对中间时退一格，不留下孤立代理项')
  assert.equal(cut.content.includes('\uFFFD'), false)
  assert.deepEqual(clipVersionContent('abcd', 4), { content: 'abcd', truncated: false }, '恰好等于上限不算截断')
})

test('projectVersionDocs：里程碑匹配、内容裁剪、归档投影、旧 smallVersions 忽略与安全相对目录', () => {
  const at = '2026-12-28T10:00:00.000Z'
  const milestones = [
    { code: 'M-0002', name: '进度页投影', label: 'v0.1.0-M2', status: 'active' },
    { code: 'M-0031', name: '版本文档库', milestoneLabel: 'v0.1.0-M23', status: 'done' },
  ]
  const raw = {
    code: 'v0.1.0',
    notes: { exists: true, fileName: 'v0.1.0.md', title: 'v0.1.0 版本说明', content: '注'.repeat(VERSION_DOC_CONTENT_MAX + 500), updatedAt: at },
    milestoneDocs: [
      { milestoneCode: 'M-0002', fileName: 'v0.1.0_M-0002.md', title: '进度页投影', content: '里程碑文档正文', updatedAt: at },
      { milestoneCode: 'M-9999', fileName: 'v0.1.0_M-9999.md', title: '已不在台账的里程碑', content: '长'.repeat(VERSION_DOC_CONTENT_MAX + 100), updatedAt: at },
    ],
    archived: {
      exists: true,
      dir: 'docs/versions/archive/v0.1.0',
      archivedAt: at,
      milestoneDocs: [
        { milestoneCode: 'M-0031', fileName: 'v0.1.0_M-0031.md', title: '版本文档库', content: '归档正文', updatedAt: at, archivedAt: at },
      ],
    },
  }
  const docs = projectVersionDocs(raw, milestones)
  assert.equal('smallVersions' in docs, false, '投影结果不含 smallVersions 字段')
  assert.equal('smallVersions' in docs.archived, false, '归档投影不含 smallVersions 字段')
  assert.equal(docs.notes.exists, true)
  assert.equal(docs.notes.draft, false, '无草稿标记/横幅的人工正文不标记为草稿')
  assert.equal(docs.notes.title, 'v0.1.0 版本说明')
  assert.equal(docs.notes.fileName, 'v0.1.0.md')
  assert.equal(docs.notes.updatedAt, at)
  assert.equal(docs.notes.truncated, true, '超长版本说明标记 truncated')
  assert.equal(docs.notes.content.length, VERSION_DOC_CONTENT_MAX)
  assert.equal(docs.notes.content.endsWith('注'), true, '按字符边界裁剪中文')

  assert.equal(docs.milestoneDocs.length, 2)
  const [found, missing] = docs.milestoneDocs
  assert.deepEqual(
    Object.keys(found).sort(),
    ['content', 'fileName', 'milestoneCode', 'milestoneFound', 'milestoneLabel', 'milestoneName', 'milestoneStatus', 'title', 'truncated', 'updatedAt'],
    '活动里程碑文档字段符合契约且不含 archivedAt',
  )
  assert.equal('archivedAt' in found, false, '活动里程碑文档不带 archivedAt')
  assert.equal('taskId' in found, false, '里程碑文档不带 taskId')
  assert.equal(found.milestoneCode, 'M-0002')
  assert.equal(found.fileName, 'v0.1.0_M-0002.md')
  assert.equal(found.title, '进度页投影')
  assert.equal(found.content, '里程碑文档正文')
  assert.equal(found.updatedAt, at)
  assert.equal(found.truncated, false)
  assert.equal(found.milestoneFound, true)
  assert.equal(found.milestoneName, '进度页投影')
  assert.equal(found.milestoneLabel, 'v0.1.0-M2', 'milestone.label 优先作为 milestoneLabel')
  assert.equal(found.milestoneStatus, 'active')

  assert.equal(missing.milestoneCode, 'M-9999')
  assert.equal(missing.title, '已不在台账的里程碑')
  assert.deepEqual(
    { milestoneFound: missing.milestoneFound, milestoneName: missing.milestoneName, milestoneLabel: missing.milestoneLabel, milestoneStatus: missing.milestoneStatus },
    { milestoneFound: false, milestoneName: null, milestoneLabel: null, milestoneStatus: null },
    '台账中不存在的里程碑：milestoneFound=false，name/label/status 为 null',
  )
  assert.equal(missing.truncated, true, '超长里程碑文档标记 truncated')
  assert.equal(missing.content.length, VERSION_DOC_CONTENT_MAX)

  assert.equal(docs.archived.exists, true)
  assert.equal(docs.archived.dir, 'docs/versions/archive/v0.1.0')
  assert.equal(docs.archived.archivedAt, at)
  assert.equal(docs.archived.milestoneDocs.length, 1)
  const archivedItem = docs.archived.milestoneDocs[0]
  assert.deepEqual(
    Object.keys(archivedItem).sort(),
    ['archivedAt', 'content', 'fileName', 'milestoneCode', 'milestoneFound', 'milestoneLabel', 'milestoneName', 'milestoneStatus', 'title', 'truncated', 'updatedAt'],
    '归档项额外带 archivedAt',
  )
  assert.equal(archivedItem.milestoneCode, 'M-0031')
  assert.equal(archivedItem.archivedAt, at)
  assert.equal(archivedItem.milestoneFound, true)
  assert.equal(archivedItem.milestoneName, '版本文档库')
  assert.equal(archivedItem.milestoneLabel, 'v0.1.0-M23', 'milestone.milestoneLabel 也作为 milestoneLabel 回退')
  assert.equal(archivedItem.milestoneStatus, 'done')
  assert.equal(archivedItem.truncated, false)
  assert.equal(archivedItem.content, '归档正文')

  // 旧 smallVersions 数据被忽略，不再进入投影。
  const legacy = projectVersionDocs({
    notes: { exists: false },
    smallVersions: [{ taskId: 'T-0001', fileName: 'v0.1.0_T-0001.md', title: '旧任务级文档', content: '旧正文', updatedAt: at }],
    archived: { exists: true, dir: 'docs/versions/archive/v0.1.0', smallVersions: [{ taskId: 'T-0002', fileName: 'v0.1.0_T-0002.md', content: '旧归档' }] },
  }, milestones)
  assert.deepEqual(legacy.milestoneDocs, [], '旧 smallVersions 不再投影为活动文档')
  assert.deepEqual(legacy.archived.milestoneDocs, [], '旧 archived.smallVersions 不再投影为归档文档')

  // 不存在的说明：即使 raw 带了残留 content 也不外泄。
  const hidden = projectVersionDocs({ notes: { exists: false, content: '不应出现', fileName: 'v0.2.0.md' }, milestoneDocs: [], archived: { exists: false } }, milestones)
  assert.deepEqual(hidden.notes, { exists: false, fileName: 'v0.2.0.md', title: '', content: '', updatedAt: null, truncated: false, draft: false })
  assert.deepEqual(hidden.archived, { exists: false, dir: '', archivedAt: null, milestoneDocs: [] })

  // 草稿投影：notes.draft=true 或正文带机器标记/草稿横幅任一命中即标记草稿；说明不存在时不标记。
  const draftRaw = (patch = {}) => ({
    notes: { exists: true, fileName: 'v0.1.0.md', title: 'v0.1.0 版本说明', content: '# v0.1.0 版本说明\n', draft: true, ...patch },
    milestoneDocs: [],
    archived: { exists: false },
  })
  assert.equal(projectVersionDocs(draftRaw(), milestones).notes.draft, true, 'notes.draft=true 投影为草稿')
  assert.equal(
    projectVersionDocs(draftRaw({ draft: undefined, content: `${VERSION_NOTES_DRAFT_BANNER}\n\n<!-- ptask:version-notes v0.1.0 -->\n# v0.1.0 版本说明` }), milestones).notes.draft,
    true,
    '缺 draft 字段时按草稿横幅/机器标记识别',
  )
  assert.equal(
    projectVersionDocs(draftRaw({ draft: false, content: '<!-- ptask:version-notes v0.1.0 -->\n# v0.1.0 版本说明' }), milestones).notes.draft,
    true,
    'draft=false 但正文带机器标记仍识别为草稿',
  )
  assert.equal(projectVersionDocs(draftRaw({ draft: true, exists: false }), milestones).notes.draft, false, '说明不存在时不标记草稿')
  assert.equal(projectVersionDocs(draftRaw({ draft: false, content: '# v0.1.0 版本说明\n\n人工定稿正文' }), milestones).notes.draft, false, '人工定稿正文不标记草稿')

  // 畸形输入与不安全归档目录：降级为空结构，绝不返回绝对路径或 ..
  const broken = projectVersionDocs(
    {
      milestoneDocs: [null, 5, { milestoneCode: 'M-0001' }],
      archived: { exists: true, dir: '/etc/passwd', milestoneDocs: [null, { milestoneCode: 'M-0001', archivedAt: 5 }] },
    },
    undefined,
  )
  assert.equal(broken.notes.exists, false)
  assert.equal(broken.milestoneDocs.length, 1)
  assert.equal(broken.milestoneDocs[0].milestoneCode, 'M-0001')
  assert.equal(broken.milestoneDocs[0].title, 'M-0001', '缺少标题时回退 milestoneCode')
  assert.equal(broken.milestoneDocs[0].content, '')
  assert.equal(broken.milestoneDocs[0].milestoneFound, false)
  assert.equal(broken.milestoneDocs[0].milestoneName, null)
  assert.equal(broken.milestoneDocs[0].milestoneLabel, null)
  assert.equal(broken.milestoneDocs[0].milestoneStatus, null)
  assert.equal(broken.milestoneDocs[0].updatedAt, null)
  assert.equal(broken.milestoneDocs[0].truncated, false)
  assert.equal(broken.archived.dir, '', '绝对归档目录被丢弃')
  assert.equal(broken.archived.milestoneDocs.length, 1)
  assert.equal(broken.archived.milestoneDocs[0].archivedAt, null)
  assert.equal(broken.archived.archivedAt, null)
  assert.equal(projectVersionDocs({ archived: { dir: '../outside' } }, []).archived.dir, '', '.. 归档目录被丢弃')
  assert.equal(projectVersionDocs({ archived: { dir: 'C:\\leak\\archive' } }, []).archived.dir, '', '盘符绝对路径被丢弃')
  assert.equal(projectVersionDocs({ archived: { dir: 'docs\\versions\\archive\\v0.1.0' } }, []).archived.dir, 'docs/versions/archive/v0.1.0', '反斜杠相对路径归一化为 /')

  const nullDocs = projectVersionDocs(null, null)
  assert.equal(nullDocs.notes.exists, false)
  assert.deepEqual(nullDocs.milestoneDocs, [])
  assert.equal(nullDocs.archived.exists, false)
  assert.deepEqual(projectVersionDocs({}, undefined), emptyVersionDocs(''), '空 raw 与空结构一致')
  const rawEmpty = emptyRawVersionDocs('v0.1.0')
  const viewEmpty = emptyVersionDocs('v0.1.0')
  assert.equal('smallVersions' in rawEmpty, false, 'emptyRawVersionDocs 不再含 smallVersions')
  assert.equal('smallVersions' in viewEmpty, false, 'emptyVersionDocs 不再含 smallVersions')
  assert.equal(rawEmpty.notes.draft, false, 'emptyRawVersionDocs 的 notes 带 draft=false')
  assert.equal(viewEmpty.notes.draft, false, 'emptyVersionDocs 的 notes 带 draft=false')
  assert.deepEqual(rawEmpty.milestoneDocs, [])
  assert.deepEqual(rawEmpty.archived, { exists: false, dir: '', archivedAt: null, milestoneDocs: [] })
  assert.deepEqual(viewEmpty.milestoneDocs, [])
  assert.deepEqual(viewEmpty.archived, { exists: false, dir: '', archivedAt: null, milestoneDocs: [] })
  assert.equal(viewEmpty.notes.fileName, 'v0.1.0.md')
})

test('notesPresentOf：仅当说明存在且有非空白正文时为 true', () => {
  assert.equal(notesPresentOf({ notes: { exists: true, content: '# v0.1.0 版本说明\n正文' } }), true)
  assert.equal(notesPresentOf({ notes: { exists: true, content: `${VERSION_NOTES_DRAFT_BANNER}\n\n<!-- ptask:version-notes v0.1.0 -->\n# v0.1.0 版本说明` } }), true, '自动草稿仍算已存在（草稿状态由 notesDraftOf 区分）')
  assert.equal(notesPresentOf({ notes: { exists: true, content: '  \n\t ' } }), false, '只有空白不算已填写')
  assert.equal(notesPresentOf({ notes: { exists: false, content: '# 不存在的说明' } }), false, '文件不存在时不算已填写')
  assert.equal(notesPresentOf({ notes: { exists: true, content: '' } }), false)
  assert.equal(notesPresentOf(null), false)
  assert.equal(notesPresentOf({}), false)
})

test('notesDraftOf：draft 字段或正文标记/横幅识别自动草稿，人工定稿与缺失不算草稿', () => {
  const draftBody = `${VERSION_NOTES_DRAFT_BANNER}\n\n<!-- ptask:version-notes v0.1.0 -->\n# v0.1.0 版本说明\n\n## 主要变更\n\n- 自动汇总`
  assert.equal(notesDraftOf({ notes: { exists: true, content: draftBody } }), true, '带横幅与机器标记的自动草稿')
  assert.equal(notesDraftOf({ notes: { exists: true, content: '# v0.1.0 版本说明\n\n<!-- ptask:version-notes v0.1.0 -->\n正文' } }), true, '仅机器标记也可识别')
  assert.equal(notesDraftOf({ notes: { exists: true, content: `> ⚠ 机械草稿，禁止直接发布。本文件由 ptask version compile 自动生成\n\n# v0.1.0 版本说明` } }), true, '仅首行草稿横幅也可识别')
  assert.equal(notesDraftOf({ notes: { exists: true, content: '# v0.1.0 版本说明\n\n页面不再显示「机械草稿，禁止直接发布」横幅。' } }), false, '人工定稿正文引用草稿标签不误判为草稿')
  assert.equal(notesDraftOf({ notes: { exists: true, draft: true, content: '# v0.1.0 版本说明\n\n已人工重写但字段仍标草稿' } }), true, 'draft 字段优先')
  assert.equal(notesDraftOf({ notes: { exists: true, draft: false, content: '# v0.1.0 版本说明\n\n人工定稿正文' } }), false, '人工定稿不是草稿')
  assert.equal(notesDraftOf({ notes: { exists: true, content: '# v0.1.0 版本说明\n\n人工定稿正文' } }), false, '缺 draft 字段时按正文判断')
  assert.equal(notesDraftOf({ notes: { exists: false, content: draftBody } }), true, '残留草稿正文仍可识别（是否已填写由 notesPresentOf 判断）')
  assert.equal(notesDraftOf(null), false)
  assert.equal(notesDraftOf({}), false)
  assert.equal(notesDraftOf({ notes: { exists: true, content: '' } }), false)
})

test('enrichVersion：保留现有字段并附带里程碑 docs/releaseCheck；忽略任务匹配、读取失败优雅降级', async () => {
  await withRoot(async (root) => {
    writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.1.0-M1',
      title: '版本文档库',
      content: '## 关键变更\n- 版本数据投影',
    })
    compileVersionNotes(root, undefined, 'v0.1.0')
    const base = {
      code: 'v0.1.0',
      name: '首发版本',
      status: 'active',
      progress: { done: 1, total: 1 },
      milestoneCount: 1,
      doneMilestoneCount: 1,
      awaitingAcceptanceCount: 0,
      active: true,
      customField: '保留的现有字段',
    }
    const milestones = [{ code: 'M-0001', name: '版本文档库', label: 'v0.1.0-M1', status: 'done' }]
    const enriched = enrichVersion(base, { root, config: undefined, milestones })
    assert.equal(enriched.code, 'v0.1.0')
    assert.equal(enriched.name, '首发版本')
    assert.equal(enriched.customField, '保留的现有字段', '现有字段原样保留')
    assert.equal(enriched.releaseCheck.ready, false, '机械草稿不能算发版就绪')
    assert.equal(enriched.releaseCheck.notesPresent, false, '草稿时 notesPresent 表示已定稿的说明')
    assert.deepEqual(enriched.releaseCheck.reasons, ['版本说明还是机械草稿，尚未定稿'], '草稿给出定稿原因')
    assert.equal(enriched.docs.notes.draft, true, '投影 notes.draft 标记自动草稿')
    assert.equal(enriched.docs.notes.exists, true)
    assert.equal(enriched.docs.notes.fileName, 'v0.1.0.md')
    assert.equal(enriched.docs.notes.title, 'v0.1.0 版本说明')
    assert.ok(enriched.docs.notes.content.includes('ptask:version-notes v0.1.0'))
    assert.ok(enriched.docs.notes.content.includes('## 主要变更'))
    assert.equal(enriched.docs.notes.truncated, false)
    assert.equal('smallVersions' in enriched.docs, false)
    assert.equal(enriched.docs.milestoneDocs.length, 1)
    const doc = enriched.docs.milestoneDocs[0]
    assert.deepEqual(
      [doc.milestoneCode, doc.fileName, doc.title, doc.milestoneFound, doc.milestoneName, doc.milestoneLabel, doc.milestoneStatus, doc.truncated],
      ['M-0001', 'v0.1.0_M-0001.md', '版本文档库', true, '版本文档库', 'v0.1.0-M1', 'done', false],
      '里程碑文档按里程碑编码匹配并附带 name/label/status',
    )
    assert.ok(doc.content.includes('- 版本数据投影'))
    assert.equal(enriched.docs.archived.exists, false)
    assert.equal(enriched.docs.archived.dir, 'docs/versions/archive/v0.1.0')
    assert.deepEqual(enriched.docs.archived.milestoneDocs, [])
    assertNoRootLeak(enriched, root)

    // 人工定稿（--notes-file 路径）后：草稿标记消失，ready 才为 true。
    compileVersionNotes(root, undefined, 'v0.1.0', { notesContent: FINAL_NOTES })
    const finalized = enrichVersion(base, { root, config: undefined, milestones })
    assert.equal(finalized.releaseCheck.ready, true, '人工定稿后发版核对就绪')
    assert.equal(finalized.releaseCheck.notesPresent, true)
    assert.deepEqual(finalized.releaseCheck.reasons, [])
    assert.equal(finalized.docs.notes.draft, false, '人工定稿不再标记草稿')
    assert.equal(finalized.docs.notes.content.includes('机械草稿，禁止直接发布'), false, '人工定稿不带草稿横幅')
    assert.equal(finalized.docs.notes.content.includes('ptask:version-notes'), false, '人工定稿不带机器标记')
    assert.ok(finalized.docs.notes.content.includes('新增版本数据投影'))
    assertNoRootLeak(finalized, root)

    // boardTasks 仅为兼容而接受并被忽略：不传 milestones 时找不到里程碑（不再按任务匹配）。
    const withoutMilestones = enrichVersion(base, { root, config: undefined, boardTasks: [{ id: 'T-0001', title: '版本文档库', status: 'done' }] })
    assert.equal(withoutMilestones.docs.milestoneDocs.length, 1)
    assert.equal(withoutMilestones.docs.milestoneDocs[0].milestoneFound, false, '不传 milestones 时不按任务或文件名推断里程碑')
    assert.equal(withoutMilestones.docs.milestoneDocs[0].milestoneName, null)
    assert.equal(withoutMilestones.docs.milestoneDocs[0].milestoneLabel, null)
    assert.equal(withoutMilestones.docs.milestoneDocs[0].milestoneStatus, null)
    assert.equal(withoutMilestones.releaseCheck.ready, true)

    // 归档后：活动里程碑文档清空，归档副本带里程碑匹配信息，版本说明仍在。
    archiveMilestoneDocs(root, undefined, 'v0.1.0', { now: '2026-12-28T10:00:00.000Z' })
    const after = enrichVersion(base, { root, config: undefined, milestones })
    assert.deepEqual(after.docs.milestoneDocs, [])
    assert.equal(after.docs.archived.exists, true)
    assert.equal(after.docs.archived.archivedAt, '2026-12-28T10:00:00.000Z')
    assert.equal(after.docs.archived.milestoneDocs.length, 1)
    const archivedDoc = after.docs.archived.milestoneDocs[0]
    assert.equal(archivedDoc.archivedAt, '2026-12-28T10:00:00.000Z')
    assert.equal(archivedDoc.milestoneCode, 'M-0001')
    assert.equal(archivedDoc.milestoneFound, true)
    assert.equal(archivedDoc.milestoneName, '版本文档库')
    assert.equal(archivedDoc.milestoneLabel, 'v0.1.0-M1')
    assert.equal(archivedDoc.milestoneStatus, 'done')
    assert.equal(after.releaseCheck.ready, true, '归档不删除版本说明，发版核对仍就绪')
    assert.equal(after.docs.notes.exists, true)
    assertNoRootLeak(after, root)

    // 非法版本号/缺失 root/畸形版本：不抛错，docs 降级为空结构。
    const bad = enrichVersion({ code: '../v0.1.0', progress: { done: 1, total: 1 }, milestoneCount: 1, doneMilestoneCount: 1 }, { root, milestones })
    assert.equal(bad.docs.notes.exists, false)
    assert.deepEqual(bad.docs.milestoneDocs, [])
    assert.equal(bad.releaseCheck.tasksCleared, true)
    assert.equal(bad.releaseCheck.notesPresent, false)
    const noRoot = enrichVersion(base, { milestones })
    assert.equal(noRoot.docs.notes.exists, false)
    assert.equal(noRoot.releaseCheck.ready, false)
    assert.equal(noRoot.releaseCheck.notesPresent, false)
    const nullVersion = enrichVersion(null, { root })
    assert.equal(nullVersion.releaseCheck.ready, false)
    assert.equal(nullVersion.docs.notes.exists, false)
    assert.deepEqual(nullVersion.docs.milestoneDocs, [])
    assert.equal(Array.isArray(enrichVersions(null)), true)
    assert.equal(enrichVersions(null).length, 0)
    assert.equal(enrichVersions([base], { root, milestones }).length, 1)
    assert.equal(enrichVersions([base], { root, milestones })[0].docs.milestoneDocs.length, 0, '归档后列表增强同样反映里程碑文档清空')
  })
})

test('buildProgressView：真实版本/里程碑/任务投影里程碑文档、ready、reasons 与 currentVersion，现有字段不回归', async () => {
  await withRoot(async (root) => {
    const call = (payload) => act(root, CONFIG, { by: 'Tester', person: 'Tester', ...payload }, 'Tester', { cwd: root })
    await call({ action: 'version_create', code: 'v0.1.0', name: '首发版本', description: '目标与范围：交付版本文档库与进度页', activate: true })
    const milestone = await call({ action: 'milestone_create', name: '文档库交付', description: '目标', deliverable: '版本文档库', acceptanceCriteria: ['测试通过'] })
    const milestoneCode = milestone.milestone.code
    const task = await call({ action: 'create', title: '版本文档库', milestoneCode, priority: 'P1' })
    const taskId = task.task.id
    await call({ action: 'start', id: taskId })
    await call({ action: 'done', id: taskId, evidence: '版本文档库测试通过', version: 'v0.1.0' })

    const view = await buildProgressView(root, CONFIG, { projectId: 'prj_versions', reclaim: { enabled: false } })
    // 现有顶层/汇总字段不回归。
    assert.equal(view.ok, true)
    assert.equal(view.project.id, 'prj_versions')
    assert.equal(view.summary.activeVersion, 'v0.1.0')
    assert.equal(view.summary.versions, 1)
    assert.equal(view.summary.tasks, 1)
    assert.equal(view.summary.doing, 0)
    assert.equal(view.versions.length, 1)
    assert.equal(view.tasks.length, 1)
    assert.equal(view.tasks[0].id, taskId)
    assert.equal(view.currentVersion.code, 'v0.1.0')

    const version = view.versions[0]
    // 现有版本字段保留。
    assert.equal(version.code, 'v0.1.0')
    assert.equal(version.name, '首发版本')
    assert.equal(version.description, '目标与范围：交付版本文档库与进度页')
    assert.equal(version.status, 'active')
    assert.equal(version.order, 0)
    assert.equal(version.releasedAt, null)
    assert.deepEqual(version.progress, { done: 1, total: 1 })
    assert.equal(version.milestoneCount, 1, 'only explicit milestones count (no auto default placeholder)')
    assert.equal(version.doneMilestoneCount, 0)
    assert.equal(version.awaitingAcceptanceCount, 1)
    assert.equal(version.active, true)
    assert.equal(version.milestones.length, 1)
    const projectedMilestone = version.milestones.find((item) => item.code === milestoneCode)
    assert.equal(projectedMilestone.versionCode, 'v0.1.0')
    assert.match(projectedMilestone.milestoneLabel, /^v0\.1\.0-M\d+$/, '里程碑标签为三段版本号 + -M序号')
    assert.equal(projectedMilestone.awaitingAcceptance, true)
    assert.equal(projectedMilestone.progress.done, 1)
    assert.equal('planned' in projectedMilestone, true)
    assert.equal('acceptanceCount' in projectedMilestone, true)

    // 初始：任务清空、里程碑未验收、无版本说明、无里程碑文档。
    assert.deepEqual(version.releaseCheck, {
      ready: false,
      tasksCleared: true,
      milestonesAccepted: false,
      awaitingAcceptance: true,
      notesPresent: false,
      reasons: ['还有 1 个里程碑待验收', '版本说明尚未填写'],
    }, '初始发版核对：待验收 + 缺版本说明')
    assert.deepEqual(version.docs, {
      notes: { exists: false, fileName: 'v0.1.0.md', title: '', content: '', updatedAt: null, truncated: false, draft: false },
      milestoneDocs: [],
      archived: { exists: false, dir: 'docs/versions/archive/v0.1.0', archivedAt: null, milestoneDocs: [] },
    }, '无文档时返回里程碑级空结构')
    assert.equal('smallVersions' in version.docs, false)
    assert.equal('smallVersions' in version.docs.archived, false)

    // currentVersion 与 versions[] 中激活版本同结构增强，保留现有字段。
    assert.deepEqual(view.currentVersion, version, 'currentVersion 复用增强后的激活版本对象')
    for (const key of ['code', 'name', 'status', 'progress', 'releaseCheck', 'docs']) {
      assert.equal(key in view.currentVersion, true, `currentVersion 保留 ${key}`)
    }
    assert.equal(view.currentVersion.status, 'active')
    assert.equal(view.currentVersion.progress.done, 1)
    assertNoRootLeak({ versions: view.versions, currentVersion: view.currentVersion }, root)
    assert.equal(JSON.stringify(view).includes(root), false)
    assert.equal(JSON.stringify(view).includes(root.replace(/\\/g, '/')), false)

    // 写里程碑文档但尚未编译版本说明：文档附带里程碑匹配信息，notesPresent 仍为 false。
    writeVersionNote(root, CONFIG, {
      versionCode: 'v0.1.0',
      milestoneCode,
      milestoneLabel: projectedMilestone.milestoneLabel,
      title: '文档库交付',
      content: '## 关键变更\n- 新增版本数据投影\n## 验证\n- 单元测试通过',
    })
    const withDoc = await buildProgressView(root, CONFIG, { projectId: 'prj_versions', reclaim: { enabled: false } })
    const docView = withDoc.versions[0].docs
    assert.equal(docView.notes.exists, false)
    assert.equal(docView.notes.draft, false)
    assert.equal(docView.milestoneDocs.length, 1)
    const liveDoc = docView.milestoneDocs[0]
    assert.equal(liveDoc.milestoneCode, milestoneCode)
    assert.equal(liveDoc.fileName, `v0.1.0_${milestoneCode}.md`)
    assert.equal(liveDoc.title, '文档库交付', '标题来自一级标题（去掉里程碑标签前缀）')
    assert.equal(liveDoc.milestoneFound, true)
    assert.equal(liveDoc.milestoneName, '文档库交付')
    assert.equal(liveDoc.milestoneLabel, projectedMilestone.milestoneLabel)
    assert.equal(liveDoc.milestoneStatus, 'active')
    assert.equal(liveDoc.truncated, false)
    assert.equal('archivedAt' in liveDoc, false)
    assert.ok(liveDoc.content.includes('新增版本数据投影'))
    assert.ok(typeof liveDoc.updatedAt === 'string' && liveDoc.updatedAt.length > 0)
    assert.equal(withDoc.versions[0].releaseCheck.notesPresent, false)
    assert.equal(withDoc.versions[0].releaseCheck.reasons.includes('版本说明尚未填写'), true)
    assertNoRootLeak(withDoc.versions, root)

    // 编译版本说明：自动草稿不算已定稿，notesPresent 仍为 false，原因含草稿未定稿；四节输出。
    compileVersionNotes(root, CONFIG, 'v0.1.0')
    const withNotes = await buildProgressView(root, CONFIG, { projectId: 'prj_versions', reclaim: { enabled: false } })
    const notes = withNotes.versions[0].docs.notes
    assert.equal(notes.exists, true)
    assert.equal(notes.draft, true, '自动汇总的版本说明标记为草稿')
    assert.equal(notes.fileName, 'v0.1.0.md')
    assert.equal(notes.title, 'v0.1.0 版本说明')
    assert.equal(notes.truncated, false)
    assert.ok(notes.content.startsWith(`${VERSION_NOTES_DRAFT_BANNER}\n\n<!-- ptask:version-notes v0.1.0 -->\n# v0.1.0 版本说明`))
    assert.ok(notes.content.includes('## 主要变更'))
    assert.ok(notes.content.includes('## 使用与验证'))
    assert.ok(notes.content.includes('- 新增版本数据投影'))
    assert.equal(notes.content.includes('## 关键变更'), false, '汇总输出使用精简小节名')
    assert.equal(notes.content.includes(milestoneCode), false, '汇总输出不出现里程碑编码')
    assert.deepEqual(withNotes.versions[0].releaseCheck, {
      ready: false,
      tasksCleared: true,
      milestonesAccepted: false,
      awaitingAcceptance: true,
      notesPresent: false,
      reasons: ['还有 1 个里程碑待验收', '版本说明还是机械草稿，尚未定稿'],
    }, '自动草稿不计入 notesPresent，并给出待定稿原因')

    // 逐项验收里程碑（附证据与签收）后 ready 变 true。
    for (const code of [milestoneCode]) {
      await call({ action: 'milestone_update', code, status: 'done', evidence: `${code} 验收证据：交付物已核对`, signOff: '老板确认验收通过' })
    }
    const draftAcceptedView = await buildProgressView(root, CONFIG, { projectId: 'prj_versions', reclaim: { enabled: false } })
    assert.deepEqual(draftAcceptedView.versions[0].releaseCheck, {
      ready: false,
      tasksCleared: true,
      milestonesAccepted: true,
      awaitingAcceptance: false,
      notesPresent: false,
      reasons: ['版本说明还是机械草稿，尚未定稿'],
    }, '机械草稿即使其他检查全过也不就绪')
    assert.equal(draftAcceptedView.versions[0].docs.notes.draft, true)
    assert.equal(draftAcceptedView.currentVersion.releaseCheck.ready, false)
    assert.equal(draftAcceptedView.currentVersion.releaseCheck.notesPresent, false)

    // 人工定稿（--notes-file 路径）后 ready 才变 true。
    compileVersionNotes(root, CONFIG, 'v0.1.0', { notesContent: FINAL_NOTES })
    const readyView = await buildProgressView(root, CONFIG, { projectId: 'prj_versions', reclaim: { enabled: false } })
    assert.equal(readyView.versions[0].docs.notes.draft, false, '人工定稿不再标记草稿')
    assert.deepEqual(readyView.versions[0].releaseCheck, {
      ready: true,
      tasksCleared: true,
      milestonesAccepted: true,
      awaitingAcceptance: false,
      notesPresent: true,
      reasons: [],
    }, '任务清空、里程碑全部验收、版本说明已人工定稿时 ready 为 true')
    assert.equal(readyView.currentVersion.releaseCheck.ready, true)
    assert.equal(readyView.versions[0].doneMilestoneCount, 1)
    assert.equal(readyView.versions[0].awaitingAcceptanceCount, 0)

    // 归档里程碑文档：活动文档清空，归档副本与 manifest 时间进入 docs，版本说明保留，ready 不变。
    const archiveAt = '2026-12-28T09:00:00.000Z'
    archiveMilestoneDocs(root, CONFIG, 'v0.1.0', { now: archiveAt })
    const releasedView = await buildProgressView(root, CONFIG, { projectId: 'prj_versions', reclaim: { enabled: false } })
    const releasedVersion = releasedView.versions[0]
    assert.deepEqual(releasedVersion.docs.milestoneDocs, [], '归档后活动里程碑文档列表为空')
    assert.equal(releasedVersion.docs.archived.exists, true)
    assert.equal(releasedVersion.docs.archived.dir, 'docs/versions/archive/v0.1.0')
    assert.equal(releasedVersion.docs.archived.archivedAt, archiveAt)
    assert.equal(releasedVersion.docs.archived.milestoneDocs.length, 1)
    const archivedDoc = releasedVersion.docs.archived.milestoneDocs[0]
    assert.equal(archivedDoc.milestoneCode, milestoneCode)
    assert.equal(archivedDoc.fileName, `v0.1.0_${milestoneCode}.md`)
    assert.equal(archivedDoc.title, '文档库交付')
    assert.equal(archivedDoc.archivedAt, archiveAt)
    assert.equal(archivedDoc.milestoneFound, true)
    assert.equal(archivedDoc.milestoneName, '文档库交付')
    assert.equal(archivedDoc.milestoneLabel, projectedMilestone.milestoneLabel)
    assert.equal(archivedDoc.milestoneStatus, 'done', '验收后归档的里程碑状态为 done')
    assert.ok(archivedDoc.content.includes('新增版本数据投影'))
    assert.equal(releasedVersion.docs.notes.exists, true, '归档不删除版本说明')
    assert.equal(releasedVersion.docs.notes.draft, false)
    assert.equal(releasedVersion.releaseCheck.ready, true, '归档里程碑文档后发版核对仍就绪')
    assert.equal(releasedVersion.releaseCheck.notesPresent, true)
    assert.equal(releasedView.currentVersion.code, 'v0.1.0')
    assert.equal(releasedView.currentVersion.docs.archived.exists, true)
    assertNoRootLeak(releasedView.versions, root)
  })
})

test('buildProgressView：空版本、无激活版本、长文档裁剪、缺失里程碑与自定义 notesDir/archiveDir', async () => {
  await withRoot(async (root) => {
    const call = (payload) => act(root, CONFIG, { by: 'Tester', person: 'Tester', ...payload }, 'Tester', { cwd: root })
    await call({ action: 'create', title: '没有版本的随手任务', priority: 'P2' })
    const bareView = await buildProgressView(root, CONFIG, { projectId: 'prj_bare', reclaim: { enabled: false } })
    assert.deepEqual(bareView.versions, [], '没有版本时 versions 为空数组')
    assert.equal(bareView.currentVersion, null, '没有激活版本时 currentVersion 为 null')
    assert.equal(bareView.summary.activeVersion, null)
    assert.equal(bareView.summary.versions, 0)
    assert.equal(bareView.tasks.length, 1)
    assert.equal(bareView.ok, true)

    // 只有 planning 版本（无激活版本）：版本仍投影 docs/releaseCheck。
    await call({ action: 'version_create', code: 'v0.2.0', name: '规划中的版本', description: '规划目标' })
    const planningView = await buildProgressView(root, CONFIG, { projectId: 'prj_bare', reclaim: { enabled: false } })
    assert.equal(planningView.versions.length, 1)
    assert.equal(planningView.currentVersion, null, 'versions[] 中的 version 不是 active 时 currentVersion 保持 null')
    assert.equal(planningView.summary.activeVersion, null)
    const planned = planningView.versions[0]
    assert.equal(planned.code, 'v0.2.0')
    assert.equal(planned.status, 'planning')
    assert.equal(planned.active, false)
    assert.deepEqual(planned.docs, {
      notes: { exists: false, fileName: 'v0.2.0.md', title: '', content: '', updatedAt: null, truncated: false, draft: false },
      milestoneDocs: [],
      archived: { exists: false, dir: 'docs/versions/archive/v0.2.0', archivedAt: null, milestoneDocs: [] },
    }, '空版本仍返回完整空 docs 结构')
    assert.equal(planned.releaseCheck.ready, false)
    assert.equal(planned.releaseCheck.tasksCleared, false)
    assert.equal(planned.releaseCheck.notesPresent, false)
    assert.deepEqual(planned.releaseCheck.reasons, ['版本下还没有任务', '版本下还没有里程碑', '版本说明尚未填写'], '空版本原因：无任务、无里程碑、无说明')
    assertNoRootLeak(planningView.versions, root)

    // 长版本说明与里程碑文档：页面数据裁剪到 20000 字符并标记 truncated。
    const longNotes = `# v0.2.0 版本说明\n\n${'说'.repeat(VERSION_DOC_CONTENT_MAX + 6000)}`
    compileVersionNotes(root, CONFIG, 'v0.2.0', { notesContent: longNotes })
    // 该里程碑编码不在台账中（M-9999 不存在）：milestoneFound=false。
    const longDoc = writeVersionNote(root, CONFIG, {
      versionCode: 'v0.2.0',
      milestoneCode: 'M-9999',
      milestoneLabel: 'v0.2.0-M999',
      title: '长文里程碑文档',
      content: '长'.repeat(VERSION_DOC_CONTENT_MAX + 3000),
    })
    assert.ok(longDoc.content.length > VERSION_DOC_CONTENT_MAX)
    const longView = await buildProgressView(root, CONFIG, { projectId: 'prj_bare', reclaim: { enabled: false } })
    const longDocs = longView.versions[0].docs
    assert.equal(longDocs.notes.exists, true)
    assert.equal(longDocs.notes.truncated, true, '超长版本说明标记 truncated')
    assert.equal(longDocs.notes.draft, false, '人工定稿（notesContent）不标记草稿')
    assert.equal(longDocs.notes.content.length, VERSION_DOC_CONTENT_MAX, '版本说明正文裁剪到 20000 字符')
    assert.equal(longDocs.notes.title, 'v0.2.0 版本说明')
    assert.equal(longView.versions[0].releaseCheck.notesPresent, true, 'notesPresent 以裁剪前的非空说明为准')
    assert.equal(longDocs.milestoneDocs.length, 1)
    const longItem = longDocs.milestoneDocs[0]
    assert.equal(longItem.milestoneCode, 'M-9999')
    assert.equal(longItem.fileName, 'v0.2.0_M-9999.md')
    assert.equal(longItem.truncated, true, '超长里程碑文档标记 truncated')
    assert.equal(longItem.content.length, VERSION_DOC_CONTENT_MAX)
    assert.equal(longItem.title, '长文里程碑文档')
    assert.equal(longItem.milestoneFound, false, '台账中不存在的里程碑 milestoneFound=false')
    assert.equal(longItem.milestoneName, null)
    assert.equal(longItem.milestoneLabel, null)
    assert.equal(longItem.milestoneStatus, null)
    assertNoRootLeak(longView.versions, root)

    // 自定义 versioning.notesDir / archiveDir：页面投影跟随配置读取，仍不泄露根路径。
    const customConfig = {
      ...CONFIG,
      versioning: { format: 'v{x.y.z}', pattern: '^v(\\d+)\\.(\\d+)\\.(\\d+)$', autoIncrement: 'minor', initial: 'v0.1.0', notesDir: 'docs/myvers', archiveDir: 'docs/myvers/archive' },
    }
    writeVersionNote(root, customConfig, {
      versionCode: 'v0.3.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.3.0-M1',
      title: '自定义目录',
      content: '## 关键变更\n- 自定义版本目录',
    })
    compileVersionNotes(root, customConfig, 'v0.3.0', { notesContent: CUSTOM_FINAL_NOTES })
    archiveMilestoneDocs(root, customConfig, 'v0.3.0', { now: '2026-12-28T14:00:00.000Z' })
    const customBase = {
      code: 'v0.3.0',
      name: '自定义目录版本',
      status: 'planning',
      progress: { done: 0, total: 0 },
      milestoneCount: 1,
      doneMilestoneCount: 0,
      awaitingAcceptanceCount: 0,
    }
    const customMilestones = [{ code: 'M-0001', name: '自定义里程碑', label: 'v0.3.0-M1', status: 'done' }]
    const customEnriched = enrichVersion(customBase, { root, config: customConfig, milestones: customMilestones })
    assert.equal(customEnriched.docs.notes.exists, true, '遵循 versioning.notesDir 读取版本说明')
    assert.equal(customEnriched.docs.notes.draft, false, '人工定稿不标记草稿')
    assert.equal(customEnriched.docs.notes.fileName, 'v0.3.0.md')
    assert.equal(customEnriched.docs.notes.title, 'v0.3.0 版本说明')
    assert.ok(customEnriched.docs.notes.content.includes('- 自定义版本目录'))
    assert.deepEqual(customEnriched.docs.milestoneDocs, [])
    assert.equal(customEnriched.docs.archived.exists, true, '遵循 versioning.archiveDir 读取归档')
    assert.equal(customEnriched.docs.archived.dir, 'docs/myvers/archive/v0.3.0')
    assert.equal(customEnriched.docs.archived.archivedAt, '2026-12-28T14:00:00.000Z')
    assert.equal(customEnriched.docs.archived.milestoneDocs.length, 1)
    const customArchived = customEnriched.docs.archived.milestoneDocs[0]
    assert.equal(customArchived.milestoneCode, 'M-0001')
    assert.equal(customArchived.fileName, 'v0.3.0_M-0001.md')
    assert.equal(customArchived.title, '自定义目录')
    assert.equal(customArchived.archivedAt, '2026-12-28T14:00:00.000Z')
    assert.equal(customArchived.milestoneFound, true)
    assert.equal(customArchived.milestoneName, '自定义里程碑')
    assert.equal(customArchived.milestoneLabel, 'v0.3.0-M1')
    assert.equal(customArchived.milestoneStatus, 'done')
    assert.equal(customEnriched.releaseCheck.notesPresent, true)
    assertNoRootLeak(customEnriched, root)
    // 默认配置读不到自定义目录下的文档，返回空结构且不抛错。
    const byDefault = enrichVersion(customBase, { root, config: undefined, milestones: customMilestones })
    assert.equal(byDefault.docs.notes.exists, false)
    assert.deepEqual(byDefault.docs.milestoneDocs, [])
    assert.equal(byDefault.docs.archived.exists, false)
    assert.equal(byDefault.docs.archived.dir, 'docs/versions/archive/v0.3.0')
  })
})
