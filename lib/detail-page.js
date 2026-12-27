/** Static assets for the standalone read-only detail page (no inline script/style). */
import { readFileSync } from 'node:fs'

function asset(name) {
  return readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8')
}

export const DETAIL_HTML = asset('detail.html')
export const DETAIL_CSS = asset('detail.css')
export const DETAIL_JS = asset('detail.js')
// Shared chart primitives (progress charts view + detail overview §6.8 charts).
export const CHARTS_JS = asset('charts.shared.js')
export const CHARTS_CSS = asset('charts.shared.css')
