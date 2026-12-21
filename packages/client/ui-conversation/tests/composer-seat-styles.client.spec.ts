import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

function readStyles(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
}

const conversationCss = readStyles('../src/client/skeleton/ConversationRoot.module.css')
const inputBarCss = readStyles('../src/client/skeleton/InputBar.module.css')
const contextMeterCss = readStyles('../src/client/skeleton/ContextMeter.module.css')

/** Return the body of the rule whose selector list starts with `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}[^{]*\\{([^}]*)\\}`).exec(css)
  expect(match, `missing ${selector} rule`).not.toBeNull()
  return match?.[1] ?? ''
}

describe('docked composer seat styles', () => {
  // `:where(:scope, *)` keeps the phase ancestor reachable when isolation scopes this sheet below a hoc layer.
  const seat = rule(conversationCss, ".root[data-phase='active'] :where(:scope, *) .composerSeat,")

  it('keeps the seat at one stacking rank in every state', () => {
    expect(seat).toMatch(/position:\s*sticky;/)
    expect(seat).toMatch(/z-index:\s*9;/)
    // No other rule ranks the seat, so opening a menu inside it changes nothing.
    const ranked = [...conversationCss.matchAll(/([^{}]*\.composerSeat[^{}]*)\{([^}]*)\}/g)]
      .filter(([, , body]) => body !== undefined && /z-index/.test(body))
    expect(ranked).toHaveLength(1)
  })

  it('rests the seat at the floor without depending on a View to fill the column', () => {
    expect(seat).toMatch(/margin-top:\s*auto;/)
  })

  it('gives the seat a compositing reason that does not depend on overlap', () => {
    expect(seat).toMatch(/will-change:\s*transform;/)
  })

  it('keeps scroll anchoring off composer content', () => {
    expect(seat).toMatch(/overflow-anchor:\s*none;/)
  })

  it('stops the composer height and end inset at the seat while passing the viewport height to the draft', () => {
    const base = rule(conversationCss, '.composerSeat')
    for (const name of ['--dsh-composer-height', '--dsh-chat-end-inset']) {
      expect(base, name).toMatch(new RegExp(`${name}:\\s*initial;`))
    }
    expect(base).not.toContain('--dsh-conversation-viewport-height: initial')
    // The seat stops its own height; the expanded draft reads only the inherited viewport height.
    for (const file of ['InputBar.module.css', 'TodoPanel.module.css', 'ContextMeter.module.css', 'ConversationRoot.module.css']) {
      const readers = [...readStyles(`../src/client/skeleton/${file}`).matchAll(/var\(--dsh-composer-height/g)]
      expect(readers, file).toEqual([])
    }
    expect([...inputBarCss.matchAll(/var\(--dsh-conversation-viewport-height/g)]).not.toHaveLength(0)
  })

  it('follows the Session panel entrance and exit on the scrollport alone, while it carries the mark', () => {
    expect(rule(conversationCss, '.scrollBody')).not.toMatch(/transition:/)
    expect(rule(conversationCss, '.scrollBody[data-session-panel-moving]'))
      .toMatch(/transition:\s*padding-inline-end 160ms cubic-bezier\(0\.4, 0, 0\.2, 1\);/)
  })
})

describe('composer statistics row styles', () => {
  it('reserves one reading row in the docked composer only', () => {
    expect(rule(inputBarCss, '.root:not(.hero) > .dock'))
      .toContain('min-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px))')
    expect(rule(inputBarCss, '.hero .dock:empty')).toMatch(/display:\s*none;/)
  })

  it('sizes the reservation to one reading: a 20px secondary line plus 1px block padding', () => {
    const trigger = rule(contextMeterCss, '.trigger')
    expect(trigger).toContain('line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px))')
    expect(trigger).toMatch(/padding:\s*1px 8px;/)
  })
})

describe('composer resize control styles', () => {
  it('anchors the resize button to the draft below accessory and attachment rows', () => {
    expect(rule(inputBarCss, '.draft')).toMatch(/position:\s*relative;/)
    expect(rule(inputBarCss, '.resizeButton')).toMatch(/inset:\s*2px 10px auto auto;/)
    expect(inputBarCss).toMatch(/\.card:hover\s+\.resizeButton/)
    expect(inputBarCss).toMatch(/\.card:focus-within\s+\.resizeButton/)
    expect(rule(inputBarCss, '.card[data-composer-expanded] > .draft > .scroll'))
      .toMatch(/height:\s*var\(--composer-expanded-height\);/)
  })

  it('bounds the expanded draft by the Conversation viewport and composer chrome', () => {
    const scroll = rule(inputBarCss, '.scroll')
    expect(scroll)
      .toContain('--composer-rest-height: max(36px, min(230px, 50dvh, calc(var(--dsh-conversation-viewport-height, 100dvh) - 160px)));')
    expect(scroll)
      .toContain('--composer-expanded-height: max(var(--composer-rest-height), min(62dvh, 720px));')
    expect(inputBarCss)
      .toContain('--composer-expanded-height: max(var(--composer-rest-height), min(55dvh, 720px));')
    expect(rule(inputBarCss, '.root[data-composer-expanded]'))
      .toMatch(/max-height:\s*var\(--dsh-conversation-viewport-height, 100dvh\);/)
    expect(rule(conversationCss, '.composerStack:has([data-composer-expanded])'))
      .toMatch(/max-height:\s*var\(--dsh-conversation-viewport-height, 100dvh\);/)
    expect(inputBarCss)
      .toMatch(/\.card\[data-composer-expanded\] > \.draft\s*\{[^}]*display:\s*flex;/)
    expect(rule(inputBarCss, '.card[data-composer-expanded] > .draft > .scroll'))
      .toMatch(/min-height:\s*36px;/)
  })
})
