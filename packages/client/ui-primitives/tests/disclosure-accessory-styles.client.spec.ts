/**
 * The seat's sizing rules as CSS text; jsdom has no layout. An empty seat takes
 * no space, and the header line ends at its content only beside a seat that
 * shows something.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/DisclosureAccessory.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')

describe('DisclosureAccessory.module.css', () => {
  function declarations(selector: string): string[] {
    const rule = new RegExp(`(?:^|\\})\\s*${selector.replace(/[.[\]():*+^$~>\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(css)
    if (rule === null) throw new Error(`DisclosureAccessory.module.css has no \`${selector}\` rule`)
    return (rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
  }

  it('gives a seat without rendered content no space', () => {
    expect(declarations('.seat:not(:has(> :not(:empty)))')).toEqual(['display: none'])
  })

  it('ends the header line at its content only while the seat shows something', () => {
    expect(declarations('[data-disclosure-row]:has(~ .seat > :not(:empty))')).toEqual(['flex: 0 1 auto'])
    expect(declarations('.seat')).toEqual(expect.arrayContaining(['flex: none', 'margin-inline-start: 8px']))
  })
})
