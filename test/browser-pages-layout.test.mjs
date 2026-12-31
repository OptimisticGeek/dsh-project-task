/**
 * 真实浏览器组：browser-pages-layout。
 * 场景实现位于 test-support/browser-scenarios/；这是浏览器层入口，
 * 不计入全量测试；只有真实渲染/交互确有必要时才显式运行关联组（test:scope --browser / npm run test:browser）。
 */
import '../test-support/browser-scenarios/browser-progress-responsive.mjs'
import '../test-support/browser-scenarios/browser-theme-default.mjs'
import '../test-support/browser-scenarios/i18n-pages.mjs'
