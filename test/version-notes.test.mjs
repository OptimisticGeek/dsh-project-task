import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import * as versionNotes from '../lib/version-notes.js'
import {
  DEFAULT_ARCHIVE_DIR,
  DEFAULT_NOTES_DIR,
  MAX_DOC_BYTES,
  MILESTONE_DOC_SECTIONS,
  VERSION_NOTES_DRAFT_BANNER,
  VERSION_NOTES_DRAFT_LABEL,
  VERSION_NOTES_MARKER_PREFIX,
  archiveMilestoneDocs,
  compileVersionNotes,
  firstH1,
  isDraftNotesContent,
  isDraftVersionNotes,
  milestoneDocFileName,
  milestoneDocFreshness,
  notesDirs,
  readTextCapped,
  readVersionDocs,
  versionDocCoverage,
  versionNotesDraftWarning,
  writeVersionNote,
} from '../lib/version-notes.js'

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ptask-version-notes-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const markerOf = (code) => `<!-- ptask:version-notes ${code} -->`
/** Auto-draft header: visible draft banner first, then the machine marker. */
const draftHeadOf = (code) => `${VERSION_NOTES_DRAFT_BANNER}\n\n${markerOf(code)}`
const countOf = (text, needle) => text.split(needle).length - 1
const isoString = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value

/** 递归检查返回数据中的每个字符串都不含项目根路径或绝对路径。 */
function assertNoRootLeak(value, root, where = 'result') {
  const forbidden = [...new Set([root, root.replace(/\\/g, '/'), root.replace(/\//g, '\\')])]
  const walk = (node, trail) => {
    if (typeof node === 'string') {
      for (const token of forbidden) {
        assert.equal(node.includes(token), false, `${trail} 不得包含项目根路径`)
      }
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
  assert.equal(JSON.stringify(value).includes(root), false, 'JSON 序列化结果不得包含项目根路径')
}

test('导出契约：里程碑级常量与函数存在，旧任务级导出已移除', () => {
  assert.deepEqual([...MILESTONE_DOC_SECTIONS], ['关键变更', '验证', '注意', '其他'], 'MILESTONE_DOC_SECTIONS 固定为四个输入小节')
  assert.equal(Object.isFrozen(MILESTONE_DOC_SECTIONS), true, 'MILESTONE_DOC_SECTIONS 冻结不可改')
  assert.equal(DEFAULT_NOTES_DIR, 'docs/versions')
  assert.equal(DEFAULT_ARCHIVE_DIR, 'docs/versions/archive')
  assert.equal(MAX_DOC_BYTES, 200 * 1024)
  assert.equal(VERSION_NOTES_MARKER_PREFIX, '<!-- ptask:version-notes ')
  assert.equal(VERSION_NOTES_DRAFT_LABEL, '机械草稿，禁止直接发布')
  assert.ok(VERSION_NOTES_DRAFT_BANNER.startsWith('> ⚠ 机械草稿，禁止直接发布'), '草稿标识位于自动产物首行')
  assert.match(VERSION_NOTES_DRAFT_BANNER, /--notes-file/)

  for (const name of [
    'DEFAULT_NOTES_DIR',
    'DEFAULT_ARCHIVE_DIR',
    'MAX_DOC_BYTES',
    'MILESTONE_DOC_SECTIONS',
    'VERSION_NOTES_MARKER_PREFIX',
    'VERSION_NOTES_DRAFT_LABEL',
    'VERSION_NOTES_DRAFT_BANNER',
    'isDraftNotesContent',
    'isDraftVersionNotes',
    'versionNotesDraftWarning',
    'notesDirs',
    'milestoneDocFileName',
    'readTextCapped',
    'firstH1',
    'readVersionDocs',
    'writeVersionNote',
    'compileVersionNotes',
    'archiveMilestoneDocs',
  ]) {
    assert.equal(name in versionNotes, true, `必须导出 ${name}`)
  }
  for (const name of ['smallVersionFileName', 'archiveVersionSmallFiles', 'SMALL_VERSION_SECTIONS']) {
    assert.equal(name in versionNotes, false, `旧任务级导出必须移除：${name}`)
  }
})

test('notesDirs：缺省/空配置回退默认目录，配置可覆盖且必须留在项目内', async () => {
  await withRoot(async (root) => {
    const defaults = {
      dir: path.join(root, DEFAULT_NOTES_DIR),
      archiveDir: path.join(root, DEFAULT_ARCHIVE_DIR),
    }
    assert.deepEqual(notesDirs(root), defaults, '不传配置时使用默认目录')
    assert.deepEqual(notesDirs(root, {}), defaults, '空配置回退默认目录')
    assert.deepEqual(notesDirs(root, { versioning: {} }), defaults, '空 versioning 回退默认目录')
    assert.deepEqual(
      notesDirs(root, { versioning: { notesDir: '', archiveDir: '   ' } }),
      defaults,
      '空白配置回退默认目录',
    )
    assert.deepEqual(
      notesDirs(root, { versioning: { notesDir: 'docs/releases', archiveDir: 'docs/releases/archive' } }),
      { dir: path.join(root, 'docs', 'releases'), archiveDir: path.join(root, 'docs', 'releases', 'archive') },
      'versioning.notesDir / archiveDir 覆盖默认目录',
    )
    assert.deepEqual(
      notesDirs(root, { versioning: { notesDir: 'docs\\windows\\notes' } }).dir,
      path.join(root, 'docs', 'windows', 'notes'),
      '反斜杠配置按项目相对路径归一化',
    )
    assert.deepEqual(
      notesDirs(root, { versioning: { notesDir: 'docs/releases' } }),
      { dir: path.join(root, 'docs', 'releases'), archiveDir: path.join(root, 'docs', 'releases', 'archive') },
      '只配置 notesDir 时归档目录默认位于 notesDir/archive',
    )
    assert.deepEqual(
      notesDirs(root, { versioning: { notesDir: 'docs/releases', archiveDir: '' } }),
      { dir: path.join(root, 'docs', 'releases'), archiveDir: path.join(root, 'docs', 'releases', 'archive') },
      'archiveDir 为空串时同样回退到 notesDir/archive',
    )

    const invalid = [
      { versioning: { notesDir: '../outside' } },
      { versioning: { notesDir: 'docs/../../outside' } },
      { versioning: { notesDir: path.join(root, 'inside-but-absolute') } },
      { versioning: { notesDir: '/tmp/outside' } },
      { versioning: { notesDir: 'C:\\outside' } },
      { versioning: { notesDir: '.' } },
      { versioning: { archiveDir: '../archive' } },
      { versioning: { notesDir: 'docs/versions', archiveDir: path.join(root, 'x') } },
    ]
    for (const config of invalid) {
      assert.throws(
        () => notesDirs(root, config),
        (error) => error && error.code === 'PATH_INVALID',
        `非法目录配置必须抛 PATH_INVALID：${JSON.stringify(config)}`,
      )
    }
    assert.throws(() => notesDirs('', {}), (error) => error && error.code === 'INVALID', '空根目录必须拒绝')
  })
})

test('milestoneDocFileName：按版本与里程碑内部编码命名，拒绝路径穿越、任务号、default 与非法编码', () => {
  assert.equal(milestoneDocFileName('v0.1.0', 'M-0031'), 'v0.1.0_M-0031.md')
  assert.equal(milestoneDocFileName('v0.1.0', 'M-0001'), 'v0.1.0_M-0001.md')
  assert.equal(milestoneDocFileName('v2.10.3-rc.1', 'M-12345'), 'v2.10.3-rc.1_M-12345.md', '安全字符（点/连字符/下划线/数字）保留')
  assert.equal(milestoneDocFileName('Release_1', 'M-0001'), 'Release_1_M-0001.md', '版本号大小写原样保留以兼容自定义格式')
  assert.equal(milestoneDocFileName(' v0.1.0 ', ' M-0031 '), 'v0.1.0_M-0031.md', '两端空白被裁剪')

  const invalidMilestones = [
    'T-0001', 'T-0438', 't-0001', 'default', 'DEFAULT', 'M-12', 'M-001', 'm-0001', 'M-000a', 'M-0001x',
    'X-0031', '../M-0031', 'M-0031/..', 'M-0031/2', 'M-0031\\2', '', '  ', 'M--0031', 'M-0031 x', 'M-0031\tM-0002', null, undefined, 12,
    'M-0001 M-0002', 'v0.1.0-M1',
  ]
  for (const milestoneCode of invalidMilestones) {
    assert.throws(
      () => milestoneDocFileName('v0.1.0', milestoneCode),
      (error) => error && error.code === 'INVALID',
      `非法里程碑编码必须拒绝：${JSON.stringify(milestoneCode)}`,
    )
  }
  for (const code of ['', '   ', '../v0.1.0', 'v0.1.0/../x', 'v0.1.0\\x', 'docs/v0.1.0', 'v..1', '.hidden', 'v0.1.0.', 'a b', 'a\u0000b', 'v'.repeat(80), null, 1]) {
    assert.throws(() => milestoneDocFileName(code, 'M-0001'), (error) => error && error.code === 'INVALID', `非法版本号必须拒绝：${String(code)}`)
  }
})

test('writeVersionNote：里程碑文件头、title/label 处理、append、覆盖与旧 taskId 拒绝', async () => {
  await withRoot(async (root) => {
    const first = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0031',
      milestoneLabel: 'v0.1.0-M23',
      title: '版本文档库',
      content: '## 关键变更\n- 里程碑版本文档按里程碑编写',
    })
    assert.equal(first.created, true, '首次写入 created 为 true')
    assert.equal(first.milestoneCode, 'M-0031')
    assert.equal(first.fileName, 'v0.1.0_M-0031.md')
    assert.equal('taskId' in first, false, '返回值不含任务编号字段')
    assert.equal(first.title, '版本文档库')
    assert.equal(first.content, '# v0.1.0-M23 版本文档库\n\n## 关键变更\n- 里程碑版本文档按里程碑编写\n', '未以一级标题开头时补 `# <里程碑标签> <标题>`')
    assert.ok(isoString(first.updatedAt), 'updatedAt 为 ISO 字符串')
    const file = path.join(root, 'docs', 'versions', 'v0.1.0_M-0031.md')
    assert.equal(await readFile(file, 'utf8'), first.content, '返回内容与落盘文件一致')
    await stat(file)

    const appended = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0031',
      milestoneLabel: 'v0.1.0-M23',
      content: '## 验证\n- node --test 通过',
      append: true,
    })
    assert.equal(appended.created, false, '追加到已有文件时 created 为 false')
    assert.equal(appended.title, '版本文档库', 'append 未传 title 时沿用现有文件标题')
    assert.equal(countOf(appended.content, '# v0.1.0-M23 版本文档库'), 1, 'append 不重复添加一级标题')
    assert.match(
      appended.content,
      /^# v0\.1\.0-M23 版本文档库\n\n## 关键变更\n- 里程碑版本文档按里程碑编写\n\n## 验证\n- node --test 通过\n$/,
      'append 以空行分隔追加在现有内容之后',
    )
    assert.ok(appended.content.startsWith(first.content.trimEnd()), '原有内容保持不变')
    assert.equal(await readFile(file, 'utf8'), appended.content)
    assert.ok(isoString(appended.updatedAt))

    // 覆盖且不传 label/title：保留现有标签前缀与标题。
    const overwritten = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0031',
      content: '## 验证\n- 测试通过',
      append: false,
    })
    assert.equal(overwritten.created, false, '覆盖已有文件时 created 为 false')
    assert.equal(overwritten.title, '版本文档库', '覆盖且未传 title 时沿用现有文件标题')
    assert.equal(overwritten.content, '# v0.1.0-M23 版本文档库\n\n## 验证\n- 测试通过\n', '覆盖替换正文并保留标签前缀与标题，旧正文不再存在')
    assert.equal(overwritten.content.includes('里程碑版本文档按里程碑编写'), false)

    const titled = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0031',
      milestoneLabel: 'v0.1.0-M23',
      title: '被忽略的新标题',
      content: '# v0.1.0-M23 定稿标题\n\n正文以自带一级标题开始',
    })
    assert.equal(titled.title, '定稿标题', 'content 自带一级标题时返回去掉里程碑标签后的标题')
    assert.equal(titled.content, '# v0.1.0-M23 定稿标题\n\n正文以自带一级标题开始\n', 'content 已以一级标题开头时不重复加标题')
    assert.equal(countOf(titled.content, '# v0.1.0-M23'), 1)

    // 无 title、无 label：文件头只写里程碑编码。
    const untitled = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0032',
      content: '## 关键变更\n- 无标题里程碑文档',
    })
    assert.equal(untitled.created, true)
    assert.equal(untitled.title, 'M-0032', '未传 title 时回退为里程碑编码')
    assert.equal(untitled.content, '# M-0032\n\n## 关键变更\n- 无标题里程碑文档\n', '回退标题不重复写成 M-0032 M-0032')
    const untitledAppend = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0032',
      title: '新标题不覆盖现有头部',
      content: '继续补充',
      append: true,
    })
    assert.equal(untitledAppend.content, '# M-0032\n\n## 关键变更\n- 无标题里程碑文档\n\n继续补充\n')
    assert.equal(untitledAppend.title, 'M-0032', '返回文档实际标题')

    // 无 title、有 label：文件头为 `# <label> <milestoneCode>`，标题回退里程碑编码。
    const labelled = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0033',
      milestoneLabel: 'v0.1.0-M25',
      content: '> 一句话结果：带显示标签的里程碑文档',
    })
    assert.equal(labelled.title, 'M-0033')
    assert.equal(labelled.content, '# v0.1.0-M25 M-0033\n\n> 一句话结果：带显示标签的里程碑文档\n')

    // title 自带标签或编码前缀：不再重复拼接。
    const titleWithLabel = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0034',
      milestoneLabel: 'v0.1.0-M26',
      title: 'v0.1.0-M26 带标签标题',
      content: '## 关键变更\n- 标题自带标签',
    })
    assert.equal(titleWithLabel.content, '# v0.1.0-M26 带标签标题\n\n## 关键变更\n- 标题自带标签\n', 'title 已带标签时不重复拼接标签')
    assert.equal(titleWithLabel.title, '带标签标题')
    const titleWithCode = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0035',
      title: 'M-0035 带编码标题',
      content: '- 标题自带编码',
    })
    assert.equal(titleWithCode.content, '# M-0035 带编码标题\n\n- 标题自带编码\n', 'title 已带里程碑编码时不重复拼接编码')
    assert.equal(titleWithCode.title, '带编码标题')

    await assert.rejects(
      async () => writeVersionNote(root, undefined, { versionCode: 'v0.1.0', milestoneCode: 'M-0040', content: '   ' }),
      (error) => error && error.code === 'INVALID',
      '空内容必须拒绝',
    )
    assert.throws(() => writeVersionNote(root, undefined, { versionCode: '../x', milestoneCode: 'M-0040', content: 'x' }), (error) => error && error.code === 'INVALID')
    assert.throws(() => writeVersionNote(root, undefined, { versionCode: 'v0.1.0', milestoneCode: 'T-0438', content: 'x' }), (error) => error && error.code === 'INVALID', '任务编号不得作为里程碑编码')
    assert.throws(() => writeVersionNote(root, undefined, { versionCode: 'v0.1.0', milestoneCode: 'default', content: 'x' }), (error) => error && error.code === 'INVALID')
    assert.throws(() => writeVersionNote(root, undefined, { versionCode: 'v0.1.0', milestoneCode: '../M-0001', content: 'x' }), (error) => error && error.code === 'INVALID')
    assert.throws(() => writeVersionNote(root, undefined, { versionCode: 'v0.1.0', content: 'x' }), (error) => error && error.code === 'INVALID', '缺少 milestoneCode 必须拒绝')
    assert.throws(
      () => writeVersionNote(root, undefined, { versionCode: 'v0.1.0', taskId: 'T-0438', content: 'x' }),
      (error) => error && error.code === 'INVALID',
      '旧 taskId 参数不再被接受',
    )

    const customConfig = { versioning: { notesDir: 'docs/releases', archiveDir: 'docs/releases/archive' } }
    const custom = writeVersionNote(root, customConfig, {
      versionCode: 'v0.2.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.2.0-M1',
      title: '自定义目录',
      content: '写入自定义 notesDir',
    })
    assert.equal(custom.fileName, 'v0.2.0_M-0001.md')
    assert.equal(custom.content, '# v0.2.0-M1 自定义目录\n\n写入自定义 notesDir\n')
    assert.equal(
      await readFile(path.join(root, 'docs', 'releases', 'v0.2.0_M-0001.md'), 'utf8'),
      custom.content,
      '遵循 config.versioning.notesDir 覆盖目录',
    )
    assert.equal(custom.created, true)
  })
})

test('readVersionDocs：读取版本说明与里程碑文档、忽略旧 _T- 与无关文件、排序且不泄露根路径', async () => {
  await withRoot(async (root) => {
    const versionsDir = path.join(root, 'docs', 'versions')
    await mkdir(versionsDir, { recursive: true })
    // 先写 M-0031 再写 M-0002，验证结果按里程碑编码升序。
    const m23 = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0031',
      milestoneLabel: 'v0.1.0-M23',
      title: '版本文档库',
      content: '## 关键变更\n- 里程碑版本文档库',
    })
    const m2 = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0002',
      milestoneLabel: 'v0.1.0-M2',
      title: '进度页投影',
      content: '## 关键变更\n- 版本数据投影',
    })
    await writeFile(path.join(versionsDir, 'v0.1.0.md'), '# v0.1.0 版本说明\n\n人工整理的版本说明\n', 'utf8')
    // 旧任务级文件必须被忽略。
    await writeFile(path.join(versionsDir, 'v0.1.0_T-0001.md'), '# T-0001 旧任务级文档\n\n不应出现\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.1.0_T-0002.md'), '# T-0002 旧任务级文档\n\n不应出现\n', 'utf8')
    // 其他版本与无关文件必须被忽略。
    await writeFile(path.join(versionsDir, 'v0.2.0_M-0001.md'), '# v0.2.0-M1 其他版本\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.2.0.md'), '# v0.2.0 其他版本说明\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.1.0_README.md'), '不是里程碑编码\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.1.0_M-0031.md.bak'), '备份文件\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.1.0_M-12.md'), '# 不足四位数字的编码\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.1.0_default.md'), '# default\n', 'utf8')
    await writeFile(path.join(versionsDir, 'notes.txt'), '杂项\n', 'utf8')
    await mkdir(path.join(versionsDir, 'v0.1.0_M-0009.md'), { recursive: true })

    const docs = readVersionDocs(root, undefined, 'v0.1.0')
    assert.equal(docs.code, 'v0.1.0')
    assert.equal('smallVersions' in docs, false, '不再返回 smallVersions 字段')
    assert.equal(docs.notes.exists, true)
    assert.equal(docs.notes.fileName, 'v0.1.0.md')
    assert.equal(docs.notes.title, 'v0.1.0 版本说明', 'notes.title 取首个一级标题')
    assert.equal(docs.notes.content, '# v0.1.0 版本说明\n\n人工整理的版本说明\n')
    assert.ok(isoString(docs.notes.updatedAt), 'notes.updatedAt 为 ISO 字符串')
    assert.equal(docs.notes.draft, false, '人工版本说明不是草稿')
    assert.equal(new Set(Object.keys(docs.notes)).size, 6, 'notes 只含契约字段（含 draft 标记）')

    assert.deepEqual(Object.keys(docs).sort(), ['archived', 'code', 'milestoneDocs', 'notes'], '顶层只含里程碑级字段')
    assert.deepEqual(docs.milestoneDocs.map((item) => item.milestoneCode), ['M-0002', 'M-0031'], '只匹配当前版本的里程碑文档并按编码升序')
    const [d1, d2] = docs.milestoneDocs
    assert.deepEqual(Object.keys(d1).sort(), ['content', 'fileName', 'milestoneCode', 'title', 'updatedAt'])
    assert.equal(d1.fileName, 'v0.1.0_M-0002.md')
    assert.equal(d1.title, '进度页投影', '标题取一级标题并去掉里程碑标签前缀')
    assert.equal(d1.content, m2.content)
    assert.equal('taskId' in d1, false, '文档项不含任务编号')
    assert.ok(isoString(d1.updatedAt))
    assert.equal(d2.fileName, 'v0.1.0_M-0031.md')
    assert.equal(d2.title, '版本文档库')
    assert.equal(d2.content, m23.content)

    assert.deepEqual(docs.archived, {
      exists: false,
      dir: 'docs/versions/archive/v0.1.0',
      archivedAt: null,
      milestoneDocs: [],
    }, '未归档时 archived 为空结构且 dir 为相对路径')
    assertNoRootLeak(docs, root)

    const missing = readVersionDocs(root, undefined, 'v9.9.9')
    assert.deepEqual(missing, {
      code: 'v9.9.9',
      notes: { exists: false, fileName: 'v9.9.9.md', title: '', content: '', updatedAt: null, draft: false },
      milestoneDocs: [],
      archived: { exists: false, dir: 'docs/versions/archive/v9.9.9', archivedAt: null, milestoneDocs: [] },
    }, '不存在的版本返回空结构')

    const customConfig = { versioning: { notesDir: 'docs/releases', archiveDir: 'docs/releases/archive' } }
    writeVersionNote(root, customConfig, {
      versionCode: 'v0.2.0',
      milestoneCode: 'M-0007',
      milestoneLabel: 'v0.2.0-M7',
      title: '自定义',
      content: '自定义目录内容',
    })
    const customDocs = readVersionDocs(root, customConfig, 'v0.2.0')
    assert.equal(customDocs.notes.exists, false, '自定义目录下没有版本说明')
    assert.equal(customDocs.milestoneDocs.length, 1)
    assert.equal(customDocs.milestoneDocs[0].milestoneCode, 'M-0007')
    assert.equal(customDocs.milestoneDocs[0].title, '自定义')
    assert.equal(customDocs.archived.dir, 'docs/releases/archive/v0.2.0', '归档目录相对路径随配置变化')
    assertNoRootLeak(customDocs, root)

    assert.throws(() => readVersionDocs(root, undefined, '../v0.1.0'), (error) => error && error.code === 'INVALID')
  })
})

test('readVersionDocs：标题前缀提取规则（标签/编码/仅标识/无 H1/自定义标题）', async () => {
  await withRoot(async (root) => {
    const versionsDir = path.join(root, 'docs', 'versions')
    await mkdir(versionsDir, { recursive: true })
    const samples = [
      ['M-0001', '# v0.5.0-M23 带标签的里程碑标题\n\n正文\n', '带标签的里程碑标题'],
      ['M-0002', '# M-0040 带编码的里程碑标题\n\n正文\n', '带编码的里程碑标题'],
      ['M-0003', '# v0.5.0-M23\n\n只有标签\n', 'v0.5.0-M23'],
      ['M-0004', '# M-0041\n\n只有编码\n', 'M-0041'],
      ['M-0005', '没有一级标题的里程碑正文\n', 'M-0005'],
      ['M-0006', '# 自定义里程碑标题\n\n正文\n', '自定义里程碑标题'],
      ['M-0007', '# Release_2-M7 自定义格式标签\n\n正文\n', '自定义格式标签'],
    ]
    for (const [milestoneCode, content] of samples) {
      await writeFile(path.join(versionsDir, `v0.5.0_${milestoneCode}.md`), content, 'utf8')
    }
    const docs = readVersionDocs(root, undefined, 'v0.5.0')
    const byCode = Object.fromEntries(docs.milestoneDocs.map((item) => [item.milestoneCode, item]))
    assert.deepEqual(docs.milestoneDocs.map((item) => item.milestoneCode), samples.map(([code]) => code), '按 milestoneCode 数值升序')
    for (const [milestoneCode, content, expectedTitle] of samples) {
      assert.equal(byCode[milestoneCode].title, expectedTitle, `${milestoneCode} 标题提取`)
      assert.equal(byCode[milestoneCode].content, content)
      assert.equal(byCode[milestoneCode].fileName, `v0.5.0_${milestoneCode}.md`)
    }
    assertNoRootLeak(docs, root)
  })
})

test('readVersionDocs：损坏文件与超长文件优雅降级，200KB 按字符边界截断', async () => {
  await withRoot(async (root) => {
    const versionsDir = path.join(root, 'docs', 'versions')
    await mkdir(versionsDir, { recursive: true })
    // 无一级标题：notes 回退文件名，里程碑文档回退里程碑编码。
    await writeFile(path.join(versionsDir, 'v0.3.0.md'), '没有标题的版本说明正文\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.3.0_M-0001.md'), '没有标题的里程碑正文\n', 'utf8')
    // 超长中文里程碑文档：UTF-8 多字节字符不能从中间截断。
    const chineseDoc = `# v0.3.0-M2 长文\n\n${'中'.repeat(100000)}\n`
    await writeFile(path.join(versionsDir, 'v0.3.0_M-0002.md'), chineseDoc, 'utf8')
    // 超长 ASCII 里程碑文档：截断到恰好 200KB。
    const asciiDoc = `# v0.3.0-M3 长文\n\n${'a'.repeat(MAX_DOC_BYTES + 500)}`
    await writeFile(path.join(versionsDir, 'v0.3.0_M-0003.md'), asciiDoc, 'utf8')
    // 归档目录：坏 manifest、旧 _T- 副本、无关文件、目录伪装成里程碑文档。
    const archiveDir = path.join(versionsDir, 'archive', 'v0.3.0')
    await mkdir(archiveDir, { recursive: true })
    await writeFile(path.join(archiveDir, 'v0.3.0_M-0001.md'), '# v0.3.0-M1 归档副本\n\n归档正文\n', 'utf8')
    await writeFile(path.join(archiveDir, 'v0.3.0_T-0001.md'), '# T-0001 旧任务级归档副本\n', 'utf8')
    await writeFile(path.join(archiveDir, 'manifest.json'), '{ 不是合法 JSON', 'utf8')
    await writeFile(path.join(archiveDir, 'random.txt'), '无关文件\n', 'utf8')
    await mkdir(path.join(archiveDir, 'v0.3.0_M-0009.md'), { recursive: true })

    const docs = readVersionDocs(root, undefined, 'v0.3.0')
    assert.equal(docs.notes.exists, true)
    assert.equal(docs.notes.title, 'v0.3.0.md', '版本说明没有一级标题时回退文件名')
    assert.equal(docs.notes.content, '没有标题的版本说明正文\n')

    const byCode = Object.fromEntries(docs.milestoneDocs.map((item) => [item.milestoneCode, item]))
    assert.deepEqual(Object.keys(byCode), ['M-0001', 'M-0002', 'M-0003'], '忽略目录伪装与旧 _T- 文件')
    assert.equal(byCode['M-0001'].title, 'M-0001', '没有一级标题时回退里程碑编码')
    assert.equal(byCode['M-0001'].content, '没有标题的里程碑正文\n')
    assert.equal(byCode['M-0002'].title, '长文')
    assert.equal(byCode['M-0002'].content.includes('\uFFFD'), false, '截断不得产生替换字符')
    assert.ok(Buffer.byteLength(byCode['M-0002'].content, 'utf8') <= MAX_DOC_BYTES, '中文超长内容不超过 200KB')
    assert.ok(byCode['M-0002'].content.endsWith('中'), '按完整中文字符边界截断')
    assert.ok(byCode['M-0002'].content.length < chineseDoc.length, '超长内容已被截断')
    assert.equal(Buffer.byteLength(byCode['M-0003'].content, 'utf8'), MAX_DOC_BYTES, 'ASCII 超长内容截断到恰好 200KB 字节')
    assert.ok(byCode['M-0003'].content.endsWith('a'))
    assert.equal(byCode['M-0003'].content.includes('\uFFFD'), false)

    assert.equal(docs.archived.exists, true, '坏 manifest 不影响归档目录识别')
    assert.equal(docs.archived.dir, 'docs/versions/archive/v0.3.0')
    assert.deepEqual(docs.archived.milestoneDocs.map((item) => item.milestoneCode), ['M-0001'], '归档只匹配里程碑副本，忽略旧 _T-、manifest.json 与其他文件')
    assert.equal(docs.archived.milestoneDocs[0].title, '归档副本', '归档副本标题同样去掉里程碑标签前缀')
    assert.equal(docs.archived.milestoneDocs[0].content, '# v0.3.0-M1 归档副本\n\n归档正文\n')
    assert.equal(docs.archived.milestoneDocs[0].fileName, 'v0.3.0_M-0001.md')
    assert.equal('taskId' in docs.archived.milestoneDocs[0], false)
    assert.ok(isoString(docs.archived.milestoneDocs[0].archivedAt), '无 manifest 时 archivedAt 回退副本修改时间')
    assert.ok(isoString(docs.archived.archivedAt), '无 manifest 时 archived.archivedAt 回退副本/目录时间')
    assertNoRootLeak(docs, root)
  })
})

test('readTextCapped：BOM 去除、UTF-8 边界安全截断', async () => {
  await withRoot(async (root) => {
    const raw = path.join(root, 'raw')
    await mkdir(raw, { recursive: true })
    const bomFile = path.join(raw, 'bom.md')
    await writeFile(bomFile, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# 标题\n正文', 'utf8')]))
    const bom = readTextCapped(bomFile)
    assert.equal(bom.content, '# 标题\n正文', '读取时去除 UTF-8 BOM')
    assert.equal(bom.truncated, false)

    const boundaryFile = path.join(raw, 'boundary.md')
    // 998 个 ASCII + 1 个 3 字节汉字 = 1001 字节；上限 1000 字节时不能截出半个汉字。
    await writeFile(boundaryFile, `${'a'.repeat(998)}中`, 'utf8')
    const cut = readTextCapped(boundaryFile, 1000)
    assert.equal(cut.content, 'a'.repeat(998), '不完整的 UTF-8 尾部序列被丢弃')
    assert.equal(cut.truncated, true)
    assert.equal(cut.content.includes('\uFFFD'), false)
    const full = readTextCapped(boundaryFile, 1001)
    assert.equal(full.content, `${'a'.repeat(998)}中`, '恰好完整时保留汉字')
    assert.equal(full.truncated, false)

    assert.equal(firstH1('# M-0031 标题 ##\n正文'), 'M-0031 标题', 'firstH1 去掉尾部井号与空白')
    assert.equal(firstH1('## 二级标题\n正文'), '', '二级标题不算一级标题')
  })
})

test('compileVersionNotes：汇总里程碑文档为四节（本版重点/主要变更/使用与验证/注意事项），按小节聚合去重且不输出文件/编码', async () => {
  await withRoot(async (root) => {
    writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0002',
      milestoneLabel: 'v0.1.0-M2',
      title: '文档库交付',
      content: [
        '## 关键变更',
        '- 里程碑版本文档按里程碑编写',
        '- 版本说明自动汇总',
        '## 验证',
        '- node --test 通过',
        '- 无绝对路径泄露',
        '## 注意',
        '- 旧 _T- 文档不再读取',
        '## 其他',
        '- 仅测试使用临时目录',
      ].join('\n'),
    })
    writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0031',
      milestoneLabel: 'v0.1.0-M23',
      title: '进度页投影',
      content: [
        '> 一句话结果：本版交付可验收',
        '开头的摘要段落',
        '## 关键变更',
        '- 版本说明自动汇总',
        '- 进度页展示里程碑文档',
        '- 进度页展示里程碑文档',
        '## 改了什么',
        '- 别名小节归入主要变更',
        '## 验证',
        '- node --test 通过',
        '- 页面空态验证',
        '正文段落说明',
        '## 影响与迁移',
        '- 无',
        '## 注意',
        '- 旧 _T- 文档不再读取',
        '- 注意项的重复行只保留一次',
        '## 结果与验证',
        '- 结果别名归入使用与验证',
        '## 自定义小节名',
        '- 未知标题归入注意事项',
      ].join('\n'),
    })
    // 旧任务级文件不得参与汇总。
    await writeFile(
      path.join(root, 'docs', 'versions', 'v0.1.0_T-0001.md'),
      '# T-0001 旧任务级文档\n\n## 改了什么\n- 不应被汇总的旧任务内容\n',
      'utf8',
    )

    const compiled = compileVersionNotes(root, undefined, 'v0.1.0', { fallbackText: '有可合并里程碑文档时不应使用 fallback' })
    assert.equal(compiled.written, true)
    assert.equal(compiled.source, 'compiled')
    assert.equal(compiled.draft, true, '自动汇总产物标记为草稿')
    assert.equal(isDraftVersionNotes(compiled), true)
    assert.equal(compiled.fileName, 'v0.1.0.md')
    assert.ok(isoString(compiled.updatedAt))
    const content = compiled.content
    const head = content.split('\n')
    assert.equal(head[0], VERSION_NOTES_DRAFT_BANNER, '首行为“机械草稿，禁止直接发布”标识')
    assert.ok(head[0].includes(VERSION_NOTES_DRAFT_LABEL))
    assert.equal(head[1], '')
    assert.equal(head[2], markerOf('v0.1.0'), '草稿标识仍保留自动生成标记（重编译可识别）')
    assert.equal(head[3], '# v0.1.0 版本说明', '自动标记后为版本说明一级标题')
    assert.equal(head[4], '')
    assert.equal(head[5], '## 本版重点', '一句话结果/前置摘要归入本版重点，不落入注意事项')
    assert.equal(compiled.warnings.length, 1, '仅未知二级标题产生告警')
    assert.match(compiled.warnings[0], /未识别标题「自定义小节名」/)
    assert.match(compiled.warnings[0], /已归入其他\/注意事项/)
    assert.match(compiled.warnings[0], /--notes-file/)
    assert.match(compiled.warnings[0], /v0\.1\.0_M-0031\.md/)
    assert.equal(content.includes('fallback'), false, '已有里程碑文档时不使用 fallbackText')
    assert.equal(content.includes('不应被汇总的旧任务内容'), false, '旧 _T- 文件不参与汇总')

    const order = ['## 本版重点', '## 主要变更', '## 使用与验证', '## 注意事项'].map((heading) => content.indexOf(heading))
    assert.ok(order.every((index) => index > 0), '四个精简小节按固定顺序出现')
    assert.deepEqual([...order].sort((left, right) => left - right), order, '小节顺序固定为 本版重点 → 主要变更 → 使用与验证 → 注意事项')
    assert.deepEqual(
      content.split('\n').filter((line) => line.startsWith('## ')),
      ['## 本版重点', '## 主要变更', '## 使用与验证', '## 注意事项'],
      '汇总结果只保留四个输出小节标题，不保留任何来源小节标题',
    )

    const section = (name) => {
      const start = content.indexOf(`## ${name}`)
      const rest = content.slice(start)
      const next = rest.indexOf('\n## ', 1)
      return next === -1 ? rest : rest.slice(0, next)
    }
    const changes = section('主要变更')
    assert.match(
      changes,
      /- 里程碑版本文档按里程碑编写\n- 版本说明自动汇总\n- 进度页展示里程碑文档\n- 别名小节归入主要变更\n/,
      '关键变更/改了什么聚合并按来源顺序保留列表项',
    )
    assert.equal(countOf(changes, '- 版本说明自动汇总'), 1, '跨里程碑重复行只保留一次')
    assert.equal(countOf(changes, '- 进度页展示里程碑文档'), 1, '同一里程碑内重复行也去重')
    assert.equal(countOf(content, '## 主要变更'), 1, '多个来源小节聚合为一个小节')

    const usage = section('使用与验证')
    assert.match(usage, /- node --test 通过\n- 无绝对路径泄露\n- 页面空态验证\n/, '验证小节聚合并去重、保持来源顺序')
    assert.equal(countOf(usage, '- node --test 通过'), 1)
    assert.ok(usage.includes('正文段落说明'), '无列表段落同样聚合')
    assert.ok(usage.includes('- 结果别名归入使用与验证'), '结果与验证别名归入使用与验证')
    assert.ok(usage.indexOf('- 页面空态验证') < usage.indexOf('正文段落说明'), '保持原来的行顺序')

    const highlights = section('本版重点')
    assert.match(highlights, /- 本版交付可验收/, '一句话结果去掉标签后归入本版重点列表')
    assert.ok(highlights.includes('开头的摘要段落'), '首个二级标题前的前置摘要归入本版重点')
    const notes = section('注意事项')
    assert.match(notes, /- 旧 _T- 文档不再读取\n- 仅测试使用临时目录\n/, '注意与其他小节合并到注意事项')
    assert.equal(countOf(notes, '- 旧 _T- 文档不再读取'), 1, '注意/其他合并后跨小节重复行只保留一次')
    assert.equal(countOf(notes, '- 无'), 1)
    assert.equal(notes.includes('开头的摘要段落'), false, '前置摘要不再污染注意事项')
    assert.equal(notes.includes('本版交付可验收'), false, '一句话结果不再进入注意事项')
    assert.ok(notes.includes('- 注意项的重复行只保留一次'))
    assert.ok(notes.includes('- 未知标题归入注意事项'), '未知 ## 小节归入其他再进注意事项')
    assert.equal(notes.includes('## 自定义小节名'), false, '原小节标题不进入汇总正文')

    for (const forbidden of [
      'M-0002', 'M-0031', 'v0.1.0-M2', 'v0.1.0-M23', 'v0.1.0_M-0002.md', 'v0.1.0_M-0031.md',
      'T-0001', '文档库交付', '进度页投影',
    ]) {
      assert.equal(content.includes(forbidden), false, `汇总正文不得出现逐里程碑文件名/编码/任务编号/标题：${forbidden}`)
    }
    assert.equal(await readFile(path.join(root, 'docs', 'versions', 'v0.1.0.md'), 'utf8'), content, '汇总结果写入版本说明文件')
    assertNoRootLeak(compiled, root)
  })
})

test('compileVersionNotes：自动汇总可重编译，人工定稿默认保留，force 与 notesContent 按约定覆盖', async () => {
  await withRoot(async (root) => {
    const notesFile = path.join(root, 'docs', 'versions', 'v0.1.0.md')
    writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.1.0-M1',
      title: '文档库',
      content: '## 关键变更\n- 第一条',
    })
    const auto = compileVersionNotes(root, undefined, 'v0.1.0')
    assert.equal(auto.written, true)
    assert.equal(auto.source, 'compiled')
    assert.equal(auto.draft, true)
    assert.equal(isDraftVersionNotes(auto), true)

    // 追加里程碑文档后再编译：自动生成的文档（含标记）会被重新汇总。
    writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0002',
      milestoneLabel: 'v0.1.0-M2',
      title: '投影',
      content: '## 关键变更\n- 第二条',
    })
    const recompiled = compileVersionNotes(root, undefined, 'v0.1.0')
    assert.equal(recompiled.written, true)
    assert.equal(recompiled.source, 'compiled')
    assert.equal(recompiled.draft, true)
    assert.ok(recompiled.content.includes('- 第一条'))
    assert.ok(recompiled.content.includes('- 第二条'))
    assert.ok(recompiled.content.startsWith(`${draftHeadOf('v0.1.0')}\n# v0.1.0 版本说明\n\n## 主要变更`), '自动标记仍被识别并重编译，首行保留草稿标识')
    assert.deepEqual(recompiled.warnings, [])

    // 人工定稿（无标记）：非 force 时保留，即使存在可合并的里程碑文档。
    const human = '# v0.1.0 正式版\n\n人工定稿正文：对外发布说明\n'
    await writeFile(notesFile, human, 'utf8')
    const kept = compileVersionNotes(root, undefined, 'v0.1.0', { fallbackText: '不应覆盖人工定稿' })
    assert.equal(kept.written, false, '人工定稿默认不改写')
    assert.equal(kept.source, 'existing')
    assert.equal(kept.draft, false, '人工定稿不是草稿')
    assert.equal(isDraftVersionNotes(kept), false)
    assert.equal(versionNotesDraftWarning(kept), '', '人工定稿不产生发版草稿告警')
    assert.equal(kept.fileName, 'v0.1.0.md')
    assert.equal(kept.content, human, '返回现有定稿全文')
    assert.ok(isoString(kept.updatedAt))
    assert.deepEqual(kept.warnings, [])
    assert.equal(await readFile(notesFile, 'utf8'), human, '人工定稿文件保持原样')

    // force=true 时允许用汇总结果覆盖人工定稿。
    const forced = compileVersionNotes(root, undefined, 'v0.1.0', { force: true })
    assert.equal(forced.written, true)
    assert.equal(forced.source, 'compiled')
    assert.equal(forced.draft, true)
    assert.ok(forced.content.startsWith(`${draftHeadOf('v0.1.0')}\n# v0.1.0 版本说明`))
    assert.ok(forced.content.includes(markerOf('v0.1.0')))
    assert.ok(forced.content.includes('- 第一条'))
    assert.match(versionNotesDraftWarning(forced), /机械草稿/)
    assert.ok(forced.content.includes('- 第二条'))
    assert.equal(forced.content.includes('人工定稿正文'), false)
    assert.equal(await readFile(notesFile, 'utf8'), forced.content)

    // 传入 notesContent：逐字写入定稿、不加自动标记、覆盖现有文档（无需 force）。
    const manualContent = '# v0.1.0 发布说明\n\n人工定稿：可带任何人工内容\n\n- 保留原格式\n'
    const manual = compileVersionNotes(root, undefined, 'v0.1.0', { notesContent: manualContent })
    assert.equal(manual.written, true)
    assert.equal(manual.source, 'manual')
    assert.equal(manual.draft, false)
    assert.equal(isDraftVersionNotes(manual), false)
    assert.equal(versionNotesDraftWarning(manual), '', '人工定稿不产生发版草稿告警')
    assert.equal(manual.content, manualContent, '人工定稿内容原样写入')
    assert.equal(manual.content.includes('ptask:version-notes'), false, '人工定稿不自动加生成标记')
    assert.equal(manual.content.includes(VERSION_NOTES_DRAFT_LABEL), false, '人工定稿不带“机械草稿，禁止直接发布”标识')
    assert.deepEqual(manual.warnings, [])
    assert.equal(await readFile(notesFile, 'utf8'), manualContent)

    // 定稿后再自动 compile：无标记视为人工定稿，保留不改。
    const keptAgain = compileVersionNotes(root, undefined, 'v0.1.0')
    assert.equal(keptAgain.written, false)
    assert.equal(keptAgain.source, 'existing')
    assert.equal(keptAgain.draft, false)
    assert.equal(keptAgain.content, manualContent)
    assert.equal(await readFile(notesFile, 'utf8'), manualContent)
  })
})

test('compileVersionNotes：无里程碑文档无文档时用 fallbackText 生成最小文档，旧 _T- 文件不参与，否则返回空结果', async () => {
  await withRoot(async (root) => {
    const empty = compileVersionNotes(root, undefined, 'v0.4.0')
    assert.deepEqual(empty, { content: '', fileName: 'v0.4.0.md', updatedAt: null, written: false, source: 'empty', draft: false, warnings: [] }, '无里程碑文档、无文档、无 fallbackText 时返回空结果')
    assert.equal(isDraftVersionNotes(empty), false)
    assert.equal(versionNotesDraftWarning(empty), '')
    await assert.rejects(stat(path.join(root, 'docs', 'versions', 'v0.4.0.md')), '空结果不创建文件')

    // 只有旧任务级文件时仍视为没有任何版本文档。
    await mkdir(path.join(root, 'docs', 'versions'), { recursive: true })
    await writeFile(path.join(root, 'docs', 'versions', 'v0.4.0_T-0001.md'), '# T-0001 旧任务级文档\n\n## 改了什么\n- 旧内容\n', 'utf8')
    const legacyOnly = compileVersionNotes(root, undefined, 'v0.4.0')
    assert.deepEqual(legacyOnly, { content: '', fileName: 'v0.4.0.md', updatedAt: null, written: false, source: 'empty', draft: false, warnings: [] }, '旧 _T- 文件不触发自动汇总')

    const fallback = compileVersionNotes(root, undefined, 'v0.4.0', { fallbackText: '目标：交付版本说明\n\n验收：可读且可恢复' })
    assert.equal(fallback.written, true)
    assert.equal(fallback.source, 'fallback')
    assert.equal(fallback.draft, true, 'fallback 自动产物也是草稿')
    assert.equal(fallback.fileName, 'v0.4.0.md')
    assert.deepEqual(fallback.warnings, [])
    assert.equal(
      fallback.content,
      `${draftHeadOf('v0.4.0')}\n# v0.4.0 版本说明\n\n目标：交付版本说明\n\n验收：可读且可恢复\n`,
      'fallbackText 生成带草稿标识与自动标记的最小文档',
    )
    assert.equal(fallback.content.split('\n')[0], VERSION_NOTES_DRAFT_BANNER)
    assert.match(versionNotesDraftWarning(fallback), /机械草稿/)
    assert.match(versionNotesDraftWarning(fallback), /--notes-file/)
    assert.equal(await readFile(path.join(root, 'docs', 'versions', 'v0.4.0.md'), 'utf8'), fallback.content)

    // 再次 compile（无里程碑文档、已自动生成）：保留现有文档，不被 fallback 冲掉。
    const preserved = compileVersionNotes(root, undefined, 'v0.4.0', { fallbackText: '不同的 fallback' })
    assert.equal(preserved.written, false, '已生成的版本说明不被 fallback 覆盖')
    assert.equal(preserved.source, 'existing')
    assert.equal(preserved.draft, true, '被保留的旧自动文档仍识别为草稿，不能冒充人工定稿')
    assert.equal(isDraftVersionNotes(preserved), true)
    assert.match(versionNotesDraftWarning(preserved), /机械草稿/)
    assert.deepEqual(preserved.warnings, [])
    assert.equal(preserved.content, fallback.content)
    assert.equal(await readFile(path.join(root, 'docs', 'versions', 'v0.4.0.md'), 'utf8'), fallback.content)

    const forcedFallback = compileVersionNotes(root, undefined, 'v0.4.0', { force: true, fallbackText: '重写后的最小说明' })
    assert.equal(forcedFallback.written, true)
    assert.equal(forcedFallback.source, 'fallback')
    assert.equal(forcedFallback.draft, true)
    assert.ok(forcedFallback.content.includes('重写后的最小说明'))
    assert.ok(forcedFallback.content.startsWith(`${draftHeadOf('v0.4.0')}\n# v0.4.0 版本说明`))

    const h1Fallback = compileVersionNotes(root, undefined, 'v0.5.0', { fallbackText: '# 自定义标题\n\n正文' })
    assert.equal(h1Fallback.source, 'fallback')
    assert.equal(h1Fallback.draft, true)
    assert.equal(h1Fallback.content, `${draftHeadOf('v0.5.0')}\n# 自定义标题\n\n正文\n`, 'fallbackText 自带一级标题时不重复加标题，且保留草稿标识/标记')
    assert.equal(countOf(h1Fallback.content, '# '), 1)
    assert.equal(h1Fallback.content.split('\n')[0], VERSION_NOTES_DRAFT_BANNER)
  })
})

+test('compileVersionNotes：固定/别名标题不告警，未识别二级标题进入 warnings 并提示 --notes-file 定稿', async () => {
  await withRoot(async (root) => {
    writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.1.0-M1',
      title: '固定标题与别名',
      content: [
        '## 关键变更',
        '- 变更一',
        '## 改了什么',
        '- 变更二',
        '## 验证',
        '- 验证一',
        '## 结果与验证',
        '- 验证二',
        '## 注意',
        '- 注意一',
        '## 影响与迁移',
        '- 注意二',
        '## 其他',
        '- 其他一',
        '## 备注',
        '- 其他二',
      ].join('\n'),
    })
    const clean = compileVersionNotes(root, undefined, 'v0.1.0')
    assert.equal(clean.written, true)
    assert.equal(clean.draft, true)
    assert.deepEqual(clean.warnings, [], '固定标题与已知别名不产生未识别告警')
    assert.equal(clean.content.includes('未识别'), false, '汇总正文不混入告警文本')

    // 第二个里程碑文档带两个非固定二级标题：内容仍兼容归入注意事项，但必须告警。
    writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0002',
      milestoneLabel: 'v0.1.0-M2',
      title: '未知标题文档',
      content: '## 背景\n- 背景说明\n\n## 后续计划\n- 后续安排',
    })
    const warned = compileVersionNotes(root, undefined, 'v0.1.0')
    assert.equal(warned.written, true)
    assert.equal(warned.source, 'compiled')
    assert.equal(warned.draft, true)
    assert.equal(warned.warnings.length, 2, '两个未识别二级标题各产生一条告警')
    assert.match(warned.warnings[0], /未识别标题「背景」/)
    assert.match(warned.warnings[0], /v0\.1\.0_M-0002\.md/)
    assert.match(warned.warnings[0], /已归入其他\/注意事项/)
    assert.match(warned.warnings[0], /--notes-file/)
    assert.match(warned.warnings[0], /references\/doc-writing\.md/)
    assert.match(warned.warnings[1], /未识别标题「后续计划」/)
    assert.equal(warned.warnings.some((w) => /「(关键变更|改了什么|验证|结果与验证|注意|影响与迁移|其他|备注)」/.test(w)), false, '已知标题/别名不会被告警')
    assert.match(warned.content, /## 注意事项/, '未识别标题内容兼容归入注意事项，不被静默丢弃')
    assert.ok(warned.content.includes('- 背景说明'))
    assert.ok(warned.content.includes('- 后续安排'))
    assert.equal(warned.content.split('\n')[0], VERSION_NOTES_DRAFT_BANNER, '含未识别标题的自动产物仍是草稿标识首行')
    assert.ok(warned.content.includes(markerOf('v0.1.0')))

    // 人工 --notes-file 定稿：不继承草稿标识，也不带未识别标题告警。
    const finalContent = '# v0.1.0 版本说明\n\n人工定稿：已按 v1.3 整篇重写。\n'
    const final = compileVersionNotes(root, undefined, 'v0.1.0', { notesContent: finalContent })
    assert.equal(final.source, 'manual')
    assert.equal(final.draft, false)
    assert.deepEqual(final.warnings, [])
    assert.equal(final.content, finalContent)
    assert.equal(final.content.includes(VERSION_NOTES_DRAFT_LABEL), false)
    assert.equal(final.content.includes('未识别标题'), false)
    // 人工定稿之后再 compile（无 --force）：视为人工定稿保留，不退回草稿。
    const keptFinal = compileVersionNotes(root, undefined, 'v0.1.0')
    assert.equal(keptFinal.source, 'existing')
    assert.equal(keptFinal.draft, false)
    assert.equal(keptFinal.content, finalContent)
    assert.deepEqual(keptFinal.warnings, [])
  })
})

test('compileVersionNotes：仅带草稿横幅（无机器标记）的现有文件仍视为草稿，正文引用草稿标签的人工定稿不被误判', async () => {
  await withRoot(async (root) => {
    const versionsDir = path.join(root, 'docs', 'versions')
    await mkdir(versionsDir, { recursive: true })
    const notesFile = path.join(versionsDir, 'v0.8.0.md')
    await writeFile(notesFile, `${VERSION_NOTES_DRAFT_BANNER}\n\n# v0.8.0 版本说明\n\n## 主要变更\n\n- 旧草稿\n`, 'utf8')
    const kept = compileVersionNotes(root, undefined, 'v0.8.0')
    assert.equal(kept.written, false)
    assert.equal(kept.source, 'existing')
    assert.equal(kept.draft, true, '仅横幅也识别为自动草稿，不冒充人工定稿')
    const finalized = compileVersionNotes(root, undefined, 'v0.8.0', { notesContent: '# v0.8.0 版本说明\n\n人工定稿正文。\n' })
    assert.equal(finalized.source, 'manual')
    assert.equal(finalized.draft, false)

    const quoted = '# v0.9.0 版本说明\n\n页面不再显示「机械草稿，禁止直接发布」横幅；本文件是人工定稿。\n'
    await writeFile(path.join(versionsDir, 'v0.9.0.md'), quoted, 'utf8')
    const keptHuman = compileVersionNotes(root, undefined, 'v0.9.0')
    assert.equal(keptHuman.source, 'existing')
    assert.equal(keptHuman.draft, false, '人工定稿正文引用草稿标签不误判为草稿')
    assert.equal(keptHuman.content, quoted)
  })
})

test('isDraftNotesContent / isDraftVersionNotes / versionNotesDraftWarning：自动草稿可识别并告警，人工定稿不告警', async () => {
  assert.equal(isDraftNotesContent(`${VERSION_NOTES_DRAFT_BANNER}\n\n<!-- ptask:version-notes v0.1.0 -->\n# v0.1.0 版本说明`), true, '草稿横幅/标记识别为草稿')
  assert.equal(isDraftNotesContent('<!-- ptask:version-notes v0.1.0 -->'), true, '仅机器标记也识别为草稿')
  assert.equal(isDraftNotesContent(`${VERSION_NOTES_DRAFT_BANNER}\n# v0.1.0 版本说明`), true, '仅首行草稿横幅也识别为草稿')
  assert.equal(isDraftNotesContent('# v0.1.0 版本说明\n\n人工定稿正文\n'), false, '人工定稿不识别为草稿')
  assert.equal(isDraftNotesContent('# v0.1.0 版本说明\n\n页面不再显示「机械草稿，禁止直接发布」横幅。\n'), false, '正文引用草稿标签不误判为草稿')
  assert.equal(isDraftNotesContent(''), false)
  assert.equal(isDraftNotesContent(null), false)
  assert.equal(isDraftVersionNotes({ source: 'compiled', draft: true }), true)
  assert.equal(isDraftVersionNotes({ source: 'fallback' }), true, '旧结果仅凭 source 也能识别草稿')
  assert.equal(isDraftVersionNotes({ source: 'existing', draft: true }), true, '保留的旧自动文档仍是草稿')
  assert.equal(isDraftVersionNotes({ source: 'existing', draft: false }), false)
  assert.equal(isDraftVersionNotes({ source: 'manual', draft: false }), false)
  assert.equal(isDraftVersionNotes({ source: 'empty', draft: false }), false)
  assert.equal(isDraftVersionNotes(null), false)

  const warning = versionNotesDraftWarning({ fileName: 'v0.1.0.md', source: 'compiled', draft: true })
  assert.match(warning, /v0\.1\.0\.md/)
  assert.match(warning, /机械草稿/)
  assert.match(warning, /禁止直接发布/)
  assert.match(warning, /--notes-file/)
  assert.match(warning, /references\/doc-writing\.md/)
  assert.equal(versionNotesDraftWarning({ fileName: 'v0.1.0.md', source: 'manual', draft: false }), '', '人工定稿不发草稿告警')
  assert.equal(versionNotesDraftWarning({ fileName: 'v0.1.0.md', source: 'existing', draft: false }), '', '保留的人工定稿不发草稿告警')
  assert.equal(versionNotesDraftWarning({ fileName: 'v0.1.0.md', source: 'empty', draft: false }), '')
})

test('versionDocCoverage / milestoneDocFreshness：只读核对文档覆盖与任务变更滞后', async () => {
  await withRoot(async (root) => {
    writeVersionNote(root, undefined, {
      versionCode: 'v0.2.0',
      milestoneCode: 'M-0001',
      title: '已有文档',
      content: '## 关键变更\n- 已有里程碑文档',
    })
    const partial = versionDocCoverage(root, undefined, 'v0.2.0', [
      { code: 'M-0001', name: '已有文档' },
      { code: 'M-0002', name: '缺失文档' },
    ])
    assert.deepEqual(partial.required.map((item) => item.code), ['M-0001', 'M-0002'])
    assert.deepEqual(partial.documented, ['M-0001'])
    assert.deepEqual(partial.missing.map((item) => item.code), ['M-0002'])
    assert.equal(partial.complete, false)
    const complete = versionDocCoverage(root, undefined, 'v0.2.0', [{ code: 'M-0001', name: '已有文档' }])
    assert.equal(complete.complete, true)
    assert.deepEqual(complete.missing, [])

    const future = new Date(Date.now() + 86_400_000).toISOString()
    const missing = milestoneDocFreshness(root, undefined, 'v0.2.0', 'M-0002', [
      { id: 'T-0001', milestoneCode: 'M-0002', status: 'done', updatedAt: future },
    ])
    assert.equal(missing.status, 'missing')
    assert.equal(missing.latestTaskId, 'T-0001')
    assert.equal(missing.latestTaskAt, future)

    const stale = milestoneDocFreshness(root, undefined, 'v0.2.0', 'M-0001', [
      { id: 'T-0002', milestoneCode: 'M-0001', status: 'done', updatedAt: future },
    ])
    assert.equal(stale.status, 'stale')
    assert.equal(stale.latestTaskId, 'T-0002')
    assert.equal(stale.latestTaskAt, future)
    assert.ok(isoString(stale.docUpdatedAt))

    const fresh = milestoneDocFreshness(root, undefined, 'v0.2.0', 'M-0001', [
      { id: 'T-0003', milestoneCode: 'M-0001', status: 'done', updatedAt: '2000-01-01T00:00:00.000Z' },
    ])
    assert.equal(fresh.status, 'fresh')
    const cancelled = milestoneDocFreshness(root, undefined, 'v0.2.0', 'M-0001', [
      { id: 'T-0004', milestoneCode: 'M-0001', status: 'cancelled', updatedAt: future },
    ])
    assert.equal(cancelled.status, 'fresh', 'cancelled tasks do not mark a document stale')
  })
})

test('archiveMilestoneDocs：先复制校验再删活动里程碑文档、写 manifest、保留版本说明与旧 _T- 且幂等', async () => {
  await withRoot(async (root) => {
    const versionsDir = path.join(root, 'docs', 'versions')
    const notesContent = '# v0.1.0 版本说明\n\n人工定稿保持不动\n'
    await mkdir(versionsDir, { recursive: true })
    await writeFile(path.join(versionsDir, 'v0.1.0.md'), notesContent, 'utf8')
    const first = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.1.0-M1',
      title: '文档库',
      content: '## 关键变更\n- 里程碑文档读写',
    })
    const second = writeVersionNote(root, undefined, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0002',
      milestoneLabel: 'v0.1.0-M2',
      title: '进度页投影',
      content: '## 关键变更\n- 版本数据投影',
    })
    // 其他版本、旧任务级文档与无关文件必须原样保留。
    const otherDoc = writeVersionNote(root, undefined, {
      versionCode: 'v0.2.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.2.0-M1',
      title: '下一版本',
      content: '## 关键变更\n- 不应被归档',
    })
    await writeFile(path.join(versionsDir, 'v0.2.0.md'), '# v0.2.0 版本说明\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.1.0_T-0001.md'), '# T-0001 旧任务级文档\n\n保持不动\n', 'utf8')
    await writeFile(path.join(versionsDir, 'random.txt'), '无关文件\n', 'utf8')
    await writeFile(path.join(versionsDir, 'v0.1.0_M-0001.md.bak'), '备份不匹配\n', 'utf8')

    const archiveAt = '2026-12-28T10:00:00.000Z'
    const archived = archiveMilestoneDocs(root, undefined, 'v0.1.0', { now: archiveAt })
    assert.equal(archived.archivedAt, archiveAt)
    assert.equal(archived.archiveDir, 'docs/versions/archive/v0.1.0', 'archiveDir 返回相对路径')
    assert.equal(archived.manifestFile, 'docs/versions/archive/v0.1.0/manifest.json', 'manifestFile 返回相对路径')
    assert.deepEqual(
      archived.moved.map((item) => [item.milestoneCode, item.fileName, item.archivedAs, item.copied]),
      [
        ['M-0001', 'v0.1.0_M-0001.md', 'v0.1.0_M-0001.md', true],
        ['M-0002', 'v0.1.0_M-0002.md', 'v0.1.0_M-0002.md', true],
      ],
      '活动里程碑文档逐个归档，副本文件名与原名一致',
    )
    assert.equal('taskId' in archived.moved[0], false, 'moved 项字段为 milestoneCode 而非 taskId')
    assert.equal(archived.moved.some((item) => item.conflict), false, '无同名副本时不记录冲突')
    assertNoRootLeak(archived, root)

    const activeEntries = (await readdir(versionsDir)).sort()
    assert.deepEqual(
      activeEntries,
      ['archive', 'random.txt', 'v0.1.0.md', 'v0.1.0_M-0001.md.bak', 'v0.1.0_T-0001.md', 'v0.2.0.md', 'v0.2.0_M-0001.md'],
      '活动目录只留版本终稿、旧 _T- 文件与其他版本/无关文件',
    )
    assert.equal(await readFile(path.join(versionsDir, 'v0.1.0.md'), 'utf8'), notesContent, '版本说明不被删除或改动')
    assert.equal(await readFile(path.join(versionsDir, 'v0.1.0_T-0001.md'), 'utf8'), '# T-0001 旧任务级文档\n\n保持不动\n', '旧 _T- 文件不被归档也不被删除')
    assert.equal(await readFile(path.join(versionsDir, 'v0.2.0_M-0001.md'), 'utf8'), otherDoc.content, '不碰其他版本的里程碑文档')
    assert.equal(await readFile(path.join(versionsDir, 'v0.2.0.md'), 'utf8'), '# v0.2.0 版本说明\n')
    assert.equal(await readFile(path.join(versionsDir, 'random.txt'), 'utf8'), '无关文件\n')
    assert.equal(await readFile(path.join(versionsDir, 'v0.1.0_M-0001.md.bak'), 'utf8'), '备份不匹配\n')

    const archiveVersionDir = path.join(versionsDir, 'archive', 'v0.1.0')
    assert.deepEqual((await readdir(archiveVersionDir)).sort(), ['manifest.json', 'v0.1.0_M-0001.md', 'v0.1.0_M-0002.md'], '归档目录包含可恢复副本与 manifest')
    assert.equal(await readFile(path.join(archiveVersionDir, 'v0.1.0_M-0001.md'), 'utf8'), first.content, 'M-0001 归档副本内容与原文件一致（可恢复）')
    assert.equal(await readFile(path.join(archiveVersionDir, 'v0.1.0_M-0002.md'), 'utf8'), second.content, 'M-0002 归档副本内容与原文件一致（可恢复）')

    const manifestRaw = await readFile(path.join(archiveVersionDir, 'manifest.json'), 'utf8')
    const manifest = JSON.parse(manifestRaw)
    assert.equal(manifest.version, 'v0.1.0')
    assert.equal(manifest.archivedAt, archiveAt)
    assert.equal(manifest.notesFile, 'v0.1.0.md')
    assert.deepEqual(Object.keys(manifest).sort(), ['archivedAt', 'files', 'notesFile', 'version'], 'manifest 顶层字段固定')
    assert.deepEqual(manifest.files.map((file) => [file.milestoneCode, file.fileName, file.archivedAs, file.archivedAt]), [
      ['M-0001', 'v0.1.0_M-0001.md', 'v0.1.0_M-0001.md', archiveAt],
      ['M-0002', 'v0.1.0_M-0002.md', 'v0.1.0_M-0002.md', archiveAt],
    ])
    assert.deepEqual(Object.keys(manifest.files[0]).sort(), ['archivedAs', 'archivedAt', 'bytes', 'fileName', 'milestoneCode'], 'manifest 文件项不含 taskId')
    assert.equal(manifest.files[0].bytes, Buffer.byteLength(first.content, 'utf8'), 'manifest 记录副本字节数')
    assert.equal(manifest.files[1].bytes, Buffer.byteLength(second.content, 'utf8'))

    const after = readVersionDocs(root, undefined, 'v0.1.0')
    assert.equal(after.notes.exists, true)
    assert.equal(after.notes.content, notesContent)
    assert.equal(after.notes.draft, false, '人工定稿读取为非草稿')
    assert.deepEqual(after.milestoneDocs, [], '归档后活动里程碑文档为空')
    assert.equal(after.archived.exists, true)
    assert.equal(after.archived.dir, 'docs/versions/archive/v0.1.0')
    assert.equal(after.archived.archivedAt, archiveAt, 'archived.archivedAt 取自 manifest')
    assert.deepEqual(after.archived.milestoneDocs.map((item) => [item.milestoneCode, item.fileName, item.title, item.archivedAt]), [
      ['M-0001', 'v0.1.0_M-0001.md', '文档库', archiveAt],
      ['M-0002', 'v0.1.0_M-0002.md', '进度页投影', archiveAt],
    ], '归档副本可读且带 archivedAt')
    assert.equal(after.archived.milestoneDocs[0].content, first.content)
    assert.equal(after.archived.milestoneDocs[1].content, second.content)
    assert.deepEqual(Object.keys(after.archived.milestoneDocs[0]).sort(), ['archivedAt', 'content', 'fileName', 'milestoneCode', 'title', 'updatedAt'])
    assert.ok(isoString(after.archived.milestoneDocs[0].updatedAt), '归档副本 updatedAt 来自 mtime')
    assertNoRootLeak(after, root)

    // 幂等：再次归档没有活动文件，返回 moved: []，已有副本/manifest 原样保留。
    const again = archiveMilestoneDocs(root, undefined, 'v0.1.0')
    assert.deepEqual(again, {
      archivedAt: archiveAt,
      archiveDir: 'docs/versions/archive/v0.1.0',
      moved: [],
      manifestFile: 'docs/versions/archive/v0.1.0/manifest.json',
    }, '重复归档幂等且保留原 archivedAt')
    assert.equal(await readFile(path.join(archiveVersionDir, 'manifest.json'), 'utf8'), manifestRaw, '幂等调用不改写 manifest')
    assert.equal(await readFile(path.join(archiveVersionDir, 'v0.1.0_M-0001.md'), 'utf8'), first.content)
    assert.deepEqual((await readdir(archiveVersionDir)).sort(), ['manifest.json', 'v0.1.0_M-0001.md', 'v0.1.0_M-0002.md'])
    assertNoRootLeak(again, root)

    // 从未归档过且无活动文件：不创建归档目录，也不伪造 manifest。
    const none = archiveMilestoneDocs(root, undefined, 'v0.8.0')
    assert.deepEqual(none, {
      archivedAt: null,
      archiveDir: 'docs/versions/archive/v0.8.0',
      moved: [],
      manifestFile: null,
    }, '无活动文件且从未归档时返回空结果')
    await assert.rejects(stat(path.join(versionsDir, 'archive', 'v0.8.0')), '无活动文件时不创建归档目录')
  })
})

test('archiveMilestoneDocs：已有同名归档副本不覆盖，内容不同记录冲突并仍清理活动文件', async () => {
  await withRoot(async (root) => {
    const versionsDir = path.join(root, 'docs', 'versions')
    const archiveDir = path.join(versionsDir, 'archive', 'v0.6.0')
    await mkdir(archiveDir, { recursive: true })
    // 已有归档副本（旧内容），与活动文件内容不同：不得覆盖；旧 _T- 副本不参与匹配。
    await writeFile(path.join(archiveDir, 'v0.6.0_M-0001.md'), '# v0.6.0-M1 旧归档\n\n旧归档正文\n', 'utf8')
    await writeFile(path.join(archiveDir, 'v0.6.0_T-0001.md'), '# T-0001 旧任务级归档\n', 'utf8')
    const activeConflict = writeVersionNote(root, undefined, {
      versionCode: 'v0.6.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.6.0-M1',
      title: '新内容',
      content: '活动文件的新正文',
    })
    const activeNormal = writeVersionNote(root, undefined, {
      versionCode: 'v0.6.0',
      milestoneCode: 'M-0002',
      milestoneLabel: 'v0.6.0-M2',
      title: '正常归档',
      content: '正常归档正文',
    })

    const now = '2026-12-28T11:00:00.000Z'
    const archived = archiveMilestoneDocs(root, undefined, 'v0.6.0', { now })
    assert.equal(archived.archivedAt, now)
    assert.deepEqual(archived.moved.map((item) => [item.milestoneCode, item.fileName, item.copied, item.conflict === true]), [
      ['M-0001', 'v0.6.0_M-0001.md', false, true],
      ['M-0002', 'v0.6.0_M-0002.md', true, false],
    ], '已有副本跳过复制并记录冲突，其余照常归档')
    assert.equal(await readFile(path.join(archiveDir, 'v0.6.0_M-0001.md'), 'utf8'), '# v0.6.0-M1 旧归档\n\n旧归档正文\n', '归档目录已有副本不被覆盖（保留原归档）')
    assert.equal(await readFile(path.join(archiveDir, 'v0.6.0_M-0002.md'), 'utf8'), activeNormal.content, '新副本正常写入')
    assert.equal(await readFile(path.join(archiveDir, 'v0.6.0_T-0001.md'), 'utf8'), '# T-0001 旧任务级归档\n', '旧 _T- 归档副本保持不动')
    await assert.rejects(stat(path.join(versionsDir, 'v0.6.0_M-0001.md')), '已有可恢复副本时活动文件仍被移除')
    await assert.rejects(stat(path.join(versionsDir, 'v0.6.0_M-0002.md')))
    assert.equal(archived.moved[0].copied, false)
    assert.equal(archived.moved[0].conflict, true)
    assert.equal(activeConflict.content.includes('旧归档正文'), false)

    const manifest = JSON.parse(await readFile(path.join(archiveDir, 'manifest.json'), 'utf8'))
    assert.equal(manifest.version, 'v0.6.0')
    assert.equal(manifest.archivedAt, now)
    assert.equal(manifest.files.some((file) => file.fileName.includes('_T-')), false, '旧 _T- 副本不写入 manifest')
    const file1 = manifest.files.find((file) => file.milestoneCode === 'M-0001')
    const file2 = manifest.files.find((file) => file.milestoneCode === 'M-0002')
    assert.equal(file1.conflict, true, 'manifest 记录冲突副本')
    assert.equal(file2.conflict, undefined)
    assert.ok(isoString(file1.archivedAt), '已有副本沿用其原始归档时间（回退副本修改时间）')
    assert.equal(file2.archivedAt, now, '新复制副本的 archivedAt 为本次归档时间')

    const docs = readVersionDocs(root, undefined, 'v0.6.0')
    assert.deepEqual(docs.archived.milestoneDocs.map((item) => [item.milestoneCode, item.content]), [
      ['M-0001', '# v0.6.0-M1 旧归档\n\n旧归档正文\n'],
      ['M-0002', activeNormal.content],
    ], '归档保留原副本内容，忽略旧 _T- 副本')
    assertNoRootLeak(archived, root)

    // 已有同名副本且内容完全相同：跳过复制、不记冲突，活动文件仍移除。
    const sameDir = path.join(versionsDir, 'archive', 'v0.7.0')
    await mkdir(sameDir, { recursive: true })
    const sameContent = '# v0.7.0-M1 相同内容\n\n一致正文\n'
    await writeFile(path.join(sameDir, 'v0.7.0_M-0001.md'), sameContent, 'utf8')
    await writeFile(path.join(versionsDir, 'v0.7.0_M-0001.md'), sameContent, 'utf8')
    const same = archiveMilestoneDocs(root, undefined, 'v0.7.0', { now: '2026-12-28T12:00:00.000Z' })
    assert.deepEqual(same.moved.map((item) => [item.milestoneCode, item.copied, item.conflict === true]), [['M-0001', false, false]], '相同副本不复制也不记冲突')
    assert.equal(await readFile(path.join(sameDir, 'v0.7.0_M-0001.md'), 'utf8'), sameContent)
    await assert.rejects(stat(path.join(versionsDir, 'v0.7.0_M-0001.md')), '活动文件已移除')
    const sameManifest = JSON.parse(await readFile(path.join(sameDir, 'manifest.json'), 'utf8'))
    assert.equal(sameManifest.files.length, 1)
    assert.equal(sameManifest.files[0].milestoneCode, 'M-0001')
    assert.equal(sameManifest.files[0].conflict, undefined)
  })
})

test('自定义 notesDir/archiveDir：读写、编译、归档与读取全程遵循配置且拒绝越界', async () => {
  await withRoot(async (root) => {
    const config = { versioning: { notesDir: 'docs/releases', archiveDir: 'docs/releases/archive' } }
    writeVersionNote(root, config, {
      versionCode: 'v0.1.0',
      milestoneCode: 'M-0001',
      milestoneLabel: 'v0.1.0-M1',
      title: '自定义目录',
      content: '## 关键变更\n- 写入自定义 notesDir',
    })
    const compiled = compileVersionNotes(root, config, 'v0.1.0')
    assert.equal(compiled.written, true)
    assert.equal(compiled.source, 'compiled')
    assert.equal(compiled.content, `${draftHeadOf('v0.1.0')}\n# v0.1.0 版本说明\n\n## 主要变更\n\n- 写入自定义 notesDir\n`)
    assert.equal(compiled.draft, true)
    assert.deepEqual(compiled.warnings, [])

    const archived = archiveMilestoneDocs(root, config, 'v0.1.0', { now: '2026-12-28T13:00:00.000Z' })
    assert.equal(archived.archiveDir, 'docs/releases/archive/v0.1.0')
    assert.equal(archived.manifestFile, 'docs/releases/archive/v0.1.0/manifest.json')
    assert.equal(archived.moved.length, 1)
    assert.equal(archived.moved[0].milestoneCode, 'M-0001')

    const docs = readVersionDocs(root, config, 'v0.1.0')
    assert.equal(docs.notes.exists, true)
    assert.equal(docs.notes.fileName, 'v0.1.0.md')
    assert.equal(docs.notes.draft, true, '自动汇总的版本说明读取为草稿')
    assert.equal(docs.milestoneDocs.length, 0)
    assert.equal(docs.archived.exists, true)
    assert.equal(docs.archived.dir, 'docs/releases/archive/v0.1.0')
    assert.equal(docs.archived.archivedAt, '2026-12-28T13:00:00.000Z')
    assert.equal(docs.archived.milestoneDocs.length, 1)
    assert.equal(docs.archived.milestoneDocs[0].milestoneCode, 'M-0001')
    assert.equal(docs.archived.milestoneDocs[0].content, '# v0.1.0-M1 自定义目录\n\n## 关键变更\n- 写入自定义 notesDir\n')
    assertNoRootLeak(docs, root)

    // 默认目录下没有这些文档，读取返回空结构不抛错。
    const byDefault = readVersionDocs(root, undefined, 'v0.1.0')
    assert.equal(byDefault.notes.exists, false)
    assert.deepEqual(byDefault.milestoneDocs, [])
    assert.equal(byDefault.archived.exists, false)

    const badConfigs = [
      { versioning: { notesDir: '../outside' } },
      { versioning: { notesDir: 'docs/releases', archiveDir: '../../outside' } },
    ]
    for (const bad of badConfigs) {
      assert.throws(() => readVersionDocs(root, bad, 'v0.1.0'), (error) => error && error.code === 'PATH_INVALID', '读取拒绝越界目录配置')
      assert.throws(
        () => writeVersionNote(root, bad, { versionCode: 'v0.1.0', milestoneCode: 'M-0001', content: 'x' }),
        (error) => error && error.code === 'PATH_INVALID',
        '写入拒绝越界目录配置',
      )
      assert.throws(() => compileVersionNotes(root, bad, 'v0.1.0'), (error) => error && error.code === 'PATH_INVALID', '编译拒绝越界目录配置')
      assert.throws(() => archiveMilestoneDocs(root, bad, 'v0.1.0'), (error) => error && error.code === 'PATH_INVALID', '归档拒绝越界目录配置')
    }
    assert.throws(() => compileVersionNotes(root, config, '../v0.1.0'), (error) => error && error.code === 'INVALID')
    assert.throws(() => archiveMilestoneDocs(root, config, 'v0.1.0/../../x'), (error) => error && error.code === 'INVALID')
    assert.throws(
      () => writeVersionNote(root, badConfigs[0], { versionCode: 'v0.1.0', milestoneCode: 'M-0001', content: 'x' }),
      (error) => error && error.code === 'PATH_INVALID',
    )
  })
})
