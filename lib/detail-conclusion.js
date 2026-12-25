/**
 * Human-facing conclusion for one task, chosen by the question a reader has
 * for that state. Deterministic and source-bound: never invent progress,
 * delivery, evidence or a cancellation reason that was not written back.
 * The narrative templates exist in zh (source of truth) and en; the lang
 * argument selects the chrome copy, never the underlying facts.
 */
import { deliveryPointsOf, humanFacingPoints, meaningfulVersion, splitEvidencePoints } from './delivery-format.js'

function clean(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function clipped(value, max) {
  const text = clean(value).replace(/\s+/g, ' ')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function comparable(value) {
  return clean(value).replace(/\s+/g, ' ').replace(/[。.!！；;]+$/g, '').toLowerCase()
}

function same(left, right) {
  const a = comparable(left)
  return Boolean(a) && a === comparable(right)
}

const LOW_VALUE = [
  /^(?:任务|工作)?(?:已|已经)?(?:完成|做完|搞定|解决)(?:了)?$/,
  /^(?:完成|done|finished|ok|okay|success|passed|n\/?a|null|none)$/,
  /^(?:见|详见|参考)(?:下方|下文|证据|验收|附件|说明|记录)?(?:要点|结果)?$/,
  /^(?:同上|无|暂无|没有|略|待补充|稍后补充)$/,
  /^[.\-—_~!！?？。]+$/,
]

/** Pure boilerplate such as “已完成” does not answer what was delivered. */
export function isLowValue(value) {
  const normalized = comparable(value)
  return !normalized || LOW_VALUE.some((pattern) => pattern.test(normalized))
}

function stripIntentLabel(value) {
  return clean(value).replace(/^(?:任务说明|任务目标|目标|做|要做的是|要求)[：:]\s*/, '')
}

function intentOf({ title, goal, notes }) {
  for (const candidate of [goal, notes]) {
    const text = stripIntentLabel(candidate)
    if (!isLowValue(text) && !same(text, title)) return clipped(text, 280)
  }
  return ''
}

function actualProgressOf({ progress, progressEcho, goal, notes, evidence }) {
  if (progressEcho || isLowValue(progress)) return ''
  if (same(progress, goal) || same(progress, notes) || same(progress, evidence)) return ''
  return clean(progress)
}

/**
 * @returns {{question: string, answer: string, basis: string}}
 * basis records which fact carried the answer for tests and future UI hints:
 * progress | evidence | intent | blocker | pending | missing.
 */
export function buildConclusion({
  title,
  status,
  archived = false,
  goal = '',
  notes = '',
  progress = '',
  evidence = '',
  progressEcho = false,
  pending = [],
  blockers = [],
  decisions = [],
  doneVersion = null,
  evidencePoints = [],
}, lang = 'zh') {
  const en = lang === 'en'
  const L = (zh, enText) => (en ? enText : zh)
  const taskTitle = clipped(title, 90) || L('未命名任务', 'Untitled task')
  const deliveredVersion = meaningfulVersion(doneVersion)
  const activeProgress = actualProgressOf({ progress, progressEcho, goal, notes, evidence })
  const pendingTexts = (pending || []).map((item) => clean(item && item.text)).filter(Boolean)
  const blockerTexts = (blockers || []).map((item) => clean(item && item.text)).filter(Boolean)
  const intent = intentOf({ title: taskTitle, goal, notes })

  if (status === 'doing') {
    if (activeProgress) {
      return {
        question: L('现在在做什么？', 'What are you working on?'),
        answer: L(`正在推进「${taskTitle}」：`, `Working on “${taskTitle}”: `) + clipped(activeProgress, 320),
        basis: 'progress',
      }
    }
    if (intent) {
      return {
        question: L('现在在做什么？', 'What are you working on?'),
        answer: en
          ? `Working on “${taskTitle}”. Status is in progress, but no real progress has been written back yet; only the original intent can be shown: ${intent}`
          : `正在做「${taskTitle}」。当前状态是进行中，但还没有写回实际进展，下面只能说明原定要做什么：${intent}`,
        basis: 'intent',
      }
    }
    return {
      question: L('现在在做什么？', 'What are you working on?'),
      answer: en
        ? `Working on “${taskTitle}”; status is in progress, but no real progress or task notes have been written back, so the current step cannot be judged from the records.`
        : `正在做「${taskTitle}」，当前状态为进行中，但还没有写回实际进展或任务说明；仅凭现有记录无法判断具体做到哪一步。`,
      basis: 'missing',
    }
  }

  if (status === 'done') {
    // Final completion evidence is authoritative for delivered work. Present it
    // as short, scannable result/verification points under a concise lead
    // sentence, never as one bold wall of technical text. Earlier in-progress
    // notes are only a fallback when final evidence has no readable result.
    const rawPoints = Array.isArray(evidencePoints) && evidencePoints.length ? evidencePoints : splitEvidencePoints(evidence)
    const evidenceResults = rawPoints.map((point) => clean(point).replace(/[，,]+$/g, '').trim()).filter((point) => point && !isLowValue(point))
    // Prefer human outcomes in the headline card. Raw source-file notes remain
    // in the full acceptance records and are used only if nothing else exists.
    const finalPoints = humanFacingPoints(deliveryPointsOf(evidenceResults.join('；')))
    const progressPoints = deliveryPointsOf(activeProgress)
    const readablePoints = finalPoints.length ? finalPoints : progressPoints.filter((point) => !isLowValue(point))
    if (readablePoints.length) {
      const lead = en
        ? `${archived ? 'Completed and archived' : 'Completed'} “${taskTitle}.”`
        : `${archived ? '已完成并归档' : '已完成'}「${taskTitle}」。`
      return {
        question: L('这项任务交付了什么？', 'What did this task deliver?'),
        answer: `${lead}${readablePoints.join(en ? '; ' : '；')}。`.replace(/。$/, en ? '.' : '。'),
        lead,
        points: readablePoints,
        basis: finalPoints.length ? 'evidence' : 'progress',
      }
    }
    return {
      question: L('这项任务交付了什么？', 'What did this task deliver?'),
      answer: en
        ? `“${taskTitle}” is marked ${archived ? 'complete and archived' : 'complete'}${deliveredVersion ? ` (version ${deliveredVersion})` : ''}, but no readable delivery result or acceptance evidence was written back; only the status can be confirmed, not the actual delivery quality.`
        : `「${taskTitle}」已标记为${archived ? '完成并归档' : '完成'}${deliveredVersion ? `（版本 ${deliveredVersion}）` : ''}，但没有写回可读的交付结果或验收证据；目前只能确认状态，不能据此判断实际交付质量。`,
      basis: 'missing',
    }
  }

  if (status === 'blocked') {
    if (blockerTexts.length) {
      return {
        question: L('卡在哪里，接下来需要什么？', 'Where is it stuck, and what is needed next?'),
        answer: en
          ? `Currently blocked: ${clipped(blockerTexts.join('; '), 280)}. These dependencies or preconditions must be cleared before the task can continue.`
          : `当前受阻：${clipped(blockerTexts.join('；'), 280)}。需要先解除这些依赖或满足前置条件，任务才能继续推进。`,
        basis: 'blocker',
      }
    }
    if (pendingTexts.length) {
      return {
        question: L('卡在哪里，接下来需要什么？', 'Where is it stuck, and what is needed next?'),
        answer: en
          ? `Currently blocked: ${clipped(pendingTexts[pendingTexts.length - 1], 280)}. Resolve this point before resuming.`
          : `当前处于阻塞状态：${clipped(pendingTexts[pendingTexts.length - 1], 280)}。需要先解决这一点，再恢复推进。`,
        basis: 'pending',
      }
    }
    return {
      question: L('卡在哪里，接下来需要什么？', 'Where is it stuck, and what is needed next?'),
      answer: en
        ? `“${taskTitle}” is marked blocked, but no concrete blocker was written back; the owner needs to state what is being waited on, the reason, and who handles it.`
        : `「${taskTitle}」已被标记为受阻，但还没有写回具体卡点；需要负责人说明在等什么、受阻原因以及由谁处理，才能判断下一步。`,
      basis: 'missing',
    }
  }

  if (status === 'cancelled') {
    const latestDecision = [...(decisions || [])].reverse().map((item) => clean(item && item.text)).find(Boolean)
    if (latestDecision) {
      return {
        question: L('为什么取消或暂缓？', 'Why was this cancelled or deferred?'),
        answer: en
          ? `${archived ? 'Cancelled and archived' : 'Cancelled'}, no longer advancing. Final decision: ${clipped(latestDecision, 300)}`
          : `${archived ? '已取消并归档' : '已取消'}，不再推进。最终决定：${clipped(latestDecision, 300)}`,
        basis: 'decision',
      }
    }
    const lastProgress = progressEcho ? '' : activeProgress
    if (lastProgress) {
      return {
        question: L('这项任务为什么取消？', 'Why was this task cancelled?'),
        answer: en
          ? `${archived ? 'Cancelled and archived' : 'Cancelled'}, no longer advancing. Last written-back state: ${clipped(lastProgress, 280)}`
          : `${archived ? '已取消并归档' : '已取消'}，不再推进。最后写回的情况：${clipped(lastProgress, 280)}`,
        basis: 'progress',
      }
    }
    if (intent) {
      return {
        question: L('这项任务为什么取消？', 'Why was this task cancelled?'),
        answer: en
          ? `${archived ? 'Cancelled and archived' : 'Cancelled'}, no longer advancing; no concrete cancellation reason was written back. Original notes: ${intent}`
          : `${archived ? '已取消并归档' : '已取消'}，不再推进；没有写回具体取消原因。原任务说明：${intent}`,
        basis: 'intent',
      }
    }
    return {
      question: L('这项任务为什么取消？', 'Why was this task cancelled?'),
      answer: en
        ? `“${taskTitle}” was cancelled and no longer advances; no cancellation reason or last progress was written back.`
        : `「${taskTitle}」已取消，不再推进；没有写回取消原因或最后进展。`,
      basis: 'missing',
    }
  }

  // Open/not-started work: explain both what it is meant to do and that no
  // execution progress exists yet, rather than implying activity.
  if (status === 'open') {
    if (intent) {
      return {
        question: L('接下来要做什么？', 'What is next?'),
        answer: en
          ? `Not started yet; no actual progress. Planned work: “${taskTitle}”: ${intent}`
          : `尚未开工，目前没有实际进展。准备做的是「${taskTitle}」：${intent}`,
        basis: 'intent',
      }
    }
    return {
      question: L('接下来要做什么？', 'What is next?'),
      answer: en
        ? `“${taskTitle}” has not started; no actual progress, and the notes do not yet state what, why, or the next step.`
        : `「${taskTitle}」尚未开工，目前没有实际进展；任务说明还没有写清要做什么、为什么做或下一步是什么。`,
      basis: 'missing',
    }
  }

  return {
    question: L('这项任务现在怎样？', 'What is the status of this task?'),
    answer: en
      ? `“${taskTitle}” is currently ${clean(status) || 'unknown'}; readable progress, blockers or delivery information has not been written back.`
      : `「${taskTitle}」当前状态为 ${clean(status) || '未知'}；可读的进展、阻塞或交付信息尚未写回。`,
    basis: 'missing',
  }
}
