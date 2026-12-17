/**
 * Real platform-limit overflow fitting (`fit.ts`): structural trimming across Satori element types,
 * envelope/directive/tail preservation, offline verification via `bot.render()`, and graceful fallback.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import {
  h, normalize, PlatformError, StreamLimitError, toText, type ContentDirectives, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'
import { createTextMode, mountFakeAdapter } from '@deepseek-ai/cordis-plugin-im-core/src/testing.ts'
import { applyDirectives, fitElementTree, isUnpublishedLimitError, TRUNCATION_NOTICE } from '../src/fit.ts'

const contexts: Context[] = []
const TARGET: Target = { chat: { id: 'chat', type: 'group' } }
const NO_DIRECTIVES: ContentDirectives = { preferStreamableMode: false, preferExpressiveMode: false }

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** Mount a FakeAdapter whose single text mode enforces a real `mode.check()` character limit. */
async function mountLimitedBot(maxChars: number) {
  const base = createTextMode()
  const mode = {
    ...base,
    check(draft: string) {
      if (Array.from(draft).length > maxChars) {
        return [{
          kind: 'size' as const,
          limit: maxChars,
          actual: Array.from(draft).length,
          message: `text exceeds ${maxChars} chars`,
        }]
      }
      return []
    },
  }
  const mounted = await mountFakeAdapter({ modes: { text: mode }, selfId: 'bot-user' })
  contexts.push(mounted.ctx)
  return mounted.bot
}

describe('isUnpublishedLimitError & applyDirectives', () => {
  it('matches only unpublished PlatformError(limit) and StreamLimitError', () => {
    expect(isUnpublishedLimitError(new PlatformError('limit', 'too big', { published: 'no' }))).toBe(true)
    expect(isUnpublishedLimitError(new StreamLimitError({ kind: 'size', message: 'too big' }))).toBe(true)
    expect(isUnpublishedLimitError(new PlatformError('limit', 'maybe sent', { published: 'unknown' }))).toBe(false)
    expect(isUnpublishedLimitError(new PlatformError('permission', 'denied', { published: 'no' }))).toBe(false)
    expect(isUnpublishedLimitError(new Error('plain'))).toBe(false)
  })

  it('re-applies active directives and leaves content untouched when none are set', () => {
    const msg = normalize(h('p', 'hi'))
    expect(applyDirectives(msg, NO_DIRECTIVES)).toBe(msg)
    const both = applyDirectives(msg, { preferStreamableMode: true, preferExpressiveMode: true })
    expect(JSON.stringify(both)).toContain('prefer-streamable-mode')
    expect(JSON.stringify(both)).toContain('prefer-expressive-mode')
  })
})

describe('fitElementTree', () => {
  it('preserves envelope (<quote>, <title>), directives, trailing <small> footer, and interactive controls while trimming body', async () => {
    const bot = await mountLimitedBot(120)
    const content = normalize(h(
      'message',
      h('quote', { id: 'm1' }),
      h('title', h.text('Report')),
      h('p', { key: 'p-1' }, h.text('🎉'.repeat(120))),
      h('pre', { lang: 'ts' }, h.text('const x = 1\n'.repeat(20))),
      h('small', h.text('footer')),
      h('button-group', h('button', { type: 'action', id: 'ok' }, 'OK')),
    ))
    const directives: ContentDirectives = { preferStreamableMode: false, preferExpressiveMode: true }

    const fitted = await fitElementTree(bot, TARGET, content, directives)
    // Guaranteed to pass offline render check with directives applied.
    await expect(bot.render(TARGET, applyDirectives(fitted, directives))).resolves.toBeDefined()
    expect(fitted.children[0]).toMatchObject({ type: 'quote', attrs: { id: 'm1' } })
    expect(fitted.children[1]).toMatchObject({ type: 'title' })
    const text = toText(fitted)
    expect(text).toContain(TRUNCATION_NOTICE)
    expect(text).toContain('footer')
    expect(fitted.children.some(el => el.type === 'button-group')).toBe(true)
    // No broken surrogate pairs anywhere in the fitted text.
    expect(text.isWellFormed()).toBe(true)
  })

  it('structurally trims lists, blockquotes, tables, fallbacks, atomic containers, and empty leaf nodes', async () => {
    const bot = await mountLimitedBot(95)
    const content = normalize(h(
      'message',
      h('p', h.text('head')),
      h('hr'),
      h('ul', h('li', h('p', h.text('item one'))), h('li', h('p', h.text('item two long')))),
      h('blockquote', h('p', h.text('quoted'))),
      h('table',
        h('tr', h('th', h('p', h.text('A'))), h('th', h('p', h.text('B')))),
        h('tr', h('td', h('p', h.text('1'))), h('td', h('p', h.text('2')))),
        h('tr', h('td', h('p', h.text('row-3-overflow-'.repeat(10)))), h('td', h('p', h.text('x')))),
      ),
      h('button-group', h('button', { type: 'action', id: 'mid' }, 'Middle')),
      h('fallback', h('p', h.text('primary long text '.repeat(10))), h('p', h.text('secondary'))),
      h('p', h.text('tail body '.repeat(20))),
    ))

    const fitted = await fitElementTree(bot, TARGET, content, NO_DIRECTIVES)
    await expect(bot.render(TARGET, fitted)).resolves.toBeDefined()
    expect(toText(fitted)).toContain(TRUNCATION_NOTICE)
    expect(toText(fitted)).toContain('head')

    // Also test a tree whose body begins with a table, fallback, and atomic button-group so drop/keep paths execute.
    const tableOnly = normalize(h(
      'message',
      h('table', h('tr', h('td', h('p', h.text('X'.repeat(200)))))),
    ))
    const fittedTable = await fitElementTree(bot, TARGET, tableOnly, NO_DIRECTIVES)
    await expect(bot.render(TARGET, fittedTable)).resolves.toBeDefined()
    expect(fittedTable.children.some(c => c.type === 'table')).toBe(false)

    const fallbackBody = normalize(h(
      'message',
      h('fallback', h('p', h.text('A'.repeat(200))), h('p', h.text('B'.repeat(200)))),
    ))
    const fittedFallback = await fitElementTree(bot, TARGET, fallbackBody, NO_DIRECTIVES)
    await expect(bot.render(TARGET, fittedFallback)).resolves.toBeDefined()
    expect(fittedFallback.children.some(c => c.type === 'fallback')).toBe(true)

    // Fallback whose second case is tiny while first case is huge exercises both case-drop and minRemaining tracking.
    const asymmetricFallback = normalize(h(
      'message',
      h('button-group', h('button', { type: 'action', id: 'b1' }, 'Go')),
      h('fallback', h('p', h.text('short')), h('p', h.text('Z'.repeat(200)))),
      h('p', h.text('W'.repeat(200))),
    ))
    const fittedAsym = await fitElementTree(bot, TARGET, asymmetricFallback, NO_DIRECTIVES)
    await expect(bot.render(TARGET, fittedAsym)).resolves.toBeDefined()
    expect(toText(fittedAsym)).toContain(TRUNCATION_NOTICE)

    // Fallback with an atomic child that drops to empty under tight budget exercises empty-case and empty-container drops.
    const tightBot = await mountLimitedBot(28)
    const atomicFallback = normalize(h(
      'message',
      h('fallback', h('button-group', h('button', { type: 'action', id: 'x' }, 'TooLongButton'))),
      h('blockquote', h('button-group', h('button', { type: 'action', id: 'y' }, 'TooLongBlockquoteButton'))),
      h('p', h.text('tail '.repeat(20))),
    ))
    const fittedAtomicFb = await fitElementTree(tightBot, TARGET, atomicFallback, NO_DIRECTIVES)
    await expect(tightBot.render(TARGET, fittedAtomicFb)).resolves.toBeDefined()
    expect(fittedAtomicFb.children.some(c => c.type === 'fallback')).toBe(false)
    expect(fittedAtomicFb.children.some(c => c.type === 'blockquote')).toBe(false)
  })

  it('trims <small>-only messages as body, drops tail when tail alone exceeds limits, and handles empty body', async () => {
    const bot = await mountLimitedBot(40)
    const smallOnly = normalize(h(
      'message',
      h('small', h.text('S'.repeat(100))),
      h('button-group', h('button', { type: 'action', id: 'b' }, 'OK')),
    ))
    const fittedSmall = await fitElementTree(bot, TARGET, smallOnly, NO_DIRECTIVES)
    await expect(bot.render(TARGET, fittedSmall)).resolves.toBeDefined()
    expect(toText(fittedSmall)).toContain(TRUNCATION_NOTICE)

    // Tail alone exceeds 40 chars so tail is dropped while body still fits.
    const hugeTail = normalize(h(
      'message',
      h('p', h.text('short body')),
      h('small', h.text('T'.repeat(100))),
    ))
    const fittedNoTail = await fitElementTree(bot, TARGET, hugeTail, NO_DIRECTIVES)
    await expect(bot.render(TARGET, fittedNoTail)).resolves.toBeDefined()
    expect(toText(fittedNoTail)).toContain('short body')
    expect(toText(fittedNoTail)).not.toContain('TTTT')

    // Message with only envelope + interactive tail (empty body) returns envelope + notice + tail.
    const controlOnly = normalize(h(
      'message',
      h('title', h.text('T')),
      h('button-group', h('button', { type: 'action', id: 'b' }, 'Go')),
    ))
    const fittedControlOnly = await fitElementTree(bot, TARGET, controlOnly, NO_DIRECTIVES)
    await expect(bot.render(TARGET, fittedControlOnly)).resolves.toBeDefined()
    expect(fittedControlOnly.children.some(c => c.type === 'button-group')).toBe(true)
  })

  it('shrinks conservatively by half when offline bot.render() accepts full content (server-side limit)', async () => {
    const bot = await mountLimitedBot(10_000)
    const content = normalize(h('message', h('p', h.text('X'.repeat(100)))))
    const fitted = await fitElementTree(bot, TARGET, content, NO_DIRECTIVES)
    const text = toText(fitted)
    expect(text).toContain('X'.repeat(50))
    expect(text).not.toContain('X'.repeat(51))
    expect(text).toContain(TRUNCATION_NOTICE)
  })

  it('falls back gracefully to envelope + truncation notice when even minimal body exceeds limits', async () => {
    const bot = await mountLimitedBot(5)
    const content = normalize(h('message', h('quote', { id: 'm1' }), h('title', h.text('Title')), h('p', h.text('body'))))
    const fitted = await fitElementTree(bot, TARGET, content, NO_DIRECTIVES)
    expect(fitted.children.map(c => c.type)).toEqual(['quote', 'title', 'small'])
    expect(toText(fitted)).toContain(TRUNCATION_NOTICE)
  })

  it('rethrows non-limit errors from bot.render()', async () => {
    const bot = await mountLimitedBot(50)
    vi.spyOn(bot, 'render').mockRejectedValueOnce(new Error('unexpected render failure'))
    await expect(fitElementTree(bot, TARGET, normalize(h('p', 'x')), NO_DIRECTIVES))
      .rejects.toThrow('unexpected render failure')
  })
})
