/**
 * The seat's sizing rules as CSS text; jsdom has no layout. The header line ends
 * at its content beside every seat, and a seat that shows nothing takes no space.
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

  it('ends the header line at its content beside a seat', () => {
    expect(declarations('[data-disclosure-row]:has(~ .seat)')).toEqual(['flex: 0 1 auto'])
    expect(declarations('.seat')).toEqual(expect.arrayContaining(['flex: none']))
  })

  it('removes a seat that shows nothing, including a slot outlet whose items are all empty', () => {
    expect(declarations('.seat:empty,\n.seat:has(> [data-slot]:only-child):not(:has([data-slot-item]:not(:empty)))'))
      .toEqual(['display: none'])
  })
})
