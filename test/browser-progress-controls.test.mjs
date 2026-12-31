/**
 * 真实浏览器组：browser-progress-controls。
 * 场景实现位于 test-support/browser-scenarios/；这是浏览器层入口，
 * 不计入全量测试；只有真实渲染/交互确有必要时才显式运行关联组（test:scope --browser / npm run test:browser）。
 */
import '../test-support/browser-scenarios/browser-progress-blocked-waiting.mjs'
import '../test-support/browser-scenarios/browser-progress-decision-card.mjs'
import '../test-support/browser-scenarios/browser-progress-quick-reply-p3.mjs'
import '../test-support/browser-scenarios/browser-progress-write-controls.mjs'
import '../test-support/browser-scenarios/progress-decision-triage.mjs'
