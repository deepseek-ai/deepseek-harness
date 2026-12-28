/**
 * DisclosureRow's font-size-axis adoption as CSS text. jsdom has no layout,
 * so these read the declarations that make every flow row (tool calls, think,
 * commands) follow the Settings font-size preference: title size on the axis
 * variable, row/leading geometry on the shared px delta, and the leading
 * glyph override that scales registered icons.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/DisclosureRow.module.css', import.meta.url)), 'utf8')
const declarationText = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

function declarations(selector: string): string[] {
  const rule = new RegExp(`(?:^|\\})\\s*${selector.replace(/[.[\]():*+^$\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(declarationText)
  if (rule === null) throw new Error(`DisclosureRow.module.css has no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

describe('DisclosureRow.module.css font-size axis', () => {
  it('sizes the title from the secondary content tier on the shared row line', () => {
    expect(declarations('.title')).toEqual(expect.arrayContaining([
      'font-size: var(--dsh-content-font-size-secondary, 13px)',
      'line-height: calc(24px + var(--dsh-content-font-delta, 0px))',
    ]))
  })

  it('moves the row height and leading box by the same delta', () => {
    expect(declarations('.row')).toEqual(expect.arrayContaining([
      'height: calc(24px + var(--dsh-content-font-delta, 0px))',
    ]))
    expect(declarations('.leading')).toEqual(expect.arrayContaining([
      'width: calc(16px + var(--dsh-content-font-delta, 0px))',
      'height: calc(16px + var(--dsh-content-font-delta, 0px))',
    ]))
  })

  it('ends the title row at its content when the header has an accessory', () => {
    expect(declarations('.header[data-has-accessory] .row')).toEqual(['flex: 0 1 auto'])
  })

  it('extends the title row beneath the header content over the blank part of a header line that toggles it', () => {
    // A pseudo-element of the row is part of the row for :hover and click targeting, so every row hover rule applies.
    expect(declarations('.header[data-blank-expands]')).toEqual(['position: relative', 'isolation: isolate'])
    expect(declarations('.header[data-blank-expands] > .row')).toEqual(['position: static'])
    expect(declarations('.header[data-blank-expands] > .row::after')).toEqual([
      "content: ''", 'position: absolute', 'inset: 0', 'z-index: -1',
    ])
  })

  it('scales leading glyphs via the svg edge', () => {
    expect(declarations('.leading svg')).toEqual(expect.arrayContaining([
      'width: calc(14px + var(--dsh-content-font-delta, 0px))',
      'height: calc(14px + var(--dsh-content-font-delta, 0px))',
    ]))
  })

  it('allows selection of the row label and summary while excluding header accessories', () => {
    expect(declarations('.header')).toEqual(expect.arrayContaining([
      '-webkit-user-select: none',
      'user-select: none',
    ]))
    expect(declarations('.row')).toEqual(expect.arrayContaining([
      '-webkit-user-select: text',
      'user-select: text',
    ]))
    expect(declarations('.root')).not.toContain('user-select: none')
  })
})
