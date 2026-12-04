/**
 * The turn rail as CSS text. The rail is a sibling of the transcript and
 * inherits the lengths the Conversation body and its seat observer publish;
 * jsdom cannot show which of them reach the marks, so this reads the layer
 * that stops them.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/chat/TurnNavigator.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')

/** Declarations of the rule with exactly this selector, with whitespace collapsed. */
function declarationsOf(selector: string): string[] {
  const rule = new RegExp(`(?:^|[{}])\\s*${selector.replace(/[.[\]():*+^$\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(css)
  if (rule === null) throw new Error(`no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim()).filter(Boolean)
}

describe('Turn rail measurement inputs', () => {
  it('stops the end inset at the rail, which never reads it', () => {
    expect(declarationsOf('.slot')).toContain('--dsh-chat-end-inset: initial')
  })

  it('keeps the composer and viewport heights flowing to the frame that measures the rail band', () => {
    expect(declarationsOf('.slot').some(declaration => /^--dsh-(composer-height|conversation-viewport-height):/.test(declaration))).toBe(false)
    expect(declarationsOf('.frame')).toContain(
      '--turn-rail-band: calc(var(--dsh-conversation-viewport-height, 100dvh) - var(--dsh-composer-height, 152px))',
    )
  })

  it('stops the heights and the band at the scroller, so the marks below it read none of them', () => {
    expect(declarationsOf('.scroller')).toEqual(expect.arrayContaining([
      '--dsh-composer-height: initial', '--dsh-conversation-viewport-height: initial', '--turn-rail-band: initial',
    ]))
    // The scroller takes the frame's computed cap, not the band itself.
    expect(declarationsOf('.scroller')).toContain('max-height: inherit')
    expect(css.match(/var\(--turn-rail-band\)/g)).toHaveLength(2)
  })
})
