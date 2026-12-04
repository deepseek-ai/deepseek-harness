/** Required browser budget for Cordis allocation while opening and paging a Tool-heavy history. */
import { chromium, type CDPSession, type Page } from 'playwright'
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping'
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold } from '../../apps/web/tests/scaffold.ts'
import { newEnglishPage } from '../../apps/web/tests/support.ts'
import { HISTORY_TURNS, SESSION_ID, TOOL_RESULTS, syntheticHistory } from './synthetic-history.ts'

const SAMPLES = 2
const TAIL = '[data-chat-flow-key^="9:turn-tail"]'
/** Bytes between heap samples: about 10,000 samples of the healthy amount keep sampling noise below 1% of the calibrated ranges. */
const SAMPLING_INTERVAL_BYTES = 4096
/** Count every sampled allocation, including objects that a garbage collection freed before the profile stopped. */
const SAMPLING = { samplingInterval: SAMPLING_INTERVAL_BYTES, includeObjectsCollectedByMinorGC: true, includeObjectsCollectedByMajorGC: true }
/**
 * Cordis-attributed allocation while opening the Session and loading every older page. A healthy build allocates
 * about 38 MiB; one Cordis listener registration per Tool row raises it to about 121 MiB.
 */
const CORDIS_ALLOCATION_BUDGET_MIB = 64
/** Boot allocates tens of MiB in Cordis; less means the frames were not attributed and the budget would pass vacuously. */
const BOOT_ATTRIBUTION_FLOOR_MIB = 1
const CORDIS_SOURCE = 'vendor/cordis/'

/** The fields read from Chromium's sampling heap profile node. */
interface AllocationNode {
  callFrame: { url: string; lineNumber: number; columnNumber: number }
  selfSize: number
  children: AllocationNode[]
}

interface AllocationSummary {
  allocatedMib: number
  cordisMib: number
}

function expectCordisAllocationWithinBudget(mib: number): void {
  expect(mib, 'Cordis-attributed MiB while opening and paging').toBeLessThanOrEqual(CORDIS_ALLOCATION_BUDGET_MIB)
}

async function painted(page: Page): Promise<void> {
  // Two rAF callbacks include a rendering opportunity, not a GPU presentation timestamp.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

/** Read each served script's source map once. Cordis is bundled in the Web shell, whose scripts have maps; a script without one attributes nothing to Cordis. */
function sourceMaps(scaffold: WebScaffold): (url: string) => Promise<TraceMap | undefined> {
  const maps = new Map<string, Promise<TraceMap | undefined>>()
  return (url) => {
    let map = maps.get(url)
    if (map === undefined) {
      map = scaffold.hostFetch(`${new URL(url).pathname}.map`).then(async response => response.ok ? new TraceMap(await response.text()) : undefined)
      maps.set(url, map)
    }
    return map
  }
}

/**
 * Sum sampled allocation, and the part whose nearest script frame maps to Cordis source. Builtin frames such as
 * the `Error` constructor have no URL, so they take the category of the script frame that called them.
 */
async function summarize(head: AllocationNode, origin: string, mapOf: (url: string) => Promise<TraceMap | undefined>): Promise<AllocationSummary> {
  let allocated = 0
  let cordis = 0
  const visit = async (node: AllocationNode, inherited: boolean): Promise<void> => {
    const { url, lineNumber, columnNumber } = node.callFrame
    let own = inherited
    if (url !== '') {
      const map = url.startsWith(origin) ? await mapOf(url) : undefined
      own = map !== undefined && (originalPositionFor(map, { line: lineNumber + 1, column: columnNumber }).source?.includes(CORDIS_SOURCE) ?? false)
    }
    allocated += node.selfSize
    if (own) cordis += node.selfSize
    for (const child of node.children) await visit(child, own)
  }
  await visit(head, false)
  return { allocatedMib: allocated / 1048576, cordisMib: cordis / 1048576 }
}

async function sampled(cdp: CDPSession, summarizeHead: (head: AllocationNode) => Promise<AllocationSummary>, action: () => Promise<void>): Promise<AllocationSummary> {
  await cdp.send('HeapProfiler.startSampling', SAMPLING)
  await action()
  const { profile } = await cdp.send('HeapProfiler.stopSampling')
  return summarizeHead(profile.head)
}

it('accepts recorded healthy samples and rejects per-row Cordis listeners', () => {
  // Local macOS arm64 Chromium samples of open plus paging. Every Tool row registers its own Cordis listener in the base
  // build, with and without the deferred proxy stack; the healthy build registers one shared listener.
  for (const mib of [199.3, 199.8, 197.9, 198.5, 198.4, 198.9]) expect(() => { expectCordisAllocationWithinBudget(mib) }).toThrow()
  for (const mib of [121.2, 121.0, 120.6, 120.8]) expect(() => { expectCordisAllocationWithinBudget(mib) }).toThrow()
  for (const mib of [38.1, 37.8, 38.7, 37.8, 38.0, 37.9, 37.2, 37.8]) expectCordisAllocationWithinBudget(mib)
})

it('opens and pages a Tool-heavy history within the Cordis allocation budget', async () => {
  if (webSnapshotMode() !== 'replay') throw new Error('browser benchmarks require keyless replay mode')
  const samples: { boot: AllocationSummary; open: AllocationSummary; paging: AllocationSummary; toolRows: number; cordisMib: number }[] = []
  const memory = new Context()
  let history: string
  try {
    await memory.plugin(MemorySessionDataService)
    history = await syntheticHistory(memory)
  } finally {
    await memory.fiber.dispose()
  }
  for (let sample = 0; sample < SAMPLES; sample++) {
    const failures: unknown[] = []
    const scaffold = await launchWebScaffold()
    try {
      await seedSession(scaffold, history, SESSION_ID)
      const browser = await chromium.launch({ headless: true })
      try {
        const page = await newEnglishPage(browser)
        const consoleWatch = watchConsole(page)
        page.setDefaultTimeout(60_000)
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('HeapProfiler.enable')
        const mapOf = sourceMaps(scaffold)
        const summarizeHead = (head: AllocationNode) => summarize(head, scaffold.baseUrl, mapOf)
        const boot = await sampled(cdp, summarizeHead, async () => {
          await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
          await page.getByRole('treeitem').first().waitFor()
        })
        expect(new URL(page.url()).origin).toBe(scaffold.baseUrl)
        await page.getByRole('treeitem').first().click()
        const result = page.getByRole('treeitem').nth(1)
        await result.waitFor()
        await painted(page)
        const open = await sampled(cdp, summarizeHead, async () => {
          await result.click()
          await page.locator(TAIL).last().waitFor()
          await page.locator('[data-composer-input][contenteditable="true"]').last().waitFor()
          await painted(page)
        })
        let turns = await page.locator(TAIL).count()
        expect(turns).toBeLessThan(HISTORY_TURNS)
        const paging = await sampled(cdp, summarizeHead, async () => {
          while (turns < HISTORY_TURNS) {
            const previous = turns
            await page.getByRole('button', { name: 'Load earlier', exact: true }).click()
            await page.waitForFunction(({ selector, previous }) => document.querySelectorAll(selector).length > previous, { selector: TAIL, previous })
            await painted(page)
            turns = await page.locator(TAIL).count()
          }
        })
        expect(turns).toBe(HISTORY_TURNS)
        const toolRows = await page.locator('[data-tool], [data-sample]').count()
        expect(toolRows, 'rendered Tool rows').toBe(TOOL_RESULTS)
        samples.push({ boot, open, paging, toolRows, cordisMib: open.cordisMib + paging.cordisMib })
        console.log(JSON.stringify({ benchmark: 'tool-history-browser/sample', sample, browser: browser.version(), ...samples.at(-1) }))
        expect(consoleWatch.pageErrors).toEqual([])
      } catch (error) { failures.push(error) } finally {
        await browser.close().catch((error: unknown) => failures.push(error))
      }
    } catch (error) { failures.push(error) } finally {
      await scaffold.close().catch((error: unknown) => failures.push(error))
    }
    if (failures.length > 0) throw new AggregateError(failures, 'browser benchmark failed')
  }
  console.log(JSON.stringify({ benchmark: 'tool-history-browser/summary', turns: HISTORY_TURNS, toolResults: TOOL_RESULTS, budgetMib: CORDIS_ALLOCATION_BUDGET_MIB, cordisMib: samples.map(sample => sample.cordisMib) }))
  for (const { boot, cordisMib } of samples) {
    expect(boot.cordisMib, 'Cordis-attributed MiB during boot').toBeGreaterThanOrEqual(BOOT_ATTRIBUTION_FLOOR_MIB)
    expectCordisAllocationWithinBudget(cordisMib)
  }
})
