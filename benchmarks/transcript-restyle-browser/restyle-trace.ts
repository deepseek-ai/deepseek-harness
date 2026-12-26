/** Count the elements Chromium restyles, and its layouts, while a page action runs. */
import type { Browser, CDPSession, Page } from 'playwright'

/** The second category emits one `StyleResolver::ResolveStyle` event per element whose style is computed. */
const CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking']
const RESOLVE_STYLE = 'StyleResolver::ResolveStyle'
/** Room for several passes over every element of the page. */
const BUFFER_KB = 1_000_000

/** The fields read from a Chromium trace event. */
export interface TraceEvent {
  name: string
  ph: string
  pid: number
  ts: number
  dur?: number
  args?: { data?: { nodeId?: number } }
}

/** Chromium dropped events of a trace, so counts from it would be too low. */
export class DroppedTraceEvents extends Error {}

/** Work Chromium did for one page action. */
export interface RestyleSummary {
  /** Elements restyled by each style pass or layout that restyled any, in time order. */
  passes: number[]
  /** The same passes without the elements that the action inserted; equals `passes` when those are not told apart. */
  existing: number[]
  layouts: number
  /** Durations include the cost of the per-element trace events, which can exceed the styling itself ten times. */
  tracedStyleMs: number
  tracedLayoutMs: number
}

/**
 * Count style computations per pass, and layouts.
 *
 * `UpdateLayoutTree.elementCount` is not used: Chromium computes the styles below a size container whose own
 * layout changed inside the following `Layout`, and that count leaves them out. Styles computed outside both
 * are ignored; Playwright's accessible-name lookup reads two pseudo-elements of every element that way.
 * @param events - trace events of one or more pages.
 * @param before - ids of the elements that existed before the action, from {@link elementIds}.
 * @returns the counted work.
 */
export function summarizeRestyles(events: readonly TraceEvent[], before?: ReadonlySet<number>): RestyleSummary {
  const spans = events.flatMap(({ ph, name, pid, ts, dur }) =>
    ph === 'X' && dur !== undefined && (name === 'UpdateLayoutTree' || name === 'Layout') ? [{ name, pid, ts, dur, restyled: 0, existing: 0 }] : [],
  ).sort((a, b) => a.ts - b.ts)
  // Each page has a renderer process of its own, whose passes do not overlap.
  const resolved = Map.groupBy(events.filter(event => event.name === RESOLVE_STYLE), event => event.pid)
  for (const [pid, own] of Map.groupBy(spans, span => span.pid)) {
    let index = 0
    for (const { ts, args } of (resolved.get(pid) ?? []).sort((a, b) => a.ts - b.ts)) {
      while (index < own.length && own[index]!.ts + own[index]!.dur < ts) index++
      const span = own[index]
      if (span === undefined || span.ts > ts) continue
      span.restyled++
      if (before === undefined || before.has(args?.data?.nodeId ?? 0)) span.existing++
    }
  }
  const ms = (name: string): number => spans.reduce((total, span) => span.name === name ? total + span.dur : total, 0) / 1000
  const restyling = spans.filter(span => span.restyled > 0)
  return {
    passes: restyling.map(span => span.restyled), existing: restyling.map(span => span.existing),
    layouts: spans.filter(span => span.name === 'Layout').length,
    tracedStyleMs: ms('UpdateLayoutTree'), tracedLayoutMs: ms('Layout'),
  }
}

type ProtocolNode = Awaited<ReturnType<typeof readDocument>>['root']
const readDocument = (session: CDPSession) => session.send('DOM.getDocument', { depth: -1 })

/**
 * Identify the elements of a page as style trace events do.
 * @param page - page at rest.
 * @returns the ids of its elements.
 */
export async function elementIds(page: Page): Promise<Set<number>> {
  const session = await page.context().newCDPSession(page)
  try {
    const ids = new Set<number>()
    const visit = (node: ProtocolNode): void => {
      ids.add(node.backendNodeId)
      node.children?.forEach(visit)
    }
    visit((await readDocument(session)).root)
    return ids
  } finally {
    await session.detach()
  }
}

/**
 * Trace a browser while an action runs.
 * @param browser - browser with the pages to measure.
 * @param action - work to trace; the trace stops when it settles.
 * @param before - ids of the elements that existed before the action, to count them apart from inserted ones.
 * @returns the counted work.
 * @throws {DroppedTraceEvents} If Chromium dropped trace events.
 * @throws If Chromium recorded no style computation at all.
 */
export async function traceRestyles(browser: Browser, action: () => Promise<unknown>, before?: ReadonlySet<number>): Promise<RestyleSummary> {
  const session = await browser.newBrowserCDPSession()
  try {
    const events: TraceEvent[] = []
    session.on('Tracing.dataCollected', ({ value }) => {
      // The protocol types declare every trace event field as a string.
      for (const event of value as object[] as TraceEvent[]) {
        if (event.ph === 'X' || event.name === RESOLVE_STYLE) events.push(event)
      }
    })
    const lost = new Promise<boolean>((resolve) => {
      session.once('Tracing.tracingComplete', ({ dataLossOccurred }) => { resolve(dataLossOccurred) })
    })
    await session.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { recordMode: 'recordUntilFull', traceBufferSizeInKb: BUFFER_KB, includedCategories: CATEGORIES, excludedCategories: ['*'] },
    })
    try { await action() } finally { await session.send('Tracing.end') }
    if (await lost) throw new DroppedTraceEvents('Chromium dropped trace events')
    if (!events.some(event => event.name === RESOLVE_STYLE)) throw new Error(`Chromium reported no ${RESOLVE_STYLE} event`)
    return summarizeRestyles(events, before)
  } finally {
    await session.detach()
  }
}
