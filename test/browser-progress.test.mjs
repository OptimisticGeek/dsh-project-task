/**
 * 真实浏览器组：browser-progress。
 * 场景实现位于 test-support/browser-scenarios/；这是浏览器层入口，
 * 不计入全量测试；只有真实渲染/交互确有必要时才显式运行关联组（test:scope --browser / npm run test:browser）。
 */
import '../test-support/browser-scenarios/browser-progress.mjs'
import '../test-support/browser-scenarios/browser-progress-redesign.mjs'
import '../test-support/browser-scenarios/browser-progress-views.mjs'
import '../test-support/browser-scenarios/browser-progress-observability.mjs'
import '../test-support/browser-scenarios/browser-progress-burndown.mjs'
import '../test-support/browser-scenarios/browser-progress-milestone-order.mjs'
import '../test-support/browser-scenarios/browser-progress-limits.mjs'
import '../test-support/browser-scenarios/browser-progress-branches.mjs'
import '../test-support/browser-scenarios/progress-goal-steps.mjs'
