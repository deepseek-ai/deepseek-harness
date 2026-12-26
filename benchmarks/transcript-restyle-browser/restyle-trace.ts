/** Read from Chromium's traces which elements a page action restyles, and which `:has()` rules it evaluates. */
import type { Browser, Page } from 'playwright'

/** The trace categories that {@link readRestyles} and {@link readPasses} need. */
export const RESTYLE_CATEGORIES = [
  'devtools.timeline',
  // `StyleResolver::ResolveStyle` for each element or pseudo-element whose style is computed, and what invalidated it.
  'disabled-by-default-devtools.timeline.invalidationTracking',
]
/** Those that {@link readHasRules} needs too: `SelectorStats` says how often each selector was evaluated. */
export const CATEGORIES = [...RESTYLE_CATEGORIES, 'disabled-by-default-blink.debug']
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
  args?: {
    data?: { nodeId?: number, pseudoId?: number, reason?: string, selectors?: { selector: string }[] }
    /** Absent when an update matched no selector, for example because it only removed an element. */
    selector_stats?: { selector_timings: { selector: string, match_attempts: number, fast_reject_count: number, style_sheet_id: string }[] }
    /** Chromium's own counts of a `Document::updateStyle`. */
    counters?: { elementsStyled: number }
  }
}

/** Chromium dropped events of a trace, so it would miss work. */
export class DroppedTraceEvents extends Error {}

/** One element whose style Chromium computed again. */
export interface Restyle {
  times: number
  /** Why Chromium invalidated the element itself, for example `ViewportUnits`; empty when it only inherited a change. */
  reasons: Set<string>
  /** Selectors that invalidated it, without the build hash of their class names. */
  selectors: Set<string>
}

/**
 * Trace a browser while an action runs.
 * @param browser - browser with the pages to measure.
 * @param categories - Chromium trace categories to record.
 * @param action - work to trace; the trace stops when it settles.
 * @returns the complete events, the style computations, and what invalidated styles.
 * @throws {DroppedTraceEvents} If Chromium dropped trace events.
 */
export async function traceEvents(browser: Browser, categories: string[], action: () => Promise<unknown>): Promise<TraceEvent[]> {
  const session = await browser.newBrowserCDPSession()
  try {
    const events: TraceEvent[] = []
    session.on('Tracing.dataCollected', ({ value }) => {
      // The protocol types declare every trace event field as a string.
      for (const event of value as object[] as TraceEvent[]) {
        if (event.ph === 'X' || event.name === RESOLVE_STYLE || event.name.endsWith('InvalidationTracking')) events.push(event)
      }
    })
    const lost = new Promise<boolean>((resolve) => {
      session.once('Tracing.tracingComplete', ({ dataLossOccurred }) => { resolve(dataLossOccurred) })
    })
    await session.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { recordMode: 'recordUntilFull', traceBufferSizeInKb: BUFFER_KB, includedCategories: categories, excludedCategories: ['*'] },
    })
    try { await action() } finally { await session.send('Tracing.end') }
    if (await lost) throw new DroppedTraceEvents('Chromium dropped trace events')
    return events
  } finally {
    await session.detach()
  }
}

/**
 * Make one more style update. Chromium reports the selectors that it evaluated during a layout only with the next one,
 * so a trace that ends without it misses them.
 * @param page - page at rest; only the style of its <head> changes.
 */
export async function reportLayoutSelectors(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.head.style.opacity = document.head.style.opacity === '0' ? '1' : '0'
    document.body.getBoundingClientRect()
  })
}

/** Remove the build hash from CSS module class names: `.a1B2c3_row` becomes `.row`. */
const withoutHashes = (selector: string): string => selector.replace(/\.(_?[A-Za-z0-9_-]{6})_([A-Za-z][\w-]*)/g, '.$2')

/**
 * Find the elements that Chromium styled.
 *
 * `UpdateLayoutTree.elementCount` is not used: Chromium computes the styles below a size container whose own layout
 * changed inside the following `Layout`, and that count leaves them out. The parts of a custom scrollbar are left out
 * here, because Chromium styles them after every layout of their element.
 * @param events - trace events of one page.
 * @returns each styled element or pseudo-element, by its backend node id.
 */
export function readRestyles(events: readonly TraceEvent[]): Map<number, Restyle> {
  const restyles = new Map<number, Restyle>()
  for (const { name, args } of events) {
    const data = args?.data
    if (name !== RESOLVE_STYLE || data?.nodeId === undefined || (data.pseudoId ?? 0) !== 0) continue
    const restyle = restyles.get(data.nodeId) ?? { times: 0, reasons: new Set(), selectors: new Set() }
    restyle.times++
    restyles.set(data.nodeId, restyle)
  }
  for (const { name, args } of events) {
    // `ScheduleStyleInvalidationTracking` names candidates, most of which Chromium then leaves alone.
    if (!name.endsWith('InvalidationTracking') || name.startsWith('Schedule')) continue
    const { nodeId = 0, reason, selectors = [] } = args?.data ?? {}
    const restyle = restyles.get(nodeId)
    if (reason !== undefined) restyle?.reasons.add(reason)
    for (const { selector } of selectors) restyle?.selectors.add(withoutHashes(selector))
  }
  return restyles
}

/**
 * Find the `:has()` rules that Chromium evaluated for at least one element, whether or not they matched.
 * @param page - the traced page, to name the stylesheets.
 * @param events - its trace events, recorded through {@link reportLayoutSelectors}.
 * @param stylesheets - components the operation is meant to update.
 * @returns evaluations outside those stylesheets, by package, path and selector without build hashes.
 * @throws If the trace holds no selector statistics at all.
 */
export async function readHasRules(page: Page, events: readonly TraceEvent[], stylesheets: readonly string[] = []): Promise<Map<string, number>> {
  const statistics = events.filter(event => event.name === 'SelectorStats').flatMap(event => event.args?.selector_stats?.selector_timings ?? [])
  if (statistics.length === 0) throw new Error('Chromium reported no selector statistics')
  const evaluated = statistics.filter(({ selector, match_attempts, fast_reject_count }) => selector.includes(':has(') && match_attempts > fast_reject_count)
  const sheets = await stylesheetNames(page, new Set(evaluated.map(({ style_sheet_id }) => style_sheet_id)))
  const rules = new Map<string, number>()
  for (const { selector, match_attempts, fast_reject_count, style_sheet_id } of evaluated) {
    const sheet = sheets.get(style_sheet_id)!
    if (stylesheets.includes(sheet)) continue
    const rule = `${sheet} ${withoutHashes(selector)}`
    rules.set(rule, (rules.get(rule) ?? 0) + match_attempts - fast_reject_count)
  }
  return rules
}

/** Name stylesheets by the plugin and path that the build writes on their <style>, such as `ui-chat/src/client/chat/ChatView.module.css`. */
async function stylesheetNames(page: Page, ids: ReadonlySet<string>): Promise<Map<string, string>> {
  const names = new Map([...ids].map(id => [id, '(unnamed stylesheet)']))
  const session = await page.context().newCDPSession(page)
  try {
    const owners = new Map<string, number>()
    session.on('CSS.styleSheetAdded', ({ header }) => {
      if (ids.has(header.styleSheetId) && header.ownerNode !== undefined) owners.set(header.styleSheetId, header.ownerNode)
    })
    await session.send('DOM.enable')
    await session.send('CSS.enable')
    for (const [id, backendNodeId] of owners) {
      const { attributes = [] } = (await session.send('DOM.describeNode', { backendNodeId })).node
      const attribute = (name: string): string => attributes[attributes.indexOf(name) + 1] ?? ''
      if (attributes.includes('data-path')) names.set(id, `${attribute('data-plugin').replace(/^@deepseek-ai\/dsh-(client-)?/, '')}/${attribute('data-path')}`)
    }
    return names
  } finally {
    await session.detach()
  }
}

/**
 * Count the elements that each style pass, or each layout, restyled.
 * @param events - trace events of one or more pages.
 * @returns the count of every pass that restyled any, and the number of layouts.
 */
export function readPasses(events: readonly TraceEvent[]): { passes: number[], layouts: number } {
  const spans = events.flatMap(({ ph, name, pid, ts, dur }) =>
    ph === 'X' && dur !== undefined && (name === 'UpdateLayoutTree' || name === 'Layout') ? [{ name, pid, ts, dur, restyled: 0 }] : [],
  ).sort((a, b) => a.ts - b.ts)
  // Each page has a renderer process of its own, whose passes do not overlap.
  const resolved = Map.groupBy(events.filter(event => event.name === RESOLVE_STYLE), event => event.pid)
  for (const [pid, own] of Map.groupBy(spans, span => span.pid)) {
    let index = 0
    for (const { ts } of (resolved.get(pid) ?? []).sort((a, b) => a.ts - b.ts)) {
      while (index < own.length && own[index]!.ts + own[index]!.dur < ts) index++
      const span = own[index]
      if (span !== undefined && span.ts <= ts) span.restyled++
    }
  }
  return { passes: spans.map(span => span.restyled).filter(restyled => restyled > 0), layouts: spans.filter(span => span.name === 'Layout').length }
}

/** Chromium dropped events in 3 of 20 runs while two full builds ran on the same machine, and in none of the next 20. */
export const TRACE_ATTEMPTS = 3

/** A valid measurement found work that is not recorded, or too much of it. */
export class WorkNotRecorded extends Error {
  constructor(violations: readonly string[], options?: ErrorOptions) {
    super([`${String(violations.length)} violations:`, ...violations].join('\n  '), options)
  }
}

/**
 * Measure again, from the start, when Chromium dropped trace events: the counts are lost, and the operation has already
 * changed the page. A violation is final. A run records it as soon as a measurement returns and then continues, to
 * state all of them; whatever ends the run after that, dropped events included, the run has failed.
 * @param measureOnce - one complete run, which adds each violation to its argument.
 * @throws {WorkNotRecorded} If a run recorded a violation.
 * @throws {DroppedTraceEvents} If every attempt lost events.
 */
export async function untilTraced(measureOnce: (violations: string[]) => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const violations: string[] = []
    try {
      await measureOnce(violations)
    } catch (error) {
      if (error instanceof WorkNotRecorded) throw error
      if (violations.length > 0) throw new WorkNotRecorded(violations, { cause: error })
      if (!(error instanceof DroppedTraceEvents) || attempt === TRACE_ATTEMPTS) throw error
      console.log(JSON.stringify({ benchmark: 'transcript-restyle-browser/remeasured', attempt, reason: error.message }))
      continue
    }
    if (violations.length > 0) throw new WorkNotRecorded(violations)
    return
  }
}
