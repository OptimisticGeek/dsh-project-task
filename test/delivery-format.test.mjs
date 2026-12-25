import test from 'node:test'
import assert from 'node:assert/strict'
import { deliveryPointsOf, humanFacingPoints, isCommitMetadataPoint, isImplementationDetailPoint, isVerificationLogPoint, meaningfulVersion, splitEvidencePoints } from '../lib/delivery-format.js'

test('evidence splitting keeps parentheticals, quotes, braces and decimal numbers intact', () => {
  const evidence = '发现项进入 docs/ITERATIONS.md（D-01..D-08，其中8项已修复/处理；O-01..O-06体验优化）。选项为“保留；还是移除”；JSON refresh={visibleMs:3000,hiddenMs:10000,mode:poll}。最终测试 110/110 通过；提交 f8fc434。'
  const points = splitEvidencePoints(evidence)
  assert.deepEqual(points, [
    '发现项进入 docs/ITERATIONS.md（D-01..D-08，其中8项已修复/处理；O-01..O-06体验优化）',
    '选项为“保留；还是移除”',
    'JSON refresh={visibleMs:3000,hiddenMs:10000,mode:poll}',
    '最终测试 110/110 通过',
    '提交 f8fc434',
  ])
  assert.equal(points.some((point) => point.startsWith('O-01') || point === '还是移除”'), false, 'inner semicolons never become broken bullets')
})

test('delivery points drop standalone commit metadata but keep meaningful sentences that mention commits', () => {
  assert.equal(isCommitMetadataPoint('提交1781eda'), true)
  assert.equal(isCommitMetadataPoint('提交 f8fc434+c4ac4a6。'), true, 'trailing punctuation is normalized before classification')
  assert.equal(isCommitMetadataPoint('提交 f8fc434+c4ac4a6'), true)
  assert.equal(isCommitMetadataPoint('commit 8cc7c99'), true)
  assert.equal(isCommitMetadataPoint('提交记录见本分支 git 历史'), true)
  assert.equal(isCommitMetadataPoint('node --test 通过，提交00c839b'), false)
  assert.deepEqual(deliveryPointsOf('node --test：24/24通过；提交1781eda。'), ['node --test：24/24通过'])
  assert.deepEqual(deliveryPointsOf(''), [])
  assert.deepEqual(splitEvidencePoints('  1. 第一项；\n• 第二项。'), ['1. 第一项', '第二项'])
})

test('placeholder versions are not treated as delivery identifiers', () => {
  for (const placeholder of ['HEAD', 'head', 'HEAD~1', 'HEAD^', 'HEAD -> main', 'working tree', 'working-tree', 'uncommitted', '未知', '未提交', '快照', 'N/A', 'latest', '—', '-']) {
    assert.equal(meaningfulVersion(placeholder), null, `placeholder is omitted: ${placeholder}`)
  }
  for (const real of ['v1.2.0', 'v-order', '1781eda', '8cc7c99', 'release-2026.12', '版本 4.2']) {
    assert.equal(meaningfulVersion(real), real, `real version is preserved: ${real}`)
  }
  assert.equal(meaningfulVersion(''), null)
  assert.equal(meaningfulVersion(null), null)
})

test('human outcomes lead delivery points while command logs and source-file notes are demoted without rewriting text', () => {
  const outcome = '用户现在打开已完成任务时，先看到交付结果，不必翻找技术日志'
  const docs = '文档：使用说明已同步'
  const command = 'node --test test/browser-detail-ux.test.mjs：20/20 通过'
  const libNote = 'lib/detail.js：重构内部状态归并函数'
  const cssNote = 'templates/detail.css：调整选择器层级'
  assert.equal(isImplementationDetailPoint(libNote), true)
  assert.equal(isImplementationDetailPoint(cssNote), true)
  assert.equal(isImplementationDetailPoint(outcome), false)
  assert.equal(isImplementationDetailPoint(docs), false)
  assert.equal(isVerificationLogPoint(command), true)
  assert.equal(isVerificationLogPoint(outcome), false)
  assert.deepEqual(humanFacingPoints([libNote, outcome, command, docs, cssNote]), [outcome, docs, command], 'outcomes first, raw verification log next, source-file implementation notes only in acceptance records')
  assert.deepEqual(humanFacingPoints([libNote, cssNote]), [libNote, cssNote], 'when only implementation notes exist they remain the honest fallback in original order')
  assert.deepEqual(humanFacingPoints([]), [])
})
