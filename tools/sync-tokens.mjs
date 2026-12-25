/**
 * Splices templates/tokens.shared.css into the page stylesheets between the
 * `/* tokens:begin *\/` marker pair. Idempotent: replaces an existing block or
 * appends one at the end of the file. Run after editing the shared source.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const shared = readFileSync('templates/tokens.shared.css', 'utf8').trimEnd()
const begin = '/* tokens:begin */'
const end = '/* tokens:end */'
const block = `${begin}\n${shared}\n${end}`

for (const file of ['templates/progress.css', 'templates/detail.css']) {
  let css = readFileSync(file, 'utf8')
  const start = css.indexOf(begin)
  const stop = css.indexOf(end)
  if (start !== -1 && stop !== -1 && stop > start) {
    css = `${css.slice(0, start)}${block}${css.slice(stop + end.length)}`
  } else {
    css = `${css.trimEnd()}\n\n${block}\n`
  }
  writeFileSync(file, css)
  console.log('synced', file)
}