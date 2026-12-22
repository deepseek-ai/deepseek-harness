/**
 * Shell base styles stay independent from the dynamically loaded theme bundle,
 * and the shell sheet is where the darwin window drag surface is declared.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { INTERACTIVE_SELECTOR } from '../src/window-drag/regions.ts'

const THEME_PACKAGE = '@deepseek-ai/dsh-client-ui-theme'
const baseCss = readFileSync(fileURLToPath(new URL('../src/base.css', import.meta.url)), 'utf8')

/**
 * Import specifiers of the sheet, in source order. Quote style and surrounding
 * whitespace are intentionally irrelevant; duplicate imports remain visible.
 * @param css - stylesheet text.
 * @returns import specifiers in declaration order.
 */
function importOrder(css: string): string[] {
  return [...css.matchAll(/@import\s+['"]([^'"]+)['"]/g)].map(([, specifier = '']) => specifier)
}

const imports = importOrder(baseCss)
const normalizedCss = baseCss
  .replaceAll(/\/\*[\s\S]*?\*\//g, '')
  .replaceAll(/\s+/g, ' ')
const literalContentSelectors = [
  'code',
  'pre',
  '[data-diff]',
  '[data-read]',
  '[data-search]',
  '[data-terminal]',
]

describe('web shell base.css', () => {
  it('leaves theme styles to the dynamic ui-theme client entry', () => {
    expect(imports).toEqual([])
    expect(baseCss).not.toContain(THEME_PACKAGE)
  })

  it('keeps the document from scrolling or chaining overscroll', () => {
    expect(normalizedCss).toContain('html, body { overflow: hidden; overscroll-behavior: none; }')
  })

  it('resets inherited regions on elements while preserving pseudo-element regions', () => {
    expect(normalizedCss).toContain(
      ":where(html[data-platform='darwin'] *) { -webkit-app-region: initial; }",
    )
    expect(normalizedCss).not.toMatch(/[^{}]*::[^{}]*\{[^{}]*app-region:\s*initial\b/)
  })

  it('limits interactive subtraction to controls inside marked chrome rows', () => {
    // One source for the selector: the model constant. The darwin rule must
    // declare the same list, so a new interactive role is added in one place
    // and a drift between the sheet and the composition model fails here.
    const scope = "html[data-platform='darwin'] :where([data-window-drag], [data-window-drag-controls])"
    const rule = /:is\(([^)]*)\):where\(:not\(\[data-window-drag-exclude\] \*\)\)\s*\{[^}]*app-region:\s*no-drag/
      .exec(normalizedCss.split(scope)[1] ?? '')
    expect(rule, 'base.css declares no darwin interactive no-drag rule').not.toBeNull()
    const declared = rule![1]!.split(',').map(part => part.trim()).join(', ')
    expect(declared).toBe(INTERACTIVE_SELECTOR)
  })

  it('declares the darwin drag surface through the mark chrome rows set', () => {
    // One rule for the whole surface: a chrome row marks itself
    // `data-window-drag`, so its own box is the draggable geometry and no sheet
    // has to declare drag per row. The ui-theme app-region gate holds the other
    // half — that this is the only darwin drag rule in the package tree.
    expect(normalizedCss).toContain(
      "html[data-platform='darwin'] [data-window-drag] { -webkit-app-region: drag; }",
    )
  })

  it('keeps the one-frame recall mark out of the drag surface while it is set', () => {
    // The shell's drag watcher sets the recall mark while a marked row's box is
    // moving (electron#32341 recollects the window's drag rects only on a
    // computed-value change). The box it subtracts is the body's own, and the row
    // marks inside it still win in document order, so the pulse changes what
    // Electron collects without changing the composed surface.
    expect(normalizedCss).toContain(
      "html[data-platform='darwin'] [data-window-drag-recall] { -webkit-app-region: no-drag; }",
    )
  })

  it('auto-spaces prose while preserving literal content', () => {
    expect(baseCss).toMatch(/body\s*\{[^}]*text-autospace:\s*normal;/)
    expect(normalizedCss).toContain(
      `${literalContentSelectors.join(', ')} { text-autospace: no-autospace; }`,
    )
  })
})
