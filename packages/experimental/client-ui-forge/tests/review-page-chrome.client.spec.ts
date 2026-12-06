/**
 * The review page's stylesheet on the macOS desktop: its top-left corner clears the band the frame keeps for the window's
 * traffic lights and its own controls, and its two top rows sit on the line of those controls. jsdom lays nothing out,
 * so these rules are read as text; the Web end-to-end suite measures the rendered result.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/client/review-page/ReviewPage.module.css'), 'utf8')

/** Every rule of the sheet as its selector and its declarations, with the at-rule wrappers left out. */
function rules(): { readonly selector: string; readonly body: string }[] {
  const plain = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: (match[1] ?? '').trim(), body: (match[2] ?? '').trim() }))
}

const DARWIN = ":global([data-platform='darwin'])"
const LEADING = 'var(--dsh-frame-leading-clearance, 0px)'

/** Declarations of the one rule with exactly this selector. */
function rule(selector: string): string {
  const found = rules().filter(candidate => candidate.selector.replace(/\s+/g, ' ') === selector)
  expect(found, selector).toHaveLength(1)
  return found[0]?.body ?? ''
}

describe('ReviewPage stylesheet on the macOS desktop', () => {
  it('starts the list column below the band, and a detail bar at the page\'s left edge after it', () => {
    // 48px while the frame publishes a band, nothing while the sidebar shows and the variable is unset.
    expect(rule(`${DARWIN} .list`)).toBe(`padding-top: min(var(--dsh-frame-top-clearance, 0px), ${LEADING});`)
    // The header and a bare bar already inset themselves by 20px, or 12px where the page shows one column.
    expect(rule(`${DARWIN} .pageListHidden .detailHeader > .detailBar`)).toBe(`padding-left: max(0px, calc(${LEADING} - 20px));`)
    expect(rule(`${DARWIN} .pageListHidden .detail > .detailBar`)).toBe(`padding-left: max(20px, ${LEADING});`)
    expect(rule(`${DARWIN} .pageDetail .detailHeader > .detailBar`)).toBe(`padding-left: max(0px, calc(${LEADING} - 12px));`)
    expect(rule(`${DARWIN} .pageDetail .detail > .detailBar`)).toBe(`padding-left: max(12px, ${LEADING});`)
    // The one-column rules follow the hidden-list rules, so they win where both apply.
    expect(stylesheet.indexOf(`${DARWIN} .pageDetail .detailHeader > .detailBar`))
      .toBeGreaterThan(stylesheet.indexOf(`${DARWIN} .pageListHidden .detailHeader > .detailBar`))
    const single = /@container forge-review \(max-width: 880px\) \{\s*:global\(\[data-platform='darwin'\]\) ([^{]*)\{/.exec(stylesheet)?.[1]
    expect(single?.trim()).toBe('.pageDetail .detailHeader > .detailBar')
  })

  it('centres the two top rows on the line of the frame\'s controls without moving what follows them', () => {
    // 28px controls from 11px to 39px: centred at 25px, as the frame's seat is. The list header keeps its 50px.
    expect(rule(`${DARWIN} .listHeader`)).toBe('padding-top: 11px;\n  padding-bottom: 11px;')
    expect(rule(`${DARWIN} .detailHeader, ${DARWIN} .detail > .detailBar`)).toBe('padding-top: 9px;')
    // The bar gives back below what the header gave up above.
    expect(rule(`${DARWIN} .detailHeader > .detailBar`)).toBe('padding-bottom: 3px;')
  })

  it('reads the frame\'s clearances only under the macOS mark, and declares none', () => {
    const reading = rules().filter(candidate => candidate.body.includes('--dsh-frame-'))
    expect(reading.length).toBeGreaterThan(0)
    for (const candidate of reading) {
      expect(candidate.selector.split(',').every(part => part.trim().startsWith(DARWIN)), candidate.selector).toBe(true)
      expect(candidate.body, candidate.selector).not.toMatch(/--dsh-frame-[\w-]+\s*:/)
    }
  })

  it('names the page on a control only while the detail bar has room for the name', () => {
    expect(stylesheet).toMatch(/\n\.namedButton \{[^}]*width: auto;[^}]*white-space: nowrap;\s*\}/)
    const narrow = /@container forge-review-bar \(max-width: 520px\) \{([\s\S]*?)\n\}/.exec(stylesheet)?.[1] ?? ''
    expect(narrow).toMatch(/\.namedButton \{\s*width: 28px;\s*padding: 0;\s*\}/)
    expect(narrow).toMatch(/\.pageName \{\s*display: none;\s*\}/)
  })
})
