import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const shared = readFileSync('templates/tokens.shared.css', 'utf8').trimEnd()
const begin = '/* tokens:begin */'
const end = '/* tokens:end */'

test('shared token block is spliced verbatim into progress.css and detail.css (single source of truth)', () => {
  for (const file of ['templates/progress.css', 'templates/detail.css']) {
    const css = readFileSync(file, 'utf8')
    const start = css.indexOf(begin)
    const stop = css.indexOf(end)
    assert.notEqual(start, -1, `${file} has tokens:begin marker`)
    assert.ok(stop > start, `${file} has tokens:end marker after begin`)
    const block = css.slice(start + begin.length, stop)
    assert.equal(block.trim(), shared, `${file} spliced block equals tokens.shared.css`)
  }
})

test('shared palette covers every semantic variable the detail page consumes after alignment', () => {
  const required = [
    '--bg', '--surface', '--surface-soft', '--text', '--muted', '--line',
    '--accent', '--accent-soft', '--green', '--green-soft', '--amber', '--amber-soft',
    '--red', '--red-soft', '--violet', '--violet-soft',
  ]
  for (const name of required) assert.ok(shared.includes(`${name}:`), `shared tokens define ${name}`)
  assert.match(shared, /@media \(prefers-color-scheme: dark\)/, 'dark palette present in shared tokens')
})