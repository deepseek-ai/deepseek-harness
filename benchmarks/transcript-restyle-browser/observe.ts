/** Observe one operation, and set apart what it was not meant to change. */
import type { Browser, ElementHandle, Page } from 'playwright'
import type { UnneededWork } from './baseline.ts'
import type { MeantWork } from './meant-work.ts'
import { labelElements, type Area } from './page-areas.ts'
import { CATEGORIES, readHasRules, readPasses, readRestyles, reportLayoutSelectors, traceEvents, type Restyle } from './restyle-trace.ts'

/** What one operation did. */
export interface Observation extends UnneededWork {
  /** Elements and pseudo-elements that did not exist before. */
  inserted: number
  /** Style computations, counting an element again each time. */
  restyles: number
  layouts: number
}

/** The most frequent values, each with its count. */
function mostFrequent(values: readonly string[], limit: number): string {
  const counts = Map.groupBy(values, value => value)
  return [...counts].sort(([, a], [, b]) => b.length - a.length).slice(0, limit).map(([value, { length }]) => `${value} ×${String(length)}`).join(', ')
}

const describe = (restyled: readonly { name: string, restyle: Restyle }[]): string => {
  const selectors = restyled.flatMap(({ restyle }) => [...restyle.selectors])
  return `${mostFrequent(restyled.map(({ name }) => name), 5)}; ${selectors.length === 0 ? 'through an inherited or inline change' : `invalidated by ${mostFrequent(selectors, 4)}`}`
}

/**
 * Trace one operation on a page at rest.
 * @param browser - browser with the page alone.
 * @param page - the page.
 * @param meant - what the operation is meant to change.
 * @param pressed - controls that it presses or points at.
 * @param perform - the operation, until the page rests again.
 * @returns the work beyond that.
 */
export async function observe(browser: Browser, page: Page, meant: MeantWork, pressed: ElementHandle[], perform: () => Promise<unknown>): Promise<Observation> {
  const labels = await labelElements(page, meant, pressed)
  const sizes = new Map<Area, number>()
  for (const { area } of labels.values()) sizes.set(area, (sizes.get(area) ?? 0) + 1)
  const events = await traceEvents(browser, CATEGORIES, async () => {
    await perform()
    await reportLayoutSelectors(page)
  })
  const unneeded = new Map<Area, { name: string, restyle: Restyle }[]>()
  let inserted = 0
  let restyles = 0
  for (const [id, restyle] of readRestyles(events)) {
    restyles += restyle.times
    const label = labels.get(id)
    if (label === undefined) inserted++
    else if (!label.meant && meant.reasons?.some(reason => restyle.reasons.has(reason)) !== true) {
      const { area, name } = label
      unneeded.set(area, [...unneeded.get(area) ?? [], { name, restyle }])
    }
  }
  const rules = meant.rules === 'every' ? new Map<string, number>() : await readHasRules(page, events)
  for (const rule of meant.rules ?? []) rules.delete(rule)
  return {
    elements: new Map([...unneeded].map(([area, restyled]) => [area, { count: restyled.length, detail: describe(restyled) }])),
    sizes, rules, inserted, restyles, layouts: readPasses(events).layouts,
  }
}
