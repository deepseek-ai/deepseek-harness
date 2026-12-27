/** Right sidebar slide and reveal-flash style contracts. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/shell/SidebarRight.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
const host = String.raw`:global\(\[data-dockkit-host='dock'\]\)`

describe('SidebarRight.module.css', () => {
  it('keeps the single-pane slide at 100% and moves split panes by the full panel width', () => {
    const distance = String.raw`--dsh-sidebar-width:\s*var\(--dsh-sidebar-right-panel-width\);`
    expect(css).toMatch(/@property --dsh-sidebar-right-panel-width\s*\{\s*syntax: '<length>';\s*inherits: false;\s*initial-value: 0px;/)
    expect(css).toMatch(/\.panel\s*\{[^{}]*\bwidth: var\(--dsh-sidebar-right-panel-width\);/)
    expect(css).toMatch(/\.panel\s*\{[^{}]*--dsh-sidebar-width: 100%;/)
    const split = String.raw`\.panel\[data-sidebar-right-split\]`
    expect(css).toMatch(new RegExp(String.raw`${split}:not\(\[data-sidebar-right-open\]\)\s*\{\s*${distance}\s*}`))
    // Reduced motion need not produce a transitionend to clear the opening marker.
    expect(css).toMatch(new RegExp(String.raw`@media \(prefers-reduced-motion: no-preference\)\s*\{\s*`
      + String.raw`${split}\[data-sidebar-right-opening\]\s*\{\s*${distance}\s*}\s*}`))
    expect(css.match(/--dsh-sidebar-width:\s*var\(/g)).toHaveLength(2)
    expect(css).toMatch(new RegExp(String.raw`\.panel \[data-dockkit-content\],\s*`
      + String.raw`\.panel \[data-dockkit-empty\] > \[data-dockkit-pane\]\s*\{\s*--dsh-sidebar-width: initial;`))
  })

  it('starts docked items mounted by an opening at the closed position', () => {
    expect(css).toMatch(new RegExp(String.raw`@starting-style\s*\{\s*\.panel\[data-sidebar-right-opening\] ${host},[^{}]*\{`
      + String.raw`\s*transform: translateX\(var\(--dsh-sidebar-width\)\);\s*}\s*}`))
  })

  it('removes the open slide as well as the close slide for reduced motion', () => {
    expect(css).toMatch(new RegExp(String.raw`@media \(prefers-reduced-motion: reduce\)\s*\{[^{}]*`
      + String.raw`\.panel\[data-sidebar-right-open\] ${host}[^{}]*\{\s*transition: none;\s*}`))
  })

  it('draws the reveal glow inside a docked pane above sticky code banners, and outside a floating panel over its own shadow', () => {
    const pane = String.raw`\.panel :global\(\[data-dockkit-pane\]\[data-sidebar-right-flash\]\)`
    const float = String.raw`\.panel :global\(\[data-dockkit-float\]\[data-sidebar-right-flash\]\)`
    const layer = new RegExp(String.raw`${pane}::after\s*\{([^{}]*)}`).exec(css)?.[1] ?? ''
    expect(layer).toMatch(/content: '';\s*position: absolute;\s*inset: 0;\s*z-index: 7;\s*pointer-events: none;/)
    expect(layer).toMatch(/--sidebar-right-flash-from:\s*inset /)
    expect(css).toMatch(new RegExp(String.raw`${pane}\s*\{\s*position: relative;\s*}`))
    const panel = new RegExp(String.raw`${float}\s*\{(\s*--sidebar-right-flash-from[^{}]*)}`).exec(css)?.[1] ?? ''
    expect(panel).toMatch(/--sidebar-right-flash-from:\s*var\(--dsw-elevation-prominent\),/)
    expect(panel).toMatch(/--sidebar-right-flash-to:\s*var\(--dsw-elevation-prominent\),/)
  })
})
