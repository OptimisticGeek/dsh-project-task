import test from 'node:test'
import assert from 'node:assert/strict'
import { buildConclusion, isLowValue } from '../lib/detail-conclusion.js'

const base = {
  title: '建立成本基线与验收口径',
  status: 'doing',
  archived: false,
  goal: '',
  notes: '做：定义人工时间、交互步骤与返工成本；先采基线。验收：给出中位数与可复现样本。',
  progress: '',
  evidence: '',
  progressEcho: false,
  pending: [],
  blockers: [],
  doneVersion: null,
}

const make = (patch) => buildConclusion({ ...base, ...patch })

test('doing conclusions lead with real progress and never disguise the task brief as progress', () => {
  const withProgress = make({ progress: '已完成 12 条任务的基线采样，正在核对失败重试的计数口径' })
  assert.equal(withProgress.question, '现在在做什么？')
  assert.equal(withProgress.basis, 'progress')
  assert.match(withProgress.answer, /^正在推进「建立成本基线与验收口径」：/)
  assert.match(withProgress.answer, /12 条任务的基线采样/)
  assert.match(withProgress.answer, /核对失败重试的计数口径/)
  assert.equal(withProgress.answer.includes('验收：给出中位数'), false, 'progress answer does not paste the whole assignment')

  const onlyBrief = make({})
  assert.equal(onlyBrief.question, '现在在做什么？')
  assert.equal(onlyBrief.basis, 'intent')
  assert.match(onlyBrief.answer, /^正在做「建立成本基线与验收口径」/)
  assert.match(onlyBrief.answer, /当前状态是进行中/)
  assert.match(onlyBrief.answer, /还没有写回实际进展/)
  assert.match(onlyBrief.answer, /定义人工时间、交互步骤与返工成本/, 'it still explains what the task is meant to do')
  assert.equal(onlyBrief.answer.startsWith('正在推进：做：'), false, 'a task description is not presented as an achievement')

  const repeatedAsProgress = make({ progress: base.notes })
  assert.equal(repeatedAsProgress.basis, 'intent', 'progress that only repeats the task brief is not actual progress')
  assert.match(repeatedAsProgress.answer, /还没有写回实际进展/)

  const unknown = make({ title: 'T-9999 杂项', notes: '', goal: '', progress: '' })
  assert.equal(unknown.basis, 'missing')
  assert.match(unknown.answer, /正在做「T-9999 杂项」，当前状态为进行中/)
  assert.match(unknown.answer, /还没有写回实际进展或任务说明/)
  assert.match(unknown.answer, /无法判断具体做到哪一步/)
})

test('done conclusions answer what was delivered using real results or evidence, not boilerplate', () => {
  const fromProgress = make({
    status: 'done',
    progress: '分支字段已写入任务并兼容旧记录，3 项分支测试通过。',
    evidence: '已完成。',
    progressEcho: false,
    doneVersion: 'c3389aa',
  })
  assert.equal(fromProgress.question, '这项任务交付了什么？')
  assert.equal(fromProgress.basis, 'progress')
  assert.equal(fromProgress.lead, '已完成「建立成本基线与验收口径」。')
  assert.match(fromProgress.answer, /^已完成「建立成本基线与验收口径」。/)
  assert.match(fromProgress.answer, /分支字段已写入任务并兼容旧记录/)
  assert.deepEqual(fromProgress.points, ['分支字段已写入任务并兼容旧记录，3 项分支测试通过'])
  assert.equal(fromProgress.answer.includes('验收结果见下方'), false)
  assert.equal(fromProgress.answer.includes('已完成。'), false, 'boilerplate evidence is skipped in favour of substantive progress')

  const finalEvidenceWins = make({
    status: 'done',
    progress: '交付记录已完成，正在做最后一致性核对后收口。',
    evidence: '交付记录与版本已提交，最终全量测试 110/110 通过，登记健康。',
    progressEcho: false,
  })
  assert.equal(finalEvidenceWins.basis, 'evidence')
  assert.equal(finalEvidenceWins.lead, '已完成「建立成本基线与验收口径」。')
  assert.deepEqual(finalEvidenceWins.points, ['交付记录与版本已提交，最终全量测试 110/110 通过，登记健康'])
  assert.match(finalEvidenceWins.answer, /最终全量测试 110\/110 通过/)
  assert.equal(finalEvidenceWins.answer.includes('正在做最后一致性核对'), false, 'stale in-progress wording never outranks final completion evidence')

  const onlyEvidence = make({
    status: 'done',
    notes: '实现一个东西',
    progress: '完成于 2026-01-01T00:00:00.000Z：Edge 159 回归通过：导航、回退与滚动恢复均验证。',
    evidence: 'Edge 159 回归通过：导航、回退与滚动恢复均验证。',
    progressEcho: true,
    doneVersion: '8cc7c99',
  })
  assert.equal(onlyEvidence.basis, 'evidence')
  assert.match(onlyEvidence.answer, /Edge 159 回归通过/)
  assert.match(onlyEvidence.answer, /滚动恢复均验证/)
  assert.equal(onlyEvidence.answer.includes('完成于 2026'), false, 'automatic completion wrapper is not shown as human progress')

  const archived = make({ status: 'done', archived: true, evidence: '旧版入口已移除，回归 110/110 通过。' })
  assert.equal(archived.lead, '已完成并归档「建立成本基线与验收口径」。')
  assert.match(archived.answer, /^已完成并归档「/)
  assert.match(archived.answer, /110\/110 通过/)
  assert.deepEqual(archived.points, ['旧版入口已移除，回归 110/110 通过'])

  const hollow = make({ status: 'done', notes: '做一件事', progress: '已完成', evidence: '已完成。', progressEcho: false, doneVersion: 'v1.0.0' })
  assert.equal(hollow.basis, 'missing')
  assert.match(hollow.answer, /已标记为完成（版本 v1\.0\.0）/)
  assert.match(hollow.answer, /没有写回可读的交付结果或验收证据/)
  assert.match(hollow.answer, /不能据此判断实际交付质量/)
  assert.equal(/：已完成/.test(hollow.answer), false, 'low-information evidence is not echoed as a conclusion')
  assert.equal(hollow.points, undefined)
})

test('delivered work is presented as short scannable points rather than one technical wall', () => {
  const evidence = '进度页轮询由1000/6000ms调整为可见3000ms、后台10000ms；同步状态文案与状态指示已移除，refresh={visibleMs:3000,hiddenMs:10000,mode:"poll"}，Markdown标签改为“项目进度”。node --test progress-view/progress-watch/client/cli-v2：24/24通过；提交1781eda。'
  const done = make({ status: 'done', notes: '做：调整进度页', progress: `完成于 2026-01-01T00:00:00.000Z：${evidence}`, evidence, progressEcho: true, doneVersion: '1781eda' })
  assert.equal(done.basis, 'evidence')
  assert.equal(done.lead, '已完成「建立成本基线与验收口径」。')
  assert.equal(done.points.length, 3, 'standalone commit reference becomes completion metadata, not a result bullet')
  assert.match(done.points[0], /^进度页轮询由1000\/6000ms调整为可见3000ms/)
  assert.match(done.points[1], /refresh=\{visibleMs:3000/)
  assert.match(done.points[2], /^node --test .*24\/24通过$/)
  assert.equal(done.points.some((point) => /^提交/.test(point)), false)
  assert.ok(done.points.every((point) => point.length <= 140), 'each bullet stays short enough to scan')
  assert.equal(done.answer, `${done.lead}${done.points.join('；')}。`, 'string API consumers still receive the complete factual answer')
})

test('done conclusions put human outcomes before raw verification logs and source-file notes, and omit placeholder versions', () => {
  const outcome = '用户现在打开已完成任务时，先看到交付结果，不必翻找技术日志'
  const docs = '文档：使用说明已同步'
  const command = 'node --test test/browser-detail-ux.test.mjs：20/20 通过'
  const libNote = 'lib/detail.js：重构内部状态归并函数'
  const cssNote = 'templates/detail.css：调整选择器层级'
  const humanFirst = make({
    status: 'done',
    evidence: `提交 deadbeef。${libNote}。${cssNote}。${outcome}。${command}。${docs}。`,
    doneVersion: 'v-human-first',
    progressEcho: false,
  })
  assert.equal(humanFirst.basis, 'evidence')
  assert.deepEqual(humanFirst.points, [outcome, docs, command], 'human outcomes lead, verification command follows, path-led implementation notes move out of the headline')
  assert.equal(humanFirst.answer, `${humanFirst.lead}${outcome}；${docs}；${command}。`)
  assert.equal(humanFirst.answer.includes(libNote), false)
  assert.equal(humanFirst.answer.includes('deadbeef'), false)
  const onlyTechnical = make({ status: 'done', evidence: `${libNote}。${cssNote}。`, progressEcho: false })
  assert.equal(onlyTechnical.basis, 'evidence')
  assert.deepEqual(onlyTechnical.points, [libNote, cssNote], 'source notes are still shown honestly when nothing more human was written')

  for (const placeholder of ['HEAD', 'head', '未提交', 'unknown', '—']) {
    const missing = make({ status: 'done', notes: '做一件事', progress: '已完成', evidence: '已完成。', progressEcho: false, doneVersion: placeholder })
    assert.equal(missing.basis, 'missing')
    assert.equal(missing.answer.includes(placeholder), false, `placeholder version is not presented as a delivery version: ${placeholder}`)
    assert.equal(missing.answer.includes('版本'), false)
  }
  const meaningful = make({ status: 'done', evidence: '已完成。', doneVersion: 'release-2026.12' })
  assert.match(meaningful.answer, /已标记为完成（版本 release-2026\.12）/)
})

test('blocked conclusions state the concrete blocker or explicitly say the reason is missing', () => {
  const dependency = make({
    status: 'blocked',
    blockers: [{ kind: 'dependency', text: '等待依赖 T-0224 完成：基线口径未确认' }],
    notes: '做：补齐新入口',
  })
  assert.equal(dependency.question, '卡在哪里，接下来需要什么？')
  assert.equal(dependency.basis, 'blocker')
  assert.match(dependency.answer, /当前受阻：等待依赖 T-0224 完成：基线口径未确认/)
  assert.match(dependency.answer, /需要先解除这些依赖或满足前置条件/)
  assert.equal(dependency.answer.includes('补齐新入口'), false, 'the original assignment is not mistaken for the blocker')

  const pending = make({ status: 'blocked', pending: [{ text: '等法务确认导出范围' }] })
  assert.equal(pending.basis, 'pending')
  assert.match(pending.answer, /当前处于阻塞状态：等法务确认导出范围/)
  assert.match(pending.answer, /需要先解决这一点/)

  const unstated = make({ status: 'blocked', notes: '做：实现导出' })
  assert.equal(unstated.basis, 'missing')
  assert.match(unstated.answer, /已被标记为受阻，但还没有写回具体卡点/)
  assert.match(unstated.answer, /需要负责人说明在等什么/)
})

test('open and cancelled conclusions clearly distinguish intended work, missing progress and missing reasons', () => {
  const planned = make({ status: 'open' })
  assert.equal(planned.question, '接下来要做什么？')
  assert.equal(planned.basis, 'intent')
  assert.match(planned.answer, /^尚未开工，目前没有实际进展。/)
  assert.match(planned.answer, /准备做的是「建立成本基线与验收口径」：定义人工时间/)
  assert.equal(planned.answer.includes('正在推进'), false)

  const unexplainedOpen = make({ status: 'open', title: 'T-9999 杂项', notes: '', goal: '' })
  assert.equal(unexplainedOpen.basis, 'missing')
  assert.match(unexplainedOpen.answer, /尚未开工，目前没有实际进展/)
  assert.match(unexplainedOpen.answer, /还没有写清要做什么、为什么做或下一步/)

  const cancelledWithLastNote = make({ status: 'cancelled', progress: '收益验证未达标，决定关闭通用批量编辑器方向。' })
  assert.equal(cancelledWithLastNote.question, '这项任务为什么取消？')
  assert.equal(cancelledWithLastNote.basis, 'progress')
  assert.match(cancelledWithLastNote.answer, /^已取消，不再推进。最后写回的情况：收益验证未达标/)
  assert.equal(cancelledWithLastNote.answer.includes('进行了'), false)

  const cancelledNoReason = make({ status: 'cancelled', notes: '', goal: '', progress: '' })
  assert.equal(cancelledNoReason.basis, 'missing')
  assert.match(cancelledNoReason.answer, /已取消，不再推进；没有写回取消原因或最后进展/)

  const cancelledWithIntentOnly = make({ status: 'cancelled', archived: true })
  assert.equal(cancelledWithIntentOnly.basis, 'intent')
  assert.match(cancelledWithIntentOnly.answer, /没有写回具体取消原因/)
  assert.match(cancelledWithIntentOnly.answer, /原任务说明：定义人工时间/)

  const cancelledAfterDecision = make({
    status: 'cancelled',
    progress: '',
    decisions: [{ text: '用户拍板：保持纯只读，暂缓该方向。', by: 'owner', at: '2026-01-02T00:00:00.000Z' }],
  })
  assert.equal(cancelledAfterDecision.basis, 'decision')
  assert.equal(cancelledAfterDecision.question, '为什么取消或暂缓？')
  assert.match(cancelledAfterDecision.answer, /^已取消，不再推进。最终决定：用户拍板：保持纯只读，暂缓该方向。/)
  assert.equal(cancelledAfterDecision.answer.includes('没有写回'), false, 'a recorded final decision is never reported as missing')
})

test('low-information phrase detection is strict enough for boilerplate but keeps real facts', () => {
  for (const hollow of ['', '已完成', '完成', '已完成。', '搞定！', 'done', 'OK', '见下方', '详见证据', '暂无', '无', '...']) {
    assert.equal(isLowValue(hollow), true, `expected low value: ${hollow}`)
  }
  for (const real of ['已完成 12 条任务的基线采样', '测试 110/110 通过', '接口已上线，错误率降到 0.1%', '已交付 docs/ITERATIONS.md']) {
    assert.equal(isLowValue(real), false, `expected informative: ${real}`)
  }
})
