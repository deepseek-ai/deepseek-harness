/**
 * How many elements one evaluation of each `:has()` rule can visit in a live page.
 *
 * Chromium reports a `:has()` search neither in a style pass's element count nor in its selector statistics:
 * both count the element that carries the rule once, however many elements the search visited.
 */
import type { Page } from 'playwright'

/** One `:has()` argument: the elements that evaluate it, and the path the search takes from each. */
export interface HasSearch {
  /** Selector as the stylesheet states it. */
  rule: string
  /** Selector of the elements on which Chromium evaluates the `:has()`; a superset when the rule has further conditions. */
  anchor: string
  /** Combinators of the relative argument, in order; the first one starts at the anchor. */
  path: Combinator[]
}

type Combinator = ' ' | '>' | '+' | '~'

/** A search with the elements it reaches from its costliest anchor in the page. */
export interface MeasuredSearch extends HasSearch {
  anchors: number
  reach: number
}

interface Compound { start: number; end: number }

/** Index after the bracket that closes the one at `open`; skips escapes and quoted strings. */
function closing(text: string, open: number): number {
  let depth = 0
  let quote = ''
  for (let i = open; i < text.length; i++) {
    const char = text[i]!
    if (char === '\\') i++
    else if (quote !== '') { if (char === quote) quote = '' }
    else if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[') depth++
    else if ((char === ')' || char === ']') && --depth === 0) return i + 1
  }
  throw new Error(`unbalanced selector: ${text}`)
}

/** Split a serialized selector list, whose separators CSSOM writes as `, `, at its top level. */
function list(text: string): string[] {
  const parts: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    if (char === '\\') i++
    else if (char === '(' || char === '[') i = closing(text, i) - 1
    else if (char === ',') { parts.push(text.slice(start, i).trim()); start = i + 1 }
  }
  return [...parts, text.slice(start).trim()]
}

/** Compounds and the combinators between them; a relative selector's leading combinator comes first. */
function split(selector: string): { compounds: Compound[]; combinators: Combinator[] } {
  const compounds: Compound[] = []
  const combinators: Combinator[] = []
  let start = -1
  for (let i = 0; i <= selector.length; i++) {
    const char = selector[i]
    if (char === undefined || char === ' ' || char === '>' || char === '+' || char === '~') {
      if (start !== -1) compounds.push({ start, end: i })
      start = -1
      if (char === undefined) break
      // CSSOM writes a combinator as ` > `, and the descendant combinator as one space.
      const run = /^[ >+~]+/.exec(selector.slice(i))![0]
      combinators.push((run.trim() || ' ') as Combinator)
      i += run.length - 1
      continue
    }
    if (start === -1) start = i
    if (char === '\\') i++
    else if (char === '(' || char === '[') i = closing(selector, i) - 1
  }
  return { compounds, combinators }
}

/** Searches of one complex selector, each with whether its anchor is the selector's subject. */
function searchesOf(selector: string): { anchor: string; path: Combinator[]; subject: boolean }[] {
  const { compounds } = split(selector)
  const found: { anchor: string; path: Combinator[]; subject: boolean }[] = []
  for (const [index, { start, end }] of compounds.entries()) {
    const compound = selector.slice(start, end)
    const pseudos = [...compound.matchAll(/:(has|is|where|not|matches|any|nth-child|nth-last-child)\(/g)]
      .map(match => ({ name: match[1]!, open: match.index + match[0].length - 1, start: match.index }))
      .map(pseudo => ({ ...pseudo, end: closing(compound, pseudo.open) }))
    const outer = pseudos.filter(pseudo => !pseudos.some(other => other.start < pseudo.start && pseudo.end <= other.end))
    const withoutHas = outer.filter(pseudo => pseudo.name === 'has').reduceRight((text, pseudo) => text.slice(0, pseudo.start) + text.slice(pseudo.end), compound)
    const prefix = selector.slice(0, start)
    const subject = index === compounds.length - 1
    for (const pseudo of outer) {
      const args = list(compound.slice(pseudo.open + 1, pseudo.end - 1))
      for (const arg of args) {
        if (pseudo.name === 'has') {
          const { compounds: steps, combinators } = split(arg)
          found.push({ anchor: prefix + (withoutHas || '*'), path: combinators.length < steps.length ? [' ', ...combinators] : combinators, subject })
        } else if (arg.includes(':has(')) {
          const rest = compound.slice(0, pseudo.start) + compound.slice(pseudo.end)
          for (const inner of searchesOf(arg.replace(/^.* of /, ''))) {
            // An anchor that is not the argument's own subject is one of the element's relatives, whatever the rest of the rule says.
            const own = inner.subject && !pseudo.name.startsWith('nth')
            const element = /^[a-z*]/i.test(rest) ? rest : `*${rest}`
            found.push({ anchor: own ? `${prefix}${element}:is(${inner.anchor})` : inner.anchor, path: inner.path, subject: own && subject })
          }
        }
      }
    }
  }
  return found
}

/**
 * Find every `:has()` in a serialized selector list.
 * @param selectorText - `CSSStyleRule.selectorText`.
 * @returns one entry per relative argument.
 */
export function hasSearches(selectorText: string): HasSearch[] {
  return list(selectorText).filter(rule => rule.includes(':has('))
    .flatMap(rule => searchesOf(rule).map(({ anchor, path }) => ({ rule, anchor, path })))
}

/**
 * Measure every `:has()` rule that applies to the page now.
 * @param page - page whose stylesheets and elements are read.
 * @returns the rules that have at least one anchor, the widest search first.
 */
export async function measureHasSearches(page: Page): Promise<MeasuredSearch[]> {
  const rules = await page.evaluate(() => {
    const selectors = new Set<string>()
    const visit = (list: CSSRuleList): void => {
      for (const rule of list) {
        if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue
        if (rule instanceof CSSStyleRule && rule.selectorText.includes(':has(')) selectors.add(rule.selectorText)
        if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules)
      }
    }
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) visit(sheet.cssRules)
    return [...selectors]
  })
  const searches = rules.flatMap(hasSearches)
  const measured = await page.evaluate(list => list.map(({ anchor, path }) => {
    // Pseudo-elements have no elements of their own; their originating element carries the search.
    const anchors = document.querySelectorAll(anchor.replace(/::[\w-]+(\([^)]*\))?/g, ''))
    const later = (element: Element, all: boolean): Element[] => {
      const out: Element[] = []
      for (let next = element.nextElementSibling; next !== null; next = all ? next.nextElementSibling : null) out.push(next)
      return out
    }
    let reach = 0
    for (const start of anchors) {
      let visited = 0
      let level: Element[] = [start]
      for (const step of path) {
        if (step === ' ') {
          visited += level.reduce((total, element) => total + element.getElementsByTagName('*').length, 0)
          break
        }
        level = level.flatMap(element => step === '>' ? [...element.children] : later(element, step === '~'))
        visited += level.length
      }
      reach = Math.max(reach, visited)
    }
    return { anchors: anchors.length, reach }
  }), searches)
  return searches.map((search, index) => ({ ...search, ...measured[index]! }))
    .filter(search => search.anchors > 0).sort((a, b) => b.reach - a.reach)
}
