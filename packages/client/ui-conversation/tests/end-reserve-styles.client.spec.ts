/**
 * The Conversation body's end reserve as CSS text. jsdom has no layout, so
 * this reads the declarations that turn a requested reserve into the
 * scrollport's end inset and evaluates them around their boundaries; the Web
 * e2e suite measures the resulting layout.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/skeleton/ConversationRoot.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')

/** Declarations of the rule with exactly this selector, with whitespace collapsed. */
function declarationsOf(selector: string): Record<string, string> {
  const rule = new RegExp(`(?:^|[{}])\\s*${selector.replace(/[.[\]():*+^$\\'=]/g, '\\$&')}\\s*\\{([^{}]*)\\}`).exec(css)
  if (rule === null) throw new Error(`ConversationRoot.module.css has no \`${selector}\` rule`)
  return Object.fromEntries((rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean).map((part): [string, string] => {
    const colon = part.indexOf(':')
    return [part.slice(0, colon).trim(), part.slice(colon + 1).replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim()]
  }))
}

/**
 * Inherited custom properties that a rule for the Conversation body sets and `.root` does not declare.
 * @param sheet - the stylesheet without comments.
 * @returns the undeclared names.
 */
function undeclaredBodyNames(sheet: string): string[] {
  const local = new Set([...sheet.matchAll(/@property\s+(--[\w-]+)\s*\{[^{}]*inherits:\s*false/g)].map(match => match[1]))
  /** Names set by the rules that style the element itself, under any of its attributes or states. */
  const namesOn = (element: RegExp): Set<string> => new Set([...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors = '']) => selectors.split(',').some(selector => element.test(selector.trim())))
    .flatMap(([, , declarations = '']) => [...declarations.matchAll(/(?:^|;)\s*(--[\w-]+)\s*:/g)].map(match => match[1]!)))
  const declared = namesOn(/^\.root$/)
  return [...namesOn(/(?:^|[\s>+~])\.(?:body|embeddedBody)(?:[.:[][^\s>+~]*)?$/)].filter(name => !local.has(name) && !declared.has(name))
}

describe('Conversation body end reserve', () => {
  const body = declarationsOf('.body')

  it('derives the largest reserve and the inset from the scrollport width, the content width, and the side inset', () => {
    expect(body['--dsh-composer-side-clearance']).toBe('16px')
    expect(body['--dsh-chat-end-reserve-max']).toBe(
      'calc(var(--dsh-conversation-viewport-width) - var(--dsh-chat-content-width-resolved) - var(--dsh-composer-side-clearance) - 16px)',
    )
    expect(body['--dsh-chat-end-inset-resolved']).toBe(
      'min(max(0px, calc((var(--dsh-chat-end-reserve-max) - var(--dsh-chat-end-reserve, 0px)) * 10000000 + 1000px)),'
      + ' calc(2 * max(0px, var(--dsh-chat-end-reserve, 0px)'
      + ' - (var(--dsh-conversation-viewport-width) - var(--dsh-chat-content-width-resolved)) / 2)))',
    )
    // An alias of the resolved length, not the expression itself (see the registration's comment).
    expect(body['--dsh-chat-end-inset']).toBe('var(--dsh-chat-end-inset-resolved)')
    // The one derivation: the scrollport and the width handles read the inset the body publishes.
    expect(css.match(/--dsh-chat-end-inset-resolved:/g)).toHaveLength(1)
    for (const selector of ['.scrollBody', '.widthHandle']) expect(declarationsOf(selector)['--dsh-chat-end-inset'], selector).toBeUndefined()
  })

  it('keeps the continuously varying lengths on the body and publishes resolved lengths to its descendants', () => {
    // Registered without inheritance: a resize that changes them every frame restyles the body alone. The end
    // inset inherits; it changes only when a surface asks for room or the room it gets changes.
    const registered = Object.fromEntries([...css.matchAll(/@property\s+(--[\w-]+)\s*\{([^{}]*)\}/g)]
      .map((match): [string, string] => [match[1] ?? '', (match[2] ?? '').replace(/\s+/g, ' ').trim()]))
    expect(registered).toEqual({
      '--dsh-conversation-column-width': "syntax: '<length>'; inherits: false; initial-value: 0px;",
      '--dsh-conversation-viewport-width': "syntax: '<length>'; inherits: false; initial-value: 0px;",
      '--dsh-chat-user-width': "syntax: '*'; inherits: false;",
      '--dsh-chat-content-width-resolved': "syntax: '<length>'; inherits: false; initial-value: 0px;",
      '--dsh-chat-content-width-min': "syntax: '<length>'; inherits: false; initial-value: 0px;",
      '--dsh-chat-end-reserve-max': "syntax: '<length>'; inherits: false; initial-value: 0px;",
      '--dsh-chat-end-reserve': "syntax: '<length>'; inherits: false; initial-value: 0px;",
      '--dsh-chat-end-inset-resolved': "syntax: '<length>'; inherits: false; initial-value: 0px;",
      '--dsh-chat-end-inset': "syntax: '<length>'; inherits: true; initial-value: 0px;",
      // The composer axis inherits and stops at the subtrees that reset it (see composer-seat-styles).
      '--dsh-composer-height': "syntax: '<length>'; inherits: true; initial-value: 152px;",
      // No initial value: a viewport-relative one would become every element's inherited value.
      '--dsh-conversation-viewport-height': "syntax: '*'; inherits: true;",
    })
    // The inherited public names repeat a computed length, whose text changes only with the resolved width.
    expect(body['--dsh-chat-content-width-resolved']).toBe(
      'var(--dsh-chat-user-width, clamp(680px, calc(var(--dsh-conversation-column-width) * 0.64), 880px))',
    )
    expect(body['--dsh-chat-content-width']).toBe('var(--dsh-chat-content-width-resolved)')
  })

  it('declares on the root every inherited name the body sets, so the body adds none', () => {
    // A name the body adds can let a changed content width through the message column's reset in some page loads only,
    // which no browser test catches reliably.
    expect(
      undeclaredBodyNames(css),
      'declare these names on .root of ConversationRoot.module.css too (see its comment), or register them with `inherits: false`',
    ).toEqual([])
    // The check itself: a missing declaration, and a new name on either body rule.
    expect(undeclaredBodyNames(css.replace('--dsh-composer-dock-inset: initial;', ''))).toEqual(['--dsh-composer-dock-inset'])
    expect(undeclaredBodyNames(`${css} .body[data-content-phase='active'] { --new-a: 1px } .embeddedBody { color: red; --new-b: 1px }`))
      .toEqual(['--new-a', '--new-b'])
  })

  it('moves the column aside by twice the missing gutter at its own width, and makes no room once the start gutter is at the side inset', () => {
    // The declarations above, evaluated for a scrollport `viewport` wide and a transcript `content` wide.
    const side = 32
    const reserveMax = (viewport: number, content: number): number => viewport - content - side
    const inset = (viewport: number, content: number, reserve: number): number => Math.min(
      Math.max(0, (reserveMax(viewport, content) - reserve) * 10000000 + 1000),
      2 * Math.max(0, reserve - (viewport - content) / 2),
    )
    /** The space before and after the column once the scrollport pads its end. */
    const gutters = (viewport: number, content: number, reserve: number): [number, number] => {
      const frame = viewport - inset(viewport, content, reserve)
      const column = Math.min(content, frame - 2 * side)
      return [(frame - column) / 2, viewport - (frame + column) / 2]
    }
    // No reserve, or a gutter that already holds it: no inset.
    expect([inset(1153, 742, 0), inset(1576, 880, 348), inset(2013, 880, 348)]).toEqual([0, 0, 0])
    // A gutter one pixel short: the column moves by that pixel.
    expect([inset(1574, 880, 348), gutters(1574, 880, 348)]).toEqual([2, [346, 348]])
    expect([inset(1400, 880, 348), gutters(1400, 880, 348)]).toEqual([176, [172, 348]])
    // The narrowest scrollport that makes room leaves the column its side inset before it.
    expect([reserveMax(1260, 880), inset(1260, 880, 348), gutters(1260, 880, 348)]).toEqual([348, 316, [32, 348]])
    // One pixel less makes none: the column stays centered at its width.
    expect([inset(1259, 880, 348), gutters(1259, 880, 348)]).toEqual([0, [189.5, 189.5]])
    // A fraction of a pixel short makes none either: the inset is all or nothing.
    expect(inset(1259.96, 880, 348)).toBe(0)
    expect(inset(1260.04, 880, 348)).toBeCloseTo(315.96, 6)
    // A scrollport narrower than the content width has no reserve to give, with or without a request.
    expect([inset(600, 680, 348), inset(600, 680, 0)]).toEqual([0, 0])
  })

  it('pads the scrollport end by the inset and makes no room in an embedded occurrence', () => {
    expect(declarationsOf('.scrollBody')['padding-inline-end']).toBe('var(--dsh-chat-end-inset)')
    // The inset applies at once: the scrollport declares no transition at rest.
    expect(declarationsOf('.scrollBody')['transition']).toBeUndefined()
    const embedded = declarationsOf('.embeddedBody')
    expect([embedded['--dsh-chat-end-reserve-max'], embedded['--dsh-chat-end-inset']]).toEqual(['0px', '0px'])
  })

  it('moves each width handle with the column and sizes it from the gutter on its own side', () => {
    // Half the inset toward the start edge, as the column's center moves; the start gutter loses that half and the end gutter gains it.
    expect(declarationsOf(".widthHandle[data-side='left']")).toEqual({
      right: 'calc(50% + var(--dsh-chat-end-inset) / 2 + var(--dsh-chat-content-width) / 2 + 24px)',
      width: 'min(10px, calc((100% - var(--dsh-chat-end-inset) - var(--dsh-chat-content-width)) / 2 - 24px - 24px))',
    })
    expect(declarationsOf(".widthHandle[data-side='right']")).toEqual({
      left: 'calc(50% - var(--dsh-chat-end-inset) / 2 + var(--dsh-chat-content-width) / 2 + 24px)',
      width: 'min(10px, calc((100% + var(--dsh-chat-end-inset) - var(--dsh-chat-content-width)) / 2 - 24px - 24px))',
    })
    expect(declarationsOf('.widthHandle')['width']).toBeUndefined()
  })
})
