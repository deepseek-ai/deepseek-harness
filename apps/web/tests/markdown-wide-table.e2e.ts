// CSS table sizing and native overflow require a browser. The keyless Session
// fixture covers fitting, wrapping, and scrolling tables; its golden records
// relative geometry rather than platform-specific pixel widths.
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium, webkit } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  SESSION_FORMAT_VERSION,
} from '@deepseek-ai/dsh-session'
import { openSyntheticSession } from './synthetic-session.ts'
import type {} from '@deepseek-ai/dsh-session-title'
import {
  assertFixtureInventory,
  compareOrRefreshGolden,
  launchWebScaffold,
  seedSession,
  watchConsole,
  webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/markdown-wide-table', import.meta.url))
const GEOMETRY_EXPECTED = fileURLToPath(
  new URL('./expected/markdown-wide-table/geometry.expected.md', import.meta.url),
)
const MODE = webSnapshotMode()
const SEED_ID = 'markdown-wide-table-web-e2e'
/** Painted into the final paragraph; the open barrier waits for it. */
const TAIL_MARKER = 'MWT_TABLES_DONE'

/**
 * First-header-cell markers identify each table without depending on CSS
 * module hashes or DOM order.
 */
const FILL_MARKER = 'MWT_FILL_C1'
const WIDE_MARKER = 'MWT_WIDE_C01'
const WRAP_MARKER = 'MWT_WRAP_C1'
const LONG_CELL_MARKER = 'MWT_LONGCELL_F1'
const SHORT_MARKER = 'MWT_SHORT_C1'
const LISTED_MARKER = 'MWT_LISTED_C1'
const MARKERS = [FILL_MARKER, WRAP_MARKER, WIDE_MARKER, LONG_CELL_MARKER]
/** Golden-facing names, in {@link MARKERS} order. */
const TABLE_NAMES = ['fill', 'wrap-first', 'many-column', 'long-cell']

/** The sidebar stays collapsed; the narrow stop is below the five-column minimum. */
const WIDTHS = [1680, 1100, 640]
const PROSE = 'Markdown tables exercise the wide-table layout rules.'

/** A sentence long enough that three of them cannot sit unwrapped in the 748px column. */
const SENTENCE = 'This cell carries one full sentence so the unwrapped table is far wider than the message column.'
/** Unbroken path-like token (no scheme, so GFM does not autolink it and no anchor joins the tab order). */
const LONG_TOKEN = 'workspace/deepseek-harness/packages/client/ui-primitives/src/client/markdown/render.tsx/'.repeat(3)
const CJK_SENTENCE = '这个单元格包含一段较长的中文说明，用来验证长内容在窄列宽下按最小可读宽度换行而不是把列压缩到无法阅读。'

/** The assistant markdown includes fitting and overflowing wide tables. */
function tablesMarkdown(): string {
  const wideHeader = [WIDE_MARKER, ...Array.from({ length: 11 }, (_, i) => `C${String(i + 2).padStart(2, '0')}`)]
  const wideRow = (row: number): string[] =>
    Array.from({ length: 12 }, (_, i) => `v${String(row)}${String(i + 1).padStart(2, '0')}`)
  return [
    PROSE,
    '',
    `| ${SHORT_MARKER} | C2 | C3 | C4 |`,
    '| --- | --- | --- | --- |',
    '| 1 | 2 | 3 | 4 |',
    '| 5 | 6 | 7 | 8 |',
    '',
    'The paragraph after the short table stays in place.',
    '',
    `| ${FILL_MARKER} | Current approach | Proposed approach |`,
    '| --- | --- | --- |',
    `| Rendering | ${SENTENCE} | ${SENTENCE} |`,
    `| Memory | ${SENTENCE} | ${SENTENCE} |`,
    '',
    `| ${WRAP_MARKER} | Rendering | Storage | Result | Follow-up |`,
    '| --- | --- | --- | --- | --- |',
    `| Chat | ${SENTENCE} | ${CJK_SENTENCE} | \`${LONG_TOKEN}\` | Reach the last column |`,
    '',
    '[Keyboard scroll start](https://example.com/table)',
    '',
    `| ${wideHeader.join(' | ')} |`,
    `|${' --- |'.repeat(12)}`,
    `| ${wideRow(1).join(' | ')} |`,
    `| ${wideRow(2).join(' | ')} |`,
    '',
    '- A list item holds a short wide table:',
    '',
    `  | ${LISTED_MARKER} | C2 | C3 | C4 |`,
    '  | --- | --- | --- | --- |',
    '  | 1 | 2 | 3 | 4 |',
    '',
    `| ${LONG_CELL_MARKER} | Value |`,
    '| --- | --- |',
    `| path | ${LONG_TOKEN} |`,
    `| 说明 | ${CJK_SENTENCE} |`,
    '',
    TAIL_MARKER,
  ].join('\n')
}

/** Build one closed session fixture carrying the tables. */
async function wideTableFixture(): Promise<string> {
  await using fixture = await openSyntheticSession('markdown-wide-table-source')
  const { session } = fixture
  const eventTimeOrigin = new Date().setHours(12, 0, 0, 0)
  session.append('turn/start', { turn: 1 })
  const user = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Show the wide-table layout scenarios.' }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('session/title', {
    title: 'Markdown wide tables',
    messageSeqs: [user.seq],
    source: { kind: 'fallback' },
  })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'text', text: tablesMarkdown() }],
      source: { kind: 'model', provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const header = {
    type: 'session',
    version: SESSION_FORMAT_VERSION,
    id: '{{sessionId}}',
    createdAt: 0,
    cwd: '{{cwd}}',
    isSeeded: false,
    delegationDepth: 0,
  }
  return [
    JSON.stringify(header),
    // Spaced event times, as the sibling markdown fixtures pin them.
    ...session.snapshotEvents().map(event => JSON.stringify({
      ...event,
      time: eventTimeOrigin + event.seq * 1_000,
    })),
    '',
  ].join('\n')
}

/** One table's layout relations at the current viewport. */
interface TableReading {
  /** Identifying first-header-cell marker. */
  marker: string
  /** `scrollWidth - clientWidth` of the wrapper: the residual horizontal scroll. */
  overflow: number
  /** Wrapper content width. */
  clientWidth: number
  /** The wrapper's left and right edges, which also bound the scrollbar. */
  wrapperLeft: number
  wrapperRight: number
  /** The table's edges at its initial scroll position. */
  tableLeft: number
  tableRight: number
  /** Visible line fragments of the second body cell's plain text. */
  textLines: number
}

/** Read prose and table bounds together before scrollbars or layout can change. */
function readStop(page: Page, width: number, markers: string[] = MARKERS): Promise<TableStop> {
  return page.getByText(PROSE, { exact: true }).evaluate((prose, { width, markers }) => {
    const wrappers = [...prose.parentElement!.querySelectorAll<HTMLElement>('[class*="tableScroll"]')]
    const tables = markers.map((marker) => {
      const wrapper = wrappers.find(candidate => candidate.textContent?.includes(marker) ?? false)
      if (wrapper === undefined) throw new Error(`table wrapper ${marker} not rendered`)
      const table = wrapper.querySelector('table')
      if (table === null) throw new Error(`table ${marker} not rendered`)
      const { left, right } = wrapper.getBoundingClientRect()
      const { left: tableLeft, right: tableRight } = table.getBoundingClientRect()
      const cell = table.querySelector('tbody tr:first-child td:nth-child(2)')!
      const text = document.createRange()
      text.selectNodeContents(cell)
      return {
        marker,
        overflow: wrapper.scrollWidth - wrapper.clientWidth,
        clientWidth: wrapper.clientWidth,
        wrapperLeft: left,
        wrapperRight: right,
        tableLeft,
        tableRight,
        textLines: text.getClientRects().length,
      }
    })
    const { left, right } = prose.getBoundingClientRect()
    return { width, prose: { left, right }, tables }
  }, { width, markers })
}

/** The prose and table readings at one viewport width. */
interface TableStop {
  width: number
  tables: TableReading[]
  prose: { left: number; right: number }
}

/**
 * Wait for collapsed columns, completed grid transitions, and the
 * ConversationRoot ResizeObserver's width publication before measuring tables.
 * @param target - the page whose frame to read.
 */
async function awaitTableLayout(target: Page): Promise<void> {
  await target.evaluate(async () => { await document.fonts.ready })
  await target.waitForFunction(() => {
    const element = document.querySelector('[data-sidebar-collapsed][data-rightbar-collapsed]')
    if (element === null) return false
    const tracks = getComputedStyle(element).gridTemplateColumns.split(' ').map(Number.parseFloat)
    const body = element.querySelector<HTMLElement>('div[data-phase] [data-conversation-content]')
    // Desktop retains the rail; the mobile drawer leaves the whole width to the transcript.
    return tracks[0] === (element.hasAttribute('data-sidebar-drawer') ? 0 : 56) && tracks.at(-1) === 0
      && element.getAnimations().every(animation =>
        animation.playState === 'finished' || animation.playState === 'idle')
      && body !== null
      && body.style.getPropertyValue('--dsh-conversation-column-width') === `${String(body.offsetWidth)}px`
  }, undefined, { timeout: 10_000 })
}

/** Subpixel layout and integer scroll dimensions can differ by one CSS pixel. */
function withinProse(table: TableReading, prose: TableStop['prose']): boolean {
  return Math.abs(table.wrapperLeft - prose.left) <= 1 && table.wrapperRight <= prose.right + 1
}

function renderGeometry(stops: TableStop[]): string {
  return [
    '# Markdown table layout',
    '',
    '| viewport | table | inside the prose column | scrolls | second cell wraps |',
    '| --- | --- | --- | --- | --- |',
    ...stops.flatMap(({ width, tables, prose }) => tables.map((table, index) =>
      `| ${String(width)}px | ${TABLE_NAMES[index]} | ${String(withinProse(table, prose))} `
      + `| ${String(table.overflow > 1)} | ${String(table.textLines > 1)} |`,
    )),
  ].join('\n')
}

describe('web e2e: Markdown tables wrap before scrolling inside the message column', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    await seedSession(scaffold, await wideTableFixture(), SEED_ID)
    // The geometry assertions include the space occupied by native scrollbars.
    browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] })
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    const groupRow = page.locator('[role="treeitem"]').first()
    await groupRow.waitFor({ timeout: 15_000 })
    await groupRow.click()
    const sessionRow = page.locator('[role="treeitem"]').nth(1)
    await sessionRow.waitFor({ timeout: 10_000 })
    await sessionRow.click()
    await page.getByText(TAIL_MARKER, { exact: true }).waitFor({ timeout: 15_000 })
    // Leave enough space beside the reply on desktop to detect a breakout.
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
    await awaitTableLayout(page)
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  const settleAt = async (width: number): Promise<void> => {
    await page.setViewportSize({ width, height: 900 })
    await awaitTableLayout(page)
  }

  /** Sweep once; every assertion reads the same measurement. */
  let swept: Promise<TableStop[]> | undefined
  const sweep = (): Promise<TableStop[]> => {
    swept ??= (async () => {
      const stops: TableStop[] = []
      for (const width of WIDTHS) {
        await settleAt(width)
        stops.push(await readStop(page, width))
      }
      return stops
    })()
    return swept
  }

  it('wraps long cells first and scrolls only where the columns no longer fit', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-wide-table'))
    const stops = await sweep()
    for (const { width, prose, tables } of stops) {
      const [fill, wrapped, wide, longCell] = tables
      expect(fill!.overflow, `fill at ${String(width)}px`).toBeLessThanOrEqual(1)
      expect(longCell!.overflow, `long cell at ${String(width)}px`).toBeLessThanOrEqual(1)
      expect(wrapped!.textLines, `wraps at ${String(width)}px`).toBeGreaterThan(1)
      const narrow = width === WIDTHS.at(-1)
      expect(wrapped!.overflow > 1, `five-column scroll at ${String(width)}px`).toBe(narrow)
      if (!narrow) expect(Math.abs(wrapped!.tableRight - prose.right)).toBeLessThanOrEqual(1)
      expect(wide!.overflow, `many-column scroll at ${String(width)}px`).toBeGreaterThan(1)
      for (const table of tables) {
        expect(withinProse(table, prose), `${String(width)}px: ${JSON.stringify({ table, prose })}`).toBe(true)
        expect(Math.abs(table.tableLeft - prose.left), `table start at ${String(width)}px`).toBeLessThanOrEqual(1)
      }
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('keeps a wide table in a list at the list indentation', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-wide-table-listed'))
    await sweep()
    await settleAt(1680)
    const { tables: [fill, listed] } = await readStop(page, 1680, [FILL_MARKER, LISTED_MARKER])
    // The item's content edge: its inline-start padding separates the marker from the text.
    const item = await page.locator('li', { hasText: LISTED_MARKER }).evaluate((element) => {
      const { left, right } = element.getBoundingClientRect()
      return { left: left + Number.parseFloat(getComputedStyle(element).paddingLeft), right }
    })
    expect(item.left).toBeGreaterThan(fill!.tableLeft + 8)
    expect(withinProse(listed!, item)).toBe(true)
    expect(Math.abs(listed!.tableLeft - item.left)).toBeLessThanOrEqual(1)
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('keeps the wide table keyboard-scrollable', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-wide-table-keyboard'))
    await sweep()
    await settleAt(1680)
    const wide = page.locator('[class*="tableScroll"]', { hasText: WIDE_MARKER })
    await page.getByRole('link', { name: 'Keyboard scroll start', exact: true }).focus()
    await page.keyboard.press('Tab')
    expect(await wide.evaluate(element => element.matches(':focus-visible'))).toBe(true)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => wide.evaluate(element => element.scrollLeft), { timeout: 5_000 })
      .toBeGreaterThan(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it.each(['chromium', 'webkit'] as const)('keeps wide tables horizontally scrollable without hover in %s', async (engine) => {
    const touchBrowser = await ({ chromium, webkit })[engine].launch()
    onTestFinished(() => touchBrowser.close())
    // Mobile WebKit has no wheel driver; touch emulation also disables hover in its desktop viewport.
    const context = await touchBrowser.newContext({
      viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: engine === 'chromium', locale: 'en-US',
    })
    const touchPage = await context.newPage()
    const touchConsole = watchConsole(touchPage)
    onTestFailed(() => saveFailureShot(touchPage, `markdown-wide-table-touch-${engine}`))
    await touchPage.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const group = touchPage.getByRole('treeitem').first()
    await touchPage.getByRole('button', { name: 'Open sidebar', exact: true }).first().click()
    await group.click()
    await touchPage.getByRole('treeitem').filter({ hasText: 'Markdown wide tables' }).click()
    await touchPage.getByText(TAIL_MARKER, { exact: true }).waitFor()
    expect(await touchPage.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false)
    const wide = touchPage.locator('[class*="tableScroll"]', { hasText: WRAP_MARKER })
    await wide.scrollIntoViewIfNeeded()
    const { tables, prose } = await readStop(touchPage, 390)
    expect(withinProse(tables[1]!, prose)).toBe(true)
    expect(await wide.evaluate(element => ({
      overflow: getComputedStyle(element).overflowX,
      overflowing: element.scrollWidth > element.clientWidth,
      focused: element.matches(':focus-visible'),
    }))).toEqual({ overflow: 'auto', overflowing: true, focused: false })
    const box = await wide.boundingBox()
    if (box === null) throw new Error('Wide table is not visible')
    // A wheel input must scroll the native overflow container without hover or focus.
    // Assigning scrollLeft would also work with overflow:hidden and miss this regression.
    await touchPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await touchPage.mouse.wheel(5_000, 0)
    await expect.poll(() => wide.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
    await expect.poll(() => wide.evaluate((element) => {
      const last = element.querySelector('thead th:last-child')!
      return last.getBoundingClientRect().right <= element.getBoundingClientRect().right + 1
    })).toBe(true)
    expect(await touchPage.locator('[data-conversation-scroll]').evaluate(element => element.scrollLeft)).toBe(0)
    expect(await touchPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect(touchConsole.pageErrors).toEqual([])
  })

  it('keeps the wide table natively scrollable without changing its height on hover', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-wide-table-scrollbar'))
    await sweep()
    await settleAt(1680)
    const wide = page.locator('[class*="tableScroll"]', { hasText: WIDE_MARKER })
    const geometry = () => wide.evaluate(element => ({
      height: element.getBoundingClientRect().height,
      overflow: getComputedStyle(element).overflowX,
    }))
    await page.mouse.move(4, 4)
    await wide.evaluate((element) => { element.blur() })
    const resting = await geometry()
    expect(resting.overflow).toBe('auto')
    await wide.hover()
    expect(await geometry()).toEqual(resting)
    await page.mouse.move(4, 4)
    expect(await geometry()).toEqual(resting)
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('keeps a fitting wide table and its following paragraph stationary during interaction', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-short-table-height'))
    await settleAt(1680)
    const short = page.locator('[class*="tableScroll"]', { hasText: SHORT_MARKER })
    await short.evaluate((element) => { element.scrollIntoView({ block: 'center', behavior: 'instant' }) })
    await page.mouse.move(4, 4)
    await short.evaluate((element) => { element.blur() })
    const fit = await short.evaluate((element) => {
      const table = element.querySelector('table')!
      return {
        spare: element.clientWidth - table.getBoundingClientRect().width,
        overflow: element.scrollWidth - element.clientWidth,
      }
    })
    expect(fit.spare).toBeGreaterThan(1)
    expect(fit.overflow).toBeLessThanOrEqual(1)
    const position = () => short.evaluate((element) => {
      const following = element.nextElementSibling
      if (following === null) throw new Error('short table has no following paragraph')
      return {
        height: element.getBoundingClientRect().height,
        followingTop: following.getBoundingClientRect().top,
      }
    })
    const resting = await position()
    await short.hover()
    await expect.poll(position).toEqual(resting)
    await page.mouse.move(4, 4)
    await short.focus()
    expect(await short.evaluate(element => document.activeElement === element)).toBe(true)
    await expect.poll(position).toEqual(resting)
    await short.evaluate((element) => { element.blur() })
    await expect.poll(position).toEqual(resting)
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('keeps the width handle usable beside an overflowing table', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-width-handle-hit'))
    await settleAt(1680)
    const wide = page.locator('[class*="tableScroll"]', { hasText: WIDE_MARKER })
    await wide.evaluate((element) => { element.scrollIntoView({ block: 'center', behavior: 'instant' }) })
    const handle = page.locator('[data-width-handle="right"]')
    const [handleBox, tableBox] = await Promise.all([handle.boundingBox(), wide.boundingBox()])
    if (handleBox === null || tableBox === null) throw new Error('Missing width handle or table geometry')
    const x = handleBox.x + handleBox.width / 2
    const y = tableBox.y + tableBox.height / 2
    expect(await handle.evaluate((element, point) => document.elementFromPoint(point.x, point.y) === element, { x, y })).toBe(true)
    const before = await readStop(page, 1680)
    // Restore this page's width preference before the later viewport checks.
    onTestFinished(async () => {
      await page.evaluate(() => { localStorage.removeItem('dsh.conversation.contentWidth') })
      await settleAt(1679)
      await settleAt(1680)
    })
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 130, y)
    await page.mouse.up()
    await expect.poll(async () => (await readStop(page, 1680)).tables[1]!.clientWidth)
      .toBeLessThan(before.tables[1]!.clientWidth - 50)
    const resized = await readStop(page, 1680)
    const wrapped = resized.tables[1]!
    expect(wrapped.clientWidth).toBe(640)
    expect(withinProse(wrapped, resized.prose)).toBe(true)
    expect(wrapped.overflow, 'the five columns fit at the minimum dragged width').toBe(0)
    expect(wrapped.tableRight - wrapped.tableLeft)
      .toBeLessThan(before.tables[1]!.tableRight - before.tables[1]!.tableLeft - 50)
    expect(withinProse(resized.tables[2]!, resized.prose)).toBe(true)
    expect(resized.tables[2]!.overflow).toBeGreaterThan(1)
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('keeps the fill/scroll relations under page zoom', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-wide-table-zoom'))
    await sweep()
    await settleAt(1100)
    try {
      await page.evaluate(() => { document.documentElement.style.zoom = '1.25' })
      await expect.poll(async () => {
        const { tables, prose } = await readStop(page, 1100)
        return tables.every(table => withinProse(table, prose))
          && tables[1]!.textLines > 1 && tables[2]!.overflow > 1
      }, { timeout: 10_000 }).toBe(true)
    } finally {
      await page.evaluate(() => { document.documentElement.style.zoom = '' })
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('reports the same relations on a high-DPI page', async () => {
    const hidpiPage = await browser.newPage({
      viewport: { width: 1100, height: 900 },
      deviceScaleFactor: 2,
      locale: 'en-US',
    })
    const hidpiTripwire = watchConsole(hidpiPage)
    try {
      onTestFailed(() => saveFailureShot(hidpiPage, 'web-e2e-markdown-wide-table-hidpi'))
      await hidpiPage.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await hidpiPage.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      const groupRow = hidpiPage.locator('[role="treeitem"]').first()
      await groupRow.waitFor({ timeout: 15_000 })
      await groupRow.click()
      const sessionRow = hidpiPage.locator('[role="treeitem"]').nth(1)
      await sessionRow.waitFor({ timeout: 10_000 })
      await sessionRow.click()
      await hidpiPage.getByText(TAIL_MARKER, { exact: true }).waitFor({ timeout: 15_000 })
      await hidpiPage.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
      await awaitTableLayout(hidpiPage)
      const readings = await readStop(hidpiPage, 1100)
      const baseline = (await sweep()).find(stop => stop.width === 1100)!
      expect(renderGeometry([readings])).toBe(renderGeometry([baseline]))
      expect(hidpiTripwire.pageErrors).toEqual([])
    } finally {
      await hidpiPage.close()
    }
  }, 120_000)

  it('matches the committed geometry golden', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-markdown-wide-table-golden'))
    const stops = await sweep()
    await compareOrRefreshGolden(GEOMETRY_EXPECTED, renderGeometry(stops), MODE)
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('commits exactly the fixtures it reads', async () => {
    // No model calls, so no replay log: the golden is the whole inventory.
    await assertFixtureInventory(SNAPSHOT_DIR, ['geometry.expected.md'])
  })

  it.skipIf(MODE === 'record')('issued zero model calls and stayed clean', () => {
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
  })
})
