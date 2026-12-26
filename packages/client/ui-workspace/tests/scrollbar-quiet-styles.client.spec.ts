/** The session list owns the thumb animation and the reserved gutter. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/rows/WorkspaceBrowser.module.css', import.meta.url)), 'utf8')
/** Declarations only: the sheet's prose names the properties it explains. */
const declarationText = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

/**
 * The quiet rule's declarations, trimmed.
 * @returns each declaration on the scrolling list while the pointer is away.
 */
function quietDeclarations(): string[] {
  const rule = /\.listArea\[data-sidebar-scrollbar-quiet\]\s*\{([^{}]*)\}/.exec(declarationText)
  expect(rule).not.toBeNull()
  return (rule![1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

describe('WorkspaceBrowser.module.css quiet scroller', () => {
  it('rebinds the ui-theme indirection pair to transparent', () => {
    // The pair, not the resting thumb alone: rebinding one leaves the other
    // painting its base-surface colour the moment the pointer reaches the bar.
    const declarations = quietDeclarations().filter(part => !part.startsWith('transition')).sort()
    expect(declarations).toEqual([
      '--dsh-scrollbar-thumb-hover: transparent',
      '--dsh-scrollbar-thumb: transparent',
    ].sort())
  })

  it('fades both halves of the pair out after a delay, and only on the way to quiet', () => {
    const transition = quietDeclarations().find(part => part.startsWith('transition:'))
    expect(transition?.replace(/\s+/g, ' ')).toBe(
      'transition: --dsh-scrollbar-thumb 200ms linear 500ms, --dsh-scrollbar-thumb-hover 200ms linear 500ms',
    )
    // A reveal has no transition: the base rule declares none.
    const base = /(?:^|\})\s*\.listArea\s*\{([^{}]*)\}/.exec(declarationText)
    expect(base).not.toBeNull()
    expect(base![1]).not.toMatch(/transition/)
  })

  it('keeps the delay and drops the fade under reduced motion', () => {
    expect(declarationText).toMatch(new RegExp(String.raw`@media \(prefers-reduced-motion: reduce\)\s*\{\s*`
      + String.raw`\.listArea\[data-sidebar-scrollbar-quiet\]\s*\{\s*transition-duration: 0s;`))
  })

  it('leaves the gutter reservation to the scrolling region', () => {
    expect(declarationText).toMatch(/\.root:not\(\.rail\) \.listArea\s*\{[^{}]*scrollbar-gutter: stable;/)
    expect(quietDeclarations().join(';')).not.toContain('scrollbar-gutter')
  })
})
