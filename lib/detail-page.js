/** Static assets for the standalone read-only detail page (no inline script/style).
 *  Asset URLs carry a content mtime version so the embedded browser never keeps
 *  stale detail.js/detail.css after a plugin update. */
import { readFileSync, statSync } from 'node:fs'

const TEMPLATE_DIR = new URL('../templates/', import.meta.url)

function asset(name) {
  return readFileSync(new URL(name, TEMPLATE_DIR), 'utf8')
}

function assetVersion(names) {
  try {
    return Math.max(...names.map((name) => statSync(new URL(name, TEMPLATE_DIR)).mtimeMs)).toString(36)
  } catch {
    return '1'
  }
}

const DETAIL_VERSION = assetVersion(['detail.js', 'detail.css', 'charts.shared.js', 'charts.shared.css'])
const DETAIL_HTML = asset('detail.html')
  .replaceAll('/assets/detail.js', `/assets/detail.js?v=${DETAIL_VERSION}`)
  .replaceAll('/assets/detail.css', `/assets/detail.css?v=${DETAIL_VERSION}`)
  .replaceAll('/assets/charts.shared.js', `/assets/charts.shared.js?v=${DETAIL_VERSION}`)
  .replaceAll('/assets/charts.shared.css', `/assets/charts.shared.css?v=${DETAIL_VERSION}`)
export const DETAIL_CSS = asset('detail.css')
export const DETAIL_JS = asset('detail.js')
// Shared chart primitives (progress charts view + detail overview §6.8 charts).
export const CHARTS_JS = asset('charts.shared.js')
export const CHARTS_CSS = asset('charts.shared.css')
export { DETAIL_HTML }
