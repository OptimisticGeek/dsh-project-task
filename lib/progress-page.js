/** Static assets for the read-only progress page.
 *  Read per request (no module-load cache) so a running detail service picks up
 *  template edits without a restart; the page stays a single source of truth. */
import { readFileSync } from 'node:fs'

function asset(name) {
  return readFileSync(new URL(`../templates/${name}`, import.meta.url), 'utf8')
}

export function progressHtml() {
  return asset('progress.html')
}
export function progressCss() {
  return asset('progress.css')
}
export function progressJs() {
  return asset('progress.js')
}