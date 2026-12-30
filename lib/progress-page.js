/** Static assets for the read-only progress page.
 *  Read per request (no module-load cache) so a running detail service picks up
 *  template edits without a restart; the page stays a single source of truth.
 *  Asset URLs carry a content mtime version so the embedded browser never keeps
 *  an old progress.js/progress.css after a plugin update. */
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

export function progressHtml() {
  const v = assetVersion(['progress.js', 'progress.css', 'charts.shared.js', 'charts.shared.css'])
  return asset('progress.html')
    .replaceAll('/assets/progress.js', `/assets/progress.js?v=${v}`)
    .replaceAll('/assets/progress.css', `/assets/progress.css?v=${v}`)
}
export function progressCss() {
  return asset('progress.css')
}
export function progressJs() {
  return asset('progress.js')
}
