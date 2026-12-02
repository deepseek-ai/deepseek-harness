/**
 * The Chat aside layer as CSS text. jsdom has no layout, so the rendering
 * spec shows where the layer sits but not what it tells its occupant; this
 * reads the declarations an occupant's inline sizes depend on.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/chat/ChatView.module.css', import.meta.url)), 'utf8')

function declarationsOf(selector: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const rule = new RegExp(`(?:^|[{}])\\s*${selector.replace(/[.[\]():*+^$\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(text)
  if (rule === null) throw new Error(`no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim()).filter(Boolean)
}

describe('Chat aside layer', () => {
  it('spans the frame at zero height and passes pointer events through', () => {
    expect(declarationsOf('.asideSlot')).toEqual(expect.arrayContaining([
      'position: absolute', 'right: 0', 'left: 0', 'height: 0', 'pointer-events: none',
    ]))
  })

  it('reaches across the Conversation body\'s end inset, so it spans the scrollport whatever room the body keeps free', () => {
    expect(declarationsOf('.asideSlot')).toContain('margin-inline-end: calc(-1 * var(--dsh-chat-end-inset, 0px))')
  })

  it('is the inline-size query container whose width the dock probe reads as 100cqw', () => {
    // The layer is already sized by its offsets and end margin; inline-size containment adds no box of its own.
    // Its width is the frame's content width plus the inset the negative margin reaches across: the scrollport's
    // clientWidth before DOM rounds it, which the Session panel's probe rounds back to the published value.
    expect(declarationsOf('.asideSlot')).toContain('container-type: inline-size')
  })

  it('follows the Session panel entrance and exit itself, so the layer\'s end edge stays put while the inset changes', () => {
    // At rest the layer declares no transition; only the moving mark on the probe inside it turns one on.
    expect(declarationsOf('.asideSlot').some(declaration => declaration.startsWith('transition:'))).toBe(false)
    expect(declarationsOf('.asideSlot:has([data-session-panel-moving])'))
      .toEqual(['transition: margin-inline-end 160ms cubic-bezier(0.4, 0, 0.2, 1)'])
  })

  it('publishes the end gutter as the end inset plus half of what the transcript column leaves of the rest, never negative', () => {
    expect(declarationsOf('.asideSlot')).toContain(
      '--dsh-chat-aside-gutter: calc(var(--dsh-chat-end-inset, 0px)'
      + ' + max(0px, (100% - var(--dsh-chat-end-inset, 0px) - var(--dsh-chat-content-width, 100%)) / 2))',
    )
    // The declaration, evaluated for a layer `frame` wide: without an inset it is the centered column's gutter.
    const gutter = (frame: number, content: number, inset: number): number => inset + Math.max(0, (frame - inset - content) / 2)
    expect([gutter(1576, 880, 0), gutter(600, 880, 0)]).toEqual([348, 0])
    // An inset of twice the missing gutter leaves exactly the gutter asked for.
    expect(gutter(1153, 742, 2 * (348 - (1153 - 742) / 2))).toBe(348)
  })
})

describe('Chat View against the lengths the Conversation publishes for live layout', () => {
  it('resets the published heights and the end inset at the transcript frame, which reads none of them', () => {
    expect(declarationsOf('.root')).toEqual(expect.arrayContaining([
      '--dsh-composer-height: initial', '--dsh-conversation-viewport-height: initial', '--dsh-chat-end-inset: initial',
    ]))
    // Nothing below the frame's transcript root consumes either measurement.
    const readers = [...css.matchAll(/var\(--dsh-(?:composer-height|conversation-viewport-height)/g)]
    expect(readers).toHaveLength(1)
    expect(declarationsOf('.toBottomSlot:is(:global([data-conversation-scroll]) *)'))
      .toContain('bottom: calc(var(--dsh-composer-height, 152px) + 16px)')
  })

  it('reads the end inset the Conversation body publishes and derives none of its own', () => {
    const aside = declarationsOf('.asideSlot')
    expect(aside.some(declaration => /^--dsh-chat-end-inset(-resolved)?:/.test(declaration))).toBe(false)
    expect(aside).toContain('margin-inline-end: calc(-1 * var(--dsh-chat-end-inset, 0px))')
  })
})
