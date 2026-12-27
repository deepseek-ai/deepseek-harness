/** Required browser check that everyday operations beside a long transcript restyle only what they are meant to change. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type ElementHandle, type Locator, type Page } from 'playwright'
import { afterAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { installDesktopChrome } from '../../apps/web/tests/desktop-chrome.ts'
import { launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold } from '../../apps/web/tests/scaffold.ts'
import { newEnglishPage, sessionPanelToggle } from '../../apps/web/tests/support.ts'
import { BASELINE_MODE, compareWork, parseBaseline, PLATFORM_SELECTION, PLATFORMS, pruneBaseline, recordedWork, selectPlatforms, type Platform } from './baseline.ts'
import { MEANT_WORK, MESSAGE_ACTIONS, OPERATIONS, type OperationName } from './meant-work.ts'
import { observe, type Observation } from './observe.ts'
import { readPasses, RESTYLE_CATEGORIES, traceEvents, untilTraced } from './restyle-trace.ts'
import { DONE, HISTORY_TURNS, LIST_SESSION_IDS, PACE_MS, SESSION_ID, syntheticHistory, syntheticReply } from './synthetic-history.ts'

const BASELINE_FILE = join(import.meta.dirname, 'restyle.baseline.json')
const VIEWPORT = { width: 1680, height: 1000 }
/** Each width resolves to another content width, which stops growing at 880px. */
const RESIZE_WIDTHS = [1640, 1620, 1600, 1620]
const TAIL = '[data-chat-flow-key*="turn-tail"]'
const SEND = 'send a message and stream the reply'

/**
 * Limits on repeated work, which the comparison of elements does not see: it counts an element once, however often it is
 * restyled, and leaves out inserted ones. Healthy operations reach 412 restyles and 20 layouts.
 */
const REPEATED = { restyles: 2_000, layouts: 150 }
const REPEATED_MORE: Partial<Record<OperationName, Partial<typeof REPEATED>>> = {
  'load the last older page': { restyles: 8_000 },
  'resize the window': { restyles: 5_000 },
  // The reply lays the page out up to once per frame.
  [SEND]: { restyles: 8_000, layouts: 500 },
}

/**
 * Fresh pages whose draft grows and whose window narrows. A Chromium defect lets a changed custom property through a
 * descendant's reset when another property was added beside it and both names' addresses fall into the same slot, so a
 * page load restyles the transcript or not by chance. Once their free string slots were shuffled, 6 of 80 loads did so for
 * the composer height without the declarations in `ConversationRoot.module.css` that prevent it, and 10 of 1,040 for the
 * content width: 32 loads find the first in 11 runs of 12, and the second in 1 run of 4.
 */
const LOADS = 32
const LOADS_AT_ONCE = 8
/** Most elements in one pass on these pages, which share a trace. They restyle 144 at most, and over 2,400 with the defect. */
const LOADS_PASS_LIMIT = 500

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

interface Point { x: number, y: number }

interface Operation {
  name: OperationName
  /** Untraced steps that put the page in the state the operation starts from. */
  prepare?: () => Promise<unknown>
  /** Controls that the operation presses or points at. `run` receives their positions, because finding them computes styles. */
  targets?: () => Locator[]
  run: (...targets: Point[]) => Promise<unknown>
}

/** Wait for a selector to match, or to match nothing, without Playwright's visibility checks. */
const matches = (page: Page, selector: string, present = true): Promise<unknown> =>
  page.waitForFunction(({ selector, present }) => (document.querySelector(selector) !== null) === present, { selector, present })
const moreTurnsThan = (page: Page, turns: number): Promise<unknown> =>
  page.waitForFunction(({ selector, turns }) => document.querySelectorAll(selector).length > turns, { selector: TAIL, turns })

/** The operations of {@link MEANT_WORK}, in the same order. */
function operations(page: Page, scaffold: WebScaffold, platform: Platform): Operation[] {
  const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
  const click = ({ x, y }: Point): Promise<void> => page.mouse.click(x, y)
  const turn = (): Locator => page.locator('[data-turn-process]:not([data-turn-process-tool-calls="0"])').nth(-2)
  const card = (): Locator => page.locator('[data-chat-call-id]:visible').last().locator('[aria-expanded]').first()
  const button = (name: string) => (): Locator[] => [page.getByRole('button', { name, exact: true }).first()]
  /** Click a blank place beside the transcript, so that no control loses the pointer when the operation starts. */
  const rest = async (): Promise<void> => {
    const blank = await page.evaluate(() => {
      const box = document.querySelector('[data-conversation-scroll]')!.getBoundingClientRect()
      for (let x = box.right - 30; x > box.left; x -= 10) {
        for (let y = box.top + 200; y < box.bottom - 250; y += 40) {
          const element = document.elementFromPoint(x, y)
          if (element?.closest('[data-conversation-scroll]') != null
            && element.closest('[data-chat-flow], [data-composer-seat], [data-session-panel], nav, button, [role]') === null) return { x, y }
        }
      }
      throw new Error('no blank place beside the transcript')
    })
    await click(blank)
  }
  /** Drag its edge in steps of 8px, below the header, whose buttons would react to the passing pointer. */
  const widenRightSidebar = async ({ x, y }: Point, steps: number): Promise<void> => {
    await page.mouse.move(x, y + 300)
    await page.mouse.down()
    for (let step = 1; step <= steps; step++) {
      await page.mouse.move(x - 8 * step, y + 300)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
    }
    await page.mouse.up()
  }
  const focusDraft = async (): Promise<void> => { await composer.click(); await page.keyboard.press('a') }
  const repliesDone = (): Promise<number> => page.evaluate(done => document.querySelector('[data-chat-flow]')!.textContent.split(done).length - 1, DONE)
  let tails = 0
  let done = 0
  return [
    {
      name: 'load the last older page',
      prepare: async () => {
        tails = await page.locator(TAIL).count()
        await page.getByRole('button', { name: 'Load earlier', exact: true }).evaluate((button) => { button.focus({ preventScroll: true }) })
      },
      run: async () => { await page.keyboard.press('Enter'); await moreTurnsThan(page, tails) },
    },
    { name: 'type', prepare: focusDraft, run: () => page.keyboard.type('synthetic words') },
    {
      name: 'grow and clear the draft', prepare: focusDraft,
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
    { name: 'expand a Turn', prepare: async () => { await rest(); await turn().scrollIntoViewIfNeeded() }, targets: () => [turn()], run: click },
    { name: 'expand a Tool group', prepare: rest, targets: () => [page.locator('[data-process-activity="tools"]:visible').last()], run: click },
    { name: 'expand a Tool card', prepare: rest, targets: () => [card()], run: click },
    { name: 'collapse a Tool card', prepare: rest, targets: () => [card()], run: click },
    { name: 'collapse a Turn', prepare: async () => { await rest(); await turn().scrollIntoViewIfNeeded() }, targets: () => [turn()], run: click },
    { name: 'open the Session panel', prepare: rest, targets: () => [sessionPanelToggle(page)], run: async (toggle) => { await click(toggle); await matches(page, '[data-session-panel]') } },
    { name: 'close the Session panel', prepare: rest, targets: () => [sessionPanelToggle(page)], run: async (toggle) => { await click(toggle); await matches(page, '[data-session-panel]', false) } },
    {
      name: 'hover the Session list', prepare: rest,
      targets: () => LIST_SESSION_IDS.map(id => page.locator(`[data-row-key="session:${id}"]`)),
      run: async (...rows) => {
        for (const row of rows) {
          await page.mouse.move(row.x, row.y)
          await page.waitForTimeout(50)
        }
      },
    },
    { name: 'open the account menu', prepare: rest, targets: button('Account menu'), run: async (trigger) => { await click(trigger); await matches(page, '[role="menuitem"]') } },
    { name: 'open Settings', targets: () => [page.getByRole('menuitem', { name: 'Settings', exact: true })], run: async (item) => { await click(item); await matches(page, '[role="dialog"]') } },
    { name: 'press the first key after the mouse, closing Settings', run: async () => { await page.keyboard.press('Escape'); await matches(page, '[role="dialog"]', false) } },
    // Reduced motion changes the content width once, where an animation would repeat the work in every frame.
    {
      name: 'open the right Sidebar',
      prepare: async () => {
        await page.emulateMedia({ reducedMotion: 'reduce' })
        // Its content stays on the page after the first use.
        for (const name of ['Open right sidebar', 'Collapse right sidebar']) {
          await page.getByRole('button', { name, exact: true }).first().click()
          await settled(page)
        }
        await rest()
      },
      targets: button('Open right sidebar'),
      run: async (trigger) => { await click(trigger); await matches(page, '[data-rightbar-collapsed], [data-animating]', false) },
    },
    {
      name: 'drag the right Sidebar', prepare: rest, targets: () => [page.locator('[data-side="rightbar"]')],
      // Short enough that the composer keeps its layout: a narrower one drops its labels.
      run: edge => widenRightSidebar(edge, 10),
    },
    {
      name: 'close the right Sidebar',
      // Leave it so wide that it must become narrower with the window, also while it is collapsed.
      prepare: async () => {
        const { x, y } = (await page.locator('[data-side="rightbar"]').boundingBox())!
        await widenRightSidebar({ x: x + 1, y }, 30)
        await rest()
      },
      targets: button('Collapse right sidebar'),
      run: async (trigger) => { await click(trigger); await matches(page, '[data-rightbar-collapsed]') },
    },
    {
      name: 'resize the window', prepare: async () => { await rest(); await page.emulateMedia({ reducedMotion: 'no-preference' }) },
      run: async () => {
        for (const width of RESIZE_WIDTHS) {
          await page.setViewportSize({ ...VIEWPORT, width })
          await settled(page)
        }
      },
    },
    {
      name: SEND,
      prepare: async () => {
        await page.setViewportSize(VIEWPORT)
        await composer.click()
        await page.keyboard.type('Continue')
        tails = await page.locator(TAIL).count()
        done = await repliesDone()
      },
      run: async () => {
        const turnSettled = scaffold.whenTurnSettled(60_000)
        await page.keyboard.press('Enter')
        await turnSettled
        await moreTurnsThan(page, tails)
        expect(await repliesDone(), 'completely streamed replies').toBe(done + 1)
      },
    },
    {
      name: 'collapse the left Sidebar',
      prepare: async () => { await page.emulateMedia({ reducedMotion: 'reduce' }); await rest() },
      targets: button('Collapse sidebar'),
      run: async (toggle) => {
        await click(toggle)
        await matches(page, '[data-sidebar-collapsed]')
        // The wide content unmounts after the column finishes folding, even with reduced motion.
        await matches(page, '[data-sidebar-scrollport], [data-animating]', false)
      },
    },
    {
      name: 'expand the left Sidebar', prepare: rest,
      // macOS reopens from the title bar, not from a collapsed rail.
      targets: () => [page.locator(platform === 'darwin' ? '[data-sidebar-opener]' : '[data-sidebar-toggle]')],
      run: async (toggle) => {
        await click(toggle)
        await matches(page, '[data-sidebar-scrollport]')
        await matches(page, '[data-sidebar-collapsed], [data-animating]', false)
      },
    },
  ]
}

async function observeOperation(browser: Browser, page: Page, { name, prepare, targets, run }: Operation): Promise<Observation> {
  await prepare?.()
  await settled(page)
  const pressed: ElementHandle[] = []
  const points: Point[] = []
  for (const target of targets?.() ?? []) {
    const box = await target.boundingBox()
    if (box === null) throw new Error('operation target is not rendered')
    // Tool labels can hold links, so press a disclosure near its start.
    points.push({ x: box.x + Math.min(12, box.width / 2), y: box.y + Math.min(12, box.height / 2) })
    pressed.push((await target.elementHandle())!)
  }
  return observe(browser, page, MEANT_WORK[name], pressed, async () => { await run(...points); await settled(page) })
}

/** State what an operation repeats more often than it may. */
function repeatedTooOften(name: OperationName, work: Observation): string[] {
  const limits = { ...REPEATED, ...REPEATED_MORE[name] }
  return (['restyles', 'layouts'] as const).filter(kind => work[kind] > limits[kind])
    .map(kind => `${name}: ${String(work[kind])} ${kind}, at most ${String(limits[kind])} allowed`)
}

/** An evaluation searched the whole transcript; `ui-conversation` read the marks of the open View and of the Session panel with it. */
const DESCENDANT_SEARCH = '[data-conversation-scroll]:has([data-benchmark-mark])'
/** `ui-chat` found the last user message with it. */
const SIBLING_SEARCH = ':is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]):has(~ :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]))'
const IN_TRANSCRIPT = 'elements in the transcript'
/** Rules this repository removed. When one returns, an operation must report what `names` states. */
const REINTRODUCED: { operation: OperationName, css: string, names: string, stylesheet?: string }[] = [
  // The Session list spaced its rows with it. Chromium merges sibling rules without a class, id or attribute on either side
  // into one set. Transcript rows have sibling rules of their own, so a row inserted before another one restyles every
  // transcript element that the set matches.
  { operation: SEND, css: '.benchmark-list > * + * { margin-top: 2px }', names: '.benchmark-list > * + *' },
  // The same for every <p> in the transcript; dialogs spaced their paragraphs with it.
  { operation: SEND, css: '.benchmark-copy p + p { margin-top: 12px }', names: '.benchmark-copy p + p' },
  // Sending a message needs the action styles. Editing the draft must not evaluate them.
  {
    operation: 'grow and clear the draft', stylesheet: MESSAGE_ACTIONS,
    css: `${SIBLING_SEARCH} { outline-style: none }`, names: `evaluated ${MESSAGE_ACTIONS} ${SIBLING_SEARCH}`,
  },
  { operation: 'type', css: `${DESCENDANT_SEARCH} { overflow-anchor: none }`, names: DESCENDANT_SEARCH },
  // Rows inherited both widths before the message column reset them.
  {
    operation: 'resize the window', names: IN_TRANSCRIPT,
    css: '[data-chat-flow] > * { --dsh-chat-content-width: inherit !important; --dsh-composer-card-max-width: inherit !important }',
  },
  // Chromium keeps one invalidation set for every `:has()` rule. `ui-settings-general` drew dividers with a `:has()` whose
  // subject was the universal `> :last-child`, so each insertion below an element that evaluates any other `:has()`
  // invalidated that element's whole subtree. Neither rule does so alone. The selector keeps its full length: Chromium
  // skips a rule by its nearest four ancestor keys, and a shorter one would be skipped outside Settings.
  {
    operation: 'open the Session panel', names: IN_TRANSCRIPT,
    css: `[data-slot='settings.general.group'] > [data-slot-item] > [data-slot] > [data-slot-item]:where(:not(:has(~ [data-slot-error], ~ [data-slot-item] > *))) > :last-child { border-bottom-style: none } ${DESCENDANT_SEARCH} { overflow-anchor: none }`,
  },
]

/** A rule in its component's own sheet must appear under that component in Chromium's trace. */
async function insertControl(page: Page, css: string, stylesheet?: string): Promise<() => Promise<void>> {
  if (stylesheet === undefined) {
    const style = await page.addStyleTag({ content: css })
    return () => style.evaluate((element) => { (element as Element).remove() })
  }
  const path = stylesheet.slice(stylesheet.indexOf('/') + 1)
  const style = page.locator(`style[data-path="${path}"]`)
  const index = await style.evaluate((element, rule) => (element as HTMLStyleElement).sheet!.insertRule(rule), css)
  return () => style.evaluate((element, index) => { (element as HTMLStyleElement).sheet!.deleteRule(index) }, index)
}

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

async function openSession(browser: Browser, url: string, platform: Platform, shuffleSeed?: number): Promise<Page> {
  const page = await newEnglishPage(browser, VIEWPORT.height)
  if (platform !== 'web') await installDesktopChrome(page, platform)
  if (shuffleSeed !== undefined) await page.addInitScript(shuffleNameAddresses, shuffleSeed)
  page.setDefaultTimeout(30_000)
  await page.goto(url, { waitUntil: 'load' })
  const root = page.locator('html')
  expect(await root.getAttribute('data-platform')).toBe(platform === 'web' ? null : platform)
  expect(await root.evaluate(el => el.hasAttribute('data-windows-titlebar'))).toBe(platform === 'win32')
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

describe('everyday operations beside a long transcript', () => {
  const SELECTED = selectPlatforms(process.env[PLATFORM_SELECTION])
  // One reply for the measured message, and one for each reintroduced rule that sends another.
  const REPLIES = [syntheticReply(), ...REINTRODUCED.filter(({ operation }) => operation === SEND).map(() => syntheticReply(true))]

  const completed = new Map<Platform, Map<OperationName, Observation>>()
  afterAll(async () => {
    // A failed or filtered platform must not retire work that only its layout performs.
    if (process.env[BASELINE_MODE] !== 'prune' || completed.size !== PLATFORMS.length) return
    const baseline = parseBaseline(JSON.parse(await readFile(BASELINE_FILE, 'utf8')), OPERATIONS)
    const pruned = pruneBaseline(baseline, completed)
    await writeFile(BASELINE_FILE, `${JSON.stringify(pruned, null, 2)}\n`)
  })

  async function measureOperations(
    platform: Platform, scaffold: WebScaffold, violations: string[], observed: Map<OperationName, Observation>,
  ): Promise<void> {
    const baseline = parseBaseline(JSON.parse(await readFile(BASELINE_FILE, 'utf8')), OPERATIONS)
    const mode = process.env[BASELINE_MODE] ?? ''
    if (mode !== '' && mode !== 'prune') throw new Error(`${BASELINE_MODE} must be unset or \`prune\``)
    if (mode === 'prune' && SELECTED.length !== PLATFORMS.length) throw new Error(`${BASELINE_MODE}=prune compares all platforms in one run, so ${PLATFORM_SELECTION} must be unset`)
    const browser = await chromium.launch({ headless: true })
    try {
      const page = await openSession(browser, scaffold.authenticatedUrl, platform)
      const consoleWatch = watchConsole(page)
      const all = new Map(operations(page, scaffold, platform).map(operation => [operation.name, operation]))
      expect([...all.keys()]).toEqual(OPERATIONS)
      const older = all.get('load the last older page')!
      // A page holds about 17 Turns.
      while (await page.locator(TAIL).count() + 20 < HISTORY_TURNS) {
        await older.prepare!()
        await older.run()
        await settled(page)
      }

      const retired: string[] = []
      for (const [name, operation] of all) {
        const work = await observeOperation(browser, page, operation)
        observed.set(name, work)
        const compared = compareWork(name, work, recordedWork(baseline, platform, name))
        for (const issue of [...compared.added, ...repeatedTooOften(name, work)]) violations.push(`[${platform}] ${issue}`)
        retired.push(...compared.retired)
        console.log(JSON.stringify({
          benchmark: 'transcript-restyle-browser/operation', platform, name, inserted: work.inserted, restyles: work.restyles, layouts: work.layouts,
          toOptimize: Object.fromEntries([...work.elements].map(([area, { count }]) => [area, `${String(count)} of ${String(work.sizes.get(area))}`])), rules: Object.fromEntries(work.rules),
        }))
      }
      expect(await page.locator(TAIL).count(), 'loaded Turns').toBe(HISTORY_TURNS + 1)
      if (retired.length > 0) console.log([`[${platform}] Less work than recorded. Compare all platforms with ${BASELINE_MODE}=prune:`, ...retired].join('\n  '))
      await page.emulateMedia({ reducedMotion: 'no-preference' })

      for (const { operation, css, names, stylesheet } of REINTRODUCED) {
        const undo = await insertControl(page, css, stylesheet)
        try {
          const work = await observeOperation(browser, page, all.get(operation)!)
          const { added } = compareWork(operation, work, recordedWork(baseline, platform, operation))
          console.log(JSON.stringify({ benchmark: 'transcript-restyle-browser/reintroduced', platform, css, operation, added }))
          expect(added, `with ${css}`).toContainEqual(expect.stringContaining(names))
        } finally {
          await undo()
        }
      }
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      await browser.close()
    }
  }

  it.each(SELECTED)('%s: restyle and evaluate only what each operation needs or records', async (platform) => {
    const observed = new Map<OperationName, Observation>()
    await untilTraced(violations => inWorld(REPLIES, scaffold => measureOperations(platform, scaffold, violations, observed)))
    completed.set(platform, observed)
  })

  it.each(SELECTED)('%s: keep changed heights and widths out of the transcript across page loads', platform => untilTraced(violations => inWorld([], async (scaffold) => {
    const peaks: Record<'heights' | 'widths', number[]> = { heights: [], widths: [] }
    for (let first = 0; first < LOADS; first += LOADS_AT_ONCE) {
      const browser = await chromium.launch({ headless: true })
      try {
        const pages = await Promise.all(Array.from({ length: LOADS_AT_ONCE }, (_, index) =>
          openSession(browser, scaffold.authenticatedUrl, platform, first + index + 1)))
        // Playwright drives every page at once; one trace covers all of them.
        const changeAll = async (changed: keyof typeof peaks, act: (page: Page) => Promise<unknown>): Promise<void> => {
          await Promise.all(pages.map(settled))
          const { passes } = readPasses(await traceEvents(browser, RESTYLE_CATEGORIES, () => Promise.all(pages.map(async (page) => { await act(page); await settled(page) }))))
          const peak = Math.max(...passes)
          peaks[changed].push(peak)
          if (peak > LOADS_PASS_LIMIT) violations.push(`[${platform}] changed ${changed}, pages ${String(first + 1)} to ${String(first + LOADS_AT_ONCE)}: ${String(peak)} elements restyled in one pass, at most ${String(LOADS_PASS_LIMIT)} allowed`)
        }
        for (const page of pages) {
          await page.locator('[data-composer-input][contenteditable="true"]').last().click()
          await page.keyboard.press('a')
        }
        await changeAll('heights', async (page) => { for (let line = 0; line < 6; line++) await page.keyboard.press('Shift+Enter') })
        await changeAll('widths', page => page.setViewportSize({ ...VIEWPORT, width: RESIZE_WIDTHS[0]! }))
      } finally {
        await browser.close()
      }
    }
    console.log(JSON.stringify({ benchmark: 'transcript-restyle-browser/loads', platform, loads: LOADS, peaks }))
  })))
})
