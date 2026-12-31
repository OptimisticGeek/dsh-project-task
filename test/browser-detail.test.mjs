/**
 * 真实浏览器组：browser-detail。
 * 场景实现位于 test-support/browser-scenarios/；这是浏览器层入口，
 * 不计入全量测试；只有真实渲染/交互确有必要时才显式运行关联组（test:scope --browser / npm run test:browser）。
 */
import '../test-support/browser-scenarios/browser-detail.mjs'
import '../test-support/browser-scenarios/browser-detail-modules.mjs'
import '../test-support/browser-scenarios/browser-detail-states.mjs'
import '../test-support/browser-scenarios/browser-detail-ux.mjs'
