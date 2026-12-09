/**
 * The stylesheet of the notice under a change request card's line, which holds a sentence and one action. jsdom lays
 * nothing out, so the rules that keep the action's label on one line are read as text.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/client/Forge.module.css'), 'utf8')

/** Declarations of the one rule with exactly this selector, as `property: value` lines. */
function rule(selector: string): string[] {
  const plain = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '')
  const found = [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => (match[1] ?? '').trim() === selector)
  expect(found, selector).toHaveLength(1)
  return (found[0]?.[2] ?? '').split(';').map(line => line.trim()).filter(line => line !== '')
}

describe('change request card notice stylesheet', () => {
  it('wraps the sentence beside the action, whose label stays on one line', () => {
    // Neither shrinking nor wrapping: a label on two lines is taller than the button that holds it.
    expect(rule('.notice > button')).toEqual(['flex: none', 'margin-inline-start: auto', 'white-space: nowrap'])
    expect(rule('.notice > span')).toEqual(['flex: 1 1 10em', 'min-width: 0'])
  })

  it('moves the action under the sentence where the two do not fit side by side', () => {
    expect(rule('.notice')).toEqual(expect.arrayContaining(['display: flex', 'flex-wrap: wrap', 'gap: 4px 8px']))
  })
})
