import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const cssStart = source.indexOf('const CSS = [')
const cssEnd = source.indexOf("].join('\\n')", cssStart)
const css = source.slice(cssStart, cssEnd)
const marker = css.indexOf('// ── Calm list redesign')
assert.ok(marker > 0, 'calm-list design block is missing')
const calm = css.slice(marker)

/** Body of one rule from the redesign block (it uses one selector per line). */
function rule(selector) {
  const start = calm.indexOf("'" + selector + '{')
  assert.ok(start >= 0, `missing redesign rule: ${selector}`)
  const end = calm.indexOf('}', start)
  return calm.slice(start + selector.length + 2, end)
}

test('calm-list redesign keeps hierarchy with typography and hairlines instead of nested cards', () => {
  assert.equal(calm.includes('gradient('), false, 'redesign must not paint gradients')
  for (const card of ['.dpt-pano-versionbox', '.dpt-pano-milestone']) {
    const body = rule(card)
    assert.match(body, /(?:^|;)border:0(?:;|$)/, `${card} must not draw a boxed border`)
    assert.match(body, /background:transparent/, `${card} must sit on the page surface, not a tinted card`)
  }
  assert.match(rule('.dpt-pano-milestone'), /box-shadow:none/, 'the milestone no longer lifts off the page as a raised card')
  assert.match(rule('.dpt-pano-milestone+.dpt-pano-milestone'), /border-top:1px solid/, 'milestones are separated by a hairline')
  assert.match(rule('.dpt-pano-tasks'), /border-left:1px solid/, 'milestones keep a quiet guide rail for their task list')
  assert.match(rule('.dpt-pano-versionbox+.dpt-pano-versionbox .dpt-pano-caption'), /display:none/, 'the milestone caption is not repeated under every sibling version')
})

test('redesign strips decorative outlines from task rows, status labels, kind labels and priority badges', () => {
  const row = rule('.dpt-pano-task-row')
  assert.match(row, /display:grid/)
  assert.match(row, /grid-template-areas:"status id title meta"/)
  assert.match(row, /border:0/)
  assert.match(rule('.dpt-pano-task-row:hover'), /border:0/)
  for (const label of ['.dpt-pano-status', '.dpt-pano-kind', '.dpt-badge']) {
    assert.match(rule(label), /border:0/, `${label} must not be an outlined pill`)
    assert.match(rule(label), /background:transparent/, `${label} must not carry a filled capsule`)
  }
  assert.match(rule('.dpt-progress-track'), /border:0/, 'progress tracks are hairline segments, not bordered widgets')
  for (const selector of ['.dpt-pano-task-row.dpt-tone--debug .dpt-pano-status', '.dpt-pano-task-row.dpt-tone--warn .dpt-pano-status']) {
    assert.match(rule(selector), /color-mix\(in srgb,var\(--tone\) 72%,var\(--dsw-alias-label-primary\)\)/, 'status text mixes its tone with the label colour so it stays legible in dark and light themes')
  }
})

test('redesign styles the owner picker, keeps quiet controls and adapts rows to narrow panels', () => {
  for (const selector of ['.dpt-pano-prefs', '.dpt-pref', '.dpt-pref-select']) {
    assert.ok(rule(selector).length > 0, `missing owner filter style: ${selector}`)
  }
  assert.match(rule('.dpt-pref-select'), /appearance:none/, 'owner picker must not fall back to the raw native select')
  assert.match(rule('.dpt-pref::after'), /rotate\(45deg\)/, 'owner picker gets a restrained custom chevron')
  assert.match(rule('.dpt-status-filter-label'), /position:absolute/, 'the status radiogroup label is available to assistive tech without adding visible clutter')
  assert.match(rule('.dpt-nav-btn--on,.dpt-nav-btn--on:hover'), /background:var\(--dsw-alias-bg-layer-2\)/, 'active view uses a quiet filled state, not a bright outline')
  assert.equal(rule('.dpt-btn').includes('border-color:transparent'), true, 'export and refresh read as quiet toolbar actions')
  const media = calm.slice(calm.indexOf('@media (max-width:640px)'))
  assert.match(media, /grid-template-areas:"status id meta" "title title title"/, 'narrow panels give each task a clean two-line rhythm')
  assert.match(calm, /@media \(prefers-reduced-motion:reduce\)/, 'motion respects the reduced-motion preference')
})

test('calm-list redesign also quiets the focus board while keeping one focal task card', () => {
  assert.match(rule('.dpt-focus-overview'), /border:0/, 'project overview is a quiet link, not a gradient tile')
  assert.match(rule('.dpt-focus-overview'), /background:transparent/)
  assert.match(rule('.dpt-focus-scope'), /border:0/, 'task scope is a breadcrumb, not another box')
  assert.match(rule('.dpt-focus-guide'), /border:0/, 'the read-only footnote loses its dashed frame')
  assert.match(rule('.dpt-focus-desc'), /-webkit-line-clamp:3/, 'the preview stays short and links to the full detail')
  const stats = rule('.dpt-focus-stat')
  assert.match(stats, /border:0/)
  assert.match(stats, /background:transparent/)
  assert.match(rule('.dpt-focus-card'), /border-left:2px solid var\(--dsw-alias-brand-primary\)/, 'only the focal recommendation keeps an accent edge')
})

test('obsolete board styles are removed instead of shipped alongside the redesign', () => {
  const ruleLines = css.split('\n').map((line) => line.trim())
  for (const legacy of ['.dpt-table{', '.dpt-tabs{', '.dpt-bar{', '.dpt-tree{', '.dpt-tree-row{', '.dpt-people{', '.dpt-group{', '.dpt-skill-entry{', '.dpt-pano-icon{', '.dpt-pano-stage-caption-mark{']) {
    assert.equal(ruleLines.some((line) => line.startsWith(`'${legacy}`)), false, `obsolete rule still present: ${legacy}`)
  }
  assert.equal(source.includes("dtIcon('layers')"), false, 'stage headings no longer render decorative layer icons')
  assert.equal(source.includes("dtIcon('flag')"), false, 'milestone headings no longer render decorative flag icons')
  assert.equal(source.includes("panoSubtitle: '版本包含里程碑，里程碑包含任务。'"), true, 'the panorama subtitle is one short sentence')
})
