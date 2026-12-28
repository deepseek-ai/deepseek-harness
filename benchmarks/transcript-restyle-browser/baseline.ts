/** Compare what an operation restyled with the recorded work that is still to optimize. */
import { AREAS, type Area } from './page-areas.ts'

/** Repository path of the recorded work. */
export const BASELINE_PATH = 'benchmarks/transcript-restyle-browser/restyle.baseline.json'
/** Set to `prune` to shorten the recorded work to what a passing run still observes. */
export const BASELINE_MODE = 'DSH_RESTYLE_BASELINE'
/** Browser layouts that share the gate. */
export const PLATFORMS = ['web', 'darwin', 'win32'] as const
/** A Chromium layout, independent of the runner OS. */
export type Platform = typeof PLATFORMS[number]
/** Set to comma-separated {@link PLATFORMS} to check only those. Unset checks all of them. */
export const PLATFORM_SELECTION = 'DSH_RESTYLE_PLATFORMS'

/**
 * Read the layouts that a run checks.
 * @param raw - value of {@link PLATFORM_SELECTION}.
 * @returns the selected layouts, in the order of {@link PLATFORMS}.
 * @throws If a name is unknown or repeated.
 */
export function selectPlatforms(raw: string | undefined): readonly Platform[] {
  if (raw === undefined || raw === '') return PLATFORMS
  const names = raw.split(',')
  const selected = PLATFORMS.filter(platform => names.includes(platform))
  if (selected.length !== names.length) throw new Error(`${PLATFORM_SELECTION} must name ${PLATFORMS.join(', ')} at most once each, got ${JSON.stringify(raw)}`)
  return selected
}

/** Work that an operation should not cause, but still does. Each entry names its cause: a file and a selector or property. */
export interface WorkToOptimize {
  /** Elements that existed before and are restyled, by area. */
  elements?: Partial<Record<Area, RecordedElements>>
  /** `:has()` rules that are evaluated, with the cause. How often does not matter. */
  rules?: Record<string, string>
}
interface RecordedElements {
  /** Restyled elements when the entry was recorded. */
  count: number
  /** Elements that the area had then. Each element added to the area since raises the limit by one, because the cause reaches it too. */
  of: number
  cause: string
}
/** Recorded work by operation. */
export type RestyleBaseline = Record<string, WorkToOptimize>

/**
 * A platform-specific entry replaces only the named areas and adds only the named rules.
 * @param baseline - all recorded work.
 * @param platform - layout under test.
 * @param operation - measured action.
 * @returns the records applicable to this action in this layout.
 */
export function recordedWork(baseline: RestyleBaseline, platform: Platform, operation: string): WorkToOptimize {
  const common = baseline[operation]
  const local = baseline[`${platform}: ${operation}`]
  return {
    elements: { ...common?.elements, ...local?.elements },
    rules: { ...common?.rules, ...local?.rules },
  }
}

/** What one operation did beyond the work it is meant to cause. */
export interface UnneededWork {
  elements: Map<Area, { count: number, detail: string }>
  /** Elements in each area before the operation. */
  sizes: ReadonlyMap<Area, number>
  /** Evaluations by rule. */
  rules: Map<string, number>
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/**
 * Validate the recorded work.
 * @param value - parsed JSON.
 * @param operations - names of the measured operations.
 * @returns the validated baseline.
 * @throws If an operation or an area is unknown, or an entry is empty or malformed.
 */
export function parseBaseline(value: unknown, operations: readonly string[]): RestyleBaseline {
  const invalid = (...path: string[]): Error => new Error(`${BASELINE_PATH}: invalid ${path.join(' › ')}`)
  if (!isRecord(value)) throw invalid('baseline: expected operations')
  for (const [operation, work] of Object.entries(value)) {
    if (!operations.includes(operation) && !PLATFORMS.some(platform => operation.startsWith(`${platform}: `)
      && operations.includes(operation.slice(platform.length + 2)))) throw invalid('operation', operation)
    if (!isRecord(work) || Object.keys(work).length === 0 || Object.keys(work).some(key => key !== 'elements' && key !== 'rules')) throw invalid(operation)
    const { elements = {}, rules = {} } = work
    if (!isRecord(elements) || ('elements' in work && Object.keys(elements).length === 0)) throw invalid(operation, 'elements')
    for (const [area, entry] of Object.entries(elements)) {
      if (!AREAS.some(known => known === area)) throw invalid(operation, 'elements', 'area', area)
      if (!isRecord(entry) || Object.keys(entry).length !== 3 || !isText(entry.cause)) throw invalid(operation, 'elements', area)
      if (!Number.isSafeInteger(entry.count) || (entry.count as number) <= 0) throw invalid(operation, 'elements', area, 'count')
      if (!Number.isSafeInteger(entry.of) || (entry.of as number) < (entry.count as number)) throw invalid(operation, 'elements', area, 'of')
    }
    if (!isRecord(rules) || ('rules' in work && Object.keys(rules).length === 0)) throw invalid(operation, 'rules')
    for (const [rule, cause] of Object.entries(rules)) if (!rule.includes(':has(') || !isText(cause)) throw invalid(operation, 'rules', rule)
  }
  return value as RestyleBaseline
}

/**
 * Compare one operation with the recorded work.
 * @param operation - its name.
 * @param work - what it did beyond the work it is meant to cause.
 * @param recorded - its baseline entry.
 * @returns `added`: work that the baseline does not record, each with the entry that would record it; `retired`: recorded
 *   work that no longer happens, or happens less.
 */
export function compareWork(operation: string, work: UnneededWork, recorded: WorkToOptimize = {}): { added: string[], retired: string[] } {
  const added: string[] = []
  const retired: string[] = []
  const entry = (group: string, key: string, value: unknown): string => `\n    to record it: "${operation}" › "${group}" › ${JSON.stringify(key)}: ${JSON.stringify(value)}`
  for (const [area, { count, detail }] of work.elements) {
    const size = work.sizes.get(area) ?? 0
    const before = recorded.elements?.[area]
    const limit = before === undefined ? 0 : before.count + Math.max(0, size - before.of)
    const then = before === undefined ? 'none recorded' : `recorded ${String(before.count)} of ${String(before.of)}`
    if (count > limit) added.push(`${operation}: restyled ${String(count)} of ${String(size)} elements in the ${area}, ${then}: ${detail}${entry('elements', area, { count, of: size, cause: '…' })}`)
  }
  for (const [area, { count: before }] of Object.entries(recorded.elements ?? {})) {
    const count = work.elements.get(area as Area)?.count ?? 0
    if (count < before) retired.push(`${operation}: restyled ${String(count)} elements in the ${area}, recorded ${String(before)}`)
  }
  for (const [rule, times] of work.rules) {
    if (recorded.rules?.[rule] === undefined) added.push(`${operation}: evaluated ${rule}, ${String(times)} times${entry('rules', rule, '…')}`)
  }
  for (const rule of Object.keys(recorded.rules ?? {})) if (!work.rules.has(rule)) retired.push(`${operation}: no longer evaluates ${rule}`)
  return { added, retired }
}

/**
 * Keep the highest observed count and every rule still seen on any platform, without adding or raising entries.
 * Update the area size only if all platforms agree, so a larger desktop shell cannot tighten another platform's limit.
 * @param baseline - the recorded work.
 * @param runs - observations by platform. A missing operation keeps its entries.
 * @returns the shorter baseline, with sorted keys.
 */
export function pruneBaseline(baseline: RestyleBaseline, runs: ReadonlyMap<Platform, ReadonlyMap<string, UnneededWork>>): RestyleBaseline {
  const sorted = <Value>(entries: [string, Value][]): Record<string, Value> => Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : 1))
  return sorted(Object.entries(baseline).flatMap(([operation, recorded]): [string, WorkToOptimize][] => {
    const platform = PLATFORMS.find(key => operation.startsWith(`${key}: `))
    const name = platform === undefined ? operation : operation.slice(platform.length + 2)
    const modes = platform === undefined ? [...runs.keys()] : [platform]
    const observations = modes.flatMap(mode => runs.get(mode)?.get(name) ?? [])
    const complete = observations.length > 0 && observations.length === modes.length
    const elements = Object.entries(recorded.elements ?? {}).flatMap(([area, entry]): [string, RecordedElements][] => {
      if (!complete) return [[area, entry]]
      const applicable = observations.filter((_, index) => platform !== undefined
        || baseline[`${modes[index]}: ${name}`]?.elements?.[area as Area] === undefined)
      if (applicable.length === 0) return [[area, entry]]
      const count = Math.max(...applicable.map(work => work.elements.get(area as Area)?.count ?? 0))
      if (count > entry.count) return [[area, entry]]
      const sizes = applicable.map(work => work.sizes.get(area as Area) ?? entry.of)
      const of = sizes.every(size => size === sizes[0]) ? sizes[0]! : entry.of
      return count === 0 ? [] : [[area, { count, of, cause: entry.cause }]]
    })
    const rules = Object.entries(recorded.rules ?? {}).filter(([rule]) => !complete || observations.some(work => work.rules.has(rule)))
    if (elements.length === 0 && rules.length === 0) return []
    return [[operation, { ...elements.length === 0 ? {} : { elements: sorted(elements) }, ...rules.length === 0 ? {} : { rules: sorted(rules) } }]]
  }))
}
