/** Shared radius choices cover controls and cards; small drawing details retain their geometry. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { packageStylesheets, parseRules, varReferences } from './stylesheet-scan.ts'

const base = readFileSync(fileURLToPath(new URL('../src/styles/base.css', import.meta.url)), 'utf8')
const tokens = new Set(parseRules(base).flatMap(rule => rule.declarations)
  .filter(([name]) => name.startsWith('--dsw-radius-')).map(([name]) => name))

/**
 * A local ordinary radius multiplied by the engine corner scale that
 * corner-shape.css raises on engines rendering superellipse(1.5).
 */
const SCALED_LITERAL = String.raw`\bcalc\(\s*\d+(?:\.\d+)?px\s*\*\s*var\(--dsw-corner-radius-scale(?:\s*,\s*1)?\)\s*\)`

/**
 * Whether a declaration sets a corner radius on a control surface.
 * @param property - CSS property name.
 * @returns true for border-radius longhands/shorthands and local radius aliases.
 */
function isRadiusProperty(property: string): boolean {
  return /^border(?:-[\w-]+)?-radius$/.test(property) || /^--dsl-.*radius$/.test(property)
}

/**
 * Find finite component radii that bypass the theme or reference an absent radius token.
 * @param css - Component stylesheet text.
 * @returns Selector and declaration pairs that need a shared token.
 */
function unscaledRadii(css: string): string[] {
  return parseRules(css).flatMap(rule => rule.declarations
    .filter(([property]) => isRadiusProperty(property))
    .filter(([, value]) => [...value.matchAll(/\b(\d+(?:\.\d+)?)px\b/g)]
      .some(([, number]) => Number(number) > 4 && Number(number) < 99)
      || varReferences(value).some(name => name.startsWith('--dsw-radius-') && !tokens.has(name)))
    .map(([property, value]) => `${rule.selectors.join(', ')}: ${property}: ${value}`))
}

/**
 * Find finite local radii that bypass the corner scale. A radius token is
 * already scaled by its definition; a literal radius must multiply each pixel
 * component by the scale variable so engines with corner-shape enlarge it to
 * the same visible ordinary corner. Rules opting out with corner-shape: round
 * keep their circular geometry unchanged, and drawing details of 3px or less
 * keep raw pixels because the two curves are indistinguishable at that size.
 * @param css - stylesheet text.
 * @returns offending declarations in source order.
 */
function unscaledLiteralRadii(css: string): string[] {
  return parseRules(css).flatMap((rule) => {
    if (rule.declarations.some(([property, value]) => property === 'corner-shape' && value === 'round')) return []
    return rule.declarations
      .filter(([property]) => isRadiusProperty(property))
      .filter(([, value]) => {
        if (varReferences(value).some(name => name.startsWith('--dsw-radius-'))) return false
        const residual = value.replace(new RegExp(SCALED_LITERAL, 'g'), ' ')
        return [...residual.matchAll(/\b(\d+(?:\.\d+)?)px\b/g)]
          .some(([, number]) => Number(number) > 3 && Number(number) < 99)
      })
      .map(([property, value]) => `${rule.selectors.join(', ')}: ${property}: ${value}`)
  })
}

const cornerShape = readFileSync(fileURLToPath(new URL('../src/styles/corner-shape.css', import.meta.url)), 'utf8')
/** Ordinary radius of each token, read from its `calc(Npx * scale)` definition. */
const tokenRadii = new Map(parseRules(base).flatMap(rule => rule.declarations)
  .flatMap(([name, value]): [string, number][] => {
    const match = /^calc\(\s*(\d+(?:\.\d+)?)px\s*\*/.exec(value)
    return name.startsWith('--dsw-radius-') && match ? [[name, Number(match[1])]] : []
  }))
/** The corner scale engines with superellipse support apply. */
const supportedScale = Number(parseRules(cornerShape).flatMap(rule => rule.declarations)
  .find(([name]) => name === '--dsw-corner-radius-scale')?.[1])

/**
 * Read the radius a superellipse engine draws for a border-radius value.
 * Tokens and scaled literals multiply their ordinary radius by the supported
 * scale; a raw pixel radius is drawn as written.
 * @param radius - a border-radius declaration value.
 * @returns the drawn radius in px, or undefined for other values.
 */
function drawnRadius(radius: string): number | undefined {
  const token = /^var\((--dsw-radius-[a-z]+)\)$/.exec(radius)
  if (token) {
    const ordinary = tokenRadii.get(token[1]!)
    return ordinary === undefined ? undefined : ordinary * supportedScale
  }
  const raw = /^(\d+(?:\.\d+)?)px$/.exec(radius)
  if (raw) return Number(raw[1])
  if (!new RegExp(`^${SCALED_LITERAL}$`).test(radius)) return undefined
  return Number(/(\d+(?:\.\d+)?)px/.exec(radius)![1]) * supportedScale
}

/**
 * Find finite radii that reach half the declared height under the superellipse
 * corner scale. Such a corner is clamped into a full-round end, which a
 * superellipse draws as a squared capsule; a capsule or circle writes `999px`
 * with `corner-shape: round` instead.
 * @param css - stylesheet text.
 * @returns offending declarations in source order.
 */
function superellipseCapsules(css: string): string[] {
  return parseRules(css).flatMap((rule) => {
    const declarations = new Map(rule.declarations)
    if (declarations.get('corner-shape') === 'round') return []
    const height = /^(\d+(?:\.\d+)?)px$/.exec(declarations.get('height') ?? declarations.get('block-size') ?? '')
    const radius = declarations.get('border-radius')
    if (!height || radius === undefined) return []
    const drawn = drawnRadius(radius)
    if (drawn === undefined || drawn < Number(height[1]) / 2) return []
    return [`${rule.selectors.join(', ')}: border-radius: ${radius}`]
  })
}

/**
 * Rules whose radius inherits from the parent without its corner shape.
 * corner-shape does not inherit by default, so such a rule draws the parent's
 * radius with the universal superellipse even when the parent is round.
 * @param css - stylesheet text.
 * @returns offending declarations in source order.
 */
function inheritedRadiiWithoutShape(css: string): string[] {
  return parseRules(css).flatMap((rule) => {
    const declarations = new Map(rule.declarations)
    if (declarations.get('corner-shape') === 'inherit') return []
    return rule.declarations
      .filter(([property, value]) => isRadiusProperty(property) && value === 'inherit')
      .map(([property]) => `${rule.selectors.join(', ')}: ${property}: inherit`)
  })
}

describe('component radius scale', () => {
  it('rejects local radii and misspelled tokens while accepting drawing details and full-round shapes', () => {
    expect(unscaledRadii('.button { border-radius: 14px; }')).toHaveLength(1)
    expect(unscaledRadii('.card { border-top-left-radius: 18px; }')).toHaveLength(1)
    expect(unscaledRadii('.card { --dsl-code-block-border-radius: 12px; }')).toHaveLength(1)
    expect(unscaledRadii('.card { border-radius: var(--dsw-radius-missing); }')).toHaveLength(1)
    expect(unscaledRadii('.card { border-radius: var(--dsw-radius-xl); }')).toEqual([])
    expect(unscaledRadii('.dot { border-radius: 2px; } .circle { border-radius: 50%; } .pill { border-radius: 999px; }')).toEqual([])
  })

  it('rejects raw finite literal radii while accepting scaled literals and token expressions', () => {
    expect(unscaledLiteralRadii('.button { border-radius: 14px; }')).toHaveLength(1)
    expect(unscaledLiteralRadii('.chip { border-radius: 4px; }')).toHaveLength(1)
    expect(unscaledLiteralRadii('.dot { border-radius: 3px; } .bar { border-radius: 1px 1px 0 0; }')).toEqual([])
    expect(unscaledLiteralRadii('.card { --dsl-code-block-border-radius: 12px; }')).toHaveLength(1)
    expect(unscaledLiteralRadii('.button { border-radius: calc(14px * var(--dsw-corner-radius-scale, 1)); }')).toEqual([])
    expect(unscaledLiteralRadii('.button { border-radius: calc(14px * var(--dsw-corner-radius-scale)); }')).toEqual([])
    expect(unscaledLiteralRadii('.row { border-radius: var(--dsw-radius-md); }')).toEqual([])
    expect(unscaledLiteralRadii('.panel { border-radius: calc(var(--dsw-radius-panel) - 4px); }')).toEqual([])
    expect(unscaledLiteralRadii('.pill { border-radius: 999px; corner-shape: round; }')).toEqual([])
    expect(unscaledLiteralRadii('.chip { border-radius: 12px; corner-shape: round; }')).toEqual([])
  })

  it('scales every finite literal radius in package stylesheets', () => {
    const unscaled = packageStylesheets().flatMap(file =>
      unscaledLiteralRadii(readFileSync(file, 'utf8')).map(declaration => `${file} ${declaration}`))
    expect(unscaled).toEqual([])
  })

  it('rejects scaled radii that clamp into a superellipse capsule', () => {
    expect(supportedScale).toBeCloseTo(1 / 0.72, 3)
    expect(superellipseCapsules('.dot { width: 2px; height: 2px; border-radius: calc(1px * var(--dsw-corner-radius-scale, 1)); }')).toHaveLength(1)
    expect(superellipseCapsules('.close { height: 28px; border-radius: calc(20px * var(--dsw-corner-radius-scale, 1)); }')).toHaveLength(1)
    expect(superellipseCapsules('.chip { height: 16px; border-radius: var(--dsw-radius-sm); }')).toHaveLength(1)
    expect(superellipseCapsules('.track { height: 2px; border-radius: 1px; }')).toHaveLength(1)
    expect(superellipseCapsules('.dot { width: 2px; height: 2px; border-radius: 1px; }')).toHaveLength(1)
    expect(superellipseCapsules('.row { height: 24px; border-radius: 1px; }')).toEqual([])
    expect(superellipseCapsules('.track { height: 2px; border-radius: 1px; corner-shape: round; }')).toEqual([])
    expect(superellipseCapsules('.button { height: 32px; border-radius: var(--dsw-radius-md); }')).toEqual([])
    expect(superellipseCapsules('.dot { height: 2px; border-radius: 999px; corner-shape: round; }')).toEqual([])
    expect(superellipseCapsules('.card { min-height: 2px; border-radius: var(--dsw-radius-lg); }')).toEqual([])
  })

  it('draws every capsule in package stylesheets with circular ends', () => {
    const capsules = packageStylesheets().flatMap(file =>
      superellipseCapsules(readFileSync(file, 'utf8')).map(declaration => `${file} ${declaration}`))
    expect(capsules).toEqual([])
  })

  it('rejects an inherited radius that leaves the corner shape uninherited', () => {
    expect(inheritedRadiiWithoutShape('.fill { border-radius: inherit; }')).toHaveLength(1)
    expect(inheritedRadiiWithoutShape('.head { border-top-left-radius: inherit; }')).toHaveLength(1)
    expect(inheritedRadiiWithoutShape('.fill { border-radius: inherit; corner-shape: inherit; }')).toEqual([])
    expect(inheritedRadiiWithoutShape('.fill{border-radius:inherit;corner-shape:inherit}')).toEqual([])
  })

  it('inherits the corner shape with every inherited radius in package stylesheets', () => {
    const mismatched = packageStylesheets().flatMap(file =>
      inheritedRadiiWithoutShape(readFileSync(file, 'utf8')).map(declaration => `${file} ${declaration}`))
    expect(mismatched).toEqual([])
  })

  it('keeps client component radii on the shared scale with exact package-owned exceptions', () => {
    const exceptions = JSON.parse(readFileSync(new URL('./expected/radius-exceptions.expected.json', import.meta.url), 'utf8')) as Record<string, string[]>
    const failures = Object.fromEntries(packageStylesheets()
      .filter(file => file.includes('/packages/client/') && file.includes('/src/') && !file.includes('/src/styles/'))
      .map((file): [string, string[]] => {
        const radii = unscaledRadii(readFileSync(file, 'utf8'))
        return [file.slice(file.indexOf('/packages/client/') + '/packages/client/'.length), radii]
      }).filter(([, radii]) => radii.length > 0))
    expect(failures).toEqual(exceptions)
  })
})
