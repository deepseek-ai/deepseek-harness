/**
 * Unified markdown parsing and element-tree expansion (`ctx.im.markdown`):
 * streaming `append` settled prefix, unclosed fence detection, legacy `<markdown>` expansion,
 * directive extraction, phrasing container unwrapping, and reference identity preservation.
 */
import { describe, expect, it } from 'vitest'
import { directive, EXPRESSIVE_DIRECTIVE, h, STREAMABLE_DIRECTIVE, type Element } from '@deepseek-ai/cordis-plugin-im-core'
import { expandMarkdown, markdownApi, parseMarkdown } from '../src/markdown.ts'

/** Recursively assert that no `<markdown>` node remains anywhere in an element tree. */
function assertNoMarkdown(node: Element): void {
  expect(node.type).not.toBe('markdown')
  for (const child of node.children) assertNoMarkdown(child)
}

describe('parseMarkdown', () => {
  it('parses normal GFM markdown and closed fences without unclosedFence metadata', () => {
    const plain = parseMarkdown('Hello **world**')
    expect(plain.unclosedFence).toBeUndefined()
    expect(plain.elements).toHaveLength(1)
    expect(plain.elements[0]?.type).toBe('p')

    const closed = parseMarkdown('```ts\nconst x = 1\n```', { strategy: 'patch', final: false })
    expect(closed.unclosedFence).toBeUndefined()
    expect(closed.elements[0]?.type).toBe('pre')

    const finalUnclosed = parseMarkdown('```ts\nconst x = 1', { strategy: 'patch', final: true })
    expect(finalUnclosed.unclosedFence).toBeUndefined()
    expect(finalUnclosed.elements[0]?.type).toBe('pre')
  })

  it('attaches unclosedFence pointing to the trailing <pre> during non-append streaming', () => {
    const parsed = parseMarkdown('intro\n\n```ts\nconst x = 1', { strategy: 'edit', final: false })
    expect(parsed.elements).toHaveLength(2)
    expect(parsed.unclosedFence).toBeDefined()
    expect(parsed.unclosedFence).toBe(parsed.elements.at(-1))
    expect(parsed.unclosedFence?.type).toBe('pre')
    expect(parsed.unclosedFence?.attrs).toEqual({ lang: 'ts' })
  })

  it('omits unclosedFence when trailingUnclosedFence is nested inside a non-<pre> root element', () => {
    const parsed = parseMarkdown('<details>\n\n```ts\nconst x = 1', { strategy: 'patch', final: false })
    expect(parsed.elements.at(-1)?.type).toBe('details')
    expect(parsed.unclosedFence).toBeUndefined()
  })

  it('parses only the settled prefix under append strategy when final is false', () => {
    const unsettled = parseMarkdown('still typing **bold', { strategy: 'append', final: false })
    expect(unsettled.elements).toEqual([])
    expect(unsettled.unclosedFence).toBeUndefined()

    const partial = parseMarkdown('first paragraph\n\nsecond **unclosed', { strategy: 'append', final: false })
    expect(partial.elements).toHaveLength(1)
    expect(partial.elements[0]?.type).toBe('p')
    expect(partial.unclosedFence).toBeUndefined()

    const complete = parseMarkdown('first paragraph\n\nsecond **closed**', { strategy: 'append', final: true })
    expect(complete.elements).toHaveLength(2)
  })
})

describe('expandMarkdown', () => {
  it('strips root directives and normalizes trees without <markdown> with zero extra expansion', () => {
    const input = h(
      'message',
      directive(STREAMABLE_DIRECTIVE, true),
      directive(EXPRESSIVE_DIRECTIVE, true),
      h('p', h.text('plain')),
    )
    const expanded = expandMarkdown(input)
    assertNoMarkdown(expanded.content)
    expect(expanded.directives).toEqual({ preferStreamableMode: true, preferExpressiveMode: true })
    expect(expanded.content.children).toHaveLength(1)
    expect(expanded.content.children[0]?.type).toBe('p')
    expect(expanded.unclosedFences.size).toBe(0)
  })

  it('preserves seed unclosedFences identity across normalization (with and without existing keys)', () => {
    const parsed = parseMarkdown('```ts\nconst a = 1', { strategy: 'patch', final: false })
    const unclosed = parsed.unclosedFence!
    const keyedPre = h('pre', { lang: 'js', key: 'fence-1' }, h.text('let b = 2'))
    const seed = new Set<Element>([unclosed, keyedPre])

    const expanded = expandMarkdown(
      ['prefix', unclosed, h('blockquote', keyedPre)],
      { strategy: 'patch', final: false },
      seed,
    )
    assertNoMarkdown(expanded.content)
    const rootPre = expanded.content.children.find(el => el.type === 'pre')!
    const quotePre = expanded.content.children.find(el => el.type === 'blockquote')!.children[0]!
    expect(rootPre).toBeDefined()
    expect(rootPre.key).toBeUndefined()
    expect(quotePre.key).toBe('fence-1')
    expect(expanded.unclosedFences.has(rootPre)).toBe(true)
    expect(expanded.unclosedFences.has(quotePre)).toBe(true)
    expect(expanded.unclosedFences.size).toBe(2)
  })

  it('expands legacy <markdown> nodes including trailing unclosed fences, non-trailing blocks, and keyed containers', () => {
    const tree = h(
      'message',
      h('blockquote', { key: 'bq-1' }, h.markdown('```js\nopen')),
      h.markdown('```ts\nstill open'),
    )
    const expanded = expandMarkdown(tree, { strategy: 'edit', final: false })
    assertNoMarkdown(expanded.content)
    // Non-trailing `<markdown>` is expanded with `{ final: true }`, so its unclosed fence is NOT tracked.
    const blockquote = expanded.content.children[0]!
    expect(blockquote.type).toBe('blockquote')
    expect(blockquote.key).toBe('bq-1')
    const firstPre = blockquote.children[0]!
    expect(firstPre.type).toBe('pre')
    expect(expanded.unclosedFences.has(firstPre)).toBe(false)

    // Trailing `<markdown>` uses caller options (`final: false`), so its unclosed `<pre>` IS tracked by identity.
    const trailingPre = expanded.content.children[1]!
    expect(trailingPre.type).toBe('pre')
    expect(expanded.unclosedFences.has(trailingPre)).toBe(true)
    expect(expanded.unclosedFences.size).toBe(1)
  })

  it('preserves pre-seeded seedUnclosedFences across expandNode cloning when <markdown> is also present', () => {
    const seededPre = h('pre', { lang: 'py' }, h.text('def f():'))
    const keyedSeededPre = h('pre', { lang: 'rust', key: 'seed-k' }, h.text('fn main()'))
    const tree = h(
      'message',
      h.markdown('Intro **bold**'),
      seededPre,
      h('blockquote', keyedSeededPre),
      h.markdown('```ts\nconst open = 1'),
    )
    const expanded = expandMarkdown(
      tree,
      { strategy: 'edit', final: false },
      new Set<Element>([seededPre, keyedSeededPre]),
    )
    assertNoMarkdown(expanded.content)
    const clonedSeed = expanded.content.children[1]!
    const clonedKeyedSeed = expanded.content.children[2]!.children[0]!
    const clonedMarkdownPre = expanded.content.children[3]!
    expect(clonedSeed.type).toBe('pre')
    expect(clonedSeed).not.toBe(seededPre)
    expect(clonedSeed.key).toBeUndefined()
    expect(clonedKeyedSeed.type).toBe('pre')
    expect(clonedKeyedSeed.key).toBe('seed-k')
    expect(clonedMarkdownPre.type).toBe('pre')
    expect(expanded.unclosedFences.has(clonedSeed)).toBe(true)
    expect(expanded.unclosedFences.has(clonedKeyedSeed)).toBe(true)
    expect(expanded.unclosedFences.has(clonedMarkdownPre)).toBe(true)
    expect(expanded.unclosedFences.size).toBe(3)
  })

  it('unwraps single <p> inside phrasing containers and preserves <fallback> phrasing context', () => {
    const inline = expandMarkdown(h('message',
      h('p', h.text('Say '), h.markdown('**hi**'), h.markdown('')),
      h('p', h('fallback', h.markdown('*alt*'), h.text('plain'))),
    ))
    assertNoMarkdown(inline.content)
    const firstP = inline.content.children[0]!
    expect(firstP.type).toBe('p')
    expect(firstP.children.map(c => c.type)).toEqual(['text', 'b'])

    const secondP = inline.content.children[1]!
    expect(secondP.type).toBe('p')
    const fb = secondP.children[0]!
    expect(fb.type).toBe('fallback')
    expect(fb.children[0]?.children[0]?.type).toBe('i')
  })

  it('exposes parse and expand through markdownApi', () => {
    const parsed = markdownApi.parse('**ok**')
    expect(parsed.elements[0]?.type).toBe('p')
    const expanded = markdownApi.expand(h.markdown('hello'))
    assertNoMarkdown(expanded.content)
    expect(expanded.content.children[0]?.type).toBe('p')
  })
})
