/** Required browser limits on how many elements everyday operations restyle beside a long transcript. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold } from '../../apps/web/tests/scaffold.ts'
import { newEnglishPage, sessionPanelToggle } from '../../apps/web/tests/support.ts'
import { hasSearches, measureHasSearches, type MeasuredSearch } from './has-searches.ts'
import { DroppedTraceEvents, elementIds, summarizeRestyles, traceRestyles, type RestyleSummary, type TraceEvent } from './restyle-trace.ts'
import { DONE, HISTORY_TURNS, LIST_SESSION_IDS, PACE_MS, SESSION_ID, syntheticHistory, syntheticReply } from './synthetic-history.ts'

const VIEWPORT = { width: 1680, height: 1000 }
/** Each width resolves to another content width, which stops growing at 880px. */
const RESIZE_WIDTHS = [1640, 1620, 1600, 1620]
const TAIL = '[data-chat-flow-key*="turn-tail"]'

/** Limits on one operation beside the whole transcript, about 17,000 elements. */
interface Limits {
  /** Most elements one style pass, or one layout, may restyle. */
  peak: number
  /** Passes that may exceed `peak`. */
  passesOverPeak: number
  /** The same as `peak`, without the elements that the operation inserts. Counted only for an operation that states it. */
  existing?: number
  /** Growth of the largest pass from one history page to the whole transcript, when no pass may exceed `peak`. */
  growth: number
  /** Elements restyled by all passes within `peak` together. */
  total: number
  layouts: number
}

/** Healthy operations reach 239 elements in one pass, 400 in total, 6 of growth, and 21 layouts. */
const LIMITS: Limits = { peak: 500, passesOverPeak: 0, growth: 100, total: 2_000, layouts: 150 }
/** Operations with limits of their own. Lower them when an operation gets cheaper; do not raise one to accept a regression. */
const EXCEPTIONS: Partial<Record<string, Partial<Limits>>> = {
  // The first key after a press changes `data-input-modality` on <html>, for which `ui-theme/src/styles/focus.css`
  // restyles the whole page. Remove the entry once it does not; the Escape itself restyles few elements.
  'press the first key after the mouse, closing Settings': { passesOverPeak: 1 },
  // Every table cell once per width.
  'resize the window': { growth: 400, total: 5_000 },
  // Ten elements in each Turn after every inserted or removed row, through the sibling rules that README.md lists. The
  // reply lays the page out up to once per frame.
  'send a message and stream the reply': { peak: 1_500, growth: 1_000, total: 8_000, layouts: 500 },
  // The inserted page itself, and the same ten elements in each Turn after it.
  'load the last older page': { peak: 5_000, existing: 1_500, total: 8_000 },
}
/** Most elements one `:has()` evaluation may visit; the widest search in the page visits 135. */
const SEARCH_LIMIT = 300
/** Growth of the widest search from one history page to the whole transcript. */
const SEARCH_GROWTH_LIMIT = 100

/**
 * Fresh pages whose draft grows and whose window narrows. A Chromium defect lets a changed custom property through a
 * descendant's reset when another property was added beside it and both names' addresses fall into the same slot, so a
 * page load restyles the transcript or not by chance. Once their free string slots were shuffled, 6 of 80 loads did so for
 * the composer height without the declarations in `ConversationRoot.module.css` that prevent it, and 10 of 1,040 for the
 * content width: 32 loads find the first in 11 runs of 12, and the second in 1 run of 4.
 */
const LOADS = 32
const LOADS_AT_ONCE = 8
/** Chromium dropped events in 3 of 20 runs while two full builds ran on the same machine, and in none of the next 20. */
const TRACE_ATTEMPTS = 3

type Size = 'small' | 'large'
type Measured = Pick<RestyleSummary, 'passes' | 'existing' | 'layouts'>
const limitsOf = (name: string): Limits => ({ ...LIMITS, ...EXCEPTIONS[name] })
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
const peakOf = (passes: readonly number[]): number => Math.max(0, ...passes)

/** State each limit that an operation beside the whole transcript exceeds; `small` is the same operation beside one page of it. */
function restyleViolations(name: string, { passes, existing, layouts }: Measured, small?: Measured): string[] {
  const limits = limitsOf(name)
  const over = (what: string, value: number, limit: number): string[] => value > limit ? [`${name}: ${what} ${String(value)} > ${String(limit)}`] : []
  const wide = passes.filter(restyled => restyled > limits.peak)
  return [
    ...wide.length > limits.passesOverPeak
      ? [`${name}: ${String(wide.length)} passes over more than ${String(limits.peak)} elements, the largest over ${String(peakOf(wide))}; allowed ${String(limits.passesOverPeak)}`]
      : [],
    ...limits.existing === undefined ? [] : over('elements in one pass, without the inserted ones,', peakOf(existing), limits.existing),
    ...limits.passesOverPeak > 0 || small === undefined ? [] : over('growth of the largest pass with the history', peakOf(passes) - peakOf(small.passes), limits.growth),
    ...over('elements in the other passes', sum(passes.filter(restyled => restyled <= limits.peak)), limits.total),
    ...over('layouts', layouts, limits.layouts),
  ]
}

/** State each `:has()` rule whose search is wide, or grew since one page of the transcript was loaded. */
function searchViolations(state: string, large: readonly MeasuredSearch[], small: readonly MeasuredSearch[]): string[] {
  const key = ({ rule, path }: MeasuredSearch): string => `${rule} ${path.join()}`
  const before = new Map(small.map(search => [key(search), search.reach]))
  return large.flatMap((search) => {
    const from = before.get(key(search))
    const grew = from !== undefined && search.reach - from > SEARCH_GROWTH_LIMIT
    if (search.reach <= SEARCH_LIMIT && !grew) return []
    return [`${state}: one search of ${search.rule} visits ${String(search.reach)} elements${from === undefined ? '' : `, ${String(from)} beside one page`}`]
  })
}

/** Wait until two frames pass without a running finite animation, so the next trace starts from a page at rest. */
async function settled(page: Page): Promise<void> {
  const running = await page.evaluate(async () => {
    const frame = (): Promise<unknown> => new Promise(resolve => requestAnimationFrame(resolve))
    const animations = (): Animation[] => document.getAnimations().filter(animation => animation.timeline === document.timeline
      && animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime))
    const deadline = performance.now() + 10_000
    do {
      await frame()
      await frame()
      if (animations().length === 0) return 0
    } while (performance.now() < deadline)
    return animations().length
  })
  if (running > 0) throw new Error(`${String(running)} animations never finished`)
}

interface Point { x: number; y: number }

interface Operation {
  name: string
  /** Untraced steps that put the page in the state the operation starts from. */
  prepare?: () => Promise<unknown>
  /** Elements whose centres `run` receives; found before the trace, because looking them up computes styles. */
  targets?: () => Locator[]
  run: (...targets: Point[]) => Promise<unknown>
  /** Read the page's `:has()` searches in the state the operation leaves. */
  audit?: true
}

/** Wait for a selector to match, or to match nothing, without Playwright's visibility checks. */
const matches = (page: Page, selector: string, present = true): Promise<unknown> =>
  page.waitForFunction(({ selector, present }) => (document.querySelector(selector) !== null) === present, { selector, present })

/** Everyday operations in an order that returns the page to its starting state, apart from the streamed Turn. */
function operations(page: Page, scaffold: WebScaffold): Operation[] {
  const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
  const click = ({ x, y }: Point): Promise<void> => page.mouse.click(x, y)
  const turn = (): Locator => page.locator('[data-turn-process]:not([data-turn-process-tool-calls="0"])').last()
  const card = (): Locator => page.locator('[data-chat-call-id]:visible').last().locator('[aria-expanded]').first()
  const button = (name: string) => (): Locator[] => [page.getByRole('button', { name, exact: true }).first()]
  /** Leave the pointer over the transcript, in pointer modality: a press after keyboard input changes `data-input-modality`. */
  const rest = async (): Promise<void> => {
    const box = (await page.locator('[data-conversation-scroll]').first().boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + 4)
  }
  let tails = 0
  return [
    { name: 'type', prepare: async () => { await composer.click(); await page.keyboard.press('a') }, run: () => page.keyboard.type('synthetic words') },
    {
      name: 'grow and clear the draft',
      run: async () => {
        for (let line = 0; line < 6; line++) await page.keyboard.press('Shift+Enter')
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.press('Backspace')
      },
    },
    {
      name: 'scroll', prepare: rest,
      run: async () => {
        for (let step = 0; step < 20; step++) {
          await page.mouse.wheel(0, step < 10 ? -300 : 300)
          await page.waitForTimeout(16)
        }
      },
    },
    { name: 'expand a Turn', prepare: () => turn().scrollIntoViewIfNeeded(), targets: () => [turn()], run: click },
    { name: 'expand a Tool group', targets: () => [page.locator('[data-process-activity="tools"]:visible').last()], run: click },
    { name: 'expand a Tool card', targets: () => [card()], run: click },
    { name: 'collapse a Tool card', targets: () => [card()], run: click },
    { name: 'collapse a Turn', prepare: () => turn().scrollIntoViewIfNeeded(), targets: () => [turn()], run: click },
    { name: 'open the Session panel', audit: true, targets: () => [sessionPanelToggle(page)], run: async (toggle) => { await click(toggle); await matches(page, '[data-session-panel]') } },
    { name: 'close the Session panel', targets: () => [sessionPanelToggle(page)], run: async (toggle) => { await click(toggle); await matches(page, '[data-session-panel]', false) } },
    {
      name: 'hover the Session list',
      targets: () => LIST_SESSION_IDS.map(id => page.locator(`[data-row-key="session:${id}"]`)),
      run: async (...rows) => {
        for (const row of rows) {
          await page.mouse.move(row.x, row.y)
          await page.waitForTimeout(50)
        }
      },
    },
    { name: 'open the account menu', prepare: rest, targets: button('Account menu'), run: async (trigger) => { await click(trigger); await matches(page, '[role="menuitem"]') } },
    { name: 'open Settings', audit: true, targets: () => [page.getByRole('menuitem', { name: 'Settings', exact: true })], run: async (item) => { await click(item); await matches(page, '[role="dialog"]') } },
    { name: 'press the first key after the mouse, closing Settings', run: async () => { await page.keyboard.press('Escape'); await matches(page, '[role="dialog"]', false) } },
    // Reduced motion changes the content width once, where the count would otherwise be the number of animation frames.
    {
      name: 'open the right Sidebar',
      prepare: async () => { await rest(); await page.emulateMedia({ reducedMotion: 'reduce' }) },
      targets: button('Open right sidebar'),
      run: async (trigger) => { await click(trigger); await matches(page, '[data-rightbar-collapsed], [data-animating]', false) },
    },
    {
      name: 'drag the right Sidebar', targets: () => [page.locator('[data-side="rightbar"]')],
      run: async ({ x, y }) => {
        await page.mouse.move(x, y)
        await page.mouse.down()
        for (let step = 1; step <= 20; step++) {
          await page.mouse.move(x - 8 * step, y)
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
        }
        await page.mouse.up()
      },
    },
    { name: 'close the right Sidebar', targets: button('Collapse right sidebar'), run: async (trigger) => { await click(trigger); await matches(page, '[data-rightbar-collapsed]') } },
    {
      name: 'resize the window', prepare: () => page.emulateMedia({ reducedMotion: 'no-preference' }),
      run: async () => {
        for (const width of RESIZE_WIDTHS) {
          await page.setViewportSize({ ...VIEWPORT, width })
          await settled(page)
        }
      },
    },
    {
      name: 'send a message and stream the reply', audit: true,
      prepare: async () => {
        await page.setViewportSize(VIEWPORT)
        await composer.click()
        await page.keyboard.type('Continue')
        tails = await page.locator(TAIL).count()
      },
      run: async () => {
        const turnSettled = scaffold.whenTurnSettled(60_000)
        await page.keyboard.press('Enter')
        await turnSettled
        await moreTurnsThan(page, tails)
        expect(await page.evaluate(() => document.querySelector('[data-chat-flow]')!.textContent)).toContain(DONE)
      },
    },
  ]
}

const moreTurnsThan = (page: Page, turns: number): Promise<unknown> =>
  page.waitForFunction(({ selector, turns }) => document.querySelectorAll(selector).length > turns, { selector: TAIL, turns })

/** Trace one operation from its prepared state until the page rests again. */
async function measure(browser: Browser, page: Page, { name, prepare, targets, run }: Operation): Promise<RestyleSummary> {
  await prepare?.()
  await settled(page)
  const points: Point[] = []
  for (const target of targets?.() ?? []) {
    const box = await target.boundingBox()
    if (box === null) throw new Error('operation target is not rendered')
    // Tool labels can hold links, so press a disclosure near its start.
    points.push({ x: box.x + Math.min(12, box.width / 2), y: box.y + Math.min(12, box.height / 2) })
  }
  const before = limitsOf(name).existing === undefined ? undefined : await elementIds(page)
  return traceRestyles(browser, async () => { await run(...points); await settled(page) }, before)
}

/** An evaluation searched the whole transcript; `ui-conversation` read the marks of the open View and of the Session panel with it. */
const DESCENDANT_SEARCH = '[data-conversation-scroll]:has([data-benchmark-mark]) { overflow-anchor: none }'
/** Rules this repository removed, each with the operation that must violate a limit again when the rule returns. */
const REINTRODUCED = {
  // Chromium keeps one invalidation set for every `:has()` rule. `ui-settings-general` drew dividers with a `:has()` whose
  // subject was the universal `> :last-child`, so each insertion below an element that evaluates any other `:has()`
  // invalidated that element's whole subtree. Neither rule does so alone. The selector keeps its full length: Chromium
  // skips a rule by its nearest four ancestor keys, and a shorter one would be skipped outside Settings.
  insertion: {
    operation: 'open the Session panel',
    css: `[data-slot='settings.general.group'] > [data-slot-item] > [data-slot] > [data-slot-item]:where(:not(:has(~ [data-slot-error], ~ [data-slot-item] > *))) > :last-child { border-bottom-style: none } ${DESCENDANT_SEARCH}`,
  },
  // The Session list spaced its rows with it. Chromium merges sibling rules without a class, id or attribute on either side
  // into one set. Transcript rows have sibling rules of their own, so a row inserted before another one restyles every
  // transcript element that the set matches.
  spacing: { operation: 'send a message and stream the reply', css: '.benchmark-list > * + * { margin-top: 2px }' },
  // The same for every <p> in the transcript; dialogs spaced their paragraphs with it.
  paragraphs: { operation: 'send a message and stream the reply', css: '.benchmark-copy p + p { margin-top: 12px }' },
  // Rows inherited both widths before the message column reset them.
  widths: {
    operation: 'resize the window',
    css: '[data-chat-flow] > * { --dsh-chat-content-width: inherit !important; --dsh-composer-card-max-width: inherit !important }',
  },
} as const
/** Removed rules whose searches must violate a limit again. */
const REINTRODUCED_SEARCHES = {
  descendants: DESCENDANT_SEARCH,
  // `ui-chat` found the last user message with it.
  siblings: ':is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]):has(~ :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"])) { outline-style: none }',
} as const

/** Leave free slots of the size of custom property names in a random order, so that later names get other addresses. */
function shuffleNameAddresses(seed: number): void {
  let state = Math.imul(seed, 2_654_435_761) >>> 0
  const random = (limit: number): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return Math.floor(state / 2 ** 32 * limit)
  }
  const names = Array.from({ length: 6_000 }, (_, index) => `data-${String(index).padStart(5, '0')}`.padEnd(14 + random(24), 'x'))
  const holder = document.createElement('i')
  for (const name of names) holder.setAttribute(name, '')
  for (let index = names.length - 1; index > 0; index--) {
    const other = random(index + 1)
    ;[names[index], names[other]] = [names[other]!, names[index]!]
  }
  for (const name of names.slice(0, 5_000)) holder.removeAttribute(name)
  Object.assign(window, { benchmarkNameHolder: holder })
}

async function openSession(browser: Browser, url: string, shuffleSeed?: number): Promise<Page> {
  const page = await newEnglishPage(browser, VIEWPORT.height)
  if (shuffleSeed !== undefined) await page.addInitScript(shuffleNameAddresses, shuffleSeed)
  page.setDefaultTimeout(30_000)
  await page.goto(url, { waitUntil: 'load' })
  await page.locator(`[data-row-key="session:${SESSION_ID}"]`).or(page.getByRole('treeitem').first()).first().waitFor()
  const row = page.locator(`[data-row-key="session:${SESSION_ID}"]`)
  if (!await row.isVisible()) await page.getByRole('treeitem').first().click()
  await row.click()
  await page.locator(TAIL).last().waitFor()
  await page.locator('[data-composer-input][contenteditable="true"]').last().waitFor()
  await settled(page)
  return page
}

/** Run beside the seeded Sessions in a world of its own, with one streamed reply for each message that the run sends. */
async function inWorld(replies: readonly StreamChunk[][], run: (scaffold: WebScaffold) => Promise<void>): Promise<void> {
  if (webSnapshotMode() !== 'replay') throw new Error('browser benchmarks require keyless replay mode')
  const root = await mkdtemp(join(tmpdir(), 'dsh-transcript-restyle-'))
  try {
    const replay = join(root, 'replies.json')
    await writeFile(replay, JSON.stringify(replies.map(chunks => ({ kind: 'chunks', chunks }))))
    const scaffold = await launchWebScaffold({
      ...replies.length === 0 ? {} : { replayFixture: join(root, 'override-only.jsonl'), replayOverride: replay, paceMs: PACE_MS },
      replayContextWindow: 10_000_000,
    })
    const memory = new Context()
    try {
      await memory.plugin(MemorySessionDataService)
      for (const id of LIST_SESSION_IDS) await seedSession(scaffold, await syntheticHistory(memory, id, 1), id)
      await seedSession(scaffold, await syntheticHistory(memory, SESSION_ID, HISTORY_TURNS), SESSION_ID)
      await run(scaffold)
    } catch (error) {
      // Closing also reports the replies that the failed run did not reach.
      await scaffold.close().catch((teardown: unknown) => { console.log('teardown after a failed run:', teardown) })
      throw error
    } finally {
      await memory.fiber.dispose()
    }
    await scaffold.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * Measure again, from the start, when Chromium dropped trace events: the counts are lost, and the operation has already
 * changed the page. Every other failure, such as an exceeded limit, is final.
 */
async function untilTraced(measureOnce: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await measureOnce()
    } catch (error) {
      if (!(error instanceof DroppedTraceEvents) || attempt === TRACE_ATTEMPTS) throw error
      console.log(JSON.stringify({ benchmark: 'transcript-restyle-browser/remeasured', attempt, reason: error.message }))
    }
  }
}

describe('recorded evidence', () => {
  const span = (name: string, ts: number, dur: number, pid = 1): TraceEvent => ({ name, ph: 'X', pid, ts, dur })
  const styles = (from: number, count: number, pid = 1): TraceEvent[] => Array.from({ length: count }, (_, i) => ({ name: 'StyleResolver::ResolveStyle', ph: 'I', pid, ts: from + i / 1000, args: { data: { nodeId: i } } }))

  it('counts styles that a layout computed, and leaves out styles computed outside a pass', () => {
    expect(summarizeRestyles([
      span('UpdateLayoutTree', 10, 5), ...styles(11, 2), span('Layout', 20, 9), ...styles(21, 600), ...styles(50, 900), span('Layout', 60, 1),
      span('UpdateLayoutTree', 8, 90, 2), ...styles(12, 40, 2),
    ], new Set([1, 5]))).toEqual({ passes: [40, 2, 600], existing: [2, 1, 2], layouts: 2, tracedStyleMs: 0.095, tracedLayoutMs: 0.01 })
  })

  it('measures again after dropped trace events only, and not without end', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    onTestFinished(() => { log.mockRestore() })
    const attempts = async (...failures: Error[]): Promise<number> => {
      let calls = 0
      await untilTraced(() => {
        const failure = failures[calls++]
        return failure === undefined ? Promise.resolve() : Promise.reject(failure)
      }).catch(() => undefined)
      return calls
    }
    const dropped = new DroppedTraceEvents('dropped')
    expect(await attempts(dropped)).toBe(2)
    expect(await attempts(dropped, dropped, dropped, dropped)).toBe(TRACE_ATTEMPTS)
    expect(await attempts(new Error('over a limit'))).toBe(1)
  })

  it('finds the element that evaluates each :has(), and the path of its search', () => {
    const found = (selector: string): [string, string][] => hasSearches(selector).map(({ anchor, path }) => [anchor, path.join('')])
    expect(found('.s:has(.a .b, > .c > .d, + .e) .f, .g')).toEqual([['.s', '  '], ['.s', '>>'], ['.s', '+']])
    expect(found('.g > .i:where(:not(:has(~ [title="a, )"], ~ .i > *))) > :last-child').map(([, path]) => path)).toEqual(['~', '~>'])
    expect(found('.q:is(.p:has(.x) .z)')).toEqual([['.p', ' ']])
  })
})

describe('a long transcript', () => {
  // One reply for each history size, and one for each reintroduced rule that sends a message.
  const REPLIES = [syntheticReply(), syntheticReply(), syntheticReply(true), syntheticReply(true)]

  it('restyles no more elements after every older page is loaded', () => untilTraced(() => inWorld(REPLIES, async (scaffold) => {
    const browser = await chromium.launch({ headless: true })
    try {
      const page = await openSession(browser, scaffold.authenticatedUrl)
      const consoleWatch = watchConsole(page)
      const restyles: Record<Size, Map<string, RestyleSummary>> = { small: new Map(), large: new Map() }
      const searches: Record<Size, Map<string, MeasuredSearch[]>> = { small: new Map(), large: new Map() }
      const record = (size: Size, name: string, summary: RestyleSummary): void => {
        restyles[size].set(name, summary)
        console.log(JSON.stringify({
          benchmark: 'transcript-restyle-browser/operation', size, name, peak: peakOf(summary.passes), existing: peakOf(summary.existing), total: sum(summary.passes),
          overPeak: summary.passes.filter(restyled => restyled > limitsOf(name).peak).length, layouts: summary.layouts,
          tracedStyleMs: Math.round(summary.tracedStyleMs), tracedLayoutMs: Math.round(summary.tracedLayoutMs),
        }))
      }
      const measureAll = async (size: Size): Promise<void> => {
        console.log(JSON.stringify({
          benchmark: 'transcript-restyle-browser/page', size, browser: browser.version(), turns: await page.locator(TAIL).count(),
          elements: await page.locator('*').count(), transcriptElements: await page.locator('[data-chat-flow] *').count(),
        }))
        for (const operation of operations(page, scaffold)) {
          record(size, operation.name, await measure(browser, page, operation))
          if (operation.audit) searches[size].set(operation.name, await measureHasSearches(page))
        }
      }

      await measureAll('small')
      let turns = 0
      const older: Operation = {
        name: 'load the last older page',
        prepare: async () => {
          turns = await page.locator(TAIL).count()
          await page.getByRole('button', { name: 'Load earlier', exact: true }).evaluate((button) => { button.focus({ preventScroll: true }) })
        },
        run: async () => { await page.keyboard.press('Enter'); await moreTurnsThan(page, turns) },
      }
      // The first measured size already streamed one Turn. A page holds about 17 Turns.
      while (await page.locator(TAIL).count() + 20 < HISTORY_TURNS + 1) {
        await older.prepare!()
        await older.run()
        await settled(page)
      }
      record('large', older.name, await measure(browser, page, older))
      expect(await page.locator(TAIL).count(), 'loaded Turns').toBe(HISTORY_TURNS + 1)
      await measureAll('large')

      const violations = [
        ...[...restyles.large].flatMap(([name, large]) => restyleViolations(name, large, restyles.small.get(name))),
        ...[...searches.large].flatMap(([state, large]) => searchViolations(state, large, searches.small.get(state)!)),
      ]
      console.log(JSON.stringify({ benchmark: 'transcript-restyle-browser/searches', widest: [...searches.large].map(([state, found]) => [state, found.length, found[0]?.reach, found[0]?.rule]) }))

      // The same page must violate a limit once a removed rule is back.
      const after = async <Result>(css: string, read: () => Promise<Result>): Promise<Result> => {
        const style = await page.addStyleTag({ content: css })
        try { return await read() } finally { await style.evaluate((element) => { (element as Element).remove() }) }
      }
      const caught: Record<string, string[]> = {}
      const found = new Map(operations(page, scaffold).map(operation => [operation.name, operation]))
      for (const [name, { operation, css }] of Object.entries(REINTRODUCED)) {
        caught[name] = restyleViolations(operation, await after(css, () => measure(browser, page, found.get(operation)!)))
      }
      for (const [name, css] of Object.entries(REINTRODUCED_SEARCHES)) {
        caught[name] = searchViolations(name, await after(css, () => measureHasSearches(page)), [])
      }
      console.log(JSON.stringify({ benchmark: 'transcript-restyle-browser/reintroduced', caught }))
      expect(violations).toEqual([])
      for (const [name, violations] of Object.entries(caught)) expect(violations, `the ${name} rules must violate a limit`).not.toEqual([])
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  })))

  it('keeps changed composer heights and content widths out of the transcript wherever Chromium allocates the property names', () => untilTraced(() => inWorld([], async (scaffold) => {
    const peaks: Record<'heights' | 'widths', number[]> = { heights: [], widths: [] }
    for (let first = 0; first < LOADS; first += LOADS_AT_ONCE) {
      const browser = await chromium.launch({ headless: true })
      try {
        const pages = await Promise.all(Array.from({ length: LOADS_AT_ONCE }, (_, index) => openSession(browser, scaffold.authenticatedUrl, first + index + 1)))
        // Playwright drives every page at once; one trace covers all of them.
        const traced = async (act: (page: Page) => Promise<unknown>): Promise<number> => {
          await Promise.all(pages.map(settled))
          return peakOf((await traceRestyles(browser, () => Promise.all(pages.map(async (page) => { await act(page); await settled(page) })))).passes)
        }
        for (const page of pages) {
          await page.locator('[data-composer-input][contenteditable="true"]').last().click()
          await page.keyboard.press('a')
        }
        peaks.heights.push(await traced(async (page) => { for (let line = 0; line < 6; line++) await page.keyboard.press('Shift+Enter') }))
        peaks.widths.push(await traced(page => page.setViewportSize({ ...VIEWPORT, width: RESIZE_WIDTHS[0]! })))
      } finally {
        await browser.close()
      }
    }
    console.log(JSON.stringify({ benchmark: 'transcript-restyle-browser/loads', loads: LOADS, peaks }))
    for (const [changed, restyled] of Object.entries(peaks)) expect(peakOf(restyled), `elements in one pass for changed ${changed}`).toBeLessThanOrEqual(LIMITS.peak)
  })))
})
