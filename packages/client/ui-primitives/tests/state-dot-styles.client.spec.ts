/**
 * StateDot's palette and loader as CSS text. jsdom has no layout, no CSS Modules
 * class names, and no compositor, so the stylesheet itself is the only place the
 * per-state colors and the loader's animation layer are readable: a state whose
 * rule is missing renders on the inherited color, and an animation that is not a
 * transform keeps repainting the document on the main thread.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/StateDot.module.css', import.meta.url)), 'utf8')

/**
 * The declarations of the first rule that uses a selector verbatim.
 * @param selector - selector text as the stylesheet writes it.
 * @returns the text between that rule's braces.
 */
function ruleBody(selector: string): string {
  const start = css.indexOf(`${selector} {`)
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
}

/**
 * Every `@keyframes` body in the stylesheet, nested step blocks included.
 * @returns the text between each `@keyframes` name and its closing brace.
 */
function keyframeBodies(): string[] {
  const bodies: string[] = []
  let index = css.indexOf('@keyframes')
  while (index !== -1) {
    const open = css.indexOf('{', index)
    let depth = 0
    let cursor = open
    for (; cursor < css.length; cursor += 1) {
      if (css[cursor] === '{') depth += 1
      else if (css[cursor] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    bodies.push(css.slice(open + 1, cursor))
    index = css.indexOf('@keyframes', cursor)
  }
  return bodies
}

describe('StateDot.module.css', () => {
  it.each(['done', 'warning', 'error', 'idle'] as const)('gives the %s state its own color rule', (state) => {
    expect(css).toContain(`.dot[data-state='${state}']`)
  })

  it('renders solid states without a halo', () => {
    expect(css).not.toContain('.dot::before')
    expect(css).toContain('.dot::after')
  })

  it('uses success green for done', () => {
    expect(css).toMatch(/\.dot\[data-state='done'\][^{]*\{[^}]*--dsw-alias-state-success-primary/su)
  })

  it('uses the neutral state token for idle', () => {
    expect(css).toMatch(/\.dot\[data-state='idle'\][^{]*\{[^}]*--dsw-alias-state-idle-primary/su)
  })

  it('keeps ongoing on the rotating spinner rather than a solid-dot rule', () => {
    expect(css).not.toContain(".dot[data-state='ongoing']")
    expect(css).toContain('.spinnerTrack')
    expect(css).toContain('.spinnerArc')
  })

  it('derives the ring stroke and its inset from the glyph size', () => {
    expect(ruleBody('.spinnerTrack,\n.spinnerArc'))
      .toContain('border: var(--dsh-state-dot-stroke) solid currentColor')
    expect(ruleBody('.spinnerTrack')).toContain('inset: var(--dsh-state-dot-inset)')
    expect(ruleBody('.spinnerTrack')).toContain('opacity: 0.25')
  })

  it('turns the whole glyph once per period on a linear transform', () => {
    expect(ruleBody('.spinnerRotor')).toContain('animation: dsh-state-dot-rotate 1.5s linear infinite')
    expect(css).toMatch(/@keyframes dsh-state-dot-rotate \{\s*to \{ transform: rotate\(360deg\); \}/su)
    // The static track never animates, and the glyph's own box carries no
    // animation of its own.
    expect(ruleBody('.spinnerTrack')).not.toContain('animation:')
    expect(ruleBody('.spinner')).not.toContain('animation:')
  })

  it('breathes the arc by rotating one half ring inside each clip window', () => {
    const left = ".spinnerClip[data-side='left'] .spinnerArc"
    const right = ".spinnerClip[data-side='right'] .spinnerArc"
    expect(ruleBody(left)).toContain('animation: dsh-state-dot-breathe-left 1.5s ease-in-out infinite')
    expect(ruleBody(right)).toContain('animation: dsh-state-dot-breathe-right 1.5s ease-in-out infinite')
    // A window shows 135deg of its ring unrotated, so these angles sweep the
    // two windows from 36deg each to 72.5deg each: 72deg to 145deg together.
    expect(css).toMatch(/0%, 100% \{ transform: rotate\(99deg\); \}/su)
    expect(css).toMatch(/50% \{ transform: rotate\(62\.5deg\); \}/su)
    expect(css).toMatch(/0%, 100% \{ transform: rotate\(-99deg\); \}/su)
    expect(css).toMatch(/50% \{ transform: rotate\(-62\.5deg\); \}/su)
  })

  it('animates nothing but transforms, so the compositor advances the loader', () => {
    expect(css).not.toContain('stroke-dasharray')
    expect(css).not.toContain('stroke-dashoffset')
    const animated = keyframeBodies().flatMap(body => body.match(/[\w-]+(?=\s*:)/gu) ?? [])
    expect([...new Set(animated)]).toEqual(['transform'])
    expect(ruleBody('.spinnerRotor')).toContain('will-change: transform')
    expect(css).toMatch(/\.spinnerArc \{\s*top: var\([^}]*will-change: transform/su)
  })

  it('takes every animation\'s phase from the delay the component writes', () => {
    for (const selector of [
      '.spinnerRotor',
      ".spinnerClip[data-side='left'] .spinnerArc",
      ".spinnerClip[data-side='right'] .spinnerArc",
    ]) {
      expect(ruleBody(selector), selector).toContain('animation-delay: var(--dsh-state-dot-phase, 0ms)')
    }
  })

  it('suspends all three animations while the component aligns a fresh run', () => {
    const reset = css.indexOf('.spinner[data-state-dot-restart] .spinnerRotor')
    expect(reset).toBeGreaterThan(css.indexOf('animation: dsh-state-dot-breathe-right'))
    const rule = css.slice(reset, css.indexOf('}', reset) + 1)
    expect(rule).toContain('.spinner[data-state-dot-restart] .spinnerRotor,')
    expect(rule).toMatch(/\.spinner\[data-state-dot-restart\] \.spinnerArc \{\s*animation-name: none;\s*\}/su)
  })

  it('keeps the arc painted and open under forced colors', () => {
    expect(css).toMatch(/\.spinnerArc \{\s*top: var\([^}]*forced-color-adjust: none;[^}]*will-change: transform/su)
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'), css.indexOf('@keyframes', css.indexOf('@media (forced-colors: active)')))
    expect(forced).toMatch(/\[data-side='left'\] \.spinnerArc \{\s*border-color: CanvasText transparent transparent CanvasText;/su)
    expect(forced).toMatch(/\[data-side='right'\] \.spinnerArc \{\s*border-color: CanvasText CanvasText transparent transparent;/su)
  })

  it('leaves placement to a consumer class by keeping the loader\'s own position at zero specificity', () => {
    expect(ruleBody(':where(.spinner)')).toContain('position: relative')
    expect(ruleBody('.spinner')).not.toContain('position:')
  })

  it('stops every layer and keeps a static arc for reduced motion', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toContain('.spinnerRotor,')
    expect(reduced).toContain('animation: none')
    expect(reduced).not.toContain('transform: rotate')
    // Without a running animation the arcs rest at the reduced-motion angles,
    // including the two frames in which a cancelled run is suspended.
    expect(ruleBody(".spinnerClip[data-side='left'] .spinnerArc")).toContain('transform: rotate(81deg)')
    expect(ruleBody(".spinnerClip[data-side='right'] .spinnerArc")).toContain('transform: rotate(-81deg)')
  })
})
