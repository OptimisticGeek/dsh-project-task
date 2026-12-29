import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

test('task mode is contributed by the current plugin with concrete gear names and no workflow tool', () => {
  assert.match(patch, /- id: dsh-project-task\b/)
  assert.match(patch, /- id: preset-task-mode\b/)
  assert.match(patch, /id: task-mode\b/)
  assert.match(patch, /name: 任务模式\r?\n/)
  assert.match(patch, /- id: preset-task-mode\r?\n\s+name: 'dsh-project-task\/presets\/task-mode'/, 'preset must use own subpath module so Plugin Manager shows its localized title')
  assert.doesNotMatch(patch, /projects\/project-leader-mode|preset-project-leader/)
  for (const name of ['照计划执行', '自选里程碑推进', '自主规划里程碑', '按结果自主推进']) assert.ok(patch.includes(name), name)
  assert.doesNotMatch(patch, /\bL[1-4]\b/)
  assert.doesNotMatch(patch, /name: '@deepseek-ai\/dsh-tool-workflow'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-subagent'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-goal'/)
  assert.match(patch, /id: tool-fs-search[\s\S]*?sampleOverCapGlobResults: false/, 'required fs-search config must be present')
  const zh = JSON.parse(readFileSync(new URL('../presets/task-mode/locale/zh.json', import.meta.url), 'utf8'))
  assert.equal(zh.meta.title, '任务模式')
  assert.match(readFileSync(new URL('../presets/task-mode/index.js', import.meta.url), 'utf8'), /agentPresets\.register/)
})

test('task-mode persona keeps DSH-only orchestration rules and no longer points at deleted skill files', () => {
  assert.equal(existsSync(new URL('../skill', import.meta.url)), false, 'bundled skills are removed')
  for (const phrase of [
    '完成一个任务或一轮收尾后', '主动向用户逐条展示阻塞项', '实际调用提问工具', '推荐项放首位', '跳过、空白、未答复、超时或取消都不是批准',
    '用户选择授权档位，负责人不自行扩权', '把子代理当作交付任务的执行者', '慎重使用工作流',
    '不后台发送通知', '与用户的交流只能是在当前 DSH 会话正常显示的消息',
  ]) assert.ok(patch.includes(phrase), `missing key plugin rule: ${phrase}`)
  for (const obsolete of ['skill project-task-board', 'boss-communication', 'references/', 'ptask skill', 'SuperAgent', 'SA 契约', '新建独立主会话', 'cua 模拟']) {
    assert.equal(patch.includes(obsolete), false, `removed capability reference must not remain: ${obsolete}`)
  }
})
